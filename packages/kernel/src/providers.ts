import crypto from 'node:crypto';
import { DeepSeekHarness } from '@deepseek-ai/dsh-sdk-client';
import type {
  CrewRole,
  ModelProviderType,
  ProviderEndpointConfig,
  StepTelemetry,
} from '@novel-harness/contracts';

export interface ModelInvocationRequest {
  pluginId: string;
  role: CrewRole;
  stablePrefixPrompt: string;
  dynamicUserPrompt: string;
  temperature: number;
  enablePrefixCache: boolean;
  jsonMode?: boolean;
  maxTokens?: number;
  signal?: AbortSignal;
}

export interface ModelInvocationResult {
  usedStandIn: boolean;
  text: string;
  telemetry: StepTelemetry;
}

export interface ModelStreamCallbacks {
  onToken?: (chunk: string) => void;
  onStatus?: (status: string) => void;
}

export interface ProviderTestResult {
  ok: boolean;
  providerId: string;
  type: ModelProviderType;
  latencyMs: number;
  message: string;
}

export type ProviderErrorCategory =
  | 'config'
  | 'auth'
  | 'bad_request'
  | 'rate_limit'
  | 'server'
  | 'timeout'
  | 'aborted'
  | 'network'
  | 'stream_truncated'
  | 'truncated_length'
  | 'content_filter'
  | 'empty_response'
  | 'upstream_error';

export interface ProviderRuntimeOptions {
  requestTimeoutMs?: number;
  streamFirstTokenTimeoutMs?: number;
  streamIdleTimeoutMs?: number;
  maxTransientRetries?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
}

export const DEFAULT_PROVIDER_RUNTIME_OPTIONS: Required<ProviderRuntimeOptions> = {
  requestTimeoutMs: 90_000,
  streamFirstTokenTimeoutMs: 90_000,
  streamIdleTimeoutMs: 60_000,
  maxTransientRetries: 2,
  baseBackoffMs: 500,
  maxBackoffMs: 4_000,
};

export class ProviderRequestError extends Error {
  readonly category: ProviderErrorCategory;
  readonly status?: number;
  readonly retryable: boolean;

  constructor(params: {
    category: ProviderErrorCategory;
    message: string;
    status?: number;
    retryable?: boolean;
  }) {
    super(params.message);
    this.name = 'ProviderRequestError';
    this.category = params.category;
    this.status = params.status;
    this.retryable = Boolean(params.retryable);
  }
}

/**
 * Custom pluggable LLM invoker used by `agent_bridge` (Subagent-as-API testing)
 * or custom test harnesses. Runs through the exact same strict validation,
 * Prefix-Cache tracking, and telemetry path as real cloud APIs (`usedStandIn: false`).
 */
export type CustomModelInvoker = (
  req: ModelInvocationRequest,
  route: { providerId: string; model: string },
) => Promise<{
  text: string;
  model?: string;
  inputTokens?: number;
  outputTokens?: number;
  cacheHitTokens?: number;
  latencyMs?: number;
}>;

export interface OpenAIUsagePayload {
  prompt_tokens?: number;
  completion_tokens?: number;
  prompt_cache_hit_tokens?: number;
  cached_tokens?: number;
  prompt_tokens_details?: {
    cached_tokens?: number;
  };
}

export function estimateTokens(text: string): number {
  if (!text) return 0;
  // Rough mixed CJK + ASCII heuristic (~1.6 chars per token for Chinese prose)
  return Math.max(1, Math.ceil(text.length / 1.6));
}

export function estimateCostCny(
  providerType: ModelProviderType,
  inputTokens: number,
  outputTokens: number,
  cacheHit: boolean,
  actualCacheHitTokens?: number,
): number {
  if (providerType === 'standin' || providerType === 'agent_bridge') return 0;
  // DeepSeek-class approximate pricing: ¥1/1M cached input, ¥2/1M uncached input, ¥8/1M output
  const outputRate = 0.000008;
  if (typeof actualCacheHitTokens === 'number' && actualCacheHitTokens >= 0) {
    const cached = Math.min(inputTokens, actualCacheHitTokens);
    const uncached = Math.max(0, inputTokens - cached);
    return Number((cached * 0.000001 + uncached * 0.000002 + outputTokens * outputRate).toFixed(5));
  }
  const inputRate = cacheHit ? 0.000001 : 0.000002;
  return Number((inputTokens * inputRate + outputTokens * outputRate).toFixed(5));
}

/**
 * Tracks seen stable prefix hashes so Prefix-Cache hit rate can be observed
 * and structured prompts maintain byte-identical prefixes across crew turns.
 */
export class PrefixCacheTracker {
  private readonly seenHashes = new Set<string>();

  checkAndRecord(prefix: string, enabled: boolean): boolean {
    if (!enabled || prefix.trim().length < 32) return false;
    const hash = crypto.createHash('sha256').update(prefix).digest('hex').slice(0, 16);
    const hit = this.seenHashes.has(hash);
    this.seenHashes.add(hash);
    if (this.seenHashes.size > 500) {
      const first = this.seenHashes.values().next().value;
      if (first) this.seenHashes.delete(first);
    }
    return hit;
  }
}

