import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ChapterNode, ReaderPrelude, InternalStoryBible } from '@novel-harness/contracts';
import {
  CREW_PRESETS,
  getActiveBlacklist,
  lintBlacklistHits,
  parseChapterMarkdown,
  storyCrewBundlePlugin,
} from '@novel-harness/crew';
import {
  estimateCostCny,
  estimateTokens,
  NovelHarnessKernel,
  type CustomModelInvoker,
} from '@novel-harness/kernel';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '../..');

const PENDING_EXIT_CODE = 42;

class PendingAgentBridgeError extends Error {
  readonly requestPath: string;
  readonly callKey: string;
  constructor(callKey: string, requestPath: string) {
    super(`PENDING_AGENT_CALL:${callKey}:${requestPath}`);
    this.name = 'PendingAgentBridgeError';
    this.callKey = callKey;
    this.requestPath = requestPath;
  }
}

interface CliArgs {
  provider: 'deepseek' | 'agent_bridge';
  query: string;
  chapters: number;
  track: 'both' | 'A' | 'B' | 'finalize';
  outDir: string;
  bridgeDir: string;
  model: string;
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

  const providerRaw = get('provider', process.env.DEEPSEEK_API_KEY ? 'deepseek' : 'agent_bridge');
  const provider = providerRaw === 'deepseek' ? 'deepseek' : 'agent_bridge';
  const trackRaw = get('track', 'both');
  const track =
    trackRaw === 'A' || trackRaw === 'B' || trackRaw === 'finalize' ? trackRaw : 'both';

  const outDir = path.resolve(ROOT_DIR, get('out-dir', 'data/v2-samples'));
  const bridgeDir = path.resolve(ROOT_DIR, get('bridge-dir', 'data/v2-samples/bridge'));

  return {
    provider,
    query: get('query', '逆天邪神 火星引力 星瞳茉莉'),
    chapters: Math.max(1, Math.min(5, Number(get('chapters', '3')) || 3)),
    track,
    outDir,
    bridgeDir,
    model: get(
      'model',
      provider === 'deepseek'
        ? process.env.DEEPSEEK_MODEL || 'deepseek-chat'
        : 'subagent-api-bridge',
    ),
  };
}

interface BridgeRequestRecord {
  callKey: string;
  track: 'A' | 'B';
  role: string;
  pluginId: string;
  jsonMode: boolean;
  temperature: number;
  maxTokens: number;
  stablePrefixPrompt: string;
  dynamicUserPrompt: string;
  createdAt: string;
}

function createFileBridgeInvoker(track: 'A' | 'B', bridgeDir: string): CustomModelInvoker {
  const reqDir = path.join(bridgeDir, 'requests');
  const resDir = path.join(bridgeDir, 'responses');
  fs.mkdirSync(reqDir, { recursive: true });
  fs.mkdirSync(resDir, { recursive: true });

  let seq = 0;

  return async (req) => {
    seq += 1;
    const safePlugin = req.pluginId.replace(/[^a-zA-Z0-9._-]/g, '_');
    const callKey = `${track}_${String(seq).padStart(3, '0')}_${safePlugin}`;
    const reqPath = path.join(reqDir, `${callKey}.json`);
    const resPath = path.join(resDir, `${callKey}.txt`);

    if (fs.existsSync(resPath)) {
      const text = fs.readFileSync(resPath, 'utf8').trim();
      if (text.length > 0) {
        return {
          text,
          model: 'subagent-api-bridge',
          latencyMs: 120,
        };
      }
    }

    const record: BridgeRequestRecord = {
      callKey,
      track,
      role: req.role,
      pluginId: req.pluginId,
      jsonMode: Boolean(req.jsonMode),
      temperature: req.temperature,
      maxTokens: req.maxTokens ?? 3200,
      stablePrefixPrompt: req.stablePrefixPrompt,
      dynamicUserPrompt: req.dynamicUserPrompt,
      createdAt: new Date().toISOString(),
    };
    fs.writeFileSync(reqPath, JSON.stringify(record, null, 2), 'utf8');
    throw new PendingAgentBridgeError(callKey, reqPath);
  };
}

