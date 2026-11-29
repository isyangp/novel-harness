import crypto from 'node:crypto';
import { Context, Service } from '@deepseek-ai/cordis';
import type {
  CrewPreset,
  PilotAngle,
  PilotBatch,
  PilotOption,
  StepTelemetry,
  StoryProject,
  WorldSnapshot,
} from '@novel-harness/contracts';
import '@novel-harness/kernel';

declare module '@deepseek-ai/cordis' {
  interface Context {
    director: DirectorService;
  }
}

export interface ChapterBeatPlan {
  chapterTitle: string;
  sceneLocation: string;
  timelineLabel: string;
  beatSummary: string;
  focalActorIds: string[];
  dramaticObjective: string;
  cliffhangerTarget: string;
  directivesAddressed: string[];
  futureBeatWovenId?: string;
  telemetry: StepTelemetry;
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

function buildStandInPilots(
  project: StoryProject,
  snapshot: WorldSnapshot,
  round: number,
  feedback?: string,
): Omit<PilotOption, 'telemetry'>[] {
  const lead = snapshot.characters.find((c) => c.role === 'protagonist') ?? snapshot.characters[0];
  const love = snapshot.characters.find((c) => c.role === 'love_interest') ?? snapshot.characters[1] ?? lead;
  const rival = snapshot.characters.find((c) => c.role === 'antagonist') ?? snapshot.characters[snapshot.characters.length - 1] ?? lead;
  const leadItem = lead.heldItems[0] || '旧物';
  const rivalSecret = snapshot.secrets.find((s) => s.holderIds.includes(rival.id))?.title || '暗中布局';
  const loveSecret = snapshot.secrets.find((s) => s.holderIds.includes(love.id))?.content || love.privateAgenda;
  const feedbackNote = feedback ? `（已按出品人要求「${feedback}」调强开场张力）` : '';
  const roundTag = round > 1 ? ` · 第${round}版新切口` : '';

  const excerptA = `风雪扑进${snapshot.currentSceneLocation}时，${lead.name}已经把「${leadItem}」稳稳按在了桌案中央。

"${rival.name}说我留在这里不过是贪恋体面。"${lead.name}抬眼看向站在台阶阴影里的${love.name}，声音不高，却把满堂议论压得干干净净，"既然如此，今日这笔旧账，不如当着所有人的面一笔勾销。"

${love.name}穿着${love.outfit}，指节在袖口下倏然收紧。三息之前，${love.name}还笃定对方会像往常一样忍气吞声，直到听见那声清脆的落桌响——那东西边缘一道细裂，竟与记忆里最不愿触碰的那一夜严丝合缝。

廊柱后，${rival.name}端着热茶，笑得恰到好处："何必闹得这么难看？不过是一桩误会，道个歉，大家照旧体面。"

"${rival.name}倒是大度。"${lead.name}偏过头，目光像量尺一样从对方袖口掠过，"只是不知，你衣襟上沾的那点陈年药灰，是刚从哪间密室里带出来的？"

茶盏猛地一歪，滚烫茶水泼湿了${rival.name}的指背。${love.name}骤然转头，第一次真正审视起这位站在身侧多年的"知己"——而此时，门外骤然响起急促的马蹄与叩门声，一封盖着血印的急报，正径直撞破了这间厅堂最后的假面。`;

  const excerptB = `距离${lead.name}推开那扇门，还有一刻钟。

${snapshot.currentSceneLocation}的屏风后，${rival.name}正用火漆封死最后一封密信。烛火晃动，映出桌上那份足以把${lead.name}推入万丈深渊的伪证。

"只要${love.name}今晚看不到真正的旧档，这盘棋就彻底定了。"${rival.name}低声吩咐心腹，把玩着手里的${rival.heldItems[0] || '暗牌'}，"待会儿无论${lead.name}说什么，你只管把证人带上来。"

可${rival.name}并不知道，三丈之外的暗廊里，${love.name}早已听清了前半句。

${love.name}原本是来质问${lead.name}的。心底那桩压了许久的秘密——${loveSecret}——正像一根暗刺扎在胸口。但此刻听到屏风后的交易，${love.name}脚步生生钉在青砖上，手按上了随身的${love.heldItems[0] || '信物'}。

就在此时，正厅大门被一把推开。寒风卷着细雨涌入，${lead.name}一身${lead.outfit}独自走入满堂视线，甚至没有多看${rival.name}一眼，只对着空荡荡的主座轻声开口："各位演了这么久，是不是该请真正的主角落座了？"

屏风后，${rival.name}的笑容瞬间僵死；暗廊里，${love.name}的心跳漏了整整一拍——因为${lead.name}手里拎着的，分明是他们各自以为早已销毁的证物。`;

  const excerptC = `全场起哄声最响的那一刻，${lead.name}反手扣住了桌沿。

"凭你如今的处境，也配站在这里谈条件？"${rival.name}居高临下地俯视着${lead.name}，顺手把一纸轻飘飘的文书甩到脚边，"捡起来签了，念在旧情，还能留你半条退路。"

四周看好戏的目光齐刷刷聚拢过来。${love.name}站在高台之上，指尖发凉，刚要开口阻拦，却见${lead.name}根本没低头看地上的纸，反而直接抬脚踩了上去，碾着纸角往前走了一步。

"旧情？"${lead.name}声音平静，顺手从怀里取出「${leadItem}」，在满场骤然安静的目光里轻轻一震，"三年前你借我之手拿走的东西，今日连本带利，我亲自来收。"

一道沉闷的异响轰然炸开，高台上的灯盏接连明灭。${rival.name}脸色骤变，下意识捂住心口退了半步——唯有他自己清楚，藏在暗处的那桩「${rivalSecret}」正在剧烈反噬！

${love.name}猛地站起身，眼底压抑许久的惊涛彻底藏不住了。而${lead.name}已经穿过人群，停在离${rival.name}只有三尺的地方，一字一句道："刚才谁说，要给我留退路的？"`;

  return [
    {
      id: `pilot_${crypto.randomUUID().slice(0, 8)}`,
      angle: 'climax_conflict' as PilotAngle,
      angleLabel: `版本 A · 情绪巅峰切入${roundTag}`,
      directorPitch: `直接从决裂摊牌的最高张力瞬间开拍，三句话内拉满爱恨错位与追悔伏笔${feedbackNote}`,
      title: `《${project.title}》试片 A：旧账当众一笔勾销`,
      excerpt: excerptA,
      hookLine: '血印急报撞破大门，三年前那桩谁都不敢提的真相就在纸封之下。',
      wordCount: excerptA.replace(/\s+/g, '').length,
      openingLocation: snapshot.currentSceneLocation,
      focalCharacterId: lead.id,
    },
    {
      id: `pilot_${crypto.randomUUID().slice(0, 8)}`,
      angle: 'hidden_perspective' as PilotAngle,
      angleLabel: `版本 B · 信息差悬疑切入${roundTag}`,
      directorPitch: `先给观众上帝视角：反派暗中设局、另一方意外听见半截真相，主角却带着真正底牌推门入场${feedbackNote}`,
      title: `《${project.title}》试片 B：屏风后的双层暗局`,
      excerpt: excerptB,
      hookLine: '三方各握一块残缺拼图，没人料到真正掀桌的人已经推开了正门。',
      wordCount: excerptB.replace(/\s+/g, '').length,
      openingLocation: snapshot.currentSceneLocation,
      focalCharacterId: love.id,
    },
    {
      id: `pilot_${crypto.randomUUID().slice(0, 8)}`,
      angle: 'counterattack_glory' as PilotAngle,
      angleLabel: `版本 C · 高燃反杀切入${roundTag}`,
      directorPitch: `零憋屈铺垫！开场直接踩碎羞辱文书、当众亮出第一张底牌，爽感三秒直冲天灵盖${feedbackNote}`,
      title: `《${project.title}》试片 C：这笔旧账我亲自来收`,
      excerpt: excerptC,
      hookLine: '当众亮牌引发暗伤反噬，昔日高高在上的对手第一次露出失态慌乱。',
      wordCount: excerptC.replace(/\s+/g, '').length,
      openingLocation: snapshot.currentSceneLocation,
      focalCharacterId: lead.id,
    },
  ];
}

export class DirectorService extends Service {
  constructor(ctx: Context) {
    super(ctx, 'director');
  }

