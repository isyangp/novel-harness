import crypto from 'node:crypto';
import { Context, Service } from '@deepseek-ai/cordis';
import type { BookDnaCard, SeedCharacterSpec, StepTelemetry } from '@novel-harness/contracts';
import '@novel-harness/kernel';
import { invokeStructuredJson } from '../utils/llmJson.js';
import type { PrimingAssistantService } from './primingAssistant.js';

declare module '@deepseek-ai/cordis' {
  interface Context {
    dnaDecoder: DnaDecoderService;
    primingAssistant: PrimingAssistantService;
  }
}

function buildKnownBookDna(query: string): BookDnaCard | null {
  const q = query.trim();
  const now = new Date().toISOString();

  if (q.includes('逆天邪神') || q.includes('云澈') || q.includes('火星引力')) {
    return {
      id: `dna_${crypto.randomUUID().slice(0, 8)}`,
      sourceQuery: q,
      bookTitle: '《逆天邪神》风味基因解码',
      emotionalPoison:
        '「极致护短深情 × 命运残酷撕裂」：前脚让你把一颗心捂得滚烫，后脚用苍穹压顶的绝境把珍视之人推向深渊，再逼出主角燃尽血骨、不计代价的疯狂反扑。',
      classicHooks: [
        {
          id: 'h1',
          label: '玄脉残破 · 洞房雪耻',
          type: 'thrill',
          description: '从人人轻贱的废脉赘婿起手，以医毒与天毒珠底牌步步反杀，爽点扎实不悬浮。',
        },
        {
          id: 'h2',
          label: '茉莉别离 · 刻骨意难平',
          type: 'regret',
          description: '嘴硬心软的绝世红颜替主角扛下最致命的劫数，离别戏份直接拉满读者心碎值。',
        },
        {
          id: 'h3',
          label: '沧云崩塌 · 堕魔复仇',
          type: 'thrill',
          description: '被最信任的秩序与强权联手背刺后，彻底撕掉温良伪装，以魔主之姿清算诸天。',
        },
        {
          id: 'h4',
          label: '冷清仙子 · 冰山融雪',
          type: 'regret',
          description: '冰心绝情的冷艳宗门圣女，在一次次生死并肩中为一人破戒动心。',
        },
      ],
      worldRuleSkeleton: [
        '玄道境界层层压制，但上古神物与逆天玄脉赋予越阶搏命的可能',
        '上位星界与下界实力悬殊，因果债必在更宏大的舞台清算',
        '感情线绝不工具人化，每一次分离与重逢都牵动主角心境蜕变',
      ],
      recommendedTweaks: [
        { id: 'save_regret', label: '拯救意难平红颜，改写生离死别', defaultChecked: true },
        { id: 'boost_tension', label: '加浓冷艳女主与主角的情感拉扯', defaultChecked: true },
        { id: 'faster_payoff', label: '跳过憋屈期，开局直接亮第一张底牌', defaultChecked: false },
        { id: 'dark_return', label: '强化主角杀伐果断、绝不原谅的复仇弧光', defaultChecked: true },
      ],
      suggestedCustomization: {
        worldStage: '东方玄幻',
        relationshipTension: '双向奔赴',
        sweetAngstRatio: '刀里找糖意难平',
        mode: 'original_remix',
        presetId: 'xuanhuan_passion',
        tweaks: ['拯救意难平红颜，改写生离死别', '加浓冷艳女主与主角的情感拉扯', '强化主角杀伐果断、绝不原谅的复仇弧光'],
      },
      seedCharacters: [
        {
          id: 'char_lead',
          name: '云栖夜',
          role: 'protagonist',
          archetype: '重情护短、绝境必反扑的残脉少年',
          publicPersona: '流云城人人讥讽的废脉旁支，靠一手偏门医术苟活',
          privateAgenda: '在宗门大选前彻底唤醒体内残缺星毒宝珠，救回被冰封本源的红衣灵影，并查出当年毁自己玄脉的幕后黑手',
          initialOutfit: '墨青旧袍，左手无名指戴一枚暗纹黑戒',
          initialItems: ['星毒古珠（隐于掌心）', '银针囊', '半块婚约玉牌'],
          initialLocation: '流云城 · 冰心阁外雪阶',
          initialSecretTitle: '身怀太古星毒珠与前世医毒记忆',
          initialSecretContent: '云栖夜并非天生废脉，而是星毒珠一直在暗中吞噬他体内剧毒，只差一道极寒灵引即可破茧重铸玄脉。',
          speechStyle: '平日带着几分漫不经心的痞气，触及逆鳞瞬间冷冽如刀',
          initialAffection: 20,
        },
        {
          id: 'char_love',
          name: '楚雪衣',
          role: 'love_interest',
          archetype: '冰心绝情却暗藏柔肠的宗门冷仙',
          publicPersona: '冰云仙宫百年不遇的绝世寒脉圣女',
          privateAgenda: '借退婚试探云栖夜是否真如传闻般不堪，同时寻觅能压制自己寒毒反噬的奇药',
          initialOutfit: '雪白冰蚕广袖裙，眉心一点冰蓝印记',
          initialItems: ['冰魄寒剑', '仙宫密令'],
          initialLocation: '流云城 · 冰心阁正厅',
          initialSecretTitle: '寒毒将在七日内月圆夜彻底反噬',
          initialSecretContent: '楚雪衣表面修为冠绝年轻一代，实则寒髓已侵蚀心脉，连师尊都束手无策，唯有至阳或至毒之物方能中和。',
          speechStyle: '清冷如雪落青石，惜字如金，从不轻易解释',
          initialAffection: 35,
        },
        {
          id: 'char_ally',
          name: '绯璃',
          role: 'wildcard',
          archetype: '毒舌护短、背负星界血海深仇的红衣魂灵',
          publicPersona: '无人可见、栖身于古珠中的红衣少女虚影',
          privateAgenda: '督促云栖夜尽快变强替自己重塑肉身，嘴上嫌弃他弱小，危急关头却总宁可损耗魂力替他兜底',
          initialOutfit: '绯红流火裙裾，赤足悬于星雾之中',
          initialItems: ['星神残印'],
          initialLocation: '云栖夜识海 · 星毒古珠空间',
          initialSecretTitle: '本尊乃上位星界被同族背叛的陨落星神',
          initialSecretContent: '绯璃的魂力最多再撑三次强行出手，但她绝口不提，只冷着脸骂云栖夜太笨。',
          speechStyle: '傲娇毒舌、居高临下，关心全藏在训斥里',
          initialAffection: 68,
        },
        {
          id: 'char_rival',
          name: '萧承霄',
          role: 'antagonist',
          archetype: '出身豪阀、势在必得的宗门少主',
          publicPersona: '苍风宗天骄少主，专程前来迎娶楚雪衣',
          privateAgenda: '当众羞辱废掉云栖夜，顺手夺取楚雪衣的极阴寒脉作为自己破境炉鼎',
          initialOutfit: '银纹苍青锦袍，手持折扇',
          initialItems: ['苍风宗少主印', '噬灵散'],
          initialLocation: '流云城 · 冰心阁正厅客座',
          initialSecretTitle: '三年前买凶毒废云栖夜玄脉的正是他',
          initialSecretContent: '萧承霄早知楚家与云家旧约，当年暗中派人给云栖夜下了绝脉散以绝后患。',
          speechStyle: '表面温文尔雅，眼底尽是高门傲慢与算计',
          initialAffection: -80,
        },
      ],
      createdAt: now,
    };
  }

  if (q.includes('诡秘') || q.includes('克莱恩')) {
    return {
      id: `dna_${crypto.randomUUID().slice(0, 8)}`,
      sourceQuery: q,
      bookTitle: '《诡秘之主》风味基因解码',
      emotionalPoison:
        '「维多利亚雾都悬疑 × 信息差装神弄鬼 × 孤独守护人性」：明面上谨慎抠门如普通侦探，灰雾之上却扮演俯瞰众生的古老神明，用层层错位的信息差把顶级大佬们忽悠得深信不疑。',
      classicHooks: [
        { id: 'g1', label: '灰雾聚会 · 马甲装神', type: 'thrill', description: '主角靠极少真情报 + 高深沉默，让各怀鬼胎的成员自行脑补出惊天布局。' },
        { id: 'g2', label: '扮演守则 · 疯狂代价', type: 'regret', description: '每晋升一阶都逼近失控边缘，力量越强，越要死守人性的锚点。' },
        { id: 'g3', label: '队长牺牲 · 意难平锚点', type: 'regret', description: '平凡小队里最温暖的守夜人，用命挡下宿命降临的那一刻。' },
      ],
      worldRuleSkeleton: [
        '非凡途径有严格序列与扮演守则，越界必遭疯狂污染',
        '真相往往比表象更致命，知道得越多越容易引来注视',
        '信息差就是最致命的武器，秘密本身拥有重量',
      ],
      recommendedTweaks: [
        { id: 'more_gathering', label: '拉满隐秘聚会的马甲信息差爽感', defaultChecked: true },
        { id: 'save_captain', label: '拯救黑夜小队意难平导师', defaultChecked: true },
        { id: 'faster_ritual', label: '加快序列晋升与悬疑破案节奏', defaultChecked: false },
      ],
      suggestedCustomization: {
        worldStage: '西幻奇谈',
        relationshipTension: '群像修罗场',
        sweetAngstRatio: '刀里找糖意难平',
        mode: 'original_remix',
        presetId: 'urban_suspense',
        tweaks: ['拉满隐秘聚会的马甲信息差爽感', '拯救黑夜小队意难平导师'],
      },
      seedCharacters: [
        {
          id: 'char_lead',
          name: '周明渊 / 愚者先生',
          role: 'protagonist',
          archetype: '谨慎机敏、双面扮演的雾都新晋调查员',
          publicPersona: '贝克兰德雾巷里精打细算的见习历史顾问',
          privateAgenda: '查清原身手枪自尽之谜，同时借白雾空间拉拢各路隐秘强者换取高阶配方',
          initialOutfit: '半高丝绸礼帽、双排扣黑呢大衣，怀揣旧银怀表',
          initialItems: ['沾血左轮手枪', '残缺占卜笔记', '银质旧怀表'],
          initialLocation: '雾都 · 铁十字街煤气灯公寓',
          initialSecretTitle: '掌控白雾之上的神秘青铜长桌',
          initialSecretContent: '只要诵念四段尊名并逆走四步，就能拉人进入隔绝一切窥视的神秘白雾空间。',
          speechStyle: '现世里礼貌克制带冷幽默，雾上则简短高深、绝不多说半句露馅',
          initialAffection: 20,
        },
        {
          id: 'char_ally',
          name: '奥黛丽·霍尔顿',
          role: 'love_interest',
          archetype: '表面纯真、实则敏锐果敢的贵族千金',
          publicPersona: '上流舞会最耀眼的金发宝石',
          privateAgenda: '借神秘聚会踏入非凡世界，查清家族庄园地下室传来的低语来源',
          initialOutfit: '象牙白蕾丝礼裙，颈戴蓝宝石吊坠',
          initialItems: ['心理学观察手记', '家族密室钥匙'],
          initialLocation: '雾都 · 皇后区舞会露台',
          initialSecretTitle: '已暗中服下“读心者”魔药',
          initialSecretContent: '她能捕捉他人极微小的情绪波动，正悄悄怀疑家族管家已被神秘教派替换。',
          speechStyle: '优雅灵动，心里戏极丰富且擅长自我脑补',
          initialAffection: 50,
        },
        {
          id: 'char_rival',
          name: '兰尔乌斯',
          role: 'antagonist',
          archetype: '藏身商界诈骗案背后的邪神信徒',
          publicPersona: '卷款潜逃的精明钢铁公司高管',
          privateAgenda: '在满月血祭前完成邪神降临容器仪式，清除一切查到码头仓库的调查员',
          initialOutfit: '暗纹灰西装，佩戴圆框金丝眼镜',
          initialItems: ['猩红仪式匕首', '污染怀表'],
          initialLocation: '雾都 · 码头区迷雾仓库',
          initialSecretTitle: '正准备以全街区生灵开启降临仪式',
          initialSecretContent: '他已被邪神残响寄生，常规子弹难以彻底击杀，唯有用灵性银弹与净化仪式破防。',
          speechStyle: '油滑冷静，谈笑间视人命为数字',
          initialAffection: -75,
        },
      ],
      createdAt: now,
    };
  }

  return null;
}