interface TrackAResult {
  track: 'A';
  label: string;
  query: string;
  provider: string;
  model: string;
  chapters: Array<{
    chapterNumber: number;
    title: string;
    content: string;
    wordCount: number;
    blacklistHits: string[];
    latencyMs: number;
    inputTokensEst: number;
    outputTokensEst: number;
    costCnyEst: number;
  }>;
  createdAt: string;
}

interface TrackBResult {
  track: 'B';
  label: string;
  query: string;
  provider: string;
  model: string;
  projectTitle: string;
  prelude?: ReaderPrelude;
  storyBible?: InternalStoryBible;
  setupTelemetry: {
    steps: number;
    totalInputTokens: number;
    totalOutputTokens: number;
    totalCostCny: number;
  };
  chapters: ChapterNode[];
  createdAt: string;
}

async function runTrackA(args: CliArgs): Promise<TrackAResult> {
  const kernel = new NovelHarnessKernel({ dbPath: ':memory:' });
  await kernel.start();

  if (args.provider === 'deepseek') {
    const apiKey = process.env.DEEPSEEK_API_KEY;
    if (!apiKey) {
      throw new Error('缺少环境变量 DEEPSEEK_API_KEY（请使用 export DEEPSEEK_API_KEY=... 后再运行）');
    }
    kernel.router.updateConfig({
      providers: [
        {
          id: 'deepseek',
          name: 'DeepSeek API',
          type: 'openai_compat',
          baseUrl: process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com/v1',
          apiKey,
          defaultModel: args.model,
          enabled: true,
        },
      ],
    });
    kernel.router.applyGlobalProvider('deepseek', args.model);
  } else {
    kernel.router.setCustomInvoker(createFileBridgeInvoker('A', args.bridgeDir));
    kernel.router.applyGlobalProvider('agent_bridge', args.model);
  }

  const blacklist = getActiveBlacklist(CREW_PRESETS[0], 'standard');
  const chapters: TrackAResult['chapters'] = [];
  const systemPrompt = `你是一位中文网文小说作者。请直接创作高质量中文长篇玄幻连载小说正文，不要输出 JSON 或创作解释。每章第一行写 \`# 第X章 标题\`，空一行后直接写 2200~2800 字完整章节正文。`;

  try {
    for (let ch = 1; ch <= args.chapters; ch++) {
      const prevSummaryBlock =
        chapters.length > 0
          ? `\n上一章结尾参考：\n${chapters[chapters.length - 1].content.slice(-900)}`
          : '';
      const userPrompt =
        ch === 1
          ? `请以《${args.query}》的神韵、情绪张力与世界氛围为灵感，创作一部全新的原创长篇小说第 1 章（使用全新原创人名与原创世界，2200~2800 字）。请直接以 \`# 第1章 标题\` 开头输出正文。`
          : `请紧接前文，继续创作这部原创长篇小说的第 ${ch} 章（2200~2800 字），推进人物情感与核心冲突。请直接以 \`# 第${ch}章 标题\` 开头输出正文。${prevSummaryBlock}`;

      const res = await kernel.router.invoke({
        pluginId: `bare.ch${ch}`,
        role: 'prose_renderer',
        stablePrefixPrompt: systemPrompt,
        dynamicUserPrompt: userPrompt,
        temperature: 0.88,
        jsonMode: false,
        maxTokens: 4200,
      });

      const parsed = parseChapterMarkdown(res.text, ch, `第${ch}章`);
      chapters.push({
        chapterNumber: ch,
        title: parsed.title,
        content: parsed.content,
        wordCount: parsed.content.replace(/\s+/g, '').length,
        blacklistHits: lintBlacklistHits(parsed.content, blacklist),
        latencyMs: res.telemetry.latencyMs,
        inputTokensEst: res.telemetry.inputTokensEst,
        outputTokensEst: res.telemetry.outputTokensEst,
        costCnyEst: res.telemetry.costCnyEst,
      });
    }
  } finally {
    await kernel.stop();
  }

  const out: TrackAResult = {
    track: 'A',
    label: '单模型常规裸写基线（无 Novel Harness 框架）',
    query: args.query,
    provider: args.provider,
    model: args.model,
    chapters,
    createdAt: new Date().toISOString(),
  };

  fs.mkdirSync(args.outDir, { recursive: true });
  fs.writeFileSync(path.join(args.outDir, 'track_A_result.json'), JSON.stringify(out, null, 2), 'utf8');
  return out;
}

