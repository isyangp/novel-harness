export type StoryMode = 'original_remix' | 'parallel_fanfic';

export type PipelineVersion = 'v1' | 'v2' | 'v3';

export type PresentationMode = 'reader' | 'root';

export type HarnessProfileId = 'webnovel-flow' | 'literary-polish' | 'legacy-v2';

export type CrewRole =
  | 'empathy_intake'
  | 'dna_decoder'
  | 'priming_assistant'
  | 'director'
  | 'screenwriter'
  | 'actor_sandbox'
  | 'canon_steward'
  | 'prose_renderer'
  | 'critic_linter'
  | 'async_scribe'
  | 'adaptive_dispatcher';

export type ModelProviderType =
  | 'standin'
  | 'openai_compat'
  | 'dsh_sdk'
  | 'codex_cli'
  | 'antigravity_local'
  | 'agent_bridge';

export type LocalRuntimeProviderType = 'codex_cli' | 'antigravity_local' | 'dsh_sdk';

export type LocalRuntimeReasoningEffort = 'low' | 'medium' | 'high' | 'xhigh';

export type LocalRuntimeMode = 'auto' | 'cli' | 'app_server' | 'sdk_sidecar';

export interface StoryCustomization {
  worldStage: string;
  relationshipTension: string;
  sweetAngstRatio: string;
  mode: StoryMode;
  presetId: string;
  tweaks: string[];
  customWish?: string;
}

export interface HookCard {
  id: string;
  title: string;
  subtitle: string;
  tagline: string;
  badge: string;
  accentGradient: string;
  worldStage: string;
  relationshipTension: string;
  sweetAngstRatio: string;
  mode: StoryMode;
  defaultPresetId: string;
  samplePremise: string;
  seedCharacters: SeedCharacterSpec[];
  defaultWorldRules: string[];
}

export interface CharacterSoulProfile {
  /** 品格与底线（死也不退让的原则） */
  virtueAndCode: string;
  /** 性格底色 + 反差漏气口（哪里会犯傻/嘴硬/有烟火气） */
  temperamentAndFlaw: string;
  /** 核心执念（最想要又最怕失去的具体之物） */
  coreObsession: string;
  /** 战力/能力定位 + 动用底牌的硬代价 */
  powerTierAndCost: string;
  /** 绝对不会怎么说话（如：不讲排比大道理、不端着打机锋） */
  speechTaboos: string[];
  /** 3~5 句极具活人感的不同情绪原声例句（Few-Shot） */
  voiceSamples: string[];
}

export interface SeedCharacterSpec {
  id: string;
  name: string;
  role: 'protagonist' | 'love_interest' | 'antagonist' | 'ally' | 'wildcard';
  archetype: string;
  publicPersona: string;
  privateAgenda: string;
  initialOutfit: string;
  initialItems: string[];
  initialLocation: string;
  initialSecretTitle: string;
  initialSecretContent: string;
  speechStyle: string;
  initialAffection: number;
  soulProfile?: CharacterSoulProfile;
}

export interface DnaAnchor {
  id: string;
  label: string;
  type: 'thrill' | 'regret';
  description: string;
}

export interface DnaTweakOption {
  id: string;
  label: string;
  defaultChecked: boolean;
}

/**
 * 前台读者可见的扉页信息。引语可留空，措辞随本书读感调整。
 */
export interface ReaderPrelude {
  displayTitle: string;
  evocativeQuote: string;
  moodWhisper: string;
  optionalTweaks: DnaTweakOption[];
  /** 前台可克制展示的参考来源摘要（不含后台提示词或机密档案） */
  referenceSources?: ReferenceSourceAttribution[];
}

export type StoryPacingProfile =
  | 'slow_burn_warmth'
  | 'passionate_escalate'
  | 'suspense_irony';

export interface PrimingExcerpt {
  purpose: 'daily_breath' | 'emotional_peak' | 'world_tension';
  label: string;
  excerpt: string;
  craftNote: string;
}

/**
 * 后台剧组机密策划案：严禁直接暴露给普通读者 UI（电路板物理隔离 · 后台机箱层）
 */
