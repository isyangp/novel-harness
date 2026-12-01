import type {
  CrewRole,
  HarnessRuntimeConfig,
  ProviderEndpointConfig,
  RoleModelRoute,
} from '@novel-harness/contracts';

export function getActiveRecentProseMode(): 'legacy_tail' | 'recent_full' {
  return process.env.NOVEL_HARNESS_RECENT_PROSE_MODE?.trim().toLowerCase() === 'legacy_tail'
    ? 'legacy_tail'
    : 'recent_full';
}

export const ALL_CREW_ROLES: CrewRole[] = [
  'empathy_intake',
  'prose_renderer',
  'async_scribe',
  'adaptive_dispatcher',
  'actor_sandbox',
  'dna_decoder',
  'priming_assistant',
  'director',
  'screenwriter',
  'canon_steward',
  'critic_linter',
];

export const CREW_ROLE_LABELS: Record<CrewRole, { title: string; tier: 'creative' | 'fast'; desc: string }> = {
  empathy_intake: { title: '前段共情采风师', tier: 'creative', desc: '1~2 步原味切片投射式采风，克制转译为 01_soul.md 与扉页引子' },
  prose_renderer: { title: '主笔（单次流式直出）', tier: 'creative', desc: '热路径单次 SSE 流式直出整章正文，零循环删改与文风围墙' },
  async_scribe: { title: '后台笔记秘书 & 卷志折叠', tier: 'fast', desc: '冷路径自由增量登记 NPC 与世界养成，满 6 章自动执行 Codex 式卷志折叠' },
  adaptive_dispatcher: { title: '克制按需调度专家', tier: 'fast', desc: '90% 常规章零调用；仅在轻纸条、换卷或节奏失衡时写 0~4 行贴底轻耳语' },
  actor_sandbox: { title: '按需角色心声 / 暗线推演', tier: 'creative', desc: '默认休眠零消耗；仅 Root 点击「角色心声」时物理隔离实时生成' },
  dna_decoder: { title: '书魂策划师（兼容 v2）', tier: 'creative', desc: '兼容 v1/v2 接口的书魂建组模块' },
  priming_assistant: { title: '备戏助理（兼容 v2）', tier: 'creative', desc: '兼容 v2 Profile 的动态备戏模块' },
  director: { title: '总导演（兼容 v2）', tier: 'creative', desc: '兼容 v1/v2 试片与轻定调模块' },
  screenwriter: { title: '编剧统筹（兼容 v2）', tier: 'fast', desc: '兼容 v1/v2 伏笔扫描模块' },
  canon_steward: { title: '场务状态官（兼容 v2）', tier: 'fast', desc: '兼容 v1/v2 状态机提取模块' },
  critic_linter: { title: '精修编辑（文学扩展）', tier: 'creative', desc: '仅在 literary-polish / legacy-v2 Profile 下启用' },
};

