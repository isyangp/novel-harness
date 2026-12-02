import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  BookDnaCard,
  CharacterState,
  DirectorDirective,
  EmpathyIntakeChoice,
  HarnessRuntimeConfig,
  PresentationMode,
  RuntimeConfigPatch,
  StoryCustomization,
  WorkspacePatch,
} from '@novel-harness/contracts';
import {
  CREW_PRESETS,
  HOOK_CARDS,
  storyCrewBundlePlugin,
  WorkspaceRevisionConflictError,
} from '@novel-harness/crew';
import {
  computeBuildFingerprint,
  CREW_ROLE_LABELS,
  getActiveRecentProseMode,
  NovelHarnessKernel,
  redactSecrets,
} from '@novel-harness/kernel';
export { computeBuildFingerprint };
import {
  addProjectsToCurated,
  buildCuratedMap,
  buildProjectExportTxt,
  enrichProjectForDisplay,
  extractInspirationKeywords,
  extractRealModelFromSteps,
  removeCuratedPick,
  resolveCuratedPicks,
} from './studyLibrary.js';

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

function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return normalized === '127.0.0.1' || normalized === 'localhost' || normalized === '::1';
}

function isAllowedLoopbackOrigin(
  origin: string,
  port: number,
  serverHost: string,
  extraAllowed: Set<string>,
): boolean {
  if (extraAllowed.has(origin)) return true;
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  const originPort = parsed.port ? Number(parsed.port) : parsed.protocol === 'https:' ? 443 : 80;
  if (originPort !== port) return false;
  return isLoopbackHostname(parsed.hostname) || parsed.hostname.toLowerCase() === serverHost.toLowerCase();
}

function isAllowedRequestHost(hostHeader: string | undefined, serverHost: string): boolean {
  if (!hostHeader) return true;
  const trimmed = hostHeader.trim();
  if (!trimmed) return true;
  let hostname: string;
  try {
    hostname = new URL(`http://${trimmed}`).hostname;
  } catch {
    return false;
  }
  return isLoopbackHostname(hostname) || hostname.toLowerCase() === serverHost.toLowerCase();
}

function buildCorsHeaders(allowedOrigin?: string): Record<string, string> {
  if (!allowedOrigin) return {};
  return {
    'Access-Control-Allow-Origin': allowedOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    Vary: 'Origin',
  };
}

const responseAllowedOrigin = new WeakMap<http.ServerResponse, string>();

