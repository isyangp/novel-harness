import { describe, expect, it } from 'vitest';
import { storyCrewBundlePlugin } from '@novel-harness/crew';
import { NovelHarnessKernel } from '@novel-harness/kernel';
import { createNovelHarnessServer } from '../apps/server/src/index.js';

describe('L2 契约与状态回归测试：长程状态、平行宇宙无污染分叉、预拍失效与 API 闭环', () => {
  it('连续推进多章后在中途分叉平行宇宙，状态精确回滚且绝不污染原时间线', async () => {
    const kernel = new NovelHarnessKernel({ dbPath: ':memory:' });
    await kernel.ctx.plugin(storyCrewBundlePlugin);
    await kernel.start();
    // Disable background async look-ahead for deterministic step-by-step assertion first
    kernel.router.updateConfig({ lookAheadEnabled: false });

    const created = await kernel.ctx.storyCrew.createProjectFromHook({
      hookId: 'hook_crematorium',
    });
    const projectId = created.project.id;
    const mainBranchId = created.project.activeBranchId;
    const pilotId = created.project.latestPilotBatch!.options[0].id;

    // Launch Ch1 and advance through Ch5
    await kernel.ctx.storyCrew.selectPilotAndStart(projectId, pilotId);
    for (let i = 0; i < 4; i++) {
      await kernel.ctx.storyCrew.produceNextChapter(projectId, mainBranchId);
    }

    const mainChapters = kernel.canon.getChapterLineage(mainBranchId);
    expect(mainChapters).toHaveLength(5);

    // Manually mutate state on main branch after Ch5 (e.g. give lead a wound & rare item)
    const ch3 = mainChapters[2];
    const ch3LeadAffection = ch3.worldSnapshot.characters[0].affection;
    kernel.ctx.storyCrew.patchCharacter({
      projectId,
      branchId: mainBranchId,
      characterId: 'char_lead',
      patch: { injuries: ['肩头箭伤'], heldItems: ['镇北虎符'] },
    });
    await kernel.ctx.storyCrew.produceNextChapter(projectId, mainBranchId);

    const mainSnapAfterCh6 = kernel.canon.getActiveSnapshot(projectId, mainBranchId);
    expect(mainSnapAfterCh6.chapterNumber).toBe(6);
    expect(mainSnapAfterCh6.characters[0].injuries).toContain('肩头箭伤');
    expect(mainSnapAfterCh6.characters[0].heldItems).toContain('镇北虎符');

    // NOW FORK PARALLEL UNIVERSE AT CHAPTER 3!
    const { branch: altBranch, detail: forkedDetail } =
      await kernel.ctx.storyCrew.forkParallelUniverse({
        projectId,
        fromChapterId: ch3.id,
        branchName: '当场掀桌线',
        hypothesis: '沈清辞在第3章末尾直接亮出虎符与密账当众摊牌',
        autoProduceFirstChapter: true,
      });

    expect(altBranch.forkFromChapterNumber).toBe(3);
    expect(forkedDetail.branches).toHaveLength(2);
    // Lineage = Ch1, Ch2, Ch3 (inherited) + Alt Ch4
    expect(forkedDetail.chapters).toHaveLength(4);
    expect(forkedDetail.chapters[3].branchId).toBe(altBranch.id);

    // Crucial verification: Ch6 main-branch wound & item MUST NOT exist in forked branch!
    const altLead = forkedDetail.activeSnapshot.characters[0];
    expect(altLead.injuries).not.toContain('肩头箭伤');
    expect(altLead.heldItems).not.toContain('镇北虎符');
    expect(altLead.affection).toBe(ch3LeadAffection);

    // Crucial verification: Original main branch MUST remain untouched at 6 chapters with its wound!
    const mainAgain = kernel.ctx.storyCrew.switchBranch(projectId, mainBranchId);
    expect(mainAgain.chapters).toHaveLength(6);
    expect(mainAgain.activeSnapshot.characters[0].injuries).toContain('肩头箭伤');

    await kernel.stop();
  });

  it('无感预拍命中秒开，且片场对讲机下达改戏指令后立即作废旧预拍', async () => {
    const kernel = new NovelHarnessKernel({ dbPath: ':memory:' });
    await kernel.ctx.plugin(storyCrewBundlePlugin);
    await kernel.start();
    kernel.router.updateConfig({ lookAheadEnabled: true });

    const created = await kernel.ctx.storyCrew.createProjectFromHook({
      hookId: 'hook_betrothal_slap',
    });
    const projectId = created.project.id;
    const branchId = created.project.activeBranchId;
    const pilotId = created.project.latestPilotBatch!.options[2].id;

    await kernel.ctx.storyCrew.selectPilotAndStart(projectId, pilotId);

    // Wait briefly for background look-ahead Ch2 to finish (standin takes ~50ms)
    for (let i = 0; i < 30; i++) {
      if (kernel.lookAhead.getStatus(projectId, branchId).status === 'ready') break;
      await new Promise((r) => setTimeout(r, 40));
    }
    expect(kernel.lookAhead.getStatus(projectId, branchId).status).toBe('ready');

    // Claiming next chapter hits pre-production buffer!
    const ch2 = await kernel.ctx.storyCrew.produceNextChapter(projectId, branchId);
    expect(ch2.chapterNumber).toBe(2);
    expect(ch2.isPreproduced).toBe(true);

    // Wait for Ch3 look-ahead ready
    for (let i = 0; i < 30; i++) {
      if (kernel.lookAhead.getStatus(projectId, branchId).status === 'ready') break;
      await new Promise((r) => setTimeout(r, 40));
    }
    const revBefore = kernel.canon.getBranchRevision(branchId);

    // Submit Walkie-Talkie directive -> bumps revision, invalidates old Ch3, re-shoots with directive!
    await kernel.ctx.storyCrew.submitWalkieTalkieDirective({
      projectId,
      branchId,
      kind: 'free_note',
      instruction: '让苏明月当众站在陆沉舟身侧护短',
    });
    const revAfter = kernel.canon.getBranchRevision(branchId);
    expect(revAfter).toBeGreaterThan(revBefore);

    // Wait for refreshed Ch3
    for (let i = 0; i < 30; i++) {
      if (kernel.lookAhead.getStatus(projectId, branchId).status === 'ready') break;
      await new Promise((r) => setTimeout(r, 40));
    }
    const ch3 = await kernel.ctx.storyCrew.produceNextChapter(projectId, branchId);
    expect(ch3.directorBeatSummary).toContain('苏明月');

    await kernel.stop();
  });

  it('无头 HTTP 网关完整 API 闭环与模型热切换持久化验证', async () => {
    const handle = await createNovelHarnessServer({ listen: false, dbPath: ':memory:' });

    try {
      const health = await handle.dispatch('GET', '/api/health');
      expect(health.status).toBe(200);
      expect(health.data.ok).toBe(true);

      // Decode 《逆天邪神》 DNA
      const dnaRes = await handle.dispatch('POST', '/api/dna/decode', {
        query: '逆天邪神 火星引力',
      });
      expect(dnaRes.status).toBe(200);
      expect(dnaRes.data.dnaCard.bookTitle).toContain('逆天邪神');

      // Create project from DNA
      const created = await handle.dispatch('POST', '/api/projects/from-dna', {
        dnaCard: dnaRes.data.dnaCard,
      });
      expect(created.status).toBe(201);
      expect(created.data.project.latestPilotBatch.options).toHaveLength(3);

      // Select pilot & launch Ch1
      const pilotId = created.data.project.latestPilotBatch.options[0].id;
      const launched = await handle.dispatch(
        'POST',
        `/api/projects/${created.data.project.id}/pilots/${pilotId}/select`,
      );
      expect(launched.status).toBe(200);
      expect(launched.data.chapters).toHaveLength(1);
      expect(launched.data.chapters[0].secretDiaries.length).toBeGreaterThanOrEqual(2);
      expect(launched.data.chapters[0].criticReport.blacklistHits).toHaveLength(0);

      // Pin future beat
      const beatRes = await handle.dispatch(
        'POST',
        `/api/projects/${created.data.project.id}/future-beats`,
        { instruction: '雨夜破庙相认', targetWithinChapters: 3 },
      );
      expect(beatRes.status).toBe(200);
      expect(beatRes.data.activeSnapshot.futureBeats).toHaveLength(1);

      // Hot-swap model provider config
      const switchRes = await handle.dispatch('POST', '/api/runtime/switch-provider', {
        providerId: 'deepseek',
        model: 'deepseek-chat',
      });
      expect(switchRes.status).toBe(200);
      expect(switchRes.data.runtimeConfig.activeMode).toBe('openai_compat');
      expect(switchRes.data.runtimeConfig.roleRoutes.prose_renderer.model).toBe('deepseek-chat');
    } finally {
      await handle.close();
    }
  });
});
