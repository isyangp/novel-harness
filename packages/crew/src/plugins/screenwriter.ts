import { Context, Service } from '@deepseek-ai/cordis';
import { computeNextMiniArcState } from '@novel-harness/canon';
import type {
  MiniArcState,
  StepTelemetry,
  StoryProject,
  WorldSnapshot,
} from '@novel-harness/contracts';
import '@novel-harness/kernel';

declare module '@deepseek-ai/cordis' {
  interface Context {
    screenwriter: ScreenwriterService;
  }
}

export interface ScreenwriterBrief {
  notes: string[];
  targetResolveForeshadowingId?: string;
  suggestedNewForeshadowing?: { title: string; description: string };
  upcomingMiniArc: MiniArcState;
  activeAnchorHints: string[];
  openDebtHints: string[];
  telemetry: StepTelemetry;
}

export class ScreenwriterService extends Service {
  constructor(ctx: Context) {
    super(ctx, 'screenwriter');
  }

  /**
   * v2.0 3D Living Ledger Scanner:
   * Deterministically synthesizes foreshadowing, living anchors, unpaid debts,
   * power-scale rules, and future beats into crisp writer-room notes.
   * In v2 pipeline, executes deterministically in <1ms without wasting an extra LLM call
   * so StoryArchitect (`director`) gets a complete, noise-free ledger in one shot.
   */
  async prepareChapterBrief(params: {
    project: StoryProject;
    snapshot: WorldSnapshot;
    nextChapterNumber: number;
    signal?: AbortSignal;
  }): Promise<ScreenwriterBrief> {
    const startedAt = Date.now();
    const { project, snapshot, nextChapterNumber, signal } = params;
    const cfg = this.ctx.modelRouter.getConfig();
    const upcomingMiniArc = computeNextMiniArcState(snapshot.miniArc, nextChapterNumber);

    const openHooks = snapshot.foreshadowing.filter((f) => f.status !== 'resolved');
    const overdueHook = openHooks.find((f) => nextChapterNumber - f.plantedChapter >= 3);
    const activeBeats = snapshot.futureBeats.filter((b) => b.status !== 'completed');
    const activeAnchors = (snapshot.livingAnchors ?? []).filter((a) => a.status === 'active');
    const openDebts = (snapshot.unpaidDebts ?? []).filter((d) => !d.resolved);
    const powerRules = snapshot.powerScaleRules ?? snapshot.worldRules;

    const activeAnchorHints = activeAnchors.map(
      (a) => `${a.label}（${a.emotionalWeight}，第${a.introducedChapter}章埋下${a.lastCallbackChapter ? `，第${a.lastCallbackChapter}章曾呼应` : ''}）`,
    );
    const openDebtHints = openDebts
      .sort((a, b) => b.intensity - a.intensity)
      .map((d) => `[${d.kind}|强度${d.intensity}] ${d.summary}`);

    const ledgerNotes: string[] = [];

    if (upcomingMiniArc.currentPhase === 'build_up') {
      ledgerNotes.push(
        `波浪节拍[蓄水章 · 第${upcomingMiniArc.chapterInArc}/${upcomingMiniArc.plannedArcLength}章]：重点立活人温度、日常细节、品格底色与世界硬格局，严禁强行无铺垫反转。`,
      );
    } else if (upcomingMiniArc.currentPhase === 'escalate') {
      ledgerNotes.push(
        `波浪节拍[加压章 · 第${upcomingMiniArc.chapterInArc}/${upcomingMiniArc.plannedArcLength}章]：外部强敌/战力代差/命运危机逼近主角最珍视之物，严守战力硬代价，把期待与揪心拉成满弓。`,
      );
    } else {
      ledgerNotes.push(
        `波浪节拍[清偿章 · 第${upcomingMiniArc.chapterInArc}/${upcomingMiniArc.plannedArcLength}章]：集中清偿前章攒下的情绪债或爽点债，并自然回收至少 1 个前文已埋下的具体情感锚点！`,
      );
    }

    if (activeAnchors.length > 0) {
      ledgerNotes.push(
        `可自然触碰/回收的情感锚点：${activeAnchors.slice(0, 3).map((a) => `「${a.label}」`).join('、')}`,
      );
    }
    if (openDebts.length > 0) {
      ledgerNotes.push(`待推进的未清偿债务：${openDebtHints.slice(0, 2).join('；')}`);
    }
    if (overdueHook) {
      ledgerNotes.push(`建议本章回收第${overdueHook.plantedChapter}章埋下的伏笔「${overdueHook.title}」`);
    } else if (openHooks.length > 0) {
      ledgerNotes.push(`暗线草蛇灰线：可顺手呼应未回收伏笔「${openHooks[0].title}」`);
    }
    if (activeBeats.length > 0) {
      ledgerNotes.push(`空投名场面铺垫：「${activeBeats[0].instruction}」`);
    }
    if (powerRules.length > 0) {
      ledgerNotes.push(`战力/世界硬约束提醒：${powerRules[0]}`);
    }

    const suggestedNewForeshadowing =
      nextChapterNumber % 2 === 1
        ? {
            title: `第${nextChapterNumber}章暗线物证`,
            description: `在${snapshot.currentSceneLocation}留下一处自然但可追查的异常细节。`,
          }
        : undefined;

    // v2 pipeline avoids an extra redundant LLM hop here; deterministic scan feeds StoryArchitect directly.
    if (cfg.pipelineVersion !== 'v1') {
      const route = this.ctx.modelRouter.getRouteForRole('screenwriter');
      return {
        notes: ledgerNotes,
        targetResolveForeshadowingId: overdueHook?.id,
        suggestedNewForeshadowing,
        upcomingMiniArc,
        activeAnchorHints,
        openDebtHints,
        telemetry: {
          pluginId: 'crew.screenwriter.ledger',
          role: 'screenwriter',
          providerType: route.providerType,
          model: 'deterministic-ledger-v2',
          latencyMs: Math.max(1, Date.now() - startedAt),
          inputTokensEst: 0,
          outputTokensEst: 0,
          prefixCacheHitEst: true,
          costCnyEst: 0,
        },
      };
    }

    // v1 compatibility branch
    const res = await this.ctx.modelRouter.invoke({
      pluginId: 'crew.screenwriter',
      role: 'screenwriter',
      stablePrefixPrompt:
        '你是 StoryCrew 剧组的「编剧」。你只管伏笔账本、草蛇灰线与逻辑自洽，不写正文。请用 2~3 条简短要点给出本章伏笔与铺垫建议（每行一条）。',
      dynamicUserPrompt: `剧名：《${project.title}》第${nextChapterNumber}章
未回收伏笔：${openHooks.map((f) => `[第${f.plantedChapter}章]${f.title}:${f.description}`).join('；') || '暂无'}
待落地空投名场面：${activeBeats.map((b) => b.instruction).join('；') || '暂无'}
近期剧情：${snapshot.recentSummary || project.logline}`,
      maxTokens: 450,
      signal,
      standInOutputHint: 220,
    });

    if (res.usedStandIn) {
      return {
        notes: ledgerNotes,
        targetResolveForeshadowingId: overdueHook?.id,
        suggestedNewForeshadowing,
        upcomingMiniArc,
        activeAnchorHints,
        openDebtHints,
        telemetry: res.telemetry,
      };
    }

    const lines = res.text
      .split('\n')
      .map((l) => l.replace(/^[-*•\d.\s]+/, '').trim())
      .filter((l) => l.length > 4)
      .slice(0, 4);

    return {
      notes: lines.length > 0 ? lines : ledgerNotes,
      targetResolveForeshadowingId: overdueHook?.id,
      suggestedNewForeshadowing,
      upcomingMiniArc,
      activeAnchorHints,
      openDebtHints,
      telemetry: res.telemetry,
    };
  }
}

export const screenwriterPlugin = {
  name: 'crew-screenwriter',
  inject: ['pluginRegistry', 'modelRouter'] as const,
  apply(ctx: Context): void {
    new ScreenwriterService(ctx);
    const dispose = ctx.pluginRegistry.register({
      id: 'crew-screenwriter',
      name: '编剧与三维账本统筹插件',
      version: '2.0.0',
      category: 'crew',
      role: 'screenwriter',
      description: '零额外延迟扫描伏笔、情感锚点、未清偿债务、战力硬规则与 3~5 章波浪阶段，供总编轻定调使用。',
      status: 'active',
      cordisService: 'screenwriter',
    });
    ctx.effect(() => dispose);
  },
};