  async shootThreePilots(
    project: StoryProject,
    snapshot: WorldSnapshot,
    preset: CrewPreset,
    round: number,
    feedback?: string,
  ): Promise<PilotBatch> {
    const standIns = buildStandInPilots(project, snapshot, round, feedback);

    const stablePrefixPrompt = `你是 StoryCrew 剧组的「总导演」。
你的任务绝不是写干巴巴的大纲，而是直接交付 3 个不同切入视角的【高燃开场试片正文】（每版 550~850 字，画面感强、台词锋利、绝不能出现任何 AI 套话如“嘴角勾起一抹”“不由自主”“空气仿佛凝固”）。
当前剧组配方：${preset.name}
文风锚定：${preset.styleAnchor}
节奏法则：${preset.pacingRule}
台词铁律：${preset.dialogueRule}
世界观规则：${snapshot.worldRules.join('；')}
请严格输出 JSON：{ "pilots": [ { "angle": "climax_conflict"|"hidden_perspective"|"counterattack_glory", "angleLabel": "...", "directorPitch": "...", "title": "...", "excerpt": "...", "hookLine": "..." } ] }`;

    const charBrief = snapshot.characters
      .map(
        (c) =>
          `- ${c.name}（${c.role}，${c.archetype}）：穿着「${c.outfit}」，持有「${c.heldItems.join('、')}」，公开人设：${c.publicFacts[0] || c.archetype}，隐藏动机：${c.privateAgenda}`,
      )
      .join('\n');

    const dynamicUserPrompt = `剧名：《${project.title}》
故事简介：${project.logline}
定制标签：舞台=${project.customization.worldStage} / 关系=${project.customization.relationshipTension} / 糖刀=${project.customization.sweetAngstRatio} / 偏好微调=${project.customization.tweaks.join('、') || '经典原味'}
初始场景：${snapshot.currentSceneLocation}
主要人物：
${charBrief}
${feedback ? `【出品人本轮吐槽/修改要求】：${feedback}` : ''}
请立刻试拍 3 版风格迥异的开场试片 JSON。`;

    const res = await this.ctx.modelRouter.invoke({
      pluginId: 'crew.director.pilots',
      role: 'director',
      stablePrefixPrompt,
      dynamicUserPrompt,
      jsonMode: true,
      maxTokens: 3200,
      standInOutputHint: 2100,
    });

    const now = new Date().toISOString();

    if (res.usedStandIn || !res.text) {
      return {
        id: `batch_${crypto.randomUUID().slice(0, 8)}`,
        projectId: project.id,
        round,
        userFeedback: feedback,
        options: standIns.map((p) => ({ ...p, telemetry: res.telemetry })),
        createdAt: now,
      };
    }

    const parsed = parseJsonSafe(res.text);
    const rawPilots = Array.isArray(parsed?.pilots) ? (parsed.pilots as Array<Record<string, unknown>>) : [];

    const options: PilotOption[] = standIns.map((fallback, idx) => {
      const item = rawPilots[idx];
      if (!item || typeof item.excerpt !== 'string' || item.excerpt.length < 150) {
        return { ...fallback, telemetry: res.telemetry };
      }
      return {
        id: `pilot_${crypto.randomUUID().slice(0, 8)}`,
        angle: fallback.angle,
        angleLabel: typeof item.angleLabel === 'string' ? item.angleLabel : fallback.angleLabel,
        directorPitch: typeof item.directorPitch === 'string' ? item.directorPitch : fallback.directorPitch,
        title: typeof item.title === 'string' ? item.title : fallback.title,
        excerpt: item.excerpt.trim(),
        hookLine: typeof item.hookLine === 'string' ? item.hookLine : fallback.hookLine,
        wordCount: item.excerpt.replace(/\s+/g, '').length,
        openingLocation: snapshot.currentSceneLocation,
        focalCharacterId: fallback.focalCharacterId,
        telemetry: res.telemetry,
      };
    });

    return {
      id: `batch_${crypto.randomUUID().slice(0, 8)}`,
      projectId: project.id,
      round,
      userFeedback: feedback,
      options,
      createdAt: now,
    };
  }

