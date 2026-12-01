import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReadingVibePreset, StoryVibeProfile, StoryWorkspaceSnapshot } from '@novel-harness/contracts';
import { storyCrewBundlePlugin } from '@novel-harness/crew';
import { NovelHarnessKernel, type ModelInvocationRequest } from '@novel-harness/kernel';
import { EmpathyIntakeView } from '../apps/web/src/components/EmpathyIntakeView.js';
import { ReaderView } from '../apps/web/src/components/ReaderView.js';
import { DEFAULT_READER_PREFS } from '../apps/web/src/readerPrefs.js';
import { evaluateDispatchTriggers } from '../packages/crew/src/harness/adaptiveDispatcher.js';

const OPENING_HEADING = '【开篇戏剧势能与黄金三章预期】';
const OPENING_GOAL = '让程霜在旧桥当众烧掉唯一的渡河凭据，逼债主开口。';
const MODEL_HANDOFF = {
  bookTitle: '拿什么过桥',
  epigraph: '桥归你，过桥的人我说了算。',
  worldStage: '架空架桥镇',
  soulMd: '程霜带着整队被逐出城的人走到桥边，拦路的旧搭档要她在最后一张通行凭据上写下自己的名字。'.repeat(3),
  creativeBrief: '【明确要求】桥上的老规矩必须真的收一次账。程霜和守桥人应有双向牵制，每次让步都要改变通行条件。',
  initialCodex: [{
    category: 'character',
    title: '程霜',
    summary: '要靠唯一的渡河凭据把工友带出去，旧搭档只准她交出一个名字。',
    detail: ' 名字写上去，签字的人就会被留下。 ',
    alwaysActive: true,
  }],
};

const PRESETS = [
  ['hot_blooded', '热血破局'],
  ['playful_witty', '调皮机锋'],
  ['sharp_tension', '宿命强拉扯'],
  ['noir_suspense', '冷峻悬疑'],
  ['warm_slice', '烟火暗涌'],
  ['literary_restraint', '文艺留白'],
] as const satisfies ReadonlyArray<readonly [ReadingVibePreset, string]>;

function vibeFor(preset: ReadingVibePreset): StoryVibeProfile {
  return {
    preset,
    label: PRESETS.find(([id]) => id === preset)![1],
    titleStyle: '取书中有辨识度的人物口吻',
    openingHookGoal: OPENING_GOAL,
  };
}

function workspaceFor(preset?: ReadingVibePreset, summaries: string[] = []): StoryWorkspaceSnapshot {
  return {
    version: 3,
    soulMd: MODEL_HANDOFF.soulMd,
    creativeBrief: MODEL_HANDOFF.creativeBrief,
    vibeProfile: preset ? vibeFor(preset) : undefined,
    codex: [],
    volumeMilestonesMd: '',
    recentSummaries: summaries.map((summary, index) => ({
      chapterNumber: index + 1, title: '过桥', summary,
    })),
    whisperMd: '',
    pendingReaderNotes: [],
  };
}

async function openKernel() {
  vi.stubEnv('NOVEL_HARNESS_REFERENCE_ONLINE', '0');
  vi.stubEnv('NOVEL_HARNESS_DYNAMIC_CALIBRATION', 'OFF');
  const kernel = new NovelHarnessKernel({ dbPath: ':memory:' });
  await kernel.ctx.plugin(storyCrewBundlePlugin);
  await kernel.start();
  kernel.router.updateConfig({ lookAheadEnabled: false });
  return kernel;
}

afterEach(() => vi.unstubAllEnvs());

