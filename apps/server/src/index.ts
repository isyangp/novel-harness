import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  BookDnaCard,
  CharacterState,
  DirectorDirective,
  HarnessRuntimeConfig,
  StoryCustomization,
} from '@novel-harness/contracts';
import {
  CREW_PRESETS,
  HOOK_CARDS,
  storyCrewBundlePlugin,
} from '@novel-harness/crew';
import {
  CREW_ROLE_LABELS,
  NovelHarnessKernel,
} from '@novel-harness/kernel';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '../../..');
const WEB_DIST_DIR = path.resolve(ROOT_DIR, 'apps/web/dist');
const DEFAULT_DB_PATH = path.resolve(ROOT_DIR, 'data/novel-harness.db');

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  });
  res.end(body);
}

async function readJsonBody<T = Record<string, unknown>>(req: http.IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {} as T;
  return JSON.parse(raw) as T;
}

function serveStaticFile(reqPath: string, res: http.ServerResponse): boolean {
  if (!fs.existsSync(WEB_DIST_DIR)) return false;

  const cleanPath = reqPath === '/' ? '/index.html' : reqPath.split('?')[0];
  let filePath = path.join(WEB_DIST_DIR, cleanPath);

  if (!filePath.startsWith(WEB_DIST_DIR)) return false;
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(WEB_DIST_DIR, 'index.html');
  }
  if (!fs.existsSync(filePath)) return false;

  const ext = path.extname(filePath);
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': contentType });
  fs.createReadStream(filePath).pipe(res);
  return true;
}

export interface NovelHarnessServerHandle {
  server: http.Server;
  kernel: NovelHarnessKernel;
  port: number;
  dispatch: <T = any>(
    method: string,
    urlPath: string,
    body?: unknown,
  ) => Promise<{ status: number; data: T }>;
  close: () => Promise<void>;
}

