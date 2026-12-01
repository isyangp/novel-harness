import { Context, Service } from '@deepseek-ai/cordis';
import type {
  ReferenceInjectionTrace,
  StepTelemetry,
  StoryProject,
  StoryWorkspaceSnapshot,
} from '@novel-harness/contracts';
import type { ModelStreamCallbacks } from '@novel-harness/kernel';
import '@novel-harness/kernel';
import { parseChapterMarkdown } from '../utils/llmJson.js';
import {
  getActiveRecentProseMode,
  getTargetRecentProseWindow,
  type ContextAssemblerService,
  type RecentChapterInput,
  type RecentProseMode,
} from './contextAssembler.js';

declare module '@deepseek-ai/cordis' {
  interface Context {
    directStreamWriter: DirectStreamWriterService;
    contextAssembler: ContextAssemblerService;
  }
}

export interface DirectStreamChapterResult {
  title: string;
  content: string;
  activatedCodexIds: string[];
  activatedCodexTitles: string[];
  recentProseMode: RecentProseMode;
  recentProseWindowChapters: number;
  referenceInjectionTrace?: ReferenceInjectionTrace;
  telemetry: StepTelemetry;
}

export const STAND_IN_LEAD_NAME = '林砚';
export const STAND_IN_COMPANION_NAME = '昭离';
export const STAND_IN_GUEST_NAMES = ['老陈头', '赵掌柜', '沈三爷', '韩七', '周娘子', '陆执事', '陈阿福', '许九'];

function buildStandInStreamChapter(params: {
  project: StoryProject;
  workspace: StoryWorkspaceSnapshot;
  nextChapterNumber: number;
  recentProseTail: string;
}): { title: string; content: string } {
  const { workspace, nextChapterNumber } = params;
  const lead =
    workspace.codex.find((c) => c.category === 'character' && c.alwaysActive) ??
    workspace.codex[0];
  const companion = workspace.codex.find(
    (c) => c.category === 'character' && c.id !== lead?.id,
  );
  const leadName = lead?.title || STAND_IN_LEAD_NAME;
  const compName = companion?.title || STAND_IN_COMPANION_NAME;

  const titles = [
    '风起旧街',
    '夜雨微灯',
    '破局一念',
    '暗潮将至',
    '孤身赴约',
    '星火不灭',
    '长夜未央',
    '新程初启',
  ];
  const chTitle = titles[(nextChapterNumber - 1) % titles.length];

  const activeWhisper = workspace.whisperMd.trim();
  const whisperEcho = activeWhisper
    ? `\n\n念头落在这里时，前路忽然泛起一阵意料之外的波澜——${activeWhisper.replace(/\n+/g, ' ')}。`
    : '';

  const guestNpc = STAND_IN_GUEST_NAMES[(nextChapterNumber - 1) % STAND_IN_GUEST_NAMES.length];

  const paragraphs = [
    `第${nextChapterNumber}日傍晚，风顺着长街的瓦檐压下来，空气里带着一点潮湿的尘土味。${leadName}收好手头杂物，推开吱呀作响的木门，正好撞见街口提着灯笼走过来的${guestNpc}。`,
    `“还没歇呢？”${guestNpc}把灯笼往檐下避了避风，“听说城东那边今天又来了新的人马，规矩比上月紧了不少。你这几天出门留点神，别往人堆里硬撞。”`,
    `${leadName}应了一声，把门栓顺手拨回原位，脸上看着还是一副没心没肺的懒散模样，手指却在袖口底下轻轻摩挲过那件随身旧物。`,
    `屋里安静下来，${compName}的声音才慢悠悠落进耳边：“一个跑腿传话的小角色都嗅出不对劲了，你倒沉得住气。明天真撞上硬茬子，可别指望我每次都替你兜底。”`,
    `“急什么，”${leadName}往炉边一坐，拿铁钳挑起一块暗红炭火，“天要下雨娘要嫁人，真堵到家门口了，再把桌子掀了也不迟。倒是你，这几天省着点气力，别动不动就往外散火气。”`,
    `灯影在墙面上晃了一下，没再传来回嘴。${leadName}抬头望向窗外沉下来的夜色，听见远处隐约传来的更鼓声。${whisperEcho}`,
    `这一夜的风声越刮越紧。${leadName}吹熄油灯，披上旧外衣推门步入长街阴影，身影很快没进起伏的屋脊之间，只留下一串很快被细雨抹平的脚印。`,
  ];

  return {
    title: `第${nextChapterNumber}章 ${chTitle}`,
    content: paragraphs.join('\n\n'),
  };
}

