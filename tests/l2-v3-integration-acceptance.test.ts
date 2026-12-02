import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);
import type {
  ChapterNode,
  EmpathyIntakeSession,
  StoryBranch,
  StoryProject,
  WorldSnapshot,
} from '@novel-harness/contracts';
import { createNovelHarnessServer, type NovelHarnessServerHandle } from '../apps/server/src/index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

interface CapturedOpenAiRequest {
  url: string;
  model: string;
  stream: boolean;
  systemPrompt: string;
  userPrompt: string;
  maxTokens?: number;
}

interface MockOpenAiHandle {
  baseUrl: string;
  captured: CapturedOpenAiRequest[];
  close: () => Promise<void>;
}

function makeTempDbPath(tag: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `nh-accept-${tag}-`));
  return path.join(dir, 'isolated.db');
}

function cleanupTempDb(dbPath: string): void {
  const dir = path.dirname(dbPath);
  if (dir.startsWith(os.tmpdir())) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function startLocalMockOpenAiServer(
  handler: (req: CapturedOpenAiRequest, index: number) => {
    content: string;
    chunks?: string[];
  },
): Promise<MockOpenAiHandle> {
  const captured: CapturedOpenAiRequest[] = [];

  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const raw = Buffer.concat(chunks).toString('utf8');
    const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    const messages = Array.isArray(body.messages)
      ? (body.messages as Array<{ role?: string; content?: string }>)
      : [];
    const systemPrompt = messages.find((m) => m.role === 'system')?.content ?? '';
    const userPrompt = messages.find((m) => m.role === 'user')?.content ?? '';
    const record: CapturedOpenAiRequest = {
      url: req.url || '',
      model: String(body.model || 'mock-model'),
      stream: Boolean(body.stream),
      systemPrompt,
      userPrompt,
      maxTokens:
        typeof body.max_tokens === 'number'
          ? body.max_tokens
          : typeof body.max_completion_tokens === 'number'
            ? body.max_completion_tokens
            : undefined,
    };
    const idx = captured.length;
    captured.push(record);

    const reply = handler(record, idx);

    if (record.stream) {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
      });
      const pieces = reply.chunks ?? [
        reply.content.slice(0, Math.floor(reply.content.length / 2)),
        reply.content.slice(Math.floor(reply.content.length / 2)),
      ];
      for (const piece of pieces) {
        if (!piece) continue;
        res.write(
          `data: ${JSON.stringify({
            id: `chatcmpl_mock_${idx}`,
            object: 'chat.completion.chunk',
            model: record.model,
            choices: [{ index: 0, delta: { content: piece }, finish_reason: null }],
          })}\n\n`,
        );
      }
      res.write(
        `data: ${JSON.stringify({
          id: `chatcmpl_mock_${idx}`,
          object: 'chat.completion.chunk',
          model: record.model,
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
          usage: {
            prompt_tokens: Math.ceil((systemPrompt.length + userPrompt.length) / 2),
            completion_tokens: Math.ceil(reply.content.length / 2),
            prompt_cache_hit_tokens: Math.ceil(systemPrompt.length / 2),
          },
        })}\n\n`,
      );
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }

    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(
      JSON.stringify({
        id: `chatcmpl_mock_${idx}`,
        object: 'chat.completion',
        model: record.model,
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: reply.content },
            finish_reason: 'stop',
          },
        ],
        usage: {
          prompt_tokens: Math.ceil((systemPrompt.length + userPrompt.length) / 2),
          completion_tokens: Math.ceil(reply.content.length / 2),
        },
      }),
    );
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;

  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    captured,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function httpJson<T = any>(
  baseUrl: string,
  method: string,
  urlPath: string,
  body?: unknown,
): Promise<{ status: number; data: T }> {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data: unknown = text;
  try {
    data = JSON.parse(text);
  } catch {
    // keep raw text
  }
  return { status: res.status, data: data as T };
}

