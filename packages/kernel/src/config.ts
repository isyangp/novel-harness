import type {
  CrewRole,
  HarnessRuntimeConfig,
  ProviderEndpointConfig,
  RoleModelRoute,
} from '@novel-harness/contracts';

export const ALL_CREW_ROLES: CrewRole[] = [
  'dna_decoder',
  'priming_assistant',
  'director',
  'screenwriter',
  'actor_sandbox',
  'canon_steward',
  'prose_renderer',
  'critic_linter',
];

export const CREW_ROLE_LABELS: Record<CrewRole, { title: string; tier: 'creative' | 'fast'; desc: string }> = {
  dna_decoder: { title: '书魂策划师', tier: 'creative', desc: '提炼前台极简书魂引子与后台故事/情感/世界构想骨架' },
  priming_assistant: { title: '备戏策划 / 导演助理', tier: 'creative', desc: '动态为演员与主笔准备候场默戏切片、全息活人档案与原声台词标本' },
  director: { title: '作家大脑总编 / 总导演', tier: 'creative', desc: '三版试片策划与双轨波浪轻定调（半页纸便利贴 + 按需排练开关）' },
  screenwriter: { title: '编剧与账本统筹', tier: 'fast', desc: '扫描伏笔、情感锚点、未清偿债务与空投名场面' },
  actor_sandbox: { title: '演员隔离排练室', tier: 'creative', desc: '按需触发强信息差对戏排练，并生成角色隐藏内心花絮' },
  canon_steward: { title: '场务 / 三维账本官', tier: 'fast', desc: '全章状态机提取（战力规则/情感锚点/未清偿债/道具伤势）与防崩校验' },
  prose_renderer: { title: '主笔（整章沉浸直出）', tier: 'creative', desc: '解除 JSON 束缚，携原文浸润前缀与上章尾段一气呵成写完整章' },
  critic_linter: { title: '毒舌去油编辑', tier: 'creative', desc: '独立去油减法精修（杀文学腔/段末总结/塑料台词）+ 黑名单体检指标' },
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
    dna_decoder: { role: 'dna_decoder', providerId, model, temperature: 0.7, enablePrefixCache: true },
    priming_assistant: { role: 'priming_assistant', providerId, model, temperature: 0.75, enablePrefixCache: true },
    director: { role: 'director', providerId, model, temperature: 0.65, enablePrefixCache: true },
    screenwriter: { role: 'screenwriter', providerId, model, temperature: 0.4, enablePrefixCache: true },
    actor_sandbox: { role: 'actor_sandbox', providerId, model, temperature: 0.85, enablePrefixCache: true },
    canon_steward: { role: 'canon_steward', providerId, model, temperature: 0.2, enablePrefixCache: true },
    prose_renderer: { role: 'prose_renderer', providerId, model, temperature: 0.88, enablePrefixCache: true },
    critic_linter: { role: 'critic_linter', providerId, model, temperature: 0.35, enablePrefixCache: true },
  };
}

export function createDefaultHarnessConfig(): HarnessRuntimeConfig {
  return {
    activeMode: 'standin',
    pipelineVersion: 'v2',
    providers: createDefaultProviders(),
    roleRoutes: createDefaultRoleRoutes('standin', 'standin-director-v1'),
    maxNgRetries: 2,
    lookAheadEnabled: true,
    aiBlacklistStrictness: 'standard',
  };
}
