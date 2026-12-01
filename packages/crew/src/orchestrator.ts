import crypto from 'node:crypto';
import { Context, Service } from '@deepseek-ai/cordis';
import type {
  ArchivedVolumeRecord,
  BookDnaCard,
  ChapterNode,
  ChapterTelemetry,
  CharacterSecretDiary,
  CharacterState,
  DirectorDirective,
  EmpathyIntakeChoice,
  EmpathyIntakeSession,
  FutureBeat,
  InternalStoryBible,
  LivingAnchor,
  PendingCompactionTask,
  PendingReaderNote,
  PilotBatch,
  PresentationMode,
  ProjectDetailResponse,
  SeedCharacterSpec,
  StepTelemetry,
  StoryBranch,
  StoryCustomization,
  StoryProject,
  StoryWorkspaceSnapshot,
  UnpaidDebt,
  WorkspacePatch,
  WorldSecret,
  WorldSnapshot,
} from '@novel-harness/contracts';
import type { ModelStreamCallbacks } from '@novel-harness/kernel';
import '@novel-harness/kernel';
import { isLengthTruncationError } from './utils/llmJson.js';
import { getHookCardById, getPresetById } from './catalog.js';
import { adaptiveDispatcherPlugin } from './harness/adaptiveDispatcher.js';
import { asyncScribePlugin, restoreArchivedVolume } from './harness/asyncScribe.js';
import {
  contextAssemblerPlugin,
  getActiveRecentProseMode,
  getTargetRecentProseWindow,
  MAX_RECENT_FULL_CHAPTERS,
  type RecentProseMode,
  type RecentChapterInput,
} from './harness/contextAssembler.js';
import { applyWorkspacePatch } from './harness/workspaceEdits.js';
import { directStreamWriterPlugin } from './harness/directStreamWriter.js';
import { offstageActorPlugin } from './harness/offstageActor.js';
import { actorSandboxPlugin } from './plugins/actorSandbox.js';
import { directorPlugin } from './plugins/director.js';
import { dnaDecoderPlugin } from './plugins/dnaDecoder.js';
import { empathyIntakePlugin, throwIfIntakeAborted } from './plugins/empathyIntake.js';
import { primingAssistantPlugin } from './plugins/primingAssistant.js';
import {
  getActiveBlacklist,
  proseAndCriticPlugins,
} from './plugins/proseAndCritic.js';
import { screenwriterPlugin } from './plugins/screenwriter.js';

declare module '@deepseek-ai/cordis' {
  interface Context {
    storyCrew: StoryCrewOrchestrator;
  }
}

export class WorkspaceRevisionConflictError extends Error {
  readonly statusCode = 409;
  readonly code = 'REVISION_CONFLICT';

  constructor(
    public readonly branchId: string,
    public readonly currentRevision: number,
    public readonly workspace: StoryWorkspaceSnapshot,
  ) {
    super('手记已更新，请合并最新版本后重新保存。');
    this.name = 'WorkspaceRevisionConflictError';
  }
}

function seedToWorldSnapshot(params: {
  projectId: string;
  branchId: string;
  worldRules: string[];
  seedCharacters: SeedCharacterSpec[];
  logline: string;
  storyBible?: InternalStoryBible;
}): WorldSnapshot {
  const secrets: WorldSecret[] = [];
  const characters: CharacterState[] = params.seedCharacters.map((seed, idx) => {
    const secretId = `sec_seed_${idx + 1}`;
    secrets.push({
      id: secretId,
      title: seed.initialSecretTitle,
      content: seed.initialSecretContent,
      holderIds: [seed.id],
      originChapter: 0,
      revealedToAll: false,
    });

    return {
      id: seed.id,
      name: seed.name,
      role: seed.role,
      archetype: seed.archetype,
      speechStyle: seed.speechStyle,
      aliveStatus: 'alive',
      location: seed.initialLocation,
      outfit: seed.initialOutfit,
      injuries: [],
      heldItems: [...seed.initialItems],
      affection: seed.initialAffection,
      publicFacts: [seed.publicPersona],
      knownSecretIds: [secretId],
      privateAgenda: seed.privateAgenda,
      emotionalState: '蓄势待发',
      soulProfile: seed.soulProfile ? structuredClone(seed.soulProfile) : undefined,
    };
  });

  const leadLocation =
    characters.find((c) => c.role === 'protagonist')?.location ||
    characters[0]?.location ||
    '故事初始场景';

  const livingAnchors: LivingAnchor[] = (params.storyBible?.initialAnchors ?? []).map((a, idx) => ({
    id: `anc_init_${idx + 1}`,
    label: a.label,
    emotionalWeight: a.emotionalWeight,
    introducedChapter: 0,
    status: 'active',
  }));

  const unpaidDebts: UnpaidDebt[] = (params.storyBible?.initialDebts ?? []).map((d, idx) => ({
    id: `debt_init_${idx + 1}`,
    kind: d.kind,
    summary: d.summary,
    createdChapter: 0,
    intensity: d.intensity,
    resolved: false,
  }));

  const powerScaleRules =
    params.storyBible?.worldAndPowerSystem && params.storyBible.worldAndPowerSystem.length > 0
      ? [...params.storyBible.worldAndPowerSystem]
      : [...params.worldRules];

  return {
    projectId: params.projectId,
    branchId: params.branchId,
    chapterNumber: 0,
    timelineLabel: '序幕 · 山雨之前',
    currentSceneLocation: leadLocation,
    tensionLevel: 50,
    worldRules: [...params.worldRules],
    characters,
    secrets,
    foreshadowing: [
      {
        id: 'fs_opening_1',
        title: secrets[0]?.title || '开局暗线悬念',
        description: secrets[0]?.content || params.logline,
        plantedChapter: 0,
        status: 'open',
      },
    ],
    futureBeats: [],
    pendingDirectives: [],
    recentSummary: params.logline,
    schemaVersion: 2,
    powerScaleRules,
    livingAnchors,
    unpaidDebts,
    miniArc: {
      arcIndex: 1,
      chapterInArc: 0,
      plannedArcLength: 3,
      currentPhase: 'build_up',
      arcGoal: '黄金三章小波浪：立活人与切肤困境 → 危机与实力压迫加码 → 首次硬核破局与情感锚点兑现',
    },
  };
}

function aggregateTelemetry(steps: StepTelemetry[], ngRetries: number): ChapterTelemetry {
  const totalLatencyMs = steps.reduce((acc, s) => acc + s.latencyMs, 0);
  const totalInputTokensEst = steps.reduce((acc, s) => acc + s.inputTokensEst, 0);
  const totalOutputTokensEst = steps.reduce((acc, s) => acc + s.outputTokensEst, 0);
  const totalCostCnyEst = Number(steps.reduce((acc, s) => acc + s.costCnyEst, 0).toFixed(5));
  const hitCount = steps.filter((s) => s.prefixCacheHitEst).length;
  const prefixCacheHitRate = steps.length > 0 ? Number((hitCount / steps.length).toFixed(2)) : 0;

  return {
    totalLatencyMs,
    totalInputTokensEst,
    totalOutputTokensEst,
    prefixCacheHitRate,
    totalCostCnyEst,
    ngRetries,
    steps,
  };
}

const MAX_UNCLAIMED_CH1_PRESTREAMS = 8;
const UNCLAIMED_CH1_PRESTREAM_TTL_MS = 15 * 60_000;

interface Ch1PrestreamEntry {
  projectId: string;
  branchId: string;
  generationFingerprint: string;
  baseRevision: number;
  recentProseMode: RecentProseMode;
  abortController: AbortController;
  chunks: string[];
  listeners: Set<(chunk: string) => void>;
  status: 'running' | 'completed' | 'failed' | 'aborted';
  chapter?: ChapterNode;
  error?: unknown;
  attached: boolean;
  expirationTimer?: ReturnType<typeof setTimeout>;
  promise: Promise<ChapterNode | null>;
}

export class StoryCrewOrchestrator extends Service {
  private readonly inFlightColdPaths = new Map<string, {
    projectId: string;
    abortController: AbortController;
    promise: Promise<void>;
  }>();
  private readonly inFlightCh1Prestreams = new Map<string, Ch1PrestreamEntry>();

  constructor(ctx: Context) {
    super(ctx, 'storyCrew');

    ctx.on('model-router:config-updated', () => {
      const router = this.ctx.modelRouter;
      const fingerprint = router.getLookAheadGenerationFingerprint();
      const { lookAheadEnabled } = router.getConfig();
      for (const entry of this.inFlightCh1Prestreams.values()) {
        if (!entry.attached && (!lookAheadEnabled || entry.generationFingerprint !== fingerprint)) {
          this.cancelChapter1Prestream(entry);
        }
      }
    });
    ctx.effect(() => () => {
      for (const entry of this.inFlightCh1Prestreams.values()) this.cancelChapter1Prestream(entry);
      for (const entry of this.inFlightColdPaths.values()) entry.abortController.abort();
      this.inFlightColdPaths.clear();
    });
  }

  private backgroundKey(projectId: string, branchId: string): string {
    return `${projectId}::${branchId}`;
  }

  async waitForColdPath(projectId: string, branchId: string): Promise<void> {
    await this.inFlightColdPaths.get(this.backgroundKey(projectId, branchId))?.promise;
  }

  private cancelChapter1Prestream(entry: Ch1PrestreamEntry, reason?: unknown): void {
    const key = this.backgroundKey(entry.projectId, entry.branchId);
    if (this.inFlightCh1Prestreams.get(key) === entry) this.inFlightCh1Prestreams.delete(key);
    clearTimeout(entry.expirationTimer);
    entry.expirationTimer = undefined;
    entry.status = 'aborted';
    entry.listeners.clear();
    entry.chunks.length = 0;
    entry.abortController.abort(reason);
  }

  invalidateChapter1Prestream(projectId: string, branchId?: string): void {
    for (const entry of this.inFlightCh1Prestreams.values()) {
      if (entry.projectId === projectId && (branchId === undefined || entry.branchId === branchId)) {
        this.cancelChapter1Prestream(entry);
      }
    }
  }

  cancelProjectBackgroundWork(projectId: string): void {
    this.invalidateChapter1Prestream(projectId);
    this.ctx.lookAhead.cancelProject(projectId);
    for (const [key, entry] of this.inFlightColdPaths) {
      if (entry.projectId === projectId) {
        entry.abortController.abort();
        this.inFlightColdPaths.delete(key);
      }
    }
  }

  private invalidateUnclaimedChapter1Prestream(projectId: string, branchId: string): void {
    const entry = this.inFlightCh1Prestreams.get(this.backgroundKey(projectId, branchId));
    if (entry && !entry.attached) this.cancelChapter1Prestream(entry);
  }

