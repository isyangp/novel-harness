import { describe, expect, it } from 'vitest';
import { createNovelHarnessServer } from '../apps/server/src/index.js';

describe('L2 v3.0 服务端 API 闭环：共情采风、SSE 流式吐字、默认/Root 电路板物理隔离、手记读写与按需心声', () => {
  it('完整跑通 v3 服务端接口闭环并严格落实 Presentation Boundary 隔离契约', async () => {
    const handle = await createNovelHarnessServer({ listen: false, dbPath: ':memory:' });
    handle.kernel.router.updateConfig({ lookAheadEnabled: false });

    try {
      // 1. Frontstage Empathy Intake start -> commit (ZERO 3-pilot step!)
      const startRes = await handle.dispatch('POST', '/api/intake/start', {
        query: '逆天邪神 火星引力',
      });
      expect(startRes.status).toBe(200);
      expect(startRes.data.session.steps.length).toBeGreaterThanOrEqual(1);
      expect(startRes.data.session.steps[0].allowSkipLabel).toContain('翻开第一页');

      const commitRes = await handle.dispatch('POST', '/api/intake/commit', {
        sessionId: startRes.data.session.id,
        choices: [{ stepIndex: 1, optionId: startRes.data.session.steps[0].options[0].id }],
      });
      expect(commitRes.status).toBe(201);
      const projectId = commitRes.data.project.id as string;
      expect(commitRes.data.project.harnessVersion).toBe(3);
      expect(commitRes.data.project.prelude?.evocativeQuote).toBe(commitRes.data.project.epigraph);
      // Reader DTO on commit MUST NOT leak workspace!
      expect(commitRes.data.detail.activeSnapshot.workspace).toBeUndefined();

      // 2. SSE streaming chapter generation (`POST /api/projects/:id/chapters/stream`)
      const streamRes = await handle.dispatch<string>(
        'POST',
        `/api/projects/${projectId}/chapters/stream`,
        {},
      );
      expect(streamRes.status).toBe(200);
      expect(typeof streamRes.data).toBe('string');
      expect(streamRes.data).toContain('event: token');
      expect(streamRes.data).toContain('event: done');

      // Wait briefly for detached background cold path to persist Ch1 scribe notes
      await handle.kernel.ctx.storyCrew.waitForColdPath(
        projectId,
        commitRes.data.project.activeBranchId,
      );

      // 3. Presentation Boundary check: default GET hides circuit boards, ?mode=root reveals them!
      const readerView = await handle.dispatch('GET', `/api/projects/${projectId}`);
      expect(readerView.status).toBe(200);
      expect(readerView.data.presentationMode).toBe('reader');
      expect(readerView.data.chapters).toHaveLength(1);
      expect(readerView.data.activeSnapshot.workspace).toBeUndefined();
      expect(readerView.data.recentEvents).toHaveLength(0);
      expect(readerView.data.chapters[0].secretDiaries).toHaveLength(0);
      expect(readerView.data.chapters[0].telemetry.steps).toHaveLength(0);

      const rootView = await handle.dispatch('GET', `/api/projects/${projectId}?mode=root`);
      expect(rootView.status).toBe(200);
      expect(rootView.data.presentationMode).toBe('root');
      expect(rootView.data.activeSnapshot.workspace?.version).toBe(3);
      expect(rootView.data.activeSnapshot.workspace?.recentSummaries).toHaveLength(1);
      expect(rootView.data.chapters[0].telemetry.steps.length).toBeGreaterThanOrEqual(1);

      // 4. Reader light note gravity queue (`POST /api/projects/:id/notes`)
      const noteRes = await handle.dispatch('POST', `/api/projects/${projectId}/notes`, {
        note: '希望下一段稍微放慢一点日常节奏',
        selectedExcerpt: '风顺着长街的瓦檐压下来',
      });
      expect(noteRes.status).toBe(200);
      expect(noteRes.data.ok).toBe(true);

      // 5. Root Author's Notebook GET / PUT workspace
      const wsBefore = await handle.dispatch('GET', `/api/projects/${projectId}/workspace`);
      expect(wsBefore.status).toBe(200);
      expect(wsBefore.data.workspace.pendingReaderNotes).toHaveLength(1);
      expect(wsBefore.data.workspace.whisperMd.length).toBeGreaterThan(5);

      const wsPut = await handle.dispatch('PUT', `/api/projects/${projectId}/workspace`, {
        patch: {
          whisperMd: 'Root 手动微调：让老陈头顺手提一句北边旧事。',
        },
      });
      expect(wsPut.status).toBe(200);
      expect(wsPut.data.workspace.whisperMd).toContain('老陈头');

      // 6. Root on-demand Actor Whisper (`POST /api/projects/:id/chapters/:chId/actor-whisper`)
      const ch1Id = readerView.data.chapters[0].id as string;
      const w1 = await handle.dispatch(
        'POST',
        `/api/projects/${projectId}/chapters/${ch1Id}/actor-whisper`,
      );
      expect(w1.status).toBe(200);
      expect(w1.data.fromCache).toBe(false);
      expect(w1.data.diaries.length).toBeGreaterThanOrEqual(1);

      const w2 = await handle.dispatch(
        'POST',
        `/api/projects/${projectId}/chapters/${ch1Id}/actor-whisper`,
      );
      expect(w2.status).toBe(200);
      expect(w2.data.fromCache).toBe(true);

      // 7. Parallel Universe Fork via API (`POST /api/projects/:id/fork`)
      const forkRes = await handle.dispatch('POST', `/api/projects/${projectId}/fork`, {
        fromChapterId: ch1Id,
        hypothesis: '主角没有关门避风，而是直接追进了东街雨幕',
        autoProduceFirstChapter: false,
      });
      expect(forkRes.status).toBe(200);
      expect(forkRes.data.detail.branches).toHaveLength(2);
    } finally {
      await handle.close();
    }
  });

  it('强制本地环回同源与 Host 校验，拦截跨站 API / 预检 / DNS 重绑定请求', async () => {
    const handle = await createNovelHarnessServer({ listen: false, port: 3480, dbPath: ':memory:' });
    try {
      // No Origin (CLI/curl) succeeds without wildcard CORS
      const cliRes = await handle.dispatch('GET', '/api/catalog');
      expect(cliRes.status).toBe(200);
      expect(cliRes.headers['access-control-allow-origin']).toBeUndefined();

      // Same-origin loopback succeeds and reflects exact validated Origin
      const sameOrigin = await handle.dispatch('GET', '/api/catalog', undefined, {
        Origin: 'http://127.0.0.1:3480',
        Host: '127.0.0.1:3480',
      });
      expect(sameOrigin.status).toBe(200);
      expect(sameOrigin.headers['access-control-allow-origin']).toBe('http://127.0.0.1:3480');

      // Cross-origin preflight & mutations are rejected with 403 and no CORS allow header
      const badPreflight = await handle.dispatch('OPTIONS', '/api/runtime/config', undefined, {
        Origin: 'https://evil.example',
      });
      expect(badPreflight.status).toBe(403);
      expect(badPreflight.headers['access-control-allow-origin']).toBeUndefined();

      const badPut = await handle.dispatch(
        'PUT',
        '/api/runtime/config',
        { lookAheadEnabled: false },
        { Origin: 'https://evil.example' },
      );
      expect(badPut.status).toBe(403);

      // Cross-site Fetch Metadata without Origin header is also blocked
      const crossSite = await handle.dispatch('GET', '/api/projects', undefined, {
        'Sec-Fetch-Site': 'cross-site',
      });
      expect(crossSite.status).toBe(403);

      // Non-loopback Host header (DNS rebinding) is rejected with 403
      const rebind = await handle.dispatch('GET', '/api/catalog', undefined, {
        Host: 'evil.example:3480',
      });
      expect(rebind.status).toBe(403);
    } finally {
      await handle.close();
    }
  });
});
