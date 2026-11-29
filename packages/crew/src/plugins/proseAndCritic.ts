import { Context, Service } from '@deepseek-ai/cordis';
import { applyStateDelta, lintWorldStateConsistency } from '@novel-harness/canon';
import type {
  ActorRehearsalTurn,
  ChapterMoodPhase,
  ChapterStateDelta,
  CrewPreset,
  CriticReport,
  LivingAnchor,
  StepTelemetry,
  StoryProject,
  UnpaidDebt,
  WorldSnapshot,
} from '@novel-harness/contracts';
import '@novel-harness/kernel';
import { STANDARD_AI_BLACKLIST, STRICT_EXTRA_BLACKLIST } from '../catalog.js';
import { invokeStructuredJson, parseChapterMarkdown } from '../utils/llmJson.js';
import type { ChapterBeatPlan } from './director.js';
import type { PrimingAssistantService } from './primingAssistant.js';
import type { ScreenwriterBrief } from './screenwriter.js';

declare module '@deepseek-ai/cordis' {
  interface Context {
    proseRenderer: ProseRendererService;
    criticLinter: CriticLinterService;
    canonSteward: CanonStewardService;
    primingAssistant: PrimingAssistantService;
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

function renderStandInChapterProse(params: {
  project: StoryProject;
  snapshot: WorldSnapshot;
  beat: ChapterBeatPlan;
  turns: ActorRehearsalTurn[];
  nextChapterNumber: number;
  selectedPilotExcerpt?: string;
}): { title: string; content: string; cliffhangerHook: string } {
  const { snapshot, beat, turns, nextChapterNumber, selectedPilotExcerpt } = params;
  const lead = snapshot.characters.find((c) => c.role === 'protagonist') ?? snapshot.characters[0];
  const love =
    snapshot.characters.find((c) => c.role === 'love_interest' || c.role === 'wildcard') ??
    snapshot.characters[1] ??
    lead;
  const rival =
    snapshot.characters.find((c) => c.role === 'antagonist') ??
    snapshot.characters[snapshot.characters.length - 1] ??
    lead;

  const directiveList = snapshot.pendingDirectives;
  const directiveBanner =
    directiveList.length > 0
      ? `这一晚的事偏出了原本的轨道——${directiveList.map((d) => d.instruction).join('；')}。`
      : '';

  const openingLeadIn =
    nextChapterNumber === 1 && selectedPilotExcerpt
      ? `${selectedPilotExcerpt}\n\n***\n\n门外的风还没停，灯影被吹得偏了半寸。`
      : `${beat.timelineLabel}，${beat.sceneLocation}亮着一盏偏暗的旧灯。${directiveBanner || `上一场留下的余波还没散干净，几道身影又在窄廊里碰上了。`}`;

  const turnParagraphs = turns.map((turn, idx) => {
    const actor = snapshot.characters.find((c) => c.id === turn.actorId);
    const outfitNote = idx === 0 && actor ? `身上的${actor.outfit.split('，')[0]}还带着外头的潮气。` : '';
    return `${turn.actorName}${turn.publicAction}${outfitNote}\n\n${turn.spokenDialogue}`;
  });

  const leadItem = lead.heldItems[0] || '旧物';
  const anchor = snapshot.livingAnchors?.[0];
  const escalation = `${rival.name}原本稳坐着，目光扫过${lead.name}袖口露出的「${leadItem}」时，指节停了半息。此前被随手撇开的几条线忽然串在一起，偏偏最关键的那一环连他自己都没算全。\n\n${love.name}站在三步外，没替谁说话，只把微凉的瓷杯放回托盘。轻轻一声磕碰，恰好截断了${rival.name}刚要出口的话。\n\n“旧账既然翻到这里，”${lead.name}往前走了一步，“那就别急着散。${anchor ? `关于「${anchor.label}」的事，` : '剩下的话，'}今天说清。”`;

  const cliffhangerHook =
    beat.cliffhangerTarget ||
    `院门外脚步声由远及近，一个浑身淋透的来人停在檐下，手里捏着半块谁都没料到的旧物。`;

  const ending = `话音落定，廊外忽然传进来一阵急促的脚步声。木门被推开半扇，冷雨灌进屋里，来人喘着粗气抬起头——${cliffhangerHook}。`;

  const content = [openingLeadIn, ...turnParagraphs, escalation, ending].join('\n\n');

  return {
    title: `第${nextChapterNumber}章 ${beat.chapterTitle}`,
    content,
    cliffhangerHook,
  };
}

const MOOD_PHASE_GUIDE: Record<ChapterMoodPhase, string> = {
  build_up:
    '【蓄水章】允许慢下来存人物温度、写具体烟火细节、立活人品格与真实困境，顺手种下 1~2 个具体生活锚点。严禁硬塞反转、严禁端着架子打机锋。',
  escalate:
    '【加压章】外部威胁、境界/实力鸿沟或不可逆期限开始逼近主角最珍视的东西。严守世界与战力硬代价，绝不给对手降智，把读者的期待与揪心拉成满弓。',
  payoff:
    '【清偿章】把前几章攒下的情绪债或爽点债一次还清！必须自然回收前文埋下的具体生活/情感锚点（Call-back），越到最痛最燃那一刀越要收起形容词，用极简人话直接戳穿。',
};

export class ProseRendererService extends Service {
  constructor(ctx: Context) {
    super(ctx, 'proseRenderer');
  }