  private startChapter1Prestream(project: StoryProject, branchId: string, baseSnapshot: WorldSnapshot): void {
    const key = this.backgroundKey(project.id, branchId);
    const unclaimed = [...this.inFlightCh1Prestreams.values()].filter((entry) => !entry.attached);
    if (unclaimed.length >= MAX_UNCLAIMED_CH1_PRESTREAMS) {
      this.cancelChapter1Prestream(unclaimed[0]);
    }

    const entry: Ch1PrestreamEntry = {
      projectId: project.id,
      branchId,
      generationFingerprint: this.ctx.modelRouter.getLookAheadGenerationFingerprint(),
      baseRevision: this.ctx.canon.getBranchRevision(branchId),
      recentProseMode: getActiveRecentProseMode(),
      abortController: new AbortController(),
      chunks: [],
      listeners: new Set(),
      status: 'running',
      attached: false,
      promise: Promise.resolve(null),
    };
    this.inFlightCh1Prestreams.set(key, entry);
    entry.expirationTimer = setTimeout(() => {
      if (!entry.attached) this.cancelChapter1Prestream(entry);
    }, UNCLAIMED_CH1_PRESTREAM_TTL_MS).unref();

    entry.promise = this.runV3MinimalPipeline({
      project,
      branchId,
      baseSnapshot,
      parentChapterId: null,
      nextChapterNumber: 1,
      runColdPathInline: false,
      signal: entry.abortController.signal,
      callbacks: {
        onToken: (chunk) => {
          if (entry.abortController.signal.aborted) return;
          entry.chunks.push(chunk);
          for (const listener of entry.listeners) listener(chunk);
        },
      },
    }).then((chapter) => {
      if (entry.abortController.signal.aborted) return null;
      entry.chapter = chapter;
      entry.status = 'completed';
      if (!entry.attached) entry.chunks.length = 0;
      return chapter;
    }).catch((error: unknown) => {
      if (entry.abortController.signal.aborted) return null;
      entry.status = 'failed';
      entry.error = error;
      if (!entry.attached) this.cancelChapter1Prestream(entry);
      return null;
    });
  }

  private async claimChapter1Prestream(
    projectId: string,
    branchId: string,
    callbacks?: ModelStreamCallbacks,
    signal?: AbortSignal,
  ): Promise<ChapterNode | null> {
    signal?.throwIfAborted();
    const key = this.backgroundKey(projectId, branchId);
    const entry = this.inFlightCh1Prestreams.get(key);
    if (!entry) return null;
    if (entry.attached) throw new Error('本分支的第一章正在生成');
    if (
      (entry.status !== 'running' && entry.status !== 'completed') ||
      !this.ctx.modelRouter.getConfig().lookAheadEnabled ||
      entry.generationFingerprint !== this.ctx.modelRouter.getLookAheadGenerationFingerprint() ||
      entry.baseRevision !== this.ctx.canon.getBranchRevision(branchId) ||
      entry.recentProseMode !== getActiveRecentProseMode()
    ) {
      this.cancelChapter1Prestream(entry);
      return null;
    }

    entry.attached = true;
    clearTimeout(entry.expirationTimer);
    entry.expirationTimer = undefined;
    const onToken = callbacks?.onToken;
    const forwardToken = (chunk: string) => {
      try {
        onToken?.(chunk);
      } catch (error) {
        this.cancelChapter1Prestream(entry, error);
      }
    };
    const entrySignal = entry.abortController.signal;
    const onCallerAbort = () => this.cancelChapter1Prestream(entry);
    let onEntryAbort: (() => void) | undefined;
    signal?.addEventListener('abort', onCallerAbort, { once: true });

    try {
      if (entry.status === 'completed' && entry.chapter) {
        forwardToken(`# ${entry.chapter.title}\n\n${entry.chapter.content}`);
        entrySignal.throwIfAborted();
        return entry.chapter;
      }

      const buffered = entry.chunks.join('');
      if (buffered) forwardToken(buffered);
      entrySignal.throwIfAborted();
      entry.listeners.add(forwardToken);
      const aborted = new Promise<never>((_, reject) => {
        onEntryAbort = () => reject(entrySignal.reason);
        entrySignal.addEventListener('abort', onEntryAbort, { once: true });
      });
      const chapter = await Promise.race([entry.promise, aborted]);
      entrySignal.throwIfAborted();
      if (!chapter && entry.chunks.length && onToken) throw entry.error;
      if (!chapter && this.inFlightCh1Prestreams.get(key) === entry) this.inFlightCh1Prestreams.delete(key);
      if (chapter && !entry.chunks.length) forwardToken(`# ${chapter.title}\n\n${chapter.content}`);
      entrySignal.throwIfAborted();
      return chapter;
    } catch (error) {
      this.cancelChapter1Prestream(entry);
      throw error;
    } finally {
      entry.listeners.delete(forwardToken);
      signal?.removeEventListener('abort', onCallerAbort);
      if (onEntryAbort) entrySignal.removeEventListener('abort', onEntryAbort);
    }
  }

  private isV3WorkspaceProject(project: StoryProject, snapshot: WorldSnapshot): boolean {
    const cfg = this.ctx.modelRouter.getConfig();
    if (cfg.activeProfile === 'legacy-v2' || cfg.pipelineVersion === 'v1' || cfg.pipelineVersion === 'v2') {
      return false;
    }
    return project.harnessVersion === 3 || Boolean(snapshot.workspace);
  }

  // ============================================================================
  // Novel Harness v3.0: Frontstage Empathy Intake + Minimalist `webnovel-flow`
  // ============================================================================

  async startEmpathyIntake(
    query: string,
    optionsOrSignal?:
      | AbortSignal
      | {
          userExcerpt?: string;
          flowMode?: 'formal' | 'legacy';
          maxRounds?: number;
          signal?: AbortSignal;
        },
  ): Promise<{ session: EmpathyIntakeSession; telemetrySteps: StepTelemetry[] }> {
    return this.ctx.empathyIntake.startIntake(query, optionsOrSignal);
  }

  async advanceEmpathyIntake(params: {
    sessionId: string;
    choice?: EmpathyIntakeChoice;
    choices?: EmpathyIntakeChoice[];
    userExcerpt?: string;
    signal?: AbortSignal;
  }): Promise<{ session: EmpathyIntakeSession; telemetrySteps: StepTelemetry[] }> {
    return this.ctx.empathyIntake.advanceIntake(params);
  }

  async commitEmpathyIntake(params: {
    sessionId?: string;
    queryFallback?: string;
    userExcerpt?: string;
    choices?: EmpathyIntakeChoice[];
    skipAll?: boolean;
    signal?: AbortSignal;
  }): Promise<{
    project: StoryProject;
    detail: ProjectDetailResponse;
    telemetrySteps: StepTelemetry[];
  }> {
    const { committed } = await this.ctx.empathyIntake.commitIntake(params);
    const now = new Date().toISOString();
    const projectId = `proj_${crypto.randomUUID().slice(0, 8)}`;
    const branchId = `br_main_${crypto.randomUUID().slice(0, 6)}`;

    const project: StoryProject = {
      id: projectId,
      title: committed.bookTitle,
      logline: committed.epigraph,
      epigraph: committed.epigraph,
      harnessVersion: 3,
      intakeSessionId: params.sessionId,
      prelude: {
        displayTitle: committed.bookTitle,
        evocativeQuote: committed.epigraph,
        moodWhisper: '',
        optionalTweaks: [],
        referenceSources: committed.referenceSources.length > 0 ? committed.referenceSources : undefined,
      },
      customization: {
        worldStage: committed.worldStage,
        relationshipTension: '',
        sweetAngstRatio: '',
        mode: 'original_remix',
        presetId: 'xuanhuan_passion',
        tweaks: [],
      },
      activeBranchId: branchId,
      activePresetId: 'xuanhuan_passion',
      createdAt: now,
      updatedAt: now,
    };

    const mainBranch: StoryBranch = {
      id: branchId,
      projectId,
      name: '主线',
      parentBranchId: null,
      forkFromChapterId: null,
      forkFromChapterNumber: 0,
      headChapterId: null,
      createdAt: now,
    };

    const snapshot: WorldSnapshot = {
      projectId,
      branchId,
      chapterNumber: 0,
      timelineLabel: '序幕',
      currentSceneLocation: '',
      tensionLevel: 50,
      worldRules: [],
      characters: [],
      secrets: [],
      foreshadowing: [],
      futureBeats: [],
      pendingDirectives: [],
      recentSummary: '',
      schemaVersion: 3,
      workspace: committed.workspace,
    };

    throwIfIntakeAborted(params.signal);
    this.ctx.canon.createProject(project, mainBranch, snapshot);

    if (this.ctx.modelRouter.getConfig().lookAheadEnabled && this.isV3WorkspaceProject(project, snapshot)) {
      this.startChapter1Prestream(project, branchId, snapshot);
    }

    return {
      project,
      detail: this.getProjectDetailForPresentation(projectId, 'reader'),
      telemetrySteps: committed.telemetrySteps,
    };
  }

  /**
   * Single shared lineage reader for both foreground hot-write and LookAhead.
   * Uses `canon.getChapterLineage(branchId)` so forked branches only see ancestors + own branch.
   */
  private collectV3RecentChapters(
    branchId: string,
    parentChapterId: string | null,
  ): RecentChapterInput[] {
    if (!parentChapterId) return [];
    const lineage = this.ctx.canon.getChapterLineage(branchId);
    if (lineage.length === 0) return [];
    const parentIdx = lineage.findIndex((ch) => ch.id === parentChapterId);
    const bounded = parentIdx >= 0 ? lineage.slice(0, parentIdx + 1) : lineage;
    return bounded
      .slice(-(MAX_RECENT_FULL_CHAPTERS + 2))
      .map((ch) => ({
        chapterNumber: ch.chapterNumber,
        title: ch.title,
        content: ch.content,
      }));
  }

