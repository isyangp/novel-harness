import { describe, expect, it } from 'vitest';
import { applyStateDelta, computeNextMiniArcState } from '@novel-harness/canon';
import type { WorldSnapshot } from '@novel-harness/contracts';
import { storyCrewBundlePlugin, StructuredOutputError } from '@novel-harness/crew';
import { NovelHarnessKernel, type CustomModelInvoker } from '@novel-harness/kernel';

function makeV2Snapshot(): WorldSnapshot {
  return {
    projectId: 'proj_v2',
    branchId: 'br_main',
    chapterNumber: 0,
    timelineLabel: '序幕 · 秋雨初落',
    currentSceneLocation: '流云镇 · 旧药铺',
    tensionLevel: 45,
    worldRules: ['玄境九重壁垒森严，越阶强催必伤心脉'],
    schemaVersion: 2,
    powerScaleRules: ['玄境九重壁垒森严，越阶强催必伤心脉'],
    livingAnchors: [
      {
        id: 'anc_1',
        label: '豁口粗瓷碗',
        emotionalWeight: '妹妹生病那夜熬药用的旧碗，承载主角唯一的烟火念想',
        introducedChapter: 0,
        status: 'active',
      },
    ],
    unpaidDebts: [
      {
        id: 'debt_1',
        kind: 'thrill_grudge',
        summary: '城主府少爷踩碎药炉的旧债',
        createdChapter: 0,
        intensity: 4,
        resolved: false,
      },
    ],
    miniArc: {
      arcIndex: 1,
      chapterInArc: 0,
      plannedArcLength: 3,
      currentPhase: 'build_up',
      arcGoal: '黄金三章：立温情与困境 -> 加压 -> 破局',
    },
    characters: [
      {
        id: 'char_lead',
        name: '林砚',
        role: 'protagonist',
        archetype: '嘴硬护短的废脉药徒',
        speechStyle: '市井自然口语，触及底线则极其简短',
        aliveStatus: 'alive',
        location: '流云镇 · 旧药铺',
        outfit: '洗旧青布短褐',
        injuries: [],
        heldItems: ['豁口粗瓷碗', '残缺黑玉珠'],
        affection: 20,
        publicFacts: ['流云镇人人轻贱的废脉药徒'],
        knownSecretIds: ['sec_lead'],
        privateAgenda: '凑够灵药替赤衣魂灵稳住本源，同时查清当年毁脉真凶',
        emotionalState: '克制隐忍',
        soulProfile: {
          virtueAndCode: '嘴上爱算计银钱，但绝不拿身边人的命换苟活',
          temperamentAndFlaw: '平时懒散爱贫嘴，一碰逆鳞就发狠不计后果',
          coreObsession: '保住旧药铺这点热气，绝不让她在自己眼前消散',
          powerTierAndCost: '玄脉残破仅余一重境，强催黑玉珠毒火会灼裂肺腑',
          speechTaboos: ['绝不讲排比大道理', '绝不端着架子打机锋'],
          voiceSamples: ['“药凉了就苦了，快喝。”', '“你动我行，碰她一下试试？”'],
        },
      },
      {
        id: 'char_bond',
        name: '赤槿',
        role: 'wildcard',
        archetype: '毒舌护短的红衣残魂',
        speechStyle: '嫌弃里藏着偏心，从不直说软话',
        aliveStatus: 'alive',
        location: '黑玉珠识海',
        outfit: '绯红残纹纱衣',
        injuries: ['魂源枯竭'],
        heldItems: ['星蚀残印'],
        affection: 65,
        publicFacts: ['外人看不见的珠中红影'],
        knownSecretIds: ['sec_bond'],
        privateAgenda: '撑到林砚筑成玄脉再散，绝不让他知道自己只剩两次出手余力',
        emotionalState: '嘴硬心软',
      },
      {
        id: 'char_rival',
        name: '周临渊',
        role: 'antagonist',
        archetype: '城主府少主',
        speechStyle: '慢条斯理、居高临下',
        aliveStatus: 'alive',
        location: '流云镇 · 城主府',
        outfit: '银线玄袍',
        injuries: [],
        heldItems: ['寒铁扇'],
        affection: -75,
        publicFacts: ['流云镇第一年轻高手，玄境四重'],
        knownSecretIds: ['sec_rival'],
        privateAgenda: '三天后强夺旧药铺地契并逼交残缺黑玉珠',
        emotionalState: '傲慢笃定',
      },
    ],
    secrets: [
      {
        id: 'sec_lead',
        title: '残缺黑玉珠吞毒重铸玄脉',
        content: '黑玉珠并非废石，正缓慢替林砚重塑经脉。',
        holderIds: ['char_lead'],
        originChapter: 0,
        revealedToAll: false,
      },
      {
        id: 'sec_bond',
        title: '赤槿仅剩两次强行出手余力',
        content: '再动用两次星蚀之力，赤槿魂火就会彻底熄灭。',
        holderIds: ['char_bond'],
        originChapter: 0,
        revealedToAll: false,
      },
      {
        id: 'sec_rival',
        title: '三年前私吞林家灵脉图谱',
        content: '毁掉林砚玄脉的毒正是周临渊亲手下的。',
        holderIds: ['char_rival'],
        originChapter: 0,
        revealedToAll: false,
      },
    ],
    foreshadowing: [],
    futureBeats: [],
    pendingDirectives: [],
    recentSummary: '秋雨初落，旧药铺里灯还亮着。',
  };
}