function buildGenericDynamicDna(query: string): BookDnaCard {
  const cleanTitle = query.trim().replace(/[《》]/g, '') || '暗夜回响';
  const now = new Date().toISOString();
  const isUrban = /豪门|都市|职场|商战|总裁|悬疑|刑侦|赛博/.test(cleanTitle);
  const isAncient = /宫|妃|皇|将|侯|世子|庆余年|甄嬛|长安|大明|权谋/.test(cleanTitle);

  const worldStage = isUrban ? '现代豪门' : isAncient ? '古代权谋' : '东方玄幻';
  const presetId = isUrban
    ? 'urban_suspense'
    : isAncient
      ? 'guyan_tension'
      : 'xuanhuan_passion';

  const characters: SeedCharacterSpec[] = isUrban
    ? [
        {
          id: 'char_lead',
          name: '江屿白',
          role: 'protagonist',
          archetype: '冷静犀利、蛰伏反击的局中破局者',
          publicPersona: '业内公认失势退场的低调顾问',
          privateAgenda: `围绕「${cleanTitle}」核心旧案搜集铁证，在对方最得意时掀翻整张牌桌`,
          initialOutfit: '深蓝羊绒大衣，腕戴旧款机械表',
          initialItems: ['加密存储卡', '旧案剪报'],
          initialLocation: '临江金融中心 · 顶层雨夜酒会',
          initialSecretTitle: '手中握有足以逆转局势的原始证据链',
          initialSecretContent: '主角三年前就留下了备份账本，一直在等幕后黑手主动露面收网。',
          speechStyle: '简短精准，句句点在对方软肋上',
          initialAffection: 20,
        },
        {
          id: 'char_love',
          name: '温栀',
          role: 'love_interest',
          archetype: '看似站在对立面、实则暗度陈仓的宿敌搭档',
          publicPersona: '对手阵营最难缠的首席谈判代表',
          privateAgenda: '在资本围猎中保住底线，同时确认江屿白是否还记得当年未完的约定',
          initialOutfit: '黑丝绒西装裙，手握银质钢笔',
          initialItems: ['内部收购备忘录', '银质钢笔'],
          initialLocation: '临江金融中心 · 顶层露台',
          initialSecretTitle: '暗中替主角拦截了三次致命商业做空',
          initialSecretContent: '她表面奉命狙击，实际上一直在悄悄替主角传递关键时间窗口。',
          speechStyle: '锋利克制，眼神交锋比台词更灼人',
          initialAffection: 55,
        },
        {
          id: 'char_rival',
          name: '周凛川',
          role: 'antagonist',
          archetype: '优雅冷酷的幕后资本操盘手',
          publicPersona: '掌控半城资本脉络的传奇投资人',
          privateAgenda: '彻底抹平旧案痕迹，把主角和温栀同时逼入死角',
          initialOutfit: '定制黑色三件套西装，领带夹镶黑玛瑙',
          initialItems: ['离岸基金指令', '黑玛瑙领带夹'],
          initialLocation: '临江金融中心 · 贵宾包厢',
          initialSecretTitle: '旧案背后真正的受益人与指使者',
          initialSecretContent: '他表面风度翩翩，实则资金链早已紧绷，最怕原始账目曝光。',
          speechStyle: '慢条斯理、居高临下',
          initialAffection: -70,
        },
      ]
    : [
        {
          id: 'char_lead',
          name: '顾晏清',
          role: 'protagonist',
          archetype: '深藏锋芒、重情重义的逆命破局者',
          publicPersona: '人前温和克制的落魄世家子',
          privateAgenda: `沿着「${cleanTitle}」般的宿命困局撕开裂口，在暗流倾覆前护住所爱之人并查清真相`,
          initialOutfit: '玄青暗纹长衫，袖中藏半枚旧玉符',
          initialItems: ['残缺旧玉符', '暗纹短剑'],
          initialLocation: '长宁古阁 · 雨夜回廊',
          initialSecretTitle: '早已看穿局中杀机并埋下反制暗手',
          initialSecretContent: '主角看似陷入孤立无援，实则提前联络了关键旧部并掌握了对方的致命破绽。',
          speechStyle: '克制沉稳，动真格时字字见血',
          initialAffection: 20,
        },
        {
          id: 'char_love',
          name: '沈照雪',
          role: 'love_interest',
          archetype: '冷艳聪慧、身不由己的宿命红颜',
          publicPersona: '名动一方的清冷贵女 / 宗门首席',
          privateAgenda: '在家族与真情之间寻找两全之策，不愿再眼睁睁看主角独自赴险',
          initialOutfit: '月白绣银长裙，发间点一枚霜花簪',
          initialItems: ['霜花银簪', '密信半笺'],
          initialLocation: '长宁古阁 · 二楼雕花栏杆旁',
          initialSecretTitle: '暗中替主角挡下了第一波必杀密令',
          initialSecretContent: '她表面与主角针锋相对，实则刚用自己的筹码换来了今夜三刻钟的生机。',
          speechStyle: '清冷带锋芒，情绪全压在欲言又止的停顿里',
          initialAffection: 58,
        },
        {
          id: 'char_rival',
          name: '谢惊鸿',
          role: 'antagonist',
          archetype: '步步为营、手握权柄的宿敌枭雄',
          publicPersona: '万人敬仰的年轻权贵 / 宗门执掌',
          privateAgenda: '借今夜之局彻底折断主角羽翼，并夺走那枚旧玉符背后的秘密',
          initialOutfit: '紫黑织金锦袍，腰佩寒铁令牌',
          initialItems: ['寒铁密令', '封魂香囊'],
          initialLocation: '长宁古阁 · 正厅主位',
          initialSecretTitle: '多年前亲手策划了主角家族覆灭案',
          initialSecretContent: '他表面惜才拉拢，实则早就布好了天罗地网准备今夜灭口。',
          speechStyle: '笑里藏刀，掌控欲极强',
          initialAffection: -75,
        },
      ];

  return {
    id: `dna_${crypto.randomUUID().slice(0, 8)}`,
    sourceQuery: query,
    bookTitle: `《${cleanTitle}》懂哥式基因解码`,
    emotionalPoison: `「${cleanTitle}」最勾人的核心毒药在于：在看似无解的强弱悬殊与宿命信息差里，主角靠清醒智谋与滚烫执念一步步撕裂伪装、逆风翻盘，让人又虐又爽、停不下翻页的手。`,
    classicHooks: [
      { id: 'd1', label: '明暗错位 · 信息差张力', type: 'thrill', description: '各方人马各怀鬼胎，只有读者与主角一步步拼出骇人真相。' },
      { id: 'd2', label: '意难平节点 · 情绪撕裂', type: 'regret', description: '在最该并肩的时刻遭遇误解与背刺，留下刻骨悬念等待翻案。' },
      { id: 'd3', label: '绝境亮牌 · 高燃反杀', type: 'thrill', description: '隐忍铺垫后的干脆反击，让高高在上的对手当众失态崩盘。' },
    ],
    worldRuleSkeleton: [
      '秩序与暗规并行，资源与权力牢牢掌握在少数高位者手中',
      '每一次情绪反转都伴随筹码易主与秘密揭晓',
      '角色皆有独立私心，不存在工具人式的降智反派',
    ],
    recommendedTweaks: [
      { id: 'save_regret', label: '改写原著意难平，让白月光不再遗憾退场', defaultChecked: true },
      { id: 'boost_tension', label: '拉满主角与宿敌/红颜之间的潜台词拉扯', defaultChecked: true },
      { id: 'fast_slap', label: '开局直接跳过憋屈铺垫，三章内引爆第一次高燃反杀', defaultChecked: false },
    ],
    suggestedCustomization: {
      worldStage,
      relationshipTension: '宿敌拉扯',
      sweetAngstRatio: '先极致委屈再十倍奉还',
      mode: 'original_remix',
      presetId,
      tweaks: ['改写原著意难平，让白月光不再遗憾退场', '拉满主角与宿敌/红颜之间的潜台词拉扯'],
    },
    seedCharacters: characters,
    createdAt: now,
  };
}