  /**
   * Executes v3.0 Cold Path asynchronously (AsyncScribe -> stepwise persist -> AdaptiveDispatcher -> LookAhead).
   * - Persists chapter memory before compaction and records a failed archive for retry on the next chapter.
   * - If extraction still fails after its bounded length-truncation retry:
   *   1. NEVER fabricates fake standin summaries/Codex entries to impersonate success.
   *   2. Persists explicit recoverable/retryable state (`chapter.scribeState` + `workspace.pendingScribeBackfill`)
   *      while keeping Chapter N's real prose and prior workspace intact.
   *   3. Still schedules LookAhead for Chapter N+1 so serial reading & full-prose continuation are NOT blocked!
   */
  private async executeV3ColdPath(params: {
    project: StoryProject;
    branchId: string;
    chapter: ChapterNode;
    scheduleLookAhead: boolean;
    signal?: AbortSignal;
  }): Promise<ChapterNode> {
    const { project, branchId, chapter, scheduleLookAhead, signal } = params;
    const baseWorkspace = chapter.worldSnapshot.workspace;
    if (!baseWorkspace) return chapter;
    if (signal?.aborted) return chapter;

    const isStoredInCanon = Boolean(this.ctx.canon.getChapter(chapter.id));
    let scribeRes: Awaited<ReturnType<StoryCrewOrchestrator['ctx']['asyncScribe']['extractChapterMemory']>>;

    try {
      scribeRes = await this.ctx.asyncScribe.extractChapterMemory({
        workspace: baseWorkspace,
        chapterNumber: chapter.chapterNumber,
        chapterId: chapter.id,
        chapterTitle: chapter.title,
        chapterContent: chapter.content,
        signal,
      });
    } catch (err) {
      if (signal?.aborted) {
        throw err;
      }
      const now = new Date().toISOString();
      const errorCategory =
        err && typeof err === 'object' && typeof (err as { category?: unknown }).category === 'string'
          ? String((err as { category: string }).category)
          : err instanceof Error
            ? err.name
            : 'scribe_error';
      const errorMessage = err instanceof Error ? err.message : String(err);
      console.error(
        `[NovelHarness v3 ColdPath Scribe Failed - marked failed_retryable, LookAhead unblocked] ch=${chapter.chapterNumber}:`,
        errorMessage,
      );

      const preservedWorkspace = structuredClone(baseWorkspace);
      const existingBackfill = (preservedWorkspace.pendingScribeBackfill ?? []).filter(
        (item) => item.chapterId !== chapter.id && item.chapterNumber !== chapter.chapterNumber,
      );
      preservedWorkspace.pendingScribeBackfill = [
        ...existingBackfill,
        {
          chapterId: chapter.id,
          chapterNumber: chapter.chapterNumber,
          title: chapter.title,
          errorCategory,
          errorMessage,
          failedAt: now,
        },
      ].sort((a, b) => a.chapterNumber - b.chapterNumber);

      chapter.worldSnapshot.workspace = preservedWorkspace;
      chapter.scribeState = {
        status: 'failed_retryable',
        attempts:
          err && typeof err === 'object' && typeof (err as { attempts?: unknown }).attempts === 'number'
            ? Number((err as { attempts: number }).attempts)
            : isLengthTruncationError(err)
              ? 2
              : 1,
        errorCategory,
        errorMessage,
        updatedAt: now,
      };

      if (isStoredInCanon) {
        this.ctx.canon.updateChapter(chapter);
        if (scheduleLookAhead) {
          this.triggerLookAhead(project.id, branchId, chapter);
        }
      }
      return chapter;
    }

    if (signal?.aborted) return chapter;

    const now = new Date().toISOString();
    // Clear any prior retryable backfill entry for this chapter upon real Scribe success
    if (scribeRes.workspace.pendingScribeBackfill?.length) {
      const remaining = scribeRes.workspace.pendingScribeBackfill.filter(
        (item) => item.chapterId !== chapter.id && item.chapterNumber !== chapter.chapterNumber,
      );
      scribeRes.workspace.pendingScribeBackfill = remaining.length > 0 ? remaining : undefined;
    }

    chapter.worldSnapshot.workspace = scribeRes.workspace;
    chapter.worldSnapshot.recentSummary = scribeRes.workspace.recentSummaries
      .map((s) => `第${s.chapterNumber}章：${s.summary}`)
      .join('\n');
    chapter.cliffhangerHook = scribeRes.cliffhangerHook;
    chapter.compactionTriggered = false;
    chapter.volumeTransitionTriggered = scribeRes.volumeTransitionTriggered;
    chapter.scribeState = {
      status: 'completed',
      attempts: Math.max(1, scribeRes.telemetrySteps.length),
      updatedAt: now,
    };

    chapter.telemetry = aggregateTelemetry([...chapter.telemetry.steps, ...scribeRes.telemetrySteps], 0);

    if (isStoredInCanon) this.ctx.canon.updateChapter(chapter);

    const task = scribeRes.pendingCompaction ?? scribeRes.workspace.pendingCompaction;
    if (task) {
      const archived = await this.applyChapterCompaction(chapter, scribeRes.workspace, task, signal);
      if (signal?.aborted) return chapter;
      if (isStoredInCanon) {
        this.ctx.canon.updateChapter(chapter);
        if (archived) this.recordChapterCompaction(chapter, archived);
      }
    }

    try {
      const dispatchRes = await this.ctx.adaptiveDispatcher.maybeUpdateWhisper({
        bookTitle: project.title,
        workspace: chapter.worldSnapshot.workspace ?? scribeRes.workspace,
        compactionTriggered: Boolean(chapter.compactionTriggered),
        volumeTransitionTriggered: scribeRes.volumeTransitionTriggered,
        chapterNumber: chapter.chapterNumber,
        signal,
      });

      if (signal?.aborted) return chapter;
      chapter.worldSnapshot.workspace = dispatchRes.workspace;
      chapter.dispatcherTriggered = dispatchRes.triggered;
      chapter.telemetry = aggregateTelemetry(
        [...chapter.telemetry.steps, ...dispatchRes.telemetrySteps],
        0,
      );

      if (isStoredInCanon) {
        this.ctx.canon.updateChapter(chapter);
      }
    } catch (err) {
      if (signal?.aborted) {
        throw err;
      }
      console.error('[NovelHarness v3 ColdPath Dispatcher Error - Scribe state preserved]', err);
    }

    if (isStoredInCanon && scheduleLookAhead) {
      this.triggerLookAhead(project.id, branchId, chapter);
    }

    return chapter;
  }

  private async applyChapterCompaction(
    chapter: ChapterNode,
    workspace: StoryWorkspaceSnapshot,
    task: PendingCompactionTask,
    signal?: AbortSignal,
  ): Promise<ArchivedVolumeRecord | undefined> {
    let compacted: Awaited<ReturnType<StoryCrewOrchestrator['ctx']['asyncScribe']['executeCompaction']>>;
    try {
      compacted = await this.ctx.asyncScribe.executeCompaction({
        workspace,
        task,
        currentChapterNumber: chapter.chapterNumber,
        signal,
      });
    } catch (err) {
      chapter.worldSnapshot.workspace = {
        ...workspace,
        pendingCompaction: {
          ...task,
          failedAt: new Date().toISOString(),
          errorMessage: err instanceof Error ? err.message : String(err),
        },
      };
      return;
    }

    chapter.worldSnapshot.workspace = compacted.workspace;
    chapter.worldSnapshot.recentSummary = compacted.workspace.recentSummaries
      .map((s) => `第${s.chapterNumber}章：${s.summary}`)
      .join('\n');
    chapter.compactionTriggered = compacted.compactionTriggered;
    chapter.telemetry = aggregateTelemetry([...chapter.telemetry.steps, ...compacted.telemetrySteps], 0);
    return compacted.archivedVolume;
  }

  private recordChapterCompaction(chapter: ChapterNode, archived: ArchivedVolumeRecord): void {
    const workspace = chapter.worldSnapshot.workspace;
    if (!workspace) return;

    this.ctx.canon.appendEvent(
      chapter.projectId,
      chapter.branchId,
      chapter.chapterNumber,
      'VOLUME_COMPACTED',
      {
        chapterId: chapter.id,
        volumeTransitionTriggered: chapter.volumeTransitionTriggered,
        archivedVolumeId: archived.id,
        recentProseWindowChapters: getTargetRecentProseWindow(workspace),
        milestonesLength: workspace.volumeMilestonesMd.length,
        remainingSummaries: workspace.recentSummaries.length,
      },
    );
  }

  /**
   * Produces a v3 `webnovel-flow` chapter in hot-path (single strong-model SSE stream, ZERO rewrite loops)
   * and either awaits or detaches the background cold path.
   * Both foreground hot-write (`produceNextChapterStream`) and LookAhead (`triggerLookAhead`)
   * converge here and share the exact same recent-chapter context assembly path.
   */
  private async runV3MinimalPipeline(params: {
    project: StoryProject;
    branchId: string;
    baseSnapshot: WorldSnapshot;
    parentChapterId: string | null;
    nextChapterNumber: number;
    callbacks?: ModelStreamCallbacks;
    signal?: AbortSignal;
    runColdPathInline: boolean;
  }): Promise<ChapterNode> {
    const {
      project,
      branchId,
      baseSnapshot,
      parentChapterId,
      nextChapterNumber,
      callbacks,
      signal,
      runColdPathInline,
    } = params;

    const workspace: StoryWorkspaceSnapshot = baseSnapshot.workspace
      ? structuredClone(baseSnapshot.workspace)
      : {
          version: 3,
          soulMd: project.storyBible?.emotionalSpine || project.logline || project.title,
          codex: [],
          volumeMilestonesMd: '',
          recentSummaries: [],
          whisperMd: '',
          pendingReaderNotes: [],
        };

    const recentChapters = this.collectV3RecentChapters(branchId, parentChapterId);
    const recentProseTail = recentChapters
      .slice(-2)
      .map((ch) => `【${ch.title}】\n${ch.content}`)
      .join('\n\n')
      .slice(-1800);

    const written = await this.ctx.directStreamWriter.writeChapterStream({
      project,
      workspace,
      nextChapterNumber,
      recentProseTail,
      recentChapters,
      callbacks,
      signal,
    });

    const nextSnapshot = structuredClone(baseSnapshot);
    nextSnapshot.chapterNumber = nextChapterNumber;
    nextSnapshot.schemaVersion = 3;
    nextSnapshot.workspace = workspace;
    nextSnapshot.workspace.lastReferenceTrace = written.referenceInjectionTrace;

    const chapter: ChapterNode = {
      id: `ch_${crypto.randomUUID().slice(0, 8)}`,
      projectId: project.id,
      branchId,
      parentChapterId,
      chapterNumber: nextChapterNumber,
      title: written.title,
      content: written.content,
      wordCount: written.content.replace(/\s+/g, '').length,
      cliffhangerHook: '',
      directorBeatSummary: '',
      screenwriterNotes: [],
      rehearsalTurns: [],
      secretDiaries: [], // ZERO automatic actor whispers in default webnovel-flow!
      criticReport: {
        passed: true,
        score: 5,
        blacklistHits: [],
        continuityIssues: [],
        feedback: 'webnovel-flow 单次直出',
        attempt: 1,
      },
      worldSnapshot: nextSnapshot,
      telemetry: aggregateTelemetry([written.telemetry], 0),
      isPreproduced: false,
      pipelineVersion: 'v3',
      codexActivatedIds: written.activatedCodexIds,
      referenceInjectionTrace: written.referenceInjectionTrace,
      compactionTriggered: false,
      volumeTransitionTriggered: false,
      dispatcherTriggered: false,
      streamed: true,
      recentProseMode: written.recentProseMode,
      recentProseWindowChapters: written.recentProseWindowChapters,
      createdAt: new Date().toISOString(),
    };

    if (runColdPathInline) {
      await this.executeV3ColdPath({
        project,
        branchId,
        chapter,
        scheduleLookAhead: false,
        signal,
      });
    }

    return chapter;
  }

