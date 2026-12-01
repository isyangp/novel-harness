import { createHash } from 'node:crypto';
import { Context, Service } from '@deepseek-ai/cordis';
import type { CanonStore } from '@novel-harness/canon';
import type {
  CrewRole,
  HarnessRuntimeConfig,
  LocalRuntimeDetectionStatus,
  LocalRuntimeMode,
  LocalRuntimeReasoningEffort,
  ModelProviderType,
  RuntimeConfigPatch,
} from '@novel-harness/contracts';
import { createDefaultHarnessConfig } from './config.js';
import {
  detectAllLocalRuntimes,
  getLocalRuntimeAdapter,
  isLocalRuntimeProviderType,
} from './localRuntimes.js';
import {
  buildStandInResult,
  invokeAgentBridge,
  invokeOpenAICompat,
  invokeOpenAICompatStream,
  PrefixCacheTracker,
  ProviderRequestError,
  redactSecrets,
  type CustomModelInvoker,
  type ModelInvocationRequest,
  type ModelInvocationResult,
  type ModelStreamCallbacks,
  type ProviderRuntimeOptions,
  type ProviderTestResult,
} from './providers.js';

declare module '@deepseek-ai/cordis' {
  interface Events {
    'model-router:config-updated'(): void;
  }

  interface Context {
    modelRouter: ModelRouterService;
  }
}

export class ModelRouterService extends Service {
  private config: HarnessRuntimeConfig;
  private readonly cacheTracker = new PrefixCacheTracker();
  private readonly store?: CanonStore;
  private customInvoker: CustomModelInvoker | null = null;
  private providerRuntimeOptions?: ProviderRuntimeOptions;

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