export function redactSecrets(
  text: string,
  knownSecrets: Array<string | undefined> = [],
): string {
  if (!text) return '';
  let out = text;

  const uniqueSecrets = Array.from(
    new Set(
      knownSecrets
        .map((s) => s?.trim())
        .filter((s): s is string => Boolean(s && s.length >= 4)),
    ),
  ).sort((a, b) => b.length - a.length);

  for (const secret of uniqueSecrets) {
    out = out.split(secret).join('[REDACTED]');
  }

  out = out
    .replace(/Bearer\s+[A-Za-z0-9._\-~+/]+=*/gi, 'Bearer [REDACTED]')
    .replace(/([?&](?:key|api_key|apikey|token|access_token)=)[^&\s"'<>]+/gi, '$1[REDACTED]')
    .replace(/\b(?:sk-(?:proj-|ant-|or-)?[A-Za-z0-9_-]{6,}|AIza[A-Za-z0-9_-]{10,}|gsk_[A-Za-z0-9_-]{8,})\b/g, '[REDACTED]')
    .replace(
      /((?:api[-_]?key|x-api-key|authorization|access[-_]?token|secret)\s*[:=]\s*["']?)(?!\[REDACTED\])([^\s"',;}{)]+)/gi,
      '$1[REDACTED]',
    );

  return out;
}

export function resolveChatCompletionsUrl(
  rawBaseUrl: string,
  providerName: string,
): { url: string; isLocal: boolean } {
  const trimmed = (rawBaseUrl || '').trim();
  if (!trimmed) {
    throw new ProviderRequestError({
      category: 'config',
      message: `Provider "${providerName}" 缺少 Base URL 配置`,
      retryable: false,
    });
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ProviderRequestError({
      category: 'config',
      message: `Provider "${providerName}" 的 Base URL 格式无效：${redactSecrets(trimmed)}`,
      retryable: false,
    });
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ProviderRequestError({
      category: 'config',
      message: `Provider "${providerName}" 的 Base URL 仅支持 http/https 协议`,
      retryable: false,
    });
  }

  const host = parsed.hostname.toLowerCase();
  const isLocal = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  let pathname = parsed.pathname.replace(/\/+$/, '');

  if (/\/chat\/completions$/i.test(pathname)) {
    // Keep as-is
  } else if (host === 'generativelanguage.googleapis.com') {
    if (!pathname || pathname === '/' || pathname === '/v1' || pathname === '/v1beta') {
      pathname = '/v1beta/openai/chat/completions';
    } else {
      pathname = `${pathname}/chat/completions`;
    }
  } else if (host === 'api.deepseek.com' || host === 'api.openai.com') {
    if (!pathname || pathname === '/') {
      pathname = '/v1/chat/completions';
    } else {
      pathname = `${pathname}/chat/completions`;
    }
  } else {
    pathname = `${pathname === '/' ? '' : pathname}/chat/completions`;
  }

  parsed.pathname = pathname;
  return { url: parsed.toString(), isLocal };
}

export function prefersMaxCompletionTokens(baseUrl: string, model: string): boolean {
  const lowerUrl = baseUrl.toLowerCase();
  const lowerModel = model.toLowerCase();
  return (
    lowerUrl.includes('api.openai.com') ||
    /(^|\/)(o1|o3|o4|gpt-5|gpt-6)/i.test(lowerModel)
  );
}

export function prefersOmitTemperature(model: string): boolean {
  return /(^|\/)(o1|o3|o4)(-|$)/i.test(model.trim());
}

function isReasoningLikeModel(model: string): boolean {
  const lower = model.toLowerCase();
  return (
    /(^|\/)(o1|o3|o4|gpt-5|gpt-6|deepseek-reasoner|r1)(-|$|\/)/i.test(lower) ||
    lower.includes('reasoner')
  );
}

export function extractCachedPromptTokens(usage?: OpenAIUsagePayload): number | undefined {
  if (!usage) return undefined;
  if (typeof usage.prompt_cache_hit_tokens === 'number') {
    return usage.prompt_cache_hit_tokens;
  }
  if (typeof usage.prompt_tokens_details?.cached_tokens === 'number') {
    return usage.prompt_tokens_details.cached_tokens;
  }
  if (typeof usage.cached_tokens === 'number') {
    return usage.cached_tokens;
  }
  return undefined;
}

function buildChatBody(params: {
  model: string;
  req: ModelInvocationRequest;
  defaultMaxTokens: number;
  stream: boolean;
  includeStreamUsage: boolean;
  useMaxCompletionTokens: boolean;
  omitTemperature: boolean;
  omitResponseFormat: boolean;
}): Record<string, unknown> {
  const {
    model,
    req,
    defaultMaxTokens,
    stream,
    includeStreamUsage,
    useMaxCompletionTokens,
    omitTemperature,
    omitResponseFormat,
  } = params;

  const baseMax = req.maxTokens ?? defaultMaxTokens;
  const body: Record<string, unknown> = {
    model,
    messages: [
      { role: 'system', content: req.stablePrefixPrompt },
      { role: 'user', content: req.dynamicUserPrompt },
    ],
  };

  if (!omitTemperature) {
    body.temperature = req.temperature;
  }

  if (useMaxCompletionTokens) {
    if (baseMax <= 256) {
      body.max_completion_tokens = Math.max(baseMax, 256);
    } else if (isReasoningLikeModel(model)) {
      body.max_completion_tokens = Math.max(baseMax, 6000);
    } else {
      body.max_completion_tokens = baseMax;
    }
  } else {
    body.max_tokens = baseMax;
  }

  if (stream) {
    body.stream = true;
    if (includeStreamUsage) {
      body.stream_options = { include_usage: true };
    }
  }

  if (req.jsonMode && !omitResponseFormat) {
    body.response_format = { type: 'json_object' };
  }

  return body;
}

function resolveRuntimeOptions(overrides?: ProviderRuntimeOptions): Required<ProviderRuntimeOptions> {
  return {
    requestTimeoutMs: overrides?.requestTimeoutMs ?? DEFAULT_PROVIDER_RUNTIME_OPTIONS.requestTimeoutMs,
    streamFirstTokenTimeoutMs:
      overrides?.streamFirstTokenTimeoutMs ?? DEFAULT_PROVIDER_RUNTIME_OPTIONS.streamFirstTokenTimeoutMs,
    streamIdleTimeoutMs:
      overrides?.streamIdleTimeoutMs ?? DEFAULT_PROVIDER_RUNTIME_OPTIONS.streamIdleTimeoutMs,
    maxTransientRetries:
      overrides?.maxTransientRetries ?? DEFAULT_PROVIDER_RUNTIME_OPTIONS.maxTransientRetries,
    baseBackoffMs: overrides?.baseBackoffMs ?? DEFAULT_PROVIDER_RUNTIME_OPTIONS.baseBackoffMs,
    maxBackoffMs: overrides?.maxBackoffMs ?? DEFAULT_PROVIDER_RUNTIME_OPTIONS.maxBackoffMs,
  };
}

function parseRetryAfterMs(
  retryAfterHeader: string | null,
  baseBackoffMs: number,
  maxBackoffMs: number,
): number | undefined {
  if (!retryAfterHeader) return undefined;
  const trimmed = retryAfterHeader.trim();
  if (!trimmed) return undefined;

  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const ms = Math.round(Number(trimmed) * 1000);
    if (Number.isFinite(ms)) {
      return Math.max(baseBackoffMs, Math.min(maxBackoffMs, ms));
    }
  }

  const targetDateMs = Date.parse(trimmed);
  if (!Number.isNaN(targetDateMs)) {
    const delta = targetDateMs - Date.now();
    if (delta > 0) {
      return Math.max(baseBackoffMs, Math.min(maxBackoffMs, delta));
    }
  }

  return undefined;
}

function computeBackoffMs(
  transientAttempt: number,
  opts: Required<ProviderRuntimeOptions>,
  retryAfterMs?: number,
): number {
  if (typeof retryAfterMs === 'number') {
    return retryAfterMs;
  }
  const exp = opts.baseBackoffMs * 2 ** transientAttempt;
  return Math.max(opts.baseBackoffMs, Math.min(opts.maxBackoffMs, exp));
}

async function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    throw new ProviderRequestError({
      category: 'aborted',
      message: '请求已取消',
      retryable: false,
    });
  }
  if (ms <= 0) return;

  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(
        new ProviderRequestError({
          category: 'aborted',
          message: '请求在退避等待期间已取消',
          retryable: false,
        }),
      );
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function isTransientHttpStatus(status: number): boolean {
  return status === 408 || status === 429 || status === 500 || status === 502 || status === 503 || status === 504 || status === 529;
}

function classifyHttpError(
  status: number,
  rawBody: string,
  knownSecrets: Array<string | undefined>,
): ProviderRequestError {
  const safeBody = redactSecrets(rawBody.slice(0, 280), knownSecrets);
  if (status === 401 || status === 403) {
    return new ProviderRequestError({
      category: 'auth',
      status,
      retryable: false,
      message: `鉴权失败 (HTTP ${status})：请检查 API Key 权限或配额。${safeBody}`,
    });
  }
  if (status === 429) {
    return new ProviderRequestError({
      category: 'rate_limit',
      status,
      retryable: true,
      message: `请求触发限流 (HTTP 429)：${safeBody}`,
    });
  }
  if (isTransientHttpStatus(status)) {
    return new ProviderRequestError({
      category: 'server',
      status,
      retryable: true,
      message: `上游服务瞬时异常 (HTTP ${status})：${safeBody}`,
    });
  }
  return new ProviderRequestError({
    category: 'bad_request',
    status,
    retryable: false,
    message: `HTTP ${status}: ${safeBody}`,
  });
}

function extractMessageText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string') {
          return (part as { text: string }).text;
        }
        return '';
      })
      .join('');
  }
  return '';
}

