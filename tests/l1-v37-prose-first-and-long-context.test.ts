import { afterEach, describe, expect, it, vi } from 'vitest';
import { MIN_CHAPTERS_FOR_VOLUME_TRANSITION } from '@novel-harness/crew';
import type { ModelInvocationRequest } from '@novel-harness/kernel';
import type { CodexEntry, StoryWorkspaceSnapshot } from '@novel-harness/contracts';
import { createNovelHarnessServer } from '../apps/server/src/index.js';
import { resolveWriterContextBudgetTokens } from '../packages/crew/src/harness/contextAssembler.js';

const seed = '  小城守夜人捡到一把只能倒着走的钟。\n我要一段轻松悬疑。  ';
const preference = '  让她自己决定要不要交出钟，别替她做决定。  ';
const cover = {
  bookTitle: '钟走反了',
  epigraph: '扉页专属：谁把星期三翻了个面？',
  worldStage: '轻松悬疑',
};
const ch1Body = '何英拆下旧钟的背盖，发现指针倒转时桥下的水也跟着往上走。她把钟藏进风衣，决定暂时瞒住来收钟的人。'.repeat(12);
const ch1Markdown = `# 第1章 桥下有钟\n\n${ch1Body}`;
const emergentSoul = '何英守夜时捡到一把倒走的钟。她从桥下逆流的河水察觉钟能改变水势，决定瞒住上门收钟的人。叙事跟着何英的观察走。';

async function openHarness(lookAheadEnabled: boolean) {
  vi.stubEnv('NOVEL_HARNESS_REFERENCE_ONLINE', '0');
  vi.stubEnv('NOVEL_HARNESS_RECENT_PROSE_MODE', 'recent_full');
  vi.stubEnv('NOVEL_HARNESS_ORIGINAL_CALIBRATION', '');
  vi.stubEnv('NOVEL_HARNESS_WRITER_CONTEXT_BUDGET_TOKENS', '');
  const server = await createNovelHarnessServer({ listen: false, dbPath: ':memory:' });
  const { router, ctx: { storyCrew } } = server.kernel;
  router.applyGlobalProvider('agent_bridge', 'gpt-6.2-sol');
  router.updateConfig({ lookAheadEnabled });
  const invoke = vi.fn(async (req: ModelInvocationRequest) => {
    switch (req.pluginId) {
      case 'crew.empathy-intake.start':
        return { text: JSON.stringify({
          readyToCommit: false,
          step: {
            stepIndex: 1,
            questions: [{ id: 'opening', kind: 'text', prompt: '有想看的开场吗？' }],
          },
        }) };
      case 'crew.empathy-intake.commit':
        return { text: JSON.stringify(cover) };
      case 'harness.direct-stream-writer':
        return { text: req.dynamicUserPrompt.includes('# 第1章') ? ch1Markdown : `# 第2章 沿河\n\n${ch1Body}` };
      case 'harness.async-scribe.extract':
        return { text: JSON.stringify({
          chapterSummary: '何英发现桥下的水倒流，把旧钟藏进风衣。',
          emergentSoulMd: req.dynamicUserPrompt.includes('完稿的第 1 章') ? emergentSoul : '后续提取不能覆盖已有书魂。',
          codexUpserts: [{ category: 'character', title: '何英', summary: '守夜人，藏起了旧钟。', alwaysActive: true }],
          wovenReaderNoteIds: [],
          cliffhangerHook: '还有人在找钟。',
        }) };
      case 'harness.adaptive-dispatcher':
        return { text: '何英可以继续按自己的判断追查那把钟。' };
      default:
        throw new Error(`Unexpected model invocation ${req.pluginId}`);
    }
  });
  router.setCustomInvoker(invoke);
  return { server, router, storyCrew, invoke };
}

function holdChapter1(router: Awaited<ReturnType<typeof openHarness>>['router'], rawSuffix = '') {
  const release = Promise.withResolvers<void>();
  const writerReady = Promise.withResolvers<AbortSignal>();
  const invoke = router.invokeStream.bind(router);
  const stream = vi.spyOn(router, 'invokeStream').mockImplementationOnce(async (req, callbacks) => {
    callbacks?.onToken?.(ch1Markdown.slice(0, 50));
    writerReady.resolve(req.signal!);
    await release.promise;
    const result = await invoke(req);
    callbacks?.onToken?.(result.text.slice(50) + rawSuffix);
    return result;
  });
  return { release, writerReady, stream };
}

const openingWrites = (stream: ReturnType<typeof holdChapter1>['stream']) =>
  stream.mock.calls.filter(([req]) => req.dynamicUserPrompt.includes('# 第1章'));

