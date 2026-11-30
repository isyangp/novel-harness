import { Context, Service } from '@deepseek-ai/cordis';
import type { CanonStore } from '@novel-harness/canon';
import type {
  CrewRole,
  HarnessRuntimeConfig,
  ModelProviderType,
} from '@novel-harness/contracts';
import { createDefaultHarnessConfig } from './config.js';
import {
  buildStandInResult,
  invokeAgentBridge,
  invokeDshSdk,
  invokeOpenAICompat,
  invokeOpenAICompatStream,
  PrefixCacheTracker,
  type CustomModelInvoker,
  type ModelInvocationRequest,
  type ModelInvocationResult,
  type ModelStreamCallbacks,
  type ProviderTestResult,
} from './providers.js';

declare module '@deepseek-ai/cordis' {
  interface Context {
    modelRouter: ModelRouterService;
  }
}

export class ModelRouterService extends Service {
  private config: HarnessRuntimeConfig;
  private readonly cacheTracker = new PrefixCacheTracker();
  private readonly store?: CanonStore;
  private customInvoker: CustomModelInvoker | null = null;

  constructor(ctx: Context, store?: CanonStore) {
    super(ctx, 'modelRouter');
    this.store = store;
    const persisted = store?.getRuntimeConfig();
    this.config = persisted ? this.mergeWithDefaults(persisted) : createDefaultHarnessConfig();
  }

  /**
   * Registers an in-process custom model invoker (e.g. Subagent-as-API bridge or test double).
   * When activeMode / role route points to `agent_bridge`, calls go through this invoker
   * with `usedStandIn: false` so every strict real-API check executes authentically.
   */
  setCustomInvoker(invoker: CustomModelInvoker | null): void {
    this.customInvoker = invoker;
  }

  private mergeWithDefaults(saved: HarnessRuntimeConfig): HarnessRuntimeConfig {
    const defaults = createDefaultHarnessConfig();
    const providerMap = new Map(defaults.providers.map((p) => [p.id, p]));
    for (const p of saved.providers ?? []) {
      providerMap.set(p.id, { ...(providerMap.get(p.id) ?? p), ...p });
    }
    return {
      ...defaults,
      ...saved,
      providers: Array.from(providerMap.values()),
      roleRoutes: {
        ...defaults.roleRoutes,
        ...(saved.roleRoutes ?? {}),
      },
    };
  }

  getConfig(): HarnessRuntimeConfig {
    return structuredClone(this.config);
  }

  getSanitizedConfig(): HarnessRuntimeConfig {
    const copy = structuredClone(this.config);
    for (const p of copy.providers) {
      if (p.apiKey && p.apiKey.length > 8) {
        p.apiKey = `${p.apiKey.slice(0, 4)}••••${p.apiKey.slice(-4)}`;
      }
    }
    return copy;
  }

  updateConfig(patch: Partial<HarnessRuntimeConfig>): HarnessRuntimeConfig {
    const next = structuredClone(this.config);

    if (patch.activeMode) next.activeMode = patch.activeMode;
    if (patch.pipelineVersion) next.pipelineVersion = patch.pipelineVersion;
    if (patch.activeProfile) next.activeProfile = patch.activeProfile;
    if (typeof patch.maxNgRetries === 'number') {
      next.maxNgRetries = Math.max(0, Math.min(5, Math.floor(patch.maxNgRetries)));
    }
    if (typeof patch.lookAheadEnabled === 'boolean') {
      next.lookAheadEnabled = patch.lookAheadEnabled;
    }
    if (patch.aiBlacklistStrictness) {
      next.aiBlacklistStrictness = patch.aiBlacklistStrictness;
    }

    if (patch.providers) {
      for (const incoming of patch.providers) {
        const idx = next.providers.findIndex((p) => p.id === incoming.id);
        if (idx >= 0) {
          const prev = next.providers[idx];
          const incomingKey = incoming.apiKey;
          // Preserve real secret if UI sends back masked placeholder
          const resolvedKey =
            incomingKey && incomingKey.includes('••••') ? prev.apiKey : incomingKey ?? prev.apiKey;
          next.providers[idx] = { ...prev, ...incoming, apiKey: resolvedKey };
        } else {
          next.providers.push(incoming);
        }
      }
    }

    if (patch.roleRoutes) {
      next.roleRoutes = {
        ...next.roleRoutes,
        ...patch.roleRoutes,
      };
    }

    this.config = next;
    this.store?.saveRuntimeConfig(this.config);
    return this.getConfig();
  }