function formatUpstreamErrorObject(errObj: unknown, knownSecrets: Array<string | undefined>): string {
  if (typeof errObj === 'string') return redactSecrets(errObj, knownSecrets);
  if (errObj && typeof errObj === 'object') {
    const rec = errObj as { message?: unknown; code?: unknown; type?: unknown };
    const msg =
      typeof rec.message === 'string'
        ? rec.message
        : JSON.stringify(errObj).slice(0, 240);
    const prefix = typeof rec.code === 'string' ? `[${rec.code}] ` : '';
    return redactSecrets(`${prefix}${msg}`, knownSecrets);
  }
  return redactSecrets(String(errObj), knownSecrets);
}

function isSafetyFinishReason(reason?: string): boolean {
  return reason === 'content_filter' || reason === 'safety' || reason === 'recitation' || reason === 'blocklist';
}

function isLengthFinishReason(reason?: string): boolean {
  return reason === 'length' || reason === 'max_tokens';
}

interface ParamAdaptState {
  useMaxCompletionTokens: boolean;
  omitTemperature: boolean;
  includeStreamUsage: boolean;
  omitResponseFormat: boolean;
  switchedMaxTokens: boolean;
  omittedTemperature: boolean;
  omittedStreamOptions: boolean;
  omittedResponseFormat: boolean;
}