export interface InternalStoryBible {
  sourceReference: string;
  emotionalSpine: string;
  storyPremiseArc: string;
  worldAndPowerSystem: string[];
  pacingProfile: StoryPacingProfile;
  primingExcerpts: PrimingExcerpt[];
  styleTaboos: string[];
  preparedBy: 'priming_assistant' | 'standin';
  initialAnchors?: Array<{ label: string; emotionalWeight: string }>;
  initialDebts?: Array<{
    kind: 'thrill_grudge' | 'emotional_promise' | 'mystery_threat';
    summary: string;
    intensity: 1 | 2 | 3 | 4 | 5;
  }>;
  compiledSoulPrefix?: string;
}

export interface BookDnaCard {
  id: string;
  sourceQuery: string;
  bookTitle: string;
  emotionalPoison: string;
  classicHooks: DnaAnchor[];
  worldRuleSkeleton: string[];
  recommendedTweaks: DnaTweakOption[];
  suggestedCustomization: StoryCustomization;
  seedCharacters: SeedCharacterSpec[];
  /** v2.0 前台成品层：极简书魂引子 */
  prelude?: ReaderPrelude;
  /** v2.0 后台机箱层：策划/导演助理动态备戏档案 */
  internalStoryBible?: InternalStoryBible;
  createdAt: string;
}

export type PilotAngle = 'climax_conflict' | 'hidden_perspective' | 'counterattack_glory';

export interface StepTelemetry {
  pluginId: string;
  role: CrewRole;
  providerType: ModelProviderType;
  model: string;
  latencyMs: number;
  inputTokensEst: number;
  outputTokensEst: number;
  prefixCacheHitEst: boolean;
  actualCacheHitTokens?: number;
  costCnyEst: number;
}

export interface ChapterTelemetry {
  totalLatencyMs: number;
  totalInputTokensEst: number;
  totalOutputTokensEst: number;
  prefixCacheHitRate: number;
  totalCostCnyEst: number;
  ngRetries: number;
  steps: StepTelemetry[];
}

export interface PilotOption {
  id: string;
  angle: PilotAngle;
  angleLabel: string;
  directorPitch: string;
  title: string;
  excerpt: string;
  hookLine: string;
  wordCount: number;
  openingLocation: string;
  focalCharacterId: string;
  telemetry: StepTelemetry;
}

export interface PilotBatch {
  id: string;
  projectId: string;
  round: number;
  userFeedback?: string;
  options: PilotOption[];
  createdAt: string;
}

export type CharacterAliveStatus = 'alive' | 'injured' | 'missing' | 'dead';

export interface CharacterState {
  id: string;
  name: string;
  role: 'protagonist' | 'love_interest' | 'antagonist' | 'ally' | 'wildcard';
  archetype: string;
  speechStyle: string;
  aliveStatus: CharacterAliveStatus;
  location: string;
  outfit: string;
  injuries: string[];
  heldItems: string[];
  affection: number;
  publicFacts: string[];
  knownSecretIds: string[];
  privateAgenda: string;
  emotionalState: string;
  /** v2.0 全息活人角色档案（品格/性格漏气口/战力与代价/原声标本） */
  soulProfile?: CharacterSoulProfile;
}

export interface WorldSecret {
  id: string;
  title: string;
  content: string;
  holderIds: string[];
  originChapter: number;
  revealedToAll: boolean;
}

export interface ForeshadowingItem {
  id: string;
  title: string;
  description: string;
  plantedChapter: number;
  status: 'open' | 'payoff_scheduled' | 'resolved';
  resolvedChapter?: number;
  payoffNote?: string;
}

export interface FutureBeat {
  id: string;
  instruction: string;
  targetWithinChapters: number;
  pinnedAtChapter: number;
  status: 'pending' | 'weaving' | 'completed';
  completedChapter?: number;
}

export interface DirectorDirective {
  id: string;
  kind: 'quick_button' | 'free_note' | 'paragraph_note';
  label?: string;
  instruction: string;
  selectedExcerpt?: string;
  createdAt: string;
  consumedAtChapter?: number;
}

export type ChapterMoodPhase = 'build_up' | 'escalate' | 'payoff';

export interface LivingAnchor {
  id: string;
  label: string;
  emotionalWeight: string;
  introducedChapter: number;
  lastCallbackChapter?: number;
  status: 'active' | 'shattered' | 'fulfilled';
}

export interface UnpaidDebt {
  id: string;
  kind: 'thrill_grudge' | 'emotional_promise' | 'mystery_threat';
  summary: string;
  createdChapter: number;
  intensity: 1 | 2 | 3 | 4 | 5;
  resolved: boolean;
}

