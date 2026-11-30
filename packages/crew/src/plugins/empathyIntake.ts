import crypto from 'node:crypto';
import { Context, Service } from '@deepseek-ai/cordis';
import type {
  CodexCategory,
  CodexEntry,
  EmpathyIntakeChoice,
  EmpathyIntakeSession,
  EmpathyPromptStep,
  EmpathySliceOption,
  StepTelemetry,
  StoryWorkspaceSnapshot,
} from '@novel-harness/contracts';
import '@novel-harness/kernel';
import { invokeStructuredJson } from '../utils/llmJson.js';

declare module '@deepseek-ai/cordis' {
  interface Context {
    empathyIntake: EmpathyIntakeService;
  }
}

export interface CommittedIntakePayload {
  bookTitle: string;
  epigraph: string;
  workspace: StoryWorkspaceSnapshot;
  worldStage: string;
  telemetrySteps: StepTelemetry[];
}

function buildStandInIntakeSteps(query: string): EmpathyPromptStep[] {
  const q = query.trim();

  if (q.includes('逆天邪神') || q.includes('火星引力') || q.includes('茉莉')) {
    return [
      {
        stepIndex: 1,
        gentleQuestion: '合上书很久以后，哪一幕最容易在夜里忽然浮出来？',
        allowSkipLabel: '随缘，直接翻开第一页',
        options: [
          {
            id: 'opt_1a',
            excerpt: '“我早就知道，我救不了你……所以我不是来救你的，我是来陪你的。”',
            caption: '星海压顶时，没想过退后半步',
          },
          {
            id: 'opt_1b',
            excerpt: '被踩进泥里的废脉少年，忍到所有人都以为他认命了，才在一夕之间把天掀翻。',
            caption: '一口恶气攒到顶点，干脆利落地还回去',
          },
          {
            id: 'opt_1c',
            excerpt: '她总是嘴上骂他蠢货，真到劫数砸下来，却连魂火都舍得替他燃干。',
            caption: '嘴硬心软的人，偏偏把命押在了他身上',
          },
        ],
      },
      {
        stepIndex: 2,
        gentleQuestion: '如果今晚翻开一本新故事，你更希望第一口尝到哪种空气？',
        allowSkipLabel: '随缘，直接翻开第一页',
        options: [
          {
            id: 'opt_2a',
            excerpt: '快意直白、大开大合，该护短时绝不憋屈，该清算时痛痛快快。',
          },
          {
            id: 'opt_2b',
            excerpt: '先留一段热乎气和嘴硬斗嘴的日常，再把宿命的浪头一点点压过来。',
          },
        ],
      },
    ];
  }

  if (q.includes('隐杀') || q.includes('香蕉') || q.includes('顾家明')) {
    return [
      {
        stepIndex: 1,
        gentleQuestion: '提起这个名字时，心里最先沉下来的，是哪一块碎片？',
        allowSkipLabel: '随缘，直接翻开第一页',
        options: [
          {
            id: 'opt_1a',
            excerpt: '“以后我想开一间骨科小诊所，灵静弹琴，沙沙帮忙。如果你没有地方去，可以过来，工资不多，但是很安稳。”',
            caption: '给沾血的人，留一条不用再拿刀的退路',
          },
          {
            id: 'opt_1b',
            excerpt: '“别这样看着我啊，我只是个杀手。”',
            caption: '骨子里的冷，和拼命抓紧的烟火气',
          },
          {
            id: 'opt_1c',
            excerpt: '傍晚的菜市场、租来的小屋、海边老旧的长椅，风吹过来时，谁也没提明天。',
            caption: '安静、绵长、不肯大声说破的温柔',
          },
        ],
      },
    ];
  }

  return [
    {
      stepIndex: 1,
      gentleQuestion: '想起这份灵感时，最先留在你心里的，是哪一种瞬间？',
      allowSkipLabel: '随缘，直接翻开第一页',
      options: [
        {
          id: 'opt_1a',
          excerpt: '山雨还没落透，屋里炉火尚温，明知前路难走，还是有人替你多留了一盏灯。',
        },
        {
          id: 'opt_1b',
          excerpt: '全天下都按强者的规矩办事，偏偏有个不起眼的人不肯低头，硬生生撬开了一道缝。',
        },
        {
          id: 'opt_1c',
          excerpt: '谁都有没说出口的旧事，话只说三分，剩下的全在风雪和眼神里。',
        },
      ],
    },
  ];
}

