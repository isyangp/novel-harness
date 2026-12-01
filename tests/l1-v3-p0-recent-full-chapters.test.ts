import { afterEach, describe, expect, it } from 'vitest';
import type { ChapterNode } from '@novel-harness/contracts';
import { storyCrewBundlePlugin } from '@novel-harness/crew';
import { NovelHarnessKernel } from '@novel-harness/kernel';

interface CapturedWriterCall {
  chapterNumber: number;
  stablePrefixPrompt: string;
  dynamicUserPrompt: string;
  maxTokens?: number;
}

/**
 * Generates a realistic ~5259-char chapter body (matching local 《照骨渡天》 Ch.2 scale)
 * with unambiguous start/mid/end markers and optional early/tail token injection.
 */
function makeLongChapterBody(params: {
  chapterNumber: number;
  tag: string;
  targetChars?: number;
  earlyToken?: string;
  tailToken?: string;
}): string {
  const {
    chapterNumber,
    tag,
    targetChars = 5259,
    earlyToken = '',
    tailToken = '',
  } = params;

  const start = `${tag}_CH${chapterNumber}_START_MARKER：雨声压过瓦檐，${earlyToken ? `廊下旧匣里压着「${earlyToken}」，` : ''}林砚提灯穿过长街青石，肩头还留着上一场试探的冷意。\n\n`;
  const mid = `\n\n${tag}_CH${chapterNumber}_MID_MARKER：酒肆二楼灯影摇晃，桌上茶水凉透，两人隔着木案一句未提旧账，却各自把筹码挪到了暗处。\n\n`;
  const end = `\n\n${tag}_CH${chapterNumber}_END_MARKER：${tailToken ? `他指尖最后按住了袖里的「${tailToken}」，` : ''}更鼓敲过三声，街口黑影骤停，新的变故正顺着潮湿风声逼近门扉。`;

  const fillerUnit =
    '长街湿冷，檐下铜铃随风轻颤，石板缝里积着细水，远处打更人的木梆一声接着一声，巷口灯笼在雨雾里晕开昏黄光圈。';
  const remaining = Math.max(200, targetChars - start.length - mid.length - end.length);
  const half = Math.floor(remaining / 2);

  const buildBlock = (len: number): string => {
    let out = '';
    while (out.length < len) {
      out += fillerUnit;
    }
    return out.slice(0, len);
  };

  return `${start}${buildBlock(half)}${mid}${buildBlock(remaining - half)}${end}`;
}