describe('V3.6 intake and dramatic opening handoff', () => {
  it('prioritizes vibe and the first scene, and distinguishes a catalog miss from a real fork', async () => {
    const kernel = await openKernel();
    try {
      const invocations = vi.spyOn(kernel.router, 'invoke');
      const clear = await kernel.ctx.empathyIntake.startIntake('想要《渡船认错人》那样的调皮故事，开场船夫抢错亲，冒牌新娘反过来抢船');
      const startPrompt = invocations.mock.calls[0]?.[0].stablePrefixPrompt;
      expect(startPrompt).toContain('前两轮');
      expect(startPrompt).toContain('读感气口');
      expect(startPrompt).toContain('第一场戏与核心爽点/拉扯点');
      expect(startPrompt).toContain('实质改变第一章写法');
      expect(startPrompt).not.toContain('保持克制雅致');
      expect(clear.session.hasAmbiguity).toBe(false);
      expect(clear.session.steps[0]?.questions?.map((question) => question.targetDimension))
        .toEqual(['读感气口', '第一场戏与核心兑现点']);

      const fork = await kernel.ctx.empathyIntake.startIntake('悬疑还是修仙');
      const question = fork.session.steps[0]?.questions?.[0];
      expect(fork.session.hasAmbiguity).toBe(true);
      expect(question?.isDisambiguation).toBe(true);
      expect(question?.options.map((option) => option.excerpt)).toEqual(['让第一场戏走悬疑方向', '让第一场戏走修仙方向']);
    } finally {
      await kernel.stop();
    }
  });

  it.each(PRESETS)('normalizes and persists the %s handoff', async (preset, label) => {
    const kernel = await openKernel();
    try {
      kernel.router.applyGlobalProvider('agent_bridge', 'v36-intake-mock');
      const omitEpigraph = preset === 'playful_witty';
      const invoke = vi.fn(async (request: ModelInvocationRequest) => {
        expect(request.pluginId).toBe('crew.empathy-intake.commit');
        return { text: JSON.stringify({
          ...MODEL_HANDOFF,
          epigraph: omitEpigraph ? '' : MODEL_HANDOFF.epigraph,
          vibeProfile: { ...vibeFor(preset), label: ' ' + label + ' ', omitEpigraph },
        }) };
      });
      kernel.router.setCustomInvoker(invoke);
      const { project } = await kernel.ctx.storyCrew.commitEmpathyIntake({ queryFallback: '旧桥上的约定' });
      const { workspace } = await kernel.ctx.storyCrew.getBranchWorkspace(project.id);
      expect(workspace.vibeProfile).toEqual({ ...vibeFor(preset), omitEpigraph });
      expect(workspace.creativeBrief).toContain(MODEL_HANDOFF.creativeBrief);
      expect(workspace.creativeBrief).toContain(OPENING_HEADING);
      expect(workspace.creativeBrief).toContain(OPENING_GOAL);
      expect(workspace.codex[0]?.detail).toBe('名字写上去，签字的人就会被留下。');
      expect(project.epigraph).toBe(omitEpigraph ? '' : MODEL_HANDOFF.epigraph);
      expect(project.prelude?.evocativeQuote).toBe(project.epigraph);
      expect(invoke).toHaveBeenCalledTimes(1);

      const prompt = invoke.mock.calls[0]?.[0].stablePrefixPrompt;
      expect(prompt).toContain('只有明确选择文艺留白才走雅致风');
      expect(prompt).toContain('热血爽文直白凌厉');
      expect(prompt).toContain('带梗的反差吐槽');
      expect(prompt).toContain('omitEpigraph: true');
      expect(prompt).toContain(OPENING_HEADING);
      expect(prompt).not.toMatch(/极克制|含蓄界定|保持克制雅致/);
    } finally {
      await kernel.stop();
    }
  });

  it.each([
    ['规则怪谈', MODEL_HANDOFF.soulMd, MODEL_HANDOFF.creativeBrief, 'noir_suspense'],
    ['原创长篇', '两个掌权者被绑在一起争权，她们都要夺下最后一次表决。'.repeat(4), MODEL_HANDOFF.creativeBrief, 'sharp_tension'],
    ['原创长篇', MODEL_HANDOFF.soulMd, '书要写得调皮带梗。进城的第一场就让渡船人用一句吐槽把追来的债主也拽上同一条船。', 'playful_witty'],
    ['原创长篇', MODEL_HANDOFF.soulMd, '笔触克制，允许该留白的地方留下余地。桥上的老规矩必须真的收一次账，两人每次让步都要付出代价。', 'hot_blooded'],
  ] as const)('infers a stable profile from older model output (%#)', async (worldStage, soulMd, creativeBrief, preset) => {
    const kernel = await openKernel();
    try {
      kernel.router.applyGlobalProvider('agent_bridge', 'v36-older-mock');
      kernel.router.setCustomInvoker(async () => ({
        text: JSON.stringify({ ...MODEL_HANDOFF, worldStage, soulMd, creativeBrief }),
      }));
      const commit = () => kernel.ctx.empathyIntake.commitIntake({ queryFallback: '旧桥上的约定' });
      const first = (await commit()).committed;
      expect(first.workspace.vibeProfile).toMatchObject({ preset, label: vibeFor(preset).label });
      expect(first.workspace.vibeProfile?.openingHookGoal).toBeTruthy();
      expect((await commit()).committed.workspace.vibeProfile).toEqual(first.workspace.vibeProfile);
      expect(first.epigraph).toBe(MODEL_HANDOFF.epigraph);
      expect(first.creativeBrief).toContain(OPENING_HEADING);
    } finally {
      await kernel.stop();
    }
  });

  it('honors the offline vibe choice and renders an omitted epigraph on neither opening screen', async () => {
    const kernel = await openKernel();
    try {
      const { session } = await kernel.ctx.empathyIntake.startIntake('渡船人把讨债人认成新郎');
      const choice = {
        stepIndex: 1,
        optionId: 'opt_vibe_playful_witty',
        answers: [{ questionId: 'q_1_opening', kind: 'text' as const, textValue: OPENING_GOAL }],
      };
      const { detail, project } = await kernel.ctx.storyCrew.commitEmpathyIntake({ sessionId: session.id, choices: [choice] });
      const { workspace } = await kernel.ctx.storyCrew.getBranchWorkspace(project.id);
      expect(workspace.vibeProfile).toMatchObject({
        preset: 'playful_witty', omitEpigraph: true, openingHookGoal: OPENING_GOAL,
      });
      expect(workspace.creativeBrief).toContain(OPENING_HEADING);
      expect(workspace.codex).toHaveLength(2);
      expect(project.epigraph).toBe('');
      expect(session.prelude?.epigraph).toBe('');

      const noop = () => {};
      const prelude = renderToStaticMarkup(React.createElement(EmpathyIntakeView, {
        session, prelude: session.prelude!, committing: false, onCancel: noop, onCommit: noop, onEnterFirstPage: noop,
      }));
      expect(prelude).toContain('prelude-title');
      expect(prelude).not.toContain('prelude-epigraph');

      const renderReader = (epigraph?: string) => renderToStaticMarkup(React.createElement(ReaderView, {
        detail: { ...detail, project: {
          ...detail.project, epigraph,
          prelude: { ...project.prelude!, evocativeQuote: MODEL_HANDOFF.epigraph },
        } },
        rootMode: false, readerPrefs: DEFAULT_READER_PREFS, onBackLobby: noop, onUpdated: noop,
        onChangeReaderPrefs: noop, onResetReaderPrefs: noop, onNotify: noop,
      }));
      expect(renderReader('')).toContain('reader-book-title');
      expect(renderReader('')).not.toContain('reader-book-epigraph');
      expect(renderReader()).toContain(MODEL_HANDOFF.epigraph);
    } finally {
      await kernel.stop();
    }
  });
});

