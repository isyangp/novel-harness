import { describe, expect, it } from 'vitest';
import type { ChapterNode, StoryBranch, StoryProject, WorldSnapshot } from '@novel-harness/contracts';
import { createNovelHarnessServer } from '../apps/server/src/index.js';

describe('L2 v3.0 书房 UI 后端联调：灵感词、真实创作者模型、今日拾遗持久化、TXT 导出、批量操作与手记完成态', () => {
  it('完整验证书架元数据、旧书真实模型回溯、今日拾遗置顶持久化、单本/批量导出与删除、手记完成态及密钥脱敏', async () => {
    const handle = await createNovelHarnessServer({ listen: false, dbPath: ':memory:' });
    handle.kernel.router.updateConfig({ lookAheadEnabled: false });

    // Inject a dummy secret key into in-memory config to verify it is NEVER exposed in responses
    const cfg = handle.kernel.router.getConfig();
    const deepseek = cfg.providers.find((p) => p.id === 'deepseek');
    if (deepseek) {
      deepseek.apiKey = 'sk-super-secret-do-not-leak-9999';
      handle.kernel.router.updateConfig({ providers: cfg.providers });
    }

    try {
      // 1. Catalog exposes sanitized config (no raw secret) & 3 default curated picks
      const catalogRes = await handle.dispatch('GET', '/api/catalog');
      expect(catalogRes.status).toBe(200);
      expect(JSON.stringify(catalogRes.data)).not.toContain('sk-super-secret-do-not-leak-9999');
      expect(catalogRes.data.curatedPicks).toHaveLength(3);
      expect(catalogRes.data.curatedPicks[0].title).toBe('逆天邪神');

      // 2. Create a new project via formal intake with query + freeWhisper -> extracts concrete inspirationKeywords
      const startRes = await handle.dispatch('POST', '/api/intake/start', {
        query: '逆天邪神 火星引力 星瞳茉莉',
      });
      expect(startRes.status).toBe(200);
      const step = startRes.data.session.steps[0];
      const optId = step?.options?.[0]?.id;

      const commitRes = await handle.dispatch('POST', '/api/intake/commit', {
        sessionId: startRes.data.session.id,
        queryFallback: '逆天邪神 火星引力 星瞳茉莉',
        choices: [{ stepIndex: step.stepIndex, optionId: optId, freeWhisper: '彼岸修罗' }],
        skipAll: false,
      });
      expect(commitRes.status).toBe(201);
      const projAId = commitRes.data.project.id as string;
      expect(commitRes.data.project.inspirationKeywords).toEqual(
        expect.arrayContaining(['逆天邪神', '火星引力', '星瞳茉莉', '彼岸修罗']),
      );

      // Stream Chapter 1 so chapter telemetry records real model name
      const streamRes = await handle.dispatch<string>(
        'POST',
        `/api/projects/${projAId}/chapters/stream`,
        {},
      );
      expect(streamRes.status).toBe(200);
      expect(streamRes.data).toContain('event: done');
      await handle.kernel.ctx.storyCrew.waitForColdPath(
        projAId,
        commitRes.data.project.activeBranchId,
      );

      // 3. Seed an OLD book (missing sourceQuery / inspirationKeywords / creatorModel on StoryProject)
      //    with a real chapter recorded under `gpt-6.1-terra` -> must display real model name, never guess!
      const now = new Date().toISOString();
      const legacyProjId = 'proj_legacy_terra';
      const legacyBranchId = 'br_legacy_main';
      const legacyProject: StoryProject = {
        id: legacyProjId,
        title: '照骨渡天',
        logline: '天亮之前，渡口的灯仍照着无人归来的路。',
        epigraph: '天亮之前，渡口的灯仍照着无人归来的路。',
        harnessVersion: 3,
        customization: {
          worldStage: '东方玄幻',
          relationshipTension: '',
          sweetAngstRatio: '',
          mode: 'original_remix',
          presetId: 'xuanhuan_passion',
          tweaks: [],
        },
        activeBranchId: legacyBranchId,
        activePresetId: 'xuanhuan_passion',
        createdAt: now,
        updatedAt: now,
      };
      const legacyBranch: StoryBranch = {
        id: legacyBranchId,
        projectId: legacyProjId,
        name: '主线',
        parentBranchId: null,
        forkFromChapterId: null,
        forkFromChapterNumber: 0,
        headChapterId: null,
        createdAt: now,
      };
      const legacySnapshot: WorldSnapshot = {
        projectId: legacyProjId,
        branchId: legacyBranchId,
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
        workspace: {
          version: 3,
          soulMd: '旧书定调',
          codex: [],
          volumeMilestonesMd: '',
          recentSummaries: [],
          whisperMd: '',
          pendingReaderNotes: [],
        },
      };
      handle.kernel.canon.createProject(legacyProject, legacyBranch, legacySnapshot);

      const legacyChapter: ChapterNode = {
        id: 'ch_legacy_1',
        projectId: legacyProjId,
        branchId: legacyBranchId,
        parentChapterId: null,
        chapterNumber: 1,
        title: '第1章 封渡',
        content: '渡口起雾时，铜灯还亮着。\n\n老孟蹲在门槛边磨着旧灯芯。',
        wordCount: 24,
        cliffhangerHook: '',
        directorBeatSummary: '',
        screenwriterNotes: [],
        rehearsalTurns: [],
        secretDiaries: [],
        criticReport: {
          passed: true,
          score: 90,
          blacklistHits: [],
          continuityIssues: [],
          feedback: '',
          attempt: 1,
        },
        worldSnapshot: legacySnapshot,
        telemetry: {
          totalLatencyMs: 1200,
          totalCostCnyEst: 0.02,
          prefixCacheHitRate: 0,
          ngRetries: 0,
          steps: [
            {
              role: 'prose_renderer',
              providerType: 'openai_compat',
              model: 'gpt-6.1-terra',
              latencyMs: 1000,
              inputTokensEst: 800,
              outputTokensEst: 1200,
              cachedTokensEst: 0,
              costCnyEst: 0.02,
              usedStandIn: false,
            },
          ],
        },
        isPreproduced: false,
        pipelineVersion: 'v3',
        createdAt: now,
      };
      handle.kernel.canon.appendChapter(legacyChapter);

      // Also seed an empty book with 0 chapters and NO recorded creatorModel -> must remain undefined (never guess!)
      const emptyProjId = 'proj_empty_unwritten';
      const emptyBranchId = 'br_empty_main';
      handle.kernel.canon.createProject(
        {
          ...legacyProject,
          id: emptyProjId,
          title: '未落墨空卷',
          activeBranchId: emptyBranchId,
        },
        {
          ...legacyBranch,
          id: emptyBranchId,
          projectId: emptyProjId,
        },
        {
          ...legacySnapshot,
          projectId: emptyProjId,
          branchId: emptyBranchId,
        },
      );

      // 4. Verify GET /api/projects returns real models & chapter counts while respecting reader boundary
      const listRes = await handle.dispatch('GET', '/api/projects?mode=reader');
      expect(listRes.status).toBe(200);
      const listProjects = listRes.data.projects as StoryProject[];
      const legacyFound = listProjects.find((p) => p.id === legacyProjId);
      const emptyFound = listProjects.find((p) => p.id === emptyProjId);
      const projAFound = listProjects.find((p) => p.id === projAId);

      expect(legacyFound?.creatorModel).toBe('gpt-6.1-terra');
      expect(legacyFound?.chapterCount).toBe(1);
      expect(legacyFound?.dnaCard).toBeUndefined();
      expect(emptyFound?.creatorModel).toBeUndefined();
      expect(emptyFound?.chapterCount).toBe(0);
      expect(projAFound?.creatorModel).toBeTruthy();
      expect(projAFound?.chapterCount).toBe(1);

      // 5. Add projects to "今日拾遗" -> placed at FRONT ahead of the 3 presets and persisted!
      const curateRes = await handle.dispatch('POST', '/api/curated', {
        projectIds: [legacyProjId, projAId],
      });
      expect(curateRes.status).toBe(200);
      expect(curateRes.data.picks).toHaveLength(5);
      expect(curateRes.data.picks[0].projectId).toBe(legacyProjId);
      expect(curateRes.data.picks[0].creatorModel).toBe('gpt-6.1-terra');
      expect(curateRes.data.picks[1].projectId).toBe(projAId);
      expect(curateRes.data.picks[2].kind).toBe('preset');

      // Verify persistence on fresh GET /api/curated
      const curatedRead = await handle.dispatch('GET', '/api/curated');
      expect(curatedRead.status).toBe(200);
      expect(curatedRead.data.picks[0].projectId).toBe(legacyProjId);

      // 6. Export single TXT & batch TXT
      const txtRes = await handle.dispatch<string>(
        'GET',
        `/api/projects/${legacyProjId}/export.txt`,
      );
      expect(txtRes.status).toBe(200);
      expect(txtRes.data).toContain('《照骨渡天》');
      expect(txtRes.data).toContain('创作者：gpt-6.1-terra');
      expect(txtRes.data).toContain('第1章 封渡');
      expect(txtRes.data).toContain('渡口起雾时，铜灯还亮着。');

      const batchExpRes = await handle.dispatch('POST', '/api/projects/batch-export', {
        projectIds: [legacyProjId, projAId],
      });
      expect(batchExpRes.status).toBe(200);
      expect(batchExpRes.data.files).toHaveLength(2);
      expect(batchExpRes.data.files[0].filename).toBe('照骨渡天.txt');

      // 7. Workspace whisperArchive & completed status toggle persisted (no deletion)
      const wsPut = await handle.dispatch('PUT', `/api/projects/${legacyProjId}/workspace`, {
        patch: {
          whisperMd: '',
          whisperArchive: [
            {
              id: 'wh_done_1',
              content: '老孟的旧灯芯在第 2 章留个伏笔',
              chapterNumber: 1,
              status: 'completed',
              completedAt: now,
            },
          ],
          pendingReaderNotes: [
            {
              id: 'note_1',
              note: '把夜雾氛围再压沉一点',
              createdAtChapter: 1,
              status: 'woven',
            },
          ],
        },
      });
      expect(wsPut.status).toBe(200);
      expect(wsPut.data.workspace.whisperArchive).toHaveLength(1);
      expect(wsPut.data.workspace.whisperArchive[0].status).toBe('completed');
      expect(wsPut.data.workspace.pendingReaderNotes[0].status).toBe('woven');

      // 8. Remove from curated & batch delete automatically cleans curated picks
      const rmCurated = await handle.dispatch('DELETE', `/api/curated/${projAId}`);
      expect(rmCurated.status).toBe(200);
      expect(rmCurated.data.picks.some((p: { projectId?: string }) => p.projectId === projAId)).toBe(
        false,
      );

      const batchDel = await handle.dispatch('POST', '/api/projects/batch-delete', {
        projectIds: [legacyProjId, emptyProjId],
      });
      expect(batchDel.status).toBe(200);
      expect(batchDel.data.deletedIds).toHaveLength(2);
      // Deleting legacyProjId must also purge it from curated picks!
      expect(
        batchDel.data.curatedPicks.some((p: { projectId?: string }) => p.projectId === legacyProjId),
      ).toBe(false);
    } finally {
      await handle.close();
    }
  });
});