  /**
   * v2.0 Master Drafter (主笔整章沉浸直出):
   * - `jsonMode: false`! Pure natural Chinese literary prose with zero JSON escaping distortion.
   * - Eats the byte-identical `storySoulPrefix` (compiled by `PrimingAssistant`) for Prefix-Cache hits + emotional immersion.
   * - Chains verbatim last 800~1200 chars of the previous chapter for seamless narrative breath.
   * - NEVER silently falls back to `standin` template on real/bridge API failure.
   */
  async renderChapter(params: {
    project: StoryProject;
    snapshot: WorldSnapshot;
    preset: CrewPreset;
    beat: ChapterBeatPlan;
    turns: ActorRehearsalTurn[];
    nextChapterNumber: number;
    blacklist: string[];
    previousChapterTail?: string;
    criticFixFeedback?: string;
    signal?: AbortSignal;
  }): Promise<{
    title: string;
    content: string;
    cliffhangerHook: string;
    telemetry: StepTelemetry;
    telemetrySteps?: StepTelemetry[];
  }> {
    const {
      project,
      snapshot,
      beat,
      turns,
      nextChapterNumber,
      blacklist,
      previousChapterTail,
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

    // Byte-identical cross-chapter stablePrefixPrompt compiled from immutable project soul & priming pack!
    const stablePrefixPrompt = this.ctx.primingAssistant
      ? this.ctx.primingAssistant.compileStorySoulPrefix(project, snapshot)
      : `你是顶尖中文连载网文主笔，正在执笔《${project.title}》。禁止输出 JSON，第一行写 # 第X章 标题，空一行后一气呵成输出 2200~3000 字纯净自然文学中文正文。`;

    const sticky = beat.stickyNote;
    const povChar =
      snapshot.characters.find((c) => c.id === sticky?.povCharacterId) ??
      snapshot.characters.find((c) => c.role === 'protagonist') ??
      snapshot.characters[0];

    const sceneFacts = snapshot.characters
      .filter((c) => c.aliveStatus !== 'dead')
      .map(
        (c) =>
          `- ${c.name}（${c.aliveStatus}）：地点=${c.location}｜穿着=${c.outfit}｜随身=${c.heldItems.join('、') || '无'}｜伤势=${c.injuries.join('、') || '无'}｜心境=${c.emotionalState}`,
      )
      .join('\n');

    const activeAnchors = (snapshot.livingAnchors ?? [])
      .filter((a) => a.status === 'active')
      .map((a) => `- ${a.label}（${a.emotionalWeight}）`)
      .join('\n');

    const openDebts = (snapshot.unpaidDebts ?? [])
      .filter((d) => !d.resolved)
      .map((d) => `- [${d.kind}|强度${d.intensity}] ${d.summary}`)
      .join('\n');

    const continuityExcerpt =
      previousChapterTail?.trim() ||
      (nextChapterNumber === 1 && project.selectedPilot?.excerpt
        ? project.selectedPilot.excerpt.slice(-1000)
        : '');

    const rehearsalBlock =
      turns.length > 0
        ? `\n【按需隔离排练灵感切片（供吸收其中的认知错位火花与台词锋芒，请自然融进单 POV 叙事语流，严禁机械照抄，严禁泄露出 POV 视角看不见的内心秘密）】：\n${turns
            .map(
              (t) =>
                `- ${t.actorName}：动作「${t.publicAction}」｜台词「${t.spokenDialogue}」｜潜台词方向「${t.subtext}」`,
            )
            .join('\n')}`
        : '';

    const dynamicUserPrompt = `================ 本章作家便利贴（第 ${nextChapterNumber} 章） ================
· 建议章名：# 第${nextChapterNumber}章 ${sticky?.chapterTitle || beat.chapterTitle}
· 场景与时间：${beat.sceneLocation} ｜ ${beat.timelineLabel}
· 本章波浪职能：${MOOD_PHASE_GUIDE[sticky?.moodPhase ?? 'build_up']}
· 读完希望留在读者胸口的那一口气：${sticky?.readerAftertaste || beat.dramaticObjective}
· 锁定唯一贴身视角（Single POV）：【${povChar.name}】（全章只能从${povChar.name}的眼睛、耳膜、皮肤痛感和偏见出发写，绝不偷写他人的内心想法！）
· 本章必发生的 2~3 个硬事实（留足人物自己长出好台词的呼吸空间）：
${(sticky?.hardBeats ?? [beat.beatSummary]).map((b, i) => `  ${i + 1}. ${b}`).join('\n')}
· 本章顺手埋入或自然回收的生活/情感锚点：${sticky?.anchorsToTouch?.join('；') || '顺手埋入一个具体带体温的生活细节'}
· 本章推进的未清偿债务：${sticky?.debtsToAdvance?.join('；') || '顺势推进'}
· 本章必须严守的世界与战力硬规则：${sticky?.worldRuleReminders?.join('；') || snapshot.worldRules.slice(0, 2).join('；')}
· 章末自然牵挂方向：${beat.cliffhangerTarget}

================ 现场连续性事实（防穿帮） ================
${sceneFacts}
${activeAnchors ? `\n当前活跃情感锚点库：\n${activeAnchors}` : ''}
${openDebts ? `\n当前未清偿债务账本：\n${openDebts}` : ''}
${
  continuityExcerpt
    ? `\n================ 上文末尾原文（请紧贴这段的呼吸感、场景与动作无缝续写，切勿重复复述！） ================\n${continuityExcerpt}`
    : ''
}${rehearsalBlock}
${blacklist.length > 0 ? `\n【禁用 AI 套话提醒（请用具体动作和活人话绕开）】：${blacklist.slice(0, 14).join('、')}` : ''}
${criticFixFeedback ? `\n【审片返修意见，本次必须彻底修正】：${criticFixFeedback}` : ''}

现在请彻底入戏，贴着【${povChar.name}】的呼吸，不要输出 JSON，直接一气呵成写出第 ${nextChapterNumber} 章完整正文（2200~3000 字）：`;

    const telemetrySteps: StepTelemetry[] = [];

    for (let attempt = 0; attempt < 2; attempt++) {
      const prompt =
        attempt === 0
          ? dynamicUserPrompt
          : `${dynamicUserPrompt}\n\n【重试提醒】你上一次输出过短或为空，请直接以 \`# 第${nextChapterNumber}章 ${beat.chapterTitle}\` 开头，一气呵成写出不少于 1800 字的完整纯中文小说正文（禁止 JSON）。`;

      const res = await this.ctx.modelRouter.invoke({
        pluginId: attempt === 0 ? 'crew.prose-renderer' : 'crew.prose-renderer.retry',
        role: 'prose_renderer',
        stablePrefixPrompt,
        dynamicUserPrompt: prompt,
        jsonMode: false,
        maxTokens: 4400,
        signal,
        standInOutputHint: fallback.content.length,
      });

      telemetrySteps.push(res.telemetry);

      if (res.usedStandIn) {
        return {
          title: fallback.title,
          content: fallback.content,
          cliffhangerHook: fallback.cliffhangerHook,
          telemetry: res.telemetry,
          telemetrySteps,
        };
      }

      const parsed = parseChapterMarkdown(res.text, nextChapterNumber, beat.chapterTitle);
      if (parsed.content.replace(/\s+/g, '').length >= 400) {
        return {
          title: parsed.title,
          content: parsed.content,
          cliffhangerHook: beat.cliffhangerTarget,
          telemetry: res.telemetry,
          telemetrySteps,
        };
      }
    }

    throw new Error(
      `[crew.prose-renderer] 真实模型主笔连续 2 次未能产出合格正文（字数不足 400 字，禁止静默回退假模板）`,
    );
  }
}

export class CriticLinterService extends Service {
  constructor(ctx: Context) {
    super(ctx, 'criticLinter');
  }