  /**
   * First-class streaming chapter production for SSE endpoints and programmatic callers.
   * - Instant hit if LookAhead preproduced chapter is ready (emits content smoothly via `onToken`).
   * - Otherwise runs `webnovel-flow` hot-path single-shot SSE stream and launches cold-path async!
   */
  async produceNextChapterStream(
    projectId: string,
    options?: {
      branchId?: string;
      callbacks?: ModelStreamCallbacks;
      signal?: AbortSignal;
      awaitColdPath?: boolean;
    },
  ): Promise<ChapterNode> {
    const project = this.ctx.canon.getProject(projectId);
    if (!project) throw new Error(`项目不存在: ${projectId}`);

    const targetBranchId = options?.branchId || project.activeBranchId;
    const branch = this.ctx.canon.getBranch(targetBranchId);
    if (!branch || branch.projectId !== projectId) throw new Error(`分支不存在: ${targetBranchId}`);

    // Ensure any previous chapter's background scribe has finished before reading active snapshot
    await this.waitForColdPath(projectId, targetBranchId);

    options?.signal?.throwIfAborted();
    const lineage = this.ctx.canon.getChapterLineage(targetBranchId);
    const parentChapter = lineage[lineage.length - 1] ?? null;
    const parentChapterId = parentChapter?.id ?? null;
    const nextChapterNumber = (parentChapter?.chapterNumber ?? 0) + 1;

    // 1. Check Look-Ahead Pre-Production buffer for instant page turn!
    let preproduced: ChapterNode | null = null;
    if (parentChapterId && this.ctx.modelRouter.getConfig().lookAheadEnabled) {
      preproduced = this.ctx.lookAhead.claimReadyChapter(projectId, targetBranchId, parentChapterId);
    }

    const baseSnapshot = this.ctx.canon.getActiveSnapshot(projectId, targetBranchId);

    // Reject preproduced cache generated under a different recentProseMode or window size
    // (missing mode tag = legacy_tail for backward compatibility with older SQLite caches).
    if (preproduced && this.isV3WorkspaceProject(project, preproduced.worldSnapshot)) {
      const activeMode = getActiveRecentProseMode();
      const preproducedMode = preproduced.recentProseMode ?? 'legacy_tail';
      const expectedWindow = getTargetRecentProseWindow(baseSnapshot.workspace);
      const preproducedWindow = preproduced.recentProseWindowChapters ?? 2;
      if (
        preproducedMode !== activeMode ||
        (activeMode === 'recent_full' && preproducedWindow !== expectedWindow)
      ) {
        preproduced = null;
      }
    }

    if (preproduced) {
      if (options?.callbacks?.onToken) {
        const fullMd = `# ${preproduced.title}\n\n${preproduced.content}`;
        options.callbacks.onToken(fullMd);
      }
      this.ctx.canon.appendChapter(preproduced);
      if (preproduced.compactionTriggered && preproduced.worldSnapshot.workspace) {
        const ws = preproduced.worldSnapshot.workspace;
        const latestArchive = ws.archivedVolumes?.[ws.archivedVolumes.length - 1];
        this.ctx.canon.appendEvent(
          project.id,
          targetBranchId,
          preproduced.chapterNumber,
          'VOLUME_COMPACTED',
          {
            chapterId: preproduced.id,
            volumeTransitionTriggered: Boolean(preproduced.volumeTransitionTriggered),
            archivedVolumeId: latestArchive?.id,
            recentProseWindowChapters: getTargetRecentProseWindow(ws),
            milestonesLength: ws.volumeMilestonesMd.length,
            remainingSummaries: ws.recentSummaries.length,
            fromPreproduced: true,
          },
        );
      }
      project.updatedAt = new Date().toISOString();
      this.ctx.canon.updateProject(project);
      this.triggerLookAhead(projectId, targetBranchId, preproduced);
      return preproduced;
    }

    // Foreground cache miss (or stale mode/window rejection):
    // Take over immediately by cancelling any slow in-flight LookAhead job for the current parent chapter
    // so it cannot finish later and overwrite `preproduced_chapters` or show ghost-ready for the next chapter!
    this.ctx.lookAhead.cancelForForegroundTakeover(projectId, targetBranchId);

    // 2. v3 `webnovel-flow` hot-path + async cold-path
    if (this.isV3WorkspaceProject(project, baseSnapshot)) {
      const startRevision = this.ctx.canon.getBranchRevision(targetBranchId);
      const prestreamed = parentChapterId === null
        ? await this.claimChapter1Prestream(projectId, targetBranchId, options?.callbacks, options?.signal)
        : null;
      const key = this.backgroundKey(projectId, targetBranchId);
      if (prestreamed) {
        const entry = this.inFlightCh1Prestreams.get(key);
        if (entry?.chapter !== prestreamed) throw new DOMException('Aborted', 'AbortError');
        this.inFlightCh1Prestreams.delete(key);
      }
      options?.signal?.throwIfAborted();
      const chapter = prestreamed ?? await this.runV3MinimalPipeline({
        project,
        branchId: targetBranchId,
        baseSnapshot,
        parentChapterId,
        nextChapterNumber,
        callbacks: options?.callbacks,
        signal: options?.signal,
        runColdPathInline: false,
      });

      options?.signal?.throwIfAborted();
      const currentBranch = this.ctx.canon.getBranch(targetBranchId);
      const currentHeadId = currentBranch?.headChapterId ?? currentBranch?.forkFromChapterId ?? null;
      if (!currentBranch || currentHeadId !== parentChapterId) {
        throw new Error('分支已更新，请重新翻页');
      }

      // Preserve any concurrent manual workspace edits or reader notes saved while streaming!
      const latestRevision = this.ctx.canon.getBranchRevision(targetBranchId);
      if (latestRevision !== startRevision) {
        const latestSnap = this.ctx.canon.getActiveSnapshot(projectId, targetBranchId);
        if (latestSnap.workspace) {
          chapter.worldSnapshot.workspace = {
            ...structuredClone(latestSnap.workspace),
            lastReferenceTrace: chapter.referenceInjectionTrace,
          };
        }
      }

      this.ctx.canon.appendChapter(chapter);
      const latestProject = this.ctx.canon.getProject(projectId) ?? project;
      this.ctx.canon.updateProject({ ...latestProject, updatedAt: new Date().toISOString() });
      this.ctx.canon.appendEvent(projectId, targetBranchId, chapter.chapterNumber, 'CHAPTER_GENERATED', {
        chapterId: chapter.id,
      });

      const abortController = new AbortController();
      const coldTask = this.executeV3ColdPath({
        project,
        branchId: targetBranchId,
        chapter,
        scheduleLookAhead: true,
        signal: abortController.signal,
      })
        .then(() => undefined)
        .catch((err) => {
          if (!abortController.signal.aborted) console.error('[NovelHarness v3 ColdPath Error]', err);
        })
        .finally(() => {
          if (this.inFlightColdPaths.get(key)?.promise === coldTask) {
            this.inFlightColdPaths.delete(key);
          }
        });

      this.inFlightColdPaths.set(key, { projectId, abortController, promise: coldTask });

      if (options?.awaitColdPath) {
        await coldTask;
        abortController.signal.throwIfAborted();
        return this.ctx.canon.getChapter(chapter.id) ?? chapter;
      }

      return chapter;
    }

    // 3. Legacy v1/v2 compatibility path
    const previousChapterTail = parentChapter?.content
      ? parentChapter.content.slice(-1000)
      : undefined;
    const chapter = await this.runCrewPipeline({
      project,
      branchId: targetBranchId,
      baseSnapshot,
      parentChapterId,
      nextChapterNumber,
      previousChapterTail,
      signal: options?.signal,
    });

    if (options?.callbacks?.onToken) {
      options.callbacks.onToken(`# ${chapter.title}\n\n${chapter.content}`);
    }

    this.ctx.canon.appendChapter(chapter);
    project.updatedAt = new Date().toISOString();
    this.ctx.canon.updateProject(project);
    this.triggerLookAhead(projectId, targetBranchId, chapter);
    return chapter;
  }

  /**
   * v3.0 Reader Light-Note Gravity Queue (`POST /api/projects/:id/notes`):
   * Adds a gentle note, invalidates stale LookAhead, immediately refreshes `04_whisper.md` via
   * `AdaptiveDispatcher`, and reschedules background LookAhead.
   */
  async submitReaderNote(params: {
    projectId: string;
    branchId?: string;
    note: string;
    selectedExcerpt?: string;
  }): Promise<{ workspace: StoryWorkspaceSnapshot; detail: ProjectDetailResponse }> {
    const project = this.ctx.canon.getProject(params.projectId);
    if (!project) throw new Error(`项目不存在: ${params.projectId}`);
    const branchId = params.branchId || project.activeBranchId;

    await this.waitForColdPath(params.projectId, branchId);

    const activeSnap = this.ctx.canon.getActiveSnapshot(params.projectId, branchId);
    const readerNote: PendingReaderNote = {
      id: `note_${crypto.randomUUID().slice(0, 8)}`,
      note: params.note.trim(),
      selectedExcerpt: params.selectedExcerpt?.trim() || undefined,
      createdAtChapter: activeSnap.chapterNumber,
      status: 'active',
    };

    const { revision, workspace } = this.ctx.canon.addReaderNote(
      params.projectId,
      branchId,
      readerNote,
    );
    this.invalidateUnclaimedChapter1Prestream(params.projectId, branchId);
    this.ctx.lookAhead.invalidate(params.projectId, branchId, revision);

    let dispatchedWorkspace = workspace;
    try {
      const dispatched = await this.ctx.adaptiveDispatcher.maybeUpdateWhisper({
        bookTitle: project.title,
        workspace,
        compactionTriggered: false,
        volumeTransitionTriggered: false,
        chapterNumber: activeSnap.chapterNumber,
      });
      dispatchedWorkspace = dispatched.workspace;
    } catch (err) {
      console.error('[NovelHarness v3 SubmitReaderNote Dispatcher Error - note preserved]', err);
    }

    const saved = this.ctx.canon.saveWorkspaceOverrideGuarded(
      params.projectId,
      branchId,
      revision,
      dispatchedWorkspace,
      'reader_note_dispatch',
    );
    if (saved.ok) {
      this.ctx.lookAhead.invalidate(params.projectId, branchId, saved.revision);
    } else {
      dispatchedWorkspace = saved.currentWorkspace ?? workspace;
    }

    const lineage = this.ctx.canon.getChapterLineage(branchId);
    if (lineage.length > 0) {
      this.triggerLookAhead(params.projectId, branchId, lineage[lineage.length - 1]);
    }

    return {
      workspace: dispatchedWorkspace,
      detail: this.getProjectDetailForPresentation(params.projectId, 'reader'),
    };
  }