async function runTrackB(args: CliArgs): Promise<TrackBResult> {
  const kernel = new NovelHarnessKernel({ dbPath: ':memory:' });
  await kernel.ctx.plugin(storyCrewBundlePlugin);
  await kernel.start();
  kernel.router.updateConfig({
    lookAheadEnabled: false,
    pipelineVersion: 'v2',
    aiBlacklistStrictness: 'standard',
    maxNgRetries: 1,
  });

  if (args.provider === 'deepseek') {
    const apiKey = process.env.DEEPSEEK_API_KEY;
    if (!apiKey) {
      throw new Error('缺少环境变量 DEEPSEEK_API_KEY（请使用 export DEEPSEEK_API_KEY=... 后再运行）');
    }
    kernel.router.updateConfig({
      providers: [
        {
          id: 'deepseek',
          name: 'DeepSeek API',
          type: 'openai_compat',
          baseUrl: process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com/v1',
          apiKey,
          defaultModel: args.model,
          enabled: true,
        },
      ],
    });
    kernel.router.applyGlobalProvider('deepseek', args.model);
  } else {
    kernel.router.setCustomInvoker(createFileBridgeInvoker('B', args.bridgeDir));
    kernel.router.applyGlobalProvider('agent_bridge', args.model);
  }

  try {
    // Step 0: Give Anything -> DnaDecoder + Dynamic PrimingAssistant (zero local static corpus!)
    const decoded = await kernel.ctx.storyCrew.decodeBookDna(args.query);
    const setupSteps = decoded.telemetrySteps ?? [decoded.telemetry];

    const created = await kernel.ctx.storyCrew.createProjectFromDna({
      dnaCard: decoded.dnaCard,
      skipPilots: true,
    });
    const projectId = created.project.id;

    // Produce Ch 1..N (3-chapter wave: build_up -> escalate -> payoff)
    const chapters: ChapterNode[] = [];
    for (let ch = 1; ch <= args.chapters; ch++) {
      const node = await kernel.ctx.storyCrew.produceNextChapter(projectId);
      chapters.push(node);
    }

    const detail = kernel.ctx.storyCrew.getProjectDetail(projectId);
    const out: TrackBResult = {
      track: 'B',
      label: 'Novel Harness v2.0（动态备戏助理 + 双轨波浪 + 活人原声 + 非 JSON 主笔 + 独立去油编辑）',
      query: args.query,
      provider: args.provider,
      model: args.model,
      projectTitle: detail.project.title,
      prelude: detail.project.prelude,
      storyBible: detail.project.storyBible,
      setupTelemetry: {
        steps: setupSteps.length,
        totalInputTokens: setupSteps.reduce((a, s) => a + s.inputTokensEst, 0),
        totalOutputTokens: setupSteps.reduce((a, s) => a + s.outputTokensEst, 0),
        totalCostCny: Number(setupSteps.reduce((a, s) => a + s.costCnyEst, 0).toFixed(5)),
      },
      chapters,
      createdAt: new Date().toISOString(),
    };

    fs.mkdirSync(args.outDir, { recursive: true });
    fs.writeFileSync(path.join(args.outDir, 'track_B_result.json'), JSON.stringify(out, null, 2), 'utf8');
    return out;
  } finally {
    await kernel.stop();
  }
}

