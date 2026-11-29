import { Context, Service } from '@deepseek-ai/cordis';
import type {
  BookDnaCard,
  CharacterSoulProfile,
  InternalStoryBible,
  PrimingExcerpt,
  ReaderPrelude,
  SeedCharacterSpec,
  StepTelemetry,
  StoryPacingProfile,
  StoryProject,
  WorldSnapshot,
} from '@novel-harness/contracts';
import '@novel-harness/kernel';
import { invokeStructuredJson } from '../utils/llmJson.js';

declare module '@deepseek-ai/cordis' {
  interface Context {
    primingAssistant: PrimingAssistantService;
  }
}

export interface PreparedDossierResult {
  prelude: ReaderPrelude;
  internalStoryBible: InternalStoryBible;
  enrichedCharacters: SeedCharacterSpec[];
  telemetrySteps: StepTelemetry[];
}

function defaultSoulProfileForSeed(seed: SeedCharacterSpec, worldStage: string): CharacterSoulProfile {
  if (seed.soulProfile) return seed.soulProfile;

  if (seed.role === 'protagonist') {
    return {
      virtueAndCode: '嘴上嫌麻烦、算盘打得精，但真碰到自己在乎的人被踩过线，宁可掀桌子赔命也不肯低头',
      temperamentAndFlaw: '平时有点懒散嘴硬、爱藏拙护短；一涉及逆鳞就会失掉算计，露出少年人式的倔和狠',
      coreObsession: `守住身边不肯放手的那一点人间温热，并在「${worldStage}」的残酷规矩里杀出一条不用看人脸色活着的路`,
      powerTierAndCost: `当前处于${worldStage}底层起步或受限态，手里有一张逆命底牌，但每次越阶强催都会反噬气血/经脉，绝非无代价碾压`,
      speechTaboos: ['绝不讲排比大道理', '绝不端着架子咬文嚼字', '绝不说“这一刻我终于明白”式旁白腔'],
      voiceSamples: [
        '“别拿那套规矩压我，我这人识字不多，只认谁对我好、谁想让我死。”',
        '“东西先拿着，冷了就不好吃了——天塌下来也有高个子先顶着，轮不到你替我发愁。”',
        '“我早知道今天走不出这扇门。所以我不是来求活路的，我是来把你一起拖下水的。”',
      ],
    };
  }

  if (seed.role === 'love_interest' || seed.role === 'wildcard') {
    return {
      virtueAndCode: '外表冷硬或嘴毒，骨子里却极认死理；一旦认准一个人，哪怕自己折损底蕴也要护在身前',
      temperamentAndFlaw: '不擅长好好说软话，心里急得发慌嘴上偏要挑刺；越是在乎越容易装出一副满不在乎的冷脸',
      coreObsession: '背负着无法轻言的旧伤或宿命期限，却在日复一日的烟火相处里，第一次贪恋起多留一段日子的念头',
      powerTierAndCost: '实力或见识远超当下表象，却受重创、封印或残魂状态掣肘，每次强行出手都会加速自身枯竭',
      speechTaboos: ['绝不做空洞温柔的工具人', '绝不长篇大论解释自己有多苦'],
      voiceSamples: [
        '“笨死了，连这点力道都卸不掉，以后死了别说认识我。”',
        '“你走吧，别回头——这话我只说一遍。”',
        '“……算了，手伸过来，再磨蹭血都要干透了。”',
      ],
    };
  }

  return {
    virtueAndCode: '笃信实力与阶层秩序，从不把弱者的尊严当筹码，只认利益、血脉与结果',
    temperamentAndFlaw: '表面克制体面、手腕老辣，真正的弱点是习惯性低估绝境里不要命的疯子',
    coreObsession: '稳住上位者格局与既得利益，绝不容许一颗本该碾碎的棋子跳出棋盘',
    powerTierAndCost: '占据明显境界/权势代差优势，调动底牌有其势力约束与名声顾忌，但正面碾压绝不含糊',
    speechTaboos: ['绝不无脑降智狂笑', '绝不在动手前啰嗦交代全部底牌'],
    voiceSamples: [
      '“规矩就是规矩。你若能接下这一招，今天的话我当没听见。”',
      '“有骨气是好事，可惜骨头硬的人，往往死得最早。”',
      '“不必动怒，把东西留下，人可以走。”',
    ],
  };
}