function tryAdaptRequestParams(
  status: number,
  errText: string,
  state: ParamAdaptState,
  req: ModelInvocationRequest,
  stream: boolean,
): boolean {
  if (status !== 400 && status !== 422) return false;
  const lower = errText.toLowerCase();

  if (
    !state.switchedMaxTokens &&
    (lower.includes('max_completion_tokens') || lower.includes('max_tokens'))
  ) {
    state.useMaxCompletionTokens = !state.useMaxCompletionTokens;
    state.switchedMaxTokens = true;
    return true;
  }

  if (!state.omittedTemperature && !state.omitTemperature && lower.includes('temperature')) {
    state.omitTemperature = true;
    state.omittedTemperature = true;
    return true;
  }

  if (
    stream &&
    !state.omittedStreamOptions &&
    state.includeStreamUsage &&
    (lower.includes('stream_options') || lower.includes('include_usage'))
  ) {
    state.includeStreamUsage = false;
    state.omittedStreamOptions = true;
    return true;
  }

  if (
    req.jsonMode &&
    !state.omittedResponseFormat &&
    !state.omitResponseFormat &&
    (lower.includes('response_format') || lower.includes('json_object'))
  ) {
    state.omitResponseFormat = true;
    state.omittedResponseFormat = true;
    return true;
  }

  return false;
}

function sanitizeThrownError(
  err: unknown,
  knownSecrets: Array<string | undefined>,
  fallbackCategory: ProviderErrorCategory = 'network',
  retryable = false,
): ProviderRequestError {
  if (err instanceof ProviderRequestError) {
    const safeMsg = redactSecrets(err.message, knownSecrets);
    if (safeMsg === err.message) return err;
    return new ProviderRequestError({
      category: err.category,
      status: err.status,
      retryable: err.retryable,
      message: safeMsg,
    });
  }
  const msg = redactSecrets(err instanceof Error ? err.message : String(err), knownSecrets);
  return new ProviderRequestError({
    category: fallbackCategory,
    message: msg,
    retryable,
  });
}

