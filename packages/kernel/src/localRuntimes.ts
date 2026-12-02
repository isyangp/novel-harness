import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DeepSeekHarness,
  JsonRpcResponseError,
  RequestTimeoutError,
  SdkProtocolError,
  TransportClosedError,
} from '@deepseek-ai/dsh-sdk-client';
import type {
  LocalRuntimeDetectionStatus,
  LocalRuntimeProviderType,
  LocalRuntimeReasoningEffort,
  ModelProviderType,
  ProviderEndpointConfig,
} from '@novel-harness/contracts';
import {
  estimateCostCny,
  estimateTokens,
  PrefixCacheTracker,
  ProviderRequestError,
  redactSecrets,
  type ModelInvocationRequest,
  type ModelInvocationResult,
  type ModelStreamCallbacks,
  type ProviderErrorCategory,
  type ProviderRuntimeOptions,
} from './providers.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DEFAULT_LOCAL_REQUEST_TIMEOUT_MS = 120_000;
const DEFAULT_LOCAL_STREAM_FIRST_TOKEN_TIMEOUT_MS = 120_000;
const DEFAULT_LOCAL_STREAM_IDLE_TIMEOUT_MS = 90_000;
const HEALTHCHECK_TIMEOUT_MS = 20_000;
const QUICK_PROBE_TIMEOUT_MS = 4_500;
const MAX_STDERR_TAIL_CHARS = 1_500;

export const LOCAL_RUNTIME_PROVIDER_TYPES: readonly LocalRuntimeProviderType[] = [
  'antigravity_local',
  'codex_cli',
  'dsh_sdk',
] as const;

export function isLocalRuntimeProviderType(
  type: ModelProviderType,
): type is LocalRuntimeProviderType {
  return type === 'codex_cli' || type === 'antigravity_local' || type === 'dsh_sdk';
}

export interface LocalRuntimeAdapter {
  readonly providerType: LocalRuntimeProviderType;
  detect(provider: ProviderEndpointConfig): Promise<LocalRuntimeDetectionStatus>;
  invoke(
    provider: ProviderEndpointConfig,
    model: string,
    req: ModelInvocationRequest,
    cacheTracker: PrefixCacheTracker,
    options?: ProviderRuntimeOptions,
  ): Promise<ModelInvocationResult>;
  invokeStream(
    provider: ProviderEndpointConfig,
    model: string,
    req: ModelInvocationRequest,
    cacheTracker: PrefixCacheTracker,
    callbacks?: ModelStreamCallbacks,
    options?: ProviderRuntimeOptions,
  ): Promise<ModelInvocationResult>;
}

/**
 * Returns a dedicated, empty temporary working directory completely isolated
 * from the Novel Harness repository and SQLite database.
 */
export function ensureIsolatedSandboxDir(): string {
  const dir = path.join(os.tmpdir(), 'novel-harness-sandbox-empty');
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  return dir;
}

/**
 * Prepends strict non-tool isolation instructions so local coding agents act
 * strictly as pure-text fiction/analysis backends without invoking tools.
 */
export function buildLocalAgentSystemGuard(
  stablePrefixPrompt: string,
  jsonMode?: boolean,
): string {
  const guardLines = [
    '【本地纯文本写作模式 · 严格隔离】',
    '你当前作为 Novel Harness 的纯文本创作与分析引擎运行。',
    '严禁调用任何文件读写、目录浏览、终端命令、网页检索或子代理工具；不要尝试访问或修改任何本地文件；不要输出思考过程、工具说明或额外寒暄。',
    jsonMode
      ? '本次调用要求严格输出单个合法 JSON 对象，禁止使用 Markdown 代码块围栏或任何附加说明文字。'
      : '请直接输出最终正文内容，不要附加前言或后记。',
  ];
  const base = stablePrefixPrompt.trim();
  return base ? `${guardLines.join('\n')}\n\n${base}` : guardLines.join('\n');
}

function isExecutableFile(candidate: string): boolean {
  if (!candidate) return false;
  try {
    const stat = fs.statSync(candidate);
    if (!stat.isFile()) return false;
    if (process.platform !== 'win32') {
      fs.accessSync(candidate, fs.constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

function findExecutableOnPath(names: string[], envPath?: string): string | undefined {
  const rawPath = envPath ?? process.env.PATH ?? '';
  if (!rawPath) return undefined;
  const dirs = rawPath.split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    for (const name of names) {
      const full = path.join(dir, name);
      if (isExecutableFile(full)) return full;
    }
  }
  return undefined;
}

function uniqueNonEmpty(items: Array<string | undefined>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    const trimmed = item?.trim();
    if (!trimmed) continue;
    const expanded = trimmed.startsWith('~/')
      ? path.join(os.homedir(), trimmed.slice(2))
      : trimmed;
    if (!seen.has(expanded)) {
      seen.add(expanded);
      out.push(expanded);
    }
  }
  return out;
}

function normalizeLocalModelParam(
  model: string | undefined,
  placeholders: string[],
): string | undefined {
  const trimmed = (model || '').trim();
  if (!trimmed) return undefined;
  const lower = trimmed.toLowerCase();
  if (placeholders.includes(lower)) return undefined;
  return trimmed;
}

function resolveEffort(
  provider: ProviderEndpointConfig,
  req: ModelInvocationRequest,
): LocalRuntimeReasoningEffort {
  if (req.pluginId === 'kernel.healthcheck') return 'low';
  if (provider.reasoningEffort) return provider.reasoningEffort;
  return req.role === 'prose_renderer' ? 'medium' : 'low';
}

function positiveTimeout(value: number | undefined): number | undefined {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : undefined;
}

export function resolveLocalRuntimeTimeouts(
  req: ModelInvocationRequest,
  provider: ProviderEndpointConfig,
  model: string,
  isStream: boolean,
  options?: ProviderRuntimeOptions,
): { firstTokenTimeoutMs: number; idleTimeoutMs: number; requestTimeoutMs: number; overallTimeoutMs: number } {
  const explicitTimeoutMs = positiveTimeout(req.timeoutMs);
  const runtimeTimeoutMs = explicitTimeoutMs ?? positiveTimeout(options?.requestTimeoutMs) ??
    positiveTimeout(provider.timeoutMs) ?? positiveTimeout(Number(process.env.NOVEL_HARNESS_LOCAL_TIMEOUT_MS));
  if (req.pluginId === 'kernel.healthcheck') {
    const cap = Math.min(runtimeTimeoutMs ?? HEALTHCHECK_TIMEOUT_MS, HEALTHCHECK_TIMEOUT_MS);
    return { firstTokenTimeoutMs: cap, idleTimeoutMs: cap, requestTimeoutMs: cap, overallTimeoutMs: cap };
  }

  const highEffort = provider.reasoningEffort === 'high' || provider.reasoningEffort === 'xhigh' ||
    /(?:^|[-_])(?:high|xhigh)$/i.test(model.trim());
  const requestTimeoutMs = runtimeTimeoutMs ?? (highEffort ? 300_000 : DEFAULT_LOCAL_REQUEST_TIMEOUT_MS);
  const firstTokenTimeoutMs = isStream
    ? explicitTimeoutMs ?? options?.streamFirstTokenTimeoutMs ??
      positiveTimeout(Number(process.env.NOVEL_HARNESS_LOCAL_FIRST_TOKEN_TIMEOUT_MS)) ??
      runtimeTimeoutMs ?? (highEffort ? 240_000 : DEFAULT_LOCAL_STREAM_FIRST_TOKEN_TIMEOUT_MS)
    : requestTimeoutMs;
  const idleTimeoutMs = isStream
    ? options?.streamIdleTimeoutMs ?? DEFAULT_LOCAL_STREAM_IDLE_TIMEOUT_MS
    : requestTimeoutMs;
  const overallTimeoutMs = explicitTimeoutMs ?? (runtimeTimeoutMs
    ? 2 * Math.max(requestTimeoutMs, firstTokenTimeoutMs)
    : Math.max(requestTimeoutMs * 2, firstTokenTimeoutMs, 300_000));
  return { firstTokenTimeoutMs, idleTimeoutMs, requestTimeoutMs, overallTimeoutMs };
}

function trimStderrTail(stderr: string): string {
  const cleaned = stderr.trim();
  if (!cleaned) return '';
  if (cleaned.length <= MAX_STDERR_TAIL_CHARS) return cleaned;
  return `...(truncated)...\n${cleaned.slice(-MAX_STDERR_TAIL_CHARS)}`;
}

function classifyLocalRuntimeError(
  rawMessage: string,
  knownSecrets: Array<string | undefined>,
  defaultCategory: ProviderErrorCategory = 'upstream_error',
): ProviderRequestError {
  const message = redactSecrets(rawMessage || '本机订阅引擎调用失败', knownSecrets);
  const low = message.toLowerCase();

  let category: ProviderErrorCategory = defaultCategory;
  if (
    low.includes('authentication required') ||
    low.includes('not authenticated') ||
    low.includes('unauthenticated') ||
    low.includes('not logged in') ||
    low.includes('please login') ||
    low.includes('sign in') ||
    low.includes('unauthorized') ||
    low.includes('invalid api key') ||
    /\b401\b/.test(low)
  ) {
    category = 'auth';
  } else if (
    low.includes('rate limit') ||
    low.includes('too many requests') ||
    low.includes('quota exceeded') ||
    /\b429\b/.test(low)
  ) {
    category = 'rate_limit';
  } else if (
    low.includes('invalid model') ||
    low.includes('unknown model') ||
    low.includes('not recognized as a known model') ||
    low.includes('model_not_found') ||
    /\b400\b/.test(low)
  ) {
    category = 'bad_request';
  } else if (low.includes('timed out') || low.includes('timeout')) {
    category = 'timeout';
  }

  return new ProviderRequestError({
    category,
    message,
    retryable: false,
  });
}

function killChildOrGroup(child: ChildProcess, sig: NodeJS.Signals): void {
  const pid = child.pid;
  if (pid && process.platform !== 'win32') {
    try {
      process.kill(-pid, sig);
      return;
    } catch {
      // Fallback to direct child kill when process is not a group leader
    }
  }
  try {
    child.kill(sig);
  } catch {
    // Process already exited
  }
}

export async function terminateChildProcess(
  child: ChildProcess,
  graceMs = 1_500,
): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;

  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(killTimer);
      clearTimeout(hardTimer);
      child.off('exit', finish);
      child.off('close', finish);
      resolve();
    };

    child.once('exit', finish);
    child.once('close', finish);

    try {
      child.stdin?.end();
    } catch {
      // ignore
    }

    killChildOrGroup(child, 'SIGTERM');

    const killTimer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) {
        killChildOrGroup(child, 'SIGKILL');
      }
    }, graceMs);
    killTimer.unref();

    const hardTimer = setTimeout(finish, graceMs + 1_500);
    hardTimer.unref();
  });
}