export interface MiniArcState {
  arcIndex: number;
  chapterInArc: number;
  plannedArcLength: number;
  currentPhase: ChapterMoodPhase;
  arcGoal: string;
}

export interface WriterStickyNote {
  chapterTitle: string;
  sceneLocation: string;
  timelineLabel: string;
  moodPhase: ChapterMoodPhase;
  readerAftertaste: string;
  povCharacterId: string;
  hardBeats: string[];
  anchorsToTouch: string[];
  debtsToAdvance: string[];
  worldRuleReminders: string[];
  needIsolatedRehearsal: boolean;
  rehearsalFocus?: string;
  focalActorIds: string[];
  cliffhangerTarget: string;
  directivesAddressed: string[];
  futureBeatWovenId?: string;
}

export interface WorldSnapshot {
  projectId: string;
  branchId: string;
  chapterNumber: number;
  timelineLabel: string;
  currentSceneLocation: string;
  tensionLevel: number;
  worldRules: string[];
  characters: CharacterState[];
  secrets: WorldSecret[];
  foreshadowing: ForeshadowingItem[];
  futureBeats: FutureBeat[];
  pendingDirectives: DirectorDirective[];
  recentSummary: string;
  /** v2.0 活态三维账本增量字段（全部向后兼容） */
  schemaVersion?: number;
  powerScaleRules?: string[];
  livingAnchors?: LivingAnchor[];
  unpaidDebts?: UnpaidDebt[];
  miniArc?: MiniArcState;
  /** v3.0 活态手稿工作区（01_soul / 02_codex / 03_timeline / 04_whisper，随章节与分叉原子快照） */
  workspace?: StoryWorkspaceSnapshot;
}

// ---------- Novel Harness v3.0 Minimal Workspace, Empathy Intake & Context Seams ----------

export type CodexCategory =
  | 'character'
  | 'world_power'
  | 'location_faction'
  | 'thread_anchor';

export interface VerifiedQuoteAnchor {
  chapterNumber: number;
  chapterId?: string;
  quote: string;
  note?: string;
  matchMode?: 'exact' | 'normalized';
  excludedFromPrompt?: boolean;
}

export interface ArchivedVolumeRecord {
  id: string;
  fromChapter: number;
  toChapter: number;
  volumeTitle?: string;
  milestone: string;
  transitionReason?: string;
  summaries: RecentChapterSummary[];
  archivedCodexEntries?: Array<{ id: string; previousStatus: CodexEntry['status'] }>;
  archivedAt: string;
}

export interface CodexEntry {
  id: string;
  category: CodexCategory;
  title: string;
  aliases: string[];
  summary: string;
  /** 充实记忆详情（关系、伤势/持有物、承诺与阶段状态；缺省兼容旧书） */
  detail?: string;
  detailStale?: boolean;
  /** 经正文核对的关键原话（带章节号） */
  keyQuotes?: VerifiedQuoteAnchor[];
  alwaysActive?: boolean;
  status: 'active' | 'resolved' | 'deceased' | 'archived';
  introducedChapter: number;
  lastMentionedChapter: number;
  /** 可恢复归档元数据 */
  archivedAtChapter?: number;
  archivedReason?: string;
  /** 人工编辑优先标记：后台冷路径不得覆写或自动归档 */
  manuallyEdited?: boolean;
  manualUpdatedAt?: string;
}

export interface RecentChapterSummary {
  chapterNumber: number;
  title: string;
  summary: string;
  /** 经正文核对的本章关键原话（带章节号） */
  keyQuotes?: VerifiedQuoteAnchor[];
  /** 人工编辑优先标记 */
  manuallyEdited?: boolean;
}

export interface PendingReaderNote {
  id: string;
  note: string;
  selectedExcerpt?: string;
  createdAtChapter: number;
  status: 'active' | 'woven';
}

export interface ReferenceSourceAttribution {
  sourceType:
    | 'verified_public_meta'
    | 'model_high_confidence'
    | 'unverified'
    | 'user_supplied'
    | 'public_domain'
    | 'licensed'
    | 'original_calibration';
  label: string;
  attribution?: string;
  sourceUrl?: string;
  verified?: boolean;
}