export async function invokeOpenAICompat(
  provider: ProviderEndpointConfig,
  model: string,
  req: ModelInvocationRequest,
  cacheTracker: PrefixCacheTracker,
  runtimeOptions?: ProviderRuntimeOptions,
): Promise<ModelInvocationResult> {
  const startedAt = Date.now();
  const opts = resolveRuntimeOptions(runtimeOptions);
  const { url, isLocal } = resolveChatCompletionsUrl(provider.baseUrl || '', provider.name);
  const knownSecrets = [provider.apiKey];

  if (!provider.apiKey && !isLocal) {
    throw new ProviderRequestError({
      category: 'config',
      retryable: false,
      message: `Provider "${provider.name}" 尚未填写 API Key，请在 Root 模式「引擎控制台」配置或切回演示模式`,
    });
  }

  const cacheHit = cacheTracker.checkAndRecord(req.stablePrefixPrompt, req.enablePrefixCache);

  const adaptState: ParamAdaptState = {
    useMaxCompletionTokens: prefersMaxCompletionTokens(url, model),
    omitTemperature: prefersOmitTemperature(model),
    includeStreamUsage: false,
    omitResponseFormat: false,
    switchedMaxTokens: false,
    omittedTemperature: false,
    omittedStreamOptions: false,
    omittedResponseFormat: false,
  };

  let paramAdaptCount = 0;
  let transientCount = 0;
  let lastError: unknown;

  while (true) {
    if (req.signal?.aborted) {
      throw new ProviderRequestError({
        category: 'aborted',
        message: '请求已取消',
        retryable: false,
      });
    }

    const body = buildChatBody({
      model,
      req,
      defaultMaxTokens: 3200,
      stream: false,
      includeStreamUsage: false,
      useMaxCompletionTokens: adaptState.useMaxCompletionTokens,
      omitTemperature: adaptState.omitTemperature,
      omitResponseFormat: adaptState.omitResponseFormat,
    });

    const controller = new AbortController();
    let timedOut = false;
    let completedNormally = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, opts.requestTimeoutMs);
    const onExternalAbort = () => controller.abort();
    req.signal?.addEventListener('abort', onExternalAbort, { once: true });

    let retryAfterMs: number | undefined;
    let pendingBackoffMs: number | undefined;

    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {}),
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        if (
          paramAdaptCount < 4 &&
          tryAdaptRequestParams(res.status, errText, adaptState, req, false)
        ) {
          paramAdaptCount += 1;
          continue;
        }
        retryAfterMs = parseRetryAfterMs(
          res.headers.get('retry-after'),
          opts.baseBackoffMs,
          opts.maxBackoffMs,
        );
        throw classifyHttpError(res.status, errText, knownSecrets);
      }

      const rawText = await res.text();
      let data: {
        error?: unknown;
        choices?: Array<{
          finish_reason?: string | null;
          message?: { content?: unknown };
        }>;
        usage?: OpenAIUsagePayload;
      };
      try {
        data = JSON.parse(rawText);
      } catch {
        throw new ProviderRequestError({
          category: 'upstream_error',
          retryable: false,
          message: `模型 "${model}" 返回了非 JSON 响应内容：${redactSecrets(rawText.slice(0, 240), knownSecrets)}`,
        });
      }

      if (data.error) {
        throw new ProviderRequestError({
          category: 'upstream_error',
          retryable: false,
          message: `模型 "${model}" 返回错误：${formatUpstreamErrorObject(data.error, knownSecrets)}`,
        });
      }

      const choice = data.choices?.[0];
      const finishReason =
        typeof choice?.finish_reason === 'string' && choice.finish_reason.trim()
          ? choice.finish_reason.trim().toLowerCase()
          : undefined;
      const text = extractMessageText(choice?.message?.content).trim();

      if (isSafetyFinishReason(finishReason)) {
        throw new ProviderRequestError({
          category: 'content_filter',
          retryable: false,
          message: `模型 "${model}" 触发内容安全拦截（finish_reason=${finishReason}）`,
        });
      }

      if (!text) {
        if (isLengthFinishReason(finishReason)) {
          throw new ProviderRequestError({
            category: 'truncated_length',
            retryable: false,
            message: `模型 "${model}" 因输出长度上限未产出可见内容（finish_reason=${finishReason}）`,
          });
        }
        throw new ProviderRequestError({
          category: 'empty_response',
          retryable: false,
          message: `模型 "${model}" 返回了空响应内容（plugin=${req.pluginId}）`,
        });
      }

      const inputTokens =
        data.usage?.prompt_tokens ?? estimateTokens(req.stablePrefixPrompt + req.dynamicUserPrompt);
      const outputTokens = data.usage?.completion_tokens ?? estimateTokens(text);
      const actualCacheHitTokens = extractCachedPromptTokens(data.usage);
      const actualCacheHit =
        typeof actualCacheHitTokens === 'number' ? actualCacheHitTokens > 0 : cacheHit;

      completedNormally = true;
      return {
        usedStandIn: false,
        text,
        telemetry: {
          pluginId: req.pluginId,
          role: req.role,
          providerType: 'openai_compat',
          model,
          latencyMs: Date.now() - startedAt,
          inputTokensEst: inputTokens,
          outputTokensEst: outputTokens,
          prefixCacheHitEst: actualCacheHit,
          actualCacheHitTokens,
          costCnyEst: estimateCostCny(
            'openai_compat',
            inputTokens,
            outputTokens,
            actualCacheHit,
            actualCacheHitTokens,
          ),
        },
      };
    } catch (err) {
      if (req.signal?.aborted) {
        throw new ProviderRequestError({
          category: 'aborted',
          message: '请求已取消',
          retryable: false,
        });
      }

      const classified = timedOut
        ? new ProviderRequestError({
            category: 'timeout',
            retryable: true,
            message: `模型 "${model}" 请求超时（>${opts.requestTimeoutMs}ms）`,
          })
        : sanitizeThrownError(err, knownSecrets, 'network', true);

      lastError = classified;
      if (!classified.retryable || transientCount >= opts.maxTransientRetries) {
        throw classified;
      }

      pendingBackoffMs = computeBackoffMs(transientCount, opts, retryAfterMs);
      transientCount += 1;
    } finally {
      clearTimeout(timer);
      req.signal?.removeEventListener('abort', onExternalAbort);
      if (!completedNormally && !controller.signal.aborted) {
        controller.abort();
      }
    }

    if (typeof pendingBackoffMs === 'number') {
      await sleepWithAbort(pendingBackoffMs, req.signal);
    }
  }
}

/**
 * True SSE streaming client for OpenAI-compatible APIs (DeepSeek / OpenAI / Gemini).
 * - Adapts parameter quirks & retries transient errors ONLY before first token is emitted.
 * - Never replays or retries after the first token has been emitted to `callbacks.onToken`.
 * - Flushes trailing SSE buffer on EOF, surfaces mid-stream errors, and detects premature truncation.
 */
