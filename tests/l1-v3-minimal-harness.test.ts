import { describe, expect, it } from 'vitest';
import type { CodexEntry, StoryWorkspaceSnapshot } from '@novel-harness/contracts';
import {
  mergeCodexUpserts,
  selectActiveCodexEntries,
  storyCrewBundlePlugin,
} from '@novel-harness/crew';
import { NovelHarnessKernel } from '@novel-harness/kernel';

describe('L1 v3.0 极简毛坯房专项验收测试（Codex 按需唤醒 / 自由增 NPC / 卷志折叠 / 零污染分叉 / 按需心声）', () => {
  it('1. Codex 按需唤醒：20 条词条中仅命中与紧邻的 3~5 条进入上下文，未提及词条 0 注入，且 01_soul.md 跨章字节恒定', async () => {
    const codex: CodexEntry[] = [
      {
        id: 'lead_1',
        category: 'character',
        title: '林砚',
        aliases: ['阿砚'],
        summary: '陨星镇药坊少年，嘴硬护短，当前开脉境。',
        alwaysActive: true,
        status: 'active',
        introducedChapter: 0,
        lastMentionedChapter: 9,
      },
      {
        id: 'bond_1',
        category: 'character',
        title: '昭离',
        aliases: ['红衣残魂'],
        summary: '寄身铜玦中的残魂，毒舌护短。',
        alwaysActive: true,
        status: 'active',
        introducedChapter: 0,
        lastMentionedChapter: 9,
      },
      {
        id: 'npc_chen',
        category: 'character',
        title: '陈老汉',
        aliases: ['老药师', '老陈头'],
        summary: '济苦药坊掌柜，善配毒草药方。',
        alwaysActive: false,
        status: 'active',
        introducedChapter: 1,
        lastMentionedChapter: 3,
      },
      {
        id: 'power_fire',
        category: 'world_power',
        title: '逆星焚脉',
        aliases: ['赤星煞火'],
        summary: '吞毒化玄的禁脉，越阶催动必灼伤心脉。',
        alwaysActive: false,
        status: 'active',
        introducedChapter: 2,
        lastMentionedChapter: 4,
      },
    ];

    // Add 16 dormant props, far-away places, and off-stage NPCs (total = 20 entries)
    for (let i = 1; i <= 16; i++) {
      codex.push({
        id: `dormant_${i}`,
        category: i % 2 === 0 ? 'thread_anchor' : 'location_faction',
        title: `远方旧物_${i}`,
        aliases: [`无关道具_${i}`],
        summary: `这是第1章出现过但本章完全未提及的陈旧线索或远方地名编号${i}。`,
        alwaysActive: false,
        status: 'active',
        introducedChapter: 1,
        lastMentionedChapter: 1,
      });
    }

    expect(codex).toHaveLength(20);

    // Scan text mentions ONLY "老药师" (alias of 陈老汉) and "逆星焚脉" (exact title)
    const active = selectActiveCodexEntries({
      codex,
      scanText: '林砚扶着咳嗽不止的老药师坐下，胸口那道逆星焚脉又开始发烫。',
      nextChapterNumber: 10,
      maxBudgetChars: 950,
    });

    const ids = active.map((e) => e.id);
    expect(ids).toContain('lead_1');
    expect(ids).toContain('bond_1');
    expect(ids).toContain('npc_chen'); // woken via alias "老药师"!
    expect(ids).toContain('power_fire'); // woken via title "逆星焚脉"!
    expect(active.length).toBeGreaterThanOrEqual(4);
    expect(active.length).toBeLessThanOrEqual(5);

    // Every single unmentioned dormant item MUST have 0 injection!
    for (let i = 1; i <= 16; i++) {
      expect(ids).not.toContain(`dormant_${i}`);
    }

    // Verify ContextAssembler byte-identical stablePrefixPrompt across chapters & zero hardcoded style walls
    const kernel = new NovelHarnessKernel({ dbPath: ':memory:' });
    await kernel.ctx.plugin(storyCrewBundlePlugin);
    await kernel.start();

    const ws: StoryWorkspaceSnapshot = {
      version: 3,
      soulMd: '一部节奏爽快、大开大合的东方玄幻连载。',
      codex,
      volumeMilestonesMd: '【第1~4章卷志】林砚离开药坊踏入黑市。',
      recentSummaries: [{ chapterNumber: 9, title: '夜雨', summary: '林砚负伤返镇。' }],
      whisperMd: '',
      pendingReaderNotes: [],
    };

    const ctxCh10 = kernel.ctx.contextAssembler.assemble({
      bookTitle: '烬星行',
      nextChapterNumber: 10,
      workspace: ws,
      recentProseTail: '林砚扶着老药师坐下，逆星焚脉发烫。',
    });
    const ctxCh11 = kernel.ctx.contextAssembler.assemble({
      bookTitle: '烬星行',
      nextChapterNumber: 11,
      workspace: {
        ...ws,
        whisperMd: '可自然引入新的城主府线。',
      },
      recentProseTail: '林砚推开门，走进清晨薄雾。',
    });

    expect(ctxCh10.stablePrefixPrompt).toBe(ctxCh11.stablePrefixPrompt);
    expect(ctxCh10.dynamicUserPrompt).not.toContain('远方旧物_1');
    expect(ctxCh10.dynamicUserPrompt).not.toContain('04_whisper.md'); // omitted when empty!
    expect(ctxCh11.dynamicUserPrompt).toContain('04_whisper.md');
    // Zero v2 hardcoded style dogma walls in stablePrefixPrompt
    expect(ctxCh10.stablePrefixPrompt).not.toContain('嘴角勾起一抹');
    expect(ctxCh10.stablePrefixPrompt).not.toContain('80% 透明人话');

    await kernel.stop();
  });

  it('2. 自由新增 NPC & 防重名：笔记秘书可自由登记任意新配角真名入 02_codex，绝无 UNKNOWN_CHARACTER 拦截', () => {
    const initial: CodexEntry[] = [
      {
        id: 'codex_lead',
        category: 'character',
        title: '林砚',
        aliases: ['阿砚'],
        summary: '主角。',
        alwaysActive: true,
        status: 'active',
        introducedChapter: 0,
        lastMentionedChapter: 0,
      },
    ];

    // Chapter 1 invents two brand-new named NPCs freely
    const afterCh1 = mergeCodexUpserts({
      existing: initial,
      chapterNumber: 1,
      upserts: [
        {
          category: 'character',
          title: '陈百草',
          aliases: ['老陈头', '老药师'],
          summary: '济苦药坊老掌柜，身怀旧疾，待林砚如亲孙。',
          status: 'active',
        },
        {
          category: 'character',
          title: '赵铁柱',
          aliases: ['赵掌柜'],
          summary: '镇西铁匠铺老板，暗中与黑市有往来。',
          status: 'active',
        },
      ],
    });

    expect(afterCh1.addedTitles).toEqual(['陈百草', '赵铁柱']);
    expect(afterCh1.codex).toHaveLength(3);

    // Chapter 3 updates 陈百草 using only his alias "老陈头" -> must dedupe & update, NOT create duplicate!
    const afterCh3 = mergeCodexUpserts({
      existing: afterCh1.codex,
      chapterNumber: 3,
      upserts: [
        {
          category: 'character',
          title: '老陈头',
          aliases: ['陈掌柜'],
          summary: '服下蚀骨莲后病情暂稳，交出半块古玉。',
          status: 'active',
        },
      ],
    });

    expect(afterCh3.addedTitles).toHaveLength(0);
    expect(afterCh3.updatedTitles).toEqual(['陈百草']);
    expect(afterCh3.codex).toHaveLength(3);
    const chen = afterCh3.codex.find((e) => e.title === '陈百草')!;
    expect(chen.aliases).toContain('陈掌柜');
    expect(chen.lastMentionedChapter).toBe(3);
    expect(chen.summary).toContain('蚀骨莲');
  });

  it('3 & 4 & 5. 取消第 6 章硬切，由模型在第 7 章判定换卷触发可恢复归档并收窄第 8 章为单章原文 + 第 8 章平行分叉零污染 + 默认 0 次角色心声 + 读者视图物理隔离', async () => {
    const kernel = new NovelHarnessKernel({ dbPath: ':memory:' });
    await kernel.ctx.plugin(storyCrewBundlePlugin);
    await kernel.start();
    kernel.router.updateConfig({
      lookAheadEnabled: false,
      activeProfile: 'webnovel-flow',
      pipelineVersion: 'v3',
    });
    kernel.router.applyGlobalProvider('agent_bridge', 'v3-test-bridge');

    const callLog: Array<{ role: string; pluginId: string }> = [];
    const writerPromptsByChapter = new Map<number, string>();

    kernel.router.setCustomInvoker(async (req) => {
      callLog.push({ role: req.role, pluginId: req.pluginId });

      if (req.pluginId === 'crew.empathy-intake.start') {
        return {
          text: JSON.stringify({
            steps: [
              {
                stepIndex: 1,
                gentleQuestion: '合上书以后，哪一幕最容易浮出来？',
                allowSkipLabel: '随缘，直接翻开第一页',
                options: [
                  { id: 'o1', excerpt: '我早就知道救不了你，所以我不是来救你的，我是来陪你的。' },
                  { id: 'o2', excerpt: '被踩进泥里的废脉少年，一夕之间把天掀翻。' },
                ],
              },
            ],
          }),
        };
      }

      if (req.pluginId === 'crew.empathy-intake.commit') {
        return {
          text: JSON.stringify({
            bookTitle: '星火长歌',
            epigraph: '长夜尽头，总有人先点起一盏不肯灭的灯。',
            worldStage: '东方玄幻',
            soulMd:
              '这是一部通俗畅快、节奏利落、大开大合的东方玄幻长篇连载。故事从边城药坊的废脉少年林砚与寄宿在裂纹铜玦里的赤衣残魂昭离起手，外头是六境玄道与巡星司层层压顶的秩序。以上偏好仅为克制风向参考而非仿写清单，请展开独立原创故事并保留反预期惊喜。',
            initialCodex: [
              {
                category: 'character',
                title: '林砚',
                aliases: ['阿砚'],
                summary: '边城废脉少年，当前开脉境。',
                alwaysActive: true,
              },
              {
                category: 'character',
                title: '昭离',
                aliases: ['红衣少女'],
                summary: '寄居玉玦中的残魂，毒舌护短。',
                alwaysActive: true,
              },
            ],
          }),
        };
      }

      if (req.pluginId === 'harness.direct-stream-writer') {
        const chMatch = req.dynamicUserPrompt.match(/第 (\d+) 章/);
        const chNum = chMatch ? Number(chMatch[1]) : 1;
        writerPromptsByChapter.set(chNum, req.dynamicUserPrompt);
        const body = `第${chNum}章夜色如墨，林砚与昭离穿行在青石巷口，新出场配角沈七郎提刀拦路，双方爆发激烈冲突与突破危机。`.repeat(16);
        return {
          text: `# 第${chNum}章 风起第${chNum}夜\n\n${body}`,
        };
      }

      if (req.pluginId === 'harness.async-scribe.extract') {
        const chMatch = req.dynamicUserPrompt.match(/第 (\d+) 章/);
        const chNum = chMatch ? Number(chMatch[1]) : 1;
        return {
          text: JSON.stringify({
            chapterSummary: `第${chNum}章林砚与新配角沈七郎在青石巷爆发冲突并险胜突破，局势骤变。`,
            codexUpserts: [
              {
                category: 'character',
                title: `配角_${chNum}号`,
                aliases: [`江湖客${chNum}`],
                summary: `第${chNum}章登场的江湖武者，与林砚交手后离场。`,
                alwaysActive: false,
                status: chNum <= 2 ? 'resolved' : 'active',
              },
            ],
            wovenReaderNoteIds: [],
            cliffhangerHook: `第${chNum}章末尾新的强敌逼近。`,
            // Model-driven volume transition at Chapter 7 (NOT hardcoded at Chapter 6!)
            volumeTransition:
              chNum === 7
                ? {
                    shouldTransition: true,
                    reason: '边城七夜风波彻底收束，林砚与昭离启程北上进入新舞台。',
                    volumeTitle: '边城风起',
                  }
                : { shouldTransition: false },
          }),
        };
      }

      if (req.pluginId === 'harness.async-scribe.compact') {
        return {
          text: JSON.stringify({
            milestone:
              '林砚于边城连战数位强敌并初次突破开脉桎梏，结下巡星司死仇，带着昭离决意北上寻药。',
          }),
        };
      }

      if (req.pluginId === 'harness.adaptive-dispatcher') {
        return {
          text: '前卷风波已收束，接下来可顺势推开北上新舞台。\n若有读者纸条，请自然融入后续一两章。',
        };
      }

      if (req.pluginId.startsWith('ext.offstage-actor')) {
        return {
          text: JSON.stringify({
            title: '昭离 · 暗夜心声',
            mood: '嘴硬记挂',
            entry: '这蠢货打起架来真不要命，经脉还没养好就硬拼，回头非得骂醒他不可。',
          }),
        };
      }

      throw new Error(`Unexpected call: ${req.role}/${req.pluginId}`);
    });

    // 1. Empathy Intake -> direct project creation (ZERO 3-pilot step!)
    const started = await kernel.ctx.storyCrew.startEmpathyIntake('逆天邪神 火星引力');
    expect(started.session.steps).toHaveLength(1);
    const committed = await kernel.ctx.storyCrew.commitEmpathyIntake({
      sessionId: started.session.id,
      choices: [{ stepIndex: 1, optionId: 'o1' }],
    });
    const projectId = committed.project.id;
    const mainBranchId = committed.project.activeBranchId;

    // 2. Produce 8 consecutive chapters via v3 `webnovel-flow`
    const chapters = [];
    for (let i = 1; i <= 8; i++) {
      const ch = await kernel.ctx.storyCrew.produceNextChapter(projectId, mainBranchId);
      chapters.push(ch);
    }

    // Verify Chapter 6 did NOT auto-compact (hardcoded 6-chapter cut is removed!)
    expect(chapters[4].compactionTriggered).toBe(false);
    expect(chapters[5].compactionTriggered).toBe(false);
    expect(chapters[5].worldSnapshot.workspace?.recentSummaries).toHaveLength(6);

    // Verify Chapter 7 model-judged volume transition triggered recoverable archival + 1-chapter narrowing!
    expect(chapters[6].compactionTriggered).toBe(true);
    expect(chapters[6].volumeTransitionTriggered).toBe(true);
    expect(chapters[6].worldSnapshot.workspace?.volumeMilestonesMd).toContain('【第1~6章卷志 · 边城风起】');
    expect(chapters[6].worldSnapshot.workspace?.recentSummaries).toHaveLength(1); // Ch 7 remains
    expect(chapters[6].worldSnapshot.workspace?.archivedVolumes).toHaveLength(1);
    expect(chapters[6].worldSnapshot.workspace?.archivedVolumes?.[0].summaries).toHaveLength(6);
    expect(chapters[6].worldSnapshot.workspace?.recentProseWindowChapters).toBe(1);
    // Resolved entries from Ch1-Ch2 got archived cleanly during volume transition
    expect(
      chapters[6].worldSnapshot.workspace?.codex.find((e) => e.title === '配角_1号')?.status,
    ).toBe('archived');

    // Verify Chapter 8 prompt narrowed to ONLY Chapter 7 (1 chapter), then restored window back to 2!
    const promptCh8 = writerPromptsByChapter.get(8) ?? '';
    expect(promptCh8).toContain('<<< 第7章原文开始');
    expect(promptCh8).not.toContain('<<< 第6章原文开始');
    expect(chapters[7].recentProseWindowChapters).toBe(1);

    // Verify Chapter 8 ends with 2 recent summaries (Ch7, Ch8), restored window = 2, + non-empty milestone
    const mainWsBeforeFork = (await kernel.ctx.storyCrew.getBranchWorkspace(projectId, mainBranchId))
      .workspace;
    expect(mainWsBeforeFork.recentSummaries).toHaveLength(2);
    expect(mainWsBeforeFork.recentProseWindowChapters).toBe(2);
    expect(mainWsBeforeFork.codex.length).toBeGreaterThanOrEqual(10); // 2 initial + 8 freely added NPCs!

    // Verify AdaptiveDispatcher ran ONLY on Ch7 model-judged volume transition (0 wasted calls on normal chapters!)
    const dispatcherCalls = callLog.filter((c) => c.role === 'adaptive_dispatcher');
    expect(dispatcherCalls).toHaveLength(1);

    // Verify ZERO automatic actor-whisper / offstage-actor calls across all 8 chapters!
    const actorCallsBeforeRootClick = callLog.filter((c) => c.role === 'actor_sandbox');
    expect(actorCallsBeforeRootClick).toHaveLength(0);
    expect(chapters.every((c) => c.secretDiaries.length === 0)).toBe(true);

    // Verify Presentation Boundary Contract: Reader mode strips workspace & backstage telemetry!
    const readerDto = kernel.ctx.storyCrew.getProjectDetailForPresentation(projectId, 'reader');
    expect(readerDto.presentationMode).toBe('reader');
    expect(readerDto.activeSnapshot.workspace).toBeUndefined();
    expect(readerDto.recentEvents).toHaveLength(0);
    expect(readerDto.chapters[0].telemetry.steps).toHaveLength(0);

    // Verify Root on-demand actor-whisper generates once and caches on repeat click!
    const whisper1 = await kernel.ctx.storyCrew.generateOnDemandActorWhisper({
      projectId,
      chapterId: chapters[2].id,
    });
    expect(whisper1.fromCache).toBe(false);
    expect(whisper1.diaries.length).toBeGreaterThanOrEqual(1);
    const actorCallsAfterClick = callLog.filter((c) => c.role === 'actor_sandbox').length;
    expect(actorCallsAfterClick).toBeGreaterThanOrEqual(1);

    const whisper2 = await kernel.ctx.storyCrew.generateOnDemandActorWhisper({
      projectId,
      chapterId: chapters[2].id,
    });
    expect(whisper2.fromCache).toBe(true);
    expect(callLog.filter((c) => c.role === 'actor_sandbox').length).toBe(actorCallsAfterClick);

    // Verify Parallel Universe Fork at Chapter 8: editing workspace & submitting reader note on forked branch
    // causes ZERO pollution on original main branch!
    const { branch: altBranch } = await kernel.ctx.storyCrew.forkParallelUniverse({
      projectId,
      fromChapterId: chapters[7].id,
      branchName: '第8章分叉线',
      hypothesis: '林砚在第8章末尾选择放弃北上，直接杀回星庭分殿',
      autoProduceFirstChapter: false,
    });

    await kernel.ctx.storyCrew.updateBranchWorkspace({
      projectId,
      branchId: altBranch.id,
      patch: {
        soulMd: '【平行宇宙改写书魂】孤注一掷杀回分殿的复仇线。',
      },
    });
    await kernel.ctx.storyCrew.submitReaderNote({
      projectId,
      branchId: altBranch.id,
      note: '让昭离提前觉醒一道星纹护主',
    });

    const altWs = (await kernel.ctx.storyCrew.getBranchWorkspace(projectId, altBranch.id)).workspace;
    const mainWsAfterFork = (await kernel.ctx.storyCrew.getBranchWorkspace(projectId, mainBranchId))
      .workspace;

    expect(altWs.soulMd).toContain('平行宇宙改写书魂');
    expect(altWs.pendingReaderNotes.some((n) => n.note.includes('昭离提前觉醒'))).toBe(true);

    // Main branch MUST be 100% untouched!
    expect(mainWsAfterFork.soulMd).toBe(mainWsBeforeFork.soulMd);
    expect(mainWsAfterFork.soulMd).not.toContain('平行宇宙改写书魂');
    expect(mainWsAfterFork.pendingReaderNotes).toHaveLength(0);
    expect(kernel.canon.getChapterLineage(mainBranchId)).toHaveLength(8);

    await kernel.stop();
  });
});