  async planChapterBeats(params: {
    project: StoryProject;
    snapshot: WorldSnapshot;
    preset: CrewPreset;
    nextChapterNumber: number;
    screenwriterNotes: string[];
    signal?: AbortSignal;
  }): Promise<ChapterBeatPlan> {
    const { project, snapshot, preset, nextChapterNumber, screenwriterNotes, signal } = params;
    const directives = snapshot.pendingDirectives;
    const dueBeat = snapshot.futureBeats.find(
      (b) =>
        b.status !== 'completed' &&
        nextChapterNumber >= b.pinnedAtChapter + Math.max(1, Math.floor(b.targetWithinChapters / 2)),
    );

    const aliveActors = snapshot.characters.filter((c) => c.aliveStatus !== 'dead');
    const focalActorIds = aliveActors.slice(0, 3).map((c) => c.id);
    const locations = [
      snapshot.currentSceneLocation,
      `${project.customization.worldStage} · 暗雨长廊`,
      `${project.customization.worldStage} · 密议偏厅`,
      `${project.customization.worldStage} · 高台对峙处`,
      `${project.customization.worldStage} · 深夜旧宅`,
    ];
    const nextLocation =
      nextChapterNumber === 1
        ? snapshot.currentSceneLocation
        : locations[nextChapterNumber % locations.length];

    const directiveSummary = directives.length
      ? directives.map((d) => d.instruction).join('；')
      : '';

    const defaultPlan: Omit<ChapterBeatPlan, 'telemetry'> = {
      chapterTitle:
        nextChapterNumber === 1
          ? `风起${snapshot.currentSceneLocation.split('·').pop()?.trim() || '长夜'}`
          : directiveSummary
            ? `变局 · ${directiveSummary.slice(0, 10)}`
            : dueBeat
              ? `宿命落子 · ${dueBeat.instruction.slice(0, 10)}`
              : ['暗流逼近', '藏锋试探', '局中反客', '旧秘裂痕', '锋芒乍现', '夜色失控'][
                  (nextChapterNumber - 2) % 6
                ],
      sceneLocation: nextLocation,
      timelineLabel: `第${Math.ceil(nextChapterNumber / 2)}日 · ${nextChapterNumber % 2 === 1 ? '夜幕深沉' : '破晓前夕'}`,
      beatSummary: directiveSummary
        ? `核心吸收出品人指令「${directiveSummary}」，在「${nextLocation}」引爆新一轮信息差碰撞与反转。`
        : dueBeat
          ? `顺滑承接空投名场面「${dueBeat.instruction}」，让人物在不知彼此底牌的博弈中推高情绪张力。`
          : `承接上章钩子，在「${nextLocation}」展开三方试探：表面克制交锋，暗线推进秘密真相与伏笔回收。`,
      focalActorIds,
      dramaticObjective: directiveSummary
        ? `兑现出品人需求：${directiveSummary}`
        : dueBeat
          ? `兑现预定名场面：${dueBeat.instruction}`
          : `推进第${nextChapterNumber}章核心冲突，让主角反客为主并撬动对手防线`,
      cliffhangerTarget: `章末抛出关于「${snapshot.secrets[nextChapterNumber % Math.max(1, snapshot.secrets.length)]?.title || '幕后真凶'}」的关键破绽`,
      directivesAddressed: directives.map((d) => d.id),
      futureBeatWovenId: dueBeat?.id,
    };

    const stablePrefixPrompt = `你是 StoryCrew 剧组的「总导演」。你负责规划下一章的分镜节拍，严控节奏、冲突与追更钩子。
剧组配方：${preset.name}（${preset.pacingRule}）
输出严格 JSON：{ "chapterTitle": "...", "sceneLocation": "...", "timelineLabel": "...", "beatSummary": "...", "dramaticObjective": "...", "cliffhangerTarget": "..." }`;

    const dynamicUserPrompt = `剧名：《${project.title}》第 ${nextChapterNumber} 章
当前世界概况：地点=${snapshot.currentSceneLocation}，张力=${snapshot.tensionLevel}/100
近期剧情：${snapshot.recentSummary || project.selectedPilot?.hookLine || project.logline}
编剧伏笔建议：${screenwriterNotes.join('；') || '稳步推进主线'}
${directiveSummary ? `【最高优先级 · 出品人片场指令】：${directiveSummary}` : ''}
${dueBeat ? `【空投名场面任务】：请在近期完成「${dueBeat.instruction}」` : ''}
请输出本章导演分镜节拍 JSON。`;

    const res = await this.ctx.modelRouter.invoke({
      pluginId: 'crew.director.beats',
      role: 'director',
      stablePrefixPrompt,
      dynamicUserPrompt,
      jsonMode: true,
      maxTokens: 900,
      signal,
      standInOutputHint: 360,
    });

    if (res.usedStandIn || !res.text) {
      return { ...defaultPlan, telemetry: res.telemetry };
    }

    const parsed = parseJsonSafe(res.text);
    if (!parsed) {
      return { ...defaultPlan, telemetry: res.telemetry };
    }

    return {
      ...defaultPlan,
      chapterTitle: typeof parsed.chapterTitle === 'string' ? parsed.chapterTitle : defaultPlan.chapterTitle,
      sceneLocation: typeof parsed.sceneLocation === 'string' ? parsed.sceneLocation : defaultPlan.sceneLocation,
      timelineLabel: typeof parsed.timelineLabel === 'string' ? parsed.timelineLabel : defaultPlan.timelineLabel,
      beatSummary: typeof parsed.beatSummary === 'string' ? parsed.beatSummary : defaultPlan.beatSummary,
      dramaticObjective:
        typeof parsed.dramaticObjective === 'string' ? parsed.dramaticObjective : defaultPlan.dramaticObjective,
      cliffhangerTarget:
        typeof parsed.cliffhangerTarget === 'string' ? parsed.cliffhangerTarget : defaultPlan.cliffhangerTarget,
      telemetry: res.telemetry,
    };
  }
}

export const directorPlugin = {
  name: 'crew-director',
  inject: ['pluginRegistry', 'modelRouter'] as const,
  apply(ctx: Context): void {
    new DirectorService(ctx);
    const dispose = ctx.pluginRegistry.register({
      id: 'crew-director',
      name: '总导演插件',
      version: '1.0.0',
      category: 'crew',
      role: 'director',
      description: '负责三版差异化试片策划、章节节拍调度、追更钩子设计，并即时消化“片场对讲机”指令。',
      status: 'active',
      cordisService: 'director',
    });
    ctx.effect(() => dispose);
  },
};
