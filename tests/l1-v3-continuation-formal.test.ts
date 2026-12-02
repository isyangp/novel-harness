import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ChapterNode, ReferenceBundle, StoryWorkspaceSnapshot } from '@novel-harness/contracts';
import {
  assessBookVoiceEstablishment,
  selectAdaptiveReferences,
  selectExcerptSegmentForBudget,
  storyCrewBundlePlugin,
  verifyQuoteAgainstProse,
} from '@novel-harness/crew';
import { NovelHarnessKernel, ProviderRequestError } from '@novel-harness/kernel';
import { createNovelHarnessServer } from '../apps/server/src/index.js';

interface CapturedWriterCall {
  chapterNumber: number;
  stablePrefixPrompt: string;
  dynamicUserPrompt: string;
}

async function waitForLookAheadReady(
  kernel: NovelHarnessKernel,
  projectId: string,
  branchId: string,
  targetChapterNumber: number,
): Promise<void> {
  for (let i = 0; i < 80; i++) {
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

describe('v3 续写正式流程全链路回归（厚摘要与原话核对 / 模型换卷收窄一章与可恢复归档 / 旧词条召回与人工优先 / creativeBrief+referenceBundle.items 场景适配、读者纠偏、预拍一致与读者隔离 / 冷路径容错）', () => {
  const origMode = process.env.NOVEL_HARNESS_RECENT_PROSE_MODE;
  const origBudget = process.env.NOVEL_HARNESS_WRITER_CONTEXT_BUDGET_TOKENS;

  afterEach(() => {
    if (origMode === undefined) delete process.env.NOVEL_HARNESS_RECENT_PROSE_MODE;
    else process.env.NOVEL_HARNESS_RECENT_PROSE_MODE = origMode;

    if (origBudget === undefined) delete process.env.NOVEL_HARNESS_WRITER_CONTEXT_BUDGET_TOKENS;
    else process.env.NOVEL_HARNESS_WRITER_CONTEXT_BUDGET_TOKENS = origBudget;
  });

  it('1. 关键原话正文核对（精确/归一回填真实切片/拒绝编造）+ 厚摘要与充实人物详情透传下一章主笔', async () => {
    delete process.env.NOVEL_HARNESS_RECENT_PROSE_MODE;

    // Pure unit checks for verifyQuoteAgainstProse
    const sampleProse =
      '雨声拍打在檐下石阶上。林砚低头把断剑插回鞘里，头也不回道：“欠他的那半条命，今夜先还三成，剩下的去北境清算。”\n\n昭离在袖中冷哼了一声。';

    const exact = verifyQuoteAgainstProse(
      '“欠他的那半条命，今夜先还三成，剩下的去北境清算。”',
      sampleProse,
    );
    expect(exact).toEqual({
      verified: true,
      quote: '“欠他的那半条命，今夜先还三成，剩下的去北境清算。”',
      matchMode: 'exact',
    });

    // Normalized punctuation/whitespace match MUST backfill real substring from prose
    const normalized = verifyQuoteAgainstProse(
      '"欠他的那半条命, 今夜先还三成, 剩下的去北境清算."',
      sampleProse,
    );
    expect(normalized.verified).toBe(true);
    if (normalized.verified) {
      expect(normalized.matchMode).toBe('normalized');
      expect(normalized.quote).toBe('“欠他的那半条命，今夜先还三成，剩下的去北境清算。”');
    }

    // Hallucinated / paraphrased quote MUST be rejected
    const fake = verifyQuoteAgainstProse('“我林砚发誓今夜必斩强敌于马下！”', sampleProse);
    expect(fake.verified).toBe(false);

    // Full pipeline verification: Scribe returns 1 exact quote, 1 normalized quote, and 1 hallucinated quote
    const kernel = new NovelHarnessKernel({ dbPath: ':memory:' });
    await kernel.ctx.plugin(storyCrewBundlePlugin);
    await kernel.start();
    kernel.router.updateConfig({
      lookAheadEnabled: false,
      activeProfile: 'webnovel-flow',
      pipelineVersion: 'v3',
    });
    kernel.router.applyGlobalProvider('agent_bridge', 'quote-verify-test');

    const writerCalls: CapturedWriterCall[] = [];
    kernel.router.setCustomInvoker(async (req) => {
      if (req.pluginId === 'crew.empathy-intake.start') {
        return {
          text: JSON.stringify({
            steps: [
              {
                stepIndex: 1,
                gentleQuestion: '选一段最贴合心境的气韵片段？',
                allowSkipLabel: '随缘，直接翻开第一页',
                options: [
                  { id: 'o1', excerpt: '雨夜破庙一灯如豆，少年低头擦干断剑上的泥水。' },
                  { id: 'o2', excerpt: '风雪北境旧账未清，袖中残玉微微发烫。' },
                ],
              },
            ],
          }),
        };
      }
      if (req.pluginId === 'crew.empathy-intake.commit') {
        return {
          text: JSON.stringify({
            bookTitle: '断剑北行',
            epigraph: '旧债未清，灯火不熄。',
            worldStage: '东方玄幻',
            soulMd:
              '这是一部冷峻克制、重视人物承诺与伏笔回收的东方玄幻长篇连载。少年林砚与寄身玉玦的昭离在边城相依为命，带着未清旧账踏入巡星司与宗门交织的乱局。请保持自然呼吸与清晰人物因果，不要刻意说教。',
            initialCodex: [
              {
                category: 'character',
                title: '林砚',
                aliases: ['阿砚'],
                summary: '边城药坊少年。',
                alwaysActive: true,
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
        });
        const filler = '青石长街雨声渐密，油纸伞沿水珠连成细线，远巷更鼓在寒雾里闷声响过。'.repeat(14);
        return {
          text: `# 第${chNum}章 雨夜定约\n\n${sampleProse}\n\n${filler}`,
        };
      }
      if (req.pluginId === 'harness.async-scribe.extract') {
        const m = req.dynamicUserPrompt.match(/第 (\d+) 章/);
        const chNum = m ? Number(m[1]) : 1;
        return {
          text: JSON.stringify({
            chapterSummary:
              `第${chNum}章厚摘要：林砚在边城雨夜收起断剑，向昭离立下今夜先还三成、余债赴北境清算的硬誓；左肩旧伤未愈，手里只剩半枚赤铜残玦与三两碎银，巡星司暗哨已在巷口盯梢。`,
            chapterKeyQuotes: [
              {
                quote: '"欠他的那半条命, 今夜先还三成, 剩下的去北境清算."',
                note: '北境清算誓言',
              },
              {
                quote: '“这是一句模型胡编的假原话，正文里根本不存在。”',
                note: '编造测试',
              },
            ],
            codexUpserts: [
              {
                category: 'character',
                title: '林砚',
                aliases: ['阿砚'],
                summary: '边城药坊少年，左肩带伤，立誓赴北境清算旧债。',
                detail:
                  '持有断剑与半枚赤铜残玦，囊中仅余三两碎银；表面冷淡实则极重旧诺，与袖中昭离互相兜底。',
                keyQuotes: [
                  '“欠他的那半条命，今夜先还三成，剩下的去北境清算。”',
                  '“绝对不存在的编造台词会被系统直接丢弃！”',
                ],
                alwaysActive: true,
                status: 'active',
              },
            ],
            wovenReaderNoteIds: [],
            cliffhangerHook: '巷口暗哨的灯笼忽明忽暗。',
            volumeTransition: { shouldTransition: false },
          }),
        };
      }
      throw new Error(`Unexpected call: ${req.role}/${req.pluginId}`);
    });

    try {
      const started = await kernel.ctx.storyCrew.startEmpathyIntake('断剑北行');
      const committed = await kernel.ctx.storyCrew.commitEmpathyIntake({
        sessionId: started.session.id,
        choices: [{ stepIndex: 1, optionId: 'o1' }],
      });
      const projectId = committed.project.id;
      const branchId = committed.project.activeBranchId;

      const ch1 = await kernel.ctx.storyCrew.produceNextChapter(projectId, branchId);
      const ws1 = ch1.worldSnapshot.workspace!;

      // Chapter summary carries verified verbatim quote (backfilled from prose) with chapterNumber & chapterId,
      // and strictly drops the hallucinated quote!
      const sum1 = ws1.recentSummaries[0];
      expect(sum1.summary).toContain('左肩旧伤未愈');
      expect(sum1.keyQuotes).toHaveLength(1);
      expect(sum1.keyQuotes?.[0]).toMatchObject({
        chapterNumber: 1,
        chapterId: ch1.id,
        quote: '“欠他的那半条命，今夜先还三成，剩下的去北境清算。”',
        matchMode: 'normalized',
      });

      // Codex entry carries enriched `detail` + verified quote with chapterNumber, zero hallucinated quotes!
      const lead = ws1.codex.find((c) => c.title === '林砚')!;
      expect(lead.detail).toContain('半枚赤铜残玦');
      expect(lead.keyQuotes).toHaveLength(1);
      expect(lead.keyQuotes?.[0]).toMatchObject({
        chapterNumber: 1,
        chapterId: ch1.id,
        quote: '“欠他的那半条命，今夜先还三成，剩下的去北境清算。”',
        matchMode: 'exact',
      });

      // Chapter 2 keeps Codex detail and the verified quote. Full Ch1 replaces its summary.
      await kernel.ctx.storyCrew.produceNextChapter(projectId, branchId);
      const promptCh2 = writerCalls[1].dynamicUserPrompt;
      expect(promptCh2).not.toContain('左肩旧伤未愈');
      expect(promptCh2).toContain('半枚赤铜残玦');
      expect(promptCh2).toContain('[第1章]「“欠他的那半条命，今夜先还三成，剩下的去北境清算。”」');
      expect(promptCh2).not.toContain('编造');
    } finally {
      await kernel.stop();
    }
  });

  it('2. 取消 6 章硬切 + 模型在第 8 章判定换卷：归档入可恢复 archivedVolumes、LookAhead 预拍第 9 章同收窄为 1 章、异窗口缓存拒领、第 10 章恢复自适应全文窗口、支持一键恢复归档', async () => {
    delete process.env.NOVEL_HARNESS_RECENT_PROSE_MODE;
    delete process.env.NOVEL_HARNESS_WRITER_CONTEXT_BUDGET_TOKENS;

    const kernel = new NovelHarnessKernel({ dbPath: ':memory:' });
    await kernel.ctx.plugin(storyCrewBundlePlugin);
    await kernel.start();
    kernel.router.updateConfig({
      lookAheadEnabled: true,
      activeProfile: 'webnovel-flow',
      pipelineVersion: 'v3',
    });
    kernel.router.applyGlobalProvider('agent_bridge', 'volume-shift-lookahead');

    const writerCalls: CapturedWriterCall[] = [];
    kernel.router.setCustomInvoker(async (req) => {
      if (req.pluginId === 'crew.empathy-intake.start') {
        return {
          text: JSON.stringify({
            steps: [
              {
                stepIndex: 1,
                gentleQuestion: '选一段最贴合本卷的开局氛围？',
                allowSkipLabel: '随缘，直接翻开第一页',
                options: [
                  { id: 'o1', excerpt: '城门将闭，孤客提灯立于青石风雪之中。' },
                  { id: 'o2', excerpt: '寒风起处长街独行，袖里密信尚未启封。' },
                ],
              },
            ],
          }),
        };
      }
      if (req.pluginId === 'crew.empathy-intake.commit') {
        return {
          text: JSON.stringify({
            bookTitle: '长风渡卷',
            epigraph: '一卷落幕，新风自起。',
            worldStage: '东方玄幻',
            soulMd:
              '这是一部长篇玄幻连载，围绕边城少年剑客沈归离开旧城、跨越关隘进入中原新舞台的成长旅程展开。前卷着重边城暗线追查，后卷顺势推开更大格局。请保持清晰人物因果与细腻节奏。',
            initialCodex: [
              {
                category: 'character',
                title: '沈归',
                aliases: ['阿归'],
                summary: '边城少年剑客。',
                alwaysActive: true,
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
        });
        const quote = `“第${chNum}章的关隘风声已经变了，前面绝不是旧城格局。”`;
        const body = `VOL_CH${chNum}_START：沈归提灯穿过青石长街，${quote}。` + '夜色渐沉，长街瓦檐落雪，双方试探升级并引发冲突危机。'.repeat(16) + `VOL_CH${chNum}_END。`;
        return { text: `# 第${chNum}章 关隘第${chNum}夜\n\n${body}` };
      }
      if (req.pluginId === 'harness.async-scribe.extract') {
        const m = req.dynamicUserPrompt.match(/第 (\d+) 章/);
        const chNum = m ? Number(m[1]) : 1;
        return {
          text: JSON.stringify({
            chapterSummary: `第${chNum}章厚摘要：沈归在边城遭遇追杀冲突并查清关隘线报，实力再进一步。`,
            chapterKeyQuotes: [
              { quote: `“第${chNum}章的关隘风声已经变了，前面绝不是旧城格局。”` },
            ],
            codexUpserts:
              chNum === 2
                ? [
                    {
                      category: 'character',
                      title: '旧城驿卒',
                      aliases: ['老驿卒'],
                      summary: '已交付密信并退休离场的旧城驿卒。',
                      status: 'resolved',
                    },
                  ]
                : [],
            wovenReaderNoteIds: [],
            cliffhangerHook: `第${chNum}章尾声，新风扑面。`,
            volumeTransition:
              chNum === 8
                ? {
                    shouldTransition: true,
                    reason: '第一卷边城追查彻底落幕，沈归出关踏入中原新舞台。',
                    volumeTitle: '边城孤灯',
                  }
                : { shouldTransition: false },
          }),
        };
      }
      if (req.pluginId === 'harness.async-scribe.compact') {
        return {
          text: JSON.stringify({
            milestone:
              '沈归于边城连破追杀查清关隘暗线，得到老驿卒密信后正式离城出关，迈向中原新舞台。',
          }),
        };
      }
      if (req.pluginId === 'harness.adaptive-dispatcher') {
        return { text: '边城一卷已收束，下一章可顺势推开中原新舞台与新空气。' };
      }
      throw new Error(`Unexpected call: ${req.role}/${req.pluginId}`);
    });

    try {
      const started = await kernel.ctx.storyCrew.startEmpathyIntake('长风渡卷');
      const committed = await kernel.ctx.storyCrew.commitEmpathyIntake({
        sessionId: started.session.id,
        choices: [{ stepIndex: 1, optionId: 'o1' }],
      });
      const projectId = committed.project.id;
      const branchId = committed.project.activeBranchId;

      // Advance through Ch 7 (well past old hardcoded 6-chapter limit!)
      const chapters: ChapterNode[] = [];
      for (let i = 1; i <= 7; i++) {
        chapters.push(await kernel.ctx.storyCrew.produceNextChapter(projectId, branchId));
      }
      expect(chapters[5].compactionTriggered).toBe(false);
      expect(chapters[6].compactionTriggered).toBe(false);
      const wsAfter7 = (await kernel.ctx.storyCrew.getBranchWorkspace(projectId, branchId)).workspace;
      expect(wsAfter7.recentSummaries).toHaveLength(7);
      expect(wsAfter7.archivedVolumes ?? []).toHaveLength(0);

      // Ch 7 writer prompt still received full 2 chapters (Ch 5 + Ch 6)
      const ch7Call = writerCalls.filter((c) => c.chapterNumber === 7).pop()!;
      expect(ch7Call.dynamicUserPrompt).toContain('VOL_CH5_START');
      expect(ch7Call.dynamicUserPrompt).toContain('VOL_CH6_START');

      // Produce Ch 8 -> model judges volume transition!
      const ch8 = await kernel.ctx.storyCrew.produceNextChapter(projectId, branchId);
      expect(ch8.compactionTriggered).toBe(true);
      expect(ch8.volumeTransitionTriggered).toBe(true);
      const wsAfter8 = (await kernel.ctx.storyCrew.getBranchWorkspace(projectId, branchId)).workspace;
      expect(wsAfter8.recentProseWindowChapters).toBe(1);
      expect(wsAfter8.recentSummaries).toHaveLength(1);
      expect(wsAfter8.recentSummaries[0].chapterNumber).toBe(8);
      expect(wsAfter8.archivedVolumes).toHaveLength(1);
      expect(wsAfter8.archivedVolumes![0].fromChapter).toBe(1);
      expect(wsAfter8.archivedVolumes![0].toChapter).toBe(7);
      expect(wsAfter8.archivedVolumes![0].summaries).toHaveLength(7);
      expect(wsAfter8.codex.find((c) => c.title === '旧城驿卒')?.status).toBe('archived');

      // Wait for LookAhead Ch 9 -> MUST also narrow to 1 chapter (ONLY Ch 8, NOT Ch 7)!
      await waitForLookAheadReady(kernel, projectId, branchId, 9);
      const lookAheadCh9Call = writerCalls.filter((c) => c.chapterNumber === 9)[0];
      expect(lookAheadCh9Call).toBeDefined();
      expect(lookAheadCh9Call.dynamicUserPrompt).toContain('收窄为最近 1 章原文');
      expect(lookAheadCh9Call.dynamicUserPrompt).toContain('VOL_CH8_START');
      expect(lookAheadCh9Call.dynamicUserPrompt).not.toContain('VOL_CH7_START');

      // Verify stale-window guard: overwrite preproduced Ch 9 with wrong window=2 -> MUST reject & regenerate with window=1!
      const rev8 = kernel.canon.getBranchRevision(branchId);
      const badWindowPreproduced: ChapterNode = {
        ...structuredClone(ch8),
        id: 'ch_stale_window2_ch9',
        parentChapterId: ch8.id,
        chapterNumber: 9,
        title: '第9章 错误2章窗口缓存',
        isPreproduced: true,
        generationFingerprint: kernel.router.getLookAheadGenerationFingerprint(),
        recentProseMode: 'recent_full',
        recentProseWindowChapters: 2,
      };
      kernel.canon.savePreproducedChapter(projectId, branchId, ch8.id, rev8, badWindowPreproduced);

      const ch9 = await kernel.ctx.storyCrew.produceNextChapter(projectId, branchId);
      expect(ch9.id).not.toBe('ch_stale_window2_ch9');
      expect(ch9.recentProseWindowChapters).toBe(1);
      const liveCh9Call = writerCalls.filter((c) => c.chapterNumber === 9).pop()!;
      expect(liveCh9Call.dynamicUserPrompt).toContain('VOL_CH8_START');
      expect(liveCh9Call.dynamicUserPrompt).not.toContain('VOL_CH7_START');

      // After Ch 9 finishes, the adaptive window can include archived prose again.
      const wsAfter9 = (await kernel.ctx.storyCrew.getBranchWorkspace(projectId, branchId)).workspace;
      expect(wsAfter9.recentProseWindowChapters).toBeUndefined();

      await waitForLookAheadReady(kernel, projectId, branchId, 10);
      const ch10Call = writerCalls.filter((c) => c.chapterNumber === 10)[0];
      expect(ch10Call.dynamicUserPrompt).toContain('VOL_CH8_START');
      expect(ch10Call.dynamicUserPrompt).toContain('VOL_CH9_START');
      expect(ch10Call.dynamicUserPrompt).toContain('VOL_CH7_START');
      const ch10 = await kernel.ctx.storyCrew.produceNextChapter(projectId, branchId);
      expect(ch10.isPreproduced).toBe(true);
      expect(ch10.recentProseWindowChapters).toBe(8);

      // Recoverable archive restore: restore the folded Volume 1 back into workspace!
      const archiveId = wsAfter8.archivedVolumes![0].id;
      const restored = await kernel.ctx.storyCrew.restoreArchivedVolume({
        projectId,
        branchId,
        archiveId,
      });
      expect(restored.restoredVolume?.id).toBe(archiveId);
      expect(restored.workspace.archivedVolumes ?? []).toHaveLength(0);
      expect(restored.workspace.recentSummaries.map((s) => s.chapterNumber)).toEqual([
        1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
      ]);
      // Restored summaries kept their verified quotes intact!
      expect(restored.workspace.recentSummaries[0].keyQuotes?.[0]?.quote).toContain('第1章的关隘风声');
      expect(wsAfter8.archivedVolumes![0].archivedCodexEntries).toContainEqual({
        id: wsAfter8.codex.find((c) => c.title === '旧城驿卒')!.id,
        previousStatus: 'resolved',
      });
      expect(restored.workspace.codex.find((c) => c.title === '旧城驿卒')?.status).toBe('resolved');
    } finally {
      await kernel.stop();
    }
  });

  it('3. 旧/已归档词条按需召回与自动复燃 + 人工编辑优先（后台 Scribe/换卷归档/Dispatcher 不得覆写或清空手写内容）', async () => {
    delete process.env.NOVEL_HARNESS_RECENT_PROSE_MODE;

    const kernel = new NovelHarnessKernel({ dbPath: ':memory:' });
    await kernel.ctx.plugin(storyCrewBundlePlugin);
    await kernel.start();
    kernel.router.updateConfig({
      lookAheadEnabled: false,
      activeProfile: 'webnovel-flow',
      pipelineVersion: 'v3',
    });
    kernel.router.applyGlobalProvider('agent_bridge', 'recall-and-manual-precedence');

    const writerCalls: CapturedWriterCall[] = [];
    let mentionArchivedNpcInProse = false;
    let triggerVolumeTransitionNext = false;

    kernel.router.setCustomInvoker(async (req) => {
      if (req.pluginId === 'crew.empathy-intake.start') {
        return {
          text: JSON.stringify({
            steps: [
              {
                stepIndex: 1,
                gentleQuestion: '选一段最动人的江湖气韵？',
                allowSkipLabel: '随缘，直接翻开第一页',
                options: [
                  { id: 'o1', excerpt: '巷尾铁炉余烬未冷，老铁匠敲打着十年前的旧刀。' },
                  { id: 'o2', excerpt: '长街夜雨敲窗，故人重逢却先递来一碗热酒。' },
                ],
              },
            ],
          }),
        };
      }
      if (req.pluginId === 'crew.empathy-intake.commit') {
        return {
          text: JSON.stringify({
            bookTitle: '炉火旧盟',
            epigraph: '旧人重逢，炉火未冷。',
            worldStage: '武侠玄幻',
            soulMd:
              '这是一部人物羁绊绵长、旧物旧人会在关键时刻重回舞台的长篇武侠玄幻连载。主角林砚背负旧日盟约行走江湖，巷尾故人与旧物皆有回响。请自然写活人物互动、分寸与江湖规矩。',
            initialCodex: [
              {
                category: 'character',
                title: '林砚',
                aliases: ['阿砚'],
                summary: '主角初始简介。',
                alwaysActive: true,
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
        });
        const npcLine = mentionArchivedNpcInProse
          ? '巷尾铁匠铺亮起红光，当年隐退的周铁匠提着铁钳走出来，一眼认出了林砚腰间的旧刀。'
          : '长街寂静无声，林砚独自踩着雨水穿过北巷，心中盘算着明日行程。';
        const body = `${npcLine}\n\n` + '风雪压檐，檐角铜铃微响，冲突暗流在城西集聚，新的危机正在酝酿。'.repeat(16);
        return { text: `# 第${chNum}章 夜行第${chNum}回\n\n${body}` };
      }
      if (req.pluginId === 'harness.async-scribe.extract') {
        const m = req.dynamicUserPrompt.match(/第 (\d+) 章/);
        const chNum = m ? Number(m[1]) : 1;
        return {
          text: JSON.stringify({
            chapterSummary: `第${chNum}章：林砚夜行探查城西冲突危机，局势进一步收紧。`,
            codexUpserts: [
              // Model tries to overwrite human-edited 林砚 & human-edited 护身符!
              {
                category: 'character',
                title: '林砚',
                summary: '【AI试图覆写的林砚简介】',
                detail: '【AI试图覆写的林砚详情】',
                status: 'active',
              },
              {
                category: 'thread_anchor',
                title: '青铜护身符',
                summary: '【AI试图覆写的护身符简介】',
                status: 'resolved',
              },
            ],
            wovenReaderNoteIds: [],
            cliffhangerHook: '暗流渐近。',
            volumeTransition: triggerVolumeTransitionNext
              ? { shouldTransition: true, reason: '本阶段完结', volumeTitle: '第一卷' }
              : { shouldTransition: false },
          }),
        };
      }
      if (req.pluginId === 'harness.async-scribe.compact') {
        return {
          text: JSON.stringify({
            milestone: '第一卷边城风波落幕，林砚重逢旧人并带着重要旧物启程远行。',
          }),
        };
      }
      if (req.pluginId === 'harness.adaptive-dispatcher') {
        return { text: '新卷可以慢慢铺开。' };
      }
      throw new Error(`Unexpected call: ${req.role}/${req.pluginId}`);
    });

    try {
      const started = await kernel.ctx.storyCrew.startEmpathyIntake('炉火旧盟');
      const committed = await kernel.ctx.storyCrew.commitEmpathyIntake({
        sessionId: started.session.id,
        choices: [{ stepIndex: 1, optionId: 'o1' }],
      });
      const projectId = committed.project.id;
      const branchId = committed.project.activeBranchId;

      // Seed an archived old NPC (`铁匠老周`, alias `周铁匠`) + apply human edits via `updateBranchWorkspace`
      const { workspace: initWs } = await kernel.ctx.storyCrew.getBranchWorkspace(projectId, branchId);
      const editedLead = {
        id: 'cdx_manual_lead',
        category: 'character' as const,
        title: '林砚',
        alwaysActive: true,
        summary: '【作者手写】林砚右臂旧伤未愈，绝不向巡城司低头。',
        detail: '【作者手写详情】身负家传断刀与半张药方。',
      };
      const manualResolvedAnchor = {
        id: 'cdx_manual_amulet',
        category: 'thread_anchor' as const,
        title: '青铜护身符',
        aliases: ['旧护身符'],
        summary: '【作者手写】哪怕主线暂结，也绝不能被后台自动归档或改写。',
        alwaysActive: false,
        status: 'resolved' as const,
        introducedChapter: 0,
        lastMentionedChapter: 0,
      };
      const archivedOldNpc = {
        id: 'cdx_old_smith',
        category: 'character' as const,
        title: '铁匠老周',
        aliases: ['周铁匠'],
        summary: '十年前替林家锻刀的老铁匠，隐居在城南巷尾。',
        detail: '左手缺了小指，暗中藏着半块陨铁。',
        keyQuotes: [
          {
            chapterNumber: 1,
            quote: '“刀断了能重锻，人脊梁弯了就扶不直了。”',
            matchMode: 'exact' as const,
          },
        ],
        alwaysActive: false,
        status: 'archived' as const,
        introducedChapter: 1,
        lastMentionedChapter: 1,
        archivedAtChapter: 4,
        // Explicitly not manually locked so prose re-mention can auto-reactivate it
        manuallyEdited: false,
      };

      // Seed the verified historical anchor through Canon, as the notebook only edits its exclusion flag.
      kernel.canon.saveWorkspaceOverride(projectId, branchId, {
        ...initWs,
        codex: [...initWs.codex, archivedOldNpc],
      });
      await kernel.ctx.storyCrew.updateBranchWorkspace({
        projectId,
        branchId,
        patch: {
          codex: [editedLead, manualResolvedAnchor, archivedOldNpc],
          whisperMd: '【作者手写耳语】下一章保持冷雨压城的压抑感，不要提前揭底牌。',
        },
      });

      // Ch 1: `铁匠老周` is archived & unmentioned -> 0 tokens in writer prompt!
      mentionArchivedNpcInProse = false;
      const ch1 = await kernel.ctx.storyCrew.produceNextChapter(projectId, branchId);
      expect(ch1.codexActivatedIds).not.toContain('cdx_old_smith');
      expect(writerCalls[0].dynamicUserPrompt).not.toContain('铁匠老周');

      // Manual-edit precedence check after Ch 1 Scribe + Dispatcher:
      const wsAfter1 = (await kernel.ctx.storyCrew.getBranchWorkspace(projectId, branchId)).workspace;
      const leadAfter1 = wsAfter1.codex.find((c) => c.title === '林砚')!;
      expect(leadAfter1.manuallyEdited).toBe(true);
      expect(leadAfter1.summary).toBe('【作者手写】林砚右臂旧伤未愈，绝不向巡城司低头。');
      expect(leadAfter1.detail).toBe('【作者手写详情】身负家传断刀与半张药方。');
      // Manual whisper was NOT erased by AdaptiveDispatcher on normal chapter!
      expect(wsAfter1.whisperMd).toBe('【作者手写耳语】下一章保持冷雨压城的压抑感，不要提前揭底牌。');

      for (let n = 2; n <= 7; n++) {
        await kernel.ctx.storyCrew.produceNextChapter(projectId, branchId);
      }
      // Ch 8: prose mentions alias `周铁匠` -> Scribe deterministically reactivates `铁匠老周`!
      // Also trigger volume transition -> manually edited `resolved` entry `青铜护身符` MUST NOT be auto-archived!
      mentionArchivedNpcInProse = true;
      triggerVolumeTransitionNext = true;
      const boundary = await kernel.ctx.storyCrew.produceNextChapter(projectId, branchId);
      expect(boundary.compactionTriggered).toBe(true);
      const wsAfter8 = (await kernel.ctx.storyCrew.getBranchWorkspace(projectId, branchId)).workspace;
      const smithAfter8 = wsAfter8.codex.find((c) => c.id === 'cdx_old_smith')!;
      expect(smithAfter8.status).toBe('active');
      expect(smithAfter8.lastMentionedChapter).toBe(8);
      const amuletAfter8 = wsAfter8.codex.find((c) => c.id === 'cdx_manual_amulet')!;
      expect(amuletAfter8.status).toBe('resolved'); // NOT auto-archived!
      expect(amuletAfter8.summary).toContain('【作者手写】');
      // Manual whisper preserved even after volume transition dispatch!
      expect(wsAfter8.whisperMd).toContain('【作者手写耳语】');

      // Now re-archive `铁匠老周` directly and verify Tier-2 penetrates `archived` on demand via alias in prose/whisper!
      const smithArchivedAgain = {
        ...smithAfter8,
        status: 'archived' as const,
        manuallyEdited: false,
      };
      await kernel.ctx.storyCrew.updateBranchWorkspace({
        projectId,
        branchId,
        patch: {
          codex: wsAfter8.codex.map((c) => (c.id === 'cdx_old_smith' ? smithArchivedAgain : c)),
          whisperMd: '这一章可以顺手提到周铁匠那块旧陨铁。',
        },
      });
      mentionArchivedNpcInProse = false;
      triggerVolumeTransitionNext = false;
      const ch9 = await kernel.ctx.storyCrew.produceNextChapter(projectId, branchId);
      expect(ch9.codexActivatedIds).toContain('cdx_old_smith');
      const promptCh9 = writerCalls[8].dynamicUserPrompt;
      expect(promptCh9).toContain('铁匠老周');
      expect(promptCh9).toContain('[旧档唤回]');
      expect(promptCh9).toContain('左手缺了小指');
      expect(promptCh9).toContain('[第1章]「“刀断了能重锻，人脊梁弯了就扶不直了。”」');
    } finally {
      await kernel.stop();
    }
  });

  it('4. workspace.creativeBrief 与 ReferenceBundle.items 消费：开篇定调 -> 本书语感立住后仅按场景注入 -> 真实 submitReaderNote 读者纠偏召回（前景与 LookAhead 一致）+ 读者视图严格隔离', async () => {
    delete process.env.NOVEL_HARNESS_RECENT_PROSE_MODE;
    delete process.env.NOVEL_HARNESS_WRITER_CONTEXT_BUDGET_TOKENS;

    const kernel = new NovelHarnessKernel({ dbPath: ':memory:' });
    await kernel.ctx.plugin(storyCrewBundlePlugin);
    await kernel.start();
    kernel.router.updateConfig({
      lookAheadEnabled: true,
      activeProfile: 'webnovel-flow',
      pipelineVersion: 'v3',
    });
    kernel.router.applyGlobalProvider('agent_bridge', 'brief-ref-adaptation');

    const writerCalls: CapturedWriterCall[] = [];
    const SECRET_BRIEF_TOKEN = 'BRIEF_ONLY_SECRET_GUIDANCE_991';
    const SECRET_CATALOG_TOKEN = 'CATALOG_META_SHOULD_NEVER_ENTER_PROSE_772';
    const COMBAT_REF_TEXT = '短句劈砍，不解释招式原理，只写刀锋贴骨、脚步错拍与呼吸发紧。';
    const DAILY_REF_TEXT = '傍晚菜市收摊后的灶火微暖，端一碗热汤上桌，把牵挂藏进筷子声和闲谈里。';

    const referenceBundle: ReferenceBundle = {
      items: [
        {
          kind: 'catalog_meta',
          title: '公开书目消歧信息',
          text: `${SECRET_CATALOG_TOKEN}：该条目仅用于采风身份核对，严禁注入写作提示词。`,
          source: 'wikipedia:test_catalog',
        },
        {
          kind: 'combat',
          title: '寒夜狭巷搏杀节奏',
          text: COMBAT_REF_TEXT,
          source: '刀法节奏语料',
        },
        {
          kind: 'daily',
          title: '市井晚饭烟火气',
          text: DAILY_REF_TEXT,
          source: '《隐杀》风格参考',
        },
      ],
    };

    kernel.router.setCustomInvoker(async (req) => {
      if (req.pluginId === 'crew.empathy-intake.start') {
        return {
          text: JSON.stringify({
            steps: [
              {
                stepIndex: 1,
                gentleQuestion: '哪一幕最贴近你想看的味道？',
                allowSkipLabel: '随缘，直接翻开第一页',
                options: [
                  { id: 'o1', excerpt: '冷刀沾雪归鞘，巷口小馆里一碗热汤还冒着白气。' },
                  { id: 'o2', excerpt: '长街灯火未歇，旧债逼近门前却先安顿身边人。' },
                ],
              },
            ],
          }),
        };
      }
      if (req.pluginId === 'crew.empathy-intake.commit') {
        return {
          text: JSON.stringify({
            bookTitle: '寒锋烟火',
            epigraph: '拔过最冷的刀，才最舍不得一碗热汤。',
            worldStage: '都市武侠',
            soulMd:
              '这是一部兼具冷峻搏杀节奏与克制市井烟火气的原创长篇连载。主角顾寒在刀光暗涌与人间日常之间守住自己的底线与牵挂，动时凌厉利落，静时温暖留白。请顺着人物真实因果自然推进故事。',
            creativeBrief: `【明确要求】${SECRET_BRIEF_TOKEN}：保持短句张力与人物克制，绝不端腔说教。`,
            initialCodex: [
              {
                category: 'character',
                title: '顾寒',
                aliases: ['阿寒'],
                summary: '退隐却被迫重握短刀的旧杀手。',
                alwaysActive: true,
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
        });
        // Ch 1 & Ch 2 end with intense alley blade combat so Ch 3's scene is strictly combat!
        const combatEnding =
          '狭巷里寒风倒灌，三名黑衣刀客拔刀围攻，顾寒反手掣出短刀格挡劈砍，刀锋贴骨擦出火星，双方在雨巷里贴身搏杀，血珠顺着刀背滚落。';
        const body = `第${chNum}章开场，` + '雨夜狭巷寂静森冷，石阶积水映出冷硬刀光，敌踪步步逼近。'.repeat(16) + `\n\n${combatEnding}`;
        return { text: `# 第${chNum}章 狭巷第${chNum}锋\n\n${body}` };
      }
      if (req.pluginId === 'harness.async-scribe.extract') {
        const m = req.dynamicUserPrompt.match(/第 (\d+) 章/);
        const chNum = m ? Number(m[1]) : 1;
        return {
          text: JSON.stringify({
            chapterSummary: `第${chNum}章：顾寒在雨夜狭巷遭遇刀客围攻，短刀搏杀脱险。`,
            codexUpserts: [],
            wovenReaderNoteIds: [],
            cliffhangerHook: '暗处还有更冷的刀锋。',
            volumeTransition: { shouldTransition: false },
          }),
        };
      }
      if (req.pluginId === 'harness.adaptive-dispatcher') {
        return {
          text: '读者反馈最近打戏偏硬，可在接下来一两章自然拉回《隐杀》那种市井烟火气与热汤日常。',
        };
      }
      throw new Error(`Unexpected call: ${req.role}/${req.pluginId}`);
    });

    try {
      const started = await kernel.ctx.storyCrew.startEmpathyIntake('寒锋烟火');
      const committed = await kernel.ctx.storyCrew.commitEmpathyIntake({
        sessionId: started.session.id,
        choices: [{ stepIndex: 1, optionId: 'o1' }],
      });
      const projectId = committed.project.id;
      const branchId = committed.project.activeBranchId;

      // Write `creativeBrief` + `referenceBundle.items` onto branch workspace (simulating corpus+intake handoff)
      await kernel.ctx.storyCrew.updateBranchWorkspace({
        projectId,
        branchId,
        patch: {
          creativeBrief: `【明确要求】${SECRET_BRIEF_TOKEN}：保持短句张力与人物克制，绝不端腔说教。`,
          referenceBundle,
        },
      });

      // Ch 1 (early calibration): consumes creativeBrief in stablePrefixPrompt & calibration refs in dynamicUserPrompt; NEVER catalog_meta!
      await kernel.ctx.storyCrew.produceNextChapter(projectId, branchId);
      const call1 = writerCalls.filter((c) => c.chapterNumber === 1).at(-1)!;
      expect(call1.stablePrefixPrompt).toContain('=== 创作简报 ===');
      expect(call1.stablePrefixPrompt).toContain(SECRET_BRIEF_TOKEN);
      expect(call1.dynamicUserPrompt).toContain('=== 采风参考语感');
      expect(call1.dynamicUserPrompt).not.toContain(SECRET_CATALOG_TOKEN);

      // Ch 2 -> then wait for LookAhead Ch 3 (book voice established with 2 own chapters, scene is combat!)
      await waitForLookAheadReady(kernel, projectId, branchId, 2);
      const ch2 = await kernel.ctx.storyCrew.produceNextChapter(projectId, branchId);
      expect(ch2.isPreproduced).toBe(true);

      await waitForLookAheadReady(kernel, projectId, branchId, 3);
      const ch3Call = writerCalls.filter((c) => c.chapterNumber === 3)[0];
      // Prefix cache remains byte-identical across chapters with creativeBrief!
      expect(ch3Call.stablePrefixPrompt).toBe(call1.stablePrefixPrompt);
      // Established voice stage: ONLY combat scene reference enters; irrelevant daily reference is 0-token omitted; catalog_meta omitted!
      expect(ch3Call.dynamicUserPrompt).toContain('=== 按需场景参考');
      expect(ch3Call.dynamicUserPrompt).toContain(COMBAT_REF_TEXT);
      expect(ch3Call.dynamicUserPrompt).not.toContain(DAILY_REF_TEXT);
      expect(ch3Call.dynamicUserPrompt).not.toContain(SECRET_CATALOG_TOKEN);

      // Claim Ch 3 (preproduced), which schedules LookAhead Ch 4 (still combat scene before reader note!)
      const ch3 = await kernel.ctx.storyCrew.produceNextChapter(projectId, branchId);
      expect(ch3.isPreproduced).toBe(true);
      await waitForLookAheadReady(kernel, projectId, branchId, 4);

      // REAL reader correction via `submitReaderNote`!
      // Must invalidate stale LookAhead Ch 4, refresh whisper, and reschedule LookAhead Ch 4 with recalled daily reference!
      await kernel.ctx.storyCrew.submitReaderNote({
        projectId,
        branchId,
        note: '最近打戏太硬了，把《隐杀》那种市井烟火气拉回来',
      });

      await waitForLookAheadReady(kernel, projectId, branchId, 4);
      const ch4Calls = writerCalls.filter((c) => c.chapterNumber === 4);
      expect(ch4Calls.length).toBeGreaterThanOrEqual(2); // initial preproduce + invalidated re-preproduce after note!
      const rescheduledLookAheadCh4 = ch4Calls[ch4Calls.length - 1];
      expect(rescheduledLookAheadCh4.dynamicUserPrompt).toContain('=== 读者纠偏唤回参考');
      expect(rescheduledLookAheadCh4.dynamicUserPrompt).toContain(DAILY_REF_TEXT);
      expect(rescheduledLookAheadCh4.dynamicUserPrompt).not.toContain(SECRET_CATALOG_TOKEN);

      // Claiming Ch 4 hits the newly recalled LookAhead cache directly!
      const ch4 = await kernel.ctx.storyCrew.produceNextChapter(projectId, branchId);
      expect(ch4.isPreproduced).toBe(true);

      // Also verify foreground hot-write (with LookAhead disabled) produces the exact same reader-correction recall!
      kernel.router.updateConfig({ lookAheadEnabled: false });
      const ch5 = await kernel.ctx.storyCrew.produceNextChapter(projectId, branchId);
      expect(ch5.isPreproduced).toBe(false);
      const foregroundCh5Call = writerCalls.filter((c) => c.chapterNumber === 5).pop()!;
      expect(foregroundCh5Call.dynamicUserPrompt).toContain('=== 读者纠偏唤回参考');
      expect(foregroundCh5Call.dynamicUserPrompt).toContain(DAILY_REF_TEXT);
      expect(foregroundCh5Call.dynamicUserPrompt).not.toContain(SECRET_CATALOG_TOKEN);

      // STRICT READER ISOLATION: reader DTO MUST strip creativeBrief, referenceBundle, archivedVolumes, and all backstage metadata!
      const readerDto = kernel.ctx.storyCrew.getProjectDetailForPresentation(projectId, 'reader');
      expect(readerDto.presentationMode).toBe('reader');
      expect(readerDto.activeSnapshot.workspace).toBeUndefined();
      for (const ch of readerDto.chapters) {
        expect(ch.worldSnapshot.workspace).toBeUndefined();
        expect(ch.recentProseMode).toBeUndefined();
        expect(ch.recentProseWindowChapters).toBeUndefined();
        expect(ch.volumeTransitionTriggered).toBeUndefined();
        expect(ch.compactionTriggered).toBeUndefined();
        expect(ch.dispatcherTriggered).toBeUndefined();
        expect(ch.codexActivatedIds).toBeUndefined();
      }
      const serializedReader = JSON.stringify(readerDto);
      expect(serializedReader).not.toContain(SECRET_BRIEF_TOKEN);
      expect(serializedReader).not.toContain(SECRET_CATALOG_TOKEN);
      expect(serializedReader).not.toContain(COMBAT_REF_TEXT);
      expect(serializedReader).not.toContain(DAILY_REF_TEXT);

      // Root DTO still retains full creativeBrief & referenceBundle observability!
      const rootDto = kernel.ctx.storyCrew.getProjectDetailForPresentation(projectId, 'root');
      expect(rootDto.activeSnapshot.workspace?.creativeBrief).toContain(SECRET_BRIEF_TOKEN);
      expect(rootDto.activeSnapshot.workspace?.referenceBundle?.items).toHaveLength(3);
    } finally {
      await kernel.stop();
    }
  });

  it('5. 冷路径分步持久化容错：AdaptiveDispatcher 失败时，AsyncScribe 已落盘的摘要、原话与词条绝不丢失', async () => {
    delete process.env.NOVEL_HARNESS_RECENT_PROSE_MODE;

    const kernel = new NovelHarnessKernel({ dbPath: ':memory:' });
    await kernel.ctx.plugin(storyCrewBundlePlugin);
    await kernel.start();
    kernel.router.updateConfig({
      lookAheadEnabled: false,
      activeProfile: 'webnovel-flow',
      pipelineVersion: 'v3',
    });
    kernel.router.applyGlobalProvider('agent_bridge', 'cold-path-failsafe');

    const proseLine = '“这笔账我替师门记下了，明日午时登门讨回。”';

    kernel.router.setCustomInvoker(async (req) => {
      if (req.pluginId === 'crew.empathy-intake.start') {
        return {
          text: JSON.stringify({
            steps: [
              {
                stepIndex: 1,
                gentleQuestion: '选一段山城风雪开篇画面？',
                allowSkipLabel: '随缘，直接翻开第一页',
                options: [
                  { id: 'o1', excerpt: '山门风雪漫阶，年轻弟子按剑立于灯影之下。' },
                  { id: 'o2', excerpt: '孤剑长夜踏雪入城，师门旧账尚未了断。' },
                ],
              },
            ],
          }),
        };
      }
      if (req.pluginId === 'crew.empathy-intake.commit') {
        return {
          text: JSON.stringify({
            bookTitle: '容错剑录',
            epigraph: '风雪再急，手记不丢。',
            worldStage: '东方玄幻',
            soulMd:
              '这是一部稳健推进的长篇武侠玄幻连载，重视冷路径记忆持久化安全与清晰因果脉络。主角陈墨携师门旧债步入风雪山城，面对外院执法堂的暗中注视沉着应对。请自然写活江湖人物与张力。',
            initialCodex: [
              {
                category: 'character',
                title: '陈墨',
                aliases: ['阿墨'],
                summary: '山门弟子。',
                alwaysActive: true,
              },
            ],
          }),
        };
      }
      if (req.pluginId === 'harness.direct-stream-writer') {
        const body = `陈墨按剑立于山门前，${proseLine}` + '风雪漫山，长阶湿滑，山城各派暗流涌动。'.repeat(16);
        return { text: `# 山门雪夜\n\n${body}` };
      }
      if (req.pluginId === 'harness.async-scribe.extract') {
        return {
          text: JSON.stringify({
            chapterSummary: '陈墨在山门雪夜立下明日午时登门讨债之誓，新出场长老陆玄河暗中观察。',
            chapterKeyQuotes: [{ quote: proseLine }],
            codexUpserts: [
              {
                category: 'character',
                title: '陆玄河',
                summary: '暗中观察山门的灰袍长老。',
                detail: '曾与陈墨师父有旧怨，掌管山城外院执法堂。',
                keyQuotes: [proseLine],
                status: 'active',
              },
            ],
            wovenReaderNoteIds: [],
            cliffhangerHook: '午时将近。',
            volumeTransition: { shouldTransition: req.dynamicUserPrompt.includes('完稿的第 8 章'), compactPreviousChapters: false, reason: '序卷收束', volumeTitle: '序卷' },
          }),
        };
      }
      if (req.pluginId === 'harness.adaptive-dispatcher') {
        throw new Error('Simulated Dispatcher 503 outage');
      }
      throw new Error(`Unexpected call: ${req.role}/${req.pluginId}`);
    });

    try {
      const started = await kernel.ctx.storyCrew.startEmpathyIntake('容错剑录');
      const committed = await kernel.ctx.storyCrew.commitEmpathyIntake({
        sessionId: started.session.id,
        choices: [{ stepIndex: 1, optionId: 'o1' }],
      });
      const projectId = committed.project.id;
      const branchId = committed.project.activeBranchId;

      for (let n = 1; n < 8; n++) {
        await kernel.ctx.storyCrew.produceNextChapter(projectId, branchId);
      }
      const ch8 = await kernel.ctx.storyCrew.produceNextChapter(projectId, branchId);
      const ws = (await kernel.ctx.storyCrew.getBranchWorkspace(projectId, branchId)).workspace;

      // Despite Dispatcher throwing, Stage 1 Scribe extraction was persisted atomically!
      expect(ch8.volumeTransitionTriggered).toBe(true);
      expect(ws.recentProseWindowChapters).toBe(1);
      expect(ws.recentSummaries).toHaveLength(8);
      expect(ws.recentSummaries[7].summary).toContain('陆玄河');
      expect(ws.recentSummaries[7].keyQuotes?.[0]?.quote).toBe(proseLine);
      expect(ws.codex.find((c) => c.title === '陆玄河')?.detail).toContain('外院执法堂');
    } finally {
      await kernel.stop();
    }
  });

  it('6. 真实 SQLite 慢预拍竞态复现与修复：第 2 章未预拍完成时前台抢占取消旧作业、旧作业滞后完成不得回写 preproduced_chapters 或冒充第 3 章 ready，且第 3 章真命中预拍', async () => {
    delete process.env.NOVEL_HARNESS_RECENT_PROSE_MODE;
    delete process.env.NOVEL_HARNESS_WRITER_CONTEXT_BUDGET_TOKENS;

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nh-lookahead-race-'));
    const dbPath = path.join(tmpDir, 'race.db');
    const kernel = new NovelHarnessKernel({ dbPath });
    await kernel.ctx.plugin(storyCrewBundlePlugin);
    await kernel.start();
    kernel.router.updateConfig({
      lookAheadEnabled: true,
      activeProfile: 'webnovel-flow',
      pipelineVersion: 'v3',
    });
    kernel.router.applyGlobalProvider('agent_bridge', 'slow-lookahead-race');

    let releaseStaleCh2LookAhead: (() => void) | null = null;
    let staleCh2LookAheadSignalAborted = false;
    let ch2WriterAttempts = 0;
    let ch3WriterAttempts = 0;
    const staleCh2Started = new Promise<void>((resolve) => {
      // resolved when the background Ch2 LookAhead enters the writer
      (globalThis as Record<string, unknown>).__resolveStaleCh2Started = resolve;
    });

    kernel.router.setCustomInvoker(async (req) => {
      if (req.pluginId === 'crew.empathy-intake.start') {
        return {
          text: JSON.stringify({
            steps: [
              {
                stepIndex: 1,
                gentleQuestion: '哪一段画面更贴近你的阅读心境？',
                allowSkipLabel: '随缘，直接翻开第一页',
                options: [
                  { id: 'o1', excerpt: '雨夜青石长街一灯如豆，少年提刀独行。' },
                  { id: 'o2', excerpt: '残雪压檐，旧城门外寒风卷起暗潮。' },
                ],
              },
            ],
          }),
        };
      }
      if (req.pluginId === 'crew.empathy-intake.commit') {
        return {
          text: JSON.stringify({
            bookTitle: '竞态验证录',
            epigraph: '旧章已过，不以旧影乱新程。',
            worldStage: '东方玄幻',
            soulMd:
              '这是一部用于端到端验证预拍竞态隔离与真实续写流畅度的东方玄幻长篇连载。主角周衡行走于风雪边城与巡夜司暗线之间，每章推进都需准确衔接上一章真实正文、手记脉络与人物状态，请保持自然呼吸与清晰因果。',
            initialCodex: [
              {
                category: 'character',
                title: '周衡',
                aliases: ['阿衡'],
                summary: '边城巡夜剑客。',
                alwaysActive: true,
              },
            ],
          }),
        };
      }
      if (req.pluginId === 'harness.direct-stream-writer') {
        const m = req.dynamicUserPrompt.match(/第 (\d+) 章/);
        const chNum = m ? Number(m[1]) : 1;

        if (chNum === 2) {
          ch2WriterAttempts++;
          if (ch2WriterAttempts === 1) {
            // First Ch 2 call = slow background LookAhead! Intentionally ignore abort and resolve LATE
            // after foreground Ch 2 has already been saved to SQLite, to prove BOTH abort AND parent guard work!
            req.signal?.addEventListener('abort', () => {
              staleCh2LookAheadSignalAborted = true;
            });
            const notify = (globalThis as Record<string, unknown>).__resolveStaleCh2Started as
              | (() => void)
              | undefined;
            notify?.();
            await new Promise<void>((resolve) => {
              releaseStaleCh2LookAhead = resolve;
            });
            return {
              text: `# 第2章 STALE_BG_CH2\n\n${'这是被前台超越的滞后旧预拍第2章正文，绝不能写入 preproduced_chapters。'.repeat(16)}`,
            };
          }
          // Second Ch 2 call = foreground hot-write takeover!
          return {
            text: `# 第2章 FOREGROUND_REAL_CH2\n\n${'这是读者点击下一章后由前台真实写出的第2章正文，周衡推开铁门踏入雪夜。'.repeat(16)}`,
          };
        }

        if (chNum === 3) {
          ch3WriterAttempts++;
          return {
            text: `# 第3章 REAL_LOOKAHEAD_CH3\n\n${'这是以真实前台第2章为父章预拍完成的第3章正文，顺着铁门雪夜自然续写。'.repeat(16)}`,
          };
        }

        return {
          text: `# 第1章 开篇雪夜\n\n${'风雪压城，周衡提灯穿过长街，前路暗流涌动。'.repeat(16)}`,
        };
      }
      if (req.pluginId === 'harness.async-scribe.extract') {
        const m = req.dynamicUserPrompt.match(/第 (\d+) 章/);
        const chNum = m ? Number(m[1]) : 1;
        return {
          text: JSON.stringify({
            chapterSummary: `第${chNum}章真实厚摘要：周衡在边城雪夜继续探查线索，局势升温。`,
            chapterKeyQuotes: [],
            codexUpserts: [],
            wovenReaderNoteIds: [],
            cliffhangerHook: `第${chNum}章悬念待解。`,
            volumeTransition: { shouldTransition: false },
          }),
        };
      }
      throw new Error(`Unexpected call: ${req.role}/${req.pluginId}`);
    });

    try {
      const started = await kernel.ctx.storyCrew.startEmpathyIntake('竞态验证录');
      const committed = await kernel.ctx.storyCrew.commitEmpathyIntake({
        sessionId: started.session.id,
        choices: [{ stepIndex: 1, optionId: 'o1' }],
      });
      const projectId = committed.project.id;
      const branchId = committed.project.activeBranchId;

      // 1. Produce Ch 1 (cold path starts slow LookAhead for Ch 2)
      const ch1 = await kernel.ctx.storyCrew.produceNextChapter(projectId, branchId);
      await staleCh2Started;
      const statusWhileCh2Producing = kernel.lookAhead.getStatus(projectId, branchId);
      expect(statusWhileCh2Producing.status).toBe('producing');
      expect(statusWhileCh2Producing.targetChapterNumber).toBe(2);
      expect(statusWhileCh2Producing.afterChapterId).toBe(ch1.id);

      // 2. BEFORE slow LookAhead Ch 2 finishes, reader clicks Next Chapter (foreground Ch 2 takeover!)
      // Use awaitColdPath: false so we can explicitly release stale Ch 2 while Ch 2 is head and BEFORE Ch 3 finishes!
      const ch2 = await kernel.ctx.storyCrew.produceNextChapterStream(projectId, {
        branchId,
        awaitColdPath: false,
      });
      expect(ch2.isPreproduced).toBe(false);
      expect(ch2.title).toContain('FOREGROUND_REAL_CH2');
      // Foreground miss MUST have aborted the stale slow LookAhead Ch 2 job immediately!
      expect(staleCh2LookAheadSignalAborted).toBe(true);

      // 3. Release the slow stale Ch 2 producer AFTER foreground Ch 2 is already in SQLite!
      releaseStaleCh2LookAhead?.();
      await new Promise((r) => setTimeout(r, 40));

      // Verify stale Ch 2 was NEVER written for ch1.id or falsely reported as Ch 3 ready!
      const revNow = kernel.canon.getBranchRevision(branchId);
      expect(kernel.canon.getPreproducedChapter(projectId, branchId, ch1.id, revNow)).toBeNull();
      const readerAfterCh2 = kernel.ctx.storyCrew.getProjectDetailForPresentation(projectId, 'reader');
      if (readerAfterCh2.lookAhead.status === 'ready') {
        expect(readerAfterCh2.lookAhead.targetChapterNumber).toBe(3);
        expect(readerAfterCh2.lookAhead.afterChapterId).toBe(ch2.id);
      }

      // 4. Wait for Ch 2 cold path + genuine LookAhead Ch 3!
      await kernel.ctx.storyCrew.waitForColdPath(projectId, branchId);
      await waitForLookAheadReady(kernel, projectId, branchId, 3);

      const readyCh3Status = kernel.lookAhead.getStatus(projectId, branchId);
      expect(readyCh3Status.status).toBe('ready');
      expect(readyCh3Status.afterChapterId).toBe(ch2.id);
      expect(readyCh3Status.targetChapterNumber).toBe(3);

      // 5. Claim Ch 3 -> MUST genuinely hit preproduced Ch 3 with parent=ch2.id and ZERO duplicate Ch 3 writes!
      const ch3 = await kernel.ctx.storyCrew.produceNextChapterStream(projectId, { branchId });
      expect(ch3.isPreproduced).toBe(true);
      expect(ch3.chapterNumber).toBe(3);
      expect(ch3.parentChapterId).toBe(ch2.id);
      expect(ch3.title).toContain('REAL_LOOKAHEAD_CH3');
      expect(ch3WriterAttempts).toBe(1);
    } finally {
      delete (globalThis as Record<string, unknown>).__resolveStaleCh2Started;
      await kernel.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('7. 真实模型冷路径 finish_reason=length（truncated_length）处理：一次扩容紧凑重试成功；彻底失败时记录可重试状态且绝不伪造 standin、不阻断后续预拍并支持 retryChapterScribe 补记', async () => {
    delete process.env.NOVEL_HARNESS_RECENT_PROSE_MODE;
    delete process.env.NOVEL_HARNESS_WRITER_CONTEXT_BUDGET_TOKENS;

    const kernel = new NovelHarnessKernel({ dbPath: ':memory:' });
    await kernel.ctx.plugin(storyCrewBundlePlugin);
    await kernel.start();
    kernel.router.updateConfig({
      lookAheadEnabled: true,
      activeProfile: 'webnovel-flow',
      pipelineVersion: 'v3',
    });
    kernel.router.applyGlobalProvider('agent_bridge', 'gpt-6.1-terra-sim');

    const writerCallCounts = new Map<number, number>();
    const scribeCalls: Array<{ chapterNumber: number; pluginId: string; maxTokens?: number }> = [];
    let ch2ScribeMode: 'fail_once_then_succeed' | 'always_truncate' | 'recover_on_manual_retry' =
      'fail_once_then_succeed';
    let ch2ScribeSeenOnFirstBook = 0;

    kernel.router.setCustomInvoker(async (req) => {
      if (req.pluginId === 'crew.empathy-intake.start') {
        return {
          text: JSON.stringify({
            steps: [
              {
                stepIndex: 1,
                gentleQuestion: '哪一段画面更贴合你的阅读心境？',
                allowSkipLabel: '随缘，直接翻开第一页',
                options: [
                  { id: 'o1', excerpt: '孤灯寒夜，长文细写人物进退与暗流。' },
                  { id: 'o2', excerpt: '城门将闭，风雪里旧事与新局交织。' },
                ],
              },
            ],
          }),
        };
      }
      if (req.pluginId === 'crew.empathy-intake.commit') {
        return {
          text: JSON.stringify({
            bookTitle: '长文冷路径韧性录',
            epigraph: '正文已落纸，记账可补而不误连载。',
            worldStage: '东方玄幻',
            soulMd:
              '这是一部用于验证真实推理模型在 3800 字长章冷路径遇到 finish_reason=length 时扩容重试、失败可恢复标记且不阻断预拍的东方玄幻长篇连载。',
            initialCodex: [
              {
                category: 'character',
                title: '林砚',
                aliases: ['阿砚'],
                summary: '边城少年。',
                alwaysActive: true,
              },
            ],
          }),
        };
      }
      if (req.pluginId === 'harness.direct-stream-writer') {
        const m = req.dynamicUserPrompt.match(/第 (\d+) 章/);
        const chNum = m ? Number(m[1]) : 1;
        writerCallCounts.set(chNum, (writerCallCounts.get(chNum) ?? 0) + 1);
        const quote =
          chNum === 2
            ? '“这盏雨夜孤灯先记在我名下，待破局后再来讨还。”'
            : `“第${chNum}章的风声已经彻底变了。”`;
        const unit = '长街夜雨连绵，林砚提灯穿过青石巷口，檐下铜铃随风轻颤，巡城暗哨的脚步在雾里忽远忽近，他按住袖中旧物稳住心神。';
        let body = `PROSE_CH${chNum}_START：${quote}`;
        while (body.length < 3812) body += unit;
        body = `${body.slice(0, 3800)}PROSE_CH${chNum}_END。`;
        return { text: `# 第${chNum}章 夜雨第${chNum}章\n\n${body}` };
      }
      if (req.pluginId.startsWith('harness.async-scribe.extract')) {
        const m = req.dynamicUserPrompt.match(/刚刚完稿的第 (\d+) 章/);
        const chNum = m ? Number(m[1]) : 1;
        scribeCalls.push({ chapterNumber: chNum, pluginId: req.pluginId, maxTokens: req.maxTokens });

        if (chNum === 2) {
          if (ch2ScribeMode === 'fail_once_then_succeed') {
            ch2ScribeSeenOnFirstBook++;
            if (ch2ScribeSeenOnFirstBook === 1) {
              throw new ProviderRequestError({
                category: 'truncated_length',
                retryable: false,
                message: '模型 "gpt-6.1-terra" 因输出长度上限未产出可见内容（finish_reason=length）',
              });
            }
          } else if (ch2ScribeMode === 'always_truncate') {
            throw new ProviderRequestError({
              category: 'truncated_length',
              retryable: false,
              message: '模型 "gpt-6.1-terra" 因输出长度上限未产出可见内容（finish_reason=length）',
            });
          } else if (ch2ScribeMode === 'recover_on_manual_retry') {
            // Historical backfill safety-gate test: old Ch 2 scribe tries to roll back 林砚, resurrect 老药师,
            // mark Ch 3 reader note woven, trigger volumeTransition, AND proposes 1 real + 1 fake quote!
            return {
              text: JSON.stringify({
                chapterSummary: '第2章历史补记摘要：林砚于3812字长夜雨巷避开巡城暗哨并立下孤灯之诺。',
                chapterKeyQuotes: [
                  { quote: '“这盏雨夜孤灯先记在我名下，待破局后再来讨还。”', note: '第2章孤灯之诺' },
                  { quote: '“这是一句第2章里根本不存在的胡编假台词。”', note: '假台词必被拒' },
                ],
                codexUpserts: [
                  {
                    category: 'character',
                    title: '林砚',
                    summary: '【旧章相位】仍在边城药坊的开脉境少年',
                    detail: '【旧章详情】尚未离开边城',
                    keyQuotes: [
                      '“这盏雨夜孤灯先记在我名下，待破局后再来讨还。”',
                      '“不存在的假台词”',
                    ],
                    status: 'active',
                  },
                  {
                    category: 'character',
                    title: '老药师',
                    summary: '【旧章相位】还在药坊煎药的活人',
                    status: 'active',
                  },
                ],
                wovenReaderNoteIds: ['note_ch3_active_must_stay'],
                cliffhangerHook: '第2章雨夜孤灯未灭。',
                volumeTransition: {
                  shouldTransition: true,
                  reason: '旧章误判换卷（历史补记模式下严禁触发！）',
                  volumeTitle: '误触旧卷',
                },
              }),
            };
          }
        }

        if (chNum === 3) {
          return {
            text: JSON.stringify({
              chapterSummary: '第3章厚摘要：林砚已突破筑基并离开边城抵达京城，老药师在突围战中力竭身亡。',
              chapterKeyQuotes: [{ quote: '“第3章的风声已经彻底变了。”' }],
              codexUpserts: [
                {
                  category: 'character',
                  title: '林砚',
                  summary: '第3章已突破筑基并离开边城抵达京城',
                  detail: '当前身处京城客栈，已晋升筑基境',
                  keyQuotes: ['“第3章的风声已经彻底变了。”'],
                  status: 'active',
                },
                {
                  category: 'character',
                  title: '老药师',
                  summary: '第3章突围战中掩护主角力竭身亡',
                  status: 'deceased',
                },
              ],
              wovenReaderNoteIds: [],
              cliffhangerHook: '京城夜色已至。',
              volumeTransition: { shouldTransition: false },
            }),
          };
        }

        return {
          text: JSON.stringify({
            chapterSummary: `第${chNum}章真实摘要：林砚在边城长夜雨巷中避开巡城暗哨并查清线索。`,
            chapterKeyQuotes: [],
            codexUpserts: [
              {
                category: 'character',
                title: '老药师',
                summary: '第1章药坊掌柜，健在。',
                status: 'active',
              },
            ],
            wovenReaderNoteIds: [],
            cliffhangerHook: `第${chNum}章雨夜未歇。`,
            volumeTransition: { shouldTransition: false },
          }),
        };
      }
      if (req.pluginId === 'harness.adaptive-dispatcher') {
        return { text: '顺着第3章读者轻纸条自然推进京城新线。' };
      }
      throw new Error(`Unexpected call: ${req.role}/${req.pluginId}`);
    });

    try {
      // ---- Subcase A: Single bounded truncation retry (3600 -> 6000) succeeds without replaying writer ----
      const sA = await kernel.ctx.storyCrew.startEmpathyIntake('长文冷路径韧性录A');
      const cA = await kernel.ctx.storyCrew.commitEmpathyIntake({
        sessionId: sA.session.id,
        choices: [{ stepIndex: 1, optionId: 'o1' }],
      });
      const projA = cA.project.id;
      const brA = cA.project.activeBranchId;

      await kernel.ctx.storyCrew.produceNextChapter(projA, brA);
      await waitForLookAheadReady(kernel, projA, brA, 2);
      const ch2A = await kernel.ctx.storyCrew.produceNextChapter(projA, brA);
      expect(ch2A.wordCount).toBeGreaterThanOrEqual(3800);
      expect(ch2A.scribeState?.status).toBe('completed');
      expect(writerCallCounts.get(2)).toBe(1); // Prose writer was NEVER replayed!

      const ch2AScribeCalls = scribeCalls.filter((c) => c.chapterNumber === 2);
      expect(ch2AScribeCalls).toHaveLength(2);
      expect(ch2AScribeCalls[0].maxTokens).toBe(3600);
      expect(ch2AScribeCalls[1].pluginId).toBe('harness.async-scribe.extract.length_retry');
      expect(ch2AScribeCalls[1].maxTokens).toBe(6000);

      // ---- Subcase B: Repeated finish_reason=length -> explicit failed_retryable, NO fake standin, Ch 3 LookAhead STILL runs! ----
      ch2ScribeMode = 'always_truncate';
      writerCallCounts.clear();
      scribeCalls.length = 0;

      const sB = await kernel.ctx.storyCrew.startEmpathyIntake('长文冷路径韧性录B');
      const cB = await kernel.ctx.storyCrew.commitEmpathyIntake({
        sessionId: sB.session.id,
        choices: [{ stepIndex: 1, optionId: 'o1' }],
      });
      const projB = cB.project.id;
      const brB = cB.project.activeBranchId;

      // Disable LookAhead for Ch 1 -> foreground writes Ch 2 so Ch 2 runs detached cold path with scheduleLookAhead=true
      kernel.router.updateConfig({ lookAheadEnabled: false });
      await kernel.ctx.storyCrew.produceNextChapter(projB, brB);
      kernel.router.updateConfig({ lookAheadEnabled: true });

      const ch2B = await kernel.ctx.storyCrew.produceNextChapter(projB, brB);
      expect(ch2B.wordCount).toBeGreaterThanOrEqual(3800);
      expect(writerCallCounts.get(2)).toBe(1); // Never replayed prose writer!

      // Bounded to initial (3600) + ONE truncation retry (6000) -> 2 calls total!
      const ch2BScribeCalls = scribeCalls.filter((c) => c.chapterNumber === 2);
      expect(ch2BScribeCalls).toHaveLength(2);
      expect(ch2BScribeCalls[0].maxTokens).toBe(3600);
      expect(ch2BScribeCalls[1].maxTokens).toBe(6000);

      // Explicit recoverable/retryable failure state persisted; NO fake standin summary!
      expect(ch2B.scribeState?.status).toBe('failed_retryable');
      expect(ch2B.scribeState?.errorCategory).toBe('truncated_length');
      const wsB = (await kernel.ctx.storyCrew.getBranchWorkspace(projB, brB)).workspace;
      expect(wsB.recentSummaries.some((s) => s.chapterNumber === 2)).toBe(false);
      expect(wsB.pendingScribeBackfill).toHaveLength(1);
      expect(wsB.pendingScribeBackfill?.[0].chapterId).toBe(ch2B.id);

      // Reader isolation strips scribeState & pendingScribeBackfill!
      const readerB = kernel.ctx.storyCrew.getProjectDetailForPresentation(projB, 'reader');
      expect(readerB.activeSnapshot.workspace).toBeUndefined();
      expect(readerB.chapters[1].scribeState).toBeUndefined();

      // CRITICAL: Ch 3 LookAhead was NOT blocked by Ch 2 Scribe failure and actually finishes & hits cache!
      await waitForLookAheadReady(kernel, projB, brB, 3);
      const ch3B = await kernel.ctx.storyCrew.produceNextChapter(projB, brB);
      expect(ch3B.isPreproduced).toBe(true);
      expect(ch3B.chapterNumber).toBe(3);

      // Add an active Ch 3 reader note BEFORE retrying historical Ch 2!
      const wsBeforeBackfill = (await kernel.ctx.storyCrew.getBranchWorkspace(projB, brB)).workspace;
      expect(wsBeforeBackfill.codex.find((c) => c.title === '林砚')?.summary).toContain('筑基');
      expect(wsBeforeBackfill.codex.find((c) => c.title === '老药师')?.status).toBe('deceased');
      await kernel.ctx.storyCrew.updateBranchWorkspace({
        projectId: projB,
        branchId: brB,
        patch: {
          pendingReaderNotes: [
            ...wsBeforeBackfill.pendingReaderNotes,
            {
              id: 'note_ch3_active_must_stay',
              note: '第4章在京城客栈多写一点市井烟火',
              createdAtChapter: 3,
              status: 'active',
            },
          ],
        },
      });

      // Historical backfill safety gate: retry Ch 2 AFTER Ch 3 is already committed!
      // Must ONLY backfill ordered Ch 2 summary & verified Ch 2 quote anchors, NEVER roll back 林砚,
      // resurrect 老药师, mark Ch 3 reader note woven, or trigger volumeTransition/archival!
      ch2ScribeMode = 'recover_on_manual_retry';
      const retried = await kernel.ctx.storyCrew.retryChapterScribe({
        projectId: projB,
        chapterId: ch2B.id,
      });
      expect(retried.mode).toBe('historical_backfill');
      expect(retried.chapter.scribeState?.status).toBe('completed');
      expect(retried.workspace.pendingScribeBackfill ?? []).toHaveLength(0);
      expect(writerCallCounts.get(2)).toBe(1); // Prose writer NEVER replayed!

      // Summaries strictly ordered [1, 2, 3], with verified Ch 2 quote and fake quote rejected!
      expect(retried.workspace.recentSummaries.map((s) => s.chapterNumber)).toEqual([1, 2, 3]);
      const ch2Summary = retried.workspace.recentSummaries.find((s) => s.chapterNumber === 2)!;
      expect(ch2Summary.summary).toContain('第2章历史补记摘要');
      expect(ch2Summary.keyQuotes).toHaveLength(1);
      expect(ch2Summary.keyQuotes?.[0]).toMatchObject({
        chapterNumber: 2,
        chapterId: ch2B.id,
        quote: '“这盏雨夜孤灯先记在我名下，待破局后再来讨还。”',
      });

      // Current Ch 3 character states, deceased status, reader notes, and volume state MUST remain 100% untouched!
      const leadAfterBackfill = retried.workspace.codex.find((c) => c.title === '林砚')!;
      expect(leadAfterBackfill.summary).toBe('第3章已突破筑基并离开边城抵达京城');
      expect(leadAfterBackfill.detail).toBe('当前身处京城客栈，已晋升筑基境');
      // Verified Ch 2 quote anchor WAS merged in chapter order alongside Ch 3 quote!
      expect(leadAfterBackfill.keyQuotes?.map((q) => q.chapterNumber)).toEqual([2, 3]);
      expect(retried.workspace.codex.find((c) => c.title === '老药师')?.status).toBe('deceased');
      expect(
        retried.workspace.pendingReaderNotes.find((n) => n.id === 'note_ch3_active_must_stay')?.status,
      ).toBe('active');
      expect(retried.workspace.archivedVolumes ?? []).toHaveLength(0);
      expect(retried.workspace.recentProseWindowChapters ?? 2).toBe(2);

      // Verify HTTP route `POST /api/projects/:id/chapters/:chapterId/retry-scribe` is reachable end-to-end (both 200 OK & error path)
      const srv = await createNovelHarnessServer({ dbPath: ':memory:', listen: false });
      try {
        const resErr = await srv.dispatch<{ error?: string }>(
          'POST',
          '/api/projects/nonexistent/chapters/ch_x/retry-scribe',
        );
        expect(resErr.status).toBe(500);
        expect(resErr.data?.error ?? JSON.stringify(resErr.data)).toContain('项目不存在');

        // Real 200 OK HTTP backfill call on a standin project after Ch 2 exists!
        srv.kernel.router.updateConfig({ lookAheadEnabled: false, pipelineVersion: 'v3' });
        const startHttp = await srv.dispatch<{ session: { id: string } }>('POST', '/api/intake/start', {
          query: '山城夜雨',
        });
        const commitHttp = await srv.dispatch<{ project: { id: string } }>(
          'POST',
          '/api/intake/commit',
          {
            sessionId: startHttp.data.session.id,
            skipAll: true,
          },
        );
        const httpProjId = commitHttp.data.project.id;
        const ch1Http = await srv.kernel.ctx.storyCrew.produceNextChapter(httpProjId);
        await srv.kernel.ctx.storyCrew.produceNextChapter(httpProjId);
        const retryHttp = await srv.dispatch<{
          mode: string;
          chapter: ChapterNode;
          workspace: StoryWorkspaceSnapshot;
        }>('POST', `/api/projects/${httpProjId}/chapters/${ch1Http.id}/retry-scribe`);
        expect(retryHttp.status).toBe(200);
        expect(retryHttp.data.mode).toBe('historical_backfill');
        expect(retryHttp.data.chapter.scribeState?.status).toBe('completed');
      } finally {
        await srv.close();
      }
    } finally {
      await kernel.stop();
    }
  });

  it('8. 参考编排预算策略（a整段先试 / b超预算选贴近场景完整段 / c预留近章与4400输出）与正文实测语感定型判断', async () => {
    delete process.env.NOVEL_HARNESS_RECENT_PROSE_MODE;
    delete process.env.NOVEL_HARNESS_WRITER_CONTEXT_BUDGET_TOKENS;

    // Multi-paragraph modern excerpt (> 1050 chars, well above old 479-char chop!)
    const p1 = '【第一段·车站初抵】' + '傍晚六点的高铁站广场灰蒙蒙的，出口处人流涌动，他拎着半旧帆布包站在广告牌下看表，没急着拦出租车，只是把衣领竖高了些。'.repeat(6);
    const p2 = '【第二段·窄巷搏杀】' + '拐进湿滑暗巷时三把短刀同时劈落，他矮身错步格挡，刀锋贴着小臂擦出火星，半句废话没有，反手一记肘击逼退两人。'.repeat(6);
    const p3 = '【第三段·灶火热汤】' + '小馆后厨灶火正旺，老板娘端出一碗滚烫的萝卜排骨汤放到木桌上，筷子轻碰瓷碗，热气漫过眉眼，两人闲谈家常却把牵挂都藏在半句话里。'.repeat(6);
    const longModernExcerpt = [p1, p2, p3].join('\n\n');
    expect(longModernExcerpt.length).toBeGreaterThan(1000);

    // (a) Full excerpt first when remaining budget fits (NO artificial 479-char chop!)
    const baseWs: StoryWorkspaceSnapshot = {
      version: 3,
      soulMd: '一部冷峻刀光与市井烟火并存的都市武侠长篇。',
      creativeBrief: '保持短句节奏与人物克制，烟火日常与狭巷冲突形成反差。',
      referenceBundle: {
        items: [
          {
            kind: 'user_excerpt',
            title: '现代都市武侠语感整篇节选',
            text: longModernExcerpt,
            source: 'user_provided:direct_input',
          },
        ],
      },
      codex: [],
      volumeMilestonesMd: '',
      recentSummaries: [],
      whisperMd: '',
      pendingReaderNotes: [],
    };

    const ch1Sel = selectAdaptiveReferences({
      workspace: baseWs,
      nextChapterNumber: 1,
      recentProseTail: '',
      recentChaptersCount: 0,
      availableBudgetChars: 3600,
    });
    expect(ch1Sel.mode).toBe('early_calibration');
    expect(ch1Sel.items).toHaveLength(1);
    expect(ch1Sel.items[0].text).toContain('【第一段·车站初抵】');
    expect(ch1Sel.items[0].text).toContain('【第二段·窄巷搏杀】');
    expect(ch1Sel.items[0].text).toContain('【第三段·灶火热汤】');

    // (b) Over-budget -> picks the most scene-relevant COMPLETE paragraph (Paragraph 3, NOT Paragraph 1 opening!)
    const pickedPara = selectExcerptSegmentForBudget(
      longModernExcerpt,
      360,
      '傍晚小馆灶火热汤，老板娘端碗上桌，两人闲谈家常充满市井烟火气。',
      3,
    );
    expect(pickedPara).toContain('【第三段·灶火热汤】');
    expect(pickedPara).not.toContain('【第一段·车站初抵】');

    // (c) ContextAssembler reserves target recent chapters & 4400 output FIRST under tight budget!
    const kernel = new NovelHarnessKernel({ dbPath: ':memory:' });
    await kernel.ctx.plugin(storyCrewBundlePlugin);
    await kernel.start();
    try {
      const chBody = '狭巷雨夜刀光闪过，主角侧身避开劈砍，短刀格挡擦出火星，血珠沿刀背滴落青石板。'.repeat(72);
      const contextInput = {
        bookTitle: '预算护栏测试',
        nextChapterNumber: 3,
        workspace: {
          ...baseWs,
          recentSummaries: [
            { chapterNumber: 1, title: '一', summary: '狭巷搏杀起手' },
            { chapterNumber: 2, title: '二', summary: '雨夜交锋升级' },
          ],
        },
        recentProseTail: chBody.slice(-1800),
        recentChapters: [
          { chapterNumber: 1, title: '第1章', content: `CH1_START ${chBody} CH1_END` },
          { chapterNumber: 2, title: '第2章', content: `CH2_START ${chBody} CH2_END` },
        ],
      };
      const assemble = (budget: number) => {
        process.env.NOVEL_HARNESS_WRITER_CONTEXT_BUDGET_TOKENS = String(budget);
        return kernel.ctx.contextAssembler.assemble(contextInput);
      };
      const totalWithOutput = (assembled: ReturnType<typeof assemble>) =>
        Math.ceil((assembled.stablePrefixPrompt.length + assembled.dynamicUserPrompt.length) / 1.4) + 4400;

      expect(assemble(16_384).dynamicUserPrompt).toContain('现代都市武侠语感整篇节选');
      const tightBudget = 9_700;
      const tight = assemble(tightBudget);
      for (const marker of ['CH1_START', 'CH1_END', 'CH2_START', 'CH2_END']) {
        expect(tight.dynamicUserPrompt).toContain(marker);
      }
      expect(tight.slices.some((slice) => slice.slot === 'reference_pack')).toBe(false);
      expect(totalWithOutput(tight)).toBeLessThanOrEqual(tightBudget);

      expect(totalWithOutput(tight)).toBeGreaterThan(8_600);
      const ultraTight = assemble(8_600);
      expect(ultraTight.dynamicUserPrompt).not.toContain('CH1_START');
      expect(ultraTight.dynamicUserPrompt).toContain('CH2_START');
      expect(ultraTight.dynamicUserPrompt).toContain('CH2_END');
      expect(totalWithOutput(ultraTight)).toBeLessThanOrEqual(8_600);
    } finally {
      await kernel.stop();
    }

    // Voice maturity assessment: Ch 3 with 2 chapters does NOT blindly equal established voice!
    // Case 1: Thin chapters (< 1000 chars) -> NOT established (`insufficient_prose`)
    const thinAssessment = assessBookVoiceEstablishment({
      workspace: {
        ...baseWs,
        recentSummaries: [
          { chapterNumber: 1, title: '一', summary: '简短一章' },
          { chapterNumber: 2, title: '二', summary: '简短二章' },
        ],
      },
      items: [{ kind: 'user_excerpt', title: '语感', text: longModernExcerpt }],
      nextChapterNumber: 3,
      recentProseTail: '短稿试写。',
      recentChaptersCount: 2,
      recentChapters: [
        { chapterNumber: 1, title: '1', content: '主角今天走了很远的路，天黑了就睡了。' },
        { chapterNumber: 2, title: '2', content: '第二天早上起来吃早饭，准备继续出发。' },
      ],
    });
    expect(thinAssessment.established).toBe(false);
    expect(thinAssessment.reason).toBe('insufficient_prose');

    // Case 2: Long chapters (>= 1000 chars) but completely off-register / low alignment -> NOT established (`low_alignment`)!
    const offRegisterText =
      '季度财务报表显示华东区域供应链库存周转率同比提升三个百分点，仓储物流调度系统完成例行升级并归档审计记录。'.repeat(14);
    const lowAlignSel = selectAdaptiveReferences({
      workspace: {
        ...baseWs,
        recentSummaries: [
          { chapterNumber: 1, title: '一', summary: '系统例行升级归档。' },
          { chapterNumber: 2, title: '二', summary: '报表盘点完成。' },
        ],
      },
      nextChapterNumber: 3,
      recentProseTail: offRegisterText.slice(-1000),
      recentChaptersCount: 2,
      recentChapters: [
        { chapterNumber: 1, title: '1', content: offRegisterText },
        { chapterNumber: 2, title: '2', content: offRegisterText },
      ],
      availableBudgetChars: 2000,
    });
    expect(lowAlignSel.voiceAssessment?.established).toBe(false);
    expect(lowAlignSel.voiceAssessment?.reason).toBe('low_alignment');
    expect(lowAlignSel.mode).toBe('early_calibration');
    expect(lowAlignSel.items.length).toBeGreaterThanOrEqual(1);
  });
});