  /**
   * v2.0 Independent Ruthless Editor (独立毒舌去油编辑):
   * - `jsonMode: false`, low temperature (0.35).
   * - Performs real literary subtraction & naturalizing (NEVER cheesy static phrase swapping!).
   * - Preserves chapter title, plot facts, anchors, and emotional power while stripping AI posturing.
   */
  async editChapterProse(params: {
    project: StoryProject;
    snapshot: WorldSnapshot;
    preset: CrewPreset;
    beat: ChapterBeatPlan;
    draftTitle: string;
    draftContent: string;
    nextChapterNumber: number;
    strictness: 'standard' | 'strict';
    signal?: AbortSignal;
  }): Promise<{
    title: string;
    content: string;
    editorSummary: string;
    preBlacklistHits: string[];
    postBlacklistHits: string[];
    telemetry: StepTelemetry;
  }> {
    const {
      project,
      snapshot,
      preset,
      beat,
      draftTitle,
      draftContent,
      nextChapterNumber,
      strictness,
      signal,
    } = params;

    const blacklist = getActiveBlacklist(preset, strictness);
    const preBlacklistHits = lintBlacklistHits(draftContent, blacklist);
    const bible = project.storyBible ?? project.dnaCard?.internalStoryBible;
    const povChar =
      snapshot.characters.find((c) => c.id === beat.stickyNote?.povCharacterId) ??
      snapshot.characters.find((c) => c.role === 'protagonist') ??
      snapshot.characters[0];

    const stablePrefixPrompt = `你是中文网文圈最毒舌、眼光最毒的【去油主编（Ruthless Editor）】。
你的工作不是重写故事、更不是画蛇添足扩写，而是拿起手术刀，在不删减核心剧情事实、情感锚点和战力细节的前提下，精准执行以下【去油五刀】：

1. 【杀过度表演的文学腔】：砍掉密集浮夸的精巧比喻、刻意镜头特写（如“细纹正好映在骤然收紧的瞳孔里”“声音像量尺一样”“宛如实质”），改成干净利落的直白画面。
2. 【杀段末总结与鸡汤升华】：一刀砍光“这一刻他终于明白……”“命运的齿轮悄然转动……”“唯有真正懂局的人才知道……”“原来这就是成长”之类画蛇添足的说教尾句，让画面和对话自己停在余韵里。
3. 【杀端着架子的书面假台词】：把像念话剧剧本、排比工整的台词，改回角色真正会从嘴里顺溜说出口的活人话。
4. 【破节拍器句式】：打破连续多个等长句和高频“不是……而是……”“仿佛……一般”的 AI 机械感；平时顺滑流畅，到了最扎心或爆发的那一瞬，敢用极短句和留白落刀。
5. 【守单 POV 铁律】：删掉或改写任何上帝视角偷窥非视角角色内心独白的句子——只能从 POV 角色肉眼看到的动作、神态、停顿去侧写他人。

【铁律】：
- 严禁删掉本章已经发生的硬剧情事实、情感锚点小物或战力交代。
- 严禁把字数腰斩缩水成大纲！保持与原稿相近的篇幅（通常为原稿字数的 85%~102%）。
- 禁止输出 JSON 或任何审稿说明！第一行保留 \`# 第X章 标题\`，空一行后直接输出精修后的纯净成稿正文。`;

    const voiceRefBlock = snapshot.characters
      .filter((c) => c.soulProfile?.voiceSamples?.length)
      .map(
        (c) =>
          `- ${c.name}原声标本：${c.soulProfile!.voiceSamples.join(' / ')}｜禁忌：${c.soulProfile!.speechTaboos.join('、')}`,
      )
      .join('\n');

    const dynamicUserPrompt = `剧名：《${project.title}》 · 第 ${nextChapterNumber} 章去油精修
· 本章锁定单 POV 视角：【${povChar.name}】
· 本章情绪职能与余韵目标：${beat.stickyNote?.moodPhase ?? 'build_up'} — ${beat.stickyNote?.readerAftertaste || beat.dramaticObjective}
· 本书风格禁忌：${bible?.styleTaboos?.join('；') || '严禁话剧腔、严禁段末说教'}
${preBlacklistHits.length > 0 ? `· 初稿检出 AI 套话（务必用自然动作或白话彻底化解，禁止换汤不换药）：${preBlacklistHits.join('、')}` : '· 初稿未命中静态套话黑名单，请重点检查并切除文学腔、段末总结、端架子台词与 POV 穿帮。'}
${voiceRefBlock ? `\n【角色活人原声校准标本】：\n${voiceRefBlock}` : ''}

================ 待精修初稿正文 ================
# ${draftTitle}

${draftContent}

请直接输出去油精修后的完整成稿（第一行 \`# ${draftTitle}\`，不要任何多余解释）：`;

    const res = await this.ctx.modelRouter.invoke({
      pluginId: 'crew.ruthless-editor',
      role: 'critic_linter',
      stablePrefixPrompt,
      dynamicUserPrompt,
      jsonMode: false,
      maxTokens: 4600,
      signal,
      standInOutputHint: Math.min(draftContent.length, 600),
    });

    if (res.usedStandIn) {
      return {
        title: draftTitle,
        content: draftContent,
        editorSummary: 'standin 模式直通（已废除旧版静态假替换表）',
        preBlacklistHits,
        postBlacklistHits: preBlacklistHits,
        telemetry: res.telemetry,
      };
    }

    const parsed = parseChapterMarkdown(res.text, nextChapterNumber, draftTitle);
    const rawLen = draftContent.replace(/\s+/g, '').length;
    const editedLen = parsed.content.replace(/\s+/g, '').length;
    if (editedLen < Math.max(400, Math.floor(rawLen * 0.55))) {
      throw new Error(
        `[crew.ruthless-editor] 去油编辑输出异常截断（初稿 ${rawLen} 字，精修仅 ${editedLen} 字），拒绝覆盖成稿`,
      );
    }

    const postBlacklistHits = lintBlacklistHits(parsed.content, blacklist);
    const deltaChars = editedLen - rawLen;
    const editorSummary = `初稿 ${rawLen} 字 → 精修 ${editedLen} 字（${deltaChars >= 0 ? `+${deltaChars}` : deltaChars} 字）；套话黑名单 ${preBlacklistHits.length} → ${postBlacklistHits.length} 命中`;

    return {
      title: parsed.title,
      content: parsed.content,
      editorSummary,
      preBlacklistHits,
      postBlacklistHits,
      telemetry: res.telemetry,
    };
  }