export async function createNovelHarnessServer(options?: {
  port?: number;
  host?: string;
  dbPath?: string;
  listen?: boolean;
}): Promise<NovelHarnessServerHandle> {
  const port = options?.port ?? Number(process.env.PORT || 3480);
  const host = options?.host ?? '127.0.0.1';
  const dbPath = options?.dbPath ?? process.env.NOVEL_HARNESS_DB ?? DEFAULT_DB_PATH;
  const shouldListen = options?.listen ?? true;

  const kernel = new NovelHarnessKernel({ dbPath });
  await kernel.ctx.plugin(storyCrewBundlePlugin);
  await kernel.start();

  const requestHandler = async (req: http.IncomingMessage, res: http.ServerResponse) => {
    const method = req.method || 'GET';
    const url = new URL(req.url || '/', `http://${host}:${port}`);
    const pathname = url.pathname;

    if (method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      });
      res.end();
      return;
    }

    try {
      // ---- Health & Catalog ----
      if (method === 'GET' && pathname === '/api/health') {
        sendJson(res, 200, {
          ok: true,
          engine: 'Novel Harness (DeepSeek Harness Cordis Kernel)',
          activeMode: kernel.router.getConfig().activeMode,
          pluginsCount: kernel.registry.list().length,
        });
        return;
      }

      if (method === 'GET' && pathname === '/api/catalog') {
        sendJson(res, 200, {
          hooks: HOOK_CARDS,
          presets: CREW_PRESETS,
          roleLabels: CREW_ROLE_LABELS,
          plugins: kernel.registry.list(),
          runtimeConfig: kernel.router.getSanitizedConfig(),
        });
        return;
      }

      // ---- Runtime & Model Hot-Swap ----
      if (method === 'GET' && pathname === '/api/runtime/config') {
        sendJson(res, 200, {
          runtimeConfig: kernel.router.getSanitizedConfig(),
          plugins: kernel.registry.list(),
        });
        return;
      }

      if (method === 'PUT' && pathname === '/api/runtime/config') {
        const body = await readJsonBody<Partial<HarnessRuntimeConfig>>(req);
        kernel.router.updateConfig(body);
        sendJson(res, 200, {
          runtimeConfig: kernel.router.getSanitizedConfig(),
        });
        return;
      }

      if (method === 'POST' && pathname === '/api/runtime/switch-provider') {
        const body = await readJsonBody<{ providerId: string; model?: string }>(req);
        kernel.router.applyGlobalProvider(body.providerId, body.model);
        sendJson(res, 200, {
          runtimeConfig: kernel.router.getSanitizedConfig(),
        });
        return;
      }

      if (method === 'POST' && pathname === '/api/runtime/test-provider') {
        const body = await readJsonBody<{ providerId: string }>(req);
        const result = await kernel.router.testProviderConnection(body.providerId);
        sendJson(res, 200, result);
        return;
      }

      // ---- Book DNA Decoder ----
      if (method === 'POST' && pathname === '/api/dna/decode') {
        const body = await readJsonBody<{ query: string }>(req);
        if (!body.query?.trim()) {
          sendJson(res, 400, { error: '请输入你想解码的书名、角色或名场面' });
          return;
        }
        const decoded = await kernel.ctx.storyCrew.decodeBookDna(body.query.trim());
        sendJson(res, 200, decoded);
        return;
      }

      // ---- Projects ----
      if (method === 'GET' && pathname === '/api/projects') {
        sendJson(res, 200, { projects: kernel.canon.listProjects() });
        return;
      }

      if (method === 'POST' && pathname === '/api/projects/from-hook') {
        const body = await readJsonBody<{
          hookId: string;
          customization?: Partial<StoryCustomization>;
          title?: string;
        }>(req);
        const detail = await kernel.ctx.storyCrew.createProjectFromHook(body);
        sendJson(res, 201, detail);
        return;
      }

      if (method === 'POST' && pathname === '/api/projects/from-dna') {
        const body = await readJsonBody<{
          dnaCard: BookDnaCard;
          customization?: Partial<StoryCustomization>;
          title?: string;
        }>(req);
        const detail = await kernel.ctx.storyCrew.createProjectFromDna(body);
        sendJson(res, 201, detail);
        return;
      }

      // Match /api/projects/:id/...
      const projMatch = pathname.match(/^\/api\/projects\/([^/]+)(\/.*)?$/);
      if (projMatch) {
        const projectId = decodeURIComponent(projMatch[1]);
        const subPath = projMatch[2] || '';

        if (method === 'GET' && subPath === '') {
          sendJson(res, 200, kernel.ctx.storyCrew.getProjectDetail(projectId));
          return;
        }

        if (method === 'DELETE' && subPath === '') {
          kernel.canon.deleteProject(projectId);
          sendJson(res, 200, { deleted: true });
          return;
        }

        if (method === 'POST' && subPath === '/pilots') {
          const body = await readJsonBody<{ feedback?: string }>(req);
          const batch = await kernel.ctx.storyCrew.shootPilots(projectId, body.feedback);
          sendJson(res, 200, {
            batch,
            detail: kernel.ctx.storyCrew.getProjectDetail(projectId),
          });
          return;
        }

        const selectPilotMatch = subPath.match(/^\/pilots\/([^/]+)\/select$/);
        if (method === 'POST' && selectPilotMatch) {
          const pilotId = decodeURIComponent(selectPilotMatch[1]);
          const detail = await kernel.ctx.storyCrew.selectPilotAndStart(projectId, pilotId);
          sendJson(res, 200, detail);
          return;
        }

        if (method === 'POST' && subPath === '/chapters/next') {
          const body = await readJsonBody<{ branchId?: string }>(req);
          const chapter = await kernel.ctx.storyCrew.produceNextChapter(projectId, body.branchId);
          sendJson(res, 200, {
            chapter,
            detail: kernel.ctx.storyCrew.getProjectDetail(projectId),
          });
          return;
        }

        if (method === 'POST' && subPath === '/directives') {
          const body = await readJsonBody<{
            branchId?: string;
            kind?: DirectorDirective['kind'];
            label?: string;
            instruction: string;
            selectedExcerpt?: string;
            retakeCurrentChapter?: boolean;
          }>(req);
          if (!body.instruction?.trim()) {
            sendJson(res, 400, { error: '请输入给导演的改戏指令' });
            return;
          }
          const result = await kernel.ctx.storyCrew.submitWalkieTalkieDirective({
            projectId,
            branchId: body.branchId,
            kind: body.kind || 'free_note',
            label: body.label,
            instruction: body.instruction.trim(),
            selectedExcerpt: body.selectedExcerpt,
            retakeCurrentChapter: body.retakeCurrentChapter,
          });
          sendJson(res, 200, result);
          return;
        }

        if (method === 'POST' && subPath === '/fork') {
          const body = await readJsonBody<{
            fromChapterId: string;
            branchName?: string;
            hypothesis: string;
            autoProduceFirstChapter?: boolean;
          }>(req);
          if (!body.fromChapterId || !body.hypothesis?.trim()) {
            sendJson(res, 400, { error: '请提供分叉章节与新的走向假设' });
            return;
          }
          const result = await kernel.ctx.storyCrew.forkParallelUniverse({
            projectId,
            fromChapterId: body.fromChapterId,
            branchName: body.branchName || `平行线 · ${body.hypothesis.trim().slice(0, 12)}`,
            hypothesis: body.hypothesis.trim(),
            autoProduceFirstChapter: body.autoProduceFirstChapter ?? true,
          });
          sendJson(res, 200, result);
          return;
        }

        const switchBranchMatch = subPath.match(/^\/branches\/([^/]+)\/switch$/);
        if (method === 'POST' && switchBranchMatch) {
          const branchId = decodeURIComponent(switchBranchMatch[1]);
          const detail = kernel.ctx.storyCrew.switchBranch(projectId, branchId);
          sendJson(res, 200, detail);
          return;
        }

        if (method === 'POST' && subPath === '/future-beats') {
          const body = await readJsonBody<{
            instruction: string;
            targetWithinChapters?: number;
          }>(req);
          if (!body.instruction?.trim()) {
            sendJson(res, 400, { error: '请填写你想空投的未来名场面' });
            return;
          }
          const detail = kernel.ctx.storyCrew.pinFutureBeat({
            projectId,
            instruction: body.instruction.trim(),
            targetWithinChapters: body.targetWithinChapters,
          });
          sendJson(res, 200, detail);
          return;
        }

        const patchCharMatch = subPath.match(/^\/characters\/([^/]+)$/);
        if (method === 'PATCH' && patchCharMatch) {
          const charId = decodeURIComponent(patchCharMatch[1]);
          const body = await readJsonBody<{ patch: Partial<CharacterState> }>(req);
          const detail = kernel.ctx.storyCrew.patchCharacter({
            projectId,
            characterId: charId,
            patch: body.patch || {},
          });
          sendJson(res, 200, detail);
          return;
        }

        if (method === 'POST' && subPath === '/preset') {
          const body = await readJsonBody<{ presetId: string }>(req);
          const detail = kernel.ctx.storyCrew.switchPreset(projectId, body.presetId);
          sendJson(res, 200, detail);
          return;
        }

        if (method === 'GET' && subPath === '/lookahead') {
          const proj = kernel.canon.getProject(projectId);
          if (!proj) {
            sendJson(res, 404, { error: '项目不存在' });
            return;
          }
          sendJson(res, 200, {
            lookAhead: kernel.lookAhead.getStatus(projectId, proj.activeBranchId),
          });
          return;
        }
      }

      // ---- Static Frontend SPA ----
      if (method === 'GET' && !pathname.startsWith('/api/')) {
        if (serveStaticFile(pathname, res)) {
          return;
        }
      }

      sendJson(res, 404, { error: `Not Found: ${method} ${pathname}` });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      sendJson(res, 500, { error: message });
    }
  };

  const server = http.createServer((req, res) => {
    void requestHandler(req, res);
  });

  let actualPort = port;
  if (shouldListen) {
    await new Promise<void>((resolve) => {
      server.listen(port, host, () => resolve());
    });
    const addr = server.address();
    actualPort = typeof addr === 'object' && addr ? addr.port : port;
  }

  const dispatch = async <T = any>(
    method: string,
    urlPath: string,
    body?: unknown,
  ): Promise<{ status: number; data: T }> => {
    const { Readable } = await import('node:stream');
    const rawBody = body === undefined ? '' : JSON.stringify(body);
    const fakeReq = Readable.from(rawBody ? [Buffer.from(rawBody)] : []) as unknown as http.IncomingMessage;
    fakeReq.method = method;
    fakeReq.url = urlPath;
    fakeReq.headers = { 'content-type': 'application/json' };

    let statusCode = 200;
    let payloadText = '';
    const fakeRes = {
      writeHead(code: number) {
        statusCode = code;
        return fakeRes;
      },
      end(chunk?: string | Buffer) {
        if (chunk) payloadText += chunk.toString();
      },
    } as unknown as http.ServerResponse;

    await requestHandler(fakeReq, fakeRes);
    const data = payloadText ? (JSON.parse(payloadText) as T) : ({} as T);
    return { status: statusCode, data };
  };

  return {
    server,
    kernel,
    port: actualPort,
    dispatch,
    close: async () => {
      if (shouldListen) {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
      await kernel.stop();
    },
  };
}

// Direct CLI boot
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)) {
  createNovelHarnessServer()
    .then(({ port }) => {
      console.log(`\n🎬 StoryCrew · 私享剧场 (Novel Harness) 已启动！`);
      console.log(`   访问地址：http://127.0.0.1:${port}`);
      console.log(`   后台内核：DeepSeek Harness (@deepseek-ai/cordis) + SQLite Event-Sourcing\n`);
    })
    .catch((err) => {
      console.error('启动失败:', err);
      process.exit(1);
    });
}
