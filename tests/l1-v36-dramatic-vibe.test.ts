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

describe('V3.7 intake and cover handoff', () => {
  it('prioritizes vibe and the first scene, and distinguishes a catalog miss from a real fork', async () => {
    const kernel = await openKernel();
    try {
      const invocations = vi.spyOn(kernel.router, 'invoke');
      const clear = await kernel.ctx.empathyIntake.startIntake('想要《渡船认错人》那样的调皮故事，开场船夫抢错亲，冒牌新娘反过来抢船');
      const startPrompt = invocations.mock.calls[0]?.[0].stablePrefixPrompt;
      expect(startPrompt).toContain('第一轮只用一屏，最多三道');
      expect(startPrompt).toContain('原创借味还是同人续写');
      expect(startPrompt).toContain('查不到本身不构成歧义');
      expect(startPrompt).not.toMatch(/心理咨询师|克制雅致|照厄书/);
      expect(clear.session.hasAmbiguity).toBe(false);
      expect(clear.session.steps[0]?.questions?.map((question) => question.targetDimension))
        .toEqual(['参考用法', '题材与读感', '开篇与边界']);

      const fork = await kernel.ctx.empathyIntake.startIntake('悬疑还是修仙');
      const question = fork.session.steps[0]?.questions?.[0];
      expect(fork.session.hasAmbiguity).toBe(true);
      expect(question?.isDisambiguation).toBe(true);
      expect(question?.options.map((option) => option.excerpt)).toEqual(['悬疑', '修仙']);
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
      expect(workspace.vibeProfile).toEqual({
        preset, label, titleStyle: vibeFor(preset).titleStyle, omitEpigraph,
      });
      expect(workspace).toMatchObject({ creativeBrief: '', soulMd: '', codex: [] });
      expect(project.epigraph).toBe(omitEpigraph ? '' : MODEL_HANDOFF.epigraph);
      expect(project.prelude?.evocativeQuote).toBe(project.epigraph);
      expect(invoke).toHaveBeenCalledTimes(1);

      const prompt = invoke.mock.calls[0]?.[0].stablePrefixPrompt;
      expect(prompt).toContain('omitEpigraph: true');
      expect(prompt).not.toMatch(/openingHookGoal|soulMd|creativeBrief|initialCodex|黄金三章/);
    } finally {
      await kernel.stop();
    }
  });

  it.each([
    ['旧桥上的约定', '规则怪谈', 'noir_suspense'],
    ['命定的双强争权', '原创长篇', 'sharp_tension'],
    ['一本能吐槽的轻松故事', '原创长篇', 'playful_witty'],
    ['旧桥上的约定', '原创长篇', 'hot_blooded'],
  ] as const)('infers a cover profile from the seed or genre (%#)', async (queryFallback, worldStage, preset) => {
    const kernel = await openKernel();
    try {
      kernel.router.applyGlobalProvider('agent_bridge', 'v36-older-mock');
      kernel.router.setCustomInvoker(async () => ({ text: JSON.stringify({ ...MODEL_HANDOFF, worldStage }) }));
      const commit = () => kernel.ctx.empathyIntake.commitIntake({ queryFallback });
      const first = (await commit()).committed;
      expect(first.workspace.vibeProfile).toMatchObject({ preset, label: vibeFor(preset).label });
      expect(first.workspace.vibeProfile.openingHookGoal).toBeUndefined();
      expect((await commit()).committed.workspace.vibeProfile).toEqual(first.workspace.vibeProfile);
      expect(first.epigraph).toBe(MODEL_HANDOFF.epigraph);
      expect(first.creativeBrief).toBe('');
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
        answers: [
          { questionId: 'q_1_vibe', kind: 'single' as const, selectedOptionId: 'opt_vibe_playful_witty' },
          { questionId: 'q_1_opening', kind: 'text' as const, textValue: OPENING_GOAL },
        ],
      };
      const { detail, project } = await kernel.ctx.storyCrew.commitEmpathyIntake({ sessionId: session.id, choices: [choice] });
      const { workspace } = await kernel.ctx.storyCrew.getBranchWorkspace(project.id);
      expect(workspace.vibeProfile).toMatchObject({
        preset: 'playful_witty', omitEpigraph: true,
      });
      expect(workspace.creativeBrief).toBe('');
      expect(workspace.codex).toEqual([]);
      expect(workspace.readerIntent?.confirmedPreferences.join('\n')).toContain(OPENING_GOAL);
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

describe('Legacy prefix and V3.7 dispatcher', () => {
  it.each(PRESETS)('preserves the legacy %s prefix without adding opening rules', async (preset, label) => {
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
      const prompts = contexts.map(({ dynamicUserPrompt }) => dynamicUserPrompt);
      expect(contexts[0]?.stablePrefixPrompt).toContain(MODEL_HANDOFF.soulMd);
      expect(contexts[0]?.stablePrefixPrompt).toContain(MODEL_HANDOFF.creativeBrief);
      for (const prompt of prompts) {
        expect(prompt).not.toMatch(/黄金三章|开场目标|章末兑现/);
        expect(prompt).not.toContain(OPENING_GOAL);
      }
      const four = prompts.at(-1);
      expect(four?.split('\n\n').at(-1)).toBe('现在请顺着上文自然续写第 4 章完整正文（以 \u0060# 第4章 标题\u0060 开头）：');
    } finally {
      await kernel.stop();
    }
  });

  it.each([2, 3, 4, 8])('leaves a quiet chapter %i to the writer and expires only the auto whisper', async (chapterNumber) => {
    const kernel = await openKernel();
    try {
      const invoke = vi.spyOn(kernel.router, 'invoke');
      const workspace = workspaceFor('hot_blooded', Array(chapterNumber).fill('渡口的雾依然很浓。'));
      expect(evaluateDispatchTriggers({ workspace, compactionTriggered: false, chapterNumber }))
        .toEqual({ shouldTrigger: false, reasons: [] });
      const dispatch = () => kernel.ctx.adaptiveDispatcher.maybeUpdateWhisper({
        bookTitle: MODEL_HANDOFF.bookTitle, workspace, compactionTriggered: false,
      });
      expect(await dispatch()).toMatchObject({ triggered: false, reasons: [], telemetrySteps: [], workspace: { whisperMd: '' } });

      const manual = '留意守桥人的心事。';
      const auto = '留意渡口的动静。';
      workspace.manualEditedFields = ['whisperMd'];
      workspace.whisperMd = `${manual}\n${auto}`;
      workspace.autoWhisperMd = auto;
      const historical = {
        id: 'older', status: 'completed', source: 'auto', reason: 'pacing_flat',
        content: '先前的耳语。', completedAt: '2026-01-01T00:00:00Z',
      } as const;
      workspace.whisperArchive = [historical];
      const result = await dispatch();
      expect(invoke).not.toHaveBeenCalled();
      expect(result).toMatchObject({ triggered: false, reasons: [], telemetrySteps: [] });
      expect(result.workspace.whisperMd).toBe(manual);
      expect(result.workspace.autoWhisperMd).toBeUndefined();
      expect(result.workspace.whisperArchive).toEqual([
        expect.objectContaining({ content: auto, chapterNumber, reason: 'auto_expired' }), historical,
      ]);
    } finally {
      await kernel.stop();
    }
  });

  it.each(['reader_note', 'volume_transition'] as const)('dispatches once for %s', async (reason) => {
    const kernel = await openKernel();
    try {
      const invoke = vi.spyOn(kernel.router, 'invoke');
      const workspace = workspaceFor();
      if (reason === 'reader_note') {
        workspace.pendingReaderNotes.push({ id: 'note', status: 'active', createdAtChapter: 1, note: '想多了解守桥人。' });
      }
      const result = await kernel.ctx.adaptiveDispatcher.maybeUpdateWhisper({
        bookTitle: MODEL_HANDOFF.bookTitle, workspace, compactionTriggered: false,
        volumeTransitionTriggered: reason === 'volume_transition',
      });
      expect(result).toMatchObject({ triggered: true, reasons: [reason] });
      expect(result.workspace.autoWhisperMd).toBeTruthy();
      expect(invoke).toHaveBeenCalledTimes(1);
      const prompt = invoke.mock.calls[0][0].stablePrefixPrompt;
      expect(prompt).toContain('未来 1~3 章自然柔性融入，不必急于单章强行塞满');
      expect(prompt).toContain('具体开场、动作与场景细节由主笔决定');
    } finally {
      await kernel.stop();
    }
  });
});
