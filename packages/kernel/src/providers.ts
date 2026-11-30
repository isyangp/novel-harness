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

interface OpenAIUsagePayload {
  prompt_tokens?: number;
  completion_tokens?: number;
  prompt_cache_hit_tokens?: number;
  prompt_tokens_details?: {
    cached_tokens?: number;
  };
}

function prefersMaxCompletionTokens(baseUrl: string, model: string): boolean {
  const lowerUrl = baseUrl.toLowerCase();
  const lowerModel = model.toLowerCase();
  return (
    lowerUrl.includes('api.openai.com') ||
    /^(o1|o3|o4|gpt-5|gpt-6)/.test(lowerModel) ||
    /\/(o1|o3|o4|gpt-5|gpt-6)/.test(lowerModel)
  );
}

function extractCachedPromptTokens(usage?: OpenAIUsagePayload): number | undefined {
  if (!usage) return undefined;
  if (typeof usage.prompt_cache_hit_tokens === 'number') {
    return usage.prompt_cache_hit_tokens;
  }
  if (typeof usage.prompt_tokens_details?.cached_tokens === 'number') {
    return usage.prompt_tokens_details.cached_tokens;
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
}): Record<string, unknown> {
  const {
    model,
    req,
    defaultMaxTokens,
    stream,
    includeStreamUsage,
    useMaxCompletionTokens,
    omitTemperature,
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
    // Reasoning-capable OpenAI models count reasoning + visible tokens together under max_completion_tokens
    body.max_completion_tokens = baseMax <= 256 ? Math.max(baseMax, 256) : Math.max(baseMax, 6000);
  } else {
    body.max_tokens = baseMax;
  }

  if (stream) {
    body.stream = true;
    if (includeStreamUsage) {
      body.stream_options = { include_usage: true };
    }
  }

  if (req.jsonMode) {
    body.response_format = { type: 'json_object' };
  }

  return body;
}

export async function invokeOpenAICompat(
  provider: ProviderEndpointConfig,
  model: string,
  req: ModelInvocationRequest,
  cacheTracker: PrefixCacheTracker,
): Promise<ModelInvocationResult> {
  const startedAt = Date.now();
  const baseUrl = (provider.baseUrl || '').replace(/\/+$/, '');
  if (!baseUrl) {
    throw new Error(`Provider "${provider.name}" 缺少 Base URL 配置`);
  }
  if (!provider.apiKey && !baseUrl.includes('localhost') && !baseUrl.includes('127.0.0.1')) {
    throw new Error(`Provider "${provider.name}" 尚未填写 API Key，请在 Root 模式「引擎控制台」配置或切回演示模式`);
  }

  const cacheHit = cacheTracker.checkAndRecord(req.stablePrefixPrompt, req.enablePrefixCache);
  const url = `${baseUrl}/chat/completions`;

  let useMaxCompletionTokens = prefersMaxCompletionTokens(baseUrl, model);
  let omitTemperature = false;

  let lastError: unknown;
  for (let attempt = 0; attempt < 4; attempt++) {
    const body = buildChatBody({
      model,
      req,
      defaultMaxTokens: 3200,
      stream: false,
      includeStreamUsage: false,
      useMaxCompletionTokens,
      omitTemperature,
    });

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 90_000);
      const onExternalAbort = () => controller.abort();
      req.signal?.addEventListener('abort', onExternalAbort, { once: true });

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
          const lowerErr = errText.toLowerCase();
          // Auto-adapt to OpenAI newer model parameter quirks (`max_completion_tokens` / `temperature`)
          if ((res.status === 400 || res.status === 422) && !useMaxCompletionTokens && lowerErr.includes('max_completion_tokens')) {
            useMaxCompletionTokens = true;
            continue;
          }
          if ((res.status === 400 || res.status === 422) && !omitTemperature && lowerErr.includes('temperature')) {
            omitTemperature = true;
            continue;
          }
          const err = new Error(`HTTP ${res.status}: ${errText.slice(0, 280)}`);
          (err as Error & { noRetry?: boolean }).noRetry = res.status >= 400 && res.status < 500 && res.status !== 429;
          throw err;
        }

        const data = (await res.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
          usage?: OpenAIUsagePayload;
        };

        const text = data.choices?.[0]?.message?.content?.trim() ?? '';
        if (!text) {
          throw new Error(`模型 "${model}" 返回了空响应内容（plugin=${req.pluginId}）`);
        }
        const inputTokens =
          data.usage?.prompt_tokens ?? estimateTokens(req.stablePrefixPrompt + req.dynamicUserPrompt);
        const outputTokens = data.usage?.completion_tokens ?? estimateTokens(text);
        const actualCacheHitTokens = extractCachedPromptTokens(data.usage);
        const actualCacheHit =
          typeof actualCacheHitTokens === 'number' ? actualCacheHitTokens > 0 : cacheHit;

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
      } finally {
        clearTimeout(timer);
        req.signal?.removeEventListener('abort', onExternalAbort);
      }
    } catch (err) {
      lastError = err;
      if (req.signal?.aborted || (err as Error & { noRetry?: boolean })?.noRetry) throw err;
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 800));
      } else {
        throw err;
      }
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