async function runQuickCommand(
  command: string,
  args: string[],
  timeoutMs = QUICK_PROBE_TIMEOUT_MS,
  cwd?: string,
): Promise<{ ok: boolean; stdout: string; stderr: string; exitCode: number | null }> {
  return new Promise((resolve) => {
    let settled = false;
    let stdout = '';
    let stderr = '';
    const child = spawn(command, args, {
      cwd: cwd ?? ensureIsolatedSandboxDir(),
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });

    const done = (result: { ok: boolean; stdout: string; stderr: string; exitCode: number | null }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    const timer = setTimeout(() => {
      void terminateChildProcess(child, 500).finally(() => {
        done({ ok: false, stdout, stderr: `${stderr}\nprobe timed out`.trim(), exitCode: null });
      });
    }, timeoutMs);
    timer.unref();

    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.once('error', (err) => {
      done({ ok: false, stdout, stderr: err.message, exitCode: null });
    });
    child.once('close', (code) => {
      done({ ok: code === 0, stdout: stdout.trim(), stderr: stderr.trim(), exitCode: code });
    });
  });
}

interface ParsedUsage {
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
}

function buildLocalInvocationResult(params: {
  providerType: LocalRuntimeProviderType;
  model: string;
  req: ModelInvocationRequest;
  cacheTracker: PrefixCacheTracker;
  startedAt: number;
  text: string;
  usage?: ParsedUsage;
}): ModelInvocationResult {
  const { providerType, model, req, cacheTracker, startedAt, text, usage } = params;
  const trimmed = text.trim();
  if (!trimmed) {
    throw new ProviderRequestError({
      category: 'empty_response',
      retryable: false,
      message: `本机引擎 (${providerType} / ${model}) 返回为空（plugin=${req.pluginId}）`,
    });
  }

  const cacheHit = cacheTracker.checkAndRecord(req.stablePrefixPrompt, req.enablePrefixCache);
  const inputTokens =
    typeof usage?.inputTokens === 'number' && usage.inputTokens >= 0
      ? usage.inputTokens
      : estimateTokens(req.stablePrefixPrompt + req.dynamicUserPrompt);
  const outputTokens =
    typeof usage?.outputTokens === 'number' && usage.outputTokens >= 0
      ? usage.outputTokens
      : estimateTokens(trimmed);
  const actualCacheHitTokens =
    typeof usage?.cachedInputTokens === 'number' && usage.cachedInputTokens >= 0
      ? usage.cachedInputTokens
      : undefined;
  const actualCacheHit =
    typeof actualCacheHitTokens === 'number' ? actualCacheHitTokens > 0 : cacheHit;

  return {
    usedStandIn: false,
    text: trimmed,
    telemetry: {
      pluginId: req.pluginId,
      role: req.role,
      providerType,
      model,
      latencyMs: Date.now() - startedAt,
      inputTokensEst: inputTokens,
      outputTokensEst: outputTokens,
      prefixCacheHitEst: actualCacheHit,
      actualCacheHitTokens,
      costCnyEst: estimateCostCny(
        providerType,
        inputTokens,
        outputTokens,
        actualCacheHit,
        actualCacheHitTokens,
      ),
    },
  };
}

// =============================================================================
// 1. OpenAI Codex Local Subscription Adapter (`codex_cli`)
// =============================================================================

const CODEX_DEFAULT_CANDIDATES = [
  '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex',
  '/Applications/Codex.app/Contents/Resources/codex',
  '~/.local/bin/codex',
  '/opt/homebrew/bin/codex',
  '/usr/local/bin/codex',
];

export function resolveCodexBinary(provider: ProviderEndpointConfig): {
  binaryPath?: string;
  explicitInvalid?: string;
} {
  const explicit = provider.binaryPath?.trim();
  if (explicit) {
    const expanded = explicit.startsWith('~/')
      ? path.join(os.homedir(), explicit.slice(2))
      : explicit;
    if (isExecutableFile(expanded)) {
      return { binaryPath: expanded };
    }
    return { explicitInvalid: expanded };
  }

  const candidates = uniqueNonEmpty([
    process.env.CODEX_BIN,
    findExecutableOnPath(['codex']),
    ...CODEX_DEFAULT_CANDIDATES,
  ]);
  for (const candidate of candidates) {
    if (isExecutableFile(candidate)) {
      return { binaryPath: candidate };
    }
  }
  return {};
}

function isCodexAuthConfigured(): boolean {
  const codexHome = process.env.CODEX_HOME?.trim() || path.join(os.homedir(), '.codex');
  return fs.existsSync(path.join(codexHome, 'auth.json'));
}

const MAX_NODE_TIMEOUT_MS = 2_147_483_647;

function startCodexDeadlines(
  label: string,
  timeouts: ReturnType<typeof resolveLocalRuntimeTimeouts>,
  hasEmittedToken: () => boolean,
  fail: (err: ProviderRequestError) => void,
) {
  const timeout = (message: string) =>
    fail(new ProviderRequestError({ category: 'timeout', retryable: false, message }));
  const overallMs = Math.min(timeouts.overallTimeoutMs, MAX_NODE_TIMEOUT_MS);
  const overall = setTimeout(
    () => timeout(`${label} 总超时（>${overallMs}ms）`),
    overallMs,
  );
  overall.unref();
  let progress: ReturnType<typeof setTimeout>;
  const refresh = () => {
    clearTimeout(progress);
    const streaming = hasEmittedToken();
    const ms = Math.min(streaming ? timeouts.idleTimeoutMs : timeouts.firstTokenTimeoutMs, MAX_NODE_TIMEOUT_MS);
    const phase = streaming ? '流式空闲' : '响应';
    progress = setTimeout(() => timeout(`${label} ${phase}超时（>${ms}ms）`), ms);
    progress.unref();
  };
  refresh();
  return {
    refresh,
    clear() {
      clearTimeout(progress);
      clearTimeout(overall);
    },
  };
}

async function runCodexAppServer(params: {
  binaryPath: string;
  provider: ProviderEndpointConfig;
  model: string;
  req: ModelInvocationRequest;
  cacheTracker: PrefixCacheTracker;
  callbacks?: ModelStreamCallbacks;
  options?: ProviderRuntimeOptions;
  isStream: boolean;
}): Promise<ModelInvocationResult> {
  const { binaryPath, provider, model, req, cacheTracker, callbacks, options, isStream } = params;
  if (req.signal?.aborted) {
    throw new ProviderRequestError({
      category: 'aborted',
      retryable: false,
      message: 'Codex 请求已取消',
    });
  }

  const startedAt = Date.now();
  const sandboxDir = ensureIsolatedSandboxDir();
  const modelArg = normalizeLocalModelParam(model, ['default', 'codex-default', 'auto']);
  const effort = resolveEffort(provider, req);
  const guardedSystemPrompt = buildLocalAgentSystemGuard(req.stablePrefixPrompt, req.jsonMode);
  const timeouts = resolveLocalRuntimeTimeouts(req, provider, model, isStream, options);

  const child = spawn(binaryPath, ['app-server', '--stdio'], {
    cwd: sandboxDir,
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
  });

  let stdoutBuffer = '';
  let stderrText = '';
  let streamedText = '';
  let fallbackCompletedText = '';
  let reportedModel = modelArg || model;
  let usage: ParsedUsage | undefined;
  let hasEmittedToken = false;
  let threadId: string | undefined;
  let turnId: string | undefined;
  let turnFinished = false;
  let aborted = false;
  let nextRpcId = 1;
  let initRpcId = 0;
  let threadStartRpcId = 0;
  let turnStartRpcId = 0;

  const sendJson = (payload: Record<string, unknown>) => {
    if (child.stdin && !child.stdin.destroyed && child.stdin.writable) {
      child.stdin.write(`${JSON.stringify(payload)}\n`);
    }
  };

  const result = await new Promise<{
    text: string;
    reportedModel: string;
    usage?: ParsedUsage;
  }>((resolve, reject) => {
    let settled = false;

    const cleanup = () => {
      deadlines.clear();
      req.signal?.removeEventListener('abort', onAbort);
    };

    const fail = (err: ProviderRequestError) => {
      if (settled) return;
      settled = true;
      cleanup();
      void terminateChildProcess(child).finally(() => reject(err));
    };

    const succeed = () => {
      if (settled) return;
      settled = true;
      cleanup();
      const finalText = (streamedText || fallbackCompletedText).trim();
      if (!streamedText && finalText && isStream && callbacks?.onToken) {
        callbacks.onToken(finalText);
      }
      void terminateChildProcess(child, 500).finally(() => {
        resolve({ text: finalText, reportedModel, usage });
      });
    };

    const deadlines = startCodexDeadlines('Codex', timeouts, () => hasEmittedToken, fail);

    const onAbort = () => {
      aborted = true;
      if (threadId && turnId) {
        try {
          sendJson({
            jsonrpc: '2.0',
            id: nextRpcId++,
            method: 'turn/interrupt',
            params: { threadId, turnId },
          });
        } catch {
          // ignore best-effort interrupt write error
        }
      }
      fail(
        new ProviderRequestError({
          category: 'aborted',
          retryable: false,
          message: 'Codex 请求已取消',
        }),
      );
    };

    req.signal?.addEventListener('abort', onAbort, { once: true });

    child.stdin.on('error', () => {
      // Ignore EPIPE on early exit
    });

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      stderrText += chunk;
    });

    const handleLine = (line: string) => {
      const trimmed = line.trim();
      if (!trimmed || settled) return;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(trimmed) as Record<string, unknown>;
      } catch {
        return;
      }

      // Deny any server-initiated approval/tool request defensively
      if (msg.id !== undefined && typeof msg.method === 'string') {
        sendJson({
          jsonrpc: '2.0',
          id: msg.id,
          error: {
            code: -32001,
            message: 'Tool execution and approvals are disabled in Novel Harness read-only mode.',
          },
        });
        return;
      }

      if (msg.error && typeof msg.error === 'object') {
        if (msg.willRetry === true) {
          deadlines.refresh();
          return;
        }
        const errObj = msg.error as Record<string, unknown>;
        const errMsg =
          typeof errObj.message === 'string' ? errObj.message : JSON.stringify(errObj);
        fail(classifyLocalRuntimeError(`Codex 协议错误：${errMsg}`, [provider.apiKey]));
        return;
      }

      if (msg.id === initRpcId && msg.result) {
        threadStartRpcId = nextRpcId++;
        sendJson({
          jsonrpc: '2.0',
          id: threadStartRpcId,
          method: 'thread/start',
          params: {
            cwd: sandboxDir,
            sandbox: 'read-only',
            approvalPolicy: 'never',
            ephemeral: true,
            developerInstructions: guardedSystemPrompt,
            ...(modelArg ? { model: modelArg } : {}),
          },
        });
        return;
      }

      if (msg.id === threadStartRpcId && msg.result && typeof msg.result === 'object') {
        const res = msg.result as Record<string, unknown>;
        const threadObj = res.thread as Record<string, unknown> | undefined;
        threadId =
          (typeof threadObj?.id === 'string' && threadObj.id) ||
          (typeof res.threadId === 'string' && res.threadId) ||
          undefined;
        if (typeof res.model === 'string' && res.model.trim() && !modelArg) {
          reportedModel = res.model.trim();
        }
        if (!threadId) {
          fail(
            new ProviderRequestError({
              category: 'upstream_error',
              retryable: false,
              message: 'Codex app-server 未返回有效的 threadId',
            }),
          );
          return;
        }
        turnStartRpcId = nextRpcId++;
        sendJson({
          jsonrpc: '2.0',
          id: turnStartRpcId,
          method: 'turn/start',
          params: {
            threadId,
            input: [{ type: 'text', text: req.dynamicUserPrompt, text_elements: [] }],
            effort,
          },
        });
        return;
      }

      if (msg.id === turnStartRpcId && msg.result && typeof msg.result === 'object') {
        const res = msg.result as Record<string, unknown>;
        const turnObj = res.turn as Record<string, unknown> | undefined;
        if (typeof turnObj?.id === 'string') {
          turnId = turnObj.id;
        }
        return;
      }

      const method = typeof msg.method === 'string' ? msg.method : '';
      const paramsObj =
        msg.params && typeof msg.params === 'object'
          ? (msg.params as Record<string, unknown>)
          : {};

      if (method === 'item/agentMessage/delta') {
        const delta = typeof paramsObj.delta === 'string' ? paramsObj.delta : '';
        if (delta) {
          streamedText += delta;
          hasEmittedToken = true;
          if (isStream) {
            deadlines.refresh();
            callbacks?.onToken?.(delta);
          }
        }
        return;
      }

      if (method === 'item/completed') {
        const item =
          paramsObj.item && typeof paramsObj.item === 'object'
            ? (paramsObj.item as Record<string, unknown>)
            : undefined;
        const itype = typeof item?.type === 'string' ? item.type : '';
        if (itype === 'agentMessage' || itype === 'agent_message') {
          const text = typeof item?.text === 'string' ? item.text : '';
          if (text) fallbackCompletedText = text;
        }
        return;
      }

      if (method === 'thread/tokenUsage/updated') {
        const tokenUsage =
          paramsObj.tokenUsage && typeof paramsObj.tokenUsage === 'object'
            ? (paramsObj.tokenUsage as Record<string, unknown>)
            : undefined;
        const last =
          tokenUsage?.last && typeof tokenUsage.last === 'object'
            ? (tokenUsage.last as Record<string, unknown>)
            : undefined;
        if (last) {
          usage = {
            inputTokens: typeof last.inputTokens === 'number' ? last.inputTokens : undefined,
            cachedInputTokens:
              typeof last.cachedInputTokens === 'number' ? last.cachedInputTokens : undefined,
            outputTokens: typeof last.outputTokens === 'number' ? last.outputTokens : undefined,
          };
        }
        return;
      }

      if (method === 'turn/completed') {
        turnFinished = true;
        const turn =
          paramsObj.turn && typeof paramsObj.turn === 'object'
            ? (paramsObj.turn as Record<string, unknown>)
            : undefined;
        const status = typeof turn?.status === 'string' ? turn.status : 'completed';
        if (status === 'failed') {
          const turnErr =
            turn?.error && typeof turn.error === 'object'
              ? (turn.error as Record<string, unknown>)
              : undefined;
          const errMsg =
            typeof turnErr?.message === 'string'
              ? turnErr.message
              : typeof turn?.error === 'string'
                ? turn.error
                : 'Codex 回合执行失败';
          fail(classifyLocalRuntimeError(errMsg, [provider.apiKey]));
          return;
        }
        if (status === 'interrupted') {
          fail(
            new ProviderRequestError({
              category: 'aborted',
              retryable: false,
              message: 'Codex 回合已中断',
            }),
          );
          return;
        }
        succeed();
        return;
      }

      if (method === 'error') {
        if (paramsObj.willRetry === true) {
          deadlines.refresh();
          return;
        }
        const errMsg =
          typeof paramsObj.message === 'string'
            ? paramsObj.message
            : typeof paramsObj.error === 'string'
              ? paramsObj.error
              : JSON.stringify(paramsObj);
        fail(classifyLocalRuntimeError(`Codex 返回错误：${errMsg}`, [provider.apiKey]));
      }
    };

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdoutBuffer += chunk;
      const lines = stdoutBuffer.split('\n');
      stdoutBuffer = lines.pop() ?? '';
      for (const line of lines) {
        handleLine(line);
      }
    });

    child.once('error', (err) => {
      fail(
        classifyLocalRuntimeError(
          `启动 Codex 进程失败（${binaryPath}）：${err.message}`,
          [provider.apiKey],
          'config',
        ),
      );
    });

    child.once('close', (code) => {
      if (stdoutBuffer.trim()) {
        handleLine(stdoutBuffer);
        stdoutBuffer = '';
      }
      if (settled) return;
      if (aborted || req.signal?.aborted) {
        fail(
          new ProviderRequestError({
            category: 'aborted',
            retryable: false,
            message: 'Codex 请求已取消',
          }),
        );
        return;
      }
      if (turnFinished) {
        succeed();
        return;
      }
      const tail = trimStderrTail(stderrText);
      fail(
        classifyLocalRuntimeError(
          `Codex app-server 异常退出（exit=${code ?? 'null'}）${tail ? `：${tail}` : ''}`,
          [provider.apiKey],
          'network',
        ),
      );
    });

    initRpcId = nextRpcId++;
    sendJson({
      jsonrpc: '2.0',
      id: initRpcId,
      method: 'initialize',
      params: {
        clientInfo: { name: 'novel-harness', version: '3.7.0' },
        capabilities: null,
      },
    });
  });

  return buildLocalInvocationResult({
    providerType: 'codex_cli',
    model: result.reportedModel,
    req,
    cacheTracker,
    startedAt,
    text: result.text,
    usage: result.usage,
  });
}

