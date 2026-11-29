export type StoryMode = 'original_remix' | 'parallel_fanfic';

export type CrewRole =
  | 'dna_decoder'
  | 'director'
  | 'screenwriter'
  | 'actor_sandbox'
  | 'canon_steward'
  | 'prose_renderer'
  | 'critic_linter';

export type ModelProviderType = 'standin' | 'openai_compat' | 'dsh_sdk';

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
  | 'CHAPTER_RETAKEN';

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
  createdAt: string;
}

export interface StoryProject {
  id: string;
  title: string;
  logline: string;
  sourceHookId?: string;
  dnaCard?: BookDnaCard;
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
  project: StoryProject;
  branches: StoryBranch[];
  chapters: ChapterNode[];
  activeSnapshot: WorldSnapshot;
  lookAhead: LookAheadJobStatus;
  recentEvents: CanonEvent[];
}
