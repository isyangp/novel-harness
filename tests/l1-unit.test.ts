import { describe, expect, it } from 'vitest';
import {
  applyStateDelta,
  buildCharacterPrivateView,
  detectSecretLeaks,
  lintWorldStateConsistency,
} from '@novel-harness/canon';
import type { WorldSnapshot } from '@novel-harness/contracts';
import {
  CREW_PRESETS,
  getActiveBlacklist,
  lintBlacklistHits,
  storyCrewBundlePlugin,
} from '@novel-harness/crew';
import { NovelHarnessKernel } from '@novel-harness/kernel';

function makeTestSnapshot(): WorldSnapshot {
  return {
    projectId: 'proj_test',
    branchId: 'br_main',
    chapterNumber: 1,
    timelineLabel: '第一夜',
    currentSceneLocation: '听雪阁',
    tensionLevel: 60,
    worldRules: ['真假线索交错'],
    characters: [
      {
        id: 'lead',
        name: '沈清辞',
        role: 'protagonist',
        archetype: '冷静孤女',
        speechStyle: '清冷',
        aliveStatus: 'alive',
        location: '听雪阁',
        outfit: '素白披风',
        injuries: [],
        heldItems: ['微裂青玉佩'],
        affection: 20,
        publicFacts: ['王府正妻'],
        knownSecretIds: ['sec_lead'],
        privateAgenda: '三日内夺回虎符半枚',
        emotionalState: '冷静',
      },
      {
        id: 'rival',
        name: '林晚音',
        role: 'antagonist',
        archetype: '心机表妹',
        speechStyle: '柔弱',
        aliveStatus: 'alive',
        location: '暖香坞',
        outfit: '藕荷锦裙',
        injuries: [],
        heldItems: ['伪造密信'],
        affection: -60,
        publicFacts: ['久病表妹'],
        knownSecretIds: ['sec_rival'],
        privateAgenda: '销毁救命玉佩并勾结三皇子陷害沈清辞',
        emotionalState: '警觉',
      },
    ],
    secrets: [
      {
        id: 'sec_lead',
        title: '当年替挡黑翎毒箭真相',
        content: '真正替世子挡箭的是沈清辞。',
        holderIds: ['lead'],
        originChapter: 0,
        revealedToAll: false,
      },
      {
        id: 'sec_rival',
        title: '勾结三皇子伪造通敌信',
        content: '林晚音私通三皇子并伪造沈家密信。',
        holderIds: ['rival'],
        originChapter: 0,
        revealedToAll: false,
      },
    ],
    foreshadowing: [],
    futureBeats: [],
    pendingDirectives: [],
    recentSummary: '开局风波起。',
  };
}

describe('L1 单元测试：Cordis 微内核、物理信息隔离、禁词门禁与状态校验', () => {
  it('Cordis 插件挂载与卸载无残留泄漏', async () => {
    const kernel = new NovelHarnessKernel({ dbPath: ':memory:' });
    const fiber = await kernel.ctx.plugin(storyCrewBundlePlugin);
    await kernel.start();

    const activeIds = kernel.registry.list().map((p) => p.id);
    expect(activeIds).toContain('kernel-cordis-core');
    expect(activeIds).toContain('crew-director');
    expect(activeIds).toContain('crew-actor-sandbox');
    expect(activeIds).toContain('ext-illustrator');

    // Unload crew bundle via Cordis reversible fiber disposal
    await fiber.dispose();
    const afterIds = kernel.registry.list().map((p) => p.id);
    expect(afterIds).not.toContain('crew-director');
    expect(afterIds).not.toContain('crew-actor-sandbox');
    expect(afterIds).toContain('kernel-cordis-core');

    await kernel.stop();
  });

  it('演员信息隔离视图物理剥离他角私密动机与未授权秘密', () => {
    const snapshot = makeTestSnapshot();
    const leadView = buildCharacterPrivateView(snapshot, 'lead');

    expect(leadView.knownSecrets.map((s) => s.id)).toEqual(['sec_lead']);
    expect(leadView.isolationAudit.excludedSecretIds).toEqual(['sec_rival']);
    expect(leadView.isolationAudit.excludedAgendaActorIds).toEqual(['rival']);

    // Verify privateAgenda is physically absent from serialized view for other characters
    const serializedOthers = JSON.stringify(leadView.otherCharactersPublic);
    expect(serializedOthers).not.toContain('销毁救命玉佩');
    expect(serializedOthers).not.toContain('勾结三皇子');

    // Secret leak detector catches accidental mentions
    const leaks = detectSecretLeaks(
      '我知道你勾结三皇子伪造通敌信！',
      leadView,
      snapshot,
    );
    expect(leaks).toContain('勾结三皇子伪造通敌信');
  });

  it('AI 套话禁词黑名单门禁精准拦截并放行干净正文', () => {
    const blacklist = getActiveBlacklist(CREW_PRESETS[0], 'strict');
    const badText = '他嘴角勾起一抹冷笑，空气仿佛凝固，众人不由自主退了半步。';
    const hits = lintBlacklistHits(badText, blacklist);
    expect(hits.length).toBeGreaterThanOrEqual(3);

    const cleanText = '茶盏磕在青砖上碎成三片，檐角雨水顺着铁链滴进火盆，嘶啦冒出一股白烟。';
    expect(lintBlacklistHits(cleanText, blacklist)).toEqual([]);
  });

  it('确定性状态校验器拦截已死角色异常行动与未持有道具移除', () => {
    const prev = makeTestSnapshot();
    prev.characters[1].aliveStatus = 'dead';

    const delta = {
      characterUpdates: [
        {
          characterId: 'rival',
          location: '城外密林',
          removeItems: ['不存在的神剑'],
        },
      ],
      summaryAddition: '异常测试',
    };
    const next = applyStateDelta(prev, delta, 2);
    const issues = lintWorldStateConsistency(prev, next, delta);

    expect(issues.some((i) => i.code === 'DEAD_CHARACTER_MOVED' && i.severity === 'error')).toBe(true);
    expect(issues.some((i) => i.code === 'UNHELD_ITEM_REMOVED' && i.severity === 'warning')).toBe(true);
  });
});