async function runCodexExecCli(params: {
  binaryPath: string;
  provider: ProviderEndpointConfig;
  model: string;
  req: ModelInvocationRequest;
  cacheTracker: PrefixCacheTracker;
  callbacks?: ModelStreamCallbacks;
  options?: ProviderRuntimeOptions;
  isStream: boolean;
}): Promise<ModelInvocationResult> {
  const { binaryPath, provider, model, req, cacheTracker, callbacks, options, isStream } = params;
  if (req.signal?.aborted) {
    throw new ProviderRequestError({
      category: 'aborted',
      retryable: false,
      message: 'Codex 请求已取消',
    });
  }

  const startedAt = Date.now();
  const sandboxDir = ensureIsolatedSandboxDir();
  const modelArg = normalizeLocalModelParam(model, ['default', 'codex-default', 'auto']);
  const effort = resolveEffort(provider, req);
  const guardedSystemPrompt = buildLocalAgentSystemGuard(req.stablePrefixPrompt, req.jsonMode);
  const combinedPrompt = `${guardedSystemPrompt}\n\n---\n\n${req.dynamicUserPrompt}`;
  const timeouts = resolveLocalRuntimeTimeouts(req, provider, model, isStream, options);

  const args = [
    'exec',
    '--json',
    '--ephemeral',
    '--skip-git-repo-check',
    '--sandbox',
    'read-only',
    '-c',
    'approval_policy="never"',
    '-C',
    sandboxDir,
    ...(modelArg ? ['-m', modelArg] : []),
    '-c',
    `model_reasoning_effort="${effort}"`,
    '-',
  ];

  const child = spawn(binaryPath, args, {
    cwd: sandboxDir,
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
  });

  let stdoutBuffer = '';
  let stderrText = '';
  let streamedText = '';
  let lastAgentMessage = '';
  let lastErrorMessage = '';
  let turnCompleted = false;
  let usage: ParsedUsage | undefined;
  let hasEmittedToken = false;
  let sawJsonEvent = false;

  const parsed = await new Promise<{ text: string; usage?: ParsedUsage }>((resolve, reject) => {
    let settled = false;

    const cleanup = () => {
      deadlines.clear();
      req.signal?.removeEventListener('abort', onAbort);
    };

    const fail = (err: ProviderRequestError) => {
      if (settled) return;
      settled = true;
      cleanup();
      void terminateChildProcess(child).finally(() => reject(err));
    };

    const deadlines = startCodexDeadlines('Codex CLI', timeouts, () => hasEmittedToken, fail);

    const onAbort = () => {
      fail(
        new ProviderRequestError({
          category: 'aborted',
          retryable: false,
          message: 'Codex CLI 请求已取消',
        }),
      );
    };

    req.signal?.addEventListener('abort', onAbort, { once: true });

    const emitDelta = (delta: string) => {
      if (!delta) return;
      streamedText += delta;
      hasEmittedToken = true;
      if (isStream) {
        deadlines.refresh();
        callbacks?.onToken?.(delta);
      }
    };

    const recordDiagnostic = (message: string, willRetry: unknown) => {
      lastErrorMessage = message;
      if (willRetry === true || (willRetry !== false && /^Reconnecting\b/i.test(message.trimStart()))) {
        deadlines.refresh();
      }
    };

    const processLine = (line: string) => {
      const trimmed = line.trim();
      if (!trimmed || settled) return;
      let event: Record<string, unknown>;
      try {
        event = JSON.parse(trimmed) as Record<string, unknown>;
      } catch {
        return;
      }
      sawJsonEvent = true;

      const etype = typeof event.type === 'string' ? event.type : '';
      if (etype === 'item.delta' || etype === 'agent_message_delta') {
        const delta =
          (typeof event.delta === 'string' && event.delta) ||
          (typeof event.text_delta === 'string' && event.text_delta) ||
          '';
        emitDelta(delta);
        return;
      }

      if (etype === 'item.updated') {
        const item =
          event.item && typeof event.item === 'object'
            ? (event.item as Record<string, unknown>)
            : undefined;
        if (item?.type === 'agent_message' && typeof item.text === 'string') {
          if (item.text.startsWith(streamedText) && item.text.length > streamedText.length) {
            emitDelta(item.text.slice(streamedText.length));
          }
          lastAgentMessage = item.text;
        }
        return;
      }

      if (etype === 'item.completed') {
        const item =
          event.item && typeof event.item === 'object'
            ? (event.item as Record<string, unknown>)
            : undefined;
        if (item?.type === 'agent_message' && typeof item.text === 'string') {
          lastAgentMessage = item.text;
          if (!streamedText) {
            emitDelta(item.text);
          } else if (item.text.startsWith(streamedText) && item.text.length > streamedText.length) {
            emitDelta(item.text.slice(streamedText.length));
          }
        } else if (item?.type === 'error') {
          recordDiagnostic(String(item.message || JSON.stringify(item)), item.willRetry ?? event.willRetry);
        }
        return;
      }

      if (etype === 'turn.completed') {
        turnCompleted = true;
        const u =
          event.usage && typeof event.usage === 'object'
            ? (event.usage as Record<string, unknown>)
            : undefined;
        if (u) {
          usage = {
            inputTokens: typeof u.input_tokens === 'number' ? u.input_tokens : undefined,
            cachedInputTokens:
              typeof u.cached_input_tokens === 'number' ? u.cached_input_tokens : undefined,
            outputTokens: typeof u.output_tokens === 'number' ? u.output_tokens : undefined,
          };
        }
        return;
      }

      if (etype === 'error' || etype === 'turn.failed') {
        const msg =
          typeof event.message === 'string'
            ? event.message
            : typeof event.error === 'string'
              ? event.error
              : JSON.stringify(event);
        if (etype === 'turn.failed') {
          fail(classifyLocalRuntimeError(`Codex CLI 执行失败：${msg}`, [provider.apiKey]));
        } else {
          recordDiagnostic(msg, event.willRetry);
        }
      }
    };

    child.stdin.on('error', () => {
      // ignore EPIPE
    });
    child.stdin.end(combinedPrompt, 'utf8');

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdoutBuffer += chunk;
      const lines = stdoutBuffer.split('\n');
      stdoutBuffer = lines.pop() ?? '';
      for (const line of lines) {
        processLine(line);
      }
    });

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      stderrText += chunk;
    });

    child.once('error', (err) => {
      fail(
        classifyLocalRuntimeError(
          `启动 Codex CLI 失败（${binaryPath}）：${err.message}`,
          [provider.apiKey],
          'config',
        ),
      );
    });

    child.once('close', (code) => {
      if (stdoutBuffer.trim()) {
        processLine(stdoutBuffer);
        stdoutBuffer = '';
      }
      if (settled) return;
      settled = true;
      cleanup();

      if (req.signal?.aborted) {
        reject(
          new ProviderRequestError({
            category: 'aborted',
            retryable: false,
            message: 'Codex CLI 请求已取消',
          }),
        );
        return;
      }

      if (!turnCompleted && (code !== 0 || lastErrorMessage || sawJsonEvent)) {
        const detail =
          trimStderrTail(stderrText) ||
          lastErrorMessage ||
          (sawJsonEvent ? `输出提前中断（未收到 turn.completed，exit=${code}）` : `exit=${code}`);
        reject(classifyLocalRuntimeError(`Codex CLI 执行失败：${detail}`, [provider.apiKey]));
        return;
      }

      const finalText = (lastAgentMessage || streamedText).trim();
      resolve({ text: finalText, usage });
    });
  });

  return buildLocalInvocationResult({
    providerType: 'codex_cli',
    model: modelArg || model,
    req,
    cacheTracker,
    startedAt,
    text: parsed.text,
    usage: parsed.usage,
  });
}