function buildStandInCommit(
  query: string,
  choices: EmpathyIntakeChoice[],
): CommittedIntakePayload {
  const clean = query.trim().replace(/[《》]/g, '') || '长夜灯火';
  const isNitian = /逆天邪神|火星引力|茉莉/.test(clean);
  const isYinsha = /隐杀|香蕉|顾家明/.test(clean);

  const choiceSummary = choices
    .filter((c) => !c.skipped && (c.optionId || c.freeWhisper))
    .map((c) => c.freeWhisper || c.optionId)
    .join('、');

  if (isNitian) {
    return {
      bookTitle: '烬星行',
      epigraph: '星火燃尽之前，总要有人先替你把这片天掀开一角。',
      worldStage: '东方玄幻',
      telemetrySteps: [],
      workspace: {
        version: 3,
        soulMd: `这是一部东方玄幻长篇连载。阅读语域偏向通俗畅快、情绪大开大合、推进利落，不刻意端文学腔。
故事从边城药铺的残脉少年林砚与寄宿在裂纹铜玦里的赤衣残魂昭离起手，外头是九曜星庭与附庸宗门层层压顶的六境玄道秩序。
人物要写得鲜活有血性：少年平时懒散嘴硬、市井气足，一旦踩过护短底线便敢以命相搏；残魂毒舌傲气却极其护短。
创作分寸：以上共情取向（${choiceSummary || '护短热血与逆命破局'}）仅为克制风向参考，绝非仿写纲领；请展开完全独立原创的故事脉络，自然起名登场新配角与势力，并在合适处留出超出读者预期的惊喜或延迟满足。`,
        codex: [
          {
            id: 'codex_lead',
            category: 'character',
            title: '林砚',
            aliases: ['小砚', '药铺小子'],
            summary: '青岚州陨星镇济苦药坊学徒，玄脉早年被废，生性嘴硬护短、市井机灵，胸口贴身藏着一枚裂纹铜玦。当前实力：开脉残缺态。',
            alwaysActive: true,
            status: 'active',
            introducedChapter: 0,
            lastMentionedChapter: 0,
          },
          {
            id: 'codex_bond',
            category: 'character',
            title: '昭离',
            aliases: ['红衣残魂', '赤衣少女'],
            summary: '寄身裂纹铜玦中的上界坠落残魂，毒舌孤傲却护短极深，身负劫毒，每次强行借力都会折损残魂寿数。',
            alwaysActive: true,
            status: 'active',
            introducedChapter: 0,
            lastMentionedChapter: 0,
          },
          {
            id: 'codex_world',
            category: 'world_power',
            title: '六境玄道与九曜巡星司',
            aliases: ['开脉', '凝玄', '融灵', '天罡', '巡星司'],
            summary: '武道分六境：开脉、凝玄、融灵、天罡、渡星、星主，境界压制分明。上界九曜星庭通过下界巡星司与附庸宗门定期抽税验脉。',
            alwaysActive: false,
            status: 'active',
            introducedChapter: 0,
            lastMentionedChapter: 0,
          },
        ],
        volumeMilestonesMd: '',
        recentSummaries: [],
        whisperMd: '',
        pendingReaderNotes: [],
      },
    };
  }

  if (isYinsha) {
    return {
      bookTitle: '旧街诊所与夏末风',
      epigraph: '提过最冷的刀，才最舍不得傍晚菜市里那一点热气。',
      worldStage: '都市烟火',
      telemetrySteps: [],
      workspace: {
        version: 3,
        soulMd: `这是一部都市烟火与暗世界暗流交织的长篇连载。阅读语域偏向克制、细腻、接地气，有生活呼吸感与绵长后劲，不急着强行打脸反转。
主角周沉曾是地下世界顶尖的清道夫，如今隐在江城老街开一间不起眼的推拿理疗小馆，只想和身边几个普通人安稳过日子；可旧世界的清算与债不会轻易放过他。
创作分寸：以上共情取向（${choiceSummary || '烟火克制与温柔退路'}）仅为克制风向参考，绝非仿写纲领；请展开完全独立原创的故事、人物与日常细节，并在合适处留出超出预期的情感转折。`,
        codex: [
          {
            id: 'codex_lead',
            category: 'character',
            title: '周沉',
            aliases: ['周师傅', '阿沉'],
            summary: '江城南巷理疗馆老板，前地下世界清道夫，习惯早起买菜、说话平淡随和，唯独在旧债逼近身边人时会露出极冷的杀伐决断。',
            alwaysActive: true,
            status: 'active',
            introducedChapter: 0,
            lastMentionedChapter: 0,
          },
          {
            id: 'codex_bond',
            category: 'character',
            title: '许知宁',
            aliases: ['知宁', '许老师'],
            summary: '隔壁琴行教钢琴的年轻姑娘，温和倔强，常在傍晚顺路来小馆蹭一碗汤，隐约察觉周沉身上的旧伤却从不追问。',
            alwaysActive: true,
            status: 'active',
            introducedChapter: 0,
            lastMentionedChapter: 0,
          },
        ],
        volumeMilestonesMd: '',
        recentSummaries: [],
        whisperMd: '',
        pendingReaderNotes: [],
      },
    };
  }

  return {
    bookTitle: `${clean.slice(0, 10)} · 新篇`,
    epigraph: '山雨还没落透，这一局的人，已经站在了各自退无可退的地方。',
    worldStage: '原创长篇',
    telemetrySteps: [],
    workspace: {
      version: 3,
      soulMd: `这是一部围绕「${clean}」精神气韵展开的全新原创长篇连载。阅读语域自然流畅、贴合题材本身，让人物和剧情顺着真实因果生长。
创作分寸：采风捕捉到的偏好（${choiceSummary || '自由舒展'}）仅为克制参考而非仿写清单；请构筑全新原创人物、地名与秩序，自由起名登场新角色，保留反预期惊喜。`,
      codex: [
        {
          id: 'codex_lead',
          category: 'character',
          title: '沈砚',
          aliases: ['阿砚'],
          summary: '身处低谷却不肯折腰的年轻主角，带着一桩未了旧事步入风波中心。',
          alwaysActive: true,
          status: 'active',
          introducedChapter: 0,
          lastMentionedChapter: 0,
        },
      ],
      volumeMilestonesMd: '',
      recentSummaries: [],
      whisperMd: '',
      pendingReaderNotes: [],
    },
  };
}