export function createDefaultProviders(): ProviderEndpointConfig[] {
  return [
    {
      id: 'standin',
      name: '横店走位替身引擎（零成本离线验城）',
      type: 'standin',
      defaultModel: 'standin-director-v1',
      enabled: true,
      notes: '无需 API Key，秒级跑通整座 Novel Harness 影视城的全部机制（三版试片、隔离排演、状态机、预拍、平行宇宙分叉）。',
    },
    {
      id: 'deepseek',
      name: 'DeepSeek 官方 / OpenAI 兼容 API',
      type: 'openai_compat',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: process.env.DEEPSEEK_API_KEY || '',
      defaultModel: 'deepseek-chat',
      enabled: true,
      notes: '支持 Prefix-Cache 前缀缓存与高性价比长篇生成，填入 API Key 即可一键开机。',
    },
    {
      id: 'openai_compat',
      name: '自定义 OpenAI 兼容接口（OpenRouter / Gemini / 本地 Ollama）',
      type: 'openai_compat',
      baseUrl: process.env.OPENAI_BASE_URL || 'https://openrouter.ai/api/v1',
      apiKey: process.env.OPENAI_API_KEY || '',
      defaultModel: 'deepseek/deepseek-chat-v3',
      enabled: true,
      notes: '任意兼容 /v1/chat/completions 的强模型或本地模型皆可热插拔接入。',
    },
    {
      id: 'antigravity_local',
      name: 'Google Antigravity 本机订阅引擎',
      type: 'antigravity_local',
      defaultModel: 'antigravity-default',
      runtimeMode: 'auto',
      enabled: true,
      notes: '复用本机已登录的 Google Antigravity 订阅（自动探测 agy CLI 或 Python SDK），免 API Key、只读沙箱隔离、真流式直出。',
    },
    {
      id: 'codex_cli',
      name: 'OpenAI Codex 本机订阅引擎',
      type: 'codex_cli',
      defaultModel: 'codex-default',
      reasoningEffort: 'medium',
      runtimeMode: 'auto',
      enabled: true,
      notes: '复用本机已登录的 OpenAI Codex 订阅（自动探测 ChatGPT/Codex CLI），免 API Key、read-only 沙箱隔离、真流式直出。',
    },
    {
      id: 'dsh_sdk',
      name: 'DeepSeek Harness (dsh) 本机引擎',
      type: 'dsh_sdk',
      dshProfile: 'sdk-minimal',
      defaultModel: 'dsh-sdk-minimal',
      runtimeMode: 'auto',
      enabled: true,
      notes: '通过 @deepseek-ai/dsh-sdk-client 经 stdio JSON-RPC 驱动本机 DeepSeek Harness 运行时（支持流式增量与取消）。',
    },
    {
      id: 'agent_bridge',
      name: '子 Agent 仿真 API 桥接（零 API 费全链路验测）',
      type: 'agent_bridge',
      defaultModel: 'subagent-api-bridge',
      enabled: true,
      notes: '开发验证专用通道：100% 走真实非降级代码链路与严格校验，由外部子 Agent 充当模型 API 响应，零云端 API 费用。',
    },
  ];
}

export function createDefaultRoleRoutes(providerId = 'standin', model = 'standin-director-v1'): Record<CrewRole, RoleModelRoute> {
  return {
    empathy_intake: { role: 'empathy_intake', providerId, model, temperature: 0.75, enablePrefixCache: true },
    prose_renderer: { role: 'prose_renderer', providerId, model, temperature: 0.9, enablePrefixCache: true },
    async_scribe: { role: 'async_scribe', providerId, model, temperature: 0.2, enablePrefixCache: true },
    adaptive_dispatcher: { role: 'adaptive_dispatcher', providerId, model, temperature: 0.4, enablePrefixCache: true },
    actor_sandbox: { role: 'actor_sandbox', providerId, model, temperature: 0.85, enablePrefixCache: true },
    dna_decoder: { role: 'dna_decoder', providerId, model, temperature: 0.7, enablePrefixCache: true },
    priming_assistant: { role: 'priming_assistant', providerId, model, temperature: 0.75, enablePrefixCache: true },
    director: { role: 'director', providerId, model, temperature: 0.65, enablePrefixCache: true },
    screenwriter: { role: 'screenwriter', providerId, model, temperature: 0.4, enablePrefixCache: true },
    canon_steward: { role: 'canon_steward', providerId, model, temperature: 0.2, enablePrefixCache: true },
    critic_linter: { role: 'critic_linter', providerId, model, temperature: 0.35, enablePrefixCache: true },
  };
}

export function createDefaultHarnessConfig(): HarnessRuntimeConfig {
  return {
    activeMode: 'standin',
    pipelineVersion: 'v3',
    activeProfile: 'webnovel-flow',
    providers: createDefaultProviders(),
    roleRoutes: createDefaultRoleRoutes('standin', 'standin-director-v1'),
    maxNgRetries: 2,
    lookAheadEnabled: true,
    aiBlacklistStrictness: 'standard',
  };
}
