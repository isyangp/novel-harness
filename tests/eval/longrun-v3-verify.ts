import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ChapterNode } from '@novel-harness/contracts';
import { storyCrewBundlePlugin } from '@novel-harness/crew';
import { NovelHarnessKernel } from '@novel-harness/kernel';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '../..');

interface CliArgs {
  provider: 'deepseek' | 'standin';
  query: string;
  chapters: number;
  model: string;
  outDir: string;
  noteAtChapter: number;
  forkAtChapter: number;
  skipIntakeChoices: boolean;
}

function parseCliArgs(argv: string[]): CliArgs {
  const get = (flag: string, fallback: string): string => {
    const eqPrefix = `--${flag}=`;
    const eqArg = argv.find((a) => a.startsWith(eqPrefix));
    if (eqArg) return eqArg.slice(eqPrefix.length);
    const idx = argv.indexOf(`--${flag}`);
    if (idx >= 0 && argv[idx + 1] && !argv[idx + 1].startsWith('--')) {
      return argv[idx + 1];
    }
    return fallback;
  };

  const hasKey = Boolean(process.env.DEEPSEEK_API_KEY?.trim());
  const providerRaw = get('provider', hasKey ? 'deepseek' : 'standin');
  const provider = providerRaw === 'deepseek' ? 'deepseek' : 'standin';
  const chapters = Math.max(3, Math.min(20, Number(get('chapters', '12')) || 12));

  return {
    provider,
    query: get('query', '逆天邪神 火星引力'),
    chapters,
    model: get(
      'model',
      provider === 'deepseek'
        ? process.env.DEEPSEEK_MODEL || 'deepseek-chat'
        : 'standin-director-v1',
    ),
    outDir: path.resolve(ROOT_DIR, get('out-dir', 'data/v3-longrun')),
    noteAtChapter: Math.min(chapters - 1, Math.max(2, Number(get('note-at', '5')) || 5)),
    forkAtChapter: Math.min(chapters, Math.max(3, Number(get('fork-at', '8')) || 8)),
    skipIntakeChoices: argv.includes('--skip-intake'),
  };
}