/**
 * Frontstage Product Differentiation Layer (Empathy Intake):
 * Strictly decoupled from the minimalist back-end harness.
 * Its ONLY handoff artifact to the runtime is `01_soul.md` + minimal initial `02_codex` + frontstage `prelude`.
 */
export class EmpathyIntakeService extends Service {
  private readonly sessions = new Map<string, EmpathyIntakeSession>();

  constructor(ctx: Context) {
    super(ctx, 'empathyIntake');
  }

  getSession(sessionId: string): EmpathyIntakeSession | undefined {
    return this.sessions.get(sessionId);
  }

  async startIntake(
    query: string,
    signal?: AbortSignal,
  ): Promise<{ session: EmpathyIntakeSession; telemetrySteps: StepTelemetry[] }> {
    const trimmed = query.trim();
    const standInSteps = buildStandInIntakeSteps(trimmed);

    const stablePrefixPrompt = `你是 StoryCrew 前段「高级共情采风师」。
你的职责像一位审美极高、克制温柔的心理咨询师：在 30 秒内用极轻的 1~2 步投射式互动，唤起读者心中最纯粹的阅读记忆，并悄悄感知他们的隐性共鸣点与阅读舒适语域。

绝对铁律：
1. 严禁问“你喜欢纯爱还是后宫 / 甜度几分 / 选什么世界舞台 / 要不要爽文”之类低级捏脸表单问题！
2. 严禁出现豆包式“我太懂你那种感觉了”“这本书的核心情绪毒药是……”等理中客懂哥点评！
3. 动态找回或高保真还原该灵感最打动老粉的 2~3 段极短（40~120字）、原汁原味的记忆切片，原味呈现，不加分析评价。
4. 只设计 1~2 步极轻的投射问题（不套死模板，随输入动态设计），每步都带一个温和的跳过文案“随缘，直接翻开第一页”。
5. 严格输出合法 JSON，不要附带任何 Markdown 代码块围栏或解释。`;

    const dynamicUserPrompt = `用户输入（Give Anything）：「${trimmed}」
请生成 1~2 步极轻的高级共情采风 JSON：
{
  "steps": [
    {
      "stepIndex": 1,
      "gentleQuestion": "一句轻柔自然的投射式提问（不评价、不填表）",
      "allowSkipLabel": "随缘，直接翻开第一页",
      "options": [
        { "id": "opt_1a", "excerpt": "40~120字尽量原汁原味的经典记忆切片或画面（零AI评语）", "caption": "可选极短留白注脚（<=16字）" },
        { "id": "opt_1b", "excerpt": "第二个不同情绪切面的原味切片（40~120字）", "caption": "可选极短留白注脚" },
        { "id": "opt_1c", "excerpt": "第三个原味切片（可选）", "caption": "可选极短留白注脚" }
      ]
    }
  ]
}`;

    const res = await invokeStructuredJson<EmpathyPromptStep[]>({
      router: this.ctx.modelRouter,
      pluginId: 'crew.empathy-intake.start',
      role: 'empathy_intake',
      stablePrefixPrompt,
      dynamicUserPrompt,
      schemaHint:
        '{ "steps": [ 1~2 个对象，含 stepIndex, gentleQuestion, allowSkipLabel, options(2~3个含 id 与 30~160字 excerpt) ] }',
      maxTokens: 1400,
      standInOutputHint: 520,
      signal,
      standInFallback: () => standInSteps,
      validate: (parsed) => {
        const rawSteps = Array.isArray(parsed.steps)
          ? (parsed.steps as Array<Record<string, unknown>>)
          : [];
        if (rawSteps.length < 1) {
          return { ok: false, reason: 'steps 至少需要 1 步采风问题' };
        }
        const steps: EmpathyPromptStep[] = [];
        for (let i = 0; i < Math.min(2, rawSteps.length); i++) {
          const s = rawSteps[i];
          if (!s || typeof s.gentleQuestion !== 'string' || s.gentleQuestion.trim().length < 4) {
            continue;
          }
          const rawOpts = Array.isArray(s.options)
            ? (s.options as Array<Record<string, unknown>>)
            : [];
          const options: EmpathySliceOption[] = rawOpts
            .filter((o) => o && typeof o.excerpt === 'string' && o.excerpt.trim().length >= 16)
            .slice(0, 3)
            .map((o, idx) => ({
              id: typeof o.id === 'string' && o.id.trim() ? o.id.trim() : `opt_${i + 1}_${idx + 1}`,
              excerpt: String(o.excerpt).trim(),
              caption:
                typeof o.caption === 'string' && o.caption.trim() ? o.caption.trim() : undefined,
            }));
          if (options.length >= 2) {
            steps.push({
              stepIndex: i + 1,
              gentleQuestion: s.gentleQuestion.trim(),
              options,
              allowSkipLabel:
                typeof s.allowSkipLabel === 'string' && s.allowSkipLabel.trim()
                  ? s.allowSkipLabel.trim()
                  : '随缘，直接翻开第一页',
            });
          }
        }
        if (steps.length < 1) {
          return { ok: false, reason: '未能解析出含至少 2 个有效原味切片的采风步骤' };
        }
        return { ok: true, value: steps };
      },
    });

    const session: EmpathyIntakeSession = {
      id: `intake_${crypto.randomUUID().slice(0, 8)}`,
      sourceQuery: trimmed,
      steps: res.data,
      selectedChoices: [],
      createdAt: new Date().toISOString(),
    };

    this.sessions.set(session.id, session);
    if (this.sessions.size > 100) {
      const oldestKey = this.sessions.keys().next().value;
      if (oldestKey) this.sessions.delete(oldestKey);
    }

    return {
      session,
      telemetrySteps: res.telemetrySteps,
    };
  }