function buildStandInDossier(dnaCard: BookDnaCard): PreparedDossierResult {
  const cleanTitle = dnaCard.bookTitle
    .replace(/风味基因解码|懂哥式基因解码/g, '')
    .replace(/[《》]/g, '')
    .trim();

  const pacingProfile: StoryPacingProfile =
    dnaCard.suggestedCustomization.presetId === 'urban_suspense'
      ? 'suspense_irony'
      : dnaCard.suggestedCustomization.sweetAngstRatio.includes('意难平') &&
          /隐杀|日常|克制/.test(dnaCard.sourceQuery)
        ? 'slow_burn_warmth'
        : 'passionate_escalate';

  const prelude: ReaderPrelude = {
    displayTitle: `${cleanTitle} · 私享新篇`,
    evocativeQuote:
      dnaCard.sourceQuery.includes('逆天邪神') || dnaCard.sourceQuery.includes('茉莉')
        ? '“若有来生，哪怕隔着星海与血火，我们还会再见吗？”'
        : dnaCard.sourceQuery.includes('隐杀')
          ? '“以后开一间小小的诊所，工资不多，但是很安稳。”'
          : `“风起之前，总有人替你把灯多留了一会儿。”`,
    moodWhisper:
      dnaCard.sourceQuery.includes('逆天邪神') || dnaCard.sourceQuery.includes('茉莉')
        ? '彼岸的花开在血里，烈得灼眼，也疼得叫人放不下。'
        : dnaCard.sourceQuery.includes('隐杀')
          ? '提过最冷的刀，才最贪恋傍晚菜市里那一点热气。'
          : '山雨还没落透，这一局的人，已经各自站在了退无可退的地方。',
    optionalTweaks: dnaCard.recommendedTweaks.slice(0, 3),
  };

  const enrichedCharacters = dnaCard.seedCharacters.map((c) => ({
    ...c,
    soulProfile: defaultSoulProfileForSeed(c, dnaCard.suggestedCustomization.worldStage),
  }));

  const primingExcerpts: PrimingExcerpt[] = [
    {
      purpose: 'daily_breath',
      label: '日常烟火呼吸切片（候场校准用）',
      excerpt:
        '傍晚收摊时风有点凉，他把炉子上最后半碗热汤盛出来，顺手抹了把桌沿的水渍。对面那人嘴上还在嫌盐放重了，筷子却没停过，一碗见了底才抬起眼，耳尖被热气熏得发红。谁也没提明天要去哪儿，只听见檐下旧铁铃被风碰响了一声。',
      craftNote: '用具体生活动作和自然口语攒人物体温，零形容词堆砌，不急着抛阴谋。',
    },
    {
      purpose: 'emotional_peak',
      label: '极简落刀爆发切片（候场校准用）',
      excerpt:
        '血顺着指缝滴在石阶上，砸出很轻的一声响。对面站着一整片压得人喘不过气的冷眼与杀意，他却只是把怀里那点快凉透的东西往里掖了掖，抬头笑了一下。“我早知道赢不了。”声音很轻，没半点慷慨激昂，“可我来，本来就不是为了赢。”',
      craftNote: '越到最痛最燃的瞬间越要减速收词，用极简人话直接戳穿，禁止段末抒情总结。',
    },
    {
      purpose: 'world_tension',
      label: '战力与秩序压迫切片（候场校准用）',
      excerpt:
        '那人甚至没拔剑，只是衣袖拂过石案，三寸厚的青石板便无声裂开一道细纹。周遭原本窃窃私语的几名修士瞬间噤声，下意识退了半步——大境界的鸿沟不是靠咬牙就能填平的，真要硬接这一记，断的绝不只是手里这把旧刀。',
      craftNote: '用客观物理细节和旁人本能反应写境界压迫与硬代价，绝不用“恐怖如斯”式空喊。',
    },
  ];

  const internalStoryBible: InternalStoryBible = {
    sourceReference: dnaCard.sourceQuery,
    emotionalSpine: dnaCard.emotionalPoison,
    storyPremiseArc: `以「${cleanTitle}」的神韵为骨，在「${dnaCard.suggestedCustomization.worldStage}」舞台上展开原创人物的新篇：前三章先立住活人温度、切肤困境与世界战力压迫，再引爆第一次不可逆抉择与破局。`,
    worldAndPowerSystem:
      dnaCard.worldRuleSkeleton.length > 0
        ? [...dnaCard.worldRuleSkeleton]
        : ['力量层级壁垒森严，越阶搏命必须付出真实可感的代价', '因果与恩怨绝不廉价和解'],
    pacingProfile,
    primingExcerpts,
    styleTaboos: [
      '严禁全员端着架子喝茶打机锋的“剧本杀话剧腔”',
      '严禁段末鸡汤总结与人生感悟升华（如“这一刻他终于明白……”）',
      '严禁密集成堆的精巧比喻和刻意瞳孔特写',
      '严禁开篇 300 字内科普世界观百科与境界列表',
      '严禁全知上帝视角偷窥非 POV 角色内心',
    ],
    preparedBy: 'standin',
    initialAnchors: [
      {
        label: enrichedCharacters[0]?.initialItems[0] || '随身旧物',
        emotionalWeight: '连着主角最放不下的过往记忆与执念，是后续情感回收的核心小物',
      },
      {
        label: '那句没来得及说软的话',
        emotionalWeight: '嘴硬心软之下的真实牵挂，越到绝境越戳心',
      },
    ],
    initialDebts: [
      {
        kind: 'thrill_grudge',
        summary: '被强权与旧怨压在泥里的账，必须靠实力与骨气一笔笔讨回来',
        intensity: 4,
      },
      {
        kind: 'emotional_promise',
        summary: '拼死也要护住珍视之人、绝不让遗憾重演的暗誓',
        intensity: 5,
      },
    ],
  };

  return {
    prelude,
    internalStoryBible,
    enrichedCharacters,
    telemetrySteps: [],
  };
}