export type ReferenceBundleItemKind =
  | 'user_excerpt'
  | 'licensed_excerpt'
  | 'public_domain_excerpt'
  | 'catalog_meta'
  | 'original_calibration'
  | (string & {});

export interface ReferenceBundleItem {
  kind: ReferenceBundleItemKind;
  title: string;
  text: string;
  source?: string;
}

export interface ReferenceBundle {
  /** 唯一来源表示：合规可溯源参考条目（按 kind 严格区分书目消歧 catalog_meta、真实选段与可选原创试音） */
  items: ReferenceBundleItem[];
  seed?: string;
  notes?: string[];
  builtAt?: string;
}

export interface ReferenceInjectionTrace {
  mode: 'none' | 'early_calibration' | 'established_voice_scene' | 'reader_correction_recall';
  candidateCount: number;
  injectedCount: number;
  injectedChars: number;
  injectedTitles: string[];
  injectedKinds: string[];
  reason: string;
  voiceReason?: string;
  budgetChars?: number;
  chapterNumber?: number;
}

export interface WhisperArchiveEntry {
  id: string;
  content: string;
  chapterNumber?: number;
  status: 'completed';
  completedAt: string;
  source?: 'manual' | 'auto';
  /** pacing_flat is retained only for historical snapshots. */
  reason?: 'manual_complete' | 'auto_expired' | 'auto_replaced' | 'pacing_flat';
}

export interface WorkspaceCorrectionRecord {
  id: string;
  targetKind: 'codex' | 'summary' | 'soul' | 'brief' | 'milestone' | 'whisper';
  targetId?: string;
  field: string;
  beforeValue?: string;
  afterValue: string;
  actor: 'author' | 'system';
  source: string;
  chapterNumber?: number;
  createdAt: string;
}

export type WorkspaceManualEditableField =
  | 'soulMd'
  | 'creativeBrief'
  | 'volumeMilestonesMd'
  | 'whisperMd';

export interface PendingScribeBackfillItem {
  chapterId: string;
  chapterNumber: number;
  title: string;
  errorCategory?: string;
  errorMessage: string;
  failedAt: string;
}

export interface ChapterScribeState {
  status: 'completed' | 'failed_retryable';
  attempts: number;
  errorCategory?: string;
  errorMessage?: string;
  updatedAt: string;
}

export interface PendingCompactionTask {
  id: string;
  fromChapter: number;
  toChapter: number;
  foldCount: number;
  volumeTitle?: string;
  transitionReason?: string;
  archiveCodex: boolean;
  failedAt?: string;
  errorMessage?: string;
}

export type ReadingVibePreset =
  | 'hot_blooded'
  | 'playful_witty'
  | 'sharp_tension'
  | 'noir_suspense'
  | 'warm_slice'
  | 'literary_restraint';

export interface StoryVibeProfile {
  preset: ReadingVibePreset;
  label: string;
  titleStyle: string;
  openingHookGoal?: string;
  omitEpigraph?: boolean;
}

export interface ReaderIntentSeed {
  /** Exact user input seed from lobby/intake, preserved verbatim. */
  sourceQuery: string;
  /** Verbatim plain-language answers and choices confirmed during intake. */
  confirmedPreferences: string[];
  /** True when the reader skipped the remaining intake. */
  hasExplicitSkip?: boolean;
}

export interface StoryWorkspaceSnapshot {
  version: 3;
  soulMd: string;
  readerIntent?: ReaderIntentSeed;
  soulEmergentFromProse?: boolean;
  /** 专业创作简报：由采风结果转译出的明确要求、偏好优先级、弱推断与可发挥余地 */
  creativeBrief?: string;
  /** 开书时确定的读感，作为跨章写作前缀的一部分 */
  vibeProfile?: StoryVibeProfile;
  /** 强来源隔离的合规参考包（由 ./referenceBundle 构建并在采风与开书间透传） */
  referenceBundle?: ReferenceBundle;
  lastReferenceTrace?: ReferenceInjectionTrace;
  codex: CodexEntry[];
  volumeMilestonesMd: string;
  recentSummaries: RecentChapterSummary[];
  /** 可恢复的卷志归档（保留完整折叠前摘要与原话） */
  archivedVolumes?: ArchivedVolumeRecord[];
  pendingCompaction?: PendingCompactionTask;
  /** 模型判定卷转换后的近章窗口大小：常规最多 8 章，卷转换后紧邻新章收窄为 1 章 */
  recentProseWindowChapters?: number;
  /** 最近一次触发卷转换的章节号 */
  lastVolumeTransitionChapter?: number;
  /** 人工编辑过的顶层字段（后台冷路径不得静默覆写） */
  manualEditedFields?: WorkspaceManualEditableField[];
  /** 冷路径记账失败待重试记录（仅记录真实失败，绝不以假模板冒充成功） */
  pendingScribeBackfill?: PendingScribeBackfillItem[];
  whisperMd: string;
  autoWhisperMd?: string;
  corrections?: WorkspaceCorrectionRecord[];
  /** 已标记完成的幕后耳语历史（不删除，最新优先展示并支持超 3 条折叠） */
  whisperArchive?: WhisperArchiveEntry[];
  pendingReaderNotes: PendingReaderNote[];
}