export const codexLocalRuntimeAdapter: LocalRuntimeAdapter = {
  providerType: 'codex_cli',

  async detect(provider: ProviderEndpointConfig): Promise<LocalRuntimeDetectionStatus> {
    const checkedAt = new Date().toISOString();
    const resolved = resolveCodexBinary(provider);

    if (resolved.explicitInvalid) {
      return {
        providerId: provider.id,
        providerType: 'codex_cli',
        installed: false,
        authenticated: false,
        ready: false,
        mode: 'none',
        binaryPath: resolved.explicitInvalid,
        summary: `指定的 Codex 路径不存在或不可执行：${resolved.explicitInvalid}`,
        installHint: '请清空自定义路径以使用自动探测，或填写正确的 codex 可执行文件路径。',
        checkedAt,
      };
    }

    if (!resolved.binaryPath) {
      return {
        providerId: provider.id,
        providerType: 'codex_cli',
        installed: false,
        authenticated: false,
        ready: false,
        mode: 'none',
        summary: '未检测到本机 Codex CLI',
        installHint:
          '请安装 ChatGPT 桌面版（内置 Codex CLI）或执行 npm i -g @openai/codex，再运行 codex login 完成登录。',
        checkedAt,
      };
    }

    const ver = await runQuickCommand(resolved.binaryPath, ['--version']);
    const version = (ver.stdout || ver.stderr).split('\n')[0]?.trim() || undefined;
    const authenticated = isCodexAuthConfigured();
    const effectiveMode = provider.runtimeMode === 'cli' ? 'cli' : 'app_server';

    if (!ver.ok) {
      return {
        providerId: provider.id,
        providerType: 'codex_cli',
        installed: true,
        authenticated,
        ready: false,
        mode: effectiveMode,
        binaryPath: resolved.binaryPath,
        version,
        summary: `检测到 Codex，但版本探活失败：${ver.stderr || '未知错误'}`,
        installHint: '请检查 Codex CLI 权限或更新至最新版本。',
        checkedAt,
      };
    }

    if (!authenticated) {
      return {
        providerId: provider.id,
        providerType: 'codex_cli',
        installed: true,
        authenticated: false,
        ready: false,
        mode: effectiveMode,
        binaryPath: resolved.binaryPath,
        version,
        summary: `已安装 ${version || 'Codex CLI'}，但尚未登录`,
        installHint: '请在终端运行 codex login（或在 ChatGPT 桌面版中登录 Codex）后重新探测。',
        checkedAt,
      };
    }

    return {
      providerId: provider.id,
      providerType: 'codex_cli',
      installed: true,
      authenticated: true,
      ready: true,
      mode: effectiveMode,
      binaryPath: resolved.binaryPath,
      version,
      summary: `已就绪 · ${version || 'codex-cli'}（本机登录已配置）`,
      checkedAt,
    };
  },

  async invoke(provider, model, req, cacheTracker, options) {
    const resolved = resolveCodexBinary(provider);
    if (!resolved.binaryPath) {
      throw new ProviderRequestError({
        category: 'config',
        retryable: false,
        message: resolved.explicitInvalid
          ? `指定的 Codex 可执行文件不存在或不可执行：${resolved.explicitInvalid}`
          : '未检测到本机 OpenAI Codex CLI，请安装 ChatGPT 桌面版或 @openai/codex 并执行 codex login 后重试。',
      });
    }
    if (provider.runtimeMode === 'cli') {
      return runCodexExecCli({
        binaryPath: resolved.binaryPath,
        provider,
        model,
        req,
        cacheTracker,
        options,
        isStream: false,
      });
    }
    return runCodexAppServer({
      binaryPath: resolved.binaryPath,
      provider,
      model,
      req,
      cacheTracker,
      options,
      isStream: false,
    });
  },

  async invokeStream(provider, model, req, cacheTracker, callbacks, options) {
    const resolved = resolveCodexBinary(provider);
    if (!resolved.binaryPath) {
      throw new ProviderRequestError({
        category: 'config',
        retryable: false,
        message: resolved.explicitInvalid
          ? `指定的 Codex 可执行文件不存在或不可执行：${resolved.explicitInvalid}`
          : '未检测到本机 OpenAI Codex CLI，请安装 ChatGPT 桌面版或 @openai/codex 并执行 codex login 后重试。',
      });
    }
    if (provider.runtimeMode === 'cli') {
      return runCodexExecCli({
        binaryPath: resolved.binaryPath,
        provider,
        model,
        req,
        cacheTracker,
        callbacks,
        options,
        isStream: true,
      });
    }
    return runCodexAppServer({
      binaryPath: resolved.binaryPath,
      provider,
      model,
      req,
      cacheTracker,
      callbacks,
      options,
      isStream: true,
    });
  },
};