async function setupV3PilotHarness(options: {
  lookAheadEnabled: boolean;
  chapterTag?: string;
  chapterChars?: number;
  earlyTokenByChapter?: Record<number, string>;
  tailTokenByChapter?: Record<number, string>;
}) {
  const kernel = new NovelHarnessKernel({ dbPath: ':memory:' });
  await kernel.ctx.plugin(storyCrewBundlePlugin);
  await kernel.start();
  kernel.router.updateConfig({
    lookAheadEnabled: options.lookAheadEnabled,
    activeProfile: 'webnovel-flow',
    pipelineVersion: 'v3',
  });
  kernel.router.applyGlobalProvider('agent_bridge', 'gpt-6.2-sol');

  const writerCalls: CapturedWriterCall[] = [];
  let activeTag = options.chapterTag ?? 'MAIN';

  kernel.router.setCustomInvoker(async (req) => {
    if (req.pluginId === 'crew.empathy-intake.start') {
      return {
        text: JSON.stringify({
          steps: [
            {
              stepIndex: 1,
              gentleQuestion: '哪一幕最留神？',
              allowSkipLabel: '直接翻开第一页',
              options: [
                { id: 'o1', excerpt: '雨夜破庙一灯如豆，少年低头擦干断剑上的泥水。' },
                { id: 'o2', excerpt: '风雪压檐，袖中残玉微微发烫，旧债未清。' },
              ],
            },
          ],
        }),
      };
    }

    if (req.pluginId === 'crew.empathy-intake.commit') {
      return {
        text: JSON.stringify({
          bookTitle: '照骨渡天',
          epigraph: '寒夜无声，残灯照骨。',
          worldStage: '东方玄幻',
          soulMd:
            '这是一部节奏稳健、气息冷峻、人物克制而有余味的东方玄幻长篇连载。故事从边城药坊的开脉少年林砚与寄宿于赤铜残玦中的残魂昭离起手，外头是层层压顶的宗门与巡城秩序。以上偏好仅作氛围参考，请展开独立原创故事并保留自然呼吸。',
          initialCodex: [
            {
              category: 'character',
              title: '林砚',
              aliases: ['阿砚'],
              summary: '边城药坊少年，行事谨慎，当前开脉境。',
              alwaysActive: true,
            },
            {
              category: 'thread_anchor',
              title: '远古残碑',
              aliases: ['旧石碑'],
              summary: '多年前埋在城外荒坡的冷门旧物，常规章节不应被唤醒。',
              alwaysActive: false,
            },
            {
              category: 'thread_anchor',
              title: '赤铜残玦',
              aliases: ['铜玦'],
              summary: '林砚贴身佩戴的裂纹旧玉玦，内有微弱灵纹。',
              alwaysActive: false,
            },
          ],
        }),
      };
    }

    if (req.pluginId === 'harness.direct-stream-writer') {
      const m = req.dynamicUserPrompt.match(/第 (\d+) 章/);
      const chNum = m ? Number(m[1]) : 1;
      writerCalls.push({
        chapterNumber: chNum,
        stablePrefixPrompt: req.stablePrefixPrompt,
        dynamicUserPrompt: req.dynamicUserPrompt,
        maxTokens: req.maxTokens,
      });

      const body = makeLongChapterBody({
        chapterNumber: chNum,
        tag: activeTag,
        targetChars: options.chapterChars ?? 5259,
        earlyToken: options.earlyTokenByChapter?.[chNum],
        tailToken: options.tailTokenByChapter?.[chNum],
      });
      return {
        text: `# 第${chNum}章 照骨第${chNum}夜\n\n${body}`,
      };
    }

    if (req.pluginId === 'harness.async-scribe.extract') {
      const m = req.dynamicUserPrompt.match(/第 (\d+) 章/);
      const chNum = m ? Number(m[1]) : 1;
      return {
        text: JSON.stringify({
          chapterSummary: `第${chNum}章（${activeTag}）林砚夜行长街并试探局势，风声渐紧。`,
          codexUpserts: [],
          wovenReaderNoteIds: [],
          cliffhangerHook: `第${chNum}章末尾暗流逼近。`,
        }),
      };
    }

    if (req.pluginId === 'harness.adaptive-dispatcher') {
      return { text: '顺着当前风向自然推进。' };
    }

    throw new Error(`Unexpected model call: ${req.role}/${req.pluginId}`);
  });

  const started = await kernel.ctx.storyCrew.startEmpathyIntake('照骨渡天');
  const committed = await kernel.ctx.storyCrew.commitEmpathyIntake({
    sessionId: started.session.id,
    choices: [{ stepIndex: 1, optionId: 'o1' }],
  });

  return {
    kernel,
    projectId: committed.project.id,
    mainBranchId: committed.project.activeBranchId,
    writerCalls,
    setActiveTag(tag: string) {
      activeTag = tag;
    },
  };
}

