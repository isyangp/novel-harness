import crypto from 'node:crypto';
import { Context, Service } from '@deepseek-ai/cordis';
import type {
  BookDnaCard,
  ChapterNode,
  ChapterTelemetry,
  CharacterSecretDiary,
  CharacterState,
  DirectorDirective,
  FutureBeat,
  InternalStoryBible,
  LivingAnchor,
  PilotBatch,
  ProjectDetailResponse,
  SeedCharacterSpec,
  StepTelemetry,
  StoryBranch,
  StoryCustomization,
  StoryProject,
  UnpaidDebt,
  WorldSecret,
  WorldSnapshot,
} from '@novel-harness/contracts';
import '@novel-harness/kernel';
import { getHookCardById, getPresetById } from './catalog.js';
import { actorSandboxPlugin } from './plugins/actorSandbox.js';
import { directorPlugin } from './plugins/director.js';
import { dnaDecoderPlugin } from './plugins/dnaDecoder.js';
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

export class StoryCrewOrchestrator extends Service {
  constructor(ctx: Context) {
    super(ctx, 'storyCrew');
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
   * - Otherwise executes the full 6-plugin pipeline and triggers Look-Ahead for Chapter N+2.
   */
  async produceNextChapter(projectId: string, branchId?: string): Promise<ChapterNode> {
    const project = this.ctx.canon.getProject(projectId);
    if (!project) throw new Error(`项目不存在: ${projectId}`);

    const targetBranchId = branchId || project.activeBranchId;
    const branch = this.ctx.canon.getBranch(targetBranchId);
    if (!branch) throw new Error(`分支不存在: ${targetBranchId}`);

    const lineage = this.ctx.canon.getChapterLineage(targetBranchId);
    const parentChapter = lineage[lineage.length - 1] ?? null;
    const parentChapterId = parentChapter?.id ?? null;
    const nextChapterNumber = (parentChapter?.chapterNumber ?? 0) + 1;

    // 1. Check Look-Ahead Pre-Production buffer for instant page turn!
    let chapter: ChapterNode | null = null;
    if (parentChapterId) {
      chapter = this.ctx.lookAhead.claimReadyChapter(projectId, targetBranchId, parentChapterId);
    }

    // 2. Cache miss -> run Writer-Mind v2 crew pipeline synchronously (passing verbatim last 1000 chars of parent chapter!)
    if (!chapter) {
      const baseSnapshot = this.ctx.canon.getActiveSnapshot(projectId, targetBranchId);
      const previousChapterTail = parentChapter?.content
        ? parentChapter.content.slice(-1000)
        : undefined;
      chapter = await this.runCrewPipeline({
        project,
        branchId: targetBranchId,
        baseSnapshot,
        parentChapterId,
        nextChapterNumber,
        previousChapterTail,
      });
    }

    this.ctx.canon.appendChapter(chapter);
    project.updatedAt = new Date().toISOString();
    this.ctx.canon.updateProject(project);

    // 3. Kick off silent Look-Ahead Pre-Production for Chapter N+1!
    this.triggerLookAhead(projectId, targetBranchId, chapter);

    return chapter;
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