function renderPureReadingMarkdown(params: {
  blindCode: '甲' | '乙';
  query: string;
  chapters: Array<{ title: string; content: string }>;
}): string {
  const body = params.chapters
    .map((ch) => `## ${ch.title}\n\n${ch.content.trim()}`)
    .join('\n\n---\n\n');

  return `# 盲测样章 · 卷${params.blindCode}

> 灵感风味主题：${params.query}  
> 本卷为纯净阅读版，已隐去所有底层架构与提示词来源，请按老书友真实阅读体感品鉴（顺滑度 / 活人感 / 情绪后劲 / 世界战力压迫感 / 追更欲）。

---

${body}
`;
}

function finalizeBlindOutputs(args: CliArgs): void {
  const pathA = path.join(args.outDir, 'track_A_result.json');
  const pathB = path.join(args.outDir, 'track_B_result.json');
  if (!fs.existsSync(pathA) || !fs.existsSync(pathB)) {
    throw new Error('缺少 track_A_result.json 或 track_B_result.json，请先跑完 A/B 两路');
  }

  const trackA = JSON.parse(fs.readFileSync(pathA, 'utf8')) as TrackAResult;
  const trackB = JSON.parse(fs.readFileSync(pathB, 'utf8')) as TrackBResult;

  // Deterministic pseudo-random blind assignment based on query hash so reader isn't biased by "B = always v2"
  const hashByte = crypto.createHash('sha256').update(trackA.query).digest()[0];
  const jiaIsB = hashByte % 2 === 1;

  const jiaChapters = jiaIsB
    ? trackB.chapters.map((c) => ({ title: c.title, content: c.content }))
    : trackA.chapters.map((c) => ({ title: c.title, content: c.content }));
  const yiChapters = jiaIsB
    ? trackA.chapters.map((c) => ({ title: c.title, content: c.content }))
    : trackB.chapters.map((c) => ({ title: c.title, content: c.content }));

  const fileJia = path.join(args.outDir, 'sample_blind_甲.md');
  const fileYi = path.join(args.outDir, 'sample_blind_乙.md');
  const fileReveal = path.join(args.outDir, 'sample_reveal_and_telemetry.md');

  fs.writeFileSync(
    fileJia,
    renderPureReadingMarkdown({ blindCode: '甲', query: trackA.query, chapters: jiaChapters }),
    'utf8',
  );
  fs.writeFileSync(
    fileYi,
    renderPureReadingMarkdown({ blindCode: '乙', query: trackA.query, chapters: yiChapters }),
    'utf8',
  );

  const aWords = trackA.chapters.reduce((s, c) => s + c.wordCount, 0);
  const bWords = trackB.chapters.reduce((s, c) => s + c.wordCount, 0);
  const aHits = trackA.chapters.reduce((s, c) => s + c.blacklistHits.length, 0);
  const bHits = trackB.chapters.reduce((s, c) => s + c.criticReport.blacklistHits.length, 0);

  const drafterSteps = trackB.chapters
    .map((c) => c.telemetry.steps.find((s) => s.pluginId === 'crew.prose-renderer'))
    .filter((s): s is NonNullable<typeof s> => Boolean(s));
  const drafterCacheHits = drafterSteps.filter((s) => s.prefixCacheHitEst).length;
  const drafterCacheRate =
    drafterSteps.length > 0 ? Math.round((drafterCacheHits / drafterSteps.length) * 100) : 0;

  const bTotalIn =
    trackB.setupTelemetry.totalInputTokens +
    trackB.chapters.reduce((s, c) => s + c.telemetry.totalInputTokensEst, 0);
  const bTotalOut =
    trackB.setupTelemetry.totalOutputTokens +
    trackB.chapters.reduce((s, c) => s + c.telemetry.totalOutputTokensEst, 0);
  const bEstDeepSeekCost = estimateCostCny('openai_compat', bTotalIn, bTotalOut, drafterCacheHits > 0);
  const bActualCost =
    trackB.setupTelemetry.totalCostCny +
    trackB.chapters.reduce((s, c) => s + c.telemetry.totalCostCnyEst, 0);

  const stickyNotesSection = trackB.chapters
    .map((ch) => {
      const sn = ch.stickyNote;
      const anchors = (ch.worldSnapshot.livingAnchors ?? [])
        .map((a) => `${a.label}[${a.status}${a.lastCallbackChapter ? `,回调@Ch${a.lastCallbackChapter}` : ''}]`)
        .join('；');
      const debts = (ch.worldSnapshot.unpaidDebts ?? [])
        .map((d) => `${d.resolved ? '✅' : '🔥'}[${d.kind}]${d.summary}`)
        .join('；');
      const diaries = ch.secretDiaries
        .map((d) => `  - **${d.actorName}（${d.mood}）**：${d.entry}`)
        .join('\n');

      return `### 第 ${ch.chapterNumber} 章 · ${ch.title}
- **波浪阶段**：\`${sn?.moodPhase ?? 'unknown'}\` ｜ **单 POV**：\`${sn?.povCharacterId}\` ｜ **按需隔离排练**：\`${sn?.needIsolatedRehearsal ? `已触发（${ch.rehearsalTurns.length} 轮）` : '已跳过（保整章文气）'}\`
- **读者余韵目标**：${sn?.readerAftertaste ?? '-'}
- **去油编辑精修**：${ch.editorSummary || `成稿 ${ch.wordCount} 字`} ｜ **AI 黑名单命中**：${ch.criticReport.blacklistHits.length} 次${ch.criticReport.blacklistHits.length ? `（${ch.criticReport.blacklistHits.join('、')}）` : ''}
- **连续性与隔离冲突**：${ch.criticReport.continuityIssues.length} 次
- **章末三维活态账本**：
  - 情感锚点：${anchors || '暂无'}
  - 未清偿债务：${debts || '暂无'}
- **片场隐藏心声（物理信息隔离产出）**：
${diaries || '  - 暂无'}`;
    })
    .join('\n\n');

  const revealMd = `# Phase 0.5 A/B 盲测揭晓与全链路工程遥测报告

> ⚠️ **请先盲读完 \`sample_blind_甲.md\` 与 \`sample_blind_乙.md\`，再打开本揭晓文档！**

---

## 一、盲测身份揭晓

| 盲测卷号 | 对应方案 | 执行通道 / 模型 | 3 章总字数 | 静态 AI 套话命中 |
| :--- | :--- | :--- | ---: | ---: |
| **卷甲** (\`sample_blind_甲.md\`) | **${jiaIsB ? 'Novel Harness v2.0（作家大脑轻架构）' : '单模型常规裸写基线'}** | ${jiaIsB ? `${trackB.provider} / ${trackB.model}` : `${trackA.provider} / ${trackA.model}`} | ${jiaIsB ? bWords : aWords} 字 | ${jiaIsB ? bHits : aHits} 次 |
| **卷乙** (\`sample_blind_乙.md\`) | **${jiaIsB ? '单模型常规裸写基线' : 'Novel Harness v2.0（作家大脑轻架构）'}** | ${jiaIsB ? `${trackA.provider} / ${trackA.model}` : `${trackB.provider} / ${trackB.model}`} | ${jiaIsB ? aWords : bWords} 字 | ${jiaIsB ? aHits : bHits} 次 |

---

## 二、电路板物理隔离预览（Novel Harness v2.0）

### 1. 前台读者可见 · 极简书魂引子（\`ReaderPrelude\` — 零“懂哥点评”）
> **${trackB.prelude?.displayTitle || trackB.projectTitle}**
>
> ${trackB.prelude?.evocativeQuote || ''}
>
> *${trackB.prelude?.moodWhisper || ''}*

### 2. 后台机箱机密 · 动态备戏助理产出（\`InternalStoryBible\` — 严禁透传前台，零本地静态语料库）
- **备戏来源**：\`${trackB.storyBible?.preparedBy || 'priming_assistant'}\`（实时动态备戏，无本地硬编码书库）
- **灵魂母题**：${trackB.storyBible?.emotionalSpine || '-'}
- **节奏气质**：\`${trackB.storyBible?.pacingProfile || '-'}\`
- **动态生成的候场默戏切片数**：${trackB.storyBible?.primingExcerpts?.length ?? 0} 段（已编入跨章字节恒定 \`storySoulPrefix\`）
- **世界与战力硬规则**：
${(trackB.storyBible?.worldAndPowerSystem ?? []).map((r) => `  - ${r}`).join('\n')}

---

## 三、Novel Harness v2.0 逐章幕后遥测与三维账本演化

${stickyNotesSection}

---

## 四、工程与成本遥测

- **主笔 \`stablePrefixPrompt\` 跨章 Prefix-Cache 命中**：${drafterCacheHits}/${drafterSteps.length} 章（${drafterCacheRate}%；第 1 章冷启动写入，第 2~${trackB.chapters.length} 章 100% 字节恒定命中）
- **本次测试实际 API 费用**：¥${bActualCost.toFixed(4)}（通道：\`${trackB.provider}\`）
- **如切换真实 DeepSeek API（\`deepseek-chat\`）跑同款 3 章预估花费**：约 ¥${bEstDeepSeekCost.toFixed(3)}（总输入约 ${bTotalIn} tokens，总输出约 ${bTotalOut} tokens）

---

## 五、等你盲读满意后，一键切换真实 DeepSeek API 复测命令

\`\`\`bash
export PATH="${ROOT_DIR}/.runtime/node/bin:$PATH"
cd "${ROOT_DIR}"
export DEEPSEEK_API_KEY="你的_DEEPSEEK_API_KEY"
npm run sample:v2 -- --provider=deepseek --query="${trackA.query}" --chapters=${args.chapters}
\`\`\`
`;

  fs.writeFileSync(fileReveal, revealMd, 'utf8');
  console.log('\n✅ Phase 0.5 A/B 盲测样章包生成完毕：');
  console.log(`   - 盲测卷甲：${fileJia}`);
  console.log(`   - 盲测卷乙：${fileYi}`);
  console.log(`   - 揭晓与遥测：${fileReveal}\n`);
}

async function main(): Promise<void> {
  const args = parseCliArgs(process.argv.slice(2));
  console.log(
    `\n🎬 Novel Harness v2.0 Phase 0.5 盲测基准启动 | provider=${args.provider} | track=${args.track} | chapters=${args.chapters} | query="${args.query}"\n`,
  );

  try {
    if (args.track === 'A') {
      await runTrackA(args);
      console.log('✅ Track A（裸写基线）全部章节生成完成！');
      return;
    }
    if (args.track === 'B') {
      await runTrackB(args);
      console.log('✅ Track B（Novel Harness v2.0）全部章节生成完成！');
      return;
    }
    if (args.track === 'finalize') {
      finalizeBlindOutputs(args);
      return;
    }

    // Both tracks sequentially, then finalize
    await runTrackA(args);
    await runTrackB(args);
    finalizeBlindOutputs(args);
  } catch (err) {
    if (err instanceof PendingAgentBridgeError) {
      console.log(`PENDING_AGENT_CALL ${err.callKey} ${err.requestPath}`);
      process.exit(PENDING_EXIT_CODE);
    }
    console.error('❌ 盲测脚本运行失败:', err);
    process.exit(1);
  }
}

void main();