/**
 * Dynamically prepares actor/writer priming materials (NO static local book corpus!)
 * and compiles a byte-identical cross-chapter `storySoulPrefix` for Prefix-Cache hits.
 */
export class PrimingAssistantService extends Service {
  /** Lightweight runtime warm-start cache within process lifecycle (NOT a static corpus file). */
  private readonly warmCache = new Map<string, PreparedDossierResult>();

  constructor(ctx: Context) {
    super(ctx, 'primingAssistant');
  }

  async prepareStoryDossier(params: {
    dnaCard: BookDnaCard;
    userReferenceTexts?: string[];
    useWarmCache?: boolean;
    signal?: AbortSignal;
  }): Promise<PreparedDossierResult> {
    const { dnaCard, userReferenceTexts, useWarmCache = true, signal } = params;
    const cacheKey = `${dnaCard.sourceQuery.trim().toLowerCase()}::${dnaCard.suggestedCustomization.mode}::${(userReferenceTexts ?? []).join('|').slice(0, 80)}`;

    const route = this.ctx.modelRouter.getRouteForRole('priming_assistant');
    if (useWarmCache && route.providerType !== 'standin' && this.warmCache.has(cacheKey)) {
      const cached = structuredClone(this.warmCache.get(cacheKey)!);
      cached.telemetrySteps = [];
      return cached;
    }

    const stablePrefixPrompt = `你是 StoryCrew × Novel Harness 剧组的「备戏策划 / 导演助理（Priming & Casting Assistant）」。
你的职责不是给用户写书评，也不是搬运笨重的本地语料库，而是在开机前，像顶级剧组的文学统筹兼表演指导一样，现场为【主笔与演员】备好一整套能让他们“一秒入戏”的后台备戏档案，同时为【前台读者】准备一份极度克制、绝不剧透电路板的书魂引子。

你必须同时兼顾小说的四大根基：
1. 故事构想（局势如何起势、矛盾如何递进、期待感如何钩住）
2. 情感构想（如何先蓄水存温度，再加压，最后极简人话落刀清偿）
3. 人物构想（品格底线 + 性格反差漏气口 + 执念 + 3~5句真正活人嘴里会说出的原声台词标本，彻底消灭“全员端着说话的 AI 模范生”）
4. 世界与战力构想（清晰的境界/能力/权势标尺、硬约束与动用底牌的真实代价，确保爽与悲都踩在坚实的地面上）

【核心红线 — 电路板物理隔离】：
- 输出中的 \`prelude\` 是给读者看的：严禁出现“核心情绪毒药”“爽点分析”“我太懂你了”“这本书之所以好看”等理中客/懂哥评价腔！只留一句直击灵魂回忆或高度凝练神韵的引语（\`evocativeQuote\`），加一句极克制、有留白呼吸感的诗意共鸣（\`moodWhisper\`）。
- 输出中的 \`internalStoryBible\` 是后台机箱机密：剖析可以极其硬核精准，并且要现场为演员准备 3 段 150~280 字的「候场默戏切片（\`primingExcerpts\`）」——分别示范该风味下的【日常烟火呼吸】【极简落刀情感爆发】【硬核世界/战力压迫】，仅供后台渲染语感体温，严禁照搬原著人名与桥段。

请严格输出合法 JSON，不要附带任何 Markdown 说明。`;

    const castSummary = dnaCard.seedCharacters
      .map(
        (c) =>
          `- id=${c.id} | 姓名=${c.name} | 定位=${c.role} | 简介=${c.archetype} | 公开面=${c.publicPersona} | 隐藏目标=${c.privateAgenda} | 随身物=${c.initialItems.join('、')}`,
      )
      .join('\n');

    const userRefsBlock =
      userReferenceTexts && userReferenceTexts.length > 0
        ? `\n【用户额外提供的灵感参考片段（仅吸收语感与情绪温度）】：\n${userReferenceTexts.map((t, i) => `(${i + 1}) ${t.slice(0, 500)}`).join('\n')}`
        : '';

    const dynamicUserPrompt = `【用户 Give Anything 输入】：${dnaCard.sourceQuery}
【初步剧组框架】：
- 舞台：${dnaCard.suggestedCustomization.worldStage}
- 关系张力：${dnaCard.suggestedCustomization.relationshipTension}
- 糖刀倾向：${dnaCard.suggestedCustomization.sweetAngstRatio}
- 创作模式：${dnaCard.suggestedCustomization.mode === 'parallel_fanfic' ? '同人平行宇宙' : '原创神韵重组（必须使用下方原创角色名，严禁照抄原著角色名！）'}
- 初步世界骨架：${dnaCard.worldRuleSkeleton.join('；')}
- 初步角色阵容：
${castSummary}${userRefsBlock}

请输出严格 JSON，包含以下顶层字段：
{
  "prelude": {
    "displayTitle": "雅致克制的作品暂定名（不含‘基因解码’字样）",
    "evocativeQuote": "一句唤起至纯回忆或神韵的台词/意象引语",
    "moodWhisper": "一句极克制的诗意共鸣（绝不做懂哥点评）"
  },
  "internalStoryBible": {
    "emotionalSpine": "一句话直击骨髓的灵魂母题",
    "storyPremiseArc": "前 10 章大势走向与黄金前三章蓄水→加压→清偿构想（150~250字）",
    "worldAndPowerSystem": ["硬核战力/境界标尺或规则1", "硬代价/反噬规则2", "势力/秩序压迫感3", "核心升级/破局机制4"],
    "pacingProfile": "slow_burn_warmth | passionate_escalate | suspense_irony",
    "primingExcerpts": [
      { "purpose": "daily_breath", "label": "日常烟火呼吸切片", "excerpt": "150~280字极顺滑带体温的示范切片（无原著人名）", "craftNote": "一句话说明节奏要点" },
      { "purpose": "emotional_peak", "label": "极简落刀爆发切片", "excerpt": "150~280字零形容词堆砌、直戳心口的示范切片（无原著人名）", "craftNote": "一句话说明留白与落刀要点" },
      { "purpose": "world_tension", "label": "战力与秩序压迫切片", "excerpt": "150~280字靠客观细节与代价写出压迫感的示范切片（无原著人名）", "craftNote": "一句话说明硬核压迫感要点" }
    ],
    "styleTaboos": ["本风味绝不能犯的 AI 病/出戏写法1", "..."],
    "initialAnchors": [
      { "label": "具体带体温的小物件或小约定（2~12字）", "emotionalWeight": "它承载的情感重量（1句话）" },
      { "label": "第二个具体生活/情感锚点", "emotionalWeight": "..." }
    ],
    "initialDebts": [
      { "kind": "thrill_grudge", "summary": "一笔必须讨回的屈辱/战约债", "intensity": 4 },
      { "kind": "emotional_promise", "summary": "一笔牵动心肺的守护/亏欠/约定债", "intensity": 5 },
      { "kind": "mystery_threat", "summary": "一笔正在逼近的硬核劫数/实力碾压威胁", "intensity": 4 }
    ]
  },
  "characterSouls": [
    {
      "characterId": "必须精确匹配上方角色 id",
      "virtueAndCode": "品格与绝不退让的底线",
      "temperamentAndFlaw": "性格底色 + 让人觉得是活人的反差漏气口/笨拙/私心",
      "coreObsession": "最放不下的具体执念",
      "powerTierAndCost": "当前战力/境界定位、底牌与动用底牌的硬代价",
      "speechTaboos": ["绝不会怎么说话1", "绝不会怎么说话2"],
      "voiceSamples": ["原声活人例句1（日常放松时）", "原声活人例句2（嘴硬/关心/挑衅时）", "原声活人例句3（被逼到绝境/动真格时）"]
    }
  ]
}`;

    const standIn = () => buildStandInDossier(dnaCard);

    const result = await invokeStructuredJson<PreparedDossierResult>({
      router: this.ctx.modelRouter,
      pluginId: 'crew.priming-assistant',
      role: 'priming_assistant',
      stablePrefixPrompt,
      dynamicUserPrompt,
      schemaHint:
        '必须包含 prelude(displayTitle, evocativeQuote, moodWhisper)、internalStoryBible(emotionalSpine, storyPremiseArc, worldAndPowerSystem[], pacingProfile, primingExcerpts[>=2], styleTaboos[])、characterSouls[](含 virtueAndCode, temperamentAndFlaw, coreObsession, powerTierAndCost, voiceSamples[>=2])',
      maxTokens: 3400,
      standInOutputHint: 1400,
      signal,
      standInFallback: standIn,
      validate: (parsed) => {
        const rawPrelude = parsed.prelude as Record<string, unknown> | undefined;
        const rawBible = parsed.internalStoryBible as Record<string, unknown> | undefined;
        const rawSouls = parsed.characterSouls as Array<Record<string, unknown>> | undefined;

        if (
          !rawPrelude ||
          typeof rawPrelude.evocativeQuote !== 'string' ||
          rawPrelude.evocativeQuote.trim().length < 4 ||
          typeof rawPrelude.moodWhisper !== 'string' ||
          rawPrelude.moodWhisper.trim().length < 4
        ) {
          return { ok: false, reason: 'prelude 缺少有效的 evocativeQuote 或 moodWhisper' };
        }
        if (
          !rawBible ||
          typeof rawBible.emotionalSpine !== 'string' ||
          typeof rawBible.storyPremiseArc !== 'string' ||
          !Array.isArray(rawBible.primingExcerpts) ||
          rawBible.primingExcerpts.length < 2
        ) {
          return {
            ok: false,
            reason: 'internalStoryBible 缺少 emotionalSpine / storyPremiseArc / 至少 2 段 primingExcerpts',
          };
        }

        const validExcerpts: PrimingExcerpt[] = [];
        for (const item of rawBible.primingExcerpts as Array<Record<string, unknown>>) {
          if (item && typeof item.excerpt === 'string' && item.excerpt.trim().length >= 60) {
            const purpose =
              item.purpose === 'daily_breath' ||
              item.purpose === 'emotional_peak' ||
              item.purpose === 'world_tension'
                ? item.purpose
                : 'daily_breath';
            validExcerpts.push({
              purpose,
              label: typeof item.label === 'string' ? item.label.trim() : '候场语感切片',
              excerpt: item.excerpt.trim(),
              craftNote: typeof item.craftNote === 'string' ? item.craftNote.trim() : '',
            });
          }
        }
        if (validExcerpts.length < 2) {
          return { ok: false, reason: 'primingExcerpts 中字数达标（>=60字）的有效切片不足 2 段' };
        }

        const soulMap = new Map<string, CharacterSoulProfile>();
        if (Array.isArray(rawSouls)) {
          for (const s of rawSouls) {
            if (!s || typeof s.characterId !== 'string') continue;
            const voiceSamples = Array.isArray(s.voiceSamples)
              ? s.voiceSamples.filter((v): v is string => typeof v === 'string' && v.trim().length > 2)
              : [];
            if (
              typeof s.virtueAndCode === 'string' &&
              typeof s.temperamentAndFlaw === 'string' &&
              voiceSamples.length >= 2
            ) {
              soulMap.set(s.characterId, {
                virtueAndCode: s.virtueAndCode.trim(),
                temperamentAndFlaw: s.temperamentAndFlaw.trim(),
                coreObsession:
                  typeof s.coreObsession === 'string' ? s.coreObsession.trim() : '守住心中不可退让之物',
                powerTierAndCost:
                  typeof s.powerTierAndCost === 'string' ? s.powerTierAndCost.trim() : '实力与代价对等',
                speechTaboos: Array.isArray(s.speechTaboos)
                  ? s.speechTaboos.filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
                  : ['绝不端着架子讲排比大道理'],
                voiceSamples,
              });
            }
          }
        }
        if (soulMap.size === 0) {
          return { ok: false, reason: 'characterSouls 未能为主角阵容生成有效的活人原声档案' };
        }

        const pacingProfile: StoryPacingProfile =
          rawBible.pacingProfile === 'slow_burn_warmth' ||
          rawBible.pacingProfile === 'passionate_escalate' ||
          rawBible.pacingProfile === 'suspense_irony'
            ? rawBible.pacingProfile
            : 'passionate_escalate';

        const worldAndPowerSystem = Array.isArray(rawBible.worldAndPowerSystem)
          ? rawBible.worldAndPowerSystem.filter((x): x is string => typeof x === 'string' && x.trim().length > 2)
          : dnaCard.worldRuleSkeleton;

        const styleTaboos = Array.isArray(rawBible.styleTaboos)
          ? rawBible.styleTaboos.filter((x): x is string => typeof x === 'string' && x.trim().length > 2)
          : ['严禁段末鸡汤总结', '严禁剧本杀式端架子对白', '严禁过度堆砌比喻'];

        const initialAnchors = Array.isArray(rawBible.initialAnchors)
          ? (rawBible.initialAnchors as Array<Record<string, unknown>>)
              .filter((a) => a && typeof a.label === 'string' && a.label.trim().length > 0)
              .map((a) => ({
                label: String(a.label).trim(),
                emotionalWeight:
                  typeof a.emotionalWeight === 'string' ? a.emotionalWeight.trim() : '承载核心情感记忆',
              }))
          : [];

        const initialDebts = Array.isArray(rawBible.initialDebts)
          ? (rawBible.initialDebts as Array<Record<string, unknown>>)
              .filter((d) => d && typeof d.summary === 'string' && d.summary.trim().length > 0)
              .map((d) => ({
                kind: (d.kind === 'thrill_grudge' ||
                d.kind === 'emotional_promise' ||
                d.kind === 'mystery_threat'
                  ? d.kind
                  : 'emotional_promise') as 'thrill_grudge' | 'emotional_promise' | 'mystery_threat',
                summary: String(d.summary).trim(),
                intensity: (typeof d.intensity === 'number'
                  ? Math.max(1, Math.min(5, Math.round(d.intensity)))
                  : 4) as 1 | 2 | 3 | 4 | 5,
              }))
          : [];

        const prelude: ReaderPrelude = {
          displayTitle:
            typeof rawPrelude.displayTitle === 'string' && rawPrelude.displayTitle.trim().length > 0
              ? rawPrelude.displayTitle.trim()
              : dnaCard.bookTitle.replace(/风味基因解码|懂哥式基因解码/g, '').trim(),
          evocativeQuote: rawPrelude.evocativeQuote.trim(),
          moodWhisper: rawPrelude.moodWhisper.trim(),
          optionalTweaks: dnaCard.recommendedTweaks.slice(0, 3),
        };

        const enrichedCharacters: SeedCharacterSpec[] = dnaCard.seedCharacters.map((c) => ({
          ...c,
          soulProfile: soulMap.get(c.id) ?? defaultSoulProfileForSeed(c, dnaCard.suggestedCustomization.worldStage),
        }));

        const internalStoryBible: InternalStoryBible = {
          sourceReference: dnaCard.sourceQuery,
          emotionalSpine: rawBible.emotionalSpine.trim(),
          storyPremiseArc: rawBible.storyPremiseArc.trim(),
          worldAndPowerSystem: worldAndPowerSystem.length > 0 ? worldAndPowerSystem : dnaCard.worldRuleSkeleton,
          pacingProfile,
          primingExcerpts: validExcerpts,
          styleTaboos,
          preparedBy: 'priming_assistant',
          initialAnchors,
          initialDebts,
        };

        return {
          ok: true,
          value: {
            prelude,
            internalStoryBible,
            enrichedCharacters,
            telemetrySteps: [],
          },
        };
      },
    });

    const finalResult: PreparedDossierResult = {
      ...result.data,
      telemetrySteps: result.telemetrySteps,
    };

    if (!result.usedStandIn && useWarmCache) {
      this.warmCache.set(cacheKey, structuredClone(finalResult));
    }

    return finalResult;
  }