export class DnaDecoderService extends Service {
  constructor(ctx: Context) {
    super(ctx, 'dnaDecoder');
  }

  async decode(
    query: string,
    options?: { userReferenceTexts?: string[]; signal?: AbortSignal },
  ): Promise<{ dnaCard: BookDnaCard; telemetry: StepTelemetry; telemetrySteps?: StepTelemetry[] }> {
    const fallback = buildKnownBookDna(query) ?? buildGenericDynamicDna(query);

    const stablePrefixPrompt = `你是 StoryCrew × Novel Harness 剧组的「书魂策划师（后台建组核心）」。
你的任务是读取用户输入的任意书名、作者、角色或桥段（Give Anything），在后台建构这部私享新篇的基础剧组阵容、世界骨架与故事方向。
注意：
1. 本步输出仅用于剧组内部建组（前台读者不会直接看到这些分析词）。
2. 如采用 original_remix 模式，必须“保留神韵、情绪体温、人物品格与硬核战力压迫感，重组全新的原创人名与舞台”，严禁直接照抄原著角色名。
3. 种子角色（3~4位）不能是千篇一律的“清冷克制端架子”，必须自带品格反差、真实烟火气与明确利益/命运纠葛。
4. 必须严格输出合法 JSON（不要 Markdown 围栏或多余说明）。`;

    const dynamicUserPrompt = `用户输入（Give Anything）：「${query}」
请输出严格 JSON：
{
  "bookTitle": "简洁书名（如：星陨长夜）",
  "emotionalPoison": "后台内部记录的一句话核心情绪母题（不直接给前台看）",
  "classicHooks": [
    { "id": "h1", "label": "核心看点/情绪锚点1", "type": "thrill" | "regret", "description": "简明说明" },
    { "id": "h2", "label": "核心看点/情绪锚点2", "type": "thrill" | "regret", "description": "简明说明" }
  ],
  "worldRuleSkeleton": ["世界与力量/规则硬约束1", "硬代价规则2", "势力压迫规则3"],
  "recommendedTweaks": [
    { "id": "t1", "label": "给读者的极轻口味微调1", "defaultChecked": true },
    { "id": "t2", "label": "给读者的极轻口味微调2", "defaultChecked": false }
  ],
  "suggestedCustomization": {
    "worldStage": "东方玄幻 | 古代权谋 | 现代豪门 | 都市异能 | 西幻奇谈",
    "relationshipTension": "双向奔赴 | 宿敌拉扯 | 师徒/伴生羁绊 | 群像修罗场",
    "sweetAngstRatio": "刀里找糖意难平 | 温情烟火克制刀 | 先抑后扬热血破局",
    "mode": "original_remix",
    "presetId": "xuanhuan_passion | guyan_tension | urban_suspense",
    "tweaks": ["..."]
  },
  "seedCharacters": [
    {
      "id": "char_lead",
      "name": "原创主角名",
      "role": "protagonist",
      "archetype": "立体人物定位",
      "publicPersona": "外人眼中的模样",
      "privateAgenda": "当下最紧迫的私密目标",
      "initialOutfit": "具体衣着",
      "initialItems": ["随身关键小物1", "小物2"],
      "initialLocation": "开篇具体地点",
      "initialSecretTitle": "核心秘密短标题",
      "initialSecretContent": "秘密具体内容",
      "speechStyle": "口语与说话质感",
      "initialAffection": 20
    },
    { "id": "char_bond", "role": "love_interest" | "wildcard", "...": "核心羁绊角色" },
    { "id": "char_rival", "role": "antagonist", "...": "压迫感对手/上位者" }
  ]
}`;

    const result = await invokeStructuredJson<BookDnaCard>({
      router: this.ctx.modelRouter,
      pluginId: 'crew.dna-decoder',
      role: 'dna_decoder',
      stablePrefixPrompt,
      dynamicUserPrompt,
      schemaHint:
        '必须包含 bookTitle(string), emotionalPoison(string), worldRuleSkeleton(string[]), seedCharacters(>=2个完整角色，含 id/name/role/archetype/privateAgenda/initialLocation/initialSecretTitle/initialSecretContent/speechStyle)',
      maxTokens: 2600,
      standInOutputHint: 900,
      signal: options?.signal,
      standInFallback: () => fallback,
      validate: (parsed) => {
        if (typeof parsed.bookTitle !== 'string' || parsed.bookTitle.trim().length < 2) {
          return { ok: false, reason: '缺少有效的 bookTitle' };
        }
        if (typeof parsed.emotionalPoison !== 'string' || parsed.emotionalPoison.trim().length < 6) {
          return { ok: false, reason: '缺少有效的 emotionalPoison' };
        }
        if (!Array.isArray(parsed.seedCharacters) || parsed.seedCharacters.length < 2) {
          return { ok: false, reason: 'seedCharacters 必须至少包含 2 个完整角色' };
        }

        const validChars: SeedCharacterSpec[] = [];
        const validRoles = new Set(['protagonist', 'love_interest', 'antagonist', 'ally', 'wildcard']);
        for (let i = 0; i < parsed.seedCharacters.length; i++) {
          const raw = parsed.seedCharacters[i] as Record<string, unknown>;
          if (!raw || typeof raw.name !== 'string' || raw.name.trim().length === 0) continue;
          const role =
            typeof raw.role === 'string' && validRoles.has(raw.role)
              ? (raw.role as SeedCharacterSpec['role'])
              : i === 0
                ? 'protagonist'
                : i === 1
                  ? 'love_interest'
                  : 'antagonist';
          validChars.push({
            id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : `char_${i + 1}`,
            name: raw.name.trim(),
            role,
            archetype: typeof raw.archetype === 'string' ? raw.archetype.trim() : '立体角色',
            publicPersona:
              typeof raw.publicPersona === 'string' ? raw.publicPersona.trim() : '行事低调',
            privateAgenda:
              typeof raw.privateAgenda === 'string' ? raw.privateAgenda.trim() : '守住底线并破局',
            initialOutfit:
              typeof raw.initialOutfit === 'string' ? raw.initialOutfit.trim() : '寻常便服',
            initialItems: Array.isArray(raw.initialItems)
              ? raw.initialItems.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
              : ['随身旧物'],
            initialLocation:
              typeof raw.initialLocation === 'string' ? raw.initialLocation.trim() : '城南旧街',
            initialSecretTitle:
              typeof raw.initialSecretTitle === 'string' ? raw.initialSecretTitle.trim() : '未言明的旧秘',
            initialSecretContent:
              typeof raw.initialSecretContent === 'string'
                ? raw.initialSecretContent.trim()
                : '一段牵动命运的隐秘往事',
            speechStyle:
              typeof raw.speechStyle === 'string' ? raw.speechStyle.trim() : '自然口语，克制直接',
            initialAffection: typeof raw.initialAffection === 'number' ? raw.initialAffection : 20,
          });
        }

        if (validChars.length < 2) {
          return { ok: false, reason: '解析后有效角色不足 2 人' };
        }

        const rawCust = (parsed.suggestedCustomization ?? {}) as Record<string, unknown>;
        const presetId =
          rawCust.presetId === 'xuanhuan_passion' ||
          rawCust.presetId === 'guyan_tension' ||
          rawCust.presetId === 'urban_suspense'
            ? rawCust.presetId
            : fallback.suggestedCustomization.presetId;

        const tweaks = Array.isArray(parsed.recommendedTweaks)
          ? (parsed.recommendedTweaks as Array<Record<string, unknown>>)
              .filter((t) => t && typeof t.label === 'string' && t.label.trim().length > 0)
              .map((t, idx) => ({
                id: typeof t.id === 'string' ? t.id : `tw_${idx + 1}`,
                label: String(t.label).trim(),
                defaultChecked: Boolean(t.defaultChecked),
              }))
          : fallback.recommendedTweaks;

        const hooks = Array.isArray(parsed.classicHooks)
          ? (parsed.classicHooks as Array<Record<string, unknown>>)
              .filter((h) => h && typeof h.label === 'string')
              .map((h, idx) => ({
                id: typeof h.id === 'string' ? h.id : `h_${idx + 1}`,
                label: String(h.label).trim(),
                type: (h.type === 'regret' ? 'regret' : 'thrill') as 'thrill' | 'regret',
                description: typeof h.description === 'string' ? h.description.trim() : '',
              }))
          : fallback.classicHooks;

        const worldRuleSkeleton = Array.isArray(parsed.worldRuleSkeleton)
          ? parsed.worldRuleSkeleton.filter(
              (x): x is string => typeof x === 'string' && x.trim().length > 2,
            )
          : fallback.worldRuleSkeleton;

        return {
          ok: true,
          value: {
            id: `dna_${crypto.randomUUID().slice(0, 8)}`,
            sourceQuery: query,
            bookTitle: parsed.bookTitle.trim(),
            emotionalPoison: parsed.emotionalPoison.trim(),
            classicHooks: hooks.length > 0 ? hooks : fallback.classicHooks,
            worldRuleSkeleton:
              worldRuleSkeleton.length > 0 ? worldRuleSkeleton : fallback.worldRuleSkeleton,
            recommendedTweaks: tweaks.length > 0 ? tweaks : fallback.recommendedTweaks,
            suggestedCustomization: {
              worldStage:
                typeof rawCust.worldStage === 'string'
                  ? rawCust.worldStage
                  : fallback.suggestedCustomization.worldStage,
              relationshipTension:
                typeof rawCust.relationshipTension === 'string'
                  ? rawCust.relationshipTension
                  : fallback.suggestedCustomization.relationshipTension,
              sweetAngstRatio:
                typeof rawCust.sweetAngstRatio === 'string'
                  ? rawCust.sweetAngstRatio
                  : fallback.suggestedCustomization.sweetAngstRatio,
              mode:
                rawCust.mode === 'parallel_fanfic' ? 'parallel_fanfic' : 'original_remix',
              presetId,
              tweaks: Array.isArray(rawCust.tweaks)
                ? rawCust.tweaks.filter((x): x is string => typeof x === 'string')
                : tweaks.filter((t) => t.defaultChecked).map((t) => t.label),
            },
            seedCharacters: validChars,
            createdAt: new Date().toISOString(),
          },
        };
      },
    });

    let dnaCard = result.data;
    const allTelemetry = [...result.telemetrySteps];

    // v2.0: Collaborate with PrimingAssistant (备戏策划 / 导演助理) to dynamically prepare
    // frontstage ReaderPrelude + backstage InternalStoryBible (primingExcerpts) + CharacterSoulProfiles!
    if (this.ctx.primingAssistant) {
      const dossier = await this.ctx.primingAssistant.prepareStoryDossier({
        dnaCard,
        userReferenceTexts: options?.userReferenceTexts,
        signal: options?.signal,
      });
      dnaCard = {
        ...dnaCard,
        prelude: dossier.prelude,
        internalStoryBible: dossier.internalStoryBible,
        seedCharacters: dossier.enrichedCharacters,
      };
      allTelemetry.push(...dossier.telemetrySteps);
    }

    return {
      dnaCard,
      telemetry: allTelemetry[0] ?? result.telemetrySteps[0],
      telemetrySteps: allTelemetry,
    };
  }
}

export const dnaDecoderPlugin = {
  name: 'crew-dna-decoder',
  inject: ['pluginRegistry', 'modelRouter', 'primingAssistant'] as const,
  apply(ctx: Context): void {
    new DnaDecoderService(ctx);
    const dispose = ctx.pluginRegistry.register({
      id: 'crew-dna-decoder',
      name: '书魂策划插件',
      version: '2.0.0',
      category: 'crew',
      role: 'dna_decoder',
      description: '解析用户 Give Anything 输入，协同备戏助理产出前台极简书魂引子与后台剧组全息建组档案。',
      status: 'active',
      cordisService: 'dnaDecoder',
    });
    ctx.effect(() => dispose);
  },
};