/**
 * Hot-Path Single-Shot Streaming Writer (`webnovel-flow` default profile).
 * - Single strong-model SSE call (`jsonMode: false`), ZERO rewrite loops, ZERO static cliché swapping.
 * - Maximizes DeepSeek Prefix-Cache hits via byte-identical `01_soul.md` prefix.
 */
export class DirectStreamWriterService extends Service {
  constructor(ctx: Context) {
    super(ctx, 'directStreamWriter');
  }

  async writeChapterStream(params: {
    project: StoryProject;
    workspace: StoryWorkspaceSnapshot;
    nextChapterNumber: number;
    recentProseTail: string;
    recentChapters?: RecentChapterInput[];
    callbacks?: ModelStreamCallbacks;
    signal?: AbortSignal;
  }): Promise<DirectStreamChapterResult> {
    const {
      project,
      workspace,
      nextChapterNumber,
      recentProseTail,
      recentChapters,
      callbacks,
      signal,
    } = params;

    const recentProseMode = getActiveRecentProseMode();
    const recentProseWindowChapters = getTargetRecentProseWindow(workspace);

    const writerRoute = this.ctx.modelRouter.getRouteForRole('prose_renderer');
    const assembled = this.ctx.contextAssembler.assemble({
      bookTitle: project.title,
      nextChapterNumber,
      workspace,
      recentProseTail,
      recentChapters,
      modelName: writerRoute.model,
      providerType: writerRoute.providerType,
    });

    const fallback = buildStandInStreamChapter({
      project,
      workspace,
      nextChapterNumber,
      recentProseTail,
    });

    const res = await this.ctx.modelRouter.invokeStream(
      {
        pluginId: 'harness.direct-stream-writer',
        role: 'prose_renderer',
        stablePrefixPrompt: assembled.stablePrefixPrompt,
        dynamicUserPrompt: assembled.dynamicUserPrompt,
        jsonMode: false,
        maxTokens: 4400,
        signal,
        standInOutputHint: fallback.content.length,
      },
      callbacks,
    );

    if (res.usedStandIn) {
      const fullMarkdown = `# ${fallback.title}\n\n${fallback.content}`;
      if (callbacks?.onToken) {
        // Emit small natural chunks in standin mode so SSE UI path is authentically exercised!
        const chunkSize = 48;
        for (let i = 0; i < fullMarkdown.length; i += chunkSize) {
          if (signal?.aborted) break;
          callbacks.onToken(fullMarkdown.slice(i, i + chunkSize));
        }
      }
      return {
        title: fallback.title,
        content: fallback.content,
        activatedCodexIds: assembled.activatedCodexIds,
        activatedCodexTitles: assembled.activatedCodexTitles,
        recentProseMode,
        recentProseWindowChapters,
        referenceInjectionTrace: {
          mode: 'none',
          candidateCount: assembled.referenceInjectionTrace?.candidateCount ?? 0,
          injectedCount: 0,
          injectedChars: 0,
          injectedTitles: [],
          injectedKinds: [],
          reason: 'standin_bypassed',
          voiceReason: assembled.referenceInjectionTrace?.voiceReason,
          budgetChars: assembled.referenceInjectionTrace?.budgetChars,
          chapterNumber: nextChapterNumber,
        },
        telemetry: res.telemetry,
      };
    }

    const parsed = parseChapterMarkdown(
      res.text,
      nextChapterNumber,
      `第${nextChapterNumber}章`,
    );

    if (parsed.content.replace(/\s+/g, '').length < 300) {
      throw new Error(
        `[harness.direct-stream-writer] 模型输出正文过短（不足 300 字），拒绝静默回退假模板`,
      );
    }

    return {
      title: parsed.title,
      content: parsed.content,
      activatedCodexIds: assembled.activatedCodexIds,
      activatedCodexTitles: assembled.activatedCodexTitles,
      recentProseMode,
      recentProseWindowChapters,
      referenceInjectionTrace: assembled.referenceInjectionTrace,
      telemetry: res.telemetry,
    };
  }
}

export const directStreamWriterPlugin = {
  name: 'harness-direct-stream-writer',
  inject: ['pluginRegistry', 'modelRouter', 'contextAssembler'] as const,
  apply(ctx: Context): void {
    new DirectStreamWriterService(ctx);
    const dispose = ctx.pluginRegistry.register({
      id: 'harness-direct-stream-writer',
      name: '热路径单次流式直出主笔插件',
      version: '3.0.0',
      category: 'crew',
      role: 'prose_renderer',
      description: 'webnovel-flow 默认热路径：单次强模型 SSE 流式直出，零循环重写与文风围墙，吃满前缀缓存。',
      status: 'active',
      cordisService: 'directStreamWriter',
    });
    ctx.effect(() => dispose);
  },
};