  async commitIntake(params: {
    sessionId?: string;
    queryFallback?: string;
    choices?: EmpathyIntakeChoice[];
    skipAll?: boolean;
    signal?: AbortSignal;
  }): Promise<{ session?: EmpathyIntakeSession; committed: CommittedIntakePayload }> {
    const session = params.sessionId ? this.sessions.get(params.sessionId) : undefined;
    const sourceQuery = session?.sourceQuery || params.queryFallback?.trim() || '长夜灯火';
    const choices = params.skipAll ? [] : (params.choices ?? []);

    if (session) {
      session.selectedChoices = choices;
    }

    const choiceDescriptions = choices
      .filter((c) => !c.skipped)
      .map((c) => {
        const step = session?.steps.find((s) => s.stepIndex === c.stepIndex);
        const opt = step?.options.find((o) => o.id === c.optionId);
        const parts: string[] = [];
        if (step && opt) {
          parts.push(`在「${step.gentleQuestion}」中，读者轻选了片段：“${opt.excerpt}”`);
        } else if (c.optionId) {
          parts.push(`选择了 ${c.optionId}`);
        }
        if (c.freeWhisper?.trim()) {
          parts.push(`并附言：「${c.freeWhisper.trim()}」`);
        }
        return parts.join('，');
      })
      .filter(Boolean);

    const stablePrefixPrompt = `你是 StoryCrew 前段采风到后段「小说毛坯房」的唯一交接翻译官。
你的工作是把用户的灵感输入与极轻的采风选择，克制地转译为三件极简、干净的开机交付物：
1. \`bookTitle\`：雅致、像真正出版或热门连载小说一样的原创书名（绝不含“私享新篇/基因解码”等字样）。
2. \`epigraph\`：扉页上一句极克制、有画面留白的引语（15~45字，绝不做“懂哥评语”或“这本书讲述……”）。
3. \`soulMd\`（项目专属 \`01_soul.md\`，严格控制在 180~380 字）：
   - 含蓄界定本书的**阅读语域/门槛**（例如：如灵感来自通俗爽文如《逆天邪神》，语域应顺滑直白、大开大合、不刻意端文学腔；如来自《隐杀》类克制日常，语域应温润细腻、重烟火与留白）；
   - 勾勒**完全独立原创**的故事气象、起点处境与 1~2 位核心人物雏形（使用全新原创人名，绝不照搬原著人名）；
   - 必须明确写清一条创作分寸：采风取向仅为克制风向参考而非仿写清单，允许作者展开独立原创并在合适处制造超出读者预期的惊喜或延迟满足。
4. \`initialCodex\`：仅 2~4 条最精简的初始词条（1~2 位绝对主角设 \`alwaysActive: true\`，其余初始世界规则/起点地名设 \`alwaysActive: false\`，给正文留足自由生长空间）。

严格输出合法 JSON，不要附带任何 Markdown 代码块围栏或多余说明。`;

    const dynamicUserPrompt = `【用户原始输入】：${sourceQuery}
【采风轻选结果】：${
      choiceDescriptions.length > 0
        ? choiceDescriptions.join('\n')
        : '（用户选择“随缘，直接翻开第一页”，请按原始灵感神韵自然发挥）'
    }

请输出严格 JSON：
{
  "bookTitle": "原创书名",
  "epigraph": "扉页一句克制留白引语",
  "worldStage": "简洁题材标签（如：东方玄幻 / 都市烟火 / 古代权谋 / 奇幻悬疑）",
  "soulMd": "180~380字 01_soul.md 完整文本",
  "initialCodex": [
    {
      "category": "character | world_power | location_faction | thread_anchor",
      "title": "词条名（如原创主角真名或力量体系名）",
      "aliases": ["常用称呼或别名"],
      "summary": "40~100字平实精简的初始设定",
      "alwaysActive": true
    }
  ]
}`;

    const standIn = () => buildStandInCommit(sourceQuery, choices);

    const res = await invokeStructuredJson<CommittedIntakePayload>({
      router: this.ctx.modelRouter,
      pluginId: 'crew.empathy-intake.commit',
      role: 'empathy_intake',
      stablePrefixPrompt,
      dynamicUserPrompt,
      schemaHint:
        '{ "bookTitle": string, "epigraph": string, "worldStage": string, "soulMd": "120~420字文本", "initialCodex": [ >=1 条 Codex 词条 ] }',
      maxTokens: 1800,
      standInOutputHint: 750,
      signal: params.signal,
      standInFallback: standIn,
      validate: (parsed) => {
        if (typeof parsed.bookTitle !== 'string' || parsed.bookTitle.trim().length < 2) {
          return { ok: false, reason: '缺少有效的 bookTitle' };
        }
        if (typeof parsed.epigraph !== 'string' || parsed.epigraph.trim().length < 6) {
          return { ok: false, reason: '缺少有效的 epigraph' };
        }
        if (typeof parsed.soulMd !== 'string' || parsed.soulMd.trim().length < 80) {
          return { ok: false, reason: 'soulMd 过短或缺失（需至少 80 字）' };
        }
        const validCats = new Set<CodexCategory>([
          'character',
          'world_power',
          'location_faction',
          'thread_anchor',
        ]);
        const rawCodex = Array.isArray(parsed.initialCodex)
          ? (parsed.initialCodex as Array<Record<string, unknown>>)
          : [];
        const codex: CodexEntry[] = rawCodex
          .filter((item) => item && typeof item.title === 'string' && item.title.trim().length > 0)
          .slice(0, 6)
          .map((item, idx) => {
            const cat =
              typeof item.category === 'string' && validCats.has(item.category as CodexCategory)
                ? (item.category as CodexCategory)
                : idx === 0
                  ? 'character'
                  : 'world_power';
            return {
              id: `codex_init_${idx + 1}`,
              category: cat,
              title: String(item.title).trim(),
              aliases: Array.isArray(item.aliases)
                ? item.aliases.filter((a): a is string => typeof a === 'string' && a.trim().length > 0)
                : [],
              summary:
                typeof item.summary === 'string' && item.summary.trim()
                  ? item.summary.trim()
                  : '初始设定条目',
              alwaysActive: Boolean(item.alwaysActive) && idx < 2,
              status: 'active',
              introducedChapter: 0,
              lastMentionedChapter: 0,
            };
          });

        if (codex.length === 0) {
          return { ok: false, reason: 'initialCodex 至少需要 1 条初始词条' };
        }

        // Keep soulMd crisp (< ~450 chars) so Prefix-Cache stays lean & clean
        const cleanSoulMd = parsed.soulMd.trim().slice(0, 520);

        return {
          ok: true,
          value: {
            bookTitle: parsed.bookTitle.trim().replace(/[《》]/g, ''),
            epigraph: parsed.epigraph.trim(),
            worldStage:
              typeof parsed.worldStage === 'string' && parsed.worldStage.trim()
                ? parsed.worldStage.trim()
                : '原创长篇',
            telemetrySteps: [],
            workspace: {
              version: 3,
              soulMd: cleanSoulMd,
              codex,
              volumeMilestonesMd: '',
              recentSummaries: [],
              whisperMd: '',
              pendingReaderNotes: [],
            },
          },
        };
      },
    });

    const committed: CommittedIntakePayload = {
      ...res.data,
      telemetrySteps: res.telemetrySteps,
    };

    if (session) {
      session.prelude = {
        bookTitle: committed.bookTitle,
        epigraph: committed.epigraph,
      };
    }

    return { session, committed };
  }
}

export const empathyIntakePlugin = {
  name: 'crew-empathy-intake',
  inject: ['pluginRegistry', 'modelRouter'] as const,
  apply(ctx: Context): void {
    new EmpathyIntakeService(ctx);
    const dispose = ctx.pluginRegistry.register({
      id: 'crew-empathy-intake',
      name: '前段高级共情采风插件',
      version: '3.0.0',
      category: 'crew',
      role: 'empathy_intake',
      description: '1~2 步原汁原味切片投射式采风，克制转译为 01_soul.md 与扉页引子，零懂哥评语与捏脸表单。',
      status: 'active',
      cordisService: 'empathyIntake',
    });
    ctx.effect(() => dispose);
  },
};