  /**
   * Root Mode Only: reads the active branch's 4-file StoryWorkspaceSnapshot.
   */
  async getBranchWorkspace(
    projectId: string,
    branchId?: string,
  ): Promise<{ branchId: string; revision: number; workspace: StoryWorkspaceSnapshot }> {
    const project = this.ctx.canon.getProject(projectId);
    if (!project) throw new Error(`项目不存在: ${projectId}`);
    const targetBranchId = branchId || project.activeBranchId;
    await this.waitForColdPath(projectId, targetBranchId);

    return {
      branchId: targetBranchId,
      revision: this.ctx.canon.getBranchRevision(targetBranchId),
      workspace: this.readWorkspace(project, targetBranchId),
    };
  }

  private readWorkspace(project: StoryProject, branchId: string): StoryWorkspaceSnapshot {
    const snap = this.ctx.canon.getActiveSnapshot(project.id, branchId);
    return snap.workspace ?? {
      version: 3,
      soulMd: project.storyBible?.emotionalSpine || project.logline || project.title,
      codex: snap.characters.map((c) => ({
        id: c.id,
        category: 'character',
        title: c.name,
        aliases: [],
        summary: `${c.archetype}；地点：${c.location}；状态：${c.aliveStatus}`,
        alwaysActive: c.role === 'protagonist',
        status: c.aliveStatus === 'dead' ? 'deceased' : 'active',
        introducedChapter: 0,
        lastMentionedChapter: snap.chapterNumber,
      })),
      volumeMilestonesMd: '',
      recentSummaries: snap.recentSummary
        ? [{ chapterNumber: snap.chapterNumber, title: '前情', summary: snap.recentSummary }]
        : [],
      whisperMd: '',
      pendingReaderNotes: [],
    };
  }

  /**
   * Root Mode Only: saves edits to `01_soul.md`, `02_codex`, `03_timeline`, or `04_whisper.md`
   * strictly isolated to the target branch without ever mutating parent branches!
   * Diffs modified entries/fields against current workspace and tags `manuallyEdited` / `manualEditedFields`
   * so background Scribe/Compaction/Dispatcher NEVER overwrite or auto-archive human edits.
   */
  async updateBranchWorkspace(params: {
    projectId: string;
    branchId?: string;
    baseRevision?: number;
    patch: WorkspacePatch;
    deletedCodexIds?: string[];
    deletedSummaryChapters?: number[];
  }): Promise<{ branchId: string; workspace: StoryWorkspaceSnapshot; revision: number }> {
    const { branchId: targetBranchId, workspace: current, revision: currentRevision } =
      await this.getBranchWorkspace(params.projectId, params.branchId);
    const nextWorkspace = applyWorkspacePatch(
      current,
      params.patch,
      params.deletedCodexIds,
      params.deletedSummaryChapters,
    );
    const saved = this.ctx.canon.saveWorkspaceOverrideGuarded(
      params.projectId,
      targetBranchId,
      params.baseRevision ?? currentRevision,
      nextWorkspace,
      'root_manual_edit',
    );
    if (!saved.ok) {
      throw new WorkspaceRevisionConflictError(
        targetBranchId, saved.currentRevision, saved.currentWorkspace ?? current,
      );
    }
    const { revision } = saved;
    this.invalidateUnclaimedChapter1Prestream(params.projectId, targetBranchId);
    this.ctx.lookAhead.invalidate(params.projectId, targetBranchId, revision);

    const lineage = this.ctx.canon.getChapterLineage(targetBranchId);
    if (lineage.length > 0) {
      this.triggerLookAhead(params.projectId, targetBranchId, lineage[lineage.length - 1]);
    }

    return { branchId: targetBranchId, workspace: nextWorkspace, revision };
  }

  /**
   * Root Mode Only: restores a folded volume archive back into `recentSummaries`
   * and reactivates auto-archived Codex entries from that volume boundary.
   */
  async restoreArchivedVolume(params: {
    projectId: string;
    branchId?: string;
    archiveId?: string;
    baseRevision?: number;
  }): Promise<{
    branchId: string;
    workspace: StoryWorkspaceSnapshot;
    restoredVolume: ArchivedVolumeRecord | null;
    revision: number;
  }> {
    const { branchId: targetBranchId, workspace: current, revision: currentRevision } =
      await this.getBranchWorkspace(params.projectId, params.branchId);
    if (params.baseRevision !== undefined && params.baseRevision !== currentRevision) {
      throw new WorkspaceRevisionConflictError(targetBranchId, currentRevision, current);
    }
    const { workspace: restoredWs, restoredVolume } = restoreArchivedVolume(current, params.archiveId);
    if (!restoredVolume) {
      return {
        branchId: targetBranchId,
        workspace: current,
        restoredVolume: null,
        revision: currentRevision,
      };
    }

    const saved = this.ctx.canon.saveWorkspaceOverrideGuarded(
      params.projectId,
      targetBranchId,
      params.baseRevision ?? currentRevision,
      restoredWs,
      'restore_archived_volume',
    );
    if (!saved.ok) {
      throw new WorkspaceRevisionConflictError(
        targetBranchId, saved.currentRevision, saved.currentWorkspace ?? current,
      );
    }
    const { revision } = saved;
    this.ctx.lookAhead.invalidate(params.projectId, targetBranchId, revision);

    const lineage = this.ctx.canon.getChapterLineage(targetBranchId);
    if (lineage.length > 0) {
      this.triggerLookAhead(params.projectId, targetBranchId, lineage[lineage.length - 1]);
    }

    return {
      branchId: targetBranchId,
      workspace: restoredWs,
      restoredVolume,
      revision,
    };
  }

  /**
   * Explicitly retries cold-path AsyncScribe for a chapter whose background scribe previously failed
   * (`scribeState.status === 'failed_retryable'`), without replaying chapter prose generation:
   * - If newer chapters already exist (`chapterNumber < headChapter.chapterNumber`): runs in strict
   *   `historical_backfill` mode, backfilling ONLY the chapter-ordered summary + prose-verified quote anchors
   *   without rolling back current character states, touching active reader notes, or triggering volume shifts.
   * - If retrying the current head chapter: runs full Scribe extraction cleanly.
   */
  async retryChapterScribe(params: {
    projectId: string;
    chapterId: string;
    signal?: AbortSignal;
  }): Promise<{
    chapter: ChapterNode;
    workspace: StoryWorkspaceSnapshot;
    revision: number;
    mode: 'head_full' | 'historical_backfill';
  }> {
    const project = this.ctx.canon.getProject(params.projectId);
    if (!project) throw new Error(`项目不存在: ${params.projectId}`);

    const stored = this.ctx.canon.getChapter(params.chapterId);
    if (!stored || stored.projectId !== params.projectId) {
      throw new Error(`章节不存在: ${params.chapterId}`);
    }

    const branchId = stored.branchId;
    await this.waitForColdPath(params.projectId, branchId);

    const freshChapter = this.ctx.canon.getChapter(params.chapterId) ?? stored;
    const { workspace: activeWorkspace, revision: baseRevision } =
      await this.getBranchWorkspace(params.projectId, branchId);
    const lineage = this.ctx.canon.getChapterLineage(branchId);
    const headChapter = lineage[lineage.length - 1];
    const isHistoricalChapter = Boolean(
      headChapter && freshChapter.chapterNumber < headChapter.chapterNumber,
    );

    const scribeRes = await this.ctx.asyncScribe.extractChapterMemory({
      workspace: activeWorkspace,
      chapterNumber: freshChapter.chapterNumber,
      chapterId: freshChapter.id,
      chapterTitle: freshChapter.title,
      chapterContent: freshChapter.content,
      historicalBackfill: isHistoricalChapter,
      signal: params.signal,
    });

    const currentRevision = this.ctx.canon.getBranchRevision(branchId);
    if (currentRevision !== baseRevision) {
      throw new WorkspaceRevisionConflictError(
        branchId, currentRevision, this.readWorkspace(project, branchId),
      );
    }

    const now = new Date().toISOString();
    const cleanedBackfill = (scribeRes.workspace.pendingScribeBackfill ?? []).filter(
      (item) =>
        item.chapterId !== freshChapter.id &&
        item.chapterNumber !== freshChapter.chapterNumber,
    );
    scribeRes.workspace.pendingScribeBackfill =
      cleanedBackfill.length > 0 ? cleanedBackfill : undefined;

    if (!freshChapter.cliffhangerHook) {
      freshChapter.cliffhangerHook = scribeRes.cliffhangerHook;
    }
    freshChapter.scribeState = {
      status: 'completed',
      attempts: Math.max(1, scribeRes.telemetrySteps.length),
      updatedAt: now,
    };
    freshChapter.telemetry = aggregateTelemetry(
      [...freshChapter.telemetry.steps, ...scribeRes.telemetrySteps],
      0,
    );

    if (!isHistoricalChapter && headChapter && headChapter.id === freshChapter.id) {
      freshChapter.worldSnapshot.workspace = scribeRes.workspace;
      freshChapter.worldSnapshot.recentSummary = scribeRes.workspace.recentSummaries
        .map((s) => `第${s.chapterNumber}章：${s.summary}`)
        .join('\n');
      freshChapter.compactionTriggered = false;
      freshChapter.volumeTransitionTriggered = scribeRes.volumeTransitionTriggered;
    }
    this.ctx.canon.updateChapter(freshChapter);

    const reason = isHistoricalChapter ? 'retry_chapter_scribe_historical_backfill' : 'retry_chapter_scribe';
    const mode = isHistoricalChapter ? 'historical_backfill' : 'head_full';
    let workspace = scribeRes.workspace;
    let { revision } = this.ctx.canon.saveWorkspaceOverride(params.projectId, branchId, workspace, reason);
    this.ctx.lookAhead.invalidate(params.projectId, branchId, revision);

    const task = scribeRes.pendingCompaction ?? workspace.pendingCompaction;
    if (!isHistoricalChapter && headChapter?.id === freshChapter.id && task) {
      const archived = await this.applyChapterCompaction(freshChapter, workspace, task, params.signal);
      const currentRevision = this.ctx.canon.getBranchRevision(branchId);
      if (currentRevision !== revision) {
        // A newer workspace may already include reader edits or the next chapter.
        return {
          chapter: this.ctx.canon.getChapter(freshChapter.id) ?? freshChapter,
          workspace: this.readWorkspace(project, branchId),
          revision: currentRevision,
          mode,
        };
      }

      workspace = freshChapter.worldSnapshot.workspace ?? workspace;
      this.ctx.canon.updateChapter(freshChapter);
      ({ revision } = this.ctx.canon.saveWorkspaceOverride(params.projectId, branchId, workspace, reason));
      if (archived) this.recordChapterCompaction(freshChapter, archived);
      this.ctx.lookAhead.invalidate(params.projectId, branchId, revision);
    }

    if (headChapter) {
      this.triggerLookAhead(params.projectId, branchId, headChapter.id === freshChapter.id ? freshChapter : headChapter);
    }

    return { chapter: freshChapter, workspace, revision, mode };
  }