  /**
   * Quick switch all roles to a chosen provider + model (hot-swapping actors/directors).
   */
  applyGlobalProvider(providerId: string, model?: string): HarnessRuntimeConfig {
    const provider = this.config.providers.find((p) => p.id === providerId);
    if (!provider) {
      throw new Error(`未找到模型后端 "${providerId}"`);
    }
    const targetModel = model?.trim() || provider.defaultModel;
    const nextRoutes = structuredClone(this.config.roleRoutes);
    for (const role of Object.keys(nextRoutes) as CrewRole[]) {
      nextRoutes[role] = {
        ...nextRoutes[role],
        providerId: provider.id,
        model: targetModel,
      };
    }
    return this.updateConfig({
      activeMode: provider.type,
      roleRoutes: nextRoutes,
    });
  }

  getRouteForRole(role: CrewRole): {
    providerType: ModelProviderType;
    providerId: string;
    model: string;
    temperature: number;
    enablePrefixCache: boolean;
  } {
    const route = this.config.roleRoutes[role];
    const provider =
      this.config.providers.find((p) => p.id === route?.providerId) ??
      this.config.providers.find((p) => p.type === 'standin')!;
    return {
      providerType: provider.type,
      providerId: provider.id,
      model: route?.model || provider.defaultModel,
      temperature: route?.temperature ?? 0.7,
      enablePrefixCache: route?.enablePrefixCache ?? true,
    };
  }

  async invoke(
    req: Omit<ModelInvocationRequest, 'temperature' | 'enablePrefixCache'> & {
      temperature?: number;
      enablePrefixCache?: boolean;
      standInOutputHint?: number;
    },
  ): Promise<ModelInvocationResult> {
    const route = this.getRouteForRole(req.role);
    const provider = this.config.providers.find((p) => p.id === route.providerId);
    const fullReq: ModelInvocationRequest = {
      pluginId: req.pluginId,
      role: req.role,
      stablePrefixPrompt: req.stablePrefixPrompt,
      dynamicUserPrompt: req.dynamicUserPrompt,
      temperature: req.temperature ?? route.temperature,
      enablePrefixCache: req.enablePrefixCache ?? route.enablePrefixCache,
      jsonMode: req.jsonMode,
      maxTokens: req.maxTokens,
      signal: req.signal,
    };

    if (!provider) {
      if (this.config.activeMode === 'standin') {
        return buildStandInResult(fullReq, route.model, this.cacheTracker, req.standInOutputHint);
      }
      throw new Error(`未找到角色 "${req.role}" 对应的模型后端 "${route.providerId}"，禁止静默降级为替身模板`);
    }

    if (provider.type === 'standin') {
      return buildStandInResult(fullReq, route.model, this.cacheTracker, req.standInOutputHint);
    }

    if (provider.type === 'agent_bridge') {
      if (!this.customInvoker) {
        throw new Error(
          `当前路由指向 agent_bridge，但尚未注册 customInvoker（请通过测试桥接脚本挂载或切换到 deepseek / standin）`,
        );
      }
      return invokeAgentBridge(this.customInvoker, provider, route.model, fullReq, this.cacheTracker);
    }

    if (provider.type === 'openai_compat') {
      return invokeOpenAICompat(provider, route.model, fullReq, this.cacheTracker);
    }

    if (provider.type === 'dsh_sdk') {
      return invokeDshSdk(provider, route.model, fullReq, this.cacheTracker);
    }

    throw new Error(`不支持的模型后端类型 "${provider.type}"（禁止静默降级）`);
  }