// =============================================================================
// 2. Google Antigravity Local Subscription Adapter (`antigravity_local`)
// =============================================================================

const AGY_CLI_CANDIDATES = [
  '~/.local/bin/agy',
  '/opt/homebrew/bin/agy',
  '/usr/local/bin/agy',
];

function getAgySidecarScriptPath(): string {
  const override = process.env.NOVEL_HARNESS_AGY_SIDECAR_PATH?.trim();
  if (override) return path.resolve(override);
  return path.resolve(__dirname, '../scripts/agy_sidecar.py');
}

function looksLikePythonBinary(filePath: string): boolean {
  const base = path.basename(filePath).toLowerCase();
  return base === 'python' || base === 'python3' || base.startsWith('python3.');
}

function resolveAgyCliBinary(provider: ProviderEndpointConfig): {
  binaryPath?: string;
  explicitInvalid?: string;
} {
  const explicit = provider.binaryPath?.trim();
  if (explicit) {
    const expanded = explicit.startsWith('~/')
      ? path.join(os.homedir(), explicit.slice(2))
      : explicit;
    if (provider.runtimeMode === 'sdk_sidecar' || (provider.runtimeMode !== 'cli' && looksLikePythonBinary(expanded))) {
      return {};
    }
    if (isExecutableFile(expanded)) {
      return { binaryPath: expanded };
    }
    return { explicitInvalid: expanded };
  }

  const candidates = uniqueNonEmpty([
    process.env.AGY_BIN,
    findExecutableOnPath(['agy']),
    ...AGY_CLI_CANDIDATES,
  ]);
  for (const candidate of candidates) {
    if (isExecutableFile(candidate)) {
      return { binaryPath: candidate };
    }
  }
  return {};
}

async function resolveAgyPythonSdk(provider: ProviderEndpointConfig): Promise<{
  pythonPath?: string;
  version?: string;
  explicitInvalid?: string;
}> {
  const sidecarPath = getAgySidecarScriptPath();
  if (!fs.existsSync(sidecarPath)) return {};

  const explicit = provider.binaryPath?.trim();
  if (explicit && (provider.runtimeMode === 'sdk_sidecar' || looksLikePythonBinary(explicit))) {
    const expanded = explicit.startsWith('~/')
      ? path.join(os.homedir(), explicit.slice(2))
      : explicit;
    if (!isExecutableFile(expanded)) {
      return { explicitInvalid: expanded };
    }
    const probe = await runQuickCommand(expanded, [sidecarPath, '--check']);
    if (probe.ok) {
      try {
        const parsed = JSON.parse(probe.stdout) as { ok?: boolean; version?: string };
        if (parsed.ok) {
          return { pythonPath: expanded, version: parsed.version || 'installed' };
        }
      } catch {
        // fall through
      }
    }
    return { explicitInvalid: expanded };
  }

  const candidates = uniqueNonEmpty([
    process.env.AGY_PYTHON_BIN,
    path.join(os.homedir(), '.venv/bin/python3'),
    findExecutableOnPath(['python3', 'python']),
    '/opt/homebrew/bin/python3',
    '/usr/local/bin/python3',
    '/usr/bin/python3',
  ]);

  for (const pyBin of candidates) {
    if (!isExecutableFile(pyBin)) continue;
    const probe = await runQuickCommand(pyBin, [sidecarPath, '--check']);
    if (!probe.ok) continue;
    try {
      const parsed = JSON.parse(probe.stdout) as { ok?: boolean; version?: string };
      if (parsed.ok) {
        return { pythonPath: pyBin, version: parsed.version || 'installed' };
      }
    } catch {
      continue;
    }
  }

  return {};
}

async function runAntigravityCli(params: {
  binaryPath: string;
  provider: ProviderEndpointConfig;
  model: string;
  req: ModelInvocationRequest;
  cacheTracker: PrefixCacheTracker;
  callbacks?: ModelStreamCallbacks;
  options?: ProviderRuntimeOptions;
  isStream: boolean;
}): Promise<ModelInvocationResult> {
  const { binaryPath, provider, model, req, cacheTracker, callbacks, options, isStream } = params;
  if (req.signal?.aborted) {
    throw new ProviderRequestError({
      category: 'aborted',
      retryable: false,
      message: 'Antigravity 请求已取消',
    });
  }

  const startedAt = Date.now();
  const sandboxDir = ensureIsolatedSandboxDir();
  const modelArg = normalizeLocalModelParam(model, ['default', 'antigravity-default', 'auto']);
  const modelPinsEffort = Boolean(
    modelArg && /(?:^|[-_])(?:low|medium|high|xhigh|max)$/i.test(modelArg),
  );
  const rawEffort = req.pluginId === 'kernel.healthcheck' ? 'low' : provider.reasoningEffort;
  const effort = modelPinsEffort ? undefined : rawEffort;
  const guardedSystemPrompt = buildLocalAgentSystemGuard(req.stablePrefixPrompt, req.jsonMode);
  const combinedPrompt = `${guardedSystemPrompt}\n\n---\n\n${req.dynamicUserPrompt}`;
  const timeouts = resolveLocalRuntimeTimeouts(req, provider, model, isStream, options);

  // SECURITY: Never pass --dangerously-skip-permissions or write-approving --mode flags!
  // Also override session-only settings to strict/default mode so user's global auto settings cannot auto-run tools.
  const args = [
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    '--disable-slash-commands',
    '--sandbox',
    '--settings',
    JSON.stringify({ toolPermission: 'strict', agentMode: '' }),
    ...(modelArg ? ['--model', modelArg] : []),
    ...(effort ? ['--effort', effort] : []),
  ];

  const child = spawn(binaryPath, args, {
    cwd: sandboxDir,
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
  });

  let stdoutBuffer = '';
  let stderrText = '';
  let streamedText = '';
  let resultResponseText = '';
  let reportedModel = modelArg || model;
  let usage: ParsedUsage | undefined;
  let resultError: string | undefined;
  let resultStatus: string | undefined;
  let hasEmittedToken = false;

  const parsed = await new Promise<{
    text: string;
    reportedModel: string;
    usage?: ParsedUsage;
  }>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let overallTimer: ReturnType<typeof setTimeout> | undefined;

    const cleanup = () => {
      clearTimeout(timer);
      clearTimeout(overallTimer);
      req.signal?.removeEventListener('abort', onAbort);
    };

    const fail = (err: ProviderRequestError) => {
      if (settled) return;
      settled = true;
      cleanup();
      void terminateChildProcess(child).finally(() => reject(err));
    };

    const armTimer = (ms: number) => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        const msg = isStream
          ? hasEmittedToken
            ? `Antigravity CLI 流式空闲超时（>${ms}ms）`
            : `Antigravity CLI 流式首字超时（>${ms}ms）`
          : `Antigravity CLI 响应超时（>${ms}ms）`;
        fail(new ProviderRequestError({ category: 'timeout', retryable: false, message: msg }));
      }, ms);
      timer.unref();
    };

    const onAbort = () => {
      fail(
        new ProviderRequestError({
          category: 'aborted',
          retryable: false,
          message: 'Antigravity CLI 请求已取消',
        }),
      );
    };

    req.signal?.addEventListener('abort', onAbort, { once: true });
    armTimer(timeouts.firstTokenTimeoutMs);
    overallTimer = setTimeout(() => {
      fail(new ProviderRequestError({
        category: 'timeout',
        retryable: false,
        message: `Antigravity CLI 总超时（>${timeouts.overallTimeoutMs}ms）`,
      }));
    }, timeouts.overallTimeoutMs);
    overallTimer.unref();

    const processLine = (line: string) => {
      const trimmed = line.trim();
      if (!trimmed || settled) return;
      let frame: Record<string, unknown>;
      try {
        frame = JSON.parse(trimmed) as Record<string, unknown>;
      } catch {
        return;
      }

      const eventName = typeof frame.event === 'string' ? frame.event : '';
      if (eventName === 'init') {
        const initObj =
          frame.init && typeof frame.init === 'object'
            ? (frame.init as Record<string, unknown>)
            : undefined;
        if (typeof initObj?.model === 'string' && initObj.model.trim() && !modelArg) {
          reportedModel = initObj.model.trim();
        }
        return;
      }

      if (eventName === 'step_update') {
        const update =
          frame.step_update && typeof frame.step_update === 'object'
            ? (frame.step_update as Record<string, unknown>)
            : undefined;
        const delta = update?.step_type === 'agent_response' && typeof update.text_delta === 'string'
          ? update.text_delta
          : '';
        if (delta) {
          streamedText += delta;
          hasEmittedToken = true;
          if (isStream) callbacks?.onToken?.(delta);
        }
        if (!settled && update && Object.values(update).some((value) => value != null && value !== '')) {
          armTimer(hasEmittedToken ? timeouts.idleTimeoutMs : timeouts.firstTokenTimeoutMs);
        }
        return;
      }

      if (eventName === 'result') {
        const resObj =
          frame.result && typeof frame.result === 'object'
            ? (frame.result as Record<string, unknown>)
            : frame;
        resultStatus = typeof resObj.status === 'string' ? resObj.status : undefined;
        if (typeof resObj.response === 'string') {
          resultResponseText = resObj.response;
        }
        if (typeof resObj.error === 'string' && resObj.error.trim()) {
          resultError = resObj.error.trim();
        }
        const u =
          resObj.usage && typeof resObj.usage === 'object'
            ? (resObj.usage as Record<string, unknown>)
            : undefined;
        if (u) {
          usage = {
            inputTokens: typeof u.input_tokens === 'number' ? u.input_tokens : undefined,
            outputTokens: typeof u.output_tokens === 'number' ? u.output_tokens : undefined,
            cachedInputTokens:
              typeof u.cache_read_tokens === 'number' ? u.cache_read_tokens : undefined,
          };
        }
      }
    };

    const userTurnLine = `${JSON.stringify({
      event: 'user',
      message: { content: combinedPrompt },
    })}\n`;

    child.stdin.on('error', () => {
      // ignore EPIPE
    });
    child.stdin.end(userTurnLine, 'utf8');

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdoutBuffer += chunk;
      const lines = stdoutBuffer.split('\n');
      stdoutBuffer = lines.pop() ?? '';
      for (const line of lines) {
        processLine(line);
      }
    });

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      stderrText += chunk;
    });

    child.once('error', (err) => {
      fail(
        classifyLocalRuntimeError(
          `启动 Antigravity CLI 失败（${binaryPath}）：${err.message}`,
          [provider.apiKey],
          'config',
        ),
      );
    });

    child.once('close', (code) => {
      if (stdoutBuffer.trim()) {
        processLine(stdoutBuffer);
        stdoutBuffer = '';
      }
      if (settled) return;
      settled = true;
      cleanup();

      if (req.signal?.aborted) {
        reject(
          new ProviderRequestError({
            category: 'aborted',
            retryable: false,
            message: 'Antigravity CLI 请求已取消',
          }),
        );
        return;
      }

      if (resultStatus === 'CANCELED' || resultStatus === 'INTERRUPTED') {
        reject(
          new ProviderRequestError({
            category: 'aborted',
            retryable: false,
            message: `Antigravity CLI 运行中断（${resultStatus}）`,
          }),
        );
        return;
      }

      if ((resultStatus && resultStatus !== 'SUCCESS') || resultError || code !== 0) {
        const detail = resultError || trimStderrTail(stderrText) || `status=${resultStatus ?? 'unknown'}, exit=${code}`;
        reject(classifyLocalRuntimeError(`Antigravity CLI 执行失败：${detail}`, [provider.apiKey]));
        return;
      }

      const finalText = (streamedText || resultResponseText).trim();
      if (!streamedText && finalText && isStream && callbacks?.onToken) {
        callbacks.onToken(finalText);
      }
      resolve({ text: finalText, reportedModel, usage });
    });
  });

  return buildLocalInvocationResult({
    providerType: 'antigravity_local',
    model: parsed.reportedModel,
    req,
    cacheTracker,
    startedAt,
    text: parsed.text,
    usage: parsed.usage,
  });
}