function slugify(input: string): string {
  return (
    input
      .trim()
      .replace(/[^\u4e00-\u9fa5a-zA-Z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 24) || 'story'
  );
}

async function runLongrunVerification(): Promise<void> {
  const args = parseCliArgs(process.argv.slice(2));
  console.log(`\n🚀 Novel Harness v3.0 长程连载实测启动`);
  console.log(
    `   provider=${args.provider} | model=${args.model} | chapters=${args.chapters} | query="${args.query}"`,
  );

  if (args.provider === 'deepseek' && !process.env.DEEPSEEK_API_KEY?.trim()) {
    console.error(
      '❌ 未检测到环境变量 DEEPSEEK_API_KEY！请先执行 `export DEEPSEEK_API_KEY="sk-..."`，或加 `--provider=standin` 进行离线演练。',
    );
    process.exit(1);
  }

  const kernel = new NovelHarnessKernel({ dbPath: ':memory:' });
  await kernel.ctx.plugin(storyCrewBundlePlugin);
  await kernel.start();

  kernel.router.updateConfig({
    lookAheadEnabled: false,
    pipelineVersion: 'v3',
    activeProfile: 'webnovel-flow',
  });

  if (args.provider === 'deepseek') {
    kernel.router.updateConfig({
      providers: [
        {
          id: 'deepseek',
          name: 'DeepSeek API',
          type: 'openai_compat',
          baseUrl: process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com/v1',
          apiKey: process.env.DEEPSEEK_API_KEY!.trim(),
          defaultModel: args.model,
          enabled: true,
        },
      ],
    });
    kernel.router.applyGlobalProvider('deepseek', args.model);
  }

  try {
    // 1. Frontstage Give Anything -> Empathy Intake -> 01_soul.md handoff
    console.log('\n[1/4] 执行前段高级共情采风...');
    const intake = await kernel.ctx.storyCrew.startEmpathyIntake(args.query);
    const chosen = args.skipIntakeChoices
      ? []
      : intake.session.steps.map((s) => ({
          stepIndex: s.stepIndex,
          optionId: s.options[0]?.id,
        }));

    const committed = await kernel.ctx.storyCrew.commitEmpathyIntake({
      sessionId: intake.session.id,
      choices: chosen,
      skipAll: args.skipIntakeChoices,
    });

    const projectId = committed.project.id;
    const mainBranchId = committed.project.activeBranchId;
    console.log(
      `   ✅ 建书完成：《${committed.project.title}》｜扉页引语：「${committed.project.epigraph}」`,
    );

    const initialWs = (await kernel.ctx.storyCrew.getBranchWorkspace(projectId, mainBranchId))
      .workspace;

    // 2. Serialized 12~15 chapter run (single-shot stream + async scribe + Codex compaction)
    console.log(`\n[2/4] 开始连续推进 ${args.chapters} 章（webnovel-flow 单次直出 + 冷路径记账）...`);
    const chapters: ChapterNode[] = [];
    let readerNoteInjected = '';
    let forkReport = '';

    for (let ch = 1; ch <= args.chapters; ch++) {
      let tokenChunks = 0;
      const node = await kernel.ctx.storyCrew.produceNextChapterStream(projectId, {
        branchId: mainBranchId,
        awaitColdPath: true,
        callbacks: {
          onToken: () => {
            tokenChunks += 1;
          },
        },
      });
      chapters.push(node);

      const ws = node.worldSnapshot.workspace;
      const writerStep = node.telemetry.steps.find(
        (s) => s.pluginId === 'harness.direct-stream-writer',
      );
      const cacheInfo =
        typeof writerStep?.actualCacheHitTokens === 'number'
          ? `真实缓存命中=${writerStep.actualCacheHitTokens} tok`
          : `缓存命中=${writerStep?.prefixCacheHitEst ? 'YES' : 'NO'}`;

      console.log(
        `   · 第 ${String(ch).padStart(2, '0')} 章《${node.title}》| ${node.wordCount} 字 | 唤醒 Codex ${node.codexActivatedIds?.length ?? 0}/${ws?.codex.length ?? 0} 条 | 卷志折叠=${node.compactionTriggered ? 'YES' : 'no'} | 调度=${node.dispatcherTriggered ? 'YES' : 'no'} | ${cacheInfo} | 耗时 ${node.telemetry.totalLatencyMs}ms | ¥${node.telemetry.totalCostCnyEst.toFixed(4)}`,
      );

      // Inject simulated gentle reader note after Ch 5
      if (ch === args.noteAtChapter) {
        readerNoteInjected =
          '接下来几章节奏可以稍微拉开一点外部压力，并让一位看似不起眼的新人物在关键时刻起到意想不到的作用。';
        await kernel.ctx.storyCrew.submitReaderNote({
          projectId,
          branchId: mainBranchId,
          note: readerNoteInjected,
        });
        console.log(`   💌 已于第 ${ch} 章后注入读者轻纸条至引力队列（柔性融入后续 1~3 章）`);
      }

      // Execute parallel universe fork test after Ch 8
      if (ch === args.forkAtChapter) {
        console.log(`   🌿 于第 ${ch} 章执行平行宇宙分叉零污染验证...`);
        const mainWsSnap = structuredClone(
          (await kernel.ctx.storyCrew.getBranchWorkspace(projectId, mainBranchId)).workspace,
        );
        const { branch: altBranch } = await kernel.ctx.storyCrew.forkParallelUniverse({
          projectId,
          fromChapterId: node.id,
          branchName: `第${ch}章平行分叉验证`,
          hypothesis: '主角在当前关头没有按原计划隐忍退让，而是当场掀桌走上另一条险路',
          autoProduceFirstChapter: true,
        });
        const altChapters = kernel.canon.getChapterLineage(altBranch.id);
        const mainAfterFork = (
          await kernel.ctx.storyCrew.getBranchWorkspace(projectId, mainBranchId)
        ).workspace;
        const mainUntouched =
          mainAfterFork.soulMd === mainWsSnap.soulMd &&
          mainAfterFork.codex.length === mainWsSnap.codex.length &&
          kernel.canon.getChapterLineage(mainBranchId).length === ch;

        // Switch active branch back to mainBranch to continue main serial!
        kernel.ctx.storyCrew.switchBranch(projectId, mainBranchId);
        forkReport = `- 分叉锚点：第 ${ch} 章（\`${node.title}\`）\n- 新分支：\`${altBranch.name}\`（已生成分叉首章：\`${altChapters[altChapters.length - 1]?.title}\`，${altChapters[altChapters.length - 1]?.wordCount} 字）\n- 原主线工作区与章节零污染校验：**${mainUntouched ? '✅ 通过（完全无污染）' : '❌ 失败'}**`;
        console.log(`   ✅ 平行分叉验证完毕（原主线零污染=${mainUntouched}），切回主线继续连载`);
      }
    }

    // 3. Aggregate telemetry & verify zero automatic offstage actor calls
    const finalWs = (await kernel.ctx.storyCrew.getBranchWorkspace(projectId, mainBranchId))
      .workspace;
    const totalWords = chapters.reduce((a, c) => a + c.wordCount, 0);
    const totalCost = chapters.reduce((a, c) => a + c.telemetry.totalCostCnyEst, 0);
    const avgCost = totalCost / chapters.length;
    const avgLatency = Math.round(
      chapters.reduce((a, c) => a + c.telemetry.totalLatencyMs, 0) / chapters.length,
    );
    const writerSteps = chapters
      .map((c) => c.telemetry.steps.find((s) => s.pluginId === 'harness.direct-stream-writer'))
      .filter((s): s is NonNullable<typeof s> => Boolean(s));
    const cacheHits = writerSteps.filter((s) => s.prefixCacheHitEst).length;
    const totalActualCacheTokens = writerSteps.reduce(
      (a, s) => a + (s.actualCacheHitTokens ?? 0),
      0,
    );
    const totalWriterInputTokens = writerSteps.reduce((a, s) => a + s.inputTokensEst, 0);
    const compactionCount = chapters.filter((c) => c.compactionTriggered).length;
    const dispatcherCount = chapters.filter((c) => c.dispatcherTriggered).length;
    const autoSecretDiaries = chapters.reduce((a, c) => a + c.secretDiaries.length, 0);

    // 4. Write clean reading manuscript + backstage verification report
    fs.mkdirSync(args.outDir, { recursive: true });
    const slug = slugify(args.query);
    const novelPath = path.join(args.outDir, `novel_${slug}_${args.chapters}ch.md`);
    const reportPath = path.join(args.outDir, `report_${slug}_${args.chapters}ch.md`);

    const novelMd = `# ${committed.project.title}

> ${committed.project.epigraph}

---

${chapters.map((ch) => `## ${ch.title}\n\n${ch.content}`).join('\n\n---\n\n')}
`;

    const perChapterRows = chapters
      .map((ch) => {
        const ws = ch.worldSnapshot.workspace;
        const wStep = ch.telemetry.steps.find((s) => s.pluginId === 'harness.direct-stream-writer');
        const cacheCell =
          typeof wStep?.actualCacheHitTokens === 'number'
            ? `${wStep.actualCacheHitTokens}/${wStep.inputTokensEst}`
            : wStep?.prefixCacheHitEst
              ? 'HIT'
              : 'MISS';
        return `| 第${ch.chapterNumber}章 | ${ch.title} | ${ch.wordCount} | ${ch.codexActivatedIds?.length ?? 0}/${ws?.codex.length ?? 0} | ${ch.compactionTriggered ? '✅ 折叠' : '-'} | ${ch.dispatcherTriggered ? '轻耳语' : '0调用'} | ${cacheCell} | ${ch.telemetry.totalLatencyMs}ms | ¥${ch.telemetry.totalCostCnyEst.toFixed(4)} |`;
      })
      .join('\n');

    const reportMd = `# Novel Harness v3.0 长程连载验收报告（${args.chapters} 章）

- **灵感输入**：\`${args.query}\`
- **书名**：《${committed.project.title}》
- **执行通道 / 模型**：\`${args.provider}\` / \`${args.model}\`
- **总字数**：${totalWords} 字（均章 ${Math.round(totalWords / chapters.length)} 字）
- **单章平均耗时**：${avgLatency} ms
- **总费用 / 单章均费**：¥${totalCost.toFixed(4)} / **¥${avgCost.toFixed(4)}**（v3 目标区间：¥0.03~¥0.08/章）
- **主笔 Prefix-Cache 命中**：${cacheHits}/${writerSteps.length} 章${totalActualCacheTokens > 0 ? `（真实云端命中 ${totalActualCacheTokens} / ${totalWriterInputTokens} input tokens，约 ${Math.round((totalActualCacheTokens / Math.max(1, totalWriterInputTokens)) * 100)}%）` : ''}
- **Codex 卷志自动折叠次数**：${compactionCount} 次
- **AdaptiveDispatcher 实际唤醒次数**：${dispatcherCount}/${chapters.length} 章
- **默认连写期自动角色心声数**：${autoSecretDiaries}（目标：0，严格按需休眠）

---

## 一、前段采风交接产物（\`01_soul.md\`）

\`\`\`markdown
${initialWs.soulMd}
\`\`\`

---

## 二、逐章遥测明细

| 章节 | 标题 | 字数 | Codex 唤醒/总数 | 卷志折叠 | 调度专家 | 前缀缓存 | 耗时 | 费用 |
| :--- | :--- | ---: | :---: | :---: | :---: | :---: | ---: | ---: |
${perChapterRows}

---

## 三、第 ${args.noteAtChapter} 章轻纸条与第 ${args.forkAtChapter} 章平行分叉验证

- **第 ${args.noteAtChapter} 章后注入轻纸条**：${readerNoteInjected || '（未注入）'}
- **终态纸条状态**：${finalWs.pendingReaderNotes.map((n) => `\`${n.status}\` ${n.note}`).join('；') || '无'}
${forkReport}

---

## 四、终态活态手稿快照摘要

### 1. 卷志里程碑（\`03_timeline.md\` 上半部）
${finalWs.volumeMilestonesMd || '（尚未满 6 章触发折叠）'}

### 2. 近期章摘要（\`03_timeline.md\` 下半部，始终轻盈）
${finalWs.recentSummaries.map((s) => `- 第${s.chapterNumber}章《${s.title}》：${s.summary}`).join('\n')}

### 3. 自由生长的 \`02_codex\` 词条库（共 ${finalWs.codex.length} 条）
${finalWs.codex.map((e) => `- [${e.category}|${e.status}${e.alwaysActive ? '|常驻' : ''}] **${e.title}**${e.aliases.length ? `（${e.aliases.join('、')}）` : ''}：${e.summary}`).join('\n')}
`;

    fs.writeFileSync(novelPath, novelMd, 'utf8');
    fs.writeFileSync(reportPath, reportMd, 'utf8');

    console.log(`\n[4/4] ✅ ${args.chapters} 章长程验证完成！`);
    console.log(`   - 纯净整本样稿：${novelPath}`);
    console.log(`   - 幕后遥测报告：${reportPath}\n`);
  } finally {
    await kernel.stop();
  }
}

runLongrunVerification().catch((err) => {
  console.error('❌ 长程验证失败:', err);
  process.exit(1);
});