  /**
   * Overrides timeout/backoff runtime options for OpenAI-compatible HTTP calls (primarily for deterministic tests).
   */
  setProviderRuntimeOptions(options?: ProviderRuntimeOptions): void {
    this.providerRuntimeOptions = options;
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
      if (p.apiKey) {
        const trimmed = p.apiKey.trim();
        if (trimmed.length > 8) {
          p.apiKey = `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
        } else if (trimmed.length > 0) {
          p.apiKey = '••••••••';
        }
      }
    }
    return copy;
  }

  updateConfig(patch: RuntimeConfigPatch): HarnessRuntimeConfig {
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
        if (typeof incoming.id !== 'string' || !incoming.id.trim()) {
          throw new Error('模型后端必须有有效的 ID');
        }
        const idx = next.providers.findIndex((p) => p.id === incoming.id);
        if (idx >= 0) {
          const prev = next.providers[idx];
          const incomingKey = incoming.apiKey;
          // Preserve real secret if UI sends back masked placeholder
          const resolvedKey =
            incomingKey && incomingKey.includes('••••') ? prev.apiKey : incomingKey ?? prev.apiKey;
          next.providers[idx] = { ...prev, ...incoming, apiKey: resolvedKey };
          const nextDefault = next.providers[idx].defaultModel;
          if (nextDefault?.trim() && nextDefault !== prev.defaultModel) {
            for (const role of Object.keys(next.roleRoutes) as CrewRole[]) {
              const route = next.roleRoutes[role];
              if (
                !Object.hasOwn(patch.roleRoutes ?? {}, role) &&
                route?.providerId?.trim() === prev.id &&
                (!route.model?.trim() || route.model === prev.defaultModel)
              ) {
                route.model = nextDefault;
              }
            }
          }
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

    const providerTypes: ModelProviderType[] = [
      'standin',
      'openai_compat',
      'dsh_sdk',
      'codex_cli',
      'antigravity_local',
      'agent_bridge',
    ];
    const validEfforts: LocalRuntimeReasoningEffort[] = ['low', 'medium', 'high', 'xhigh'];
    const validRuntimeModes: LocalRuntimeMode[] = ['auto', 'cli', 'app_server', 'sdk_sidecar'];
    if (
      !providerTypes.includes(next.activeMode) ||
      (next.pipelineVersion !== undefined && !['v1', 'v2', 'v3'].includes(next.pipelineVersion)) ||
      (next.activeProfile !== undefined &&
        !['webnovel-flow', 'literary-polish', 'legacy-v2'].includes(next.activeProfile)) ||
      !['standard', 'strict'].includes(next.aiBlacklistStrictness) ||
      next.providers.some(
        (p) =>
          !providerTypes.includes(p.type) ||
          typeof p.defaultModel !== 'string' ||
          (p.binaryPath !== undefined && typeof p.binaryPath !== 'string') ||
          (p.dshProfile !== undefined && typeof p.dshProfile !== 'string') ||
          (p.timeoutMs !== undefined && (!Number.isFinite(p.timeoutMs) || p.timeoutMs <= 0)) ||
          (p.reasoningEffort !== undefined && !validEfforts.includes(p.reasoningEffort)) ||
          (p.runtimeMode !== undefined && !validRuntimeModes.includes(p.runtimeMode)),
      ) ||
      !Number.isFinite(next.maxNgRetries) ||
      Object.values(next.roleRoutes).some((route) => route && (
        typeof route !== 'object' ||
        (route.providerId !== undefined && typeof route.providerId !== 'string') ||
        (route.model !== undefined && typeof route.model !== 'string') ||
        (route.temperature !== undefined && !Number.isFinite(route.temperature))
      ))
    ) {
      throw new Error('运行配置包含无效的值');
    }
    this.store?.saveRuntimeConfig(next);
    this.config = next;
    this.ctx.emit('model-router:config-updated');
    return this.getConfig();
  }

  getLookAheadGenerationFingerprint(extra?: { recentProseMode?: string }): string {
    const roles = ['prose_renderer', 'async_scribe', 'adaptive_dispatcher'] as const;
    const routes = roles.map((role) => {
      try {
        const { providerId, providerType, model, temperature } = this.getRouteForRole(role);
        const provider = this.config.providers.find((p) => p.id === providerId);
        return {
          providerId,
          providerType,
          baseUrl: provider?.baseUrl,
          binaryPath: provider?.binaryPath,
          dshProfile: provider?.dshProfile,
          reasoningEffort: provider?.reasoningEffort,
          runtimeMode: provider?.runtimeMode,
          model,
          temperature,
        };
      } catch (err) {
        if (!(err instanceof ProviderRequestError)) throw err;
        return `unconfigured:${this.config.roleRoutes[role]?.providerId ?? ''}`;
      }
    });
    return createHash('sha256')
      .update(JSON.stringify([
        this.config.activeProfile,
        this.config.pipelineVersion,
        this.config.aiBlacklistStrictness,
        extra?.recentProseMode ?? 'recent_full',
        routes,
      ]))
      .digest('hex');
  }

  async detectLocalRuntimes(providerId?: string): Promise<LocalRuntimeDetectionStatus[]> {
    const candidates = providerId
      ? this.config.providers.filter((p) => p.id === providerId)
      : this.config.providers;
    return detectAllLocalRuntimes(candidates);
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
    const requestedProviderId = route?.providerId?.trim();
    const configured = requestedProviderId
      ? this.config.providers.find((p) => p.id === requestedProviderId)
      : undefined;

    if (!configured) {
      // Only allow standin fallback when explicitly running in standin mode with default standin route
      if (
        this.config.activeMode === 'standin' &&
        (!requestedProviderId || requestedProviderId === 'standin')
      ) {
        const standin = this.config.providers.find((p) => p.type === 'standin');
        if (standin && standin.enabled !== false) {
          return {
            providerType: standin.type,
            providerId: standin.id,
            model: route?.model || standin.defaultModel,
            temperature: route?.temperature ?? 0.7,
            enablePrefixCache: route?.enablePrefixCache ?? true,
          };
        }
      }

      throw new ProviderRequestError({
        category: 'config',
        retryable: false,
        message: `未找到角色 "${role}" 对应的模型后端 "${requestedProviderId || '(未配置)'}"，禁止静默降级为替身模板`,
      });
    }

    if (configured.enabled === false) {
      throw new ProviderRequestError({
        category: 'config',
        retryable: false,
        message: `角色 "${role}" 对应的模型后端 "${configured.id}" 已被禁用，禁止静默降级为替身模板`,
      });
    }

    return {
      providerType: configured.type,
      providerId: configured.id,
      model: route?.model || configured.defaultModel,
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
      timeoutMs: req.timeoutMs,
      signal: req.signal,
    };

    if (!provider) {
      throw new ProviderRequestError({
        category: 'config',
        retryable: false,
        message: `未找到角色 "${req.role}" 对应的模型后端 "${route.providerId}"，禁止静默降级为替身模板`,
      });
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
      return invokeOpenAICompat(
        provider,
        route.model,
        fullReq,
        this.cacheTracker,
        this.providerRuntimeOptions,
      );
    }

    if (isLocalRuntimeProviderType(provider.type)) {
      return getLocalRuntimeAdapter(provider.type).invoke(
        provider,
        route.model,
        fullReq,
        this.cacheTracker,
        this.providerRuntimeOptions,
      );
    }

    throw new Error(`不支持的模型后端类型 "${provider.type}"（禁止静默降级）`);
  }

  /**
   * First-class SSE streaming invocation for hot-path chapter writing.
   * Streams real tokens from OpenAI-compatible APIs and local subscription runtimes via `callbacks.onToken`.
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
      timeoutMs: req.timeoutMs,
      signal: req.signal,
    };

    if (!provider) {
      throw new ProviderRequestError({
        category: 'config',
        retryable: false,
        message: `未找到角色 "${req.role}" 对应的模型后端 "${route.providerId}"，禁止静默降级为替身模板`,
      });
    }

    if (provider.type === 'standin') {
      return buildStandInResult(fullReq, route.model, this.cacheTracker, req.standInOutputHint);
    }

    if (provider.type === 'openai_compat') {
      return invokeOpenAICompatStream(
        provider,
        route.model,
        fullReq,
        this.cacheTracker,
        callbacks,
        this.providerRuntimeOptions,
      );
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

    if (isLocalRuntimeProviderType(provider.type)) {
      return getLocalRuntimeAdapter(provider.type).invokeStream(
        provider,
        route.model,
        fullReq,
        this.cacheTracker,
        callbacks,
        this.providerRuntimeOptions,
      );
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

    const probeOptions: ProviderRuntimeOptions = {
      ...this.providerRuntimeOptions,
      requestTimeoutMs: Math.min(this.providerRuntimeOptions?.requestTimeoutMs ?? 20_000, 20_000),
      maxTransientRetries: 0,
    };

    const healthReq: ModelInvocationRequest = {
      pluginId: 'kernel.healthcheck',
      role: 'critic_linter',
      stablePrefixPrompt: 'You are a concise connectivity probe.',
      dynamicUserPrompt: 'Reply with OK.',
      temperature: 0,
      enablePrefixCache: false,
      maxTokens: 256,
    };

    try {
      const result =
        provider.type === 'openai_compat'
          ? await invokeOpenAICompat(
              provider,
              provider.defaultModel,
              healthReq,
              this.cacheTracker,
              probeOptions,
            )
          : isLocalRuntimeProviderType(provider.type)
            ? await getLocalRuntimeAdapter(provider.type).invoke(
                provider,
                provider.defaultModel,
                healthReq,
                this.cacheTracker,
                probeOptions,
              )
            : (() => {
                throw new Error(`不支持的模型后端类型 "${provider.type}"`);
              })();

      const modelSuffix =
        result.telemetry.model && result.telemetry.model !== provider.defaultModel
          ? ` · 模型 ${result.telemetry.model}`
          : '';
      return {
        ok: true,
        providerId,
        type: provider.type,
        latencyMs: Date.now() - startedAt,
        message: `连接成功（响应：${redactSecrets(result.text.slice(0, 40), [provider.apiKey]) || 'OK'}${modelSuffix}）`,
      };
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : String(err);
      const safeMsg = redactSecrets(rawMsg, [provider.apiKey]);
      return {
        ok: false,
        providerId,
        type: provider.type,
        latencyMs: Date.now() - startedAt,
        message: safeMsg,
      };
    }
  }
}