function sendJson(
  res: http.ServerResponse,
  status: number,
  payload: unknown,
  allowedOrigin?: string,
): void {
  const origin = allowedOrigin ?? responseAllowedOrigin.get(res);
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    ...buildCorsHeaders(origin),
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
    headers?: Record<string, string>,
  ) => Promise<{ status: number; data: T; headers: Record<string, string> }>;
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
  const rawDbPath = options?.dbPath ?? process.env.NOVEL_HARNESS_DB ?? DEFAULT_DB_PATH;
  const dbPath = rawDbPath === ':memory:' ? ':memory:' : path.resolve(rawDbPath);
  const shouldListen = options?.listen ?? true;
  const buildFingerprint = computeBuildFingerprint(ROOT_DIR);
  const extraAllowedOrigins = new Set(
    (process.env.NOVEL_HARNESS_ALLOWED_ORIGINS || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  );
  let actualPort = port;

  const kernel = new NovelHarnessKernel({ dbPath });
  await kernel.ctx.plugin(storyCrewBundlePlugin);
  await kernel.start();

  const redactErrorMessage = (err: unknown): string => {
    const raw = err instanceof Error ? err.message : String(err);
    const secrets = kernel.router.getConfig().providers.map((p) => p.apiKey);
    return redactSecrets(raw, secrets);
  };
  const intakeSessionQueries = new Map<string, string>();

  const rememberIntakeQuery = (sessionId: string, query: string) => {
    intakeSessionQueries.set(sessionId, query);
    if (intakeSessionQueries.size > 200) {
      const oldestKey = intakeSessionQueries.keys().next().value;
      if (oldestKey) intakeSessionQueries.delete(oldestKey);
    }
  };

  const syncProjectRealCreatorModel = (projectId: string, realModel?: string) => {
    if (!realModel) return;
    const stored = kernel.canon.getProject(projectId);
    if (!stored || stored.creatorModel === realModel) return;
    stored.creatorModel = realModel;
    kernel.canon.updateProject(stored);
  };

  const applyRuntimeConfig = (apply: () => HarnessRuntimeConfig) => {
    const extra = { recentProseMode: getActiveRecentProseMode() };
    const beforeFingerprint = kernel.router.getLookAheadGenerationFingerprint(extra);
    const beforeLookAheadEnabled = kernel.router.getConfig().lookAheadEnabled;
    const { lookAheadEnabled: afterLookAheadEnabled } = apply();
    const afterFingerprint = kernel.router.getLookAheadGenerationFingerprint(extra);
    if (beforeFingerprint !== afterFingerprint || (beforeLookAheadEnabled && !afterLookAheadEnabled)) {
      kernel.lookAhead.invalidateAll();
    }
  };

  const requestHandler = async (req: http.IncomingMessage, res: http.ServerResponse) => {
    const method = req.method || 'GET';
    const url = new URL(req.url || '/', `http://${host}:${actualPort}`);
    const pathname = url.pathname;

    // Enforce loopback same-origin & Host boundary for all API routes (prevent cross-site RCE / data exfil)
    const hostHeader = typeof req.headers?.host === 'string' ? req.headers.host : undefined;
    const rawOrigin = typeof req.headers?.origin === 'string' ? req.headers.origin.trim() : '';
    const secFetchSite =
      typeof req.headers?.['sec-fetch-site'] === 'string'
        ? req.headers['sec-fetch-site'].trim().toLowerCase()
        : '';
    const isApiRoute = pathname.startsWith('/api/') || pathname === '/api';

    if (!isAllowedRequestHost(hostHeader, host)) {
      sendJson(res, 403, { error: 'Forbidden host header' });
      return;
    }

    let allowedOrigin: string | undefined;
    if (rawOrigin) {
      if (isAllowedLoopbackOrigin(rawOrigin, actualPort, host, extraAllowedOrigins)) {
        allowedOrigin = rawOrigin;
        responseAllowedOrigin.set(res, allowedOrigin);
      } else if (isApiRoute || method === 'OPTIONS') {
        sendJson(res, 403, { error: 'Forbidden cross-origin API request' });
        return;
      }
    } else if (isApiRoute && secFetchSite === 'cross-site') {
      sendJson(res, 403, { error: 'Forbidden cross-site API request' });
      return;
    }

    if (method === 'OPTIONS') {
      res.writeHead(204, buildCorsHeaders(allowedOrigin));
      res.end();
      return;
    }

    try {
      // ---- Health & Catalog ----
      if (method === 'GET' && pathname === '/api/health') {
        sendJson(res, 200, {
          ok: true,
          app: 'storycrew-novel-harness',
          pid: process.pid,
          rootDir: ROOT_DIR,
          dbPath,
          buildFingerprint,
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
          curatedPicks: resolveCuratedPicks(kernel.canon),
        });
        return;
      }

      // ---- Curated Picks ("今日拾遗" Persistent Shelf) ----
      if (method === 'GET' && pathname === '/api/curated') {
        sendJson(res, 200, {
          picks: resolveCuratedPicks(kernel.canon),
        });
        return;
      }

      if (method === 'POST' && pathname === '/api/curated') {
        const body = await readJsonBody<{ projectId?: string; projectIds?: string[] }>(req);
        const ids = [
          ...(Array.isArray(body.projectIds) ? body.projectIds : []),
          ...(body.projectId ? [body.projectId] : []),
        ];
        if (ids.length === 0) {
          sendJson(res, 400, { error: '请选择要加入今日拾遗的书卷' });
          return;
        }
        const picks = addProjectsToCurated(kernel.canon, ids);
        sendJson(res, 200, { picks });
        return;
      }

      const curatedDeleteMatch = pathname.match(/^\/api\/curated\/([^/]+)$/);
      if (method === 'DELETE' && curatedDeleteMatch) {
        const pickId = decodeURIComponent(curatedDeleteMatch[1]);
        const picks = removeCuratedPick(kernel.canon, pickId);
        sendJson(res, 200, { picks });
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
        const body = await readJsonBody<RuntimeConfigPatch>(req);
        applyRuntimeConfig(() => kernel.router.updateConfig(body));
        sendJson(res, 200, {
          runtimeConfig: kernel.router.getSanitizedConfig(),
        });
        return;
      }

      if (method === 'POST' && pathname === '/api/runtime/switch-provider') {
        const body = await readJsonBody<{ providerId: string; model?: string }>(req);
        applyRuntimeConfig(() => kernel.router.applyGlobalProvider(body.providerId, body.model));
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

      if (method === 'GET' && pathname === '/api/runtime/local-runtimes') {
        const providerId = url.searchParams.get('providerId') || undefined;
        const runtimes = await kernel.router.detectLocalRuntimes(providerId);
        sendJson(res, 200, { runtimes });
        return;
      }

      // ---- v3 Formal Multi-Round Empathy Intake (/api/intake/start -> /turn -> /commit) ----
      if (method === 'POST' && pathname === '/api/intake/start') {
        const body = await readJsonBody<{
          query: string;
          userExcerpt?: string;
          flowMode?: 'formal' | 'legacy';
          maxRounds?: number;
        }>(req);
        if (!body.query?.trim()) {
          sendJson(res, 400, { error: '请输入你想开启故事的灵感、书名、角色或一句画面' });
          return;
        }
        const started = await kernel.ctx.storyCrew.startEmpathyIntake(body.query, {
          userExcerpt: body.userExcerpt,
          flowMode: body.flowMode,
          maxRounds: body.maxRounds,
        });
        rememberIntakeQuery(started.session.id, body.query);
        sendJson(res, 200, { session: started.session });
        return;
      }

      if (method === 'POST' && pathname === '/api/intake/turn') {
        const body = await readJsonBody<{
          sessionId: string;
          choice?: EmpathyIntakeChoice;
          choices?: EmpathyIntakeChoice[];
          userExcerpt?: string;
        }>(req);
        if (!body.sessionId?.trim()) {
          sendJson(res, 400, { error: '缺少有效的采风会话 ID' });
          return;
        }
        const advanced = await kernel.ctx.storyCrew.advanceEmpathyIntake({
          sessionId: body.sessionId.trim(),
          choice: body.choice,
          choices: body.choices,
          userExcerpt: body.userExcerpt,
        });
        sendJson(res, 200, { session: advanced.session });
        return;
      }

      if (method === 'POST' && pathname === '/api/intake/commit') {
        const body = await readJsonBody<{
          sessionId?: string;
          queryFallback?: string;
          userExcerpt?: string;
          choices?: EmpathyIntakeChoice[];
          skipAll?: boolean;
        }>(req);
        const rawQuery = (body.sessionId ? intakeSessionQueries.get(body.sessionId) : undefined) ??
          body.queryFallback;
        const result = await kernel.ctx.storyCrew.commitEmpathyIntake({
          sessionId: body.sessionId,
          queryFallback: rawQuery,
          userExcerpt: body.userExcerpt,
          choices: body.choices,
          skipAll: body.skipAll,
        });
        const extraWhispers: string[] = [];
        for (const ch of body.choices ?? []) {
          if (ch.skipped) continue;
          if (ch.freeWhisper?.trim()) extraWhispers.push(ch.freeWhisper.trim());
          if (ch.textValue?.trim()) extraWhispers.push(ch.textValue.trim());
          for (const ans of ch.answers ?? []) {
            if (ans.skipped) continue;
            if (ans.freeWhisper?.trim()) extraWhispers.push(ans.freeWhisper.trim());
            if (ans.textValue?.trim()) extraWhispers.push(ans.textValue.trim());
          }
        }
        const keywords = extractInspirationKeywords(rawQuery ?? '', extraWhispers);
        const commitModel = extractRealModelFromSteps(result.telemetrySteps);
        const stored = kernel.canon.getProject(result.project.id);
        if (stored) {
          if (rawQuery) stored.sourceQuery = rawQuery;
          if (keywords.length > 0) stored.inspirationKeywords = keywords;
          if (commitModel) stored.creatorModel = commitModel;
          kernel.canon.updateProject(stored);
        }

        const curatedMap = buildCuratedMap(resolveCuratedPicks(kernel.canon));
        const enrichedProject = enrichProjectForDisplay(
          kernel.canon,
          stored ?? result.project,
          'reader',
          curatedMap,
        );
        sendJson(res, 201, {
          project: enrichedProject,
          detail: {
            ...result.detail,
            project: enrichedProject,
          },
        });
        return;
      }

      // ---- Book DNA Decoder (v1/v2 compatibility) ----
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
        const mode: PresentationMode = url.searchParams.get('mode') === 'root' ? 'root' : 'reader';
        const curatedMap = buildCuratedMap(resolveCuratedPicks(kernel.canon));
        const rawList = kernel.canon.listProjects();
        const projects = rawList.map((p) =>
          enrichProjectForDisplay(kernel.canon, p, mode, curatedMap),
        );
        sendJson(res, 200, { projects });
        return;
      }

      if (method === 'POST' && pathname === '/api/projects/batch-delete') {
        const body = await readJsonBody<{ projectIds?: string[] }>(req);
        const ids = Array.from(
          new Set((Array.isArray(body.projectIds) ? body.projectIds : []).map((s) => s.trim()).filter(Boolean)),
        );
        if (ids.length === 0) {
          sendJson(res, 400, { error: '请选择要移出书架的书卷' });
          return;
        }
        const deletedIds: string[] = [];
        for (const id of ids) {
          if (kernel.canon.getProject(id)) {
            kernel.ctx.storyCrew.cancelProjectBackgroundWork(id);
            kernel.canon.deleteProject(id);
            deletedIds.push(id);
          }
        }
        sendJson(res, 200, {
          deletedIds,
          curatedPicks: resolveCuratedPicks(kernel.canon),
        });
        return;
      }

      if (method === 'POST' && pathname === '/api/projects/batch-export') {
        const body = await readJsonBody<{ projectIds?: string[] }>(req);
        const ids = Array.from(
          new Set((Array.isArray(body.projectIds) ? body.projectIds : []).map((s) => s.trim()).filter(Boolean)),
        );
        if (ids.length === 0) {
          sendJson(res, 400, { error: '请选择要下载全文的书卷' });
          return;
        }
        const files: Array<{
          projectId: string;
          filename: string;
          content: string;
          chapterCount: number;
        }> = [];
        for (const id of ids) {
          const exported = buildProjectExportTxt(kernel.canon, id);
          if (exported) {
            files.push({ projectId: id, ...exported });
          }
        }
        if (files.length === 0) {
          sendJson(res, 404, { error: '未找到可导出的书卷' });
          return;
        }
        sendJson(res, 200, { files });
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
          const mode: PresentationMode =
            url.searchParams.get('mode') === 'root' ? 'root' : 'reader';
          const detail = kernel.ctx.storyCrew.getProjectDetailForPresentation(projectId, mode);
          const curatedMap = buildCuratedMap(resolveCuratedPicks(kernel.canon));
          sendJson(res, 200, {
            ...detail,
            project: enrichProjectForDisplay(kernel.canon, detail.project, mode, curatedMap),
          });
          return;
        }

        if (method === 'GET' && subPath === '/export.txt') {
          const branchId = url.searchParams.get('branchId') || undefined;
          const exported = buildProjectExportTxt(kernel.canon, projectId, branchId);
          if (!exported) {
            sendJson(res, 404, { error: '书卷不存在' });
            return;
          }
          res.writeHead(200, {
            'Content-Type': 'text/plain; charset=utf-8',
            'Content-Disposition': `attachment; filename="story.txt"; filename*=UTF-8''${encodeURIComponent(exported.filename)}`,
            ...buildCorsHeaders(allowedOrigin),
          });
          res.end(exported.content);
          return;
        }

        if (method === 'DELETE' && subPath === '') {
          kernel.ctx.storyCrew.cancelProjectBackgroundWork(projectId);
          kernel.canon.deleteProject(projectId);
          sendJson(res, 200, {
            deleted: true,
            curatedPicks: resolveCuratedPicks(kernel.canon),
          });
          return;
        }

        // ---- v3.0 SSE Streaming Chapter Production (Hot Path Direct Stream + Async Cold Path) ----
        if (method === 'POST' && subPath === '/chapters/stream') {
          const body = await readJsonBody<{ branchId?: string; mode?: PresentationMode }>(req);
          const mode: PresentationMode =
            url.searchParams.get('mode') === 'root' || body.mode === 'root' ? 'root' : 'reader';

          const abortController = new AbortController();
          res.once?.('close', () => {
            if (!res.writableEnded) {
              abortController.abort();
            }
          });

          res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
            Connection: 'keep-alive',
            ...buildCorsHeaders(allowedOrigin),
          });

          const emitSse = (event: string, data: unknown) => {
            if (res.writableEnded) return;
            res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
          };

          try {
            const chapter = await kernel.ctx.storyCrew.produceNextChapterStream(projectId, {
              branchId: body.branchId,
              signal: abortController.signal,
              awaitColdPath: false,
              callbacks: {
                onToken: (chunk) => emitSse('token', { chunk }),
              },
            });

            syncProjectRealCreatorModel(
              projectId,
              extractRealModelFromSteps(chapter.telemetry?.steps),
            );
            const rawDetail = kernel.ctx.storyCrew.getProjectDetailForPresentation(projectId, mode);
            const curatedMap = buildCuratedMap(resolveCuratedPicks(kernel.canon));
            const detail = {
              ...rawDetail,
              project: enrichProjectForDisplay(kernel.canon, rawDetail.project, mode, curatedMap),
            };
            const sanitizedChapter =
              detail.chapters.find((c) => c.id === chapter.id) ??
              (mode === 'reader' ? kernel.ctx.storyCrew.sanitizeChapterForReader(chapter) : chapter);
            emitSse('done', { chapter: sanitizedChapter, detail });
          } catch (streamErr) {
            if (!abortController.signal.aborted) {
              emitSse('error', { error: redactErrorMessage(streamErr) });
            }
          } finally {
            if (!res.writableEnded) {
              res.end();
            }
          }
          return;
        }

        // ---- v3.0 Reader Light-Note Gravity Queue ----
        if (method === 'POST' && subPath === '/notes') {
          const body = await readJsonBody<{
            branchId?: string;
            note: string;
            selectedExcerpt?: string;
          }>(req);
          if (!body.note?.trim()) {
            sendJson(res, 400, { error: '请写下一句想递给幕后的轻纸条' });
            return;
          }
          const mode: PresentationMode =
            url.searchParams.get('mode') === 'root' ? 'root' : 'reader';
          const result = await kernel.ctx.storyCrew.submitReaderNote({
            projectId,
            branchId: body.branchId,
            note: body.note.trim(),
            selectedExcerpt: body.selectedExcerpt,
          });
          sendJson(res, 200, {
            ok: true,
            detail: kernel.ctx.storyCrew.getProjectDetailForPresentation(projectId, mode),
            ...(mode === 'root' ? { workspace: result.workspace } : {}),
          });
          return;
        }

        // ---- v3.0 Root-Only Workspace Manuscript Read / Write ----
        if (method === 'GET' && subPath === '/workspace') {
          const branchId = url.searchParams.get('branchId') || undefined;
          const ws = await kernel.ctx.storyCrew.getBranchWorkspace(projectId, branchId);
          sendJson(res, 200, ws);
          return;
        }

        if (method === 'PUT' && subPath === '/workspace') {
          const body = await readJsonBody<{
            branchId?: string;
            baseRevision?: number;
            patch: WorkspacePatch;
            deletedCodexIds?: string[];
            deletedSummaryChapters?: number[];
          }>(req);
          const updated = await kernel.ctx.storyCrew.updateBranchWorkspace({
            projectId,
            branchId: body.branchId,
            baseRevision: body.baseRevision,
            patch: body.patch || {},
            deletedCodexIds: body.deletedCodexIds,
            deletedSummaryChapters: body.deletedSummaryChapters,
          });
          sendJson(res, 200, updated);
          return;
        }

        if (method === 'POST' && subPath === '/workspace/restore-archive') {
          const body = await readJsonBody<{ branchId?: string; archiveId?: string; baseRevision?: number }>(req);
          const restored = await kernel.ctx.storyCrew.restoreArchivedVolume({
            projectId,
            branchId: body.branchId,
            archiveId: body.archiveId,
            baseRevision: body.baseRevision,
          });
          sendJson(res, 200, restored);
          return;
        }

        // ---- v3.0 Root-Only On-Demand Actor Whisper (`ext-offstage-actor`) ----
        const whisperMatch = subPath.match(/^\/chapters\/([^/]+)\/actor-whisper$/);
        if (method === 'POST' && whisperMatch) {
          const chapterId = decodeURIComponent(whisperMatch[1]);
          const result = await kernel.ctx.storyCrew.generateOnDemandActorWhisper({
            projectId,
            chapterId,
          });
          sendJson(res, 200, result);
          return;
        }

        // ---- v3.1 Root-Only Retry Chapter Scribe (Historical Backfill Safety-Gated) ----
        const retryScribeMatch = subPath.match(/^\/chapters\/([^/]+)\/retry-scribe$/);
        if (method === 'POST' && retryScribeMatch) {
          const chapterId = decodeURIComponent(retryScribeMatch[1]);
          const result = await kernel.ctx.storyCrew.retryChapterScribe({
            projectId,
            chapterId,
          });
          sendJson(res, 200, result);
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
          syncProjectRealCreatorModel(
            projectId,
            extractRealModelFromSteps(chapter.telemetry?.steps),
          );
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
          const mode: PresentationMode =
            url.searchParams.get('mode') === 'root' ? 'root' : 'reader';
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
            branchName: body.branchName || `如果当初 · ${body.hypothesis.trim().slice(0, 10)}`,
            hypothesis: body.hypothesis.trim(),
            autoProduceFirstChapter: body.autoProduceFirstChapter ?? false,
          });
          sendJson(res, 200, {
            branch: result.branch,
            detail: kernel.ctx.storyCrew.getProjectDetailForPresentation(projectId, mode),
          });
          return;
        }

        const switchBranchMatch = subPath.match(/^\/branches\/([^/]+)\/switch$/);
        if (method === 'POST' && switchBranchMatch) {
          const mode: PresentationMode =
            url.searchParams.get('mode') === 'root' ? 'root' : 'reader';
          const branchId = decodeURIComponent(switchBranchMatch[1]);
          kernel.ctx.storyCrew.switchBranch(projectId, branchId);
          sendJson(res, 200, kernel.ctx.storyCrew.getProjectDetailForPresentation(projectId, mode));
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
      if (err instanceof WorkspaceRevisionConflictError) {
        sendJson(res, err.statusCode, {
          error: err.message,
          code: err.code,
          branchId: err.branchId,
          revision: err.currentRevision,
          workspace: err.workspace,
        });
        return;
      }
      sendJson(res, 500, { error: redactErrorMessage(err) });
    }
  };

  const server = http.createServer((req, res) => {
    void requestHandler(req, res);
  });

  if (shouldListen) {
    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error) => {
        server.off('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        server.off('error', onError);
        resolve();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, host);
    });
    const addr = server.address();
    actualPort = typeof addr === 'object' && addr ? addr.port : port;
  }

  const dispatch = async <T = any>(
    method: string,
    urlPath: string,
    body?: unknown,
    headers?: Record<string, string>,
  ): Promise<{ status: number; data: T; headers: Record<string, string> }> => {
    const { Readable } = await import('node:stream');
    const rawBody = body === undefined ? '' : JSON.stringify(body);
    const fakeReq = Readable.from(rawBody ? [Buffer.from(rawBody)] : []) as unknown as http.IncomingMessage;
    fakeReq.method = method;
    fakeReq.url = urlPath;
    const normalizedHeaders: Record<string, string> = { 'content-type': 'application/json' };
    if (headers) {
      for (const [k, v] of Object.entries(headers)) {
        normalizedHeaders[k.toLowerCase()] = v;
      }
    }
    fakeReq.headers = normalizedHeaders;

    let statusCode = 200;
    const resHeaders: Record<string, string> = {};
    let payloadText = '';
    let ended = false;
    const fakeRes = {
      get writableEnded() {
        return ended;
      },
      writeHead(code: number, hdrs?: Record<string, string | number | string[]>) {
        statusCode = code;
        if (hdrs) {
          for (const [k, v] of Object.entries(hdrs)) {
            resHeaders[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : String(v);
          }
        }
        return fakeRes;
      },
      write(chunk?: string | Buffer) {
        if (chunk) payloadText += chunk.toString();
        return true;
      },
      end(chunk?: string | Buffer) {
        if (chunk) payloadText += chunk.toString();
        ended = true;
      },
    } as unknown as http.ServerResponse;

    await requestHandler(fakeReq, fakeRes);
    let data: T;
    try {
      data = payloadText ? (JSON.parse(payloadText) as T) : ({} as T);
    } catch {
      data = payloadText as unknown as T;
    }
    return { status: statusCode, data, headers: resHeaders };
  };

  return {
    server,
    kernel,
    port: actualPort,
    dispatch,
    close: async () => {
      if (shouldListen) {
        await new Promise<void>((resolve) => {
          server.close(() => resolve());
          server.closeAllConnections?.();
        });
      }
      await kernel.stop();
    },
  };
}