describe('L1 v2.0 升级专项测试：防静默降级、三维活态账本、非 JSON 主笔、动态备戏与前缀缓存', () => {
  it('暗雷拆除验证：真实/桥接模式下解析失败触发修复重试，彻底失败时抛 StructuredOutputError，绝不静默回退假模板', async () => {
    const kernel = new NovelHarnessKernel({ dbPath: ':memory:' });
    await kernel.ctx.plugin(storyCrewBundlePlugin);
    await kernel.start();
    kernel.router.applyGlobalProvider('agent_bridge', 'test-bridge');

    let badCallCount = 0;
    const alwaysBrokenInvoker: CustomModelInvoker = async () => {
      badCallCount++;
      return { text: '这不是JSON，只是胡言乱语的纯文本' };
    };
    kernel.router.setCustomInvoker(alwaysBrokenInvoker);

    await expect(kernel.ctx.storyCrew.decodeBookDna('逆天邪神')).rejects.toThrow(
      StructuredOutputError,
    );
    // 1 initial attempt + 2 repair retries = 3 calls total
    expect(badCallCount).toBe(3);

    // Now test recovery on repair retry (fails attempt 1, succeeds attempt 2)
    let repairAttempts = 0;
    kernel.router.setCustomInvoker(async (req) => {
      if (req.role === 'dna_decoder') {
        repairAttempts++;
        if (repairAttempts === 1) {
          return { text: '{ broken json' };
        }
        return {
          text: JSON.stringify({
            bookTitle: '星陨药铺',
            emotionalPoison: '护短深情与绝境反扑',
            worldRuleSkeleton: ['境界壁垒森严'],
            seedCharacters: [
              {
                id: 'char_lead',
                name: '林砚',
                role: 'protagonist',
                archetype: '废脉药徒',
                publicPersona: '低调药徒',
                privateAgenda: '护住红衣残魂',
                initialOutfit: '青布短褐',
                initialItems: ['黑玉珠'],
                initialLocation: '旧药铺',
                initialSecretTitle: '黑玉珠秘密',
                initialSecretContent: '能吞毒重脉',
                speechStyle: '市井白话',
                initialAffection: 20,
              },
              {
                id: 'char_bond',
                name: '赤槿',
                role: 'wildcard',
                archetype: '红衣残魂',
                publicPersona: '无人可见',
                privateAgenda: '助林砚破境',
                initialOutfit: '绯红纱衣',
                initialItems: ['星印'],
                initialLocation: '黑玉珠内',
                initialSecretTitle: '魂力见底',
                initialSecretContent: '只剩两次出手',
                speechStyle: '毒舌护短',
                initialAffection: 65,
              },
            ],
          }),
        };
      }
      // priming_assistant call
      return {
        text: JSON.stringify({
          prelude: {
            displayTitle: '星陨药铺',
            evocativeQuote: '“药凉了就苦了，快喝。”',
            moodWhisper: '山雨压檐之前，炉火还温着。',
          },
          internalStoryBible: {
            emotionalSpine: '护短与绝境不退',
            storyPremiseArc: '三章蓄水加压再破局',
            worldAndPowerSystem: ['玄境九重，越阶必反噬心脉'],
            pacingProfile: 'passionate_escalate',
            primingExcerpts: [
              {
                purpose: 'daily_breath',
                label: '日常呼吸',
                excerpt:
                  '锅里的苦药咕嘟咕嘟冒着白泡，他拿破蒲扇扇了半天，袖口沾了一层炉灰。对面那道红影抱着胳膊挑刺，说这火候糊了，却在药端过来时低头抿了一口，没把眉头皱到底。',
                craftNote: '烟火气与嘴硬心软',
              },
              {
                purpose: 'emotional_peak',
                label: '落刀爆发',
                excerpt:
                  '血顺着指节滴在青石上，他没擦，只抬头看着台阶上那排冷眼。声音不高，甚至还有点哑：“我早知道今天打不过。所以我不是来求你们放人的，我是来拼命的。”',
                craftNote: '极简白话收刀',
              },
            ],
            styleTaboos: ['禁止段末说教'],
          },
          characterSouls: [
            {
              characterId: 'char_lead',
              virtueAndCode: '护短不退',
              temperamentAndFlaw: '平时懒散，触逆鳞就疯',
              coreObsession: '保住她在身边',
              powerTierAndCost: '玄境一重，强催毒火伤肺腑',
              speechTaboos: ['不打机锋'],
              voiceSamples: ['“药凉了。”', '“别碰她。”'],
            },
          ],
        }),
      };
    });

    const decoded = await kernel.ctx.storyCrew.decodeBookDna('逆天邪神 星瞳茉莉');
    expect(repairAttempts).toBe(2);
    expect(decoded.dnaCard.prelude?.evocativeQuote).toContain('药凉了');
    expect(decoded.dnaCard.internalStoryBible?.preparedBy).toBe('priming_assistant');
    expect(decoded.dnaCard.internalStoryBible?.primingExcerpts.length).toBe(2);
    expect(decoded.dnaCard.seedCharacters[0].soulProfile?.voiceSamples).toContain('“药凉了。”');

    await kernel.stop();
  });

  it('三维活态账本不可变归约 + 3章波浪周期（build_up -> escalate -> payoff -> 下一卷 build_up）', () => {
    const snap0 = makeV2Snapshot();
    const arc1 = computeNextMiniArcState(snap0.miniArc, 1);
    expect(arc1).toMatchObject({ arcIndex: 1, chapterInArc: 1, currentPhase: 'build_up' });

    const snap1 = applyStateDelta(
      snap0,
      {
        powerScaleUpdates: ['星蚀之力每次动用会折损三年阳寿'],
        newAnchors: [{ label: '半截焦黑药勺', emotionalWeight: '护药炉时被烧焦的木勺' }],
        newDebts: [
          {
            kind: 'emotional_promise',
            summary: '答应赤槿入冬前去云城看雪',
            intensity: 5,
          },
        ],
        summaryAddition: '旧药铺夜雨蓄水，立下看雪之约。',
      },
      1,
    );

    // Immutability check
    expect(snap0.livingAnchors).toHaveLength(1);
    expect(snap1.livingAnchors).toHaveLength(2);
    expect(snap1.unpaidDebts).toHaveLength(2);
    expect(snap1.powerScaleRules).toContain('星蚀之力每次动用会折损三年阳寿');
    expect(snap1.miniArc?.currentPhase).toBe('build_up');

    const snap2 = applyStateDelta(
      snap1,
      {
        updateAnchors: [{ idOrLabel: '豁口粗瓷碗', callback: true, status: 'shattered' }],
        summaryAddition: '城主府踏门施压，砸碎粗瓷碗。',
      },
      2,
    );
    expect(snap2.miniArc?.currentPhase).toBe('escalate');
    expect(snap2.livingAnchors?.find((a) => a.label === '豁口粗瓷碗')?.status).toBe('shattered');
    expect(snap2.livingAnchors?.find((a) => a.label === '豁口粗瓷碗')?.lastCallbackChapter).toBe(2);

    const snap3 = applyStateDelta(
      snap2,
      {
        resolveDebtIds: ['debt_1'],
        summaryAddition: '绝境催动星火破局，清算药炉旧债。',
      },
      3,
    );
    expect(snap3.miniArc?.currentPhase).toBe('payoff');
    expect(snap3.unpaidDebts?.find((d) => d.id === 'debt_1')?.resolved).toBe(true);

    // Ch4 rolls cleanly into Arc 2 build_up
    const arc4 = computeNextMiniArcState(snap3.miniArc, 4);
    expect(arc4).toMatchObject({ arcIndex: 2, chapterInArc: 1, currentPhase: 'build_up' });
  });

  it('v2 主链端到端验证：非 JSON 主笔 + 独立去油编辑 + 按需隔离排练 + 全章不截断给场务 + 跨章字节恒定 Prefix-Cache', async () => {
    const kernel = new NovelHarnessKernel({ dbPath: ':memory:' });
    await kernel.ctx.plugin(storyCrewBundlePlugin);
    await kernel.start();
    kernel.router.updateConfig({ lookAheadEnabled: false, pipelineVersion: 'v2' });
    kernel.router.applyGlobalProvider('agent_bridge', 'subagent-mock');

    const observedCalls: Array<{
      pluginId: string;
      role: string;
      jsonMode?: boolean;
      stablePrefixPrompt: string;
      dynamicUserPrompt: string;
    }> = [];

    const TAIL_MARKER_CH1 = '【第1章尾段校验锚点：粗瓷碗滚落石阶碎成三瓣】';
    const LONG_PADDING = '秋雨顺着黑瓦滴落进青石缝里，药炉底下还压着半块没烧透的炭火。'.repeat(70);

    kernel.router.setCustomInvoker(async (req) => {
      observedCalls.push({
        pluginId: req.pluginId,
        role: req.role,
        jsonMode: req.jsonMode,
        stablePrefixPrompt: req.stablePrefixPrompt,
        dynamicUserPrompt: req.dynamicUserPrompt,
      });

      if (req.role === 'dna_decoder') {
        return {
          text: JSON.stringify({
            bookTitle: '旧炉星火',
            emotionalPoison: '护短深情与绝境不退的逆命血性',
            worldRuleSkeleton: ['玄境九重，越阶必反噬'],
            seedCharacters: makeV2Snapshot().characters.map((c) => ({
              id: c.id,
              name: c.name,
              role: c.role,
              archetype: c.archetype,
              publicPersona: c.publicFacts[0],
              privateAgenda: c.privateAgenda,
              initialOutfit: c.outfit,
              initialItems: c.heldItems,
              initialLocation: c.location,
              initialSecretTitle: '旧秘',
              initialSecretContent: '暗中护持',
              speechStyle: c.speechStyle,
              initialAffection: c.affection,
            })),
          }),
        };
      }

      if (req.role === 'priming_assistant') {
        return {
          text: JSON.stringify({
            prelude: {
              displayTitle: '旧炉星火',
              evocativeQuote: '“药凉了就苦了，趁热喝。”',
              moodWhisper: '风起前，药炉还留着最后一点暖。',
            },
            internalStoryBible: {
              emotionalSpine: '护短与绝境不退',
              storyPremiseArc: '蓄水加压再清偿',
              worldAndPowerSystem: ['玄境九重，越阶必反噬'],
              pacingProfile: 'passionate_escalate',
              primingExcerpts: [
                {
                  purpose: 'daily_breath',
                  label: '烟火切片',
                  excerpt:
                    '雨水把门帘打湿了半截，他蹲在炭炉边拿铁钳拨火，火星子噼啪跳了一下。屋里安静得很，只有瓦罐里熬药的苦香一点点散开，熏得人眼眶发涩。',
                  craftNote: '烟火气',
                },
                {
                  purpose: 'emotional_peak',
                  label: '落刀切片',
                  excerpt:
                    '他没退半步，把手里那只缺了口的粗瓷碗轻轻放回桌面，抬头迎着门口那几双居高临下的冷眼，声音沙哑却很稳：“我早知道今天走不出这条街。可你踩碎她的东西，就得赔。”',
                  craftNote: '极简人话',
                },
              ],
              styleTaboos: ['禁段末说教'],
              initialAnchors: [{ label: '豁口粗瓷碗', emotionalWeight: '唯一温热日常' }],
              initialDebts: [{ kind: 'thrill_grudge', summary: '毁脉旧债', intensity: 4 }],
            },
            characterSouls: [
              {
                characterId: 'char_lead',
                virtueAndCode: '护短到底',
                temperamentAndFlaw: '嘴硬心软',
                coreObsession: '守住她在身边',
                powerTierAndCost: '玄境一重，强催反噬肺腑',
                speechTaboos: ['不端架子'],
                voiceSamples: ['“快喝药。”', '“别碰她。”'],
              },
            ],
          }),
        };
      }

      if (req.role === 'director') {
        const isCh2 = req.dynamicUserPrompt.includes('准备规划第 2 章');
        return {
          text: JSON.stringify({
            chapterTitle: isCh2 ? '山雨压檐' : '旧炉苦药',
            sceneLocation: '流云镇 · 旧药铺',
            timelineLabel: isCh2 ? '次日黄昏' : '深秋夜雨',
            moodPhase: isCh2 ? 'escalate' : 'build_up',
            readerAftertaste: isCh2 ? '压迫感顶到喉口' : '烟火里的揪心暖意',
            povCharacterId: 'char_lead',
            hardBeats: ['熬药日常与嘴硬斗嘴', '城主府恶客逼门试探'],
            anchorsToTouch: ['豁口粗瓷碗'],
            debtsToAdvance: ['毁脉旧债'],
            worldRuleReminders: ['玄境九重，越阶必反噬'],
            needIsolatedRehearsal: isCh2,
            rehearsalFocus: isCh2 ? '双方各藏底牌的试探' : undefined,
            focalActorIds: ['char_lead', 'char_bond', 'char_rival'],
            cliffhangerTarget: '门外脚步停在檐下',
          }),
        };
      }

      if (req.role === 'actor_sandbox') {
        if (req.pluginId.startsWith('crew.actor-diary')) {
          return {
            text: JSON.stringify({
              title: '赤槿的暗记',
              mood: '嘴硬记挂',
              entry: '笨蛋一个，明明自己手都在抖，还非要把最后一碗热汤先留给我。真以为我看不出他经脉又疼了？',
            }),
          };
        }
        return {
          text: JSON.stringify({
            publicAction: '抬手拂去袖口雨珠，站定在门坎外半步',
            spokenDialogue: '“药铺明天就该换牌匾了，你还守在这干什么？”',
            subtext: '借地契压人，逼对方先亮底牌',
            hiddenThought: '他手里那颗珠子透着怪，得先探探虚实',
            diaryTitle: '雨夜试探',
            diaryMood: '暗生戒备',
            diaryEntry: '一个废脉药徒，方才眼神竟半点不怵，背后一定有古怪。',
          }),
        };
      }

      if (req.role === 'prose_renderer') {
        const isCh2 = req.dynamicUserPrompt.includes('第 2 章');
        return {
          text: `# 第${isCh2 ? 2 : 1}章 ${isCh2 ? '山雨压檐' : '旧炉苦药'}\n\n${LONG_PADDING}\n\n${isCh2 ? '第2章承接上文直面压迫。' : TAIL_MARKER_CH1}`,
        };
      }

      if (req.role === 'critic_linter') {
        const isCh2 = req.dynamicUserPrompt.includes('第 2 章');
        return {
          text: `# 第${isCh2 ? 2 : 1}章 ${isCh2 ? '山雨压檐' : '旧炉苦药'}\n\n${LONG_PADDING}\n\n${isCh2 ? '精修后的第2章正文，干净克制。' : TAIL_MARKER_CH1}`,
        };
      }

      if (req.role === 'canon_steward') {
        return {
          text: JSON.stringify({
            timelineLabel: '夜雨更深',
            currentSceneLocation: '流云镇 · 旧药铺',
            tensionDelta: 6,
            characterUpdates: [
              {
                characterId: 'char_lead',
                location: '流云镇 · 旧药铺',
                emotionalState: '心定如铁',
              },
            ],
            newAnchors: [{ label: '半块未燃尽的炭', emotionalWeight: '药铺最后的暖意' }],
            cliffhangerHook: '门外脚步忽然停在门槛前。',
            summaryAddition: '旧药铺雨夜定情与恶客逼近。',
          }),
        };
      }

      throw new Error(`Unexpected role: ${req.role}`);
    });

    const decoded = await kernel.ctx.storyCrew.decodeBookDna('逆天邪神');
    const created = await kernel.ctx.storyCrew.createProjectFromDna({
      dnaCard: decoded.dnaCard,
      skipPilots: true,
    });
    const projectId = created.project.id;

    // Produce Ch1 (needIsolatedRehearsal = false) & Ch2 (needIsolatedRehearsal = true)
    const ch1 = await kernel.ctx.storyCrew.produceNextChapter(projectId);
    const ch2 = await kernel.ctx.storyCrew.produceNextChapter(projectId);

    // Verify Ch1 skipped pre-rehearsal but still produced isolated post-chapter secret diaries!
    expect(ch1.rehearsalTurns).toHaveLength(0);
    expect(ch1.secretDiaries.length).toBeGreaterThanOrEqual(1);
    expect(ch1.pipelineVersion).toBe('v2');
    expect(ch1.stickyNote?.moodPhase).toBe('build_up');

    // Verify Ch2 triggered on-demand isolated rehearsal!
    expect(ch2.rehearsalTurns.length).toBeGreaterThanOrEqual(2);
    expect(ch2.stickyNote?.moodPhase).toBe('escalate');

    // Verify Master Drafter and Ruthless Editor BOTH used jsonMode: false!
    const drafterCalls = observedCalls.filter((c) => c.role === 'prose_renderer');
    const editorCalls = observedCalls.filter((c) => c.pluginId === 'crew.ruthless-editor');
    expect(drafterCalls).toHaveLength(2);
    expect(editorCalls).toHaveLength(2);
    expect(drafterCalls.every((c) => c.jsonMode === false)).toBe(true);
    expect(editorCalls.every((c) => c.jsonMode === false)).toBe(true);

    // Verify BYTE-IDENTICAL stablePrefixPrompt across Ch1 and Ch2 for Prefix-Cache hits!
    expect(drafterCalls[0].stablePrefixPrompt).toBe(drafterCalls[1].stablePrefixPrompt);
    const ch2DrafterStep = ch2.telemetry.steps.find((s) => s.pluginId === 'crew.prose-renderer');
    expect(ch2DrafterStep?.prefixCacheHitEst).toBe(true);

    // Verify Ch2 drafter received verbatim Ch1 tail marker!
    expect(drafterCalls[1].dynamicUserPrompt).toContain(TAIL_MARKER_CH1);

    // Verify CanonSteward received FULL Ch1 prose (> 2000 chars, NOT truncated at 1800!)
    const ch1StewardCall = observedCalls.find((c) => c.role === 'canon_steward');
    expect(ch1StewardCall?.dynamicUserPrompt).toContain(TAIL_MARKER_CH1);
    expect(ch1StewardCall!.dynamicUserPrompt.length).toBeGreaterThan(2200);

    await kernel.stop();
  });
});
