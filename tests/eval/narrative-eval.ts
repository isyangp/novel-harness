import { HOOK_CARDS, storyCrewBundlePlugin } from '@novel-harness/crew';
import { NovelHarnessKernel } from '@novel-harness/kernel';

async function runNarrativeEval(): Promise<void> {
  console.log('\n🎬 开始执行 Novel Harness L3 叙事与影城硬件压力评测...\n');

  const kernel = new NovelHarnessKernel({ dbPath: ':memory:' });
  await kernel.ctx.plugin(storyCrewBundlePlugin);
  await kernel.start();
  kernel.router.updateConfig({ lookAheadEnabled: false, aiBlacklistStrictness: 'strict' });

  let totalChapters = 0;
  let blacklistViolations = 0;
  let continuityErrors = 0;
  let isolationVerifiedTurns = 0;
  let totalTurns = 0;
  let totalCacheHitRates = 0;

  // 1. Test Book DNA Decoder + 10-chapter continuity stress test
  const dna = await kernel.ctx.storyCrew.decodeBookDna('逆天邪神 火星引力');
  const projDetail = await kernel.ctx.storyCrew.createProjectFromDna({ dnaCard: dna.dnaCard });
  const projectId = projDetail.project.id;
  const pilotId = projDetail.project.latestPilotBatch!.options[1].id;
  await kernel.ctx.storyCrew.selectPilotAndStart(projectId, pilotId);

  for (let ch = 2; ch <= 10; ch++) {
    await kernel.ctx.storyCrew.produceNextChapter(projectId);
  }

  const finalDetail = kernel.ctx.storyCrew.getProjectDetail(projectId);
  for (const ch of finalDetail.chapters) {
    totalChapters++;
    blacklistViolations += ch.criticReport.blacklistHits.length;
    continuityErrors += ch.criticReport.continuityIssues.length;
    totalCacheHitRates += ch.telemetry.prefixCacheHitRate;
    for (const t of ch.rehearsalTurns) {
      totalTurns++;
      if (t.isolationAudit.excludedAgendaActorIds.length > 0) {
        isolationVerifiedTurns++;
      }
    }
  }

  // 2. Smoke-eval 3 distinct Hook Cards across 3 presets
  for (const hook of HOOK_CARDS.slice(0, 3)) {
    const d = await kernel.ctx.storyCrew.createProjectFromHook({ hookId: hook.id });
    const pId = d.project.latestPilotBatch!.options[0].id;
    const started = await kernel.ctx.storyCrew.selectPilotAndStart(d.project.id, pId);
    for (const ch of started.chapters) {
      totalChapters++;
      blacklistViolations += ch.criticReport.blacklistHits.length;
      continuityErrors += ch.criticReport.continuityIssues.length;
      totalCacheHitRates += ch.telemetry.prefixCacheHitRate;
      for (const t of ch.rehearsalTurns) {
        totalTurns++;
        if (t.isolationAudit.excludedAgendaActorIds.length > 0) {
          isolationVerifiedTurns++;
        }
      }
    }
  }

  await kernel.stop();

  const avgCacheRate = Math.round((totalCacheHitRates / Math.max(1, totalChapters)) * 100);
  console.log('================ L3 评测验收红黑榜 ================');
  console.log(`总评测章节数（含连续10章压测）：${totalChapters} 章`);
  console.log(`AI 禁词黑名单命中率：${blacklistViolations} 次（目标：0%）`);
  console.log(`状态机硬冲突与秘密泄漏数：${continuityErrors} 次（目标：0）`);
  console.log(`演员物理信息隔离覆盖率：${isolationVerifiedTurns}/${totalTurns} 轮（100%）`);
  console.log(`Prefix-Cache 结构命中率：${avgCacheRate}%`);
  console.log('===================================================\n');

  if (blacklistViolations > 0 || continuityErrors > 0 || isolationVerifiedTurns !== totalTurns) {
    console.error('❌ L3 评测未达标！');
    process.exit(1);
  }
  console.log('✅ L3 叙事与横店底座压测全部达标！');
}

runNarrativeEval().catch((err) => {
  console.error(err);
  process.exit(1);
});