export type WorkspacePatch = Partial<Pick<StoryWorkspaceSnapshot,
  WorkspaceManualEditableField | 'referenceBundle' | 'whisperArchive' | 'pendingReaderNotes'
>> & {
  codex?: Array<Pick<CodexEntry, 'id'> & Partial<CodexEntry>>;
  recentSummaries?: Array<Pick<RecentChapterSummary, 'chapterNumber'> & Partial<RecentChapterSummary>>;
};

/** Extract the author-owned text from the effective whisper stored for existing readers. */
export function getManualWhisper(workspace: StoryWorkspaceSnapshot): string {
  if (!workspace.manualEditedFields?.includes('whisperMd')) return '';
  const auto = workspace.autoWhisperMd;
  if (!auto) return workspace.whisperMd;
  if (workspace.whisperMd === auto) return '';
  const suffix = `\n${auto}`;
  return workspace.whisperMd.endsWith(suffix)
    ? workspace.whisperMd.slice(0, -suffix.length)
    : workspace.whisperMd;
}

export type IntakeQuestionKind = 'single' | 'multi' | 'rank' | 'text';

export interface EmpathySliceOption {
  id: string;
  excerpt: string;
  caption?: string;
  /** 可选简短标题（用于多选 / 排序 / 歧义澄清选项） */
  label?: string;
}

export interface IntakeQuestion {
  id: string;
  kind: IntakeQuestionKind;
  prompt: string;
  helperText?: string;
  /** 下游映射维度（如：作品消歧 / 冲突烈度 / 叙事节奏 / 情绪落点 / 成长正反馈） */
  targetDimension?: string;
  /** 是否为题材或作品歧义的诚实追问题 */
  isDisambiguation?: boolean;
  /** 单选/多选/排序是否附带一句可选自由补充 */
  allowCustomNote?: boolean;
  /** 多选最多可选数量 */
  maxSelections?: number;
  /** 文本题占位引导 */
  placeholder?: string;
  /** single / multi / rank 选项；text 可为空数组 */
  options: EmpathySliceOption[];
}

export interface EmpathyPromptStep {
  stepIndex: number;
  /** 兼容旧版：单题主标题或本屏合集引导语 */
  gentleQuestion: string;
  /** 兼容旧版：首题选项镜像 */
  options: EmpathySliceOption[];
  allowSkipLabel: string;
  /** 正式流程题型：单题时为对应题型，多题合并屏时为 'group' */
  questionKind?: IntakeQuestionKind | 'group';
  /** 正式流程主字段：本屏 1~3 道可合并独立题（单选 / 多选 / 排序 / 文本） */
  questions?: IntakeQuestion[];
  /** 本轮极克制的认知定位或诚实歧义说明（绝不做懂哥评价） */
  recognitionNote?: string;
  /** 内部可观测：本轮为何追问或收束 */
  rationale?: string;
}

export interface IntakeQuestionAnswer {
  questionId: string;
  kind: IntakeQuestionKind;
  selectedOptionId?: string;
  selectedOptionIds?: string[];
  rankedOptionIds?: string[];
  textValue?: string;
  freeWhisper?: string;
  skipped?: boolean;
}

export interface EmpathyIntakeChoice {
  stepIndex: number;
  optionId?: string;
  selectedOptionIds?: string[];
  rankedOptionIds?: string[];
  textValue?: string;
  skipped?: boolean;
  freeWhisper?: string;
  /** 本屏包含多道可合并独立题时的逐题结构化回答 */
  answers?: IntakeQuestionAnswer[];
}