async function commitOverApi(server: Awaited<ReturnType<typeof openHarness>>['server']) {
  const start = await server.dispatch('POST', '/api/intake/start', { query: seed });
  expect(start.status).toBe(200);
  const result = await server.dispatch('POST', '/api/intake/commit', {
    sessionId: start.data.session.id,
    skipAll: true,
    choices: [{ stepIndex: 1, answers: [{ questionId: 'opening', kind: 'text', textValue: preference }] }],
  });
  expect(result.status).toBe(201);
  return result.data;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe('V3.7 prose-first opening', () => {
  it('saves a cover and verbatim reader intent, then crystallizes the soul once from actual prose', async () => {
    const { server, storyCrew, invoke } = await openHarness(false);
    try {
      const { project, detail } = await commitOverApi(server);
      expect(detail.chapters).toEqual([]);
      expect(detail.activeSnapshot.workspace).toBeUndefined();
      expect(project.epigraph).toBe(cover.epigraph);
      const { workspace } = await storyCrew.getBranchWorkspace(project.id);
      expect(workspace).toMatchObject({
        soulMd: '', creativeBrief: '', codex: [], soulEmergentFromProse: false,
        readerIntent: { sourceQuery: seed, hasExplicitSkip: true },
      });
      expect(workspace.referenceBundle?.items).toEqual([]);
      expect(workspace.readerIntent?.confirmedPreferences[0]).toContain(preference);
      const ch1 = await storyCrew.produceNextChapterStream(project.id, { awaitColdPath: true });
      const writer = invoke.mock.calls.find(([req]) => req.pluginId === 'harness.direct-stream-writer')![0];
      expect(writer.stablePrefixPrompt).toContain(seed);
      expect(writer.stablePrefixPrompt).toContain(preference);
      expect(writer.stablePrefixPrompt).not.toMatch(/01_soul\.md|创作简报/);
      expect(writer.stablePrefixPrompt + writer.dynamicUserPrompt).not.toContain(cover.epigraph);
      expect(ch1.worldSnapshot.workspace).toMatchObject({
        soulMd: emergentSoul, soulEmergentFromProse: true, codex: [{ title: '何英' }],
      });
      const ch2 = await storyCrew.produceNextChapterStream(project.id, { awaitColdPath: true });
      expect(ch2.worldSnapshot.workspace?.soulMd).toBe(emergentSoul);
      const scribeCalls = invoke.mock.calls.map(([req]) => req).filter((req) => req.role === 'async_scribe');
      expect(scribeCalls[0].dynamicUserPrompt).toContain(ch1Body);
      const prompt = scribeCalls[0].stablePrefixPrompt;
      const soulInstruction = prompt.split('emergentSoulMd')[1]?.split('\n')[0];
      expect(soulInstruction).toMatch(/人物关系.*性格底色.*世界规则.*氛围基调.*核心矛盾.*悬念/);
      expect(soulInstruction).not.toMatch(/叙事口吻|句式|短句|口癖|器物偏好/);
      expect(scribeCalls[1].stablePrefixPrompt).not.toContain('emergentSoulMd');
    } finally {
      await server.close();
    }
  });

  it('keeps ordinary chapter extraction grounded in prose and discards model-issued archive status', async () => {
    const { server, storyCrew, invoke } = await openHarness(false);
    try {
      const { project } = await commitOverApi(server);
      const { worldSnapshot } = await storyCrew.produceNextChapterStream(project.id, { awaitColdPath: true });
      const chapterContent = '前夜，何英请船夫找回钥匙。船夫当夜交还钥匙，钟的来历仍无人知道。';
      invoke.mockResolvedValueOnce({ text: JSON.stringify({
        chapterSummary: chapterContent,
        codexUpserts: [
          { category: 'thread_anchor', title: '寻回钥匙', summary: '船夫交还了钥匙。', status: 'resolved' },
          { category: 'thread_anchor', title: '钟的来历', summary: '来历仍无人知道。', status: 'archived' },
        ],
        volumeTransition: { shouldTransition: false },
      }) });
      const result = await server.kernel.ctx.asyncScribe.extractChapterMemory({
        workspace: worldSnapshot.workspace!, chapterNumber: 2, chapterTitle: '沿河', chapterContent,
      });
      const request = invoke.mock.lastCall![0];
      expect(request.pluginId).toBe('harness.async-scribe.extract');
      expect(request.dynamicUserPrompt).toContain(chapterContent);
      expect(request.dynamicUserPrompt).toContain('"status": "active | resolved | deceased"');
      const timelineInstruction = request.stablePrefixPrompt.split('chapterSummary')[1].split('chapterKeyQuotes')[0];
      const codexDiscipline = request.stablePrefixPrompt.split('codexUpserts')[1].split('\n')[1];
      expect(timelineInstruction).toMatch(/当夜.*前夜.*谁下令.*谁行动/);
      expect(codexDiscipline).toContain('指令与动作归属');
      for (const instruction of [timelineInstruction, codexDiscipline]) {
        expect(instruction).toMatch(/时间点.*resolved.*正文明示.*未完结.*不得.*resolved/);
        expect(instruction).not.toMatch(/archived|归档/);
      }
      expect(result.volumeTransitionTriggered).toBe(false);
      expect(result.workspace.recentSummaries.at(-1)?.summary).toBe(chapterContent);
      expect(result.workspace.codex).toEqual(expect.arrayContaining([
        expect.objectContaining({ title: '寻回钥匙', status: 'resolved' }),
        expect.objectContaining({ title: '钟的来历', status: 'active' }),
      ]));
    } finally {
      await server.close();
    }
  });

  it('continues a legacy SQLite workspace with its stored prompt and Root-only notes', async () => {
    const { server, storyCrew, invoke } = await openHarness(false);
    try {
      const { project } = await storyCrew.commitEmpathyIntake({ queryFallback: seed });
      const legacyWorkspace: StoryWorkspaceSnapshot = {
        version: 3,
        soulMd: '从旧版本保留的书魂。',
        creativeBrief: '从旧版本保留的创作简报。',
        codex: [],
        volumeMilestonesMd: '',
        recentSummaries: [],
        whisperMd: '',
        pendingReaderNotes: [],
      };
      server.kernel.canon.saveWorkspaceOverride(project.id, project.activeBranchId, legacyWorkspace);
      const chapter = await storyCrew.produceNextChapterStream(project.id, { awaitColdPath: true });
      const writer = invoke.mock.calls.find(([req]) => req.role === 'prose_renderer')![0];
      expect(writer.stablePrefixPrompt).toContain('【本书手记 · 01_soul.md】');
      expect(writer.stablePrefixPrompt).toContain(legacyWorkspace.soulMd);
      expect(writer.stablePrefixPrompt).toContain(legacyWorkspace.creativeBrief);
      expect(writer.stablePrefixPrompt).not.toContain('读者灵感与偏好');
      expect(chapter.worldSnapshot.workspace?.soulMd).toBe(legacyWorkspace.soulMd);
      expect(chapter.worldSnapshot.workspace?.soulEmergentFromProse).toBeUndefined();
      expect(storyCrew.getProjectDetailForPresentation(project.id).chapters[0].worldSnapshot.workspace)
        .toBeUndefined();
    } finally {
      await server.close();
    }
  });

  it('passes a confirmed fan-fiction choice to the writer', async () => {
    const { server, storyCrew, router, invoke } = await openHarness(false);
    try {
      const sourceQuery = '想读《渡口旧钟》的故事';
      router.applyGlobalProvider('standin');
      const { session } = await storyCrew.startEmpathyIntake(sourceQuery);
      const question = session.steps[0].questions?.find((item) => item.targetDimension === '参考用法');
      const fanfic = question?.options.find((item) => item.label === '同人续写');
      expect(fanfic).toBeDefined();
      router.applyGlobalProvider('agent_bridge', 'gpt-6.2-sol');
      const { project } = await storyCrew.commitEmpathyIntake({
        sessionId: session.id,
        choices: [{
          stepIndex: 1,
          answers: [{ questionId: question!.id, kind: 'single', selectedOptionId: fanfic!.id }],
        }],
      });
      await storyCrew.produceNextChapterStream(project.id, { awaitColdPath: true });
      const writer = invoke.mock.calls.find(([req]) => req.role === 'prose_renderer')![0];
      expect(writer.stablePrefixPrompt).toContain(sourceQuery);
      expect(writer.stablePrefixPrompt).toContain('同人续写');
      expect(writer.stablePrefixPrompt).not.toContain('原创故事');
    } finally {
      await server.close();
    }
  });

  it('honors an intentionally empty manual soul and derives a stand-in soul from the chapter', async () => {
    const { server, storyCrew, router } = await openHarness(false);
    try {
      router.applyGlobalProvider('standin');
      const { project } = await storyCrew.commitEmpathyIntake({ queryFallback: '桥下有钟' });
      const { workspace } = await storyCrew.getBranchWorkspace(project.id);
      const { asyncScribe } = server.kernel.ctx;
      const chapter = { chapterNumber: 1, chapterTitle: '桥下有钟', chapterContent: ch1Body };
      const standIn = await asyncScribe.extractChapterMemory({ ...chapter, workspace });
      expect(standIn.workspace.soulEmergentFromProse).toBe(true);
      expect(ch1Body.startsWith(standIn.workspace.soulMd)).toBe(true);
      expect(standIn.workspace.soulMd.length).toBeGreaterThanOrEqual(120);

      const historical = await asyncScribe.extractChapterMemory({ ...chapter, workspace, historicalBackfill: true });
      expect(historical.workspace.soulMd).toBe('');
      await storyCrew.updateBranchWorkspace({ projectId: project.id, patch: { soulMd: '手写书魂' } });
      await storyCrew.updateBranchWorkspace({ projectId: project.id, patch: { soulMd: '' } });
      const manual = await storyCrew.produceNextChapterStream(project.id, { awaitColdPath: true });
      expect(manual.worldSnapshot.workspace).toMatchObject({
        soulMd: '', soulEmergentFromProse: false, manualEditedFields: ['soulMd'],
      });
    } finally {
      await server.close();
    }
  });
});

describe('V3.7 active cover pre-stream', () => {
  it.each(['running', 'completed'] as const)('claims a %s pre-stream without a second writer invocation', async (state) => {
    const { server, storyCrew, router } = await openHarness(true);
    const { release, writerReady, stream } = holdChapter1(router, state === 'completed' ? '\n\n' : '');
    try {
      const { project, detail } = await storyCrew.commitEmpathyIntake({ queryFallback: seed });
      await writerReady.promise;
      expect(detail.chapters).toHaveLength(0);
      if (state === 'completed') {
        release.resolve();
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(storyCrew.getProjectDetailForPresentation(project.id).chapters).toHaveLength(0);
      }
      const chunks: string[] = [];
      const claim = storyCrew.produceNextChapterStream(project.id, {
        callbacks: { onToken: (chunk) => chunks.push(chunk) },
        awaitColdPath: true,
      });
      await vi.waitFor(() =>
        expect(chunks.join('')).toBe(state === 'running' ? ch1Markdown.slice(0, 50) : ch1Markdown));
      if (state === 'running') {
        await expect(storyCrew.produceNextChapterStream(project.id)).rejects.toThrow('第一章正在生成');
        release.resolve();
      }
      const chapter = await claim;
      expect(chunks.join('')).toBe(ch1Markdown);
      expect(chapter.worldSnapshot.workspace?.soulMd).toBe(emergentSoul);
      expect(openingWrites(stream)).toHaveLength(1);
      expect(storyCrew.getProjectDetailForPresentation(project.id).chapters).toHaveLength(1);
    } finally {
      await server.close();
      release.resolve();
    }
  });

  it.each(['workspace', 'reader-note', 'config', 'delete', 'batch-delete', 'dispose'] as const)(
    'aborts an unclaimed pre-stream on %s',
    async (invalidation) => {
      const { server, storyCrew, router } = await openHarness(true);
      const { release, writerReady, stream } = holdChapter1(router);
      let closed = false;
      try {
        const { project } = await storyCrew.commitEmpathyIntake({ queryFallback: seed });
        const signal = await writerReady.promise;
        expect(signal.aborted).toBe(false);
        if (invalidation === 'workspace') {
          await storyCrew.updateBranchWorkspace({ projectId: project.id, patch: { soulMd: '作者手记。' } });
        } else if (invalidation === 'reader-note') {
          await storyCrew.submitReaderNote({ projectId: project.id, note: '让她留着那把钟。' });
        } else if (invalidation === 'config') {
          router.applyGlobalProvider('agent_bridge', 'gpt-6.2-sol-alt');
        } else if (invalidation === 'delete' || invalidation === 'batch-delete') {
          const result = invalidation === 'delete'
            ? await server.dispatch('DELETE', `/api/projects/${project.id}`)
            : await server.dispatch('POST', '/api/projects/batch-delete', { projectIds: [project.id] });
          expect(result.status).toBe(200);
          expect(server.kernel.canon.getProject(project.id)).toBeNull();
        } else {
          await server.close();
          closed = true;
        }
        expect(signal.aborted).toBe(true);
        if (invalidation === 'workspace' || invalidation === 'reader-note' || invalidation === 'config') {
          const chapter = await storyCrew.produceNextChapterStream(project.id, { awaitColdPath: true });
          expect(chapter.chapterNumber).toBe(1);
          expect(openingWrites(stream)).toHaveLength(2);
          if (invalidation === 'workspace') expect(chapter.worldSnapshot.workspace?.soulMd).toBe('作者手记。');
        }
        release.resolve();
      } finally {
        if (!closed) await server.close();
        release.resolve();
      }
    },
  );

  it('evicts the oldest unclaimed draft when a ninth cover is created', async () => {
    const { server, storyCrew, router } = await openHarness(true);
    const { release, writerReady, stream } = holdChapter1(router);
    try {
      const oldest = await storyCrew.commitEmpathyIntake({ queryFallback: '第一张封面' });
      const signal = await writerReady.promise;
      await Promise.all(Array.from({ length: 7 }, (_, index) =>
        storyCrew.commitEmpathyIntake({ queryFallback: `封面 ${index + 2}` })));
      expect(signal.aborted).toBe(false);
      const newest = await storyCrew.commitEmpathyIntake({ queryFallback: '第九张封面' });
      expect(signal.aborted).toBe(true);
      expect(storyCrew.getProjectDetailForPresentation(oldest.project.id).chapters).toHaveLength(0);
      await storyCrew.produceNextChapterStream(newest.project.id, { awaitColdPath: true });
      expect(openingWrites(stream)).toHaveLength(9);
    } finally {
      await server.close();
      release.resolve();
    }
  });

  it('expires abandoned completed drafts while an attached stream can keep writing', async () => {
    const { server, storyCrew, router } = await openHarness(true);
    const { release, writerReady, stream } = holdChapter1(router);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const first = await storyCrew.commitEmpathyIntake({ queryFallback: seed });
      const liveSignal = await writerReady.promise;
      const observed = Promise.withResolvers<void>();
      const claim = storyCrew.produceNextChapterStream(first.project.id, {
        callbacks: { onToken: () => observed.resolve() },
      });
      await observed.promise;

      const abandoned = await storyCrew.commitEmpathyIntake({ queryFallback: '搁置的封面' });
      await new Promise<void>((resolve) => setImmediate(resolve));
      const abandonedSignal = openingWrites(stream)[1][0].signal;
      expect(abandonedSignal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(15 * 60_000);
      expect(abandonedSignal?.aborted).toBe(true);
      expect(liveSignal.aborted).toBe(false);
      expect(storyCrew.getProjectDetailForPresentation(abandoned.project.id).chapters).toHaveLength(0);

      release.resolve();
      await claim;
      await storyCrew.produceNextChapterStream(abandoned.project.id, { awaitColdPath: true });
      expect(openingWrites(stream)).toHaveLength(3);
    } finally {
      await server.close();
      release.resolve();
    }
  });

  it('drops a failed unclaimed pre-stream and writes the chapter when requested', async () => {
    const { server, storyCrew, router } = await openHarness(true);
    try {
      const stream = vi.spyOn(router, 'invokeStream').mockRejectedValueOnce(new Error('Temporary interruption'));
      const { project } = await storyCrew.commitEmpathyIntake({ queryFallback: seed });
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(storyCrew.getProjectDetailForPresentation(project.id).chapters).toEqual([]);
      const onToken = vi.fn();
      const chapter = await storyCrew.produceNextChapterStream(project.id, {
        callbacks: { onToken }, awaitColdPath: true,
      });
      expect(chapter.content).toBe(ch1Body);
      expect(onToken).toHaveBeenCalledExactlyOnceWith(ch1Markdown);
      expect(openingWrites(stream)).toHaveLength(2);
    } finally {
      await server.close();
    }
  });

  it('detaches and aborts a live claim even if the provider is slow to stop', async () => {
    const { server, storyCrew, router } = await openHarness(true);
    const { release, writerReady, stream } = holdChapter1(router);
    try {
      const { project } = await storyCrew.commitEmpathyIntake({ queryFallback: seed });
      const backgroundSignal = await writerReady.promise;
      const readerController = new AbortController();
      const onToken = vi.fn();
      const claim = storyCrew.produceNextChapterStream(project.id, {
        callbacks: { onToken }, signal: readerController.signal,
      });
      await vi.waitFor(() => expect(onToken).toHaveBeenCalledWith(ch1Markdown.slice(0, 50)));
      readerController.abort();
      await expect(claim).rejects.toHaveProperty('name', 'AbortError');
      expect(backgroundSignal.aborted).toBe(true);
      expect(storyCrew.getProjectDetailForPresentation(project.id).chapters).toHaveLength(0);
      release.resolve();
      await storyCrew.produceNextChapterStream(project.id, { awaitColdPath: true });
      expect(onToken).toHaveBeenCalledTimes(1);
      expect(openingWrites(stream)).toHaveLength(2);
    } finally {
      await server.close();
      release.resolve();
    }
  });
});

describe('V3.7 adaptive long context', () => {
  it('keeps Root Notebook summary overrides beside the full chapter', async () => {
    const { server, storyCrew, invoke } = await openHarness(false);
    try {
      const { project } = await storyCrew.commitEmpathyIntake({ queryFallback: seed });
      await storyCrew.produceNextChapterStream(project.id, { awaitColdPath: true });
      const correction = '何英把钟留在桥洞，风衣里只有背盖。';
      await storyCrew.updateBranchWorkspace({
        projectId: project.id,
        patch: { recentSummaries: [{ chapterNumber: 1, summary: correction }] },
      });
      await storyCrew.produceNextChapterStream(project.id, { awaitColdPath: true });
      const writer = invoke.mock.calls.filter(([req]) => req.role === 'prose_renderer').at(-1)![0];
      expect(writer.dynamicUserPrompt).toContain(ch1Body);
      expect(writer.dynamicUserPrompt).toContain(`[作者修订] 第1章《第1章 桥下有钟》：${correction}`);
    } finally {
      await server.close();
    }
  });

  it('keeps recent prose and corrections within a 16K budget when milestone history exceeds 18K chars', async () => {
    const { server } = await openHarness(false);
    try {
      const milestone = '渡船按约定留给船夫，当夜起旧桥停止通行。';
      const volumeMilestonesMd = Array.from({ length: 100 }, (_, index) =>
        `卷志 ${index + 1}：${milestone.repeat(10)}正文结束 ${index + 1}。`).join('\n\n');
      expect(volumeMilestonesMd.length).toBeGreaterThan(18_000);
      const workspace: StoryWorkspaceSnapshot = {
        version: 3, soulMd: emergentSoul, codex: [], volumeMilestonesMd, whisperMd: '', pendingReaderNotes: [],
        recentSummaries: [
          { chapterNumber: 1, title: '船夫', summary: '船夫事先见过那口钟。' },
          { chapterNumber: 2, title: '过桥', summary: '钥匙留给船夫。', manuallyEdited: true },
        ],
      };
      const recentChapters = [2, 3].map((chapterNumber) => ({
        chapterNumber, title: `守桥 ${chapterNumber}`, content: ch1Body.repeat(6),
      }));
      const { contextAssembler } = server.kernel.ctx;
      const result = contextAssembler.assemble({
        bookTitle: cover.bookTitle, nextChapterNumber: 4, workspace, recentProseTail: '',
        recentChapters, modelName: 'local/tiny', providerType: 'codex_cli',
      });
      const timeline = result.slices.find(({ slot }) => slot === 'timeline_memory')!.content;
      const prose = result.slices.find(({ slot }) => slot === 'recent_prose')!.content;
      const inputChars = Math.floor((16384 - 4400 - 1024) * 1.4);
      expect(timeline.length).toBeLessThanOrEqual(Math.floor(inputChars * 0.3));
      expect(result.stablePrefixPrompt.length + result.dynamicUserPrompt.length).toBeLessThanOrEqual(inputChars);
      expect(timeline).toContain(`卷志 100：${milestone.repeat(10)}正文结束 100。`);
      expect(timeline).not.toContain('卷志 1：');
      expect(timeline).toContain('船夫事先见过那口钟。');
      expect(timeline).toContain('[作者修订] 第2章《过桥》：钥匙留给船夫。');
      expect(prose).toContain('<<< 第2章原文开始');
      expect(prose).toContain('<<< 第3章原文开始');
      expect(workspace.volumeMilestonesMd).toBe(volumeMilestonesMd);
    } finally {
      await server.close();
    }
  });

  it('ignores a model-requested volume change at chapter three and keeps all three chapters in the next prompt', async () => {
    const { server, storyCrew, invoke } = await openHarness(false);
    try {
      const respond = invoke.getMockImplementation()!;
      invoke.mockImplementation(async (request) => {
        const response = await respond(request);
        if (request.pluginId === 'harness.async-scribe.extract' && request.dynamicUserPrompt.includes('完稿的第 3 章')) {
          return { text: JSON.stringify({
            ...JSON.parse(response.text),
            volumeTransition: { shouldTransition: true, isMajorStageJump: true },
          }) };
        }
        return response;
      });
      const { project } = await storyCrew.commitEmpathyIntake({ queryFallback: seed });
      const writeChapter = () => storyCrew.produceNextChapterStream(project.id, { awaitColdPath: true });
      await writeChapter();
      await writeChapter();
      const third = await writeChapter();
      expect(third.scribeState?.status).toBe('completed');
      expect(third.volumeTransitionTriggered).toBe(false);
      expect(third.compactionTriggered).toBe(false);
      const workspace = third.worldSnapshot.workspace!;
      expect(workspace.pendingCompaction).toBeUndefined();
      expect(workspace.archivedVolumes ?? []).toEqual([]);
      expect(workspace.lastVolumeTransitionChapter).toBeUndefined();
      expect(workspace.recentProseWindowChapters).toBeUndefined();
      expect(workspace.recentSummaries.map(s => s.chapterNumber)).toEqual([1, 2, 3]);
      await writeChapter();
      const writer = invoke.mock.calls.filter(([req]) => req.role === 'prose_renderer').at(-1)![0];
      for (const number of [1, 2, 3]) {
        expect(writer.dynamicUserPrompt).toContain(`<<< 第${number}章原文开始`);
      }
    } finally {
      await server.close();
    }
  });

  it('requires eight new chapters after a transition that kept the previous summaries', async () => {
    const { server, storyCrew, invoke } = await openHarness(false);
    try {
      const respond = invoke.getMockImplementation()!;
      invoke.mockImplementation(async (request) => {
        const response = await respond(request);
        if (request.pluginId !== 'harness.async-scribe.extract') return response;
        return { text: JSON.stringify({
          ...JSON.parse(response.text),
          volumeTransition: { shouldTransition: true, isMajorStageJump: true, compactPreviousChapters: false },
        }) };
      });
      const { project } = await storyCrew.commitEmpathyIntake({ queryFallback: seed });
      for (let n = 1; n <= 16; n++) {
        const chapter = await storyCrew.produceNextChapterStream(project.id, { awaitColdPath: true });
        const workspace = chapter.worldSnapshot.workspace!;
        expect(chapter.volumeTransitionTriggered).toBe(n === 8 || n === 16);
        expect(chapter.compactionTriggered).toBe(false);
        expect(workspace.recentSummaries).toHaveLength(n);
        if (n >= 8) expect(workspace.lastVolumeTransitionChapter).toBe(n === 16 ? 16 : 8);
      }
    } finally {
      await server.close();
    }
  });

  it('keeps archived chapters eligible for full prose when Scribe compacts without narrowing', async () => {
    const { server, storyCrew, invoke } = await openHarness(false);
    try {
      const respond = invoke.getMockImplementation()!;
      invoke.mockImplementation(async (request) => {
        if (request.pluginId === 'harness.async-scribe.compact') {
          return { text: JSON.stringify({ milestone: '何英守住旧桥，保留了沿河调查倒走旧钟的机会，也让船夫平安过了河。' }) };
        }
        const response = await respond(request);
        if (request.pluginId === 'harness.async-scribe.extract' && request.dynamicUserPrompt.includes('完稿的第 8 章')) {
          const payload = JSON.parse(response.text);
          payload.volumeTransition = { shouldTransition: true, compactPreviousChapters: true, narrowProseWindow: false };
          return { text: JSON.stringify(payload) };
        }
        return response;
      });
      const { project } = await storyCrew.commitEmpathyIntake({ queryFallback: seed });
      const writeChapter = () => storyCrew.produceNextChapterStream(project.id, { awaitColdPath: true });
      for (let n = 1; n < MIN_CHAPTERS_FOR_VOLUME_TRANSITION; n++) {
        await writeChapter();
      }
      const transition = await writeChapter();
      expect(transition.compactionTriggered).toBe(true);
      expect(transition.worldSnapshot.workspace?.archivedVolumes?.[0]).toMatchObject({ fromChapter: 1, toChapter: 7 });
      expect(transition.worldSnapshot.workspace?.recentProseWindowChapters).toBeUndefined();
      await writeChapter();
      const writer = invoke.mock.calls.filter(([req]) => req.role === 'prose_renderer').at(-1)![0];
      for (let number = 1; number <= 8; number++) {
        expect(writer.dynamicUserPrompt).toContain(`<<< 第${number}章原文开始`);
      }
    } finally {
      await server.close();
    }
  });

  it('uses the conservative window for unrecognized explicit local models', () => {
    vi.stubEnv('NOVEL_HARNESS_WRITER_CONTEXT_BUDGET_TOKENS', undefined);
    for (const provider of ['codex_cli', 'antigravity_local', 'dsh_sdk'] as const) {
      expect(resolveWriterContextBudgetTokens('local/tiny', provider)).toBe(16384);
      expect(resolveWriterContextBudgetTokens('local/gpt-6', provider)).toBe(16384);
      expect(resolveWriterContextBudgetTokens('tiny-custom', provider)).toBe(16384);
      expect(resolveWriterContextBudgetTokens(undefined, provider)).toBe(65536);
      expect(resolveWriterContextBudgetTokens('auto', provider)).toBe(65536);
      expect(resolveWriterContextBudgetTokens('gemini-4-neon', provider)).toBe(65536);
    }
    vi.stubEnv('NOVEL_HARNESS_WRITER_CONTEXT_BUDGET_TOKENS', '12000');
    expect(resolveWriterContextBudgetTokens('local/tiny', 'codex_cli')).toBe(12000);
  });

  it('checks a fresh fork head after streaming without reloading the lineage', async () => {
    const { server, storyCrew } = await openHarness(false);
    try {
      const { project } = await storyCrew.commitEmpathyIntake({ queryFallback: seed });
      const parent = await storyCrew.produceNextChapterStream(project.id, { awaitColdPath: true });
      const { branch } = await storyCrew.forkParallelUniverse({
        projectId: project.id,
        fromChapterId: parent.id,
        branchName: '另一条渡船',
        hypothesis: '何英把钟交给船夫。',
        autoProduceFirstChapter: false,
      });
      const lineage = vi.spyOn(server.kernel.canon, 'getChapterLineage');
      const child = await storyCrew.produceNextChapterStream(project.id, {
        branchId: branch.id, callbacks: { onToken: () => { lineage.mockClear(); } }, awaitColdPath: true,
      });
      expect(child.parentChapterId).toBe(parent.id);
      expect(lineage).not.toHaveBeenCalled();
    } finally {
      await server.close();
    }
  });

  it('keeps eight complete chapters, only summarizes their predecessors, and recalls distant Codex', async () => {
    const { server } = await openHarness(false);
    try {
      expect(resolveWriterContextBudgetTokens('gpt-6.2-sol')).toBe(65536);
      const chapters = Array.from({ length: 10 }, (_, i) => ({
        chapterNumber: i + 1,
        title: `钟声 ${i + 1}`,
        content: `正文起点 ${i + 1}\n${'何英听见桥洞里有水声。'.repeat(240)}\n正文终点 ${i + 1}`,
      }));
      const entry = (overrides: Partial<CodexEntry>): CodexEntry => ({
        id: 'thread', category: 'thread_anchor', title: '无人认领的借据', aliases: [],
        summary: '借据仍未被认领。', alwaysActive: false, status: 'active',
        introducedChapter: 1, lastMentionedChapter: 1, ...overrides,
      });
      const workspace: StoryWorkspaceSnapshot = {
        version: 3, soulMd: emergentSoul, whisperMd: '旧署名也许认得这口钟。', pendingReaderNotes: [],
        codex: [
          entry({}),
          entry({ id: 'archived', category: 'character', title: '白阙', aliases: ['旧署名'], status: 'archived' }),
          entry({ id: 'unmentioned', category: 'character', title: '沿河旅人', status: 'archived' }),
        ],
        volumeMilestonesMd: '早先一卷以旧桥沉没收束。',
        recentSummaries: chapters.map(({ chapterNumber, title }) => ({
          chapterNumber, title, summary: `摘要标记 ${chapterNumber}。`,
          keyQuotes: [{ chapterNumber, quote: `已核原话 ${chapterNumber}。`, matchMode: 'exact' }],
        })),
      };
      const { contextAssembler } = server.kernel.ctx;
      const assemble = (contextWindowTokens?: number) => contextAssembler.assemble({
        bookTitle: cover.bookTitle, nextChapterNumber: 11, recentProseTail: '',
        workspace, recentChapters: chapters, modelName: 'gpt-6.2-sol', contextWindowTokens,
      });
      const full = assemble();
      const prose = full.slices.find((slice) => slice.slot === 'recent_prose')!.content;
      const timeline = full.slices.find((slice) => slice.slot === 'timeline_memory')!.content;
      expect(prose.match(/章原文开始/g)).toHaveLength(8);
      for (const chapter of chapters.slice(2)) {
        expect(prose).toContain(chapter.content);
        expect(timeline).not.toContain(`摘要标记 ${chapter.chapterNumber}。`);
      }
      expect(timeline).toContain('早先一卷以旧桥沉没收束。');
      expect(timeline).toContain('摘要标记 2。');
      expect(timeline).toContain('已核原话 2。');
      expect(full.activatedCodexIds).toEqual(['archived', 'thread']);

      const reduced = assemble(10_000);
      const reducedProse = reduced.slices.find((slice) => slice.slot === 'recent_prose')!.content;
      expect(reducedProse).toContain(chapters[9].content);
      expect(reducedProse).not.toContain(chapters[2].content);
      expect(reduced.dynamicUserPrompt).toContain('已核原话 3。');

      const degraded = assemble(7_000);
      expect(degraded.dynamicUserPrompt).toContain('因上下文预算降级');
      expect(degraded.dynamicUserPrompt).toContain('摘要标记 10。');
      vi.stubEnv('NOVEL_HARNESS_RECENT_PROSE_MODE', 'legacy_tail');
      expect(assemble().dynamicUserPrompt).toContain('已核原话 10。');
    } finally {
      await server.close();
    }
  });

  it('preserves selected intake options even when a caller omits answer.kind', async () => {
    vi.stubEnv('NOVEL_HARNESS_REFERENCE_ONLINE', '0');
    const server = await createNovelHarnessServer({ listen: false, dbPath: ':memory:' });
    try {
      server.kernel.router.updateConfig({ lookAheadEnabled: false });
      const started = await server.kernel.ctx.storyCrew.startEmpathyIntake('逆天邪神 火星引力 星瞳茉莉');
      const step0 = started.session.steps[0]!;
      const refQ = step0.questions!.find((q) => q.id === 'q_1_reference')!;
      const vibeQ = step0.questions!.find((q) => q.id === 'q_1_vibe')!;
      expect(vibeQ.options.every((opt) => opt.label !== opt.excerpt)).toBe(true);

      const { project } = await server.kernel.ctx.storyCrew.commitEmpathyIntake({
        sessionId: started.session.id,
        choices: [
          {
            stepIndex: step0.stepIndex,
            answers: [
              { questionId: refQ.id, selectedOptionId: 'opt_remix' } as unknown as never,
              { questionId: vibeQ.id, selectedOptionId: 'opt_vibe_hot_blooded' } as unknown as never,
            ],
          },
        ],
      });
      const { workspace } = await server.kernel.ctx.storyCrew.getBranchWorkspace(project.id);
      const prefs = workspace.readerIntent?.confirmedPreferences.join('\n') ?? '';
      expect(prefs).toContain('原创借味');
      expect(prefs).toContain('热血玄幻升级爽文');
    } finally {
      await server.close();
    }
  });
});