/**
 * True SSE streaming client for OpenAI-compatible APIs (DeepSeek & OpenAI GPT-5/6 first-class citizen).
 * Emits tokens incrementally via `callbacks.onToken` while capturing exact cached prompt tokens
 * (`prompt_cache_hit_tokens` / `prompt_tokens_details.cached_tokens`) and usage from the final SSE chunk.
 */
export async function invokeOpenAICompatStream(
  provider: ProviderEndpointConfig,
  model: string,
  req: ModelInvocationRequest,
  cacheTracker: PrefixCacheTracker,
  callbacks?: ModelStreamCallbacks,
): Promise<ModelInvocationResult> {
  const startedAt = Date.now();
  const baseUrl = (provider.baseUrl || '').replace(/\/+$/, '');
  if (!baseUrl) {
    throw new Error(`Provider "${provider.name}" 缺少 Base URL 配置`);
  }
  if (!provider.apiKey && !baseUrl.includes('localhost') && !baseUrl.includes('127.0.0.1')) {
    throw new Error(`Provider "${provider.name}" 尚未填写 API Key，请在 Root 模式「引擎控制台」配置或切回演示模式`);
  }

  const cacheHit = cacheTracker.checkAndRecord(req.stablePrefixPrompt, req.enablePrefixCache);
  const url = `${baseUrl}/chat/completions`;

  let useMaxCompletionTokens = prefersMaxCompletionTokens(baseUrl, model);
  let omitTemperature = false;
  let includeStreamUsage = true;

  for (let attempt = 0; attempt < 4; attempt++) {
    const body = buildChatBody({
      model,
      req,
      defaultMaxTokens: 4200,
      stream: true,
      includeStreamUsage,
      useMaxCompletionTokens,
      omitTemperature,
    });

    const controller = new AbortController();
    let idleTimer = setTimeout(() => controller.abort(), 120_000);
    const resetIdle = () => {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => controller.abort(), 90_000);
    };
    const onExternalAbort = () => controller.abort();
    req.signal?.addEventListener('abort', onExternalAbort, { once: true });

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
        const lowerErr = errText.toLowerCase();
        if ((res.status === 400 || res.status === 422) && !useMaxCompletionTokens && lowerErr.includes('max_completion_tokens')) {
          useMaxCompletionTokens = true;
          continue;
        }
        if ((res.status === 400 || res.status === 422) && !omitTemperature && lowerErr.includes('temperature')) {
          omitTemperature = true;
          continue;
        }
        if ((res.status === 400 || res.status === 422) && includeStreamUsage && lowerErr.includes('stream_options')) {
          includeStreamUsage = false;
          continue;
        }
        throw new Error(`HTTP ${res.status}: ${errText.slice(0, 280)}`);
      }

      if (!res.body) {
        throw new Error(`模型 "${model}" 流式响应体为空（plugin=${req.pluginId}）`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';
      let fullText = '';
      let usage: OpenAIUsagePayload | undefined;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        resetIdle();

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';

        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line || !line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === '[DONE]') continue;

          try {
            const parsed = JSON.parse(payload) as {
              choices?: Array<{ delta?: { content?: string | null } }>;
              usage?: OpenAIUsagePayload;
            };
            const delta = parsed.choices?.[0]?.delta?.content;
            if (typeof delta === 'string' && delta.length > 0) {
              fullText += delta;
              callbacks?.onToken?.(delta);
            }
            if (parsed.usage) {
              usage = parsed.usage;
            }
          } catch {
            // Ignore malformed SSE comment/keepalive frames cleanly
          }
        }
      }

      const trimmed = fullText.trim();
      if (!trimmed) {
        throw new Error(`模型 "${model}" 流式返回为空（plugin=${req.pluginId}）`);
      }

      const inputTokens =
        usage?.prompt_tokens ?? estimateTokens(req.stablePrefixPrompt + req.dynamicUserPrompt);
      const outputTokens = usage?.completion_tokens ?? estimateTokens(trimmed);
      const actualCacheHitTokens = extractCachedPromptTokens(usage);
      const actualCacheHit =
        typeof actualCacheHitTokens === 'number' ? actualCacheHitTokens > 0 : cacheHit;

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
    } finally {
      clearTimeout(idleTimer);
      req.signal?.removeEventListener('abort', onExternalAbort);
    }
  }

  throw new Error(`模型 "${model}" 流式兼容重试耗尽（plugin=${req.pluginId}）`);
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