export interface EmpathyIntakeSession {
  id: string;
  sourceQuery: string;
  /** 用户自贴参考文本（可选，起始输入或采风途中可补充） */
  userExcerpt?: string;
  /** 由 buildReferenceBundle(seed, userExcerpt) 构建的合规参考包 */
  referenceBundle?: ReferenceBundle;
  /** 规范化参考来源列表（便于采风页 / 扉页克制展示出处） */
  referenceSources?: ReferenceSourceAttribution[];
  steps: EmpathyPromptStep[];
  selectedChoices: EmpathyIntakeChoice[];
  /** 正式多轮自适应流程默认启用；兼容旧版一次多步静态模式 */
  flowMode?: 'formal' | 'legacy';
  /** 模型是否判断已足够收束、可直接开书 */
  readyToCommit?: boolean;
  /** 收束说明 */
  stopReason?: string;
  /** 当前已进行轮次与交互预算护栏上限 */
  roundCount?: number;
  maxRounds?: number;
  /** 是否检测到待澄清的题材/作品歧义 */
  hasAmbiguity?: boolean;
  ambiguityNote?: string;
  prelude?: {
    bookTitle: string;
    epigraph: string;
    referenceSources?: ReferenceSourceAttribution[];
  };
  createdAt: string;
}

export type ContextSlot =
  | 'soul_prefix'
  | 'timeline_memory'
  | 'codex_active'
  | 'reference_pack'
  | 'recent_prose'
  | 'whisper_tail';

export interface ContextSlice {
  id: string;
  slot: ContextSlot;
  priority: number;
  content: string;
}

export interface AssembledChapterContext {
  stablePrefixPrompt: string;
  dynamicUserPrompt: string;
  activatedCodexIds: string[];
  activatedCodexTitles: string[];
  slices: ContextSlice[];
  referenceInjectionTrace?: ReferenceInjectionTrace;
}

export interface IsolationAudit {
  actorId: string;
  allowedSecretIds: string[];
  excludedSecretIds: string[];
  excludedAgendaActorIds: string[];
}

export interface CharacterPrivateView {
  actorId: string;
  actorName: string;
  role: CharacterState['role'];
  speechStyle: string;
  selfState: CharacterState;
  knownSecrets: WorldSecret[];
  otherCharactersPublic: Array<{
    id: string;
    name: string;
    role: CharacterState['role'];
    aliveStatus: CharacterAliveStatus;
    location: string;
    outfit: string;
    injuries: string[];
    publicFacts: string[];
    emotionalState: string;
  }>;
  currentSceneLocation: string;
  timelineLabel: string;
  recentPublicSummary: string;
  isolationAudit: IsolationAudit;
}

export type CanonEventType =
  | 'PROJECT_CREATED'
  | 'PILOT_SELECTED'
  | 'CHAPTER_CANONIZED'
  | 'CHAPTER_GENERATED'

  | 'DIRECTOR_NOTE_ADDED'
  | 'FUTURE_BEAT_PINNED'
  | 'MANUAL_STATE_PATCH'
  | 'BRANCH_FORKED'
  | 'CHAPTER_RETAKEN'
  | 'READER_NOTE_ADDED'
  | 'WORKSPACE_UPDATED'
  | 'VOLUME_COMPACTED'
  | 'ACTOR_WHISPER_GENERATED';