async function runAntigravitySdkSidecar(params: {
  pythonPath: string;
  provider: ProviderEndpointConfig;
  model: string;
  req: ModelInvocationRequest;
  cacheTracker: PrefixCacheTracker;
  callbacks?: ModelStreamCallbacks;
  options?: ProviderRuntimeOptions;
  isStream: boolean;
}): Promise<ModelInvocationResult> {
  const { pythonPath, provider, model, req, cacheTracker, callbacks, options, isStream } = params;
  if (req.signal?.aborted) {
    throw new ProviderRequestError({
      category: 'aborted',
      retryable: false,
      message: 'Antigravity SDK 请求已取消',
    });
  }

  const startedAt = Date.now();
  const sandboxDir = ensureIsolatedSandboxDir();
  const sidecarPath = getAgySidecarScriptPath();
  const modelArg = normalizeLocalModelParam(model, ['default', 'antigravity-default', 'auto']);
  const effort = req.pluginId === 'kernel.healthcheck' ? 'low' : provider.reasoningEffort;
  const guardedSystemPrompt = buildLocalAgentSystemGuard(req.stablePrefixPrompt, req.jsonMode);
  const timeouts = resolveLocalRuntimeTimeouts(req, provider, model, isStream, options);

  const child = spawn(pythonPath, [sidecarPath], {
    cwd: sandboxDir,
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
  });

  let stdoutBuffer = '';
  let stderrText = '';
  let streamedText = '';
  let doneText = '';
  let reportedModel = modelArg || model;
  let usage: ParsedUsage | undefined;
  let sidecarError: { category?: string; message: string } | undefined;
  let hasEmittedToken = false;
  let timedOut = false;

  const parsed = await new Promise<{
    text: string;
    reportedModel: string;
    usage?: ParsedUsage;
  }>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const cleanup = () => {
      if (timer) clearTimeout(timer);
      req.signal?.removeEventListener('abort', onAbort);
    };

    const fail = (err: ProviderRequestError) => {
      if (settled) return;
      settled = true;
      cleanup();
      void terminateChildProcess(child).finally(() => reject(err));
    };

    const armTimer = (ms: number) => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timedOut = true;
        const msg = hasEmittedToken
          ? `Antigravity SDK 流式空闲超时（>${ms}ms）`
          : `Antigravity SDK 响应超时（>${ms}ms）`;
        fail(new ProviderRequestError({ category: 'timeout', retryable: false, message: msg }));
      }, ms);
      timer.unref();
    };

    const onAbort = () => {
      fail(
        new ProviderRequestError({
          category: 'aborted',
          retryable: false,
          message: 'Antigravity SDK 请求已取消',
        }),
      );
    };

    req.signal?.addEventListener('abort', onAbort, { once: true });
    armTimer(isStream ? timeouts.firstTokenTimeoutMs : timeouts.requestTimeoutMs);

    const processLine = (line: string) => {
      const trimmed = line.trim();
      if (!trimmed || settled) return;
      let frame: Record<string, unknown>;
      try {
        frame = JSON.parse(trimmed) as Record<string, unknown>;
      } catch {
        return;
      }

      const eventName = typeof frame.event === 'string' ? frame.event : '';
      if (eventName === 'delta' && typeof frame.text === 'string' && frame.text) {
        streamedText += frame.text;
        hasEmittedToken = true;
        if (isStream) {
          callbacks?.onToken?.(frame.text);
          armTimer(timeouts.idleTimeoutMs);
        }
        return;
      }

      if (eventName === 'done') {
        if (typeof frame.text === 'string') {
          doneText = frame.text;
        }
        if (typeof frame.model === 'string' && frame.model.trim() && !modelArg) {
          reportedModel = frame.model.trim();
        }
        const u =
          frame.usage && typeof frame.usage === 'object'
            ? (frame.usage as Record<string, unknown>)
            : undefined;
        if (u) {
          usage = {
            inputTokens: typeof u.input_tokens === 'number' ? u.input_tokens : undefined,
            outputTokens: typeof u.output_tokens === 'number' ? u.output_tokens : undefined,
            cachedInputTokens:
              typeof u.cache_read_tokens === 'number' ? u.cache_read_tokens : undefined,
          };
        }
        return;
      }

      if (eventName === 'error') {
        sidecarError = {
          category: typeof frame.category === 'string' ? frame.category : undefined,
          message: typeof frame.message === 'string' ? frame.message : 'Antigravity SDK 执行失败',
        };
      }
    };

    const payloadLine = `${JSON.stringify({
      system_instructions: guardedSystemPrompt,
      user_prompt: req.dynamicUserPrompt,
      model: modelArg ?? null,
      effort: effort ?? null,
      workspace_dir: sandboxDir,
      json_mode: Boolean(req.jsonMode),
    })}\n`;

    child.stdin.on('error', () => {
      // ignore EPIPE
    });
    child.stdin.end(payloadLine, 'utf8');

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdoutBuffer += chunk;
      const lines = stdoutBuffer.split('\n');
      stdoutBuffer = lines.pop() ?? '';
      for (const line of lines) {
        processLine(line);
      }
    });

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      stderrText += chunk;
    });

    child.once('error', (err) => {
      fail(
        classifyLocalRuntimeError(
          `启动 Antigravity Python SDK 失败（${pythonPath}）：${err.message}`,
          [provider.apiKey],
          'config',
        ),
      );
    });

    child.once('close', (code) => {
      if (stdoutBuffer.trim()) {
        processLine(stdoutBuffer);
        stdoutBuffer = '';
      }
      if (settled || timedOut) return;
      settled = true;
      cleanup();

      if (req.signal?.aborted) {
        reject(
          new ProviderRequestError({
            category: 'aborted',
            retryable: false,
            message: 'Antigravity SDK 请求已取消',
          }),
        );
        return;
      }

      if (sidecarError || code !== 0) {
        const detail =
          sidecarError?.message || trimStderrTail(stderrText) || `exit=${code ?? 'null'}`;
        const defaultCat: ProviderErrorCategory =
          sidecarError?.category === 'auth' ||
          sidecarError?.category === 'config' ||
          sidecarError?.category === 'rate_limit' ||
          sidecarError?.category === 'bad_request' ||
          sidecarError?.category === 'aborted'
            ? (sidecarError.category as ProviderErrorCategory)
            : 'upstream_error';
        reject(classifyLocalRuntimeError(`Antigravity SDK 执行失败：${detail}`, [provider.apiKey], defaultCat));
        return;
      }

      const finalText = (streamedText || doneText).trim();
      if (!streamedText && finalText && isStream && callbacks?.onToken) {
        callbacks.onToken(finalText);
      }
      resolve({ text: finalText, reportedModel, usage });
    });
  });

  return buildLocalInvocationResult({
    providerType: 'antigravity_local',
    model: parsed.reportedModel,
    req,
    cacheTracker,
    startedAt,
    text: parsed.text,
    usage: parsed.usage,
  });
}

