import type {
  CrewRole,
  HarnessRuntimeConfig,
  ProviderEndpointConfig,
  RoleModelRoute,
} from '@novel-harness/contracts';

export const ALL_CREW_ROLES: CrewRole[] = [
  'dna_decoder',
  'director',
  'screenwriter',
  'actor_sandbox',
  'canon_steward',
  'prose_renderer',
  'critic_linter',
];

export const CREW_ROLE_LABELS: Record<CrewRole, { title: string; tier: 'creative' | 'fast'; desc: string }> = {
  dna_decoder: { title: 'DNA 逆向解析师', tier: 'creative', desc: '提炼名作情绪毒药、爽点锚点与世界骨架' },
  director: { title: '总导演', tier: 'creative', desc: '三版试片视角策划、节奏钩子与改戏指令调度' },
  screenwriter: { title: '编剧', tier: 'fast', desc: '伏笔账本追踪、空投名场面铺垫与节拍设计' },
  actor_sandbox: { title: '演员隔离排练室', tier: 'creative', desc: '角色信息隔离潜台词对戏与片场秘密日记' },
  canon_steward: { title: '场务 / 服化道状态官', tier: 'fast', desc: '确定性世界状态机更新与道具伤势记账' },
  prose_renderer: { title: '执笔渲染师', tier: 'creative', desc: '将排练实录渲染为沉浸网文正文' },
  critic_linter: { title: '毒舌审片官', tier: 'fast', desc: 'AI 套话黑名单门禁与连贯性 NG 打回' },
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
      id: 'dsh_sdk',
      name: 'DeepSeek Harness (dsh) 无头 SDK 引擎',
      type: 'dsh_sdk',
      dshProfile: 'sdk-minimal',
      defaultModel: 'dsh-sdk-minimal',
      enabled: true,
      notes: '通过 @deepseek-ai/dsh-sdk-client 经 stdio JSON-RPC 驱动本机 DeepSeek Harness 无头运行时。',
    },
  ];
}

export function createDefaultRoleRoutes(providerId = 'standin', model = 'standin-director-v1'): Record<CrewRole, RoleModelRoute> {
  return {
    dna_decoder: { role: 'dna_decoder', providerId, model, temperature: 0.7, enablePrefixCache: true },
    director: { role: 'director', providerId, model, temperature: 0.8, enablePrefixCache: true },
    screenwriter: { role: 'screenwriter', providerId, model, temperature: 0.5, enablePrefixCache: true },
    actor_sandbox: { role: 'actor_sandbox', providerId, model, temperature: 0.85, enablePrefixCache: true },
    canon_steward: { role: 'canon_steward', providerId, model, temperature: 0.2, enablePrefixCache: true },
    prose_renderer: { role: 'prose_renderer', providerId, model, temperature: 0.85, enablePrefixCache: true },
    critic_linter: { role: 'critic_linter', providerId, model, temperature: 0.2, enablePrefixCache: true },
  };
}

export function createDefaultHarnessConfig(): HarnessRuntimeConfig {
  return {
    activeMode: 'standin',
    providers: createDefaultProviders(),
    roleRoutes: createDefaultRoleRoutes('standin', 'standin-director-v1'),
    maxNgRetries: 2,
    lookAheadEnabled: true,
    aiBlacklistStrictness: 'standard',
  };
}