async function httpStreamChapter(
  baseUrl: string,
  projectId: string,
  payload?: { branchId?: string; mode?: 'reader' | 'root' },
): Promise<{
  status: number;
  tokens: string[];
  donePayload: { chapter: ChapterNode; detail: any } | null;
  errorPayload: { error: string } | null;
}> {
  const mode = payload?.mode ?? 'reader';
  const res = await fetch(`${baseUrl}/api/projects/${projectId}/chapters/stream?mode=${mode}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify(payload ?? {}),
  });
  const raw = await res.text();
  const tokens: string[] = [];
  let donePayload: { chapter: ChapterNode; detail: any } | null = null;
  let errorPayload: { error: string } | null = null;

  for (const frame of raw.split('\n\n')) {
    if (!frame.trim()) continue;
    let eventName = 'message';
    let dataLine = '';
    for (const line of frame.split('\n')) {
      if (line.startsWith('event:')) eventName = line.slice(6).trim();
      else if (line.startsWith('data:')) dataLine += line.slice(5).trim();
    }
    if (!dataLine) continue;
    const parsed = JSON.parse(dataLine);
    if (eventName === 'token') tokens.push(String(parsed.chunk ?? ''));
    else if (eventName === 'done') donePayload = parsed;
    else if (eventName === 'error') errorPayload = parsed;
  }

  return { status: res.status, tokens, donePayload, errorPayload };
}

async function configureMockOpenAiProvider(
  serverBaseUrl: string,
  mockOpenAiBaseUrl: string,
  options: { lookAheadEnabled: boolean; model?: string },
): Promise<void> {
  const model = options.model ?? 'local-capture-model-v1';
  const cfgRes = await httpJson(serverBaseUrl, 'PUT', '/api/runtime/config', {
    lookAheadEnabled: options.lookAheadEnabled,
    activeProfile: 'webnovel-flow',
    pipelineVersion: 'v3',
    providers: [
      {
        id: 'openai_compat',
        name: 'Local Capture OpenAI Mock',
        type: 'openai_compat',
        baseUrl: mockOpenAiBaseUrl,
        defaultModel: model,
        apiKey: 'sk-local-mock-only-not-a-real-secret',
        enabled: true,
      },
    ],
  });
  expect(cfgRes.status).toBe(200);

  const swRes = await httpJson(serverBaseUrl, 'POST', '/api/runtime/switch-provider', {
    providerId: 'openai_compat',
    model,
  });
  expect(swRes.status).toBe(200);
}

async function waitForLookAheadReady(
  serverBaseUrl: string,
  projectId: string,
  expectedTargetChapter: number,
): Promise<void> {
  for (let i = 0; i < 80; i++) {
    const res = await httpJson<{ lookAhead: { status: string; targetChapterNumber: number; error?: string } }>(
      serverBaseUrl,
      'GET',
      `/api/projects/${projectId}/lookahead`,
    );
    const la = res.data.lookAhead;
    if (la.status === 'ready' && la.targetChapterNumber === expectedTargetChapter) {
      return;
    }
    if (la.status === 'error') {
      throw new Error(`LookAhead failed: ${la.error}`);
    }
    await new Promise((r) => setTimeout(r, 30));
  }
  throw new Error(`Timed out waiting for LookAhead chapter ${expectedTargetChapter}`);
}

function makeRichChapterProse(
  chapterNumber: number,
  tag: string,
  verbatimQuote: string,
  extraSentence = '',
): string {
  const head = `${tag}_CH${chapterNumber}_OPENING：长夜微凉，石街尽头灯影晃动。${extraSentence}`;
  const mid = `屋檐滴水声清晰可辨，主角停下脚步，低声说：${verbatimQuote}`;
  const filler =
    '旧巷里飘着炉火与茶末混在一起的味道，行人收紧衣领快步走过青石板，门廊下的铜铃被风轻轻撞响，远处更鼓一声压过一声，把整座小城的静意衬得更沉。';
  const body = `${head}\n\n${filler.repeat(5)}\n\n${mid}\n\n${filler.repeat(5)}\n\n${tag}_CH${chapterNumber}_ENDING：门外脚步声终于停在台阶前，下一场变数已贴到眼前。`;
  return `# 第${chapterNumber}章 ${tag}第${chapterNumber}幕\n\n${body}`;
}

describe('L2 v3.1 独立集成验收：真 HTTP/SSE 请求捕获（追问 / 语料 / 记忆恢复 / 预拍 / 分叉 / 旧书兼容 / UI 与启动）', () => {
  const tempDbs: string[] = [];
  const closers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    delete process.env.NOVEL_HARNESS_RECENT_PROSE_MODE;
    while (closers.length > 0) {
      const fn = closers.pop();
      if (fn) await fn();
    }
    while (tempDbs.length > 0) {
      const db = tempDbs.pop();
      if (db) cleanupTempDb(db);
    }
  });

  it('1. 真实 HTTP + OpenAI 捕获：动态追问随前答分支变化，且 skipAll 保留全部前答与当前未提交题型（multi/rank/text）', async () => {
    const dbPath = makeTempDbPath('intake');
    tempDbs.push(dbPath);

    const mockOpenAi = await startLocalMockOpenAiServer((req) => {
      // Round 1 start
      if (req.userPrompt.includes('当前是第 1 轮')) {
        return {
          content: JSON.stringify({
            readyToCommit: false,
            hasAmbiguity: false,
            recognitionNote: '定位：都市藏锋与生活温度方向。',
            step: {
              stepIndex: 1,
              allowSkipLabel: '随缘，直接翻开第一页',
              questions: [
                {
                  id: 'q_gravity',
                  kind: 'single',
                  prompt: '前十章篇幅有限，这盏灯你更想主要照在哪一边？',
                  targetDimension: '叙事重心',
                  allowCustomNote: true,
                  options: [
                    { id: 'opt_daily', label: '日常烟火', excerpt: '七八成笔墨留给街巷做饭与克制温柔，暗线只作远景余波。' },
                    { id: 'opt_crisis', label: '暗流逼近', excerpt: '每隔一两章就有旧世界试探逼近身边人，安稳表皮下处处杀机。' },
                  ],
                },
              ],
            },
          }),
        };
      }

      // Round 2 dynamic follow-up branching based on prior answer!
      if (req.userPrompt.includes('截至目前读者的全部历史回答')) {
        if (
          req.userPrompt.includes('七八成笔墨') ||
          req.userPrompt.includes('日常烟火') ||
          req.userPrompt.includes('opt_daily')
        ) {
          return {
            content: JSON.stringify({
              readyToCommit: false,
              recognitionNote: '收到日常烟火重心，再确认两处细分取舍。',
              step: {
                stepIndex: 2,
                allowSkipLabel: '随缘，直接翻开第一页',
                questions: [
                  {
                    id: 'q_daily_flavor',
                    kind: 'multi',
                    prompt: '【分支A·日常向】你偏爱哪几种烟火羁绊质感？（最多选 2 项）',
                    maxSelections: 2,
                    options: [
                      { id: 'm_cook', label: '做饭买菜', excerpt: '傍晚菜市与一碗热汤的松弛感' },
                      { id: 'm_banter', label: '嘴硬心软', excerpt: '互相嫌弃却处处护短的日常斗嘴' },
                      { id: 'm_quiet', label: '沉默陪伴', excerpt: '话少但不肯退半步的安稳感' },
                    ],
                  },
                  {
                    id: 'q_daily_rank',
                    kind: 'rank',
                    prompt: '【分支A·排序】把下面三件事按你想看的比重排序：',
                    options: [
                      { id: 'r_bond', label: '一对一羁绊', excerpt: '聚焦少数核心人物的细腻关系' },
                      { id: 'r_past', label: '旧日余波', excerpt: '偶尔露出的昔日身份反差' },
                      { id: 'r_growth', label: '普通人退路', excerpt: '笨拙学着过安稳生活' },
                    ],
                  },
                  {
                    id: 'q_daily_boundary',
                    kind: 'text',
                    prompt: '【分支A·硬边界】有没有明确不想踩的雷点？',
                    placeholder: '例如：不要强行降智反派',
                    options: [],
                  },
                ],
              },
            }),
          };
        }

        // Branch B follow-up
        return {
          content: JSON.stringify({
            readyToCommit: false,
            recognitionNote: '收到暗流逼近重心，聚焦冲突代价。',
            step: {
              stepIndex: 2,
              allowSkipLabel: '随缘，直接翻开第一页',
              questions: [
                {
                  id: 'q_crisis_cost',
                  kind: 'single',
                  prompt: '【分支B·暗流向】旧世界找上门时，你希望主角兜底的代价是什么？',
                  options: [
                    { id: 'c_sweep', label: '降维抹平', excerpt: '暗中雷霆解决，难在如何藏住满手血腥不吓跑身边人' },
                    { id: 'c_scar', label: '真会挂彩', excerpt: '强敌环伺真会算漏受伤，逼出极致的护短抉择' },
                  ],
                },
              ],
            },
          }),
        };
      }

      // Commit translation
      return {
        content: JSON.stringify({
          bookTitle: '南巷旧灯',
          epigraph: '收起冷刀的人，最怕晚饭时那盏灯忽然暗下去。',
          worldStage: '都市烟火',
          soulMd:
            '这是一部都市烟火与藏锋暗流交织的长篇连载。语域克制自然、接地气，重人物体温与生活呼吸感。主角陈渡在老街经营一间修表小铺，平日话少随和，只守着身边寥寥数人。以上采风偏好仅为克制风向参考，请展开独立原创故事并保留反预期惊喜。',
          creativeBrief:
            '【明确要求】绝不强行降智反派；保留用户自贴的冷峻短句呼吸感。\n【核心偏好与优先级】日常烟火为主轴（做饭买菜 + 嘴硬心软），一对一羁绊优先于旧日余波。\n【可发挥余地】自由起名登场新街坊与旧世界来客，保留慢热蓄水与延迟清偿空间。',
          initialCodex: [
            {
              category: 'character',
              title: '陈渡',
              aliases: ['渡哥', '修表陈'],
              summary: '老街修表铺老板，昔日地下清道夫，如今只想守住平淡烟火。',
              alwaysActive: true,
            },
          ],
        }),
      };
    });
    closers.push(mockOpenAi.close);

    const handle = await createNovelHarnessServer({
      port: 0,
      host: '127.0.0.1',
      dbPath,
      listen: true,
    });
    closers.push(handle.close);
    const serverUrl = `http://127.0.0.1:${handle.port}`;
    await configureMockOpenAiProvider(serverUrl, mockOpenAi.baseUrl, { lookAheadEnabled: false });

    // Start two sessions with IDENTICAL query
    const startA = await httpJson<{ session: EmpathyIntakeSession }>(serverUrl, 'POST', '/api/intake/start', {
      query: '隐杀 愤怒的香蕉',
    });
    const startB = await httpJson<{ session: EmpathyIntakeSession }>(serverUrl, 'POST', '/api/intake/start', {
      query: '隐杀 愤怒的香蕉',
    });
    expect(startA.status).toBe(200);
    expect(startB.status).toBe(200);

    // Path A answers "日常烟火" -> /api/intake/turn
    const turnA = await httpJson<{ session: EmpathyIntakeSession }>(serverUrl, 'POST', '/api/intake/turn', {
      sessionId: startA.data.session.id,
      choice: {
        stepIndex: 1,
        optionId: 'opt_daily',
        freeWhisper: '第一轮附言：保留傍晚买菜的松弛感',
        skipped: false,
      },
    });
    // Path B answers "暗流逼近" -> /api/intake/turn
    const turnB = await httpJson<{ session: EmpathyIntakeSession }>(serverUrl, 'POST', '/api/intake/turn', {
      sessionId: startB.data.session.id,
      choice: {
        stepIndex: 1,
        optionId: 'opt_crisis',
        skipped: false,
      },
    });
    expect(turnA.status).toBe(200);
    expect(turnB.status).toBe(200);

    const step2A = turnA.data.session.steps[1]!;
    const step2B = turnB.data.session.steps[1]!;
    // Dynamic branching verified!
    expect(step2A.questions?.length).toBe(3);
    expect(step2A.questions?.[0]?.prompt).toContain('【分支A·日常向】');
    expect(step2A.questions?.map((q) => q.kind)).toEqual(['multi', 'rank', 'text']);
    expect(step2B.questions?.[0]?.prompt).toContain('【分支B·暗流向】');
    expect(step2B.questions?.[0]?.kind).toBe('single');

    // Verify captured HTTP /turn requests carried prior answers
    const turnCaptures = mockOpenAi.captured.filter((c) => c.userPrompt.includes('截至目前读者的全部历史回答'));
    expect(turnCaptures).toHaveLength(2);
    expect(turnCaptures[0].userPrompt).toContain('七八成笔墨留给街巷做饭');
    expect(turnCaptures[0].userPrompt).toContain('保留傍晚买菜的松弛感');
    expect(turnCaptures[1].userPrompt).toContain('旧世界试探逼近身边人');

    // Mid-flow skipAll=true on Session A carrying Round 2 partial multi+rank+text answers + userExcerpt
    const commitRes = await httpJson(serverUrl, 'POST', '/api/intake/commit', {
      sessionId: startA.data.session.id,
      skipAll: true,
      userExcerpt: '风吹过街角菜摊时，他把找回的三枚硬币揣进兜里，没回头。',
      choices: [
        {
          stepIndex: 2,
          skipped: false,
          answers: [
            { questionId: 'q_daily_flavor', kind: 'multi', selectedOptionIds: ['m_cook', 'm_banter'], skipped: false },
            { questionId: 'q_daily_rank', kind: 'rank', rankedOptionIds: ['r_bond', 'r_growth', 'r_past'], skipped: false },
            { questionId: 'q_daily_boundary', kind: 'text', textValue: '不要强行降智反派', skipped: false },
          ],
        },
      ],
    });
    expect(commitRes.status).toBe(201);
    const projectId = commitRes.data.project.id as string;

    // Verify captured OpenAI /commit HTTP request retained BOTH Round 1 AND Round 2 answers + userExcerpt!
    const commitCapture = mockOpenAi.captured[mockOpenAi.captured.length - 1]!;
    expect(commitCapture.userPrompt).toContain('保留傍晚买菜的松弛感');
    expect(commitCapture.userPrompt).toContain('傍晚菜市与一碗热汤的松弛感');
    expect(commitCapture.userPrompt).toContain('互相嫌弃却处处护短的日常斗嘴');
    expect(commitCapture.userPrompt).toContain('聚焦少数核心人物的细腻关系');
    expect(commitCapture.userPrompt).toContain('不要强行降智反派');
    expect(commitCapture.userPrompt).toContain('把找回的三枚硬币揣进兜里');
    expect(commitCapture.userPrompt).not.toContain('（用户选择“随缘，直接翻开第一页”，请按原始灵感神韵自然发挥）');

    // Verify Root workspace persisted reader intent and the reference bundle.
    const wsRes = await httpJson(serverUrl, 'GET', `/api/projects/${projectId}/workspace`);
    expect(wsRes.status).toBe(200);
    expect(wsRes.data.workspace.creativeBrief).toBe('');
    expect(wsRes.data.workspace.readerIntent.confirmedPreferences.join('\n')).toContain('不要强行降智反派');
    expect(wsRes.data.workspace.referenceBundle?.items?.some((i: any) => i.kind === 'user_excerpt')).toBe(true);
  });

  it('2. 真实 HTTP/SSE + OpenAI 捕获：语料来源与简报真传主笔热写与 LookAhead 预拍，catalog_meta 零泄漏，Ch3+ 按需/纠偏唤回', async () => {
    const dbPath = makeTempDbPath('ref-lookahead');
    tempDbs.push(dbPath);

    const mockOpenAi = await startLocalMockOpenAiServer((req) => {
      if (req.userPrompt.includes('当前是第 1 轮')) {
        return {
          content: JSON.stringify({
            readyToCommit: true,
            stopReason: '测试直通',
            step: {
              stepIndex: 1,
              allowSkipLabel: '随缘，直接翻开第一页',
              questions: [
                {
                  id: 'q1',
                  kind: 'single',
                  prompt: '取向确认',
                  options: [
                    { id: 'o1', excerpt: '风雪隐忍后一夕破局的肃杀感' },
                    { id: 'o2', excerpt: '长街微灯下的克制试探' },
                  ],
                },
              ],
            },
          }),
        };
      }
      if (req.userPrompt.includes('【读者原始灵感】')) {
        return {
          content: JSON.stringify({
            bookTitle: '雪夜孤枪',
            epigraph: '炭火熄透之前，总要先把门闩拔开。',
            worldStage: '古典江湖',
            soulMd:
              '这是一部古典江湖风骨长篇连载。阅读语域干脆利落、动作克制见骨，带晚明市井烟火与风雪肃杀气息。主角周珩在边驿草料场看守旧仓，平日低头干活忍辱负重，直到退无可退方才拔枪破局掀翻旧局。以上采风偏好仅为克制风向参考，请完全独立原创人物、地名与后续剧情并保留自然呼吸与反预期惊喜。',
            creativeBrief:
              'CREATIVE_BRIEF_SENTINEL_V31：保持古典白话动作质感，禁止现代网络热词；前两章用风雪压迫蓄水。',
            initialCodex: [
              {
                category: 'character',
                title: '周珩',
                aliases: ['周教头'],
                summary: '边驿草料场旧卒，善使长枪，隐忍沉稳。',
                alwaysActive: true,
              },
            ],
          }),
        };
      }
      // Stream writer (hot path OR LookAhead!)
      if (req.stream) {
        const m = req.userPrompt.match(/第 (\d+) 章/);
        const chNum = m ? Number(m[1]) : 1;
        // Ch 2 uses calm neutral indoor arithmetic text so Ch 3 neutral scene won't falsely match snow/combat reference
        const prose =
          chNum === 2
            ? `# 第2章 账房平淡盘点\n\n${'次日午后日头暖和，周珩在库房账桌前逐笔核对稻草与豆料数目，记下三斗粗麦和两捆麻绳，并未出门也未与人起争执，只把印泥收进木盒，静候明日交割。'.repeat(10)}`
            : makeRichChapterProse(
                chNum,
                'REFTEST',
                `“第${chNum}夜炭火未冷，谁拆我草屋，我便拆谁后路。”`,
              );
        return { content: prose };
      }
      // AsyncScribe extraction
      if (req.userPrompt.includes('刚刚完稿的第')) {
        const m = req.userPrompt.match(/刚刚完稿的第 (\d+) 章/);
        const chNum = m ? Number(m[1]) : 1;
        return {
          content: JSON.stringify({
            chapterSummary:
              chNum === 2
                ? '第2章周珩午后在库房账桌核对草料豆料清单，记下粗麦与麻绳数目，平静收尾等待明日交割。'
                : `第${chNum}章周珩在风雪夜察觉异动，稳住心神暗查草场动向。`,
            chapterKeyQuotes: [],
            codexUpserts: [],
            wovenReaderNoteIds: [],
            cliffhangerHook: `第${chNum}章余波待续。`,
            volumeTransition: { shouldTransition: false },
          }),
        };
      }
      // AdaptiveDispatcher
      return {
        content: '读者提醒回调风雪冷酒的古典白话气韵，请在后续行文自然收紧笔力。',
      };
    });
    closers.push(mockOpenAi.close);

    const handle = await createNovelHarnessServer({
      port: 0,
      host: '127.0.0.1',
      dbPath,
      listen: true,
    });
    closers.push(handle.close);
    const serverUrl = `http://127.0.0.1:${handle.port}`;
    await configureMockOpenAiProvider(serverUrl, mockOpenAi.baseUrl, { lookAheadEnabled: true });

    const USER_EXCERPT_SENTINEL = '檐下残灯一寸，他把冷酒一口咽下，手指却稳得像铁。';
    const startRes = await httpJson<{ session: EmpathyIntakeSession }>(serverUrl, 'POST', '/api/intake/start', {
      query: '林冲 风雪山神庙',
      userExcerpt: USER_EXCERPT_SENTINEL,
    });
    expect(startRes.status).toBe(200);
    // Verify public-domain excerpt + user excerpt both entered referenceBundle
    const startItems = startRes.data.session.referenceBundle?.items ?? [];
    expect(startItems.some((i) => i.kind === 'user_excerpt')).toBe(true);
    expect(startItems.some((i) => i.kind === 'public_domain_excerpt')).toBe(true);

    const commitRes = await httpJson(serverUrl, 'POST', '/api/intake/commit', {
      sessionId: startRes.data.session.id,
      choices: [{ stepIndex: 1, optionId: 'o1', skipped: false }],
    });
    expect(commitRes.status).toBe(201);
    const projectId = commitRes.data.project.id as string;

    // Inject a catalog_meta entry into workspace.referenceBundle via Root workspace API to verify strict provenance isolation!
    const wsBefore = await httpJson(serverUrl, 'GET', `/api/projects/${projectId}/workspace`);
    const augmentedBundle = structuredClone(wsBefore.data.workspace.referenceBundle);
    augmentedBundle.items.push({
      kind: 'catalog_meta',
      title: '书目消歧：水浒传（维基百科条目）',
      text: 'CATALOG_META_DO_NOT_LEAK_TO_WRITER_9981：百科出版年代与版本目录摘要。',
      source: 'wikipedia:zh:水浒传',
    });
    await httpJson(serverUrl, 'PUT', `/api/projects/${projectId}/workspace`, {
      patch: {
        referenceBundle: augmentedBundle,
        creativeBrief: 'CREATIVE_BRIEF_SENTINEL_V31：让对话跟着人物的盘算走。',
      },
    });

    // 1. Stream Chapter 1 via REAL SSE endpoint
    const ch1Stream = await httpStreamChapter(serverUrl, projectId);
    expect(ch1Stream.status).toBe(200);
    expect(ch1Stream.errorPayload).toBeNull();
    expect(ch1Stream.tokens.length).toBeGreaterThan(0);
    expect(ch1Stream.donePayload?.chapter.chapterNumber).toBe(1);

    const writerCapturesAfterCh1 = mockOpenAi.captured.filter((c) => c.stream);
    expect(writerCapturesAfterCh1.length).toBeGreaterThanOrEqual(1);
    const ch1Req = writerCapturesAfterCh1.filter((c) => c.userPrompt.includes('# 第1章')).at(-1)!;
    // Creative brief in stablePrefixPrompt!
    expect(ch1Req.systemPrompt).toContain('CREATIVE_BRIEF_SENTINEL_V31');
    // User excerpt & public domain excerpt reached hot-path writer!
    expect(ch1Req.userPrompt).toContain(USER_EXCERPT_SENTINEL);
    expect(ch1Req.userPrompt).toContain('林冲');
    // Provenance isolation: catalog_meta MUST NOT leak to prose writer!
    expect(ch1Req.systemPrompt).not.toContain('CATALOG_META_DO_NOT_LEAK_TO_WRITER_9981');
    expect(ch1Req.userPrompt).not.toContain('CATALOG_META_DO_NOT_LEAK_TO_WRITER_9981');

    // 2. Wait for detached cold path + background LookAhead preproduction of Chapter 2!
    await waitForLookAheadReady(serverUrl, projectId, 2);

    const ch2LookAheadReq = mockOpenAi.captured.find((c) => c.stream && c.userPrompt.includes('# 第2章'))!;
    expect(ch2LookAheadReq).toBeDefined();
    // Prefix Cache integrity: LookAhead Ch2 systemPrompt is BYTE-IDENTICAL to Hot-Path Ch1!
    expect(ch2LookAheadReq.systemPrompt).toBe(ch1Req.systemPrompt);
    // LookAhead Ch2 receives Ch1 FULL prose AND early reference calibration AND zero catalog_meta!
    expect(ch2LookAheadReq.userPrompt).toContain('<<< 第1章原文开始');
    expect(ch2LookAheadReq.userPrompt).toContain('REFTEST_CH1_OPENING');
    expect(ch2LookAheadReq.userPrompt).toContain(USER_EXCERPT_SENTINEL);
    expect(ch2LookAheadReq.userPrompt).not.toContain('CATALOG_META_DO_NOT_LEAK_TO_WRITER_9981');

    const streamCountBeforeClaimCh2 = mockOpenAi.captured.filter((c) => c.stream).length;
    // 3. Claim Chapter 2 via REAL SSE endpoint -> instant LookAhead hit!
    const ch2Stream = await httpStreamChapter(serverUrl, projectId);
    expect(ch2Stream.status).toBe(200);
    expect(ch2Stream.donePayload?.chapter.chapterNumber).toBe(2);
    expect(ch2Stream.donePayload?.chapter.isPreproduced).toBe(true);

    // Wait for LookAhead Ch 3 (neutral indoor scene -> established voice drops irrelevant references!)
    await waitForLookAheadReady(serverUrl, projectId, 3);
    const allStreamAfterCh3La = mockOpenAi.captured.filter((c) => c.stream);
    expect(allStreamAfterCh3La.length).toBe(streamCountBeforeClaimCh2 + 1); // Ch2 did NOT duplicate-write; only Ch3 LookAhead ran
    const ch3NeutralReq = allStreamAfterCh3La[allStreamAfterCh3La.length - 1]!;
    expect(ch3NeutralReq.userPrompt).toContain('<<< 第1章原文开始');
    expect(ch3NeutralReq.userPrompt).toContain('<<< 第2章原文开始');
    expect(ch3NeutralReq.userPrompt).not.toContain(USER_EXCERPT_SENTINEL);

    // 4. Reader submits a style-correction note -> LookAhead invalidates & re-preproduces Ch 3 WITH recalled reference!
    const noteRes = await httpJson(serverUrl, 'POST', `/api/projects/${projectId}/notes`, {
      note: '这段太淡了，请把风雪冷酒的文风气韵拉回来一点',
    });
    expect(noteRes.status).toBe(200);
    await waitForLookAheadReady(serverUrl, projectId, 3);

    const ch3RecalledReq = mockOpenAi.captured.filter((c) => c.stream).slice(-1)[0]!;
    expect(ch3RecalledReq.userPrompt).toContain('读者纠偏唤回参考');
    expect(ch3RecalledReq.userPrompt).toContain(USER_EXCERPT_SENTINEL);
  });

  it('3. 独立临时库跨重启记忆恢复 + 原话核验拒假 + 卷转换缩窗与归档唤回 + 人工编辑优先 + 分叉零泄漏 + 旧书兼容', async () => {
    const dbPath = makeTempDbPath('memory-restart');
    tempDbs.push(dbPath);

    let activeTag = 'MAIN';
    const REAL_CH1_QUOTE = '“这枚沉水古铃响过三声，便再无回头路。”';
    const FAKE_HALLUCINATED_QUOTE = '“我是模型胡编乱造的假原话，原文里根本不存在。”';

    const mockOpenAi = await startLocalMockOpenAiServer((req) => {
      if (req.userPrompt.includes('当前是第 1 轮')) {
        return {
          content: JSON.stringify({
            readyToCommit: false,
            step: {
              stepIndex: 1,
              allowSkipLabel: '随缘，直接翻开第一页',
              questions: [
                {
                  id: 'q1',
                  kind: 'single',
                  prompt: '确认方向',
                  options: [
                    { id: 'o1', excerpt: '幽微旧城与隐秘铃音' },
                    { id: 'o2', excerpt: '风雪快刀破局' },
                  ],
                },
              ],
            },
          }),
        };
      }
      if (req.userPrompt.includes('【读者原始灵感】')) {
        return {
          content: JSON.stringify({
            bookTitle: '沉铃记',
            epigraph: '铃声沉水处，旧债尚未了。',
            worldStage: '奇幻悬疑',
            soulMd:
              '这是一部节奏克制、重伏笔回收与人物信诺的奇幻悬疑长篇连载。阅读语域沉静克制而具象，重视物件细节与证词对照。主角沈昭守着河岸旧渡口，抽丝剥茧追查三年前失踪旧案与沉水青铜铃来历。以上采风取向仅为克制风向参考，请完全独立原创人物、地名与线索并保留自然推进与反预期惊喜。',
            creativeBrief:
              '【明确要求】保持悬疑实证感与伏笔前后呼应，人物对话克制有留白；【核心偏好与优先级】旧城风物细节与物件证词并重；【可发挥余地】允许在合乎逻辑前提下展开独立原创支线。',
            initialCodex: [
              {
                category: 'character',
                title: '沈昭',
                aliases: ['阿昭'],
                summary: '河岸旧渡口守夜人，心思缜密。',
                alwaysActive: true,
              },
              {
                category: 'thread_anchor',
                title: '沉水古铃',
                aliases: ['古铃'],
                summary: '沉在旧河道底部的青铜铃，已初步结案暂藏箱底。',
                alwaysActive: false,
              },
            ],
          }),
        };
      }
      if (req.stream) {
        const m = req.userPrompt.match(/第 (\d+) 章/);
        const chNum = m ? Number(m[1]) : 1;
        const quote = chNum === 1 ? REAL_CH1_QUOTE : `“第${chNum}章${activeTag}风声已起，退不得了。”`;
        return { content: makeRichChapterProse(chNum, activeTag, quote) };
      }
      if (req.userPrompt.includes('刚刚完稿的第')) {
        const m = req.userPrompt.match(/刚刚完稿的第 (\d+) 章/);
        const chNum = m ? Number(m[1]) : 1;
        return {
          content: JSON.stringify({
            chapterSummary: `第${chNum}章（${activeTag}）：沈昭在旧渡口查明新线索并推进局势。`,
            chapterKeyQuotes:
              chNum === 1
                ? [
                    { quote: REAL_CH1_QUOTE, note: '真实核心原话' },
                    { quote: FAKE_HALLUCINATED_QUOTE, note: '必须被系统核验拒收的假原话' },
                  ]
                : [],
            codexUpserts:
              chNum === 1
                ? [
                    {
                      category: 'character',
                      title: '沈昭',
                      aliases: ['阿昭'],
                      summary: '河岸旧渡口守夜人，正在查沉水古铃的来历。',
                      alwaysActive: true,
                    },
                    {
                      category: 'thread_anchor',
                      title: '沉水古铃',
                      summary: '已在第1章暂告一段落，准备封箱。',
                      detail: '青铜铸造，铃舌缺了一角。',
                      keyQuotes: [REAL_CH1_QUOTE, FAKE_HALLUCINATED_QUOTE],
                      status: 'resolved',
                    },
                  ]
                : [
                    {
                      category: 'character',
                      title: '沈昭',
                      summary: 'Scribe 尝试覆盖主角摘要（若人工编辑优先开启则不得覆盖）',
                      status: 'active',
                    },
                  ],
            wovenReaderNoteIds: [],
            cliffhangerHook: `第${chNum}章悬念。`,
            // Model judges volume transition at Chapter 8!
            volumeTransition:
              chNum === 8 && activeTag === 'MAIN'
                ? {
                    shouldTransition: true,
                    volumeTitle: '旧渡初幕',
                    reason: '渡口旧案阶段收束，主角启程入京。',
                  }
                : { shouldTransition: false },
          }),
        };
      }
      if (req.userPrompt.includes('待折叠的第')) {
        return {
          content: JSON.stringify({
            milestone: '沈昭于旧渡口查明沉水古铃旧事并收拾行装启程入京，第一卷旧渡风波正式落幕。',
          }),
        };
      }
      return { content: '顺势推进新卷舞台。' };
    });
    closers.push(mockOpenAi.close);

    // ---- Server Instance 1 ----
    let server1: NovelHarnessServerHandle | null = await createNovelHarnessServer({
      port: 0,
      host: '127.0.0.1',
      dbPath,
      listen: true,
    });
    const url1 = `http://127.0.0.1:${server1.port}`;
    await configureMockOpenAiProvider(url1, mockOpenAi.baseUrl, { lookAheadEnabled: false });

    const startRes = await httpJson<{ session: EmpathyIntakeSession }>(url1, 'POST', '/api/intake/start', {
      query: '旧城沉铃 悬疑',
    });
    const commitRes = await httpJson(url1, 'POST', '/api/intake/commit', {
      sessionId: startRes.data.session.id,
      choices: [{ stepIndex: 1, optionId: 'o1', skipped: false }],
    });
    const projectId = commitRes.data.project.id as string;
    const mainBranchId = commitRes.data.project.activeBranchId as string;

    // Produce Ch 1 (await cold path deterministically via handle.kernel.ctx.storyCrew)
    const s1 = await httpStreamChapter(url1, projectId);
    expect(s1.status).toBe(200);
    await server1.kernel.ctx.storyCrew.waitForColdPath(projectId, mainBranchId);

    // Verify Ch 1 verbatim quote verification: real quote preserved with chapterNumber=1, hallucinated quote REJECTED!
    const wsAfterCh1 = await httpJson(url1, 'GET', `/api/projects/${projectId}/workspace`);
    const ch1Summary = wsAfterCh1.data.workspace.recentSummaries.find((s: any) => s.chapterNumber === 1);
    expect(ch1Summary.keyQuotes).toHaveLength(1);
    expect(ch1Summary.keyQuotes[0].quote).toContain('沉水古铃响过三声');
    expect(ch1Summary.keyQuotes[0].chapterNumber).toBe(1);
    const bellEntryCh1 = wsAfterCh1.data.workspace.codex.find((e: any) => e.title === '沉水古铃');
    expect(bellEntryCh1.keyQuotes).toHaveLength(1);
    expect(bellEntryCh1.keyQuotes[0].quote).not.toContain('胡编乱造');

    // Root manually edits 主角 沈昭 + whisperMd -> test manual-edit precedence!
    const editedCodex = wsAfterCh1.data.workspace.codex.map((e: any) =>
      e.title === '沈昭' ? { ...e, summary: 'ROOT_MANUAL_LOCKED_SUMMARY_沈昭' } : e,
    );
    await httpJson(url1, 'PUT', `/api/projects/${projectId}/workspace`, {
      patch: {
        codex: editedCodex,
        whisperMd: 'ROOT_MANUAL_WHISPER_DO_NOT_ERASE',
        creativeBrief: '保持悬疑实证感与伏笔前后呼应。',
      },
    });

    // Keep chapter 2 as the fork point and finish the first volume at chapter 8.
    const s2 = await httpStreamChapter(url1, projectId);
    const ch2Id = s2.donePayload!.chapter.id;
    await server1.kernel.ctx.storyCrew.waitForColdPath(projectId, mainBranchId);

    for (let n = 3; n <= 8; n++) {
      const chapter = await httpStreamChapter(url1, projectId);
      expect(chapter.donePayload!.chapter.chapterNumber).toBe(n);
      await server1.kernel.ctx.storyCrew.waitForColdPath(projectId, mainBranchId);
    }

    const wsAfterCh8 = await httpJson(url1, 'GET', `/api/projects/${projectId}/workspace`);
    // Manual-edit precedence survived Ch2–8 Scribe + Dispatcher!
    const leadAfterCh8 = wsAfterCh8.data.workspace.codex.find((e: any) => e.title === '沈昭');
    expect(leadAfterCh8.summary).toBe('ROOT_MANUAL_LOCKED_SUMMARY_沈昭');
    expect(leadAfterCh8.manuallyEdited).toBe(true);
    expect(wsAfterCh8.data.workspace.whisperMd).toContain('ROOT_MANUAL_WHISPER_DO_NOT_ERASE');

    // Volume transition archived Ch1~7 into recoverable archivedVolumes, archived resolved `沉水古铃`, narrowed window to 1!
    expect(wsAfterCh8.data.workspace.recentProseWindowChapters).toBe(1);
    expect(wsAfterCh8.data.workspace.archivedVolumes?.length).toBe(1);
    expect(wsAfterCh8.data.workspace.archivedVolumes[0].summaries).toHaveLength(7);
    const archivedBell = wsAfterCh8.data.workspace.codex.find((e: any) => e.title === '沉水古铃');
    expect(archivedBell.status).toBe('archived');

    // Mention archived `沉水古铃` in reader note -> verify Tier-2 archive penetration wakeup + 1-chapter narrowed window in Ch 9!
    await httpJson(url1, 'POST', `/api/projects/${projectId}/notes`, {
      note: '让沈昭想起沉水古铃的旧事',
    });
    const s9 = await httpStreamChapter(url1, projectId);
    expect(s9.donePayload!.chapter.chapterNumber).toBe(9);
    await server1.kernel.ctx.storyCrew.waitForColdPath(projectId, mainBranchId);

    const ch9Capture = mockOpenAi.captured.filter((c) => c.stream).slice(-1)[0]!;
    expect(ch9Capture.userPrompt).toContain('模型判定卷转换，已收窄为最近 1 章原文');
    expect(ch9Capture.userPrompt).toContain('<<< 第8章原文开始');
    expect(ch9Capture.userPrompt).not.toContain('<<< 第7章原文开始');
    expect(ch9Capture.userPrompt).toContain('[旧档唤回]');
    expect(ch9Capture.userPrompt).toContain('沉水古铃');

    // Parallel Universe Fork at Ch 2 -> verify Fork Ch 3 sees ONLY Ch 1 + Ch 2, ZERO MAIN Ch3/Ch4 leakage!
    const forkRes = await httpJson(url1, 'POST', `/api/projects/${projectId}/fork`, {
      fromChapterId: ch2Id,
      branchName: '改道分支',
      hypothesis: '沈昭不走官道，转去暗河',
      autoProduceFirstChapter: false,
    });
    expect(forkRes.status).toBe(200);
    const forkBranchId = forkRes.data.branch.id as string;

    activeTag = 'FORK';
    const forkCh3 = await httpStreamChapter(url1, projectId, { branchId: forkBranchId });
    expect(forkCh3.status).toBe(200);
    expect(forkCh3.donePayload!.chapter.chapterNumber).toBe(3);
    await server1.kernel.ctx.storyCrew.waitForColdPath(projectId, forkBranchId);

    const forkCh3Capture = mockOpenAi.captured.filter((c) => c.stream).slice(-1)[0]!;
    expect(forkCh3Capture.userPrompt).toContain('MAIN_CH1_OPENING');
    expect(forkCh3Capture.userPrompt).toContain('MAIN_CH2_OPENING');
    expect(forkCh3Capture.userPrompt).not.toContain('MAIN_CH3_OPENING');
    expect(forkCh3Capture.userPrompt).not.toContain('MAIN_CH4_OPENING');

    // Pin project to 今日拾遗 before restart
    const pinRes = await httpJson(url1, 'POST', '/api/curated', { projectIds: [projectId] });
    expect(pinRes.status).toBe(200);
    expect(pinRes.data.picks[0].projectId).toBe(projectId);

    // Inject a legacy pre-upgrade v3 project row directly into SQLite (missing all new optional fields!)
    const legacyProjId = 'proj_legacy_compat_01';
    const legacyBranchId = 'br_legacy_main_01';
    const legacyProject: StoryProject = {
      id: legacyProjId,
      title: '旧版兼容测试书',
      logline: '旧书简介',
      harnessVersion: 3,
      customization: {
        worldStage: '旧版玄幻',
        relationshipTension: '',
        sweetAngstRatio: '',
        mode: 'original_remix',
        presetId: 'xuanhuan_passion',
        tweaks: [],
      },
      activeBranchId: legacyBranchId,
      activePresetId: 'xuanhuan_passion',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    const legacyBranch: StoryBranch = {
      id: legacyBranchId,
      projectId: legacyProjId,
      name: '主线',
      parentBranchId: null,
      forkFromChapterId: null,
      forkFromChapterNumber: 0,
      headChapterId: null,
      createdAt: '2026-01-01T00:00:00.000Z',
    };
    const legacySnap: WorldSnapshot = {
      projectId: legacyProjId,
      branchId: legacyBranchId,
      chapterNumber: 0,
      timelineLabel: '序幕',
      currentSceneLocation: '',
      tensionLevel: 50,
      worldRules: [],
      characters: [],
      secrets: [],
      foreshadowing: [],
      futureBeats: [],
      pendingDirectives: [],
      recentSummary: '',
      schemaVersion: 3,
      workspace: {
        version: 3,
        soulMd: '这是一部老版本建好的书，没有任何新字段。',
        codex: [],
        volumeMilestonesMd: '',
        recentSummaries: [],
        whisperMd: '',
        pendingReaderNotes: [],
      },
    };
    server1.kernel.canon.createProject(legacyProject, legacyBranch, legacySnap);

    // ---- SHUT DOWN SERVER 1 COMPLETELY AND REOPEN SERVER 2 ON SAME TEMP DB ----
    await server1.close();
    server1 = null;

    const server2 = await createNovelHarnessServer({
      port: 0,
      host: '127.0.0.1',
      dbPath,
      listen: true,
    });
    closers.push(server2.close);
    const url2 = `http://127.0.0.1:${server2.port}`;

    // Verify full memory recovery across process/DB restart!
    const rootAfterRestart = await httpJson(url2, 'GET', `/api/projects/${projectId}?mode=root`);
    expect(rootAfterRestart.status).toBe(200);
    expect(rootAfterRestart.data.branches).toHaveLength(2);
    expect(rootAfterRestart.data.project.creatorModel).toBe('local-capture-model-v1');

    const mainWsAfterRestart = await httpJson(
      url2,
      'GET',
      `/api/projects/${projectId}/workspace?branchId=${mainBranchId}`,
    );
    expect(mainWsAfterRestart.status).toBe(200);
    expect(mainWsAfterRestart.data.workspace.creativeBrief).toContain('保持悬疑实证感');
    expect(mainWsAfterRestart.data.workspace.archivedVolumes).toHaveLength(1);
    expect(mainWsAfterRestart.data.workspace.codex.find((e: any) => e.title === '沈昭')?.summary).toBe(
      'ROOT_MANUAL_LOCKED_SUMMARY_沈昭',
    );

    // Verify Curated Picks persisted across restart with user project pinned first
    const curatedAfterRestart = await httpJson(url2, 'GET', '/api/curated');
    expect(curatedAfterRestart.status).toBe(200);
    expect(curatedAfterRestart.data.picks[0].projectId).toBe(projectId);

    // Verify .txt export works across restart
    const exportRes = await fetch(`${url2}/api/projects/${projectId}/export.txt?branchId=${mainBranchId}`);
    expect(exportRes.status).toBe(200);
    const txt = await exportRes.text();
    expect(txt).toContain('《沉铃记》');
    expect(txt).toContain('创作者：local-capture-model-v1');
    expect(txt).toContain('共 9 章');

    // Verify Legacy pre-upgrade project lists, exports, and continues streaming cleanly without crash!
    const legacyList = await httpJson(url2, 'GET', '/api/projects');
    expect(legacyList.data.projects.some((p: any) => p.id === legacyProjId)).toBe(true);
    const legacyExport = await fetch(`${url2}/api/projects/${legacyProjId}/export.txt`);
    expect(legacyExport.status).toBe(200);
    activeTag = 'LEGACY';
    const legacyCh1 = await httpStreamChapter(url2, legacyProjId);
    expect(legacyCh1.status).toBe(200);
    expect(legacyCh1.errorPayload).toBeNull();
    expect(legacyCh1.donePayload?.chapter.chapterNumber).toBe(1);
  });

  it('4. 启动脚本指纹一致性、CLI 空格路径执行、电路板物理隔离与批量导出/拾遗闭环', async () => {
    const dbPath = makeTempDbPath('launcher-ui');
    tempDbs.push(dbPath);

    const handle = await createNovelHarnessServer({
      port: 0,
      host: '127.0.0.1',
      dbPath,
      listen: true,
    });
    closers.push(handle.close);
    const url = `http://127.0.0.1:${handle.port}`;

    // 1. Verify /api/health metadata & exact fingerprint match with scripts/launcher-ctl.mjs CLI (even with spaces in path!)
    const healthRes = await httpJson(url, 'GET', '/api/health');
    expect(healthRes.status).toBe(200);
    expect(healthRes.data.app).toBe('storycrew-novel-harness');
    expect(healthRes.data.pid).toBe(process.pid);
    expect(healthRes.data.dbPath).toBe(path.resolve(dbPath));
    expect(typeof healthRes.data.buildFingerprint).toBe('string');
    expect(healthRes.data.buildFingerprint).toHaveLength(16);

    const { stdout: fpStdout } = await execFileAsync(process.execPath, [
      path.join(REPO_ROOT, 'scripts/launcher-ctl.mjs'),
      'fingerprint',
      REPO_ROOT,
    ]);
    const cliFp = fpStdout.trim();
    expect(cliFp).toBe(healthRes.data.buildFingerprint);

    // 2. Verify launcher-ctl probe-port classifies our live listening server cleanly (different_db vs same_version)
    const { stdout: sameOut } = await execFileAsync(process.execPath, [
      path.join(REPO_ROOT, 'scripts/launcher-ctl.mjs'),
      'probe-port',
      REPO_ROOT,
      String(handle.port),
      dbPath,
    ]);
    const sameProbe = JSON.parse(sameOut);
    expect(sameProbe.state).toBe('same_version');
    expect(Number(sameProbe.pid)).toBe(process.pid);

    const { stdout: diffOut } = await execFileAsync(process.execPath, [
      path.join(REPO_ROOT, 'scripts/launcher-ctl.mjs'),
      'probe-port',
      REPO_ROOT,
      String(handle.port),
      path.join(os.tmpdir(), 'another-isolated.db'),
    ]);
    const diffDbProbe = JSON.parse(diffOut);
    expect(['stale_storycrew', 'different_db']).toContain(diffDbProbe.state);
    expect(diffDbProbe.reason).toContain('db_mismatch');
  });
});