  /**
   * Ensures a HookCard-created project also gets a clean v2 StoryBible without breaking offline flows.
   */
  ensureFallbackStoryBible(project: StoryProject, snapshot: WorldSnapshot): InternalStoryBible {
    if (project.storyBible) return project.storyBible;
    if (project.dnaCard?.internalStoryBible) return project.dnaCard.internalStoryBible;

    const syntheticDna: BookDnaCard = {
      id: 'dna_synth',
      sourceQuery: project.title,
      bookTitle: project.title,
      emotionalPoison: project.logline,
      classicHooks: [],
      worldRuleSkeleton: snapshot.worldRules,
      recommendedTweaks: [],
      suggestedCustomization: project.customization,
      seedCharacters: snapshot.characters.map((c) => ({
        id: c.id,
        name: c.name,
        role: c.role,
        archetype: c.archetype,
        publicPersona: c.publicFacts[0] || c.archetype,
        privateAgenda: c.privateAgenda,
        initialOutfit: c.outfit,
        initialItems: c.heldItems,
        initialLocation: c.location,
        initialSecretTitle: '',
        initialSecretContent: '',
        speechStyle: c.speechStyle,
        initialAffection: c.affection,
        soulProfile: c.soulProfile,
      })),
      createdAt: project.createdAt,
    };

    return buildStandInDossier(syntheticDna).internalStoryBible;
  }