  /**
   * Post-edit deterministic lint & continuity gate (zero cheesy string replacement).
   */
  async reviewChapter(params: {
    content: string;
    preset: CrewPreset;
    strictness: 'standard' | 'strict';
    continuityIssues: string[];
    leakWarnings: string[];
    attempt: number;
    skipLlmJudge?: boolean;
    signal?: AbortSignal;
  }): Promise<{ report: CriticReport; telemetry: StepTelemetry }> {
    const startedAt = Date.now();
    const {
      content,
      preset,
      strictness,
      continuityIssues,
      leakWarnings,
      attempt,
      skipLlmJudge = true,
    } = params;
    const blacklist = getActiveBlacklist(preset, strictness);
    const blacklistHits = lintBlacklistHits(content, blacklist);
    const allContinuity = [...continuityIssues, ...leakWarnings];
    const route = this.ctx.modelRouter.getRouteForRole('critic_linter');

    const score =
      allContinuity.length > 0
        ? 2.4
        : blacklistHits.length === 0
          ? 4.6
          : Math.max(3.2, 4.4 - blacklistHits.length * 0.4);

    // In v2, static blacklist is telemetry/soft-signal after Ruthless Editor ran;
    // hard continuity errors or secret leaks trigger NG re-shoot.
    // Strict mode (or v1) still enforces 0 blacklist hits cleanly.
    const passed =
      allContinuity.length === 0 &&
      (strictness === 'strict' ? blacklistHits.length === 0 : blacklistHits.length <= 1);

    const feedback =
      allContinuity.length > 0
        ? `存在硬连续性或信息隔离冲突（${allContinuity.join('；')}），必须修正！`
        : blacklistHits.length > 0
          ? `体检检出残留 AI 套话（${blacklistHits.join('、')}），建议进一步化为自然动作与口语。`
          : '零套话命中、连续性零冲突、经独立去油精修，准予放行。';

    const telemetry: StepTelemetry = {
      pluginId: skipLlmJudge ? 'crew.critic-linter.audit' : 'crew.critic-linter',
      role: 'critic_linter',
      providerType: route.providerType,
      model: 'deterministic-lint-v2',
      latencyMs: Math.max(1, Date.now() - startedAt),
      inputTokensEst: 0,
      outputTokensEst: 0,
      prefixCacheHitEst: true,
      costCnyEst: 0,
    };

    return {
      report: {
        passed,
        score: Number(score.toFixed(1)),
        blacklistHits,
        continuityIssues: allContinuity,
        feedback,
        attempt,
      },
      telemetry,
    };
  }
}

export class CanonStewardService extends Service {
  constructor(ctx: Context) {
    super(ctx, 'canonSteward');
  }