  /**
   * Root Mode Only (`ext-offstage-actor`): explicitly generates & caches on-demand character whispers.
   * NEVER invoked during default chapter writing!
   */
  async generateOnDemandActorWhisper(params: {
    projectId: string;
    chapterId: string;
    signal?: AbortSignal;
  }): Promise<{ diaries: CharacterSecretDiary[]; fromCache: boolean; telemetrySteps: StepTelemetry[] }> {
    const project = this.ctx.canon.getProject(params.projectId);
    if (!project) throw new Error(`项目不存在: ${params.projectId}`);

    const chapter = this.ctx.canon.getChapter(params.chapterId);
    if (!chapter || chapter.projectId !== params.projectId) {
      throw new Error(`章节不存在: ${params.chapterId}`);
    }

    await this.waitForColdPath(params.projectId, chapter.branchId);
    const freshChapter = this.ctx.canon.getChapter(params.chapterId) ?? chapter;

    const result = await this.ctx.offstageActor.generateForChapter({
      chapter: freshChapter,
      snapshot: freshChapter.worldSnapshot,
      signal: params.signal,
    });

    if (!result.fromCache && result.diaries.length > 0) {
      const latest = this.ctx.canon.getChapter(freshChapter.id) ?? freshChapter;
      latest.secretDiaries = result.diaries;
      this.ctx.canon.updateChapter(latest);
      if (this.ctx.canon.getBranch(latest.branchId)?.headChapterId === latest.id) {
        this.triggerLookAhead(params.projectId, latest.branchId, latest);
      }
      this.ctx.canon.appendEvent(
        params.projectId,
        freshChapter.branchId,
        freshChapter.chapterNumber,
        'ACTOR_WHISPER_GENERATED',
        {
          chapterId: freshChapter.id,
          actors: result.diaries.map((d) => d.actorName),
        },
      );
    }

    return result;
  }

  private sanitizeSnapshotForReader(snapshot: WorldSnapshot): WorldSnapshot {
    return {
      ...snapshot,
      worldRules: [],
      characters: [],
      secrets: [],
      foreshadowing: [],
      futureBeats: [],
      pendingDirectives: [],
      powerScaleRules: undefined,
      livingAnchors: undefined,
      unpaidDebts: undefined,
      miniArc: undefined,
      workspace: undefined,
      recentSummary: '',
    };
  }

  sanitizeChapterForReader(
    chapter: ChapterNode,
    sanitizedSnapshot = this.sanitizeSnapshotForReader(chapter.worldSnapshot),
  ): ChapterNode {
    return {
      ...chapter,
      cliffhangerHook: '',
      directorBeatSummary: '',
      screenwriterNotes: [],
      rehearsalTurns: [],
      secretDiaries: [],
      stickyNote: undefined,
      editorSummary: undefined,
      generationFingerprint: undefined,
      rawDraftWordCount: undefined,
      codexActivatedIds: undefined,
      referenceInjectionTrace: undefined,
      compactionTriggered: undefined,
      volumeTransitionTriggered: undefined,
      scribeState: undefined,
      dispatcherTriggered: undefined,
      recentProseMode: undefined,
      recentProseWindowChapters: undefined,
      criticReport: {
        passed: true,
        score: 0,
        blacklistHits: [],
        continuityIssues: [],
        feedback: '',
        attempt: 1,
      },
      worldSnapshot: sanitizedSnapshot,
      telemetry: {
        totalLatencyMs: 0,
        totalInputTokensEst: 0,
        totalOutputTokensEst: 0,
        prefixCacheHitRate: 0,
        totalCostCnyEst: 0,
        ngRetries: 0,
        steps: [],
      },
    };
  }

  /**
   * Presentation Boundary Contract:
   * - `mode === 'reader'` (default): 100% pure reading DTO, physically stripping all backstage
   *   manuscripts, Codex dumps, telemetry steps, critic scores, rehearsal turns, and actor whispers!
   * - `mode === 'root'`: full observability & Author's Notebook access.
   */
  getProjectDetailForPresentation(
    projectId: string,
    mode: PresentationMode = 'reader',
  ): ProjectDetailResponse {
    const full = this.getProjectDetail(projectId);
    if (mode === 'root') {
      return { ...full, presentationMode: 'root' };
    }

    const sanitizedProject: StoryProject = {
      ...full.project,
      dnaCard: undefined,
      storyBible: undefined,
    };
    const sanitizedSnapshot = this.sanitizeSnapshotForReader(full.activeSnapshot);

    return {
      presentationMode: 'reader',
      project: sanitizedProject,
      branches: full.branches,
      chapters: full.chapters.map((chapter) => this.sanitizeChapterForReader(chapter, sanitizedSnapshot)),
      activeSnapshot: sanitizedSnapshot,
      lookAhead: full.lookAhead,
      recentEvents: [],
    };
  }

  async decodeBookDna(
    query: string,
    options?: { userReferenceTexts?: string[]; signal?: AbortSignal },
  ): Promise<{ dnaCard: BookDnaCard; telemetry: StepTelemetry; telemetrySteps?: StepTelemetry[] }> {
    return this.ctx.dnaDecoder.decode(query, options);
  }

  async createProjectFromHook(params: {
    hookId: string;
    customization?: Partial<StoryCustomization>;
    title?: string;
  }): Promise<ProjectDetailResponse> {
    const hook = getHookCardById(params.hookId);
    if (!hook) {
      throw new Error(`未找到鱼钩模板: ${params.hookId}`);
    }

    const now = new Date().toISOString();
    const projectId = `proj_${crypto.randomUUID().slice(0, 8)}`;
    const branchId = `br_main_${crypto.randomUUID().slice(0, 6)}`;

    const customization: StoryCustomization = {
      worldStage: params.customization?.worldStage || hook.worldStage,
      relationshipTension: params.customization?.relationshipTension || hook.relationshipTension,
      sweetAngstRatio: params.customization?.sweetAngstRatio || hook.sweetAngstRatio,
      mode: params.customization?.mode || hook.mode,
      presetId: params.customization?.presetId || hook.defaultPresetId,
      tweaks: params.customization?.tweaks ?? [],
      customWish: params.customization?.customWish,
    };

    const project: StoryProject = {
      id: projectId,
      title: params.title?.trim() || `${hook.title} · 定制剧场`,
      logline: hook.samplePremise,
      sourceHookId: hook.id,
      customization,
      activeBranchId: branchId,
      activePresetId: customization.presetId,
      createdAt: now,
      updatedAt: now,
    };

    const mainBranch: StoryBranch = {
      id: branchId,
      projectId,
      name: '主世界线',
      parentBranchId: null,
      forkFromChapterId: null,
      forkFromChapterNumber: 0,
      headChapterId: null,
      createdAt: now,
    };

    const snapshot = seedToWorldSnapshot({
      projectId,
      branchId,
      worldRules: hook.defaultWorldRules,
      seedCharacters: hook.seedCharacters,
      logline: hook.samplePremise,
    });

    if (customization.customWish?.trim()) {
      snapshot.pendingDirectives.push({
        id: `dir_init_${crypto.randomUUID().slice(0, 6)}`,
        kind: 'free_note',
        label: '开局许愿',
        instruction: customization.customWish.trim(),
        createdAt: now,
      });
    }

    this.ctx.canon.createProject(project, mainBranch, snapshot);
    await this.shootPilots(projectId);
    return this.getProjectDetail(projectId);
  }

  async createProjectFromDna(params: {
    dnaCard: BookDnaCard;
    customization?: Partial<StoryCustomization>;
    title?: string;
    skipPilots?: boolean;
  }): Promise<ProjectDetailResponse> {
    const { dnaCard } = params;
    const now = new Date().toISOString();
    const projectId = `proj_${crypto.randomUUID().slice(0, 8)}`;
    const branchId = `br_main_${crypto.randomUUID().slice(0, 6)}`;

    const customization: StoryCustomization = {
      ...dnaCard.suggestedCustomization,
      ...(params.customization ?? {}),
      tweaks: params.customization?.tweaks ?? dnaCard.suggestedCustomization.tweaks,
    };

    const baseBookTitle = (
      dnaCard.prelude?.displayTitle ||
      dnaCard.bookTitle
        .replace(/风味基因解码|懂哥式基因解码/g, '')
        .replace(/[《》]/g, '')
        .trim()
    ).trim();

    const project: StoryProject = {
      id: projectId,
      title: params.title?.trim() || (baseBookTitle.includes('私享') ? baseBookTitle : `${baseBookTitle} · 私享新篇`),
      logline: dnaCard.internalStoryBible?.emotionalSpine || dnaCard.emotionalPoison,
      dnaCard,
      prelude: dnaCard.prelude,
      storyBible: dnaCard.internalStoryBible ? structuredClone(dnaCard.internalStoryBible) : undefined,
      customization,
      activeBranchId: branchId,
      activePresetId: customization.presetId,
      createdAt: now,
      updatedAt: now,
    };

    const mainBranch: StoryBranch = {
      id: branchId,
      projectId,
      name: '主世界线',
      parentBranchId: null,
      forkFromChapterId: null,
      forkFromChapterNumber: 0,
      headChapterId: null,
      createdAt: now,
    };

    const snapshot = seedToWorldSnapshot({
      projectId,
      branchId,
      worldRules: dnaCard.worldRuleSkeleton,
      seedCharacters: dnaCard.seedCharacters,
      logline: project.logline,
      storyBible: project.storyBible,
    });

    // Pre-compile immutable byte-identical storySoulPrefix before persisting project
    if (this.ctx.primingAssistant) {
      if (!project.storyBible) {
        project.storyBible = this.ctx.primingAssistant.ensureFallbackStoryBible(project, snapshot);
      }
      this.ctx.primingAssistant.compileStorySoulPrefix(project, snapshot);
    }

    this.ctx.canon.createProject(project, mainBranch, snapshot);
    if (!params.skipPilots) {
      await this.shootPilots(projectId);
    }
    return this.getProjectDetail(projectId);
  }

