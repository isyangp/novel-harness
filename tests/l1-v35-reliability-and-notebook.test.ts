import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  getManualWhisper,
  type ChapterNode,
  type CodexEntry,
  type HarnessRuntimeConfig,
  type StoryWorkspaceSnapshot,
} from '@novel-harness/contracts';
import { getActiveRecentProseMode } from '@novel-harness/kernel';
import { createNovelHarnessServer } from '../apps/server/src/index.js';

type Server = Awaited<ReturnType<typeof createNovelHarnessServer>>;
type WorkspaceResponse = Awaited<ReturnType<Server['kernel']['ctx']['storyCrew']['getBranchWorkspace']>>;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

async function openBook(server: Server) {
  const crew = server.kernel.ctx.storyCrew;
  const { session } = await crew.startEmpathyIntake('雪夜江湖与驿站旧案');
  const { project } = await crew.commitEmpathyIntake({
    sessionId: session.id,
    choices: [{ stepIndex: 1, optionId: session.steps[0].options[0].id }],
  });
  return {
    projectId: project.id,
    branchId: project.activeBranchId,
    workspacePath: `/api/projects/${project.id}/workspace`,
  };
}

function nextChapter(head: ChapterNode): ChapterNode {
  return {
    ...structuredClone(head),
    id: randomUUID(),
    parentChapterId: head.id,
    chapterNumber: head.chapterNumber + 1,
  };
}

function codex(id: string, extra: Partial<CodexEntry> = {}): CodexEntry {
  return {
    id, category: 'character', title: id, summary: '旧简述', detail: 'OLD_CODEX_DETAIL',
    aliases: [], status: 'active', introducedChapter: 0, lastMentionedChapter: 0,
    alwaysActive: true, ...extra,
  };
}

