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

export type ModelProviderType = 'standin' | 'openai_compat' | 'dsh_sdk' | 'agent_bridge';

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
 * 前台读者可见：极简、克制、零“懂哥点评”（电路板物理隔离 · 前台成品层）
 */
export interface ReaderPrelude {
  displayTitle: string;
  evocativeQuote: string;
  moodWhisper: string;
  optionalTweaks: DnaTweakOption[];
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

export interface CodexEntry {
  id: string;
  category: CodexCategory;
  title: string;
  aliases: string[];
  summary: string;
  alwaysActive?: boolean;
  status: 'active' | 'resolved' | 'deceased' | 'archived';
  introducedChapter: number;
  lastMentionedChapter: number;
}

export interface RecentChapterSummary {
  chapterNumber: number;
  title: string;
  summary: string;
}

export interface PendingReaderNote {
  id: string;
  note: string;
  selectedExcerpt?: string;
  createdAtChapter: number;
  status: 'active' | 'woven';
}

export interface StoryWorkspaceSnapshot {
  version: 3;
  soulMd: string;
  codex: CodexEntry[];
  volumeMilestonesMd: string;
  recentSummaries: RecentChapterSummary[];
  whisperMd: string;
  pendingReaderNotes: PendingReaderNote[];
}

export interface EmpathySliceOption {
  id: string;
  excerpt: string;
  caption?: string;
}

export interface EmpathyPromptStep {
  stepIndex: number;
  gentleQuestion: string;
  options: EmpathySliceOption[];
  allowSkipLabel: string;
}

export interface EmpathyIntakeChoice {
  stepIndex: number;
  optionId?: string;
  skipped?: boolean;
  freeWhisper?: string;
}

export interface EmpathyIntakeSession {
  id: string;
  sourceQuery: string;
  steps: EmpathyPromptStep[];
  selectedChoices: EmpathyIntakeChoice[];
  prelude?: {
    bookTitle: string;
    epigraph: string;
  };
  createdAt: string;
}

export type ContextSlot =
  | 'soul_prefix'
  | 'timeline_memory'
  | 'codex_active'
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
  pipelineVersion?: PipelineVersion;
  stickyNote?: WriterStickyNote;
  rawDraftWordCount?: number;
  editorSummary?: string;
  /** v3.0 极简遥测与按需唤醒记录（仅 Root 模式可见） */
  codexActivatedIds?: string[];
  compactionTriggered?: boolean;
  dispatcherTriggered?: boolean;
  streamed?: boolean;
  createdAt: string;
}

export interface StoryProject {
  id: string;
  title: string;
  logline: string;
  /** v3.0 扉页极简留白引语（零懂哥评语） */
  epigraph?: string;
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
  defaultModel: string;
  enabled: boolean;
  notes?: string;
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
  targetChapterNumber: number;
  revision: number;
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
