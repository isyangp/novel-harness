import { Context, Service } from '@deepseek-ai/cordis';
import type { StepTelemetry, StoryProject, WorldSnapshot } from '@novel-harness/contracts';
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
  telemetry: StepTelemetry;
}

export class ScreenwriterService extends Service {
  constructor(ctx: Context) {
    super(ctx, 'screenwriter');
  }

  async prepareChapterBrief(params: {
    project: StoryProject;
    snapshot: WorldSnapshot;
    nextChapterNumber: number;
    signal?: AbortSignal;
  }): Promise<ScreenwriterBrief> {
    const { project, snapshot, nextChapterNumber, signal } = params;

    const openHooks = snapshot.foreshadowing.filter((f) => f.status !== 'resolved');
    const overdueHook = openHooks.find((f) => nextChapterNumber - f.plantedChapter >= 3);
    const activeBeats = snapshot.futureBeats.filter((b) => b.status !== 'completed');

    const defaultNotes: string[] = [];
    if (overdueHook) {
      defaultNotes.push(`建议本章回收第${overdueHook.plantedChapter}章埋下的伏笔「${overdueHook.title}」`);
    } else if (openHooks.length > 0) {
      defaultNotes.push(`保持草蛇灰线：暗中呼应未回收伏笔「${openHooks[0].title}」`);
    } else {
      defaultNotes.push(`本章埋设一条新悬念线索，牵出下一阶段幕后利益链`);
    }

    if (activeBeats.length > 0) {
      defaultNotes.push(`为未来空投名场面「${activeBeats[0].instruction}」提前做好情绪与道具铺垫`);
    }

    const unrevealedSecrets = snapshot.secrets.filter((s) => !s.revealedToAll);
    if (unrevealedSecrets.length > 0) {
      defaultNotes.push(`严守信息差：秘密「${unrevealedSecrets[0].title}」暂不全局摊牌，仅释放半截端倪`);
    }

    const suggestedNewForeshadowing =
      nextChapterNumber % 2 === 1
        ? {
            title: `第${nextChapterNumber}章暗线物证`,
            description: `在${snapshot.currentSceneLocation}留下一处微小反常细节，将在后续章节成为揭穿幕后黑手的关键证据。`,
          }
        : undefined;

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

    if (res.usedStandIn || !res.text) {
      return {
        notes: defaultNotes,
        targetResolveForeshadowingId: overdueHook?.id,
        suggestedNewForeshadowing,
        telemetry: res.telemetry,
      };
    }

    const lines = res.text
      .split('\n')
      .map((l) => l.replace(/^[-*•\d.\s]+/, '').trim())
      .filter((l) => l.length > 4)
      .slice(0, 4);

    return {
      notes: lines.length > 0 ? lines : defaultNotes,
      targetResolveForeshadowingId: overdueHook?.id,
      suggestedNewForeshadowing,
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
      name: '编剧与伏笔账本插件',
      version: '1.0.0',
      category: 'crew',
      role: 'screenwriter',
      description: '追踪未回收伏笔清单、安排草蛇灰线铺垫，并衔接用户空投的未来名场面。',
      status: 'active',
      cordisService: 'screenwriter',
    });
    ctx.effect(() => dispose);
  },
};