export interface CanonEvent {
  id: string;
  projectId: string;
  branchId: string;
  chapterNumber: number;
  type: CanonEventType;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface StoryBranch {
  id: string;
  projectId: string;
  name: string;
  parentBranchId: string | null;
  forkFromChapterId: string | null;
  forkFromChapterNumber: number;
  forkHypothesis?: string;
  headChapterId: string | null;
  createdAt: string;
}

export interface ActorRehearsalTurn {
  actorId: string;
  actorName: string;
  publicAction: string;
  spokenDialogue: string;
  subtext: string;
  hiddenThought: string;
  isolationAudit: IsolationAudit;
}

export interface CharacterSecretDiary {
  actorId: string;
  actorName: string;
  role: CharacterState['role'];
  title: string;
  mood: string;
  entry: string;
  secretReferenced?: string;
}

export interface CriticReport {
  passed: boolean;
  score: number;
  blacklistHits: string[];
  continuityIssues: string[];
  feedback: string;
  attempt: number;
}

export interface ChapterStateDelta {
  timelineLabel?: string;
  currentSceneLocation?: string;
  tensionDelta?: number;
  characterUpdates?: Array<{
    characterId: string;
    aliveStatus?: CharacterAliveStatus;
    location?: string;
    outfit?: string;
    addInjuries?: string[];
    removeInjuries?: string[];
    addItems?: string[];
    removeItems?: string[];
    affectionDelta?: number;
    addPublicFacts?: string[];
    learnSecretIds?: string[];
    emotionalState?: string;
    privateAgenda?: string;
  }>;
  newSecrets?: Array<{
    id?: string;
    title: string;
    content: string;
    holderIds: string[];
    revealedToAll?: boolean;
  }>;
  revealSecretIds?: string[];
  newForeshadowing?: Array<{
    title: string;
    description: string;
  }>;
  resolveForeshadowingIds?: Array<{
    id: string;
    payoffNote: string;
  }>;
  completedFutureBeatIds?: string[];
  consumedDirectiveIds?: string[];
  /** v2.0 三维活态记忆账本增量操作 */
  powerScaleUpdates?: string[];
  newAnchors?: Array<{
    id?: string;
    label: string;
    emotionalWeight: string;
  }>;
  updateAnchors?: Array<{
    idOrLabel: string;
    callback?: boolean;
    status?: LivingAnchor['status'];
  }>;
  newDebts?: Array<{
    id?: string;
    kind: UnpaidDebt['kind'];
    summary: string;
    intensity?: 1 | 2 | 3 | 4 | 5;
  }>;
  resolveDebtIds?: string[];
  miniArcUpdate?: Partial<MiniArcState>;
  cliffhangerHook?: string;
  summaryAddition: string;
}

export interface ChapterNode {
  id: string;
  projectId: string;
  branchId: string;
  parentChapterId: string | null;
  chapterNumber: number;
  title: string;
  content: string;
  wordCount: number;
  cliffhangerHook: string;
  directorBeatSummary: string;
  screenwriterNotes: string[];
  rehearsalTurns: ActorRehearsalTurn[];
  secretDiaries: CharacterSecretDiary[];
  criticReport: CriticReport;
  worldSnapshot: WorldSnapshot;
  telemetry: ChapterTelemetry;
  isPreproduced: boolean;
  generationFingerprint?: string;
  pipelineVersion?: PipelineVersion;
  stickyNote?: WriterStickyNote;
  rawDraftWordCount?: number;
  editorSummary?: string;
  /** v3.0 极简遥测与按需唤醒记录（仅 Root 模式可见） */
  codexActivatedIds?: string[];
  referenceInjectionTrace?: ReferenceInjectionTrace;
  compactionTriggered?: boolean;
  dispatcherTriggered?: boolean;
  streamed?: boolean;
  /** v3 续写策略与窗口校验元数据（缺失兼容 legacy_tail；Reader 视图剥离） */
  recentProseMode?: 'legacy_tail' | 'recent_full';
  recentProseWindowChapters?: number;
  /** 本章冷路径是否由模型判定发生卷转换（Reader 视图剥离） */
  volumeTransitionTriggered?: boolean;
  /** 冷路径记账状态：失败时标记可重试/可恢复，绝不以假模板冒充成功（Reader 视图剥离） */
  scribeState?: ChapterScribeState;
  createdAt: string;
}

export interface StoryProject {
  id: string;
  title: string;
  logline: string;
  /** 与本书读感同频的扉页引语，可省略或留空 */
  epigraph?: string;
  /** 用户 Give Anything 原始输入（用于书架溯源） */
  sourceQuery?: string;
  /** 从用户 Give Anything（及采风附言）提炼的具体灵感关键词 */
  inspirationKeywords?: string[];
  /** 真实记录的创作模型名（来自章节/建书遥测，绝不推测） */
  creatorModel?: string;
  /** 加入「今日拾遗」的时间戳（用于书架状态标识） */
  curatedAt?: string;
  /** 书架列表展示用：当前分支已生成章节数（派生只读视图字段） */
  chapterCount?: number;
  harnessVersion?: 1 | 2 | 3;
  intakeSessionId?: string;
  sourceHookId?: string;
  dnaCard?: BookDnaCard;
  prelude?: ReaderPrelude;
  storyBible?: InternalStoryBible;
  customization: StoryCustomization;
  activeBranchId: string;
  activePresetId: string;
  selectedPilot?: PilotOption;
  latestPilotBatch?: PilotBatch;
  createdAt: string;
  updatedAt: string;
}

export interface ProviderEndpointConfig {
  id: string;
  name: string;
  type: ModelProviderType;
  baseUrl?: string;
  apiKey?: string;
  dshProfile?: string;
  /** 本机订阅引擎的可执行文件路径（或 Python 解释器路径，留空则自动探测） */
  binaryPath?: string;
  /** 推理强度档位（支持 Codex / Antigravity 等本机订阅引擎） */
  reasoningEffort?: LocalRuntimeReasoningEffort;
  timeoutMs?: number;
  /** 运行形态覆盖（auto 自动优选 / cli / app_server / sdk_sidecar） */
  runtimeMode?: LocalRuntimeMode;
  defaultModel: string;
  enabled: boolean;
  notes?: string;
}

export interface LocalRuntimeDetectionStatus {
  providerId: string;
  providerType: LocalRuntimeProviderType;
  installed: boolean;
  /** true=已确认登录态，false=确认未登录，null=需测连时由官方运行时校验 */
  authenticated: boolean | null;
  ready: boolean;
  mode: 'cli' | 'app_server' | 'sdk_sidecar' | 'none';
  binaryPath?: string;
  version?: string;
  summary: string;
  installHint?: string;
  checkedAt: string;
}

export interface RoleModelRoute {
  role: CrewRole;
  providerId: string;
  model: string;
  temperature: number;
  enablePrefixCache: boolean;
}

export interface HarnessRuntimeConfig {
  activeMode: ModelProviderType;
  pipelineVersion?: PipelineVersion;
  activeProfile?: HarnessProfileId;
  providers: ProviderEndpointConfig[];
  roleRoutes: Record<CrewRole, RoleModelRoute>;
  maxNgRetries: number;
  lookAheadEnabled: boolean;
  aiBlacklistStrictness: 'standard' | 'strict';
}

export type RuntimeConfigPatch = Omit<Partial<HarnessRuntimeConfig>, 'roleRoutes'> & {
  roleRoutes?: Partial<HarnessRuntimeConfig['roleRoutes']>;
};

export interface CrewPreset {
  id: string;
  name: string;
  badge: string;
  tagline: string;
  description: string;
  styleAnchor: string;
  pacingRule: string;
  dialogueRule: string;
  extraBlacklist: string[];
  recommendedWorldStage: string;
}

export interface RegisteredPluginInfo {
  id: string;
  name: string;
  version: string;
  category: 'kernel' | 'canon' | 'crew' | 'extension';
  role?: CrewRole;
  description: string;
  status: 'active' | 'standby' | 'extension_slot';
  cordisService?: string;
}

export interface LookAheadJobStatus {
  projectId: string;
  branchId: string;
  /** 该预拍作业对应的父章节 ID（仅与当前分支 headChapterId 一致时才可能为 ready） */
  afterChapterId?: string;
  targetChapterNumber: number;
  revision: number;
  generationFingerprint?: string;
  status: 'idle' | 'queued' | 'producing' | 'ready' | 'invalidated' | 'error';
  readyChapterId?: string;
  error?: string;
  updatedAt: string;
}

export interface ContinuityIssue {
  code: string;
  severity: 'error' | 'warning';
  message: string;
  characterId?: string;
}

export interface ProjectDetailResponse {
  presentationMode?: PresentationMode;
  project: StoryProject;
  branches: StoryBranch[];
  chapters: ChapterNode[];
  activeSnapshot: WorldSnapshot;
  lookAhead: LookAheadJobStatus;
  recentEvents: CanonEvent[];
}

export interface CuratedPickItem {
  id: string;
  kind: 'preset' | 'project';
  title: string;
  kicker: string;
  line: string;
  /** preset 类型触发 Give Anything 灵感输入 */
  query?: string;
  /** project 类型指向私享书架项目 */
  projectId?: string;
  inspirationKeywords?: string[];
  creatorModel?: string;
  chapterCount?: number;
  addedAt: string;
}
