import crypto from 'node:crypto';
import { Context, Service } from '@deepseek-ai/cordis';
import { computeNextMiniArcState } from '@novel-harness/canon';
import type {
  ChapterMoodPhase,
  CrewPreset,
  PilotAngle,
  PilotBatch,
  PilotOption,
  StepTelemetry,
  StoryProject,
  WorldSnapshot,
  WriterStickyNote,
} from '@novel-harness/contracts';
import '@novel-harness/kernel';
import { invokeStructuredJson } from '../utils/llmJson.js';
import type { ScreenwriterBrief } from './screenwriter.js';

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
  stickyNote: WriterStickyNote;
  telemetry: StepTelemetry;
  telemetrySteps?: StepTelemetry[];
}

function buildStandInPilots(
  project: StoryProject,
  snapshot: WorldSnapshot,
  round: number,
  feedback?: string,
): Omit<PilotOption, 'telemetry'>[] {
  const lead = snapshot.characters.find((c) => c.role === 'protagonist') ?? snapshot.characters[0];
  const love =
    snapshot.characters.find((c) => c.role === 'love_interest' || c.role === 'wildcard') ??
    snapshot.characters[1] ??
    lead;
  const rival =
    snapshot.characters.find((c) => c.role === 'antagonist') ??
    snapshot.characters[snapshot.characters.length - 1] ??
    lead;
  const leadItem = lead.heldItems[0] || '旧物';
  const rivalSecret =
    snapshot.secrets.find((s) => s.holderIds.includes(rival.id))?.title || '暗中布局';
  const loveSecret =
    snapshot.secrets.find((s) => s.holderIds.includes(love.id))?.content || love.privateAgenda;
  const feedbackNote = feedback ? `（已按要求「${feedback}」微调切口）` : '';
  const roundTag = round > 1 ? ` · 第${round}版` : '';

  const excerptA = `傍晚的风卷过${snapshot.currentSceneLocation}的青石阶时，${lead.name}把那件「${leadItem}」重新塞回袖口，顺手拍掉了肩头落雪。

“${rival.name}说我留在这里是舍不得体面。”${lead.name}看向廊下的${love.name}，语气平得像在聊晚饭吃什么，“其实不是。我只是欠着一笔旧账，没算清前不好走。”

${love.name}穿着${love.outfit}，手指在袖边顿了一下。原以为对方会像从前那样忍下去，可看见那东西边缘熟悉的旧裂纹时，喉头忽然发紧，一时竟没接上话。

${rival.name}在几步外听见了，放下手里茶盏，神色从容：“何必把话说死？低个头，体面还能留着。”

“体面？”${lead.name}抬头看过去，笑了一声，“你衣袖上那股陈年药灰味还没散干净，倒先教起我规矩来了。”

厅里骤然安静下来。门外紧跟着传来急促的脚步与叩门声，一封封口沾着暗红印记的急报，正好撞进了这阵死寂里。`;

  const excerptB = `离${lead.name}推门进来，还差一刻钟。

${snapshot.currentSceneLocation}的屏风后面，${rival.name}正用火漆封死最后一页密函。灯火一晃，照出桌上那张足以把${lead.name}彻底按死在泥里的伪证。

“今晚别让${love.name}沾到真档。”${rival.name}随手掂了掂手里的${rival.heldItems[0] || '信物'}，“等会儿人到了，直接把证人带上来。”

他没听见三丈外暗廊里那声极轻的停步。

${love.name}本来是来找${lead.name}问个明白的。心里压着的那桩事——${loveSecret}——已经拖到了极限。可听清屏风后面那两句话后，${love.name}脚步钉在原地，指背泛白地按上了随身的${love.heldItems[0] || '旧物'}。

也就在这时候，正门被一把推开。外头的冷雨灌进来，${lead.name}一身${lead.outfit}站在门框下，手里拎着一只湿透的布囊，声音不大：“人都齐了？”`;

  const excerptC = `院子里哄笑声最响的时候，${lead.name}反手按住了桌沿。

“就凭你现在这副样子，也配谈条件？”${rival.name}把一纸文书甩到脚边，“签了，念在旧情，留你半条活路。”

周围看热闹的目光全压了过来。${love.name}站在高阶上，指尖发凉，刚想开口拦一句，却见${lead.name}压根没弯腰，抬脚踩住那张纸往前迈了一步。

“旧情？”${lead.name}从怀里摸出「${leadItem}」，在忽然安静下来的院子里抬眼盯着对方，“三年前你借我之手拿走的东西，今天连本带利，我亲自来拿。”

一声沉闷的震响荡开，檐下几盏灯同时晃了晃。${rival.name}脸色一变，下意识按住胸口退了半步——唯有他自己知道，那桩「${rivalSecret}」带来的暗伤被硬生生勾了出来。

${lead.name}穿过人群，停在三尺之外：“刚才谁说，要留我活路的？”`;

  return [
    {
      id: `pilot_${crypto.randomUUID().slice(0, 8)}`,
      angle: 'climax_conflict' as PilotAngle,
      angleLabel: `一 · 旧账新雪${roundTag}`,
      directorPitch: `贴身开场立活人温度与旧债冲突${feedbackNote}`,
      title: `一 · 旧账新雪`,
      excerpt: excerptA,
      hookLine: '急报撞门，三年前那桩旧事终于捂不住了。',
      wordCount: excerptA.replace(/\s+/g, '').length,
      openingLocation: snapshot.currentSceneLocation,
      focalCharacterId: lead.id,
    },
    {
      id: `pilot_${crypto.randomUUID().slice(0, 8)}`,
      angle: 'hidden_perspective' as PilotAngle,
      angleLabel: `二 · 屏风前后${roundTag}`,
      directorPitch: `信息差与暗局切入${feedbackNote}`,
      title: `二 · 屏风前后`,
      excerpt: excerptB,
      hookLine: '三方各握半截真相，推门的人手里提着最要命的那块。',
      wordCount: excerptB.replace(/\s+/g, '').length,
      openingLocation: snapshot.currentSceneLocation,
      focalCharacterId: love.id,
    },
    {
      id: `pilot_${crypto.randomUUID().slice(0, 8)}`,
      angle: 'counterattack_glory' as PilotAngle,
      angleLabel: `三 · 踩纸讨债${roundTag}`,
      directorPitch: `干脆亮牌直面压迫${feedbackNote}`,
      title: `三 · 踩纸讨债`,
      excerpt: excerptC,
      hookLine: '一脚踩碎羞辱文书，高位对手头一回在人前失了稳。',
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
    const bible = project.storyBible ?? project.dnaCard?.internalStoryBible;

    const stablePrefixPrompt = `你是 StoryCrew × Novel Harness 剧组的「总导演 / 试片策划」。
你的任务是直接交付 3 个不同切入视角的【纯净试片开场正文】（每版 550~850 字）。
写作红线：
1. 80% 顺滑透明的人话叙事 + 20% 关键瞬间减速落刀，严禁“端着茶杯打机锋的古装话剧腔”和密集比喻。
2. 前 300 字严禁科普世界观百科，直接落进一个带痛感、烟火气或反差的活人现场。
3. 严禁出现 AI 套话（嘴角勾起一抹、不由自主、空气仿佛凝固、眼神中闪过一丝、深吸一口气等）。
4. 试片标题要像真实小说卷名/小标题一样克制高级（如“一 · 星落之前”），严禁带“版本A·高燃切入”式推销标签。
剧组风格参考：${preset.name}（${preset.styleAnchor}）
世界与战力硬规则：${(bible?.worldAndPowerSystem ?? snapshot.worldRules).join('；')}
严格输出合法 JSON：{ "pilots": [ { "angle": "climax_conflict"|"hidden_perspective"|"counterattack_glory", "angleLabel": "极简片名", "directorPitch": "后台一句话切口备注", "title": "试片标题", "excerpt": "550~850字纯净试片正文", "hookLine": "一句话留白悬念" } ] }`;

    const charBrief = snapshot.characters
      .map((c) => {
        const samples = c.soulProfile?.voiceSamples?.slice(0, 2).join(' / ');
        return `- ${c.name}（${c.role}，${c.archetype}）：穿着「${c.outfit}」，持有「${c.heldItems.join('、')}」，公开面：${c.publicFacts[0] || c.archetype}，品格与反差：${c.soulProfile?.temperamentAndFlaw || c.speechStyle}${samples ? `，原声标本：${samples}` : ''}`;
      })
      .join('\n');

    const dynamicUserPrompt = `剧名：《${project.title}》
灵魂母题：${bible?.emotionalSpine || project.logline}
故事构想：${bible?.storyPremiseArc || project.logline}
初始场景：${snapshot.currentSceneLocation}
核心人物：
${charBrief}
${feedback ? `【出品人本轮微调要求】：${feedback}` : ''}
请产出 3 版不同切口的试片 JSON。`;

    const result = await invokeStructuredJson<Omit<PilotOption, 'telemetry'>[]>({
      router: this.ctx.modelRouter,
      pluginId: 'crew.director.pilots',
      role: 'director',
      stablePrefixPrompt,
      dynamicUserPrompt,
      schemaHint:
        '{ "pilots": [ 3 个对象，每个必须有 title(string), excerpt(>=180字自然小说正文), hookLine(string) ] }',
      maxTokens: 3400,
      standInOutputHint: 2100,
      standInFallback: () => standIns,
      validate: (parsed) => {
        const rawPilots = Array.isArray(parsed.pilots)
          ? (parsed.pilots as Array<Record<string, unknown>>)
          : [];
        if (rawPilots.length < 3) {
          return { ok: false, reason: `pilots 数组需要 3 版试片，当前仅返回 ${rawPilots.length} 版` };
        }
        const validated: Omit<PilotOption, 'telemetry'>[] = [];
        for (let idx = 0; idx < 3; idx++) {
          const item = rawPilots[idx];
          const template = standIns[idx];
          if (!item || typeof item.excerpt !== 'string' || item.excerpt.trim().length < 180) {
            return { ok: false, reason: `第 ${idx + 1} 版试片 excerpt 缺失或过短（需 >= 180 字）` };
          }
          validated.push({
            id: `pilot_${crypto.randomUUID().slice(0, 8)}`,
            angle: template.angle,
            angleLabel:
              typeof item.angleLabel === 'string' && item.angleLabel.trim()
                ? item.angleLabel.trim()
                : typeof item.title === 'string' && item.title.trim()
                  ? item.title.trim()
                  : template.angleLabel,
            directorPitch:
              typeof item.directorPitch === 'string' ? item.directorPitch.trim() : template.directorPitch,
            title:
              typeof item.title === 'string' && item.title.trim()
                ? item.title.trim()
                : template.title,
            excerpt: item.excerpt.trim(),
            hookLine:
              typeof item.hookLine === 'string' && item.hookLine.trim()
                ? item.hookLine.trim()
                : template.hookLine,
            wordCount: item.excerpt.replace(/\s+/g, '').length,
            openingLocation: snapshot.currentSceneLocation,
            focalCharacterId: template.focalCharacterId,
          });
        }
        return { ok: true, value: validated };
      },
    });

    const telemetry = result.telemetrySteps[result.telemetrySteps.length - 1];
    return {
      id: `batch_${crypto.randomUUID().slice(0, 8)}`,
      projectId: project.id,
      round,
      userFeedback: feedback,
      options: result.data.map((p) => ({ ...p, telemetry })),
      createdAt: new Date().toISOString(),
    };
  }

  /**
   * v2.0 StoryArchitect (作家大脑轻定调):
   * Outputs a crisp half-page `WriterStickyNote` following the 3~5 chapter dual-track wave
   * (build_up -> escalate -> payoff), locking Single POV, 2~3 hard beats, 1~2 living anchors,
   * hard world/power rules, and an explicit on-demand `needIsolatedRehearsal` toggle.
   */
  async planChapterBeats(params: {
    project: StoryProject;
    snapshot: WorldSnapshot;
    preset: CrewPreset;
    nextChapterNumber: number;
    screenwriterNotes: string[];
    screenwriterBrief?: ScreenwriterBrief;
    previousChapterSummary?: string;
    signal?: AbortSignal;
  }): Promise<ChapterBeatPlan> {
    const {
      project,
      snapshot,
      preset,
      nextChapterNumber,
      screenwriterNotes,
      screenwriterBrief,
      previousChapterSummary,
      signal,
    } = params;

    const bible = project.storyBible ?? project.dnaCard?.internalStoryBible;
    const directives = snapshot.pendingDirectives;
    const dueBeat = snapshot.futureBeats.find(
      (b) =>
        b.status !== 'completed' &&
        nextChapterNumber >= b.pinnedAtChapter + Math.max(1, Math.floor(b.targetWithinChapters / 2)),
    );
    const upcomingArc =
      screenwriterBrief?.upcomingMiniArc ??
      computeNextMiniArcState(snapshot.miniArc, nextChapterNumber);
    const moodPhase: ChapterMoodPhase = upcomingArc.currentPhase;

    const aliveActors = snapshot.characters.filter((c) => c.aliveStatus !== 'dead');
    const leadActor = aliveActors.find((c) => c.role === 'protagonist') ?? aliveActors[0];
    const focalActorIds = aliveActors.slice(0, 3).map((c) => c.id);

    const locations = [
      snapshot.currentSceneLocation,
      `${project.customization.worldStage} · 暮色旧街`,
      `${project.customization.worldStage} · 试炼石坪`,
      `${project.customization.worldStage} · 夜雨回廊`,
      `${project.customization.worldStage} · 残灯偏院`,
    ];
    const defaultLocation =
      nextChapterNumber === 1
        ? snapshot.currentSceneLocation
        : locations[nextChapterNumber % locations.length];

    const directiveSummary = directives.length
      ? directives.map((d) => d.instruction).join('；')
      : '';

    const activeAnchors = (snapshot.livingAnchors ?? []).filter((a) => a.status === 'active');
    const openDebts = (snapshot.unpaidDebts ?? []).filter((d) => !d.resolved);
    const powerRules = snapshot.powerScaleRules ?? bible?.worldAndPowerSystem ?? snapshot.worldRules;

    const phaseLabelMap: Record<ChapterMoodPhase, string> = {
      build_up: '蓄水章（存温度 / 立活人 / 铺格局）',
      escalate: '加压章（拉满弓 / 逼近底线 / 显硬代价）',
      payoff: '清偿章（放箭爆发 / 回收旧锚 / 兑现抉择）',
    };

    const defaultChapterTitle =
      nextChapterNumber === 1
        ? `风起${snapshot.currentSceneLocation.split('·').pop()?.trim() || '长夜'}`
        : directiveSummary
          ? `变局 · ${directiveSummary.slice(0, 10)}`
          : dueBeat
            ? `宿命落子 · ${dueBeat.instruction.slice(0, 10)}`
            : ['微火余温', '山雨压城', '一念破局', '旧物重见', '风雪夜归', '潮声将至'][
                (nextChapterNumber - 2) % 6
              ];

    const defaultStickyNote: WriterStickyNote = {
      chapterTitle: defaultChapterTitle,
      sceneLocation: defaultLocation,
      timelineLabel: `第${Math.ceil(nextChapterNumber / 2)}日 · ${nextChapterNumber % 2 === 1 ? '暮色将沉' : '长夜微寒'}`,
      moodPhase,
      readerAftertaste:
        moodPhase === 'build_up'
          ? '读完心里泛起一点真实的烟火暖意和替主角捏把汗的揪心'
          : moodPhase === 'escalate'
            ? '压迫感顶到喉咙口，迫不及待想知道主角要拿什么破局'
            : '胸口那口气终于劈开宣泄出去，同时留下一根扎在心尖的余韵',
      povCharacterId: leadActor.id,
      hardBeats: [
        directiveSummary
          ? `自然落地出品人指令：${directiveSummary}`
          : dueBeat
            ? `顺滑推进空投名场面：${dueBeat.instruction}`
            : moodPhase === 'build_up'
              ? `在${defaultLocation}用具体日常细节立住${leadActor.name}的品格底色与当下切肤困境`
              : moodPhase === 'escalate'
                ? `强敌/秩序压迫正式逼近，展现真实实力代差与不可退让的代价`
                : `正面清偿前几章攒下的情绪债与冲突，主角做出不可逆的硬核抉择`,
        activeAnchors[0]
          ? `顺手触碰或呼应情感锚点「${activeAnchors[0].label}」`
          : `种下一个具体、带活人体温的生活小物件或小约定作为后续锚点`,
      ],
      anchorsToTouch: activeAnchors.slice(0, 2).map((a) => a.label),
      debtsToAdvance: openDebts.slice(0, 2).map((d) => d.summary),
      worldRuleReminders: powerRules.slice(0, 2),
      // In standin mode we keep rehearsal active so existing L1/L2/L3 isolation tests stay 100% verified;
      // in real/bridge mode the LLM architect decides dynamically!
      needIsolatedRehearsal: true,
      rehearsalFocus: '各方基于各自信息盲区的潜台词试探与错位张力',
      focalActorIds,
      cliffhangerTarget: `章末围绕「${snapshot.secrets[nextChapterNumber % Math.max(1, snapshot.secrets.length)]?.title || '未解之局'}」留下一记真实牵挂`,
      directivesAddressed: directives.map((d) => d.id),
      futureBeatWovenId: dueBeat?.id,
    };

    const defaultBeatSummary = directiveSummary
      ? `[${phaseLabelMap[moodPhase]}] 吸收出品人指令「${directiveSummary}」，贴身跟拍${leadActor.name}在${defaultLocation}的真实抉择。`
      : `[${phaseLabelMap[moodPhase]}] ${defaultStickyNote.hardBeats.join('；')}。`;

    const defaultPlan: Omit<ChapterBeatPlan, 'telemetry' | 'telemetrySteps'> = {
      chapterTitle: defaultStickyNote.chapterTitle,
      sceneLocation: defaultStickyNote.sceneLocation,
      timelineLabel: defaultStickyNote.timelineLabel,
      beatSummary: defaultBeatSummary,
      focalActorIds,
      dramaticObjective: defaultStickyNote.hardBeats[0],
      cliffhangerTarget: defaultStickyNote.cliffhangerTarget,
      directivesAddressed: defaultStickyNote.directivesAddressed,
      futureBeatWovenId: dueBeat?.id,
      stickyNote: defaultStickyNote,
    };

    const stablePrefixPrompt = `你是 StoryCrew × Novel Harness v2.0 剧组的「作家大脑总编（Story Architect）」。
你的任务不是写死板繁重的逐段大纲，也不是强迫每章都玩“剧本杀反转”，而是像顶尖网文老作者动笔前那样，只给主笔写一张【半页纸的创作便利贴（WriterStickyNote）】——定住情绪靶心、单 POV 视角、2~3 个必发生的硬节点、情感锚点、战力硬约束，把剩下的呼吸与灵气留给主笔一气呵成！

【双轨波浪纪律（铁律）】：
- build_up（蓄水章）：专门存人物温度、日常烟火、品格反差、真实憋屈与世界压迫底色，顺手埋 1~2 个滚烫小物/小约定。严禁强行打脸、严禁端着茶杯阴阳怪气打机锋！通常 needIsolatedRehearsal = false。
- escalate（加压章）：外部强敌、实力代差、命运劫数或利益死局逼近主角珍视之物，把期待感或揪心感拉成满弓；严守战力与世界硬代价，不给反派降智。仅当本场存在“强信息差博弈/隐秘试探/关键误解”时才设 needIsolatedRehearsal = true。
- payoff（清偿章）：集中清偿前章攒下的情绪债或爽点债，必须自然回收 1~2 个前文埋下的具体生活/情感锚点（Call-back），让主角做出有真实代价的极端选择或硬核破局。高潮直球爆发通常 needIsolatedRehearsal = false。

严格输出合法 JSON（无 Markdown 围栏）。`;

    const charListText = aliveActors
      .map(
        (c) =>
          `- id=${c.id} | ${c.name}（${c.role}）| 地点=${c.location} | 状态=${c.aliveStatus} | 伤势=${c.injuries.join('、') || '无'} | 随身=${c.heldItems.join('、') || '无'} | 战力/代价=${c.soulProfile?.powerTierAndCost || '见世界规则'}`,
      )
      .join('\n');

    const dynamicUserPrompt = `剧名：《${project.title}》 · 准备规划第 ${nextChapterNumber} 章
【当前波浪阶段（必须遵守）】：${moodPhase}（${phaseLabelMap[moodPhase]}，第 ${upcomingArc.arcIndex} 卷弧第 ${upcomingArc.chapterInArc}/${upcomingArc.plannedArcLength} 章，卷弧目标：${upcomingArc.arcGoal}）
【灵魂母题】：${bible?.emotionalSpine || project.logline}
【大势构想】：${bible?.storyPremiseArc || project.logline}
【世界与战力硬规则】：${powerRules.join('；')}
【当前场景与近期剧情】：
- 地点：${snapshot.currentSceneLocation}（时间：${snapshot.timelineLabel}）
- 近期摘要：${previousChapterSummary || snapshot.recentSummary || project.selectedPilot?.hookLine || project.logline}
【在场活人状态】：
${charListText}
【三维活态账本提醒】：
- 活跃情感锚点：${activeAnchors.map((a) => `${a.label}(${a.emotionalWeight})`).join('；') || '暂无，本章可自然埋设 1 个滚烫生活锚点'}
- 未清偿债务：${openDebts.map((d) => `[${d.kind}|强度${d.intensity}]${d.summary}`).join('；') || '暂无'}
- 编剧账本扫描：${screenwriterNotes.join('；')}
${directiveSummary ? `【最高优先级 · 读者递纸条指令】：${directiveSummary}` : ''}
${dueBeat ? `【空投名场面任务】：请在近期自然落地「${dueBeat.instruction}」` : ''}

请输出本章【半页纸作家便利贴】严格 JSON：
{
  "chapterTitle": "简洁有质感的章名（不含‘第X章’前缀）",
  "sceneLocation": "本章主要场景",
  "timelineLabel": "简洁时间点（如：深秋傍晚 / 三日后夜雨）",
  "moodPhase": "${moodPhase}",
  "readerAftertaste": "读完本章希望留在读者胸口的那一口气/余韵（1句话）",
  "povCharacterId": "锁定单一贴身视角角色 id（必须是上方存活角色 id，通常为 ${leadActor.id}）",
  "hardBeats": ["必发生的硬事实节点1（25~60字）", "必发生的硬事实节点2（25~60字）", "可选节点3"],
  "anchorsToTouch": ["本章要自然埋设或回收的 1~2 个具体生活/情感锚点"],
  "debtsToAdvance": ["本章推进或清偿的 1~2 笔债务"],
  "worldRuleReminders": ["本章必须严守的 1~2 条战力/世界硬规则"],
  "needIsolatedRehearsal": false,
  "rehearsalFocus": "仅当 needIsolatedRehearsal 为 true 时填写：本场哪两三位角色存在怎样的信息差误解或试探焦点",
  "focalActorIds": ["本章出场的 2~3 位核心角色 id"],
  "cliffhangerTarget": "自然留白或推高期待的章末牵挂（不强行门外冲进信使）"
}`;

    const validAliveIds = new Set(aliveActors.map((c) => c.id));

    const result = await invokeStructuredJson<Omit<ChapterBeatPlan, 'telemetry' | 'telemetrySteps'>>({
      router: this.ctx.modelRouter,
      pluginId: 'crew.director.sticky_note',
      role: 'director',
      stablePrefixPrompt,
      dynamicUserPrompt,
      schemaHint:
        '必须包含 chapterTitle, sceneLocation, timelineLabel, moodPhase("build_up"|"escalate"|"payoff"), readerAftertaste, povCharacterId(有效存活角色id), hardBeats(2~3条数组), needIsolatedRehearsal(boolean), cliffhangerTarget',
      maxTokens: 1100,
      standInOutputHint: 380,
      signal,
      standInFallback: () => defaultPlan,
      validate: (parsed) => {
        if (typeof parsed.chapterTitle !== 'string' || parsed.chapterTitle.trim().length < 2) {
          return { ok: false, reason: '缺少有效的 chapterTitle' };
        }
        if (typeof parsed.readerAftertaste !== 'string' || parsed.readerAftertaste.trim().length < 4) {
          return { ok: false, reason: '缺少有效的 readerAftertaste' };
        }
        const hardBeats = Array.isArray(parsed.hardBeats)
          ? parsed.hardBeats.filter((x): x is string => typeof x === 'string' && x.trim().length >= 6)
          : [];
        if (hardBeats.length < 2) {
          return { ok: false, reason: 'hardBeats 必须包含至少 2 条具体的硬事实节点' };
        }

        const parsedPhase: ChapterMoodPhase =
          parsed.moodPhase === 'build_up' ||
          parsed.moodPhase === 'escalate' ||
          parsed.moodPhase === 'payoff'
            ? parsed.moodPhase
            : moodPhase;

        const povId =
          typeof parsed.povCharacterId === 'string' && validAliveIds.has(parsed.povCharacterId)
            ? parsed.povCharacterId
            : leadActor.id;

        const rawFocals = Array.isArray(parsed.focalActorIds)
          ? parsed.focalActorIds.filter(
              (id): id is string => typeof id === 'string' && validAliveIds.has(id),
            )
          : [];
        const finalFocals = Array.from(
          new Set([povId, ...(rawFocals.length > 0 ? rawFocals : focalActorIds)]),
        ).slice(0, 3);

        const anchorsToTouch = Array.isArray(parsed.anchorsToTouch)
          ? parsed.anchorsToTouch.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
          : defaultStickyNote.anchorsToTouch;

        const debtsToAdvance = Array.isArray(parsed.debtsToAdvance)
          ? parsed.debtsToAdvance.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
          : defaultStickyNote.debtsToAdvance;

        const worldRuleReminders = Array.isArray(parsed.worldRuleReminders)
          ? parsed.worldRuleReminders.filter(
              (x): x is string => typeof x === 'string' && x.trim().length > 0,
            )
          : defaultStickyNote.worldRuleReminders;

        const sceneLocation =
          typeof parsed.sceneLocation === 'string' && parsed.sceneLocation.trim()
            ? parsed.sceneLocation.trim()
            : defaultLocation;

        const timelineLabel =
          typeof parsed.timelineLabel === 'string' && parsed.timelineLabel.trim()
            ? parsed.timelineLabel.trim()
            : defaultStickyNote.timelineLabel;

        const cliffhangerTarget =
          typeof parsed.cliffhangerTarget === 'string' && parsed.cliffhangerTarget.trim()
            ? parsed.cliffhangerTarget.trim()
            : defaultStickyNote.cliffhangerTarget;

        const needIsolatedRehearsal = Boolean(parsed.needIsolatedRehearsal);
        const rehearsalFocus =
          typeof parsed.rehearsalFocus === 'string' && parsed.rehearsalFocus.trim()
            ? parsed.rehearsalFocus.trim()
            : undefined;

        const stickyNote: WriterStickyNote = {
          chapterTitle: parsed.chapterTitle.trim().replace(/^第[\d一二三四五六七八九十百千]+章\s*/, ''),
          sceneLocation,
          timelineLabel,
          moodPhase: parsedPhase,
          readerAftertaste: parsed.readerAftertaste.trim(),
          povCharacterId: povId,
          hardBeats: hardBeats.slice(0, 4),
          anchorsToTouch: anchorsToTouch.slice(0, 3),
          debtsToAdvance: debtsToAdvance.slice(0, 3),
          worldRuleReminders: worldRuleReminders.slice(0, 3),
          needIsolatedRehearsal,
          rehearsalFocus,
          focalActorIds: finalFocals,
          cliffhangerTarget,
          directivesAddressed: directives.map((d) => d.id),
          futureBeatWovenId: dueBeat?.id,
        };

        const beatSummary = `[${phaseLabelMap[parsedPhase]}] ${stickyNote.hardBeats.join('；')}（余韵：${stickyNote.readerAftertaste}）`;

        return {
          ok: true,
          value: {
            chapterTitle: stickyNote.chapterTitle,
            sceneLocation: stickyNote.sceneLocation,
            timelineLabel: stickyNote.timelineLabel,
            beatSummary,
            focalActorIds: finalFocals,
            dramaticObjective: stickyNote.hardBeats[0],
            cliffhangerTarget: stickyNote.cliffhangerTarget,
            directivesAddressed: stickyNote.directivesAddressed,
            futureBeatWovenId: stickyNote.futureBeatWovenId,
            stickyNote,
          },
        };
      },
    });

    return {
      ...result.data,
      telemetry: result.telemetrySteps[result.telemetrySteps.length - 1],
      telemetrySteps: result.telemetrySteps,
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
      name: '作家大脑总编 / 总导演插件',
      version: '2.0.0',
      category: 'crew',
      role: 'director',
      description: '负责三版纯净试片策划与双轨情绪波浪轻定调（半页纸作家便利贴 + 单 POV + 按需排练开关）。',
      status: 'active',
      cordisService: 'director',
    });
    ctx.effect(() => dispose);
  },
};