describe('Milestone 1 model configuration and LookAhead validity', () => {
  it('inherits changed provider defaults, preserves pins, and fingerprints effective routes', async () => {
    const server = await createNovelHarnessServer({ listen: false, dbPath: ':memory:' });
    try {
      const { router } = server.kernel;
      const before = router.getConfig();
      const route = before.roleRoutes.prose_renderer;
      const provider = before.providers.find(({ id }) => id === route.providerId)!;
      router.updateConfig({
        roleRoutes: {
          async_scribe: { ...before.roleRoutes.async_scribe, model: 'pinned-scribe' },
          adaptive_dispatcher: { ...before.roleRoutes.adaptive_dispatcher, model: '' },
        },
      });
      const fingerprint = router.getLookAheadGenerationFingerprint();
      expect(fingerprint).toMatch(/^[0-9a-f]{64}$/);
      const explicit = { ...before.roleRoutes.empathy_intake, model: provider.defaultModel };
      const res = await server.dispatch<{ runtimeConfig: HarnessRuntimeConfig }>('PUT', '/api/runtime/config', {
        providers: [{ ...provider, defaultModel: 'new-provider-default' }],
        roleRoutes: { empathy_intake: explicit },
      });
      expect(res.status).toBe(200);
      expect(res.data.runtimeConfig.roleRoutes.prose_renderer.model).toBe('new-provider-default');
      expect(res.data.runtimeConfig.roleRoutes.adaptive_dispatcher.model).toBe('new-provider-default');
      expect(res.data.runtimeConfig.roleRoutes.async_scribe.model).toBe('pinned-scribe');
      expect(res.data.runtimeConfig.roleRoutes.empathy_intake.model).toBe(provider.defaultModel);
      expect(router.getLookAheadGenerationFingerprint()).not.toBe(fingerprint);
      expect(router.getLookAheadGenerationFingerprint({ recentProseMode: 'legacy_tail' }))
        .not.toBe(router.getLookAheadGenerationFingerprint());
      expect(server.kernel.canon.getRuntimeConfig()?.roleRoutes).toEqual(res.data.runtimeConfig.roleRoutes);

      router.updateConfig({ providers: [{ ...provider, enabled: false }] });
      expect(() => router.getLookAheadGenerationFingerprint()).not.toThrow();
      router.updateConfig({ roleRoutes: { prose_renderer: { ...route, providerId: 'missing' } } });
      expect(() => router.getLookAheadGenerationFingerprint()).not.toThrow();
    } finally {
      await server.close();
    }
  });

  it('preserves ready chapters on no-op and failed saves, then clears ready and producing jobs after successful changes', async () => {
    const server = await createNovelHarnessServer({ listen: false, dbPath: ':memory:' });
    try {
      const { kernel } = server;
      const { canon, lookAhead, router } = kernel;
      router.updateConfig({ lookAheadEnabled: false });
      const { projectId, branchId } = await openBook(server);
      const head = await kernel.ctx.storyCrew.produceNextChapter(projectId, branchId);
      const second = await openBook(server);
      const secondHead = await kernel.ctx.storyCrew.produceNextChapter(second.projectId, second.branchId);
      router.updateConfig({ lookAheadEnabled: true });
      const revision = canon.getBranchRevision(branchId);
      const cached = () => canon.getPreproducedChapter(projectId, branchId, head.id, revision);
      lookAhead.schedule(projectId, branchId, head.id, head.chapterNumber + 1, async () => nextChapter(head));
      await vi.waitFor(() => expect(lookAhead.getStatus(projectId, branchId).status).toBe('ready'));
      const ready = cached()!;
      expect(ready.generationFingerprint).toBe(
        router.getLookAheadGenerationFingerprint({ recentProseMode: getActiveRecentProseMode() }),
      );
      const config = router.getConfig();
      expect((await server.dispatch('PUT', '/api/runtime/config', config)).status).toBe(200);
      expect(cached()?.id).toBe(ready.id);

      const save = vi.spyOn(canon, 'saveRuntimeConfig').mockImplementationOnce(() => {
        throw new Error('simulated persistence failure');
      });
      expect((await server.dispatch('PUT', '/api/runtime/config', { aiBlacklistStrictness: 'strict' })).status)
        .toBe(500);
      expect(router.getConfig()).toEqual(config);
      expect(lookAhead.getStatus(projectId, branchId).readyChapterId).toBe(ready.id);
      save.mockImplementationOnce(() => { throw new Error('simulated persistence failure'); });
      expect((await server.dispatch('POST', '/api/runtime/switch-provider', { providerId: 'deepseek' })).status)
        .toBe(500);
      expect(cached()?.id).toBe(ready.id);
      save.mockRestore();

      const slow = deferred<ChapterNode>();
      const started = deferred<AbortSignal>();
      lookAhead.schedule(second.projectId, second.branchId, secondHead.id, secondHead.chapterNumber + 1, ({ signal }) => {
        started.resolve(signal);
        return slow.promise;
      });
      const signal = await started.promise;
      const switched = await server.dispatch('POST', '/api/runtime/switch-provider', {
        providerId: 'deepseek', model: 'switch-regression-model',
      });
      expect(switched.status).toBe(200);
      expect(signal.aborted).toBe(true);
      expect(cached()).toBeNull();
      expect(lookAhead.getStatus(projectId, branchId).status).toBe('idle');
      slow.resolve(nextChapter(secondHead));
      await Promise.resolve();
      expect(canon.getPreproducedChapter(second.projectId, second.branchId, secondHead.id,
        canon.getBranchRevision(second.branchId))).toBeNull();

      lookAhead.schedule(projectId, branchId, head.id, head.chapterNumber + 1, async () => nextChapter(head));
      await vi.waitFor(() => expect(lookAhead.getStatus(projectId, branchId).status).toBe('ready'));
      expect((await server.dispatch('PUT', '/api/runtime/config', { lookAheadEnabled: false })).status).toBe(200);
      expect(cached()).toBeNull();
    } finally {
      await server.close();
    }
  });

  it('rejects legacy and late mismatched cache rows through the kernel resolver', async () => {
    const server = await createNovelHarnessServer({ listen: false, dbPath: ':memory:' });
    try {
      const { kernel } = server;
      const { canon, lookAhead, router } = kernel;
      router.updateConfig({ lookAheadEnabled: false });
      const { projectId, branchId } = await openBook(server);
      const head = await kernel.ctx.storyCrew.produceNextChapter(projectId, branchId);
      router.updateConfig({ lookAheadEnabled: true });
      const revision = canon.getBranchRevision(branchId);
      const legacy = nextChapter(head);
      canon.savePreproducedChapter(projectId, branchId, head.id, revision, legacy);
      expect(lookAhead.claimReadyChapter(projectId, branchId, head.id)).toBeNull();
      canon.clearPreproducedChapters(branchId);

      const pending = deferred<ChapterNode>();
      lookAhead.schedule(projectId, branchId, head.id, legacy.chapterNumber, () => pending.promise);
      expect(lookAhead.getStatus(projectId, branchId).status).toBe('producing');
      router.updateConfig({ activeProfile: 'literary-polish' });
      pending.resolve(nextChapter(head));
      await Promise.resolve();
      expect(lookAhead.getStatus(projectId, branchId).status).toBe('idle');
      expect(canon.getPreproducedChapter(projectId, branchId, head.id, revision)).toBeNull();
    } finally {
      await server.close();
    }
  });
});