async function resolveAntigravityExecutionTarget(provider: ProviderEndpointConfig): Promise<
  | { kind: 'cli'; binaryPath: string }
  | { kind: 'sdk_sidecar'; pythonPath: string }
  | { kind: 'missing'; message: string }
> {
  const mode = provider.runtimeMode ?? 'auto';
  if (mode === 'cli') {
    const cli = resolveAgyCliBinary(provider);
    if (cli.binaryPath) return { kind: 'cli', binaryPath: cli.binaryPath };
    return {
      kind: 'missing',
      message: cli.explicitInvalid
        ? `指定的 Antigravity CLI 路径不存在或不可执行：${cli.explicitInvalid}`
        : '未检测到 Antigravity CLI (`agy`)。请执行 curl -fsSL https://antigravity.google/cli/install.sh | bash 安装并运行 agy 登录。',
    };
  }

  if (mode === 'sdk_sidecar') {
    const sdk = await resolveAgyPythonSdk(provider);
    if (sdk.pythonPath) return { kind: 'sdk_sidecar', pythonPath: sdk.pythonPath };
    return {
      kind: 'missing',
      message: sdk.explicitInvalid
        ? `指定的 Python 路径不可用或未安装 google-antigravity：${sdk.explicitInvalid}`
        : '未检测到 Python google-antigravity SDK。请执行 pip install google-antigravity，或切换为 Antigravity CLI (`agy`)。',
    };
  }

  // auto mode: prefer official `agy` CLI first (reuses native Antigravity subscription keyring), then Python SDK
  const cli = resolveAgyCliBinary(provider);
  if (cli.binaryPath) return { kind: 'cli', binaryPath: cli.binaryPath };

  const sdk = await resolveAgyPythonSdk(provider);
  if (sdk.pythonPath) return { kind: 'sdk_sidecar', pythonPath: sdk.pythonPath };

  if (cli.explicitInvalid || sdk.explicitInvalid) {
    return {
      kind: 'missing',
      message: `指定的 Antigravity 路径不可用：${cli.explicitInvalid || sdk.explicitInvalid}`,
    };
  }

  return {
    kind: 'missing',
    message:
      '未检测到本机 Antigravity CLI (`agy`) 或 Python SDK (`google-antigravity`)。推荐安装 CLI：curl -fsSL https://antigravity.google/cli/install.sh | bash（运行 agy 登录即可复用订阅），或安装 pip install google-antigravity。',
  };
}

export const antigravityLocalRuntimeAdapter: LocalRuntimeAdapter = {
  providerType: 'antigravity_local',

  async detect(provider: ProviderEndpointConfig): Promise<LocalRuntimeDetectionStatus> {
    const checkedAt = new Date().toISOString();
    const mode = provider.runtimeMode ?? 'auto';

    if (mode !== 'sdk_sidecar') {
      const cli = resolveAgyCliBinary(provider);
      if (cli.binaryPath) {
        const ver = await runQuickCommand(cli.binaryPath, ['--version']);
        const rawVersion = (ver.stdout || ver.stderr).split('\n')[0]?.trim() || undefined;
        const version =
          rawVersion && !/^agy\b/i.test(rawVersion) ? `agy ${rawVersion}` : rawVersion;
        return {
          providerId: provider.id,
          providerType: 'antigravity_local',
          installed: true,
          authenticated: null,
          ready: ver.ok,
          mode: 'cli',
          binaryPath: cli.binaryPath,
          version,
          summary: ver.ok
            ? `已检测到 Antigravity CLI${version ? ` · ${version}` : ''}（复用系统钥匙串登录，建议点击测连确认）`
            : `检测到 agy CLI，但版本探活失败：${ver.stderr || '未知错误'}`,
          installHint: ver.ok ? undefined : '请在终端运行 agy --version 检查安装状态。',
          checkedAt,
        };
      }
      if (mode === 'cli') {
        return {
          providerId: provider.id,
          providerType: 'antigravity_local',
          installed: false,
          authenticated: false,
          ready: false,
          mode: 'none',
          binaryPath: cli.explicitInvalid,
          summary: cli.explicitInvalid
            ? `指定的 agy 路径不可用：${cli.explicitInvalid}`
            : '未检测到 Antigravity CLI (`agy`)',
          installHint:
            '安装官方 CLI：curl -fsSL https://antigravity.google/cli/install.sh | bash，安装后运行 agy 登录即可复用本机订阅。',
          checkedAt,
        };
      }
    }

    const sdk = await resolveAgyPythonSdk(provider);
    if (sdk.pythonPath) {
      return {
        providerId: provider.id,
        providerType: 'antigravity_local',
        installed: true,
        authenticated: null,
        ready: true,
        mode: 'sdk_sidecar',
        binaryPath: sdk.pythonPath,
        version: `python-sdk ${sdk.version || ''}`.trim(),
        summary: `已检测到 Python google-antigravity SDK（${sdk.version || 'installed'}，建议点击测连确认）`,
        checkedAt,
      };
    }

    const hasDesktopApp =
      process.platform === 'darwin' && fs.existsSync('/Applications/Antigravity.app');

    return {
      providerId: provider.id,
      providerType: 'antigravity_local',
      installed: false,
      authenticated: false,
      ready: false,
      mode: 'none',
      summary: hasDesktopApp
        ? '已安装 Antigravity 桌面版，但未检测到 agy CLI 或 Python SDK'
        : '未检测到 Antigravity CLI (`agy`) 或 Python SDK',
      installHint:
        '推荐终端执行 curl -fsSL https://antigravity.google/cli/install.sh | bash 安装 agy 并登录（复用订阅），或执行 pip install google-antigravity。',
      checkedAt,
    };
  },

  async invoke(provider, model, req, cacheTracker, options) {
    const target = await resolveAntigravityExecutionTarget(provider);
    if (target.kind === 'missing') {
      throw new ProviderRequestError({
        category: 'config',
        retryable: false,
        message: target.message,
      });
    }
    if (target.kind === 'cli') {
      return runAntigravityCli({
        binaryPath: target.binaryPath,
        provider,
        model,
        req,
        cacheTracker,
        options,
        isStream: false,
      });
    }
    return runAntigravitySdkSidecar({
      pythonPath: target.pythonPath,
      provider,
      model,
      req,
      cacheTracker,
      options,
      isStream: false,
    });
  },

  async invokeStream(provider, model, req, cacheTracker, callbacks, options) {
    const target = await resolveAntigravityExecutionTarget(provider);
    if (target.kind === 'missing') {
      throw new ProviderRequestError({
        category: 'config',
        retryable: false,
        message: target.message,
      });
    }
    if (target.kind === 'cli') {
      return runAntigravityCli({
        binaryPath: target.binaryPath,
        provider,
        model,
        req,
        cacheTracker,
        callbacks,
        options,
        isStream: true,
      });
    }
    return runAntigravitySdkSidecar({
      pythonPath: target.pythonPath,
      provider,
      model,
      req,
      cacheTracker,
      callbacks,
      options,
      isStream: true,
    });
  },
};

// =============================================================================
// 3. DeepSeek Harness Local Runtime Adapter (`dsh_sdk`)
// =============================================================================

const DSH_DEFAULT_CANDIDATES = [
  '~/.local/bin/dsh',
  '/opt/homebrew/bin/dsh',
  '/usr/local/bin/dsh',
];

export function resolveDshBinary(provider: ProviderEndpointConfig): {
  binaryPath?: string;
  explicitInvalid?: string;
} {
  const legacyBase =
    provider.baseUrl?.trim() && !/^https?:\/\//i.test(provider.baseUrl.trim())
      ? provider.baseUrl.trim()
      : undefined;
  const explicit = provider.binaryPath?.trim() || legacyBase;

  if (explicit) {
    const expanded = explicit.startsWith('~/')
      ? path.join(os.homedir(), explicit.slice(2))
      : explicit;
    if (isExecutableFile(expanded)) {
      return { binaryPath: expanded };
    }
    const onPath = !expanded.includes(path.sep) ? findExecutableOnPath([expanded]) : undefined;
    if (onPath) {
      return { binaryPath: onPath };
    }
    return { explicitInvalid: expanded };
  }

  const repoLocalBin = path.resolve(__dirname, '../../../node_modules/.bin/dsh');
  const candidates = uniqueNonEmpty([
    process.env.DSH_BIN,
    findExecutableOnPath(['dsh']),
    repoLocalBin,
    ...DSH_DEFAULT_CANDIDATES,
  ]);
  for (const candidate of candidates) {
    if (isExecutableFile(candidate)) {
      return { binaryPath: candidate };
    }
  }
  return {};
}

function extractDshUsage(rawUsage: unknown): ParsedUsage | undefined {
  if (!rawUsage || typeof rawUsage !== 'object') return undefined;
  const u = rawUsage as Record<string, unknown>;
  const inputTokens =
    typeof u.inputTokens === 'number'
      ? u.inputTokens
      : typeof u.input_tokens === 'number'
        ? u.input_tokens
        : typeof u.promptTokens === 'number'
          ? u.promptTokens
          : typeof u.prompt_tokens === 'number'
            ? u.prompt_tokens
            : undefined;
  const outputTokens =
    typeof u.outputTokens === 'number'
      ? u.outputTokens
      : typeof u.output_tokens === 'number'
        ? u.output_tokens
        : typeof u.completionTokens === 'number'
          ? u.completionTokens
          : typeof u.completion_tokens === 'number'
            ? u.completion_tokens
            : undefined;
  const cachedInputTokens =
    typeof u.cacheReadTokens === 'number'
      ? u.cacheReadTokens
      : typeof u.cache_read_tokens === 'number'
        ? u.cache_read_tokens
        : typeof u.cachedInputTokens === 'number'
          ? u.cachedInputTokens
          : undefined;
  if (
    inputTokens === undefined &&
    outputTokens === undefined &&
    cachedInputTokens === undefined
  ) {
    return undefined;
  }
  return { inputTokens, outputTokens, cachedInputTokens };
}