export async function invokeOpenAICompatStream(
  provider: ProviderEndpointConfig,
  model: string,
  req: ModelInvocationRequest,
  cacheTracker: PrefixCacheTracker,
  callbacks?: ModelStreamCallbacks,
  runtimeOptions?: ProviderRuntimeOptions,
): Promise<ModelInvocationResult> {
  const startedAt = Date.now();
  const opts = resolveRuntimeOptions(runtimeOptions);
  const { url, isLocal } = resolveChatCompletionsUrl(provider.baseUrl || '', provider.name);
  const knownSecrets = [provider.apiKey];

  if (!provider.apiKey && !isLocal) {
    throw new ProviderRequestError({
      category: 'config',
      retryable: false,
      message: `Provider "${provider.name}" 尚未填写 API Key，请在 Root 模式「引擎控制台」配置或切回演示模式`,
    });
  }

  const cacheHit = cacheTracker.checkAndRecord(req.stablePrefixPrompt, req.enablePrefixCache);

  const adaptState: ParamAdaptState = {
    useMaxCompletionTokens: prefersMaxCompletionTokens(url, model),
    omitTemperature: prefersOmitTemperature(model),
    includeStreamUsage: true,
    omitResponseFormat: false,
    switchedMaxTokens: false,
    omittedTemperature: false,
    omittedStreamOptions: false,
    omittedResponseFormat: false,
  };

  let paramAdaptCount = 0;
  let transientCount = 0;

  while (true) {
    if (req.signal?.aborted) {
      throw new ProviderRequestError({
        category: 'aborted',
        message: '流式请求已取消',
        retryable: false,
      });
    }

    const body = buildChatBody({
      model,
      req,
      defaultMaxTokens: 4200,
      stream: true,
      includeStreamUsage: adaptState.includeStreamUsage,
      useMaxCompletionTokens: adaptState.useMaxCompletionTokens,
      omitTemperature: adaptState.omitTemperature,
      omitResponseFormat: adaptState.omitResponseFormat,
    });

    const controller = new AbortController();
    let timedOut = false;
    let hasEmittedToken = false;
    let completedNormally = false;
    let idleTimer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, opts.streamFirstTokenTimeoutMs);
    const resetIdle = () => {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, opts.streamIdleTimeoutMs);
    };
    const onExternalAbort = () => controller.abort();
    req.signal?.addEventListener('abort', onExternalAbort, { once: true });

    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    let retryAfterMs: number | undefined;
    let pendingBackoffMs: number | undefined;

    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
          ...(provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {}),
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        if (
          paramAdaptCount < 4 &&
          tryAdaptRequestParams(res.status, errText, adaptState, req, true)
        ) {
          paramAdaptCount += 1;
          continue;
        }
        retryAfterMs = parseRetryAfterMs(
          res.headers.get('retry-after'),
          opts.baseBackoffMs,
          opts.maxBackoffMs,
        );
        throw classifyHttpError(res.status, errText, knownSecrets);
      }

      if (!res.body) {
        throw new ProviderRequestError({
          category: 'stream_truncated',
          retryable: true,
          message: `模型 "${model}" 流式响应体为空（plugin=${req.pluginId}）`,
        });
      }

      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      if (contentType.includes('application/json')) {
        const rawJsonText = await res.text();
        let data: {
          error?: unknown;
          choices?: Array<{ finish_reason?: string | null; message?: { content?: unknown } }>;
          usage?: OpenAIUsagePayload;
        };
        try {
          data = JSON.parse(rawJsonText);
        } catch {
          throw new ProviderRequestError({
            category: 'upstream_error',
            retryable: false,
            message: `模型 "${model}" 返回了非 JSON 响应内容：${redactSecrets(rawJsonText.slice(0, 240), knownSecrets)}`,
          });
        }
        if (data.error) {
          throw new ProviderRequestError({
            category: 'upstream_error',
            retryable: false,
            message: `模型 "${model}" 返回错误：${formatUpstreamErrorObject(data.error, knownSecrets)}`,
          });
        }
        const choice = data.choices?.[0];
        const finishReason =
          typeof choice?.finish_reason === 'string'
            ? choice.finish_reason.trim().toLowerCase()
            : undefined;
        if (isSafetyFinishReason(finishReason)) {
          throw new ProviderRequestError({
            category: 'content_filter',
            retryable: false,
            message: `模型 "${model}" 触发内容安全拦截（finish_reason=${finishReason}）`,
          });
        }
        const text = extractMessageText(choice?.message?.content).trim();
        if (!text) {
          throw new ProviderRequestError({
            category: isLengthFinishReason(finishReason) ? 'truncated_length' : 'empty_response',
            retryable: false,
            message: `模型 "${model}" 返回空响应内容（plugin=${req.pluginId}）`,
          });
        }
        hasEmittedToken = true;
        callbacks?.onToken?.(text);
        const inputTokens =
          data.usage?.prompt_tokens ?? estimateTokens(req.stablePrefixPrompt + req.dynamicUserPrompt);
        const outputTokens = data.usage?.completion_tokens ?? estimateTokens(text);
        const actualCacheHitTokens = extractCachedPromptTokens(data.usage);
        const actualCacheHit =
          typeof actualCacheHitTokens === 'number' ? actualCacheHitTokens > 0 : cacheHit;
        completedNormally = true;
        return {
          usedStandIn: false,
          text,
          telemetry: {
            pluginId: req.pluginId,
            role: req.role,
            providerType: 'openai_compat',
            model,
            latencyMs: Date.now() - startedAt,
            inputTokensEst: inputTokens,
            outputTokensEst: outputTokens,
            prefixCacheHitEst: actualCacheHit,
            actualCacheHitTokens,
            costCnyEst: estimateCostCny(
              'openai_compat',
              inputTokens,
              outputTokens,
              actualCacheHit,
              actualCacheHitTokens,
            ),
          },
        };
      }

      reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';
      let fullText = '';
      let currentEvent = '';
      let sawDone = false;
      let finishReason: string | undefined;
      let usage: OpenAIUsagePayload | undefined;

      const processLine = (rawLine: string) => {
        const line = rawLine.replace(/\r$/, '');
        if (!line) {
          currentEvent = '';
          return;
        }
        if (line.startsWith(':')) return;
        if (line.startsWith('event:')) {
          currentEvent = line.slice(6).trim().toLowerCase();
          return;
        }
        if (!line.startsWith('data:')) return;

        const payload = line.slice(5).trim();
        if (!payload) return;
        if (payload === '[DONE]') {
          sawDone = true;
          return;
        }

        if (currentEvent === 'error') {
          let errMsg = redactSecrets(payload, knownSecrets);
          try {
            const errJson = JSON.parse(payload) as { error?: unknown; message?: unknown };
            errMsg = formatUpstreamErrorObject(errJson.error ?? errJson.message ?? errJson, knownSecrets);
          } catch {
            // Keep redacted raw payload
          }
          throw new ProviderRequestError({
            category: 'upstream_error',
            retryable: false,
            message: `模型 "${model}" 流式报错：${errMsg}`,
          });
        }

        let parsed: {
          error?: unknown;
          choices?: Array<{
            finish_reason?: string | null;
            delta?: { content?: unknown; text?: unknown };
          }>;
          usage?: OpenAIUsagePayload;
        };
        try {
          parsed = JSON.parse(payload);
        } catch {
          // Ignore non-JSON SSE keepalive/comment payloads cleanly
          return;
        }

        if (parsed.error) {
          throw new ProviderRequestError({
            category: 'upstream_error',
            retryable: false,
            message: `模型 "${model}" 流式报错：${formatUpstreamErrorObject(parsed.error, knownSecrets)}`,
          });
        }

        const choice = parsed.choices?.[0];
        if (typeof choice?.finish_reason === 'string' && choice.finish_reason.trim()) {
          finishReason = choice.finish_reason.trim().toLowerCase();
        }

        const delta =
          extractMessageText(choice?.delta?.content) ||
          (typeof choice?.delta?.text === 'string' ? choice.delta.text : '');
        if (delta.length > 0) {
          hasEmittedToken = true;
          fullText += delta;
          callbacks?.onToken?.(delta);
        }
        if (parsed.usage) {
          usage = parsed.usage;
        }
      };

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        resetIdle();

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const rawLine of lines) {
          processLine(rawLine);
        }
      }

      buffer += decoder.decode();
      if (buffer.length > 0) {
        for (const rawLine of buffer.split('\n')) {
          processLine(rawLine);
        }
      }

      if (isSafetyFinishReason(finishReason)) {
        throw new ProviderRequestError({
          category: 'content_filter',
          retryable: false,
          message: `模型 "${model}" 流式输出触发安全拦截（finish_reason=${finishReason}）`,
        });
      }

      if (isLengthFinishReason(finishReason)) {
        throw new ProviderRequestError({
          category: 'truncated_length',
          retryable: false,
          message: `模型 "${model}" 流式输出因长度上限截断（finish_reason=${finishReason}）`,
        });
      }

      if (finishReason === 'error') {
        throw new ProviderRequestError({
          category: 'upstream_error',
          retryable: false,
          message: `模型 "${model}" 流式结束状态异常（finish_reason=error）`,
        });
      }

      if (!sawDone && !finishReason) {
        throw new ProviderRequestError({
          category: 'stream_truncated',
          retryable: !hasEmittedToken,
          message: `模型 "${model}" 流式传输未收到结束信号即中断（plugin=${req.pluginId}）`,
        });
      }

      const trimmed = fullText.trim();
      if (!trimmed) {
        throw new ProviderRequestError({
          category: 'empty_response',
          retryable: !hasEmittedToken,
          message: `模型 "${model}" 流式返回为空（plugin=${req.pluginId}）`,
        });
      }

      const inputTokens =
        usage?.prompt_tokens ?? estimateTokens(req.stablePrefixPrompt + req.dynamicUserPrompt);
      const outputTokens = usage?.completion_tokens ?? estimateTokens(trimmed);
      const actualCacheHitTokens = extractCachedPromptTokens(usage);
      const actualCacheHit =
        typeof actualCacheHitTokens === 'number' ? actualCacheHitTokens > 0 : cacheHit;

      completedNormally = true;
      return {
        usedStandIn: false,
        text: trimmed,
        telemetry: {
          pluginId: req.pluginId,
          role: req.role,
          providerType: 'openai_compat',
          model,
          latencyMs: Date.now() - startedAt,
          inputTokensEst: inputTokens,
          outputTokensEst: outputTokens,
          prefixCacheHitEst: actualCacheHit,
          actualCacheHitTokens,
          costCnyEst: estimateCostCny(
            'openai_compat',
            inputTokens,
            outputTokens,
            actualCacheHit,
            actualCacheHitTokens,
          ),
        },
      };
    } catch (err) {
      if (req.signal?.aborted) {
        throw new ProviderRequestError({
          category: 'aborted',
          message: '流式请求已取消',
          retryable: false,
        });
      }

      const classified = timedOut
        ? new ProviderRequestError({
            category: 'timeout',
            retryable: !hasEmittedToken,
            message: hasEmittedToken
              ? `模型 "${model}" 流式输出中途空闲超时（>${opts.streamIdleTimeoutMs}ms）`
              : `模型 "${model}" 等待首字响应超时（>${opts.streamFirstTokenTimeoutMs}ms）`,
          })
        : sanitizeThrownError(err, knownSecrets, 'network', !hasEmittedToken);

      // Iron law: NEVER replay or retry once a token has already been emitted downstream!
      if (hasEmittedToken || !classified.retryable || transientCount >= opts.maxTransientRetries) {
        throw classified;
      }

      pendingBackoffMs = computeBackoffMs(transientCount, opts, retryAfterMs);
      transientCount += 1;
    } finally {
      clearTimeout(idleTimer);
      req.signal?.removeEventListener('abort', onExternalAbort);
      if (!completedNormally && !controller.signal.aborted) {
        controller.abort();
      }
      if (reader) {
        void reader.cancel().catch(() => {});
      }
    }

    if (typeof pendingBackoffMs === 'number') {
      await sleepWithAbort(pendingBackoffMs, req.signal);
    }
  }
}