async function waitForLookAheadReady(
  kernel: NovelHarnessKernel,
  projectId: string,
  branchId: string,
  targetChapterNumber: number,
): Promise<void> {
  for (let i = 0; i < 60; i++) {
    const status = kernel.lookAhead.getStatus(projectId, branchId);
    if (status.status === 'ready' && status.targetChapterNumber === targetChapterNumber) {
      return;
    }
    if (status.status === 'error') {
      throw new Error(`LookAhead failed: ${status.error}`);
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(
    `Timed out waiting for LookAhead chapter ${targetChapterNumber}; status=${JSON.stringify(
      kernel.lookAhead.getStatus(projectId, branchId),
    )}`,
  );
}

describe('v3 续写「近章全文」正式流程：自适应近章全文 / legacy_tail 回退 / 1~4章序列 / 分叉隔离 / 预算降级 / LookAhead 统一与异策略拒领', () => {
  const origMode = process.env.NOVEL_HARNESS_RECENT_PROSE_MODE;
  const origBudget = process.env.NOVEL_HARNESS_WRITER_CONTEXT_BUDGET_TOKENS;

  afterEach(() => {
    if (origMode === undefined) delete process.env.NOVEL_HARNESS_RECENT_PROSE_MODE;
    else process.env.NOVEL_HARNESS_RECENT_PROSE_MODE = origMode;

    if (origBudget === undefined) delete process.env.NOVEL_HARNESS_WRITER_CONTEXT_BUDGET_TOKENS;
    else process.env.NOVEL_HARNESS_WRITER_CONTEXT_BUDGET_TOKENS = origBudget;
  });

  it('1. 显式回退 legacy_tail 可完整复现 1800 字旧基线（保留回滚与对照能力）', async () => {
    process.env.NOVEL_HARNESS_RECENT_PROSE_MODE = 'legacy_tail';
    delete process.env.NOVEL_HARNESS_WRITER_CONTEXT_BUDGET_TOKENS;

    const { kernel, projectId, mainBranchId, writerCalls } = await setupV3PilotHarness({
      lookAheadEnabled: false,
      chapterChars: 5259,
    });

    try {
      const ch1 = await kernel.ctx.storyCrew.produceNextChapter(projectId, mainBranchId);
      const ch2 = await kernel.ctx.storyCrew.produceNextChapter(projectId, mainBranchId);
      const ch3 = await kernel.ctx.storyCrew.produceNextChapter(projectId, mainBranchId);

      expect(ch1.wordCount).toBeGreaterThanOrEqual(5000);
      expect(ch1.recentProseMode).toBe('legacy_tail');
      expect(ch2.recentProseMode).toBe('legacy_tail');
      expect(ch3.recentProseMode).toBe('legacy_tail');
      expect(writerCalls).toHaveLength(3);

      // Ch1 has no prior prose
      expect(writerCalls[0].dynamicUserPrompt).not.toContain('上文末尾原文');
      expect(writerCalls[0].dynamicUserPrompt).not.toContain('近章全文原文');

      // Ch2 & Ch3 follow exact 1800-char legacy tail (start markers truncated away, end markers preserved)
      expect(writerCalls[1].dynamicUserPrompt).toContain('=== 上文末尾原文（请自然衔接，切勿重复前文已写内容） ===');
      expect(writerCalls[1].dynamicUserPrompt).not.toContain('MAIN_CH1_START_MARKER');
      expect(writerCalls[1].dynamicUserPrompt).toContain('MAIN_CH1_END_MARKER');
      expect(writerCalls[1].dynamicUserPrompt).not.toContain('<<< 第1章原文开始');

      expect(writerCalls[2].dynamicUserPrompt).toContain('=== 上文末尾原文（请自然衔接，切勿重复前文已写内容） ===');
      expect(writerCalls[2].dynamicUserPrompt).not.toContain('MAIN_CH1_END_MARKER');
      expect(writerCalls[2].dynamicUserPrompt).not.toContain('MAIN_CH2_START_MARKER');
      expect(writerCalls[2].dynamicUserPrompt).toContain('MAIN_CH2_END_MARKER');
    } finally {
      await kernel.stop();
    }
  });

  it('2. 开关缺失时正式默认 recent_full：5259字规模下 1~4 章序列精确命中（无 -> 1全 -> 1+2全 -> 1+2+3全）、带界标、Codex 不因全文常驻唤醒、前缀缓存恒定', async () => {
    delete process.env.NOVEL_HARNESS_RECENT_PROSE_MODE;
    delete process.env.NOVEL_HARNESS_WRITER_CONTEXT_BUDGET_TOKENS;

    const { kernel, projectId, mainBranchId, writerCalls } = await setupV3PilotHarness({
      lookAheadEnabled: false,
      chapterChars: 5259,
      // Place dormant Codex entry "远古残碑" ONLY near the start of Ch1 & Ch2 (outside last 1600 chars)
      earlyTokenByChapter: { 1: '远古残碑', 2: '远古残碑' },
      // Place "赤铜残玦" inside the last 1600 chars of Ch2 so normal tail scan wakes ONLY it
      tailTokenByChapter: { 2: '赤铜残玦' },
    });

    try {
      // Seed the test Codex through the notebook as Ch0 now starts empty.
      await kernel.ctx.storyCrew.updateBranchWorkspace({
        projectId,
        branchId: mainBranchId,
        patch: { codex: [
          { id: 'stale-stele', category: 'thread_anchor', title: '远古残碑', lastMentionedChapter: 0 },
          { id: 'copper-jade', category: 'thread_anchor', title: '赤铜残玦', lastMentionedChapter: 0 },
        ] },
      });

      const ch1 = await kernel.ctx.storyCrew.produceNextChapter(projectId, mainBranchId);
      // Keep dormant item's lastMentionedChapter stale after Ch1/Ch2 to verify prose-scan isolation
      const fixDormantStale = async () => {
        const ws = (await kernel.ctx.storyCrew.getBranchWorkspace(projectId, mainBranchId)).workspace;
        const entry = ws.codex.find((c) => c.title === '远古残碑');
        if (entry) entry.lastMentionedChapter = 0;
        await kernel.ctx.storyCrew.updateBranchWorkspace({
          projectId,
          branchId: mainBranchId,
          patch: { codex: ws.codex },
        });
      };
      await fixDormantStale();

      const ch2 = await kernel.ctx.storyCrew.produceNextChapter(projectId, mainBranchId);
      await fixDormantStale();
      const ch3 = await kernel.ctx.storyCrew.produceNextChapter(projectId, mainBranchId);
      const ch4 = await kernel.ctx.storyCrew.produceNextChapter(projectId, mainBranchId);

      // Single-pass writer invocation per chapter
      expect(writerCalls).toHaveLength(4);
      expect(writerCalls.every((c) => c.maxTokens === 4400)).toBe(true);
      expect([ch1, ch2, ch3, ch4].every((c) => c.recentProseMode === 'recent_full')).toBe(true);

      // Prefix-cache invariant across all 4 chapters
      expect(writerCalls[0].stablePrefixPrompt).toBe(writerCalls[1].stablePrefixPrompt);
      expect(writerCalls[1].stablePrefixPrompt).toBe(writerCalls[2].stablePrefixPrompt);
      expect(writerCalls[2].stablePrefixPrompt).toBe(writerCalls[3].stablePrefixPrompt);

      // Ch1: no prior prose
      expect(writerCalls[0].dynamicUserPrompt).not.toContain('近章全文原文');
      expect(writerCalls[0].dynamicUserPrompt).not.toContain('上文末尾原文');

      // Ch2: full Ch1 with clear delimiters (no 1800 truncation!)
      const p2 = writerCalls[1].dynamicUserPrompt;
      expect(p2).toContain('=== 近章全文原文');
      expect(p2).toContain('<<< 第1章原文开始 | 第1章 照骨第1夜 >>>');
      expect(p2).toContain('MAIN_CH1_START_MARKER');
      expect(p2).toContain('MAIN_CH1_MID_MARKER');
      expect(p2).toContain('MAIN_CH1_END_MARKER');
      expect(p2).toContain('<<< 第1章原文结束 >>>');

      // Ch3: full Ch1 + full Ch2 in chronological order
      const p3 = writerCalls[2].dynamicUserPrompt;
      const idxCh1Start = p3.indexOf('<<< 第1章原文开始 | 第1章 照骨第1夜 >>>');
      const idxCh1End = p3.indexOf('<<< 第1章原文结束 >>>');
      const idxCh2Start = p3.indexOf('<<< 第2章原文开始 | 第2章 照骨第2夜 >>>');
      const idxCh2End = p3.indexOf('<<< 第2章原文结束 >>>');
      expect(idxCh1Start).toBeGreaterThan(-1);
      expect(idxCh1End).toBeGreaterThan(idxCh1Start);
      expect(idxCh2Start).toBeGreaterThan(idxCh1End);
      expect(idxCh2End).toBeGreaterThan(idxCh2Start);
      expect(p3).toContain('MAIN_CH1_START_MARKER');
      expect(p3).toContain('MAIN_CH1_END_MARKER');
      expect(p3).toContain('MAIN_CH2_START_MARKER');
      expect(p3).toContain('MAIN_CH2_MID_MARKER');
      expect(p3).toContain('MAIN_CH2_END_MARKER');

      // Codex isolation: "远古残碑" appeared in early Ch1/Ch2 full prose but MUST NOT wake in 02_codex!
      const codexSectionCh3 = p3.split('=== 近章全文原文')[0];
      expect(codexSectionCh3).not.toContain('远古残碑');
      expect(codexSectionCh3).toContain('赤铜残玦');

      // Ch4: all three complete chapters fit.
      const p4 = writerCalls[3].dynamicUserPrompt;
      expect(p4).toContain('<<< 第1章原文开始');
      expect(p4).toContain('MAIN_CH1_START_MARKER');
      expect(p4).toContain('<<< 第2章原文开始 | 第2章 照骨第2夜 >>>');
      expect(p4).toContain('MAIN_CH2_START_MARKER');
      expect(p4).toContain('MAIN_CH2_END_MARKER');
      expect(p4).toContain('<<< 第3章原文开始 | 第3章 照骨第3夜 >>>');
      expect(p4).toContain('MAIN_CH3_START_MARKER');
      expect(p4).toContain('MAIN_CH3_MID_MARKER');
      expect(p4).toContain('MAIN_CH3_END_MARKER');
      expect(p4).toContain('<<< 第3章原文结束 >>>');

      // Reader presentation mode strips internal recentProseMode metadata
      const readerDto = kernel.ctx.storyCrew.getProjectDetailForPresentation(projectId, 'reader');
      expect(readerDto.chapters[0].recentProseMode).toBeUndefined();
    } finally {
      await kernel.stop();
    }
  });

  it('3. 平行宇宙分叉：通过 getChapterLineage 严格只见祖先章与本分支章，绝不泄漏主线兄弟章', async () => {
    process.env.NOVEL_HARNESS_RECENT_PROSE_MODE = 'recent_full';
    delete process.env.NOVEL_HARNESS_WRITER_CONTEXT_BUDGET_TOKENS;

    const { kernel, projectId, mainBranchId, writerCalls, setActiveTag } =
      await setupV3PilotHarness({
        lookAheadEnabled: false,
        chapterChars: 3600,
        chapterTag: 'MAIN',
      });

    try {
      await kernel.ctx.storyCrew.produceNextChapter(projectId, mainBranchId);
      const mainCh2 = await kernel.ctx.storyCrew.produceNextChapter(projectId, mainBranchId);
      // Advance main branch to Ch3 & Ch4 BEFORE forking at Ch2
      await kernel.ctx.storyCrew.produceNextChapter(projectId, mainBranchId);
      await kernel.ctx.storyCrew.produceNextChapter(projectId, mainBranchId);

      const { branch: altBranch } = await kernel.ctx.storyCrew.forkParallelUniverse({
        projectId,
        fromChapterId: mainCh2.id,
        branchName: '第二章改命线',
        hypothesis: '林砚在第二章结尾折返药坊',
        autoProduceFirstChapter: false,
      });

      setActiveTag('FORK');
      const altCh3 = await kernel.ctx.storyCrew.produceNextChapter(projectId, altBranch.id);
      const altCh4 = await kernel.ctx.storyCrew.produceNextChapter(projectId, altBranch.id);
      expect(altCh3.chapterNumber).toBe(3);
      expect(altCh4.chapterNumber).toBe(4);

      const promptAlt3 = writerCalls[4].dynamicUserPrompt;
      const promptAlt4 = writerCalls[5].dynamicUserPrompt;

      // Fork Ch3 sees ONLY ancestor Main Ch1 + Main Ch2 (ZERO Main Ch3 / Ch4 leakage)
      expect(promptAlt3).toContain('MAIN_CH1_START_MARKER');
      expect(promptAlt3).toContain('MAIN_CH2_START_MARKER');
      expect(promptAlt3).not.toContain('MAIN_CH3_START_MARKER');
      expect(promptAlt3).not.toContain('MAIN_CH4_START_MARKER');

      // Fork Ch4 sees both ancestors and Fork Ch3 (ZERO Main Ch3 / Ch4)
      expect(promptAlt4).toContain('MAIN_CH1_START_MARKER');
      expect(promptAlt4).toContain('MAIN_CH2_START_MARKER');
      expect(promptAlt4).toContain('FORK_CH3_START_MARKER');
      expect(promptAlt4).toContain('FORK_CH3_END_MARKER');
      expect(promptAlt4).not.toContain('MAIN_CH3_START_MARKER');
      expect(promptAlt4).not.toContain('MAIN_CH4_START_MARKER');
    } finally {
      await kernel.stop();
    }
  });

  it('4. 预算降级：紧预算先让出早章保最近章全文；极紧预算再缩最近章末尾衔接，始终保住 4400 输出额度', async () => {
    process.env.NOVEL_HARNESS_RECENT_PROSE_MODE = 'recent_full';

    const { kernel, projectId, mainBranchId, writerCalls } = await setupV3PilotHarness({
      lookAheadEnabled: false,
      chapterChars: 5259,
    });

    try {
      // Produce Ch1 & Ch2 under default conservative window (16384)
      delete process.env.NOVEL_HARNESS_WRITER_CONTEXT_BUDGET_TOKENS;
      await kernel.ctx.storyCrew.produceNextChapter(projectId, mainBranchId);
      await kernel.ctx.storyCrew.produceNextChapter(projectId, mainBranchId);

      // Stage A: Tighten budget to 11,500 tokens -> 2 full chapters (~10,600 chars) exceed budget,
      // so Ch1 MUST be yielded first while Ch2 stays 100% FULL!
      process.env.NOVEL_HARNESS_WRITER_CONTEXT_BUDGET_TOKENS = '11500';
      await kernel.ctx.storyCrew.produceNextChapter(projectId, mainBranchId);
      const call3 = writerCalls[2];
      expect(call3.dynamicUserPrompt).not.toContain('<<< 第1章原文开始');
      expect(call3.dynamicUserPrompt).not.toContain('MAIN_CH1_START_MARKER');
      expect(call3.dynamicUserPrompt).toContain('<<< 第2章原文开始 | 第2章 照骨第2夜 >>>');
      expect(call3.dynamicUserPrompt).toContain('MAIN_CH2_START_MARKER');
      expect(call3.dynamicUserPrompt).toContain('MAIN_CH2_END_MARKER');
      expect(call3.dynamicUserPrompt).toContain('<<< 第2章原文结束 >>>');
      const estTokensCall3 = Math.ceil(
        (call3.stablePrefixPrompt.length + call3.dynamicUserPrompt.length) / 1.4,
      );
      expect(estTokensCall3 + 4400).toBeLessThanOrEqual(11500);

      // Stage B: Tighten budget further to 7,800 tokens -> even single Ch3 (5259 chars) exceeds remaining
      // prose budget, so Ch2 is yielded AND Ch3 degrades to bounded tail excerpt preserving 4400 output!
      process.env.NOVEL_HARNESS_WRITER_CONTEXT_BUDGET_TOKENS = '7800';
      await kernel.ctx.storyCrew.produceNextChapter(projectId, mainBranchId);
      const call4 = writerCalls[3];
      expect(call4.dynamicUserPrompt).not.toContain('MAIN_CH2_START_MARKER');
      expect(call4.dynamicUserPrompt).toContain('<<< 第3章末尾节选开始');
      expect(call4.dynamicUserPrompt).not.toContain('MAIN_CH3_START_MARKER');
      expect(call4.dynamicUserPrompt).toContain('MAIN_CH3_END_MARKER');
      expect(call4.dynamicUserPrompt).toContain('<<< 第3章末尾节选结束 >>>');
      const estTokensCall4 = Math.ceil(
        (call4.stablePrefixPrompt.length + call4.dynamicUserPrompt.length) / 1.4,
      );
      expect(estTokensCall4 + 4400).toBeLessThanOrEqual(7800);
    } finally {
      await kernel.stop();
    }
  });

  it('5. LookAhead 预拍走同一装配入口；模式热切换与缺失标记的旧 SQLite 预拍缓存均被安全拒领重拍', async () => {
    process.env.NOVEL_HARNESS_RECENT_PROSE_MODE = 'recent_full';
    delete process.env.NOVEL_HARNESS_WRITER_CONTEXT_BUDGET_TOKENS;

    const { kernel, projectId, mainBranchId, writerCalls } = await setupV3PilotHarness({
      lookAheadEnabled: true,
      chapterChars: 3800,
    });

    try {
      // Foreground Ch1 -> ColdPath automatically triggers LookAhead for Ch2 under `recent_full`
      const ch1 = await kernel.ctx.storyCrew.produceNextChapter(projectId, mainBranchId);
      await waitForLookAheadReady(kernel, projectId, mainBranchId, 2);

      // Assert LookAhead Ch2 prompt passed through the EXACT same recent_full assembly!
      expect(writerCalls).toHaveLength(2);
      expect(writerCalls[1].chapterNumber).toBe(2);
      expect(writerCalls[1].dynamicUserPrompt).toContain('<<< 第1章原文开始 | 第1章 照骨第1夜 >>>');
      expect(writerCalls[1].dynamicUserPrompt).toContain('MAIN_CH1_START_MARKER');
      expect(writerCalls[1].dynamicUserPrompt).toContain('MAIN_CH1_END_MARKER');

      // Same mode -> claiming Ch2 hits preproduced cache with ZERO extra writer calls for Ch2
      // (Note: claiming Ch2 synchronously schedules LookAhead for Ch3.)
      const ch2 = await kernel.ctx.storyCrew.produceNextChapterStream(projectId, {
        branchId: mainBranchId,
      });
      expect(ch2.isPreproduced).toBe(true);
      expect(ch2.recentProseMode).toBe('recent_full');
      expect(writerCalls.filter((c) => c.chapterNumber === 2)).toHaveLength(1);

      // Wait for LookAhead Ch3 (preproduced under `recent_full` with Ch1+Ch2 full)
      await waitForLookAheadReady(kernel, projectId, mainBranchId, 3);
      const ch3CallsBeforeSwitch = writerCalls.filter((c) => c.chapterNumber === 3);
      expect(ch3CallsBeforeSwitch).toHaveLength(1);
      expect(ch3CallsBeforeSwitch[0].dynamicUserPrompt).toContain('MAIN_CH1_START_MARKER');
      expect(ch3CallsBeforeSwitch[0].dynamicUserPrompt).toContain('MAIN_CH2_START_MARKER');

      // Hot-switch mode from `recent_full` -> `legacy_tail` BEFORE claiming Ch3:
      // Must REJECT the stale `recent_full` preproduced chapter and regenerate live under `legacy_tail`!
      process.env.NOVEL_HARNESS_RECENT_PROSE_MODE = 'legacy_tail';
      const ch3 = await kernel.ctx.storyCrew.produceNextChapter(projectId, mainBranchId);
      expect(ch3.isPreproduced).toBe(false);
      expect(ch3.recentProseMode).toBe('legacy_tail');
      const ch3CallsAfterSwitch = writerCalls.filter((c) => c.chapterNumber === 3);
      expect(ch3CallsAfterSwitch).toHaveLength(2);
      expect(ch3CallsAfterSwitch[1].dynamicUserPrompt).toContain(
        '=== 上文末尾原文（请自然衔接，切勿重复前文已写内容） ===',
      );
      expect(ch3CallsAfterSwitch[1].dynamicUserPrompt).not.toContain('MAIN_CH2_START_MARKER');

      // Simulate a pre-P0 legacy SQLite preproduced row (missing `recentProseMode` field!) for Ch4
      await waitForLookAheadReady(kernel, projectId, mainBranchId, 4);
      const rev = kernel.canon.getBranchRevision(mainBranchId);
      const untaggedLegacyPreproduced: ChapterNode = {
        ...structuredClone(ch3),
        id: 'ch_legacy_untagged_4',
        parentChapterId: ch3.id,
        chapterNumber: 4,
        title: '第4章 旧缓存章',
        isPreproduced: true,
      };
      delete untaggedLegacyPreproduced.recentProseMode;
      kernel.canon.savePreproducedChapter(
        projectId,
        mainBranchId,
        ch3.id,
        rev,
        untaggedLegacyPreproduced,
      );

      // Switch to default `recent_full` (unset env) -> untagged legacy cache MUST be rejected!
      delete process.env.NOVEL_HARNESS_RECENT_PROSE_MODE;
      const ch4CallsBefore = writerCalls.filter((c) => c.chapterNumber === 4).length;
      const ch4 = await kernel.ctx.storyCrew.produceNextChapter(projectId, mainBranchId);
      expect(ch4.id).not.toBe('ch_legacy_untagged_4');
      expect(ch4.isPreproduced).toBe(false);
      expect(ch4.recentProseMode).toBe('recent_full');
      const ch4CallsAfter = writerCalls.filter((c) => c.chapterNumber === 4);
      expect(ch4CallsAfter).toHaveLength(ch4CallsBefore + 1);
      const promptCh4 = ch4CallsAfter[ch4CallsAfter.length - 1].dynamicUserPrompt;
      expect(promptCh4).toContain('MAIN_CH2_START_MARKER');
      expect(promptCh4).toContain('MAIN_CH3_START_MARKER');
      expect(promptCh4).toContain('MAIN_CH1_START_MARKER');

      // Legacy prose metadata is still accepted in legacy_tail mode when the generation fingerprint matches.
      process.env.NOVEL_HARNESS_RECENT_PROSE_MODE = 'legacy_tail';
      kernel.ctx.storyCrew.triggerLookAhead(projectId, mainBranchId, ch4);
      await waitForLookAheadReady(kernel, projectId, mainBranchId, 5);
      const rev5 = kernel.canon.getBranchRevision(mainBranchId);
      const untaggedCh5: ChapterNode = {
        ...structuredClone(ch4),
        id: 'ch_legacy_untagged_5',
        parentChapterId: ch4.id,
        chapterNumber: 5,
        title: '第5章 兼容旧缓存章',
        isPreproduced: true,
        generationFingerprint: kernel.router.getLookAheadGenerationFingerprint({ recentProseMode: 'legacy_tail' }),
      };
      delete untaggedCh5.recentProseMode;
      kernel.canon.savePreproducedChapter(projectId, mainBranchId, ch4.id, rev5, untaggedCh5);

      const ch5CallsBefore = writerCalls.filter((c) => c.chapterNumber === 5).length;
      const ch5 = await kernel.ctx.storyCrew.produceNextChapterStream(projectId, {
        branchId: mainBranchId,
      });
      expect(ch5.id).toBe('ch_legacy_untagged_5');
      expect(ch5.isPreproduced).toBe(true);
      expect(writerCalls.filter((c) => c.chapterNumber === 5)).toHaveLength(ch5CallsBefore);

      // Verify ch1 was preserved untouched
      expect(ch1.chapterNumber).toBe(1);
    } finally {
      await kernel.stop();
    }
  });
});
