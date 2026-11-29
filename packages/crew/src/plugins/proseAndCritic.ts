import { Context, Service } from '@deepseek-ai/cordis';
import { applyStateDelta, lintWorldStateConsistency } from '@novel-harness/canon';
import type {
  ActorRehearsalTurn,
  ChapterStateDelta,
  CrewPreset,
  CriticReport,
  StepTelemetry,
  StoryProject,
  WorldSnapshot,
} from '@novel-harness/contracts';
import '@novel-harness/kernel';
import { STANDARD_AI_BLACKLIST, STRICT_EXTRA_BLACKLIST } from '../catalog.js';
import type { ChapterBeatPlan } from './director.js';
import type { ScreenwriterBrief } from './screenwriter.js';

declare module '@deepseek-ai/cordis' {
  interface Context {
    proseRenderer: ProseRendererService;
    criticLinter: CriticLinterService;
    canonSteward: CanonStewardService;
  }
}

function parseJsonSafe(raw: string): Record<string, unknown> | null {
  const cleaned = raw.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim();
  const s = cleaned.indexOf('{');
  const e = cleaned.lastIndexOf('}');
  if (s < 0 || e <= s) return null;
  try {
    return JSON.parse(cleaned.slice(s, e + 1)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function getActiveBlacklist(
  preset: CrewPreset,
  strictness: 'standard' | 'strict',
): string[] {
  const base =
    strictness === 'strict'
      ? [...STANDARD_AI_BLACKLIST, ...STRICT_EXTRA_BLACKLIST]
      : [...STANDARD_AI_BLACKLIST];
  return Array.from(new Set([...base, ...preset.extraBlacklist]));
}

export function lintBlacklistHits(text: string, blacklist: string[]): string[] {
  return blacklist.filter((phrase) => phrase.length > 0 && text.includes(phrase));
}

function sanitizeBlacklistClichés(text: string, blacklist: string[]): string {
  let out = text;
  const replacements: Record<string, string> = {
    嘴角勾起一抹: '唇边挑起一分',
    嘴角微微上扬: '唇角极轻地动了动',
    不由自主: '下意识',
    空气仿佛凝固: '满室骤然静得能听见灯芯爆响',
    眼神中闪过一丝: '眼底掠过一抹',
    眼中闪过一丝: '眸光倏地一沉',
    宛如实质: '沉沉压在肩头',
    令人窒息的沉默: '谁也没有先开口的死寂',
    心中涌起一股: '胸口猛地翻起一阵',
    深吸一口气: '缓缓吐出一口浊气',
    微不可察地: '极轻地',
  };
  for (const phrase of blacklist) {
    if (out.includes(phrase)) {
      out = out.split(phrase).join(replacements[phrase] || '');
    }
  }
  return out;
}

function renderStandInChapterProse(params: {
  project: StoryProject;
  snapshot: WorldSnapshot;
  beat: ChapterBeatPlan;
  turns: ActorRehearsalTurn[];
  nextChapterNumber: number;
  selectedPilotExcerpt?: string;
}): { title: string; content: string; cliffhangerHook: string } {
  const { project, snapshot, beat, turns, nextChapterNumber, selectedPilotExcerpt } = params;
  const lead = snapshot.characters.find((c) => c.role === 'protagonist') ?? snapshot.characters[0];
  const love = snapshot.characters.find((c) => c.role === 'love_interest') ?? snapshot.characters[1] ?? lead;
  const rival = snapshot.characters.find((c) => c.role === 'antagonist') ?? snapshot.characters[snapshot.characters.length - 1] ?? lead;

  const directiveList = snapshot.pendingDirectives;
  const directiveBanner =
    directiveList.length > 0
      ? `这一夜的局势偏离了所有人的预料——${directiveList.map((d) => d.instruction).join('；')}。`
      : '';

  const openingLeadIn =
    nextChapterNumber === 1 && selectedPilotExcerpt
      ? `${selectedPilotExcerpt}\n\n***\n\n门外风声未歇，正厅里的灯影已经被这一记突变彻底搅乱。`
      : `${beat.timelineLabel}，${beat.sceneLocation}灯火摇曳。${directiveBanner || `上一次交锋留下的余波尚未散尽，各怀心思的人马又一次在狭路撞了个正着。`}`;

  const turnParagraphs = turns.map((turn, idx) => {
    const actor = snapshot.characters.find((c) => c.id === turn.actorId);
    const outfitNote = idx === 0 && actor ? `一袭${actor.outfit}在烛火下格外醒目。` : '';
    return `${turn.actorName}${turn.publicAction}${outfitNote}\n\n${turn.spokenDialogue}\n\n话音落下，听在旁人耳中像寻常交锋，唯有真正懂局的人才能品出藏在字缝里的锋芒——${turn.subtext}`;
  });

  const leadItem = lead.heldItems[0] || '旧物';
  const openHook = snapshot.foreshadowing.find((f) => f.status !== 'resolved');
  const escalation = `灯光忽然晃了一下。${rival.name}本以为胜券在握，却在瞥见${lead.name}袖间那件「${leadItem}」的瞬间，指尖骤然发紧。此前种种被轻忽的细节连成了一条线，偏偏最关键的那一环——谁把消息递进了${beat.sceneLocation}——连他自己都算漏了。\n\n${love.name}站在三步之外，没有替任何人辩白，只把手里微凉的茶盏轻轻搁回托盘。瓷底撞上木案，发出一声清脆短促的叩响，恰巧截断了${rival.name}正要出口的发难。\n\n“既然旧账翻到了这一页，”${lead.name}往前迈了半步，声音平稳得近乎冷酷，“那就别急着散场。${openHook ? `关于「${openHook.title}」的另一半答案，` : '真正的好戏，'}现在才刚开锣。”`;

  const cliffhangerHook =
    beat.cliffhangerTarget ||
    `廊外忽然传来急促脚步声，一名满身湿透的信使撞开门扉，手中托着的物件让${rival.name}瞬间变了脸色。`;

  const ending = `话音未落，廊外骤然传来一阵急促得近乎失控的脚步声。门扇被撞开一条缝，寒气夹着夜雨灌进厅中，一个浑身湿透的来人跌步而入，掌心死死攥着半截染墨证物——${cliffhangerHook}。`;

  const content = [openingLeadIn, ...turnParagraphs, escalation, ending].join('\n\n');

  return {
    title: `第${nextChapterNumber}章 ${beat.chapterTitle}`,
    content,
    cliffhangerHook,
  };
}

export class ProseRendererService extends Service {
  constructor(ctx: Context) {
    super(ctx, 'proseRenderer');
  }

  async renderChapter(params: {
    project: StoryProject;
    snapshot: WorldSnapshot;
    preset: CrewPreset;
    beat: ChapterBeatPlan;
    turns: ActorRehearsalTurn[];
    nextChapterNumber: number;
    blacklist: string[];
    criticFixFeedback?: string;
    signal?: AbortSignal;
  }): Promise<{ title: string; content: string; cliffhangerHook: string; telemetry: StepTelemetry }> {
    const {
      project,
      snapshot,
      preset,
      beat,
      turns,
      nextChapterNumber,
      blacklist,
      criticFixFeedback,
      signal,
    } = params;

    const fallback = renderStandInChapterProse({
      project,
      snapshot,
      beat,
      turns,
      nextChapterNumber,
      selectedPilotExcerpt: nextChapterNumber === 1 ? project.selectedPilot?.excerpt : undefined,
    });

    const stablePrefixPrompt = `你是 StoryCrew 剧组的「金牌执笔渲染师」。
你的任务是把总导演的节拍与演员沙箱排练出的真实动作、台词、潜台词，缝合成极具沉浸感、极低 AI 味的长篇网文正文（目标 1600~2600 字，中文流畅凌厉）。
文风锚定：${preset.styleAnchor}
台词铁律：${preset.dialogueRule}
绝对禁词黑名单（出现任何一个即判定 NG 打回重拍）：${blacklist.join('、')}
严格输出 JSON：{ "title": "第X章 标题", "content": "完整正文段落（用两个换行分段）", "cliffhangerHook": "一句话章末追更钩子" }`;

    const rehearsalScript = turns
      .map(
        (t) =>
          `【${t.actorName}】动作：${t.publicAction}｜台词：${t.spokenDialogue}｜潜台词：${t.subtext}`,
      )
      .join('\n');

    const dynamicUserPrompt = `剧名：《${project.title}》 第 ${nextChapterNumber} 章（建议标题：${beat.chapterTitle}）
场景与时间：${beat.sceneLocation} / ${beat.timelineLabel}
导演节拍：${beat.beatSummary}
戏剧目标：${beat.dramaticObjective}
章末钩子要求：${beat.cliffhangerTarget}
${nextChapterNumber === 1 && project.selectedPilot ? `【无缝衔接已选试片结尾】：\n${project.selectedPilot.excerpt.slice(-300)}` : ''}
【演员隔离排练实录（必须保留角色区分度与潜台词张力，不可剧透他们隐藏的心思给对方）】：
${rehearsalScript}
${criticFixFeedback ? `【上一次 NG 打回意见，本次务必修正】：${criticFixFeedback}` : ''}
请输出成稿 JSON。`;

    const res = await this.ctx.modelRouter.invoke({
      pluginId: 'crew.prose-renderer',
      role: 'prose_renderer',
      stablePrefixPrompt,
      dynamicUserPrompt,
      jsonMode: true,
      maxTokens: 3400,
      signal,
      standInOutputHint: fallback.content.length,
    });

    if (res.usedStandIn || !res.text) {
      const cleanContent = sanitizeBlacklistClichés(fallback.content, blacklist);
      return {
        title: fallback.title,
        content: cleanContent,
        cliffhangerHook: fallback.cliffhangerHook,
        telemetry: res.telemetry,
      };
    }

    const parsed = parseJsonSafe(res.text);
    const rawContent =
      parsed && typeof parsed.content === 'string' && parsed.content.length > 200
        ? parsed.content.trim()
        : res.text.length > 300 && !res.text.trim().startsWith('{')
          ? res.text.trim()
          : fallback.content;

    const title =
      parsed && typeof parsed.title === 'string' ? parsed.title : fallback.title;
    const cliffhangerHook =
      parsed && typeof parsed.cliffhangerHook === 'string'
        ? parsed.cliffhangerHook
        : fallback.cliffhangerHook;

    return {
      title,
      content: rawContent,
      cliffhangerHook,
      telemetry: res.telemetry,
    };
  }
}

export class CriticLinterService extends Service {
  constructor(ctx: Context) {
    super(ctx, 'criticLinter');
  }

  async reviewChapter(params: {
    content: string;
    preset: CrewPreset;
    strictness: 'standard' | 'strict';
    continuityIssues: string[];
    leakWarnings: string[];
    attempt: number;
    signal?: AbortSignal;
  }): Promise<{ report: CriticReport; telemetry: StepTelemetry }> {
    const { content, preset, strictness, continuityIssues, leakWarnings, attempt, signal } = params;
    const blacklist = getActiveBlacklist(preset, strictness);
    const blacklistHits = lintBlacklistHits(content, blacklist);
    const allContinuity = [...continuityIssues, ...leakWarnings];

    const res = await this.ctx.modelRouter.invoke({
      pluginId: 'crew.critic-linter',
      role: 'critic_linter',
      stablePrefixPrompt:
        '你是 StoryCrew 剧组的「毒舌审片官」。严格检查正文是否 AI 味重、说教感强、节奏拖沓或角色同质化。输出严格 JSON：{ "score": 1到5的数字, "feedback": "一句毒舌但可执行的修改意见或放行评语" }',
      dynamicUserPrompt: `静态黑名单命中：${blacklistHits.join('、') || '0 命中'}
连续性/隔离告警：${allContinuity.join('；') || '无'}
待审正文节选（前 1200 字）：\n${content.slice(0, 1200)}`,
      jsonMode: true,
      maxTokens: 300,
      signal,
      standInOutputHint: 140,
    });

    let score = blacklistHits.length === 0 && allContinuity.length === 0 ? 4.4 : 2.8;
    let feedback =
      blacklistHits.length > 0
        ? `命中 AI 套话黑名单（${blacklistHits.join('、')}），请立刻改写为具象动作描写！`
        : allContinuity.length > 0
          ? `存在设定/隔离冲突（${allContinuity.join('；')}），需修正状态衔接！`
          : '零套话命中、角色台词区分度清晰、章末钩子有力，准予放行。';

    if (!res.usedStandIn && res.text) {
      const parsed = parseJsonSafe(res.text);
      if (parsed && typeof parsed.score === 'number') {
        score = Math.max(1, Math.min(5, parsed.score));
      }
      if (parsed && typeof parsed.feedback === 'string') {
        feedback = parsed.feedback;
      }
    }

    const passed = blacklistHits.length === 0 && allContinuity.length === 0 && score >= 3.6;

    return {
      report: {
        passed,
        score: Number(score.toFixed(1)),
        blacklistHits,
        continuityIssues: allContinuity,
        feedback,
        attempt,
      },
      telemetry: res.telemetry,
    };
  }
}

export class CanonStewardService extends Service {
  constructor(ctx: Context) {
    super(ctx, 'canonSteward');
  }

  async extractAndCanonize(params: {
    prevSnapshot: WorldSnapshot;
    beat: ChapterBeatPlan;
    screenwriterBrief: ScreenwriterBrief;
    chapterContent: string;
    nextChapterNumber: number;
    signal?: AbortSignal;
  }): Promise<{
    nextSnapshot: WorldSnapshot;
    delta: ChapterStateDelta;
    continuityErrors: string[];
    telemetry: StepTelemetry;
  }> {
    const {
      prevSnapshot,
      beat,
      screenwriterBrief,
      chapterContent,
      nextChapterNumber,
      signal,
    } = params;

    const lead = prevSnapshot.characters.find((c) => c.role === 'protagonist') ?? prevSnapshot.characters[0];
    const love = prevSnapshot.characters.find((c) => c.role === 'love_interest');
    const rival = prevSnapshot.characters.find((c) => c.role === 'antagonist');

    const defaultDelta: ChapterStateDelta = {
      timelineLabel: beat.timelineLabel,
      currentSceneLocation: beat.sceneLocation,
      tensionDelta: nextChapterNumber % 3 === 0 ? -6 : 8,
      characterUpdates: [
        {
          characterId: lead.id,
          location: beat.sceneLocation,
          emotionalState: '冷静锐利、步步紧逼',
          addPublicFacts: [`第${nextChapterNumber}章于${beat.sceneLocation}占据主动`],
        },
        ...(love
          ? [
              {
                characterId: love.id,
                location: beat.sceneLocation,
                affectionDelta: 4,
                emotionalState: '克制试探下暗潮涌动',
              },
            ]
          : []),
        ...(rival
          ? [
              {
                characterId: rival.id,
                location: beat.sceneLocation,
                affectionDelta: -5,
                emotionalState: '表面镇定、暗中警惕',
              },
            ]
          : []),
      ],
      newForeshadowing: screenwriterBrief.suggestedNewForeshadowing
        ? [screenwriterBrief.suggestedNewForeshadowing]
        : [],
      resolveForeshadowingIds: screenwriterBrief.targetResolveForeshadowingId
        ? [
            {
              id: screenwriterBrief.targetResolveForeshadowingId,
              payoffNote: `第${nextChapterNumber}章于${beat.sceneLocation}正式引爆回收`,
            },
          ]
        : [],
      completedFutureBeatIds: beat.futureBeatWovenId ? [beat.futureBeatWovenId] : [],
      consumedDirectiveIds: beat.directivesAddressed,
      summaryAddition: `${beat.beatSummary}（钩子：${beat.cliffhangerTarget}）`,
    };

    const res = await this.ctx.modelRouter.invoke({
      pluginId: 'crew.canon-steward',
      role: 'canon_steward',
      stablePrefixPrompt: `你是 StoryCrew 剧组的「场务 / 服化道状态官」。
请从刚刚完稿的章节正文中提取确定性状态变更 JSON（ChapterStateDelta）：
{ "timelineLabel": "...", "currentSceneLocation": "...", "tensionDelta": -20到20, "characterUpdates": [{ "characterId": "...", "location": "...", "outfit": "...", "addInjuries": [], "addItems": [], "removeItems": [], "affectionDelta": -15到15, "emotionalState": "...", "addPublicFacts": [] }], "newForeshadowing": [{"title":"...","description":"..."}], "summaryAddition": "40字以内本章精炼摘要" }
严禁编造不存在的 characterId，只使用提供的角色 ID。`,
      dynamicUserPrompt: `角色 ID 列表：${prevSnapshot.characters.map((c) => `${c.id}=${c.name}`).join('，')}
第 ${nextChapterNumber} 章正文节选：\n${chapterContent.slice(0, 1800)}`,
      jsonMode: true,
      maxTokens: 900,
      signal,
      standInOutputHint: 300,
    });

    let finalDelta = defaultDelta;
    if (!res.usedStandIn && res.text) {
      const parsed = parseJsonSafe(res.text);
      if (parsed && typeof parsed.summaryAddition === 'string') {
        const validIds = new Set(prevSnapshot.characters.map((c) => c.id));
        const rawUpdates = Array.isArray(parsed.characterUpdates)
          ? (parsed.characterUpdates as NonNullable<ChapterStateDelta['characterUpdates']>).filter(
              (u) => u && typeof u.characterId === 'string' && validIds.has(u.characterId),
            )
          : defaultDelta.characterUpdates;

        finalDelta = {
          ...defaultDelta,
          timelineLabel:
            typeof parsed.timelineLabel === 'string'
              ? parsed.timelineLabel
              : defaultDelta.timelineLabel,
          currentSceneLocation:
            typeof parsed.currentSceneLocation === 'string'
              ? parsed.currentSceneLocation
              : defaultDelta.currentSceneLocation,
          tensionDelta:
            typeof parsed.tensionDelta === 'number'
              ? parsed.tensionDelta
              : defaultDelta.tensionDelta,
          characterUpdates: rawUpdates && rawUpdates.length > 0 ? rawUpdates : defaultDelta.characterUpdates,
          newForeshadowing: Array.isArray(parsed.newForeshadowing)
            ? (parsed.newForeshadowing as ChapterStateDelta['newForeshadowing'])
            : defaultDelta.newForeshadowing,
          summaryAddition: parsed.summaryAddition,
        };
      }
    }

    const nextSnapshot = applyStateDelta(prevSnapshot, finalDelta, nextChapterNumber);
    const issues = lintWorldStateConsistency(prevSnapshot, nextSnapshot, finalDelta);
    const continuityErrors = issues
      .filter((i) => i.severity === 'error')
      .map((i) => i.message);

    return {
      nextSnapshot,
      delta: finalDelta,
      continuityErrors,
      telemetry: res.telemetry,
    };
  }
}

export const proseAndCriticPlugins = {
  name: 'crew-prose-critic-steward',
  inject: ['pluginRegistry', 'modelRouter'] as const,
  apply(ctx: Context): void {
    new ProseRendererService(ctx);
    new CriticLinterService(ctx);
    new CanonStewardService(ctx);

    const d1 = ctx.pluginRegistry.register({
      id: 'crew-canon-steward',
      name: '场务 / 服化道状态官插件',
      version: '1.0.0',
      category: 'crew',
      role: 'canon_steward',
      description: '每章完结做原子化状态提取与一致校验（生死/伤势/衣着/道具/好感/认知边界）。',
      status: 'active',
      cordisService: 'canonSteward',
    });
    const d2 = ctx.pluginRegistry.register({
      id: 'crew-prose-renderer',
      name: '执笔渲染师插件',
      version: '1.0.0',
      category: 'crew',
      role: 'prose_renderer',
      description: '将导演分镜与演员隔离排练实录渲染为沉浸网文成片，支持按剧组配方切换文风。',
      status: 'active',
      cordisService: 'proseRenderer',
    });
    const d3 = ctx.pluginRegistry.register({
      id: 'crew-critic-linter',
      name: '毒舌审片官 & 去 AI 味门禁插件',
      version: '1.0.0',
      category: 'crew',
      role: 'critic_linter',
      description: '结合高频 AI 套话黑名单 Lint、秘密泄漏检测与连贯性审计，不达标即静默 NG 重拍。',
      status: 'active',
      cordisService: 'criticLinter',
    });

    ctx.effect(() => () => {
      d3();
      d2();
      d1();
    });
  },
};