// Direct CLI boot
const isDirectCliBoot = (() => {
  if (!process.argv[1]) return false;
  try {
    return (
      fs.realpathSync(path.resolve(process.argv[1])) ===
      fs.realpathSync(path.resolve(__filename))
    );
  } catch {
    return path.resolve(process.argv[1]) === path.resolve(__filename);
  }
})();

if (isDirectCliBoot) {
  createNovelHarnessServer()
    .then((handle) => {
      console.log(`\n🎬 StoryCrew · 私享剧场 (Novel Harness) 已启动！`);
      console.log(`   访问地址：http://127.0.0.1:${handle.port}`);
      console.log(`   后台内核：DeepSeek Harness (@deepseek-ai/cordis) + SQLite Event-Sourcing\n`);

      let closing = false;
      const shutdown = (sig: string) => {
        if (closing) return;
        closing = true;
        console.log(`\n收到 ${sig}，正在优雅关闭服务与数据库...`);
        void handle
          .close()
          .then(() => process.exit(0))
          .catch(() => process.exit(1));
      };
      process.on('SIGINT', () => shutdown('SIGINT'));
      process.on('SIGTERM', () => shutdown('SIGTERM'));
    })
    .catch((err) => {
      console.error('启动失败:', err);
      process.exit(1);
    });
}