  /**
   * First-class SSE streaming invocation for hot-path chapter writing.
   * Streams real tokens from DeepSeek / OpenAI-compatible APIs via `callbacks.onToken`.
   */
  async invokeStream(
    req: Omit<ModelInvocationRequest, 'temperature' | 'enablePrefixCache'> & {
      temperature?: number;
      enablePrefixCache?: boolean;
      standInOutputHint?: number;
    },
    callbacks?: ModelStreamCallbacks,
  ): Promise<ModelInvocationResult> {
    const route = this.getRouteForRole(req.role);
    const provider = this.config.providers.find((p) => p.id === route.providerId);
    const fullReq: ModelInvocationRequest = {
      pluginId: req.pluginId,
      role: req.role,
      stablePrefixPrompt: req.stablePrefixPrompt,
      dynamicUserPrompt: req.dynamicUserPrompt,
      temperature: req.temperature ?? route.temperature,
      enablePrefixCache: req.enablePrefixCache ?? route.enablePrefixCache,
      jsonMode: req.jsonMode,
      maxTokens: req.maxTokens,
      signal: req.signal,
    };

    if (!provider) {
      if (this.config.activeMode === 'standin') {
        return buildStandInResult(fullReq, route.model, this.cacheTracker, req.standInOutputHint);
      }
      throw new Error(`未找到角色 "${req.role}" 对应的模型后端 "${route.providerId}"，禁止静默降级为替身模板`);
    }

    if (provider.type === 'standin') {
      return buildStandInResult(fullReq, route.model, this.cacheTracker, req.standInOutputHint);
    }

    if (provider.type === 'openai_compat') {
      return invokeOpenAICompatStream(provider, route.model, fullReq, this.cacheTracker, callbacks);
    }

    if (provider.type === 'agent_bridge') {
      if (!this.customInvoker) {
        throw new Error(
          `当前路由指向 agent_bridge，但尚未注册 customInvoker（请通过桥接脚本挂载或切换到 deepseek / standin）`,
        );
      }
      const res = await invokeAgentBridge(
        this.customInvoker,
        provider,
        route.model,
        fullReq,
        this.cacheTracker,
      );
      if (callbacks?.onToken && res.text) {
        callbacks.onToken(res.text);
      }
      return res;
    }

    if (provider.type === 'dsh_sdk') {
      const res = await invokeDshSdk(provider, route.model, fullReq, this.cacheTracker);
      if (callbacks?.onToken && res.text) {
        callbacks.onToken(res.text);
      }
      return res;
    }

    throw new Error(`不支持的模型后端类型 "${provider.type}"（禁止静默降级）`);
  }

  async testProviderConnection(providerId: string): Promise<ProviderTestResult> {
    const startedAt = Date.now();
    const provider = this.config.providers.find((p) => p.id === providerId);
    if (!provider) {
      return {
        ok: false,
        providerId,
        type: 'standin',
        latencyMs: 0,
        message: '未找到指定模型后端',
      };
    }

    if (provider.type === 'standin') {
      return {
        ok: true,
        providerId,
        type: 'standin',
        latencyMs: 4,
        message: '横店走位替身引擎就绪（离线零成本全链路验证模式）',
      };
    }

    if (provider.type === 'agent_bridge') {
      return {
        ok: Boolean(this.customInvoker),
        providerId,
        type: 'agent_bridge',
        latencyMs: 1,
        message: this.customInvoker
          ? '子 Agent 仿真 API 桥接已挂载就绪（零 API 成本全链路验测）'
          : '子 Agent 仿真 API 桥接未挂载（请通过 sample:v2 桥接脚本启动）',
      };
    }

    try {
      const result = await (provider.type === 'openai_compat'
        ? invokeOpenAICompat(
            provider,
            provider.defaultModel,
            {
              pluginId: 'kernel.healthcheck',
              role: 'critic_linter',
              stablePrefixPrompt: 'You are a concise connectivity probe.',
              dynamicUserPrompt: 'Reply with OK.',
              temperature: 0,
              enablePrefixCache: false,
              maxTokens: 256,
            },
            this.cacheTracker,
          )
        : invokeDshSdk(
            provider,
            provider.defaultModel,
            {
              pluginId: 'kernel.healthcheck',
              role: 'critic_linter',
              stablePrefixPrompt: 'Connectivity check.',
              dynamicUserPrompt: 'Reply with OK.',
              temperature: 0,
              enablePrefixCache: false,
              maxTokens: 12,
            },
            this.cacheTracker,
          ));

      return {
        ok: true,
        providerId,
        type: provider.type,
        latencyMs: Date.now() - startedAt,
        message: `连接成功（响应：${result.text.slice(0, 40) || 'OK'}）`,
      };
    } catch (err) {
      return {
        ok: false,
        providerId,
        type: provider.type,
        latencyMs: Date.now() - startedAt,
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }
}