async function runDshSdkInternal(params: {
  provider: ProviderEndpointConfig;
  model: string;
  req: ModelInvocationRequest;
  cacheTracker: PrefixCacheTracker;
  callbacks?: ModelStreamCallbacks;
  options?: ProviderRuntimeOptions;
  isStream: boolean;
}): Promise<ModelInvocationResult> {
  const { provider, model, req, cacheTracker, callbacks, options, isStream } = params;
  if (req.signal?.aborted) {
    throw new ProviderRequestError({
      category: 'aborted',
      retryable: false,
      message: 'DeepSeek Harness (dsh) 请求已取消',
    });
  }

  const resolved = resolveDshBinary(provider);
  if (!resolved.binaryPath) {
    throw new ProviderRequestError({
      category: 'config',
      retryable: false,
      message: resolved.explicitInvalid
        ? `指定的 DeepSeek Harness (dsh) 路径不存在或不可执行：${resolved.explicitInvalid}`
        : '未检测到本机 DeepSeek Harness (dsh) 运行时。请先安装 dsh（如 npm i -g @deepseek-ai/dsh），或在高级选项中填写 dsh 可执行文件路径。',
    });
  }

  const startedAt = Date.now();
  const sandboxDir = ensureIsolatedSandboxDir();
  const profile = provider.dshProfile?.trim() || 'sdk-minimal';
  const modelArg = normalizeLocalModelParam(model, ['default', 'dsh-sdk-minimal']);
  const timeouts = resolveLocalRuntimeTimeouts(req, provider, model, isStream, options);

  const harness = new DeepSeekHarness({
    cwd: sandboxDir,
    launch: {
      command: resolved.binaryPath,
      args: ['--profile', profile],
      cwd: sandboxDir,
      requestTimeoutMs: timeouts.requestTimeoutMs,
      shutdownTimeoutMs: 500,
      disposeEofGraceMs: 1_000,
      disposeGraceMs: 1_000,
    },
    model: modelArg,
    maxTokens: req.maxTokens ?? 3200,
  });

  const guardedSystemPrompt = buildLocalAgentSystemGuard(req.stablePrefixPrompt, req.jsonMode);
  const combinedPrompt = `${guardedSystemPrompt}\n\n---\n\n${req.dynamicUserPrompt}`;

  let streamedText = '';
  let hasEmittedToken = false;
  let usage: ParsedUsage | undefined;
  let aborted = false;
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  let rejectControl!: (err: ProviderRequestError) => void;
  const controlRace = new Promise<never>((_resolve, reject) => {
    rejectControl = reject;
  });
  // Attach noop catch so unhandled rejection never fires if run resolves first
  controlRace.catch(() => {});

  const armTimer = (ms: number) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timedOut = true;
      void harness.close().catch(() => {});
      rejectControl(
        new ProviderRequestError({
          category: 'timeout',
          retryable: false,
          message: hasEmittedToken
            ? `DeepSeek Harness (dsh) 流式输出空闲超时（>${ms}ms）`
            : `DeepSeek Harness (dsh) 响应超时（>${ms}ms）`,
        }),
      );
    }, ms);
    timer.unref();
  };

  const onAbort = () => {
    aborted = true;
    void harness.close().catch(() => {});
    rejectControl(
      new ProviderRequestError({
        category: 'aborted',
        retryable: false,
        message: 'DeepSeek Harness (dsh) 请求已取消',
      }),
    );
  };

  req.signal?.addEventListener('abort', onAbort, { once: true });
  armTimer(isStream ? timeouts.firstTokenTimeoutMs : timeouts.requestTimeoutMs);

  let finalText = '';
  try {
    await Promise.race([harness.start(), controlRace]);
    const runResult = await Promise.race([
      harness.run(combinedPrompt, {
        onNotification: (notification) => {
          if (notification.method !== 'session.event') return;
          const ev = (notification.params as { event?: Record<string, unknown> })?.event;
          if (!ev || typeof ev.type !== 'string') return;
          const data =
            ev.data && typeof ev.data === 'object'
              ? (ev.data as Record<string, unknown>)
              : undefined;

          if (ev.type === 'assistant/chunk' && data) {
            const chunk =
              data.chunk && typeof data.chunk === 'object'
                ? (data.chunk as Record<string, unknown>)
                : undefined;
            if (chunk?.type === 'text-delta' && typeof chunk.text === 'string' && chunk.text) {
              streamedText += chunk.text;
              hasEmittedToken = true;
              if (isStream) {
                callbacks?.onToken?.(chunk.text);
                armTimer(timeouts.idleTimeoutMs);
              }
            }
          } else if (ev.type === 'assistant/message' && data?.usage) {
            usage = extractDshUsage(data.usage) ?? usage;
          }
        },
      }),
      controlRace,
    ]);

    finalText = (streamedText || runResult.finalResponse || '').trim();
    if (!streamedText && finalText && isStream && callbacks?.onToken) {
      callbacks.onToken(finalText);
    }
  } catch (err) {
    if (err instanceof ProviderRequestError) {
      throw err;
    }
    if (aborted || req.signal?.aborted) {
      throw new ProviderRequestError({
        category: 'aborted',
        retryable: false,
        message: 'DeepSeek Harness (dsh) 请求已取消',
      });
    }
    if (timedOut || err instanceof RequestTimeoutError) {
      throw new ProviderRequestError({
        category: 'timeout',
        retryable: false,
        message: redactSecrets(
          err instanceof Error ? err.message : 'DeepSeek Harness (dsh) 响应超时',
          [provider.apiKey],
        ),
      });
    }
    if (
      err instanceof TransportClosedError ||
      err instanceof JsonRpcResponseError ||
      err instanceof SdkProtocolError
    ) {
      throw classifyLocalRuntimeError(
        `DeepSeek Harness (dsh) 运行异常：${err.message}`,
        [provider.apiKey],
        err instanceof TransportClosedError ? 'network' : 'upstream_error',
      );
    }
    throw classifyLocalRuntimeError(
      `DeepSeek Harness (dsh) 调用失败：${err instanceof Error ? err.message : String(err)}`,
      [provider.apiKey],
    );
  } finally {
    if (timer) clearTimeout(timer);
    req.signal?.removeEventListener('abort', onAbort);
    await harness.close().catch(() => {});
  }

  return buildLocalInvocationResult({
    providerType: 'dsh_sdk',
    model: modelArg || model,
    req,
    cacheTracker,
    startedAt,
    text: finalText,
    usage,
  });
}

export const dshLocalRuntimeAdapter: LocalRuntimeAdapter = {
  providerType: 'dsh_sdk',

  async detect(provider: ProviderEndpointConfig): Promise<LocalRuntimeDetectionStatus> {
    const checkedAt = new Date().toISOString();
    const resolved = resolveDshBinary(provider);

    if (resolved.explicitInvalid) {
      return {
        providerId: provider.id,
        providerType: 'dsh_sdk',
        installed: false,
        authenticated: null,
        ready: false,
        mode: 'none',
        binaryPath: resolved.explicitInvalid,
        summary: `指定的 dsh 路径不存在或不可执行：${resolved.explicitInvalid}`,
        installHint: '请清空自定义路径或填写正确的 dsh 可执行文件路径。',
        checkedAt,
      };
    }

    if (!resolved.binaryPath) {
      return {
        providerId: provider.id,
        providerType: 'dsh_sdk',
        installed: false,
        authenticated: null,
        ready: false,
        mode: 'none',
        summary: '未检测到本机 DeepSeek Harness (dsh) 运行时',
        installHint: '请先安装全局 dsh（如 npm i -g @deepseek-ai/dsh），或在高级选项中指定本机 dsh 路径。',
        checkedAt,
      };
    }

    const ver = await runQuickCommand(resolved.binaryPath, ['--version']);
    const version = (ver.stdout || ver.stderr).split('\n')[0]?.trim() || undefined;

    return {
      providerId: provider.id,
      providerType: 'dsh_sdk',
      installed: true,
      authenticated: null,
      ready: ver.ok,
      mode: 'sdk_sidecar',
      binaryPath: resolved.binaryPath,
      version,
      summary: ver.ok
        ? `已检测到 dsh${version ? ` · ${version}` : ''}（stdio JSON-RPC，建议点击测连确认）`
        : `检测到 dsh，但探活失败：${ver.stderr || '未知错误'}`,
      installHint: ver.ok ? undefined : '请在终端运行 dsh --version 检查本地运行时状态。',
      checkedAt,
    };
  },

  invoke(provider, model, req, cacheTracker, options) {
    return runDshSdkInternal({
      provider,
      model,
      req,
      cacheTracker,
      options,
      isStream: false,
    });
  },

  invokeStream(provider, model, req, cacheTracker, callbacks, options) {
    return runDshSdkInternal({
      provider,
      model,
      req,
      cacheTracker,
      callbacks,
      options,
      isStream: true,
    });
  },
};

// =============================================================================
// Unified Adapter Registry
// =============================================================================

const LOCAL_RUNTIME_ADAPTERS: Record<LocalRuntimeProviderType, LocalRuntimeAdapter> = {
  codex_cli: codexLocalRuntimeAdapter,
  antigravity_local: antigravityLocalRuntimeAdapter,
  dsh_sdk: dshLocalRuntimeAdapter,
};

export function getLocalRuntimeAdapter(type: LocalRuntimeProviderType): LocalRuntimeAdapter {
  return LOCAL_RUNTIME_ADAPTERS[type];
}

export async function detectAllLocalRuntimes(
  providers: ProviderEndpointConfig[],
): Promise<LocalRuntimeDetectionStatus[]> {
  const localProviders = providers.filter((p) => isLocalRuntimeProviderType(p.type));
  return Promise.all(
    localProviders.map((provider) =>
      getLocalRuntimeAdapter(provider.type as LocalRuntimeProviderType).detect(provider),
    ),
  );
}