  /**
   * Compiles a cross-chapter BYTE-IDENTICAL `storySoulPrefix` for `MasterDrafter`.
   * Only reads immutable project-level soul invariants (storyBible + seed character soul profiles)
   * so DeepSeek / cloud Prefix-Cache achieves near-100% hits across Chapter 1..N.
   */
  compileStorySoulPrefix(project: StoryProject, snapshot: WorldSnapshot): string {
    const bible = this.ensureFallbackStoryBible(project, snapshot);
    if (bible.compiledSoulPrefix) {
      return bible.compiledSoulPrefix;
    }

    const seedChars = project.dnaCard?.seedCharacters ?? [];
    const castSource =
      seedChars.length > 0
        ? seedChars.map((c) => ({
            name: c.name,
            role: c.role,
            archetype: c.archetype,
            speechStyle: c.speechStyle,
            soulProfile: c.soulProfile ?? defaultSoulProfileForSeed(c, project.customization.worldStage),
          }))
        : snapshot.characters.map((c) => ({
            name: c.name,
            role: c.role,
            archetype: c.archetype,
            speechStyle: c.speechStyle,
            soulProfile:
              c.soulProfile ??
              defaultSoulProfileForSeed(
                {
                  id: c.id,
                  name: c.name,
                  role: c.role,
                  archetype: c.archetype,
                  publicPersona: c.publicFacts[0] || c.archetype,
                  privateAgenda: c.privateAgenda,
                  initialOutfit: c.outfit,
                  initialItems: c.heldItems,
                  initialLocation: c.location,
                  initialSecretTitle: '',
                  initialSecretContent: '',
                  speechStyle: c.speechStyle,
                  initialAffection: c.affection,
                },
                project.customization.worldStage,
              ),
          }));

    const primingBlock = bible.primingExcerpts
      .map(
        (ex, idx) =>
          `【候场默戏切片 ${idx + 1} · ${ex.label}】\n${ex.excerpt}${ex.craftNote ? `\n（导演助理提示：${ex.craftNote}）` : ''}`,
      )
      .join('\n\n');

    const castBlock = castSource
      .map(
        (c) =>
          `◆ ${c.name}（${c.archetype}）
  · 品格与底线：${c.soulProfile.virtueAndCode}
  · 性格底色与人味漏气口：${c.soulProfile.temperamentAndFlaw}
  · 核心执念：${c.soulProfile.coreObsession}
  · 战力/能力标尺与硬代价：${c.soulProfile.powerTierAndCost}
  · 说话禁忌：${c.soulProfile.speechTaboos.join('；')}
  · 原声台词标本：${c.soulProfile.voiceSamples.join(' / ')}`,
      )
      .join('\n');

    const compiled = `你是顶尖中文连载网文主笔（Master Drafter），正在执笔《${project.title}》。
在落笔之前，请先静心默读下方由剧组策划助理为你备好的【候场默戏切片】与【全息活人档案】，把语感、句子体温、克制分寸和人物原声融进你的笔锋里。

================ 一、本书灵魂母题与世界战力铁律 ================
· 灵魂母题：${bible.emotionalSpine}
· 故事大势构想：${bible.storyPremiseArc}
· 叙事节奏气质：${bible.pacingProfile}
· 世界秩序与战力/代价硬规则：
${bible.worldAndPowerSystem.map((r, i) => `  ${i + 1}. ${r}`).join('\n')}

================ 二、演员候场默戏切片（情绪与语感浸润区） ================
⚠️ 严格纪律：下方切片仅用于校准你的句子体温、呼吸节奏、留白克制感与压迫感，严禁照搬原著人名或照抄句段！

${primingBlock}

================ 三、核心活人角色档案与原声台词标本 ================
${castBlock}

================ 四、顶级网文主笔铁律（不可违背） ================
1. 【80% 透明人话 + 20% 减速落刀】：日常与推进要极其顺滑自然、带主角主观滤镜与人间烟火气，让读者无阻力往下滑；到最痛、最暖或最燃的瞬间突然减速，用极简短句和大白话直接扎穿，越关键越少用形容词。
2. 【严格单 POV 贴身视角】：全章只贴在便利贴指定的单一视角角色眼中看世界，只写他亲眼所见、亲耳所闻、身体痛感与主观偏见，严禁上帝视角偷写他人内心独白。
3. 【开篇 300 字物理屏蔽百科】：禁止在开头科普世界观、境界划分或回忆梗概；直接切入一个带温度、痛感或反差的活人现场。
4. 【禁止过度表演与塑料总结】：严禁密集精巧比喻、严禁“细纹映进瞳孔”式刻意镜头、严禁段末鸡汤升华（绝不写“这一刻他明白……”“命运早已注定……”）。
5. 【风格禁忌】：${bible.styleTaboos.join('；')}。
6. 【输出格式】：禁止输出 JSON！直接输出纯净自然文学中文。第一行写 \`# 第X章 章节标题\`，空一行后直接一气呵成写出 2200~3000 字完整章节正文，不附带任何前言、后记或创作说明。`;

    bible.compiledSoulPrefix = compiled;
    return compiled;
  }
}

export const primingAssistantPlugin = {
  name: 'crew-priming-assistant',
  inject: ['pluginRegistry', 'modelRouter'] as const,
  apply(ctx: Context): void {
    new PrimingAssistantService(ctx);
    const dispose = ctx.pluginRegistry.register({
      id: 'crew-priming-assistant',
      name: '备戏策划 / 导演助理插件',
      version: '2.0.0',
      category: 'crew',
      role: 'priming_assistant',
      description: '动态为演员与主笔准备候场默戏切片、全息活人档案、原声台词标本与前台极简书魂引子（无需笨重本地静态库）。',
      status: 'active',
      cordisService: 'primingAssistant',
    });
    ctx.effect(() => dispose);
  },
};