/**
 * Thin isolation adapter for DeepSeek Harness (`@deepseek-ai/dsh-sdk-client`).
 * Drives a `dsh` headless runtime subprocess over stdio JSON-RPC while shielding
 * Novel Harness crew plugins from upstream RC protocol changes.
 */
export async function invokeDshSdk(
  provider: ProviderEndpointConfig,
  model: string,
  req: ModelInvocationRequest,
  cacheTracker: PrefixCacheTracker,
): Promise<ModelInvocationResult> {
  const startedAt = Date.now();
  const cacheHit = cacheTracker.checkAndRecord(req.stablePrefixPrompt, req.enablePrefixCache);

  const profile = provider.dshProfile || 'sdk-minimal';
  const command = provider.baseUrl?.trim() || 'npx';
  const args =
    command === 'npx'
      ? ['-y', '@deepseek-ai/dsh', '--profile', profile]
      : ['--profile', profile];

  const harness = new DeepSeekHarness({
    launch: {
      command,
      args,
      requestTimeoutMs: 90_000,
    },
    model: model && model !== 'dsh-sdk-minimal' ? model : undefined,
    maxTokens: req.maxTokens ?? 3200,
  });

  const combinedPrompt = `${req.stablePrefixPrompt}\n\n---\n\n${req.dynamicUserPrompt}`;

  let text = '';
  try {
    await harness.start();
    const runResult = await harness.run(combinedPrompt);
    text = (runResult.finalResponse || '').trim();
  } finally {
    await harness.close().catch(() => {});
  }

  const inputTokens = estimateTokens(combinedPrompt);
  const outputTokens = estimateTokens(text);

  return {
    usedStandIn: false,
    text,
    telemetry: {
      pluginId: req.pluginId,
      role: req.role,
      providerType: 'dsh_sdk',
      model,
      latencyMs: Date.now() - startedAt,
      inputTokensEst: inputTokens,
      outputTokensEst: outputTokens,
      prefixCacheHitEst: cacheHit,
      costCnyEst: estimateCostCny('dsh_sdk', inputTokens, outputTokens, cacheHit),
    },
  };
}