  async shootPilots(projectId: string, feedback?: string): Promise<PilotBatch> {
    const project = this.ctx.canon.getProject(projectId);
    if (!project) throw new Error(`项目不存在: ${projectId}`);

    const snapshot = this.ctx.canon.getActiveSnapshot(projectId, project.activeBranchId);
    const preset = getPresetById(project.activePresetId);
    const nextRound = (project.latestPilotBatch?.round ?? 0) + 1;

    const batch = await this.ctx.director.shootThreePilots(
      project,
      snapshot,
      preset,
      nextRound,
      feedback,
    );

    project.latestPilotBatch = batch;
    this.ctx.canon.updateProject(project);
    return batch;
  }

  async selectPilotAndStart(projectId: string, pilotId: string): Promise<ProjectDetailResponse> {
    const project = this.ctx.canon.getProject(projectId);
    if (!project) throw new Error(`项目不存在: ${projectId}`);

    const chosen = project.latestPilotBatch?.options.find((o) => o.id === pilotId);
    if (!chosen) {
      throw new Error(`未找到试片方案: ${pilotId}`);
    }

    project.selectedPilot = chosen;
    this.ctx.canon.updateProject(project);
    this.ctx.canon.appendEvent(projectId, project.activeBranchId, 0, 'PILOT_SELECTED', {
      pilotId: chosen.id,
      angle: chosen.angle,
      title: chosen.title,
    });

    const existingChapters = this.ctx.canon.getChapterLineage(project.activeBranchId);
    if (existingChapters.length === 0) {
      await this.produceNextChapter(projectId, project.activeBranchId);
    }

    return this.getProjectDetail(projectId);
  }

  /**
   * Novel Harness v2.0 Writer-Mind Chapter Production Pipeline:
   * 1. Deterministic 3D Living Ledger Scan (`screenwriter`) + StoryArchitect Half-Page Sticky Note (`director`)
   * 1.5. On-Demand Isolated Rehearsal (`actorSandbox`) — ONLY when `needIsolatedRehearsal === true`
   * 2. Master Drafter (`proseRenderer`, `jsonMode: false`) with byte-identical `storySoulPrefix` + verbatim previous chapter tail
   * 3. Independent Ruthless Editor (`criticLinter.editChapterProse`, `jsonMode: false`)
   * 4. Full-Chapter 3D Living Canon Steward (`canonSteward`) + Deterministic Audit + Post-Chapter Isolated Secret Diaries
   */
  private async runCrewPipeline(params: {
    project: StoryProject;
    branchId: string;
    baseSnapshot: WorldSnapshot;
    parentChapterId: string | null;
    nextChapterNumber: number;
    previousChapterTail?: string;
    signal?: AbortSignal;
  }): Promise<ChapterNode> {
    const {
      project,
      branchId,
      baseSnapshot,
      parentChapterId,
      nextChapterNumber,
      previousChapterTail,
      signal,
    } = params;
    const preset = getPresetById(project.activePresetId);
    const runtimeConfig = this.ctx.modelRouter.getConfig();
    const pipelineVersion = runtimeConfig.pipelineVersion ?? 'v2';
    const blacklist = getActiveBlacklist(preset, runtimeConfig.aiBlacklistStrictness);

    const steps: StepTelemetry[] = [];

    // Ensure project has a compiled byte-identical StoryBible prefix before drafting
    if (this.ctx.primingAssistant && !project.storyBible?.compiledSoulPrefix) {
      if (!project.storyBible) {
        project.storyBible = this.ctx.primingAssistant.ensureFallbackStoryBible(project, baseSnapshot);
      }
      this.ctx.primingAssistant.compileStorySoulPrefix(project, baseSnapshot);
    }

    // 1. Screenwriter 3D Living Ledger scan (deterministic in v2, zero extra LLM hop)
    const screenwriterBrief = await this.ctx.screenwriter.prepareChapterBrief({
      project,
      snapshot: baseSnapshot,
      nextChapterNumber,
      signal,
    });
    steps.push(screenwriterBrief.telemetry);

    // 2. StoryArchitect half-page sticky note (dual-track wave + Single POV + on-demand rehearsal switch)
    const beatPlan = await this.ctx.director.planChapterBeats({
      project,
      snapshot: baseSnapshot,
      preset,
      nextChapterNumber,
      screenwriterNotes: screenwriterBrief.notes,
      screenwriterBrief,
      signal,
    });
    steps.push(...(beatPlan.telemetrySteps ?? [beatPlan.telemetry]));

    // 2.5 On-demand Actor Isolated Sandbox rehearsal (ONLY when needed or in v1 mode!)
    const shouldRehearse =
      pipelineVersion === 'v1' || Boolean(beatPlan.stickyNote?.needIsolatedRehearsal);
    let turns = [] as ChapterNode['rehearsalTurns'];
    let secretDiaries: CharacterSecretDiary[] = [];
    let leakWarnings: string[] = [];

    if (shouldRehearse) {
      const rehearsal = await this.ctx.actorSandbox.rehearseScene({
        snapshot: baseSnapshot,
        beat: beatPlan,
        preset,
        nextChapterNumber,
        signal,
      });
      turns = rehearsal.turns;
      secretDiaries = rehearsal.secretDiaries;
      leakWarnings = rehearsal.leakWarnings;
      steps.push(...rehearsal.telemetrySteps);
    }

    // 3. Master Drafter (non-JSON) -> Independent Ruthless Editor (non-JSON) -> Full-Chapter 3D Canon Steward -> Audit
    let ngRetries = 0;
    let fixFeedback: string | undefined;
    let finalTitle = '';
    let finalContent = '';
    let finalHook = '';
    let finalSnapshot = baseSnapshot;
    let rawDraftWordCount = 0;
    let editorSummary = '';
    let finalCriticReport = {
      passed: true,
      score: 4.5,
      blacklistHits: [] as string[],
      continuityIssues: [] as string[],
      feedback: '审核通过',
      attempt: 1,
    };

    const maxAttempts = 1 + runtimeConfig.maxNgRetries;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const rendered = await this.ctx.proseRenderer.renderChapter({
        project,
        snapshot: baseSnapshot,
        preset,
        beat: beatPlan,
        turns,
        nextChapterNumber,
        blacklist,
        previousChapterTail,
        criticFixFeedback: fixFeedback,
        signal,
      });
      steps.push(...(rendered.telemetrySteps ?? [rendered.telemetry]));
      rawDraftWordCount = rendered.content.replace(/\s+/g, '').length;

      // Independent Ruthless Editor pass (de-oiling subtraction & voice polishing)
      const edited = await this.ctx.criticLinter.editChapterProse({
        project,
        snapshot: baseSnapshot,
        preset,
        beat: beatPlan,
        draftTitle: rendered.title,
        draftContent: rendered.content,
        nextChapterNumber,
        strictness: runtimeConfig.aiBlacklistStrictness,
        signal,
      });
      steps.push(edited.telemetry);
      editorSummary = edited.editorSummary;

      // Full-chapter 3D Living Canon extraction & deterministic consistency verification
      const canonized = await this.ctx.canonSteward.extractAndCanonize({
        prevSnapshot: baseSnapshot,
        beat: beatPlan,
        screenwriterBrief,
        chapterContent: edited.content,
        nextChapterNumber,
        signal,
      });
      steps.push(...(canonized.telemetrySteps ?? [canonized.telemetry]));

      // Deterministic lint & hard continuity gate
      const critic = await this.ctx.criticLinter.reviewChapter({
        content: edited.content,
        preset,
        strictness: runtimeConfig.aiBlacklistStrictness,
        continuityIssues: canonized.continuityErrors,
        leakWarnings,
        attempt,
        skipLlmJudge: true,
        signal,
      });
      steps.push(critic.telemetry);

      finalTitle = edited.title;
      finalContent = edited.content;
      finalHook = canonized.cliffhangerHook || rendered.cliffhangerHook;
      finalSnapshot = canonized.nextSnapshot;
      finalCriticReport = critic.report;

      if (critic.report.passed || attempt === maxAttempts) {
        break;
      }

      ngRetries++;
      fixFeedback = critic.report.feedback;
    }

    // 4. Post-chapter isolated backstage secret diaries (if pre-rehearsal was skipped)
    if (secretDiaries.length === 0) {
      const diaryRes = await this.ctx.actorSandbox.generateSecretDiaries({
        snapshot: finalSnapshot,
        chapterContent: finalContent,
        chapterNumber: nextChapterNumber,
        povCharacterId: beatPlan.stickyNote.povCharacterId,
        targetActorIds: beatPlan.focalActorIds,
        signal,
      });
      secretDiaries = diaryRes.secretDiaries;
      steps.push(...diaryRes.telemetrySteps);
      if (diaryRes.leakWarnings.length > 0) {
        finalCriticReport.continuityIssues = [
          ...finalCriticReport.continuityIssues,
          ...diaryRes.leakWarnings,
        ];
      }
    }

    const chapter: ChapterNode = {
      id: `ch_${crypto.randomUUID().slice(0, 8)}`,
      projectId: project.id,
      branchId,
      parentChapterId,
      chapterNumber: nextChapterNumber,
      title: finalTitle,
      content: finalContent,
      wordCount: finalContent.replace(/\s+/g, '').length,
      cliffhangerHook: finalHook,
      directorBeatSummary: beatPlan.beatSummary,
      screenwriterNotes: screenwriterBrief.notes,
      rehearsalTurns: turns,
      secretDiaries,
      criticReport: finalCriticReport,
      worldSnapshot: finalSnapshot,
      telemetry: aggregateTelemetry(steps, ngRetries),
      isPreproduced: false,
      pipelineVersion,
      stickyNote: beatPlan.stickyNote,
      rawDraftWordCount,
      editorSummary,
      createdAt: new Date().toISOString(),
    };