describe('Milestone 1 author notebook and canonical workspace', () => {
  it('advances revisions for both chapter append and cold-path publication and guards notebook merges', async () => {
    const server = await createNovelHarnessServer({ listen: false, dbPath: ':memory:' });
    const release = deferred<void>();
    try {
      const { kernel } = server;
      const { canon, ctx, router } = kernel;
      router.updateConfig({ lookAheadEnabled: false });
      const { projectId, branchId, workspacePath } = await openBook(server);
      await ctx.storyCrew.updateBranchWorkspace({ projectId, patch: { codex: [codex('author-entry')] } });
      const initial = await server.dispatch<WorkspaceResponse>('GET', workspacePath);
      expect(initial.status).toBe(200);
      expect(initial.data.branchId).toBe(branchId);
      expect(initial.data.revision).toBe(canon.getBranchRevision(branchId));

      const originalScribe = ctx.asyncScribe.extractChapterMemory.bind(ctx.asyncScribe);
      vi.spyOn(ctx.asyncScribe, 'extractChapterMemory').mockImplementationOnce(async (params) => {
        await release.promise;
        const result = await originalScribe(params);
        result.workspace.codex.push(codex('new-scribe-entry'));
        return result;
      });
      await ctx.storyCrew.produceNextChapterStream(projectId);
      const afterAppend = canon.getBranchRevision(branchId);
      expect(afterAppend).toBeGreaterThan(initial.data.revision);
      release.resolve();
      await ctx.storyCrew.waitForColdPath(projectId, branchId);
      const afterCold = canon.getBranchRevision(branchId);
      expect(afterCold).toBeGreaterThan(afterAppend);

      const patch = {
        soulMd: '保留读者已经看到的故事走向。',
        codex: [{ id: initial.data.workspace.codex[0].id, summary: '作者的角色修订' }],
      };
      const stale = await server.dispatch<WorkspaceResponse & { code: string }>('PUT', workspacePath, {
        branchId, baseRevision: afterAppend, patch,
      });
      expect(stale.status).toBe(409);
      expect(stale.data).toMatchObject({ code: 'REVISION_CONFLICT', branchId, revision: afterCold });
      expect(stale.data.workspace.recentSummaries.map((summary) => summary.chapterNumber)).toContain(1);
      expect(stale.data.workspace.codex.some((entry) => entry.id === 'new-scribe-entry')).toBe(true);

      const merged = await server.dispatch<WorkspaceResponse>('PUT', workspacePath, {
        branchId, baseRevision: stale.data.revision, patch,
      });
      expect(merged.status).toBe(200);
      expect(merged.data.workspace.soulMd).toBe(patch.soulMd);
      expect(merged.data.workspace.recentSummaries).toEqual(stale.data.workspace.recentSummaries);
      expect(merged.data.workspace.codex.find(({ id }) => id === patch.codex[0].id)?.summary)
        .toBe('作者的角色修订');
      expect(merged.data.workspace.codex.some((entry) => entry.id === 'new-scribe-entry')).toBe(true);

      const removed = await server.dispatch<WorkspaceResponse>('PUT', workspacePath, {
        branchId, baseRevision: merged.data.revision, patch: { codex: [], recentSummaries: [] },
        deletedCodexIds: ['new-scribe-entry'], deletedSummaryChapters: [1],
      });
      expect(removed.status).toBe(200);
      expect(removed.data.workspace.codex.map(({ id }) => id)).toEqual(
        merged.data.workspace.codex.map(({ id }) => id).filter((id) => id !== 'new-scribe-entry'),
      );
      expect(removed.data.workspace.recentSummaries).toHaveLength(0);
    } finally {
      release.resolve();
      await server.close();
    }
  });

  it('records corrections, hides stale details and excluded anchors, and leaves verified quotations intact', async () => {
    const server = await createNovelHarnessServer({ listen: false, dbPath: ':memory:' });
    try {
      const { kernel } = server;
      const { projectId, branchId, workspacePath } = await openBook(server);
      const { workspace } = await kernel.ctx.storyCrew.getBranchWorkspace(projectId, branchId);
      const hidden = { chapterNumber: 1, chapterId: 'ch1', quote: 'HIDDEN_VERIFIED_QUOTE' };
      const visible = { ...hidden, quote: 'VISIBLE_VERIFIED_QUOTE' };
      const init = kernel.canon.saveWorkspaceOverride(projectId, branchId, {
        ...workspace,
        codex: [codex('lead', { keyQuotes: [hidden, visible] })],
        recentSummaries: [{ chapterNumber: 1, title: '一', summary: '前情', keyQuotes: [hidden, visible] }],
      });
      const forged = { ...visible, quote: 'FORGED_QUOTE' };
      const excluded = { ...hidden, excludedFromPrompt: true, note: '伪造说明' };
      const response = await server.dispatch<WorkspaceResponse>('PUT', workspacePath, {
        baseRevision: init.revision,
        patch: {
          soulMd: '定调修订', creativeBrief: '简报修订', volumeMilestonesMd: '里程碑修订', whisperMd: '作者耳语',
          codex: [{ id: 'lead', summary: 'CORRECTED_SUMMARY', keyQuotes: [excluded, forged] }],
          recentSummaries: [{ chapterNumber: 1, summary: '修订后的前情', keyQuotes: [excluded, forged] }],
        },
      });
      expect(response.status).toBe(200);
      const edited = response.data.workspace;
      const expectedAnchors = [{ ...hidden, excludedFromPrompt: true }, visible];
      expect(edited.codex[0]).toMatchObject({ detail: 'OLD_CODEX_DETAIL', detailStale: true, keyQuotes: expectedAnchors });
      expect(edited.codex[0].keyQuotes).toEqual(expectedAnchors);
      expect(edited.recentSummaries[0].keyQuotes).toEqual(expectedAnchors);
      expect(edited.corrections).toEqual(expect.arrayContaining([
        expect.objectContaining({ targetKind: 'codex', field: 'summary', beforeValue: '旧简述', afterValue: 'CORRECTED_SUMMARY', actor: 'author' }),
        ...['soul', 'brief', 'milestone', 'whisper', 'summary'].map((targetKind) => expect.objectContaining({ targetKind })),
      ]));
      const assemble = (ws: StoryWorkspaceSnapshot) => kernel.ctx.contextAssembler.assemble({
        bookTitle: '原文锚点', workspace: ws, nextChapterNumber: 2, recentProseTail: '',
      }).dynamicUserPrompt;
      const prompt = assemble(edited);
      expect(prompt).toContain('CORRECTED_SUMMARY');
      expect(prompt).toContain('VISIBLE_VERIFIED_QUOTE');
      expect(prompt).not.toMatch(/OLD_CODEX_DETAIL|HIDDEN_VERIFIED_QUOTE|FORGED_QUOTE/);

      const revised = await server.dispatch<WorkspaceResponse>('PUT', workspacePath, {
        baseRevision: response.data.revision,
        patch: { codex: [{ id: 'lead', detail: 'NEW_CODEX_DETAIL', keyQuotes: [{ ...hidden, excludedFromPrompt: false }] }] },
      });
      expect(revised.status).toBe(200);
      expect(revised.data.workspace.codex[0].detailStale).toBe(false);
      expect(assemble(revised.data.workspace)).toContain('NEW_CODEX_DETAIL');
      expect(assemble(revised.data.workspace)).toContain('HIDDEN_VERIFIED_QUOTE');
    } finally {
      await server.close();
    }
  });

  it('restores exact Codex statuses through the revision-guarded archive endpoint', async () => {
    const server = await createNovelHarnessServer({ listen: false, dbPath: ':memory:' });
    try {
      const { kernel } = server;
      const { projectId, branchId, workspacePath } = await openBook(server);
      const { workspace } = await kernel.ctx.storyCrew.getBranchWorkspace(projectId, branchId);
      const archive = {
        id: 'volume-1', fromChapter: 1, toChapter: 4, milestone: '卷志测试', archivedAt: new Date().toISOString(),
        summaries: [{ chapterNumber: 2, title: '二', summary: '旧卷摘要' }],
        archivedCodexEntries: [
          { id: 'resolved-entry', previousStatus: 'resolved' as const },
          { id: 'active-entry', previousStatus: 'active' as const },
          { id: 'manual-entry', previousStatus: 'active' as const },
        ],
      };
      const seeded = kernel.canon.saveWorkspaceOverride(projectId, branchId, {
        ...workspace, volumeMilestonesMd: archive.milestone, archivedVolumes: [archive],
        codex: ['resolved-entry', 'active-entry', 'manual-entry', 'unrelated-entry'].map((id) =>
          codex(id, { status: 'archived', archivedAtChapter: 5, manuallyEdited: id === 'manual-entry' })),
      });
      const url = `${workspacePath}/restore-archive`;
      const stale = await server.dispatch<WorkspaceResponse & { code: string }>('POST', url, {
        branchId, archiveId: archive.id, baseRevision: seeded.revision - 1,
      });
      expect(stale.status).toBe(409);
      expect(stale.data).toMatchObject({ branchId, revision: seeded.revision, code: 'REVISION_CONFLICT' });
      expect(stale.data.workspace.archivedVolumes).toHaveLength(1);

      const restored = await server.dispatch<WorkspaceResponse & { restoredVolume: { id: string } }>('POST', url, {
        branchId, archiveId: archive.id, baseRevision: seeded.revision,
      });
      expect(restored.status).toBe(200);
      expect(restored.data.revision).toBeGreaterThan(seeded.revision);
      expect(restored.data.restoredVolume.id).toBe(archive.id);
      expect(restored.data.workspace.codex.map(({ status }) => status)).toEqual([
        'resolved', 'active', 'archived', 'archived',
      ]);
      expect(restored.data.workspace.recentSummaries).toContainEqual(archive.summaries[0]);
    } finally {
      await server.close();
    }
  });

  it('archives replaced and expired automatic whispers while preserving the manual part', async () => {
    const server = await createNovelHarnessServer({ listen: false, dbPath: ':memory:' });
    try {
      const { kernel } = server;
      const { projectId, branchId } = await openBook(server);
      const { workspace } = await kernel.ctx.storyCrew.getBranchWorkspace(projectId, branchId);
      const dispatch = (ws: StoryWorkspaceSnapshot, volumeTransitionTriggered: boolean, chapterNumber: number) =>
        kernel.ctx.adaptiveDispatcher.maybeUpdateWhisper({
          workspace: ws, bookTitle: '幕后耳语', compactionTriggered: false, volumeTransitionTriggered, chapterNumber,
        });
      const manual = '保留作者决定。';
      const oldAuto = '旧自动耳语。';
      const replaced = await dispatch({
        ...workspace, manualEditedFields: ['whisperMd'], whisperMd: `${manual}\n${oldAuto}`, autoWhisperMd: oldAuto,
      }, true, 4);
      expect(getManualWhisper(replaced.workspace)).toBe(manual);
      expect(replaced.workspace.autoWhisperMd).toBeTruthy();
      expect(replaced.workspace.whisperArchive?.[0]).toMatchObject({
        content: oldAuto, chapterNumber: 4, source: 'auto', reason: 'auto_replaced', status: 'completed',
      });
      const unchanged = await dispatch(replaced.workspace, true, 4);
      expect(unchanged.workspace.whisperArchive).toHaveLength(1);

      const expired = await dispatch(unchanged.workspace, false, 5);
      expect(expired.workspace.whisperMd).toBe(manual);
      expect(expired.workspace.autoWhisperMd).toBeUndefined();
      expect(expired.workspace.whisperArchive?.[0]).toMatchObject({
        content: replaced.workspace.autoWhisperMd, chapterNumber: 5, source: 'auto', reason: 'auto_expired',
      });
      expect(expired.workspace.whisperArchive).toHaveLength(2);
      expect((await dispatch(expired.workspace, false, 6)).workspace.whisperArchive).toHaveLength(2);
    } finally {
      await server.close();
    }
  });
});