export async function invokeAgentBridge(
  invoker: CustomModelInvoker,
  provider: ProviderEndpointConfig,
  model: string,
  req: ModelInvocationRequest,
  cacheTracker: PrefixCacheTracker,
): Promise<ModelInvocationResult> {
  const startedAt = Date.now();
  const cacheHit = cacheTracker.checkAndRecord(req.stablePrefixPrompt, req.enablePrefixCache);
  const res = await invoker(req, { providerId: provider.id, model });
  const text = (res.text || '').trim();
  if (!text) {
    throw new Error(`agent_bridge 返回了空响应内容（plugin=${req.pluginId}）`);
  }
  const inputTokens =
    res.inputTokens ?? estimateTokens(req.stablePrefixPrompt + req.dynamicUserPrompt);
  const outputTokens = res.outputTokens ?? estimateTokens(text);
  const actualCacheHit =
    typeof res.cacheHitTokens === 'number' ? res.cacheHitTokens > 0 : cacheHit;

  return {
    usedStandIn: false,
    text,
    telemetry: {
      pluginId: req.pluginId,
      role: req.role,
      providerType: 'agent_bridge',
      model: res.model || model,
      latencyMs: res.latencyMs ?? Date.now() - startedAt,
      inputTokensEst: inputTokens,
      outputTokensEst: outputTokens,
      prefixCacheHitEst: actualCacheHit,
      actualCacheHitTokens: res.cacheHitTokens,
      costCnyEst: 0,
    },
  };
}

export function buildStandInResult(
  req: ModelInvocationRequest,
  model: string,
  cacheTracker: PrefixCacheTracker,
  outputTextLengthHint = 650,
): ModelInvocationResult {
  const cacheHit = cacheTracker.checkAndRecord(req.stablePrefixPrompt, req.enablePrefixCache);
  const inputTokens = estimateTokens(req.stablePrefixPrompt + req.dynamicUserPrompt);
  const outputTokens = Math.max(80, Math.ceil(outputTextLengthHint / 1.6));
  return {
    usedStandIn: true,
    text: '',
    telemetry: {
      pluginId: req.pluginId,
      role: req.role,
      providerType: 'standin',
      model,
      latencyMs: 12 + Math.floor(Math.random() * 24),
      inputTokensEst: inputTokens,
      outputTokensEst: outputTokens,
      prefixCacheHitEst: cacheHit,
      costCnyEst: 0,
    },
  };
}