    return chapter;
  }

  /**
   * Produces the next chapter for a branch:
   * - Instant hit (< 50ms) if Look-Ahead pre-production already finished for current revision!
   * - Automatically uses v3 `webnovel-flow` (awaiting cold path for deterministic callers) for v3 projects,
   *   and preserves legacy v1/v2 pipeline for backward compatibility.
   */
  async produceNextChapter(projectId: string, branchId?: string): Promise<ChapterNode> {
    return this.produceNextChapterStream(projectId, {
      branchId,
      awaitColdPath: true,
    });
  }

  triggerLookAhead(projectId: string, branchId: string, latestChapter: ChapterNode): void {
    const cfg = this.ctx.modelRouter.getConfig();
    if (!cfg.lookAheadEnabled) return;

    this.ctx.lookAhead.schedule(
      projectId,
      branchId,
      latestChapter.id,
      latestChapter.chapterNumber + 1,
      async ({ signal }) => {
        const proj = this.ctx.canon.getProject(projectId);
        if (!proj) throw new Error('项目不存在');
        const snap = this.ctx.canon.getActiveSnapshot(projectId, branchId);
        if (this.isV3WorkspaceProject(proj, snap)) {
          return this.runV3MinimalPipeline({
            project: proj,
            branchId,
            baseSnapshot: snap,
            parentChapterId: latestChapter.id,
            nextChapterNumber: latestChapter.chapterNumber + 1,
            signal,
            runColdPathInline: true,
          });
        }
        return this.runCrewPipeline({
          project: proj,
          branchId,
          baseSnapshot: snap,
          parentChapterId: latestChapter.id,
          nextChapterNumber: latestChapter.chapterNumber + 1,
          previousChapterTail: latestChapter.content.slice(-1000),
          signal,
        });
      },
    );
  }

  /**
   * Walkie-Talkie directive (quick mood button, custom note, or highlighted paragraph tweak).
   * Always invalidates stale Look-Ahead pre-production immediately!
   */
  async submitWalkieTalkieDirective(params: {
    projectId: string;
    branchId?: string;
    kind: DirectorDirective['kind'];
    label?: string;
    instruction: string;
    selectedExcerpt?: string;
    retakeCurrentChapter?: boolean;
  }): Promise<{ detail: ProjectDetailResponse; retakenChapter?: ChapterNode }> {
    const project = this.ctx.canon.getProject(params.projectId);
    if (!project) throw new Error(`项目不存在: ${params.projectId}`);

    const branchId = params.branchId || project.activeBranchId;
    const directive: DirectorDirective = {
      id: `dir_${crypto.randomUUID().slice(0, 8)}`,
      kind: params.kind,
      label: params.label,
      instruction: params.selectedExcerpt
        ? `针对段落「${params.selectedExcerpt.slice(0, 60)}」：${params.instruction}`
        : params.instruction,
      selectedExcerpt: params.selectedExcerpt,
      createdAt: new Date().toISOString(),
    };

    const newRev = this.ctx.canon.addDirectorDirective(params.projectId, branchId, directive);
    this.ctx.lookAhead.invalidate(params.projectId, branchId, newRev);

    let retakenChapter: ChapterNode | undefined;
    const lineage = this.ctx.canon.getChapterLineage(branchId);

    if (params.retakeCurrentChapter && lineage.length > 0) {
      const current = lineage[lineage.length - 1];
      const prev = lineage[lineage.length - 2] ?? null;
      const baseSnapshot = prev
        ? structuredClone(prev.worldSnapshot)
        : this.ctx.canon.getActiveSnapshot(params.projectId, branchId);
      baseSnapshot.branchId = branchId;
      baseSnapshot.pendingDirectives = [
        ...baseSnapshot.pendingDirectives.filter((d) => d.id !== directive.id),
        directive,
      ];

      retakenChapter = await this.runCrewPipeline({
        project,
        branchId,
        baseSnapshot,
        parentChapterId: current.parentChapterId,
        nextChapterNumber: current.chapterNumber,
        previousChapterTail: prev?.content.slice(-1000),
      });

      this.ctx.canon.replaceHeadChapter(branchId, current.id, retakenChapter);
      this.triggerLookAhead(params.projectId, branchId, retakenChapter);
    } else if (lineage.length > 0) {
      // Re-schedule Look-Ahead with the new directive baked in!
      this.triggerLookAhead(params.projectId, branchId, lineage[lineage.length - 1]);
    }

    return {
      detail: this.getProjectDetail(params.projectId),
      retakenChapter,
    };
  }

  /**
   * Parallel Universe Fork: rewinds world state cleanly to `fromChapterId`,
   * creates a brand-new branch, switches active branch, and optionally shoots its first divergent chapter.
   */
  async forkParallelUniverse(params: {
    projectId: string;
    fromChapterId: string;
    branchName: string;
    hypothesis: string;
    autoProduceFirstChapter?: boolean;
  }): Promise<{ branch: StoryBranch; detail: ProjectDetailResponse }> {
    const project = this.ctx.canon.getProject(params.projectId);
    if (!project) throw new Error(`项目不存在: ${params.projectId}`);

    await this.waitForColdPath(params.projectId, project.activeBranchId);

    const branch = this.ctx.canon.forkBranch({
      projectId: params.projectId,
      parentBranchId: project.activeBranchId,
      fromChapterId: params.fromChapterId,
      name: params.branchName,
      hypothesis: params.hypothesis,
    });

    project.activeBranchId = branch.id;
    this.ctx.canon.updateProject(project);

    if (params.autoProduceFirstChapter !== false) {
      await this.produceNextChapter(params.projectId, branch.id);
    }

    return {
      branch,
      detail: this.getProjectDetail(params.projectId),
    };
  }

  switchBranch(projectId: string, branchId: string): ProjectDetailResponse {
    const project = this.ctx.canon.getProject(projectId);
    if (!project) throw new Error(`项目不存在: ${projectId}`);
    const branch = this.ctx.canon.getBranch(branchId);
    if (!branch || branch.projectId !== projectId) {
      throw new Error(`分支不存在: ${branchId}`);
    }
    project.activeBranchId = branchId;
    this.ctx.canon.updateProject(project);
    return this.getProjectDetail(projectId);
  }

  pinFutureBeat(params: {
    projectId: string;
    branchId?: string;
    instruction: string;
    targetWithinChapters?: number;
  }): ProjectDetailResponse {
    const project = this.ctx.canon.getProject(params.projectId);
    if (!project) throw new Error(`项目不存在: ${params.projectId}`);
    const branchId = params.branchId || project.activeBranchId;
    const snap = this.ctx.canon.getActiveSnapshot(params.projectId, branchId);

    const beat: FutureBeat = {
      id: `beat_${crypto.randomUUID().slice(0, 8)}`,
      instruction: params.instruction.trim(),
      targetWithinChapters: Math.max(1, Math.min(10, params.targetWithinChapters ?? 4)),
      pinnedAtChapter: snap.chapterNumber,
      status: 'pending',
    };

    const newRev = this.ctx.canon.pinFutureBeat(params.projectId, branchId, beat);
    this.ctx.lookAhead.invalidate(params.projectId, branchId, newRev);
    const lineage = this.ctx.canon.getChapterLineage(branchId);
    if (lineage.length > 0) {
      this.triggerLookAhead(params.projectId, branchId, lineage[lineage.length - 1]);
    }
    return this.getProjectDetail(params.projectId);
  }

  patchCharacter(params: {
    projectId: string;
    branchId?: string;
    characterId: string;
    patch: Partial<CharacterState>;
  }): ProjectDetailResponse {
    const project = this.ctx.canon.getProject(params.projectId);
    if (!project) throw new Error(`项目不存在: ${params.projectId}`);
    const branchId = params.branchId || project.activeBranchId;
    this.ctx.canon.patchCharacterState(params.projectId, branchId, params.characterId, params.patch);
    const rev = this.ctx.canon.getBranchRevision(branchId);
    this.ctx.lookAhead.invalidate(params.projectId, branchId, rev);
    return this.getProjectDetail(params.projectId);
  }

  switchPreset(projectId: string, presetId: string): ProjectDetailResponse {
    const project = this.ctx.canon.getProject(projectId);
    if (!project) throw new Error(`项目不存在: ${projectId}`);
    const preset = getPresetById(presetId);
    project.activePresetId = preset.id;
    project.customization.presetId = preset.id;
    this.ctx.canon.updateProject(project);
    const rev = this.ctx.canon.bumpBranchRevision(project.activeBranchId);
    this.ctx.lookAhead.invalidate(projectId, project.activeBranchId, rev);
    return this.getProjectDetail(projectId);
  }

  getProjectDetail(projectId: string): ProjectDetailResponse {
    const project = this.ctx.canon.getProject(projectId);
    if (!project) throw new Error(`项目不存在: ${projectId}`);

    const branches = this.ctx.canon.getBranches(projectId);
    const chapters = this.ctx.canon.getChapterLineage(project.activeBranchId);
    const activeSnapshot = this.ctx.canon.getActiveSnapshot(projectId, project.activeBranchId);
    const lookAhead = this.ctx.lookAhead.getStatus(projectId, project.activeBranchId);
    const recentEvents = this.ctx.canon.getRecentEvents(projectId, 25);

    return {
      project,
      branches,
      chapters,
      activeSnapshot,
      lookAhead,
      recentEvents,
    };
  }
}

/**
 * Mounts all 6 Novel Harness crew plugins + orchestrator onto a Cordis Context
 * using strict Cordis dependency injection.
 */
export const storyCrewBundlePlugin = {
  name: 'story-crew-bundle',
  inject: ['canon', 'modelRouter', 'lookAhead', 'pluginRegistry'] as const,
  async apply(ctx: Context): Promise<void> {
    // v3.0 Minimalist Harness + Frontstage Empathy Intake plugins
    await ctx.plugin(empathyIntakePlugin);
    await ctx.plugin(contextAssemblerPlugin);
    await ctx.plugin(directStreamWriterPlugin);
    await ctx.plugin(asyncScribePlugin);
    await ctx.plugin(adaptiveDispatcherPlugin);
    await ctx.plugin(offstageActorPlugin);

    // Backward-compatible v1/v2 plugins (for legacy projects & profiles)
    await ctx.plugin(primingAssistantPlugin);
    await ctx.plugin(dnaDecoderPlugin);
    await ctx.plugin(directorPlugin);
    await ctx.plugin(screenwriterPlugin);
    await ctx.plugin(actorSandboxPlugin);
    await ctx.plugin(proseAndCriticPlugins);

    await ctx.plugin({
      name: 'story-crew-orchestrator',
      inject: [
        'canon',
        'modelRouter',
        'lookAhead',
        'empathyIntake',
        'contextAssembler',
        'directStreamWriter',
        'asyncScribe',
        'adaptiveDispatcher',
        'offstageActor',
        'primingAssistant',
        'dnaDecoder',
        'director',
        'screenwriter',
        'actorSandbox',
        'proseRenderer',
        'criticLinter',
        'canonSteward',
      ],
      apply(innerCtx: Context) {
        new StoryCrewOrchestrator(innerCtx);
      },
    });
  },
};