describe('V3.6 writer and dispatcher', () => {
  it.each(PRESETS)('preserves the prefix and tailors only the early chapter nudges for %s', async (preset, label) => {
    const kernel = await openKernel();
    try {
      const contexts = [1, 2, 3, 4].map((nextChapterNumber) =>
        kernel.ctx.contextAssembler.assemble({
          bookTitle: MODEL_HANDOFF.bookTitle,
          workspace: workspaceFor(preset, ['签字的人把笔交出去。', '写下第一个名字。', '船到了。'].slice(0, nextChapterNumber - 1)),
          nextChapterNumber,
          recentProseTail: nextChapterNumber === 1 ? '' : '船夫认出了旧凭据。',
        }));
      expect(new Set(contexts.map(({ stablePrefixPrompt }) => stablePrefixPrompt)).size).toBe(1);
      expect(contexts[0]?.stablePrefixPrompt).toContain(label);
      const [one, two, three, four] = contexts.map(({ dynamicUserPrompt }) => dynamicUserPrompt);
      expect(one).toContain(OPENING_GOAL);
      if (preset === 'literary_restraint' || preset === 'warm_slice') {
        expect(one).toContain('生活触感');
        expect(one).toContain('情绪暗流');
      } else {
        expect(one).toContain('开头几百字直接进戏');
        expect(one).toContain('下一章的钩子');
      }
      for (const prompt of [two, three]) {
        if (preset === 'literary_restraint') {
          expect(prompt).not.toContain('黄金三章');
        } else {
          expect(prompt).toContain('核心设定与人物碰撞');
          expect(prompt).toContain('第三章末兑现');
        }
      }
      expect(four?.split('\n\n').at(-1)).toBe('现在请顺着上文自然续写第 4 章完整正文（以 \u0060# 第4章 标题\u0060 开头）：');
    } finally {
      await kernel.stop();
    }
  });

  it('whispers two lines without an LLM call and skips literary or consequential chapters', async () => {
    const kernel = await openKernel();
    try {
      const invoke = vi.spyOn(kernel.router, 'invoke');
      const stalled = ['主角核对账册后仍无从判断。', '搭档决定再试一遍。'];
      const evaluate = (workspace: StoryWorkspaceSnapshot, chapterNumber?: number) =>
        evaluateDispatchTriggers({ workspace, compactionTriggered: false, chapterNumber });
      const dispatch = (workspace: StoryWorkspaceSnapshot, chapterNumber?: number) =>
        kernel.ctx.adaptiveDispatcher.maybeUpdateWhisper({
          bookTitle: MODEL_HANDOFF.bookTitle, workspace, compactionTriggered: false, chapterNumber,
        });

      for (const [workspace, chapterNumber] of [
        [workspaceFor('hot_blooded', stalled), 2],
        [workspaceFor('playful_witty', ['主角搬进了客栈。', ...stalled]), 3],
        [workspaceFor(undefined, stalled), 2],
      ] as const) {
        expect(evaluate(workspace)).toEqual({ shouldTrigger: true, reasons: ['early_stall'] });
        const result = await dispatch(workspace, chapterNumber);
        expect(result.triggered).toBe(true);
        expect(result.telemetrySteps).toEqual([]);
        expect(result.workspace.autoWhisperMd?.split('\n')).toHaveLength(2);
        expect(result.workspace.whisperMd).toContain('下一章');
      }

      for (const [workspace, chapterNumber] of [
        [workspaceFor('literary_restraint', stalled), 2],
        [workspaceFor('sharp_tension', [stalled[0]!, '本想决定再试，搭档却当场摊牌并夺回船印。']), 2],
        [workspaceFor('hot_blooded', [stalled[0]!, '渡船上一行人合吃一锅面。']), 2],
        [workspaceFor('hot_blooded', stalled), 4],
      ] as const) {
        expect(evaluate(workspace, chapterNumber).shouldTrigger).toBe(false);
        expect((await dispatch(workspace, chapterNumber)).triggered).toBe(false);
      }
      expect(invoke).not.toHaveBeenCalled();
    } finally {
      await kernel.stop();
    }
  });

  it('counts four flat summaries despite trivial motion and recognizes real movement', () => {
    const evaluate = (summaries: string[]) => evaluateDispatchTriggers({
      workspace: workspaceFor('hot_blooded', summaries), compactionTriggered: false,
    });
    const flat = ['他离开驿站。', '两人出门核对账册。', '他们改变了报修顺序。', '他们离开柜台，决定再试。'];
    expect(evaluate(flat).reasons).toEqual(['pacing_flat']);
    expect(evaluate([...flat.slice(0, 3), '他们缔约，渡船的所有权就此改写。']).shouldTrigger).toBe(false);
  });
});