  /**
   * v2.0 3D Living Canon Steward:
   * - Receives the FULL polished chapter (fixing the old `.slice(0, 1800)` truncation bug!).
   * - Extracts full 3D ChapterStateDelta (character states, power scale rules, living anchors,
   *   unpaid debts, foreshadowing, cliffhangerHook, summaryAddition).
   * - Uses strict `invokeStructuredJson` — NEVER silently injects fake default deltas on real APIs!
   */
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
    cliffhangerHook: string;
    continuityErrors: string[];
    telemetry: StepTelemetry;
    telemetrySteps?: StepTelemetry[];
  }> {
    const {
      prevSnapshot,
      beat,
      screenwriterBrief,
      chapterContent,
      nextChapterNumber,
      signal,
    } = params;

    const lead =
      prevSnapshot.characters.find((c) => c.role === 'protagonist') ?? prevSnapshot.characters[0];
    const love = prevSnapshot.characters.find(
      (c) => c.role === 'love_interest' || c.role === 'wildcard',
    );
    const rival = prevSnapshot.characters.find((c) => c.role === 'antagonist');

    const defaultDelta: ChapterStateDelta = {
      timelineLabel: beat.timelineLabel,
      currentSceneLocation: beat.sceneLocation,
      tensionDelta: beat.stickyNote?.moodPhase === 'payoff' ? -6 : 8,
      characterUpdates: [
        {
          characterId: lead.id,
          location: beat.sceneLocation,
          emotionalState: '清醒沉着',
          addPublicFacts: [`第${nextChapterNumber}章于${beat.sceneLocation}亲历变局`],
        },
        ...(love
          ? [
              {
                characterId: love.id,
                location: beat.sceneLocation,
                affectionDelta: 4,
                emotionalState: '表面克制、心弦暗动',
              },
            ]
          : []),
        ...(rival
          ? [
              {
                characterId: rival.id,
                location: beat.sceneLocation,
                affectionDelta: -5,
                emotionalState: '暗生戒备',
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
              payoffNote: `第${nextChapterNumber}章于${beat.sceneLocation}自然呼应回收`,
            },
          ]
        : [],
      completedFutureBeatIds: beat.futureBeatWovenId ? [beat.futureBeatWovenId] : [],
      consumedDirectiveIds: beat.directivesAddressed,
      miniArcUpdate: {
        ...screenwriterBrief.upcomingMiniArc,
        currentPhase: beat.stickyNote?.moodPhase ?? screenwriterBrief.upcomingMiniArc.currentPhase,
      },
      cliffhangerHook: beat.cliffhangerTarget,
      summaryAddition: `${beat.beatSummary}`,
    };

    const stablePrefixPrompt = `你是 StoryCrew × Novel Harness v2.0 剧组的「场务与三维活态账本官（Canon Steward）」。
请通读刚刚精修完稿的【整章正文】，准确提取真实发生的确定性状态变更 JSON（ChapterStateDelta），用于驱动下一章记忆与防穿帮。
严禁编造正文里没发生的道具/伤势，严禁编造不存在的 characterId！
必须严格输出合法 JSON（不要 Markdown 围栏）：
{
  "timelineLabel": "本章结束时的时间标签",
  "currentSceneLocation": "本章结束时的主场景",
  "tensionDelta": -20到20整数,
  "characterUpdates": [
    {
      "characterId": "必须来自给定角色 ID 列表",
      "aliveStatus": "可选: alive|injured|missing|dead",
      "location": "最新位置",
      "outfit": "仅当正文明确更换衣着时填写",
      "addInjuries": ["本章新增的真实伤势或消耗"],
      "removeInjuries": ["本章明确痊愈的旧伤"],
      "addItems": ["本章明确获得的新物件"],
      "removeItems": ["仅当角色原已持有且本章失去时填写"],
      "affectionDelta": -15到15整数,
      "emotionalState": "本章结束时的真实心境",
      "addPublicFacts": ["本章公开发生的1条关键事实"]
    }
  ],
  "powerScaleUpdates": ["本章新确立的战力/世界硬规则或反噬铁律（无则空数组）"],
  "newAnchors": [
    { "label": "本章新埋下的具体带体温的生活小物/小约定/称呼（无则空数组）", "emotionalWeight": "它为什么戳心" }
  ],
  "updateAnchors": [
    { "idOrLabel": "本章被自然触碰/回收的已有锚点 id 或名称", "callback": true, "status": "active|shattered|fulfilled" }
  ],
  "newDebts": [
    { "kind": "thrill_grudge|emotional_promise|mystery_threat", "summary": "本章新欠下的仇/诺言/危机", "intensity": 1到5 }
  ],
  "resolveDebtIds": ["本章已明确清偿的旧债务 id"],
  "newForeshadowing": [{ "title": "新伏笔短标题", "description": "简述" }],
  "cliffhangerHook": "用一句话精炼提炼本章结尾留给读者的真实牵挂/余韵",
  "summaryAddition": "50字以内忠实概括本章核心进展"
}`;

    const activeAnchorsText = (prevSnapshot.livingAnchors ?? [])
      .map((a) => `${a.id}="${a.label}"(${a.status})`)
      .join('，');
    const openDebtsText = (prevSnapshot.unpaidDebts ?? [])
      .filter((d) => !d.resolved)
      .map((d) => `${d.id}="[${d.kind}]${d.summary}"`)
      .join('；');

    const dynamicUserPrompt = `【合法角色 ID 与当前状态】：
${prevSnapshot.characters.map((c) => `- ${c.id}=${c.name}（状态=${c.aliveStatus}，地点=${c.location}，持有=${c.heldItems.join('、') || '无'}）`).join('\n')}
【已有情感锚点】：${activeAnchorsText || '暂无'}
【当前未清偿债务】：${openDebtsText || '暂无'}
【本章已消费指令 ID】：${beat.directivesAddressed.join('、') || '无'}
【第 ${nextChapterNumber} 章完整精修正文（未截断）】：
${chapterContent}`;

    const validIds = new Set(prevSnapshot.characters.map((c) => c.id));

    const res = await invokeStructuredJson<ChapterStateDelta>({
      router: this.ctx.modelRouter,
      pluginId: 'crew.canon-steward',
      role: 'canon_steward',
      stablePrefixPrompt,
      dynamicUserPrompt,
      schemaHint:
        '必须包含 summaryAddition(string), currentSceneLocation(string), characterUpdates(数组，characterId必须来自合法列表), cliffhangerHook(string)',
      maxTokens: 1300,
      signal,
      standInOutputHint: 320,
      standInFallback: () => defaultDelta,
      validate: (parsed) => {
        if (typeof parsed.summaryAddition !== 'string' || parsed.summaryAddition.trim().length < 6) {
          return { ok: false, reason: '缺少有效的 summaryAddition' };
        }

        const rawUpdates = Array.isArray(parsed.characterUpdates)
          ? (parsed.characterUpdates as NonNullable<ChapterStateDelta['characterUpdates']>).filter(
              (u) => u && typeof u.characterId === 'string' && validIds.has(u.characterId),
            )
          : [];

        const newAnchors = Array.isArray(parsed.newAnchors)
          ? (parsed.newAnchors as Array<Record<string, unknown>>)
              .filter((a) => a && typeof a.label === 'string' && a.label.trim().length > 0)
              .map((a) => ({
                label: String(a.label).trim(),
                emotionalWeight:
                  typeof a.emotionalWeight === 'string' && a.emotionalWeight.trim()
                    ? a.emotionalWeight.trim()
                    : '承载人物情感重量',
              }))
          : [];

        const updateAnchors = Array.isArray(parsed.updateAnchors)
          ? (parsed.updateAnchors as Array<Record<string, unknown>>)
              .filter((a) => a && typeof a.idOrLabel === 'string' && a.idOrLabel.trim().length > 0)
              .map((a) => ({
                idOrLabel: String(a.idOrLabel).trim(),
                callback: a.callback !== false,
                status:
                  a.status === 'active' || a.status === 'shattered' || a.status === 'fulfilled'
                    ? (a.status as LivingAnchor['status'])
                    : undefined,
              }))
          : [];

        const newDebts = Array.isArray(parsed.newDebts)
          ? (parsed.newDebts as Array<Record<string, unknown>>)
              .filter((d) => d && typeof d.summary === 'string' && d.summary.trim().length > 2)
              .map((d) => ({
                kind: (d.kind === 'thrill_grudge' ||
                d.kind === 'emotional_promise' ||
                d.kind === 'mystery_threat'
                  ? d.kind
                  : 'emotional_promise') as UnpaidDebt['kind'],
                summary: String(d.summary).trim(),
                intensity: (typeof d.intensity === 'number'
                  ? Math.max(1, Math.min(5, Math.round(d.intensity)))
                  : 3) as 1 | 2 | 3 | 4 | 5,
              }))
          : [];

        const resolveDebtIds = Array.isArray(parsed.resolveDebtIds)
          ? parsed.resolveDebtIds.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
          : [];

        const powerScaleUpdates = Array.isArray(parsed.powerScaleUpdates)
          ? parsed.powerScaleUpdates.filter(
              (x): x is string => typeof x === 'string' && x.trim().length > 2,
            )
          : [];

        const newForeshadowing = Array.isArray(parsed.newForeshadowing)
          ? (parsed.newForeshadowing as Array<Record<string, unknown>>)
              .filter((f) => f && typeof f.title === 'string' && f.title.trim().length > 0)
              .map((f) => ({
                title: String(f.title).trim(),
                description: typeof f.description === 'string' ? f.description.trim() : '',
              }))
          : [];

        return {
          ok: true,
          value: {
            timelineLabel:
              typeof parsed.timelineLabel === 'string' && parsed.timelineLabel.trim()
                ? parsed.timelineLabel.trim()
                : beat.timelineLabel,
            currentSceneLocation:
              typeof parsed.currentSceneLocation === 'string' && parsed.currentSceneLocation.trim()
                ? parsed.currentSceneLocation.trim()
                : beat.sceneLocation,
            tensionDelta:
              typeof parsed.tensionDelta === 'number'
                ? parsed.tensionDelta
                : defaultDelta.tensionDelta,
            characterUpdates: rawUpdates,
            powerScaleUpdates,
            newAnchors,
            updateAnchors,
            newDebts,
            resolveDebtIds,
            newForeshadowing,
            resolveForeshadowingIds: defaultDelta.resolveForeshadowingIds,
            completedFutureBeatIds: beat.futureBeatWovenId ? [beat.futureBeatWovenId] : [],
            consumedDirectiveIds: beat.directivesAddressed,
            miniArcUpdate: {
              ...screenwriterBrief.upcomingMiniArc,
              currentPhase:
                beat.stickyNote?.moodPhase ?? screenwriterBrief.upcomingMiniArc.currentPhase,
            },
            cliffhangerHook:
              typeof parsed.cliffhangerHook === 'string' && parsed.cliffhangerHook.trim()
                ? parsed.cliffhangerHook.trim()
                : beat.cliffhangerTarget,
            summaryAddition: parsed.summaryAddition.trim(),
          },
        };
      },
    });

    const finalDelta = res.data;
    const nextSnapshot = applyStateDelta(prevSnapshot, finalDelta, nextChapterNumber);
    const issues = lintWorldStateConsistency(prevSnapshot, nextSnapshot, finalDelta);
    const continuityErrors = issues
      .filter((i) => i.severity === 'error')
      .map((i) => i.message);

    return {
      nextSnapshot,
      delta: finalDelta,
      cliffhangerHook: finalDelta.cliffhangerHook || beat.cliffhangerTarget,
      continuityErrors,
      telemetry: res.telemetrySteps[res.telemetrySteps.length - 1],
      telemetrySteps: res.telemetrySteps,
    };
  }
}

export const proseAndCriticPlugins = {
  name: 'crew-prose-critic-steward',
  inject: ['pluginRegistry', 'modelRouter', 'primingAssistant'] as const,
  apply(ctx: Context): void {
    new ProseRendererService(ctx);
    new CriticLinterService(ctx);
    new CanonStewardService(ctx);

    const d1 = ctx.pluginRegistry.register({
      id: 'crew-canon-steward',
      name: '场务 / 三维活态账本官插件',
      version: '2.0.0',
      category: 'crew',
      role: 'canon_steward',
      description: '读取整章精修成稿，原子更新战力硬规则、情感锚点库、未清偿债务、道具伤势与波浪阶段。',
      status: 'active',
      cordisService: 'canonSteward',
    });
    const d2 = ctx.pluginRegistry.register({
      id: 'crew-prose-renderer',
      name: '主笔（非 JSON 整章沉浸直出）插件',
      version: '2.0.0',
      category: 'crew',
      role: 'prose_renderer',
      description: '吃满恒定原文浸润前缀与上章末尾原文，解除 JSON 束缚一气呵成直出整章中文小说。',
      status: 'active',
      cordisService: 'proseRenderer',
    });
    const d3 = ctx.pluginRegistry.register({
      id: 'crew-critic-linter',
      name: '毒舌去油编辑 & 体检门禁插件',
      version: '2.0.0',
      category: 'crew',
      role: 'critic_linter',
      description: '独立非 JSON 去油精修（五刀杀 AI 腔/总结句/书面台词/节拍器/POV 穿帮）+ 静态黑名单与连续性体检。',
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
