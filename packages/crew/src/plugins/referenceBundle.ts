import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ReferenceBundle, ReferenceBundleItem } from '@novel-harness/contracts';

/**
 * Standardized provenance-isolated item kinds for `ReferenceBundle.items` (the SOLE source representation).
 * Consumers MUST distinguish:
 * - Real prose materials (`user_excerpt`, `licensed_excerpt`, `public_domain_excerpt`)
 * - Real bibliographic disambiguation metadata (`catalog_meta`, NEVER novel prose)
 * - Optional synthetic/original calibration (`original_calibration`, NEVER real published text)
 */
export const REFERENCE_ITEM_KINDS = {
  /** 读者亲自提供并确认有权使用的参考原文（真实材料 · 最高保真，采集时不默默截断） */
  USER_EXCERPT: 'user_excerpt',
  /** 来自本地授权语料目录的合规正文选段（真实材料 · 采集时不默默截断） */
  LICENSED_EXCERPT: 'licensed_excerpt',
  /** 来自可核实公版文学作品的原文选段（真实材料 · 维基文库核验） */
  PUBLIC_DOMAIN_EXCERPT: 'public_domain_excerpt',
  /** 可核实公开书目/百科消歧信息（真实元数据 · 仅供身份/题材消歧，严禁当作小说正文仿写） */
  CATALOG_META: 'catalog_meta',
  /** 显式标注的非原著原创试音样本（可选合成试音 · 绝非真实原著原文） */
  ORIGINAL_CALIBRATION: 'original_calibration',
} as const;

export type ReferenceItemKind =
  (typeof REFERENCE_ITEM_KINDS)[keyof typeof REFERENCE_ITEM_KINDS];

export type ProseRegister =
  | 'classical_wenyan'
  | 'classical_vernacular'
  | 'modern_vernacular';

export interface PublicDomainExcerptRecord {
  id: string;
  workTitle: string;
  chapterOrSection: string;
  author: string;
  authorDeathYear: number;
  era: string;
  register: ProseRegister;
  directAliases: string[];
  genreTags: string[];
  moodTags: string[];
  wikisourceUrl: string;
  text: string;
}

export interface LocalLicensedRecord {
  id?: string;
  title: string;
  author?: string;
  workTitle?: string;
  license: string;
  source?: string;
  register?: ProseRegister;
  tags?: string[];
  text: string;
}

export interface OriginalCalibrationInput {
  title?: string;
  purpose?: 'dialogue_rhythm' | 'conflict_pacing' | 'atmosphere' | string;
  text: string;
  origin?: string;
}

export interface ModernCalibrationProfile {
  id: string;
  routeLabel: string;
  purpose: 'dialogue_rhythm' | 'conflict_pacing' | 'atmosphere';
  genreTags: string[];
  moodTags: string[];
  text: string;
}

export interface BuildReferenceBundleOptions {
  /** 是否允许在线查书（Wikipedia / Wikidata / Open Library 公开 API）；测试环境未注入 fetch 时默认关闭 */
  enableOnlineLookup?: boolean;
  /** 整批在线查书的共享超时毫秒数（默认 2000ms） */
  onlineTimeoutMs?: number;
  /** 可注入的 fetch 实现（用于单测或自定义代理） */
  fetchImpl?: typeof fetch;
  /** 本地授权语料目录路径（默认读 NOVEL_HARNESS_LICENSED_CORPUS_DIR 或 <repo>/data/licensed-corpus） */
  localCorpusDir?: string;
  /** 是否跳过默认路径下的本地授权目录扫描 */
  disableLocalCorpus?: boolean;
  /** 可选显式上限：默认不传，采集期绝不默默截断读者自带原文（交由写作期按预算选段） */
  maxUserExcerptChars?: number;
  /** 可选显式上限：默认不传，采集期绝不默默截断本地授权选段（交由写作期按预算选段） */
  maxLicensedExcerptChars?: number;
  /** 最多返回的本地授权选段条数（默认 2） */
  maxLicensedItems?: number;
  /** 最多返回的公版正文选段条数（默认 2） */
  maxPublicDomainItems?: number;
  /** 最多返回的书目消歧条数（默认 2） */
  maxCatalogMetaItems?: number;
  /** 同一采风输入重建时沿用已完成的书目查询（含空结果）。 */
  previousBundle?: ReferenceBundle;
  /**
   * 无匹配真实正文选段时，是否允许为明确命中的现代大类题材附带 1 条显式标注的可选原创试音样本。
   * 默认开启（可通过 NOVEL_HARNESS_ORIGINAL_CALIBRATION=false 或传 false 关闭以做纯真实材料对照）。
   */
  enableOriginalCalibrationFallback?: boolean;
  /** 可选：调用方显式提供的原创试音样本（将被强制打上非原著标识） */
  originalCalibration?: OriginalCalibrationInput;
  /** 可选：调用方提供的动态原创试音回调（例如由上游模型按需生成，失败时可靠降级） */
  generateOriginalCalibration?: (context: {
    seed: string;
    catalogMeta: ReferenceBundleItem[];
    realProseItems: ReferenceBundleItem[];
  }) => Promise<OriginalCalibrationInput | null | undefined>;
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_LICENSED_CORPUS_DIR = path.resolve(
  __dirname,
  '../../../../data/licensed-corpus',
);

const DEFAULT_ONLINE_TIMEOUT_MS = 2000;
const USER_AGENT = 'NovelHarness/3.5 (https://github.com/isyangp/novel-harness; local reading assistant)';

/**
 * Curated, verbatim-verified Chinese public-domain prose anthology.
 * Every author listed below passed away on or before 1945 (> 70 years ago),
 * ensuring indisputable public-domain status with zero translator copyright.
 * Texts are verbatim excerpts cross-checked against zh.wikisource.org.
 */
export const PUBLIC_DOMAIN_EXCERPTS: readonly PublicDomainExcerptRecord[] = [
  {
    id: 'pd_shuihu_ch10_linchong',
    workTitle: '水浒传',
    chapterOrSection: '第十回·林教头风雪山神庙',
    author: '施耐庵',
    authorDeathYear: 1370,
    era: '明初',
    register: 'classical_vernacular',
    directAliases: ['水浒', '林冲', '林教头', '风雪山神庙', '草料场', '陆虞候', '施耐庵'],
    genreTags: ['古典江湖', '武侠', '草莽', '江湖', '古风', '侠客', '恩怨', '复仇'],
    moodTags: ['风雪', '逼压', '隐忍', '肃杀', '暴起', '清算', '雪夜', '破局'],
    wikisourceUrl: 'https://zh.wikisource.org/wiki/水滸傳/第010回',
    text: '只说林冲就床上放了包裹被卧，就坐下生些焰火起来。屋边有一堆柴炭，拿几块来生在地炉里。仰面看那草屋时，四下里崩坏了，又被朔风吹撼，摇振得动。林冲道：“这屋如何过得一冬？待雪晴了，去城中唤个泥水匠来修理。”\n\n向了一回火，觉得身上寒冷，寻思：“却才老军所说二里路外有那市井，何不去沽些酒来吃？”便去包裹里取些碎银子，把花枪挑了酒葫芦，将火炭盖了，取毡笠子戴上，拿了钥匙出来，把草厅门拽上；出到大门首，把两扇草场门反拽上锁了，带了钥匙，信步投东。\n\n正吃时，只听得外面必必剥剥地爆响。林冲跳起身来，就壁缝里看时，只见草料场里火起，刮刮杂杂烧着。',
  },
  {
    id: 'pd_sanguo_ch21_zhujiu',
    workTitle: '三国演义',
    chapterOrSection: '第二十一回·曹操煮酒论英雄',
    author: '罗贯中',
    authorDeathYear: 1400,
    era: '元末明初',
    register: 'classical_vernacular',
    directAliases: ['三国', '三国演义', '曹操', '刘备', '玄德', '煮酒论英雄', '罗贯中'],
    genreTags: ['历史权谋', '权谋', '乱世', '朝堂', '争霸', '群雄', '古代', '谋略'],
    moodTags: ['试探', '藏锋', '惊雷', '交锋', '机变', '大局', '隐忍'],
    wikisourceUrl: 'https://zh.wikisource.org/wiki/三國演義/第021回',
    text: '操曰：“夫英雄者，胸怀大志，腹有良谋；有包藏宇宙之机，吞吐天地之志者也。”\n玄德曰：“谁能当之？”\n操以手指玄德，后自指曰：“今天下英雄，惟使君与操耳。”\n\n玄德闻言，吃了一惊，手中所执匙箸，不觉落于地下。时正值天雨将至，雷声大作。玄德乃从容俯首拾箸曰：“一震之威，乃至于此。”\n操笑曰：“丈夫亦畏雷乎？”\n玄德曰：“圣人迅雷风烈必变，良有以也。”',
  },
  {
    id: 'pd_xiyou_ch07_dasheng',
    workTitle: '西游记',
    chapterOrSection: '第七回·八卦炉中逃大圣',
    author: '吴承恩',
    authorDeathYear: 1582,
    era: '明',
    register: 'classical_vernacular',
    directAliases: ['西游', '西游记', '孙悟空', '齐天大圣', '猴王', '大闹天宫', '吴承恩'],
    genreTags: ['古典神魔', '神魔', '神话', '仙侠', '降妖', '古典奇幻', '天宫', '斗法'],
    moodTags: ['桀骜', '破界', '大开大合', '横扫', '反叛', '痛快'],
    wikisourceUrl: 'https://zh.wikisource.org/wiki/西遊記/第007回',
    text: '这一番，那猴王不分上下，使铁棒东打西敌，更无一神可挡，只打到通明殿里，灵霄殿外。幸有佑圣真君的佐使王灵官执殿，他看大圣纵横，掣金鞭近前挡住道：“泼猴何往！”',
  },
  {
    id: 'pd_honglou_ch03_chujian',
    workTitle: '红楼梦',
    chapterOrSection: '第三回·林黛玉抛父进京都',
    author: '曹雪芹',
    authorDeathYear: 1763,
    era: '清',
    register: 'classical_vernacular',
    directAliases: ['红楼', '红楼梦', '林黛玉', '黛玉', '贾宝玉', '宝玉', '贾府', '曹雪芹'],
    genreTags: ['世家日常', '世家', '宅门', '古言', '古代言情', '群像', '古风日常', '大家族'],
    moodTags: ['细腻', '初见', '宿命', '余韵', '柔婉', '人情', '工笔'],
    wikisourceUrl: 'https://zh.wikisource.org/wiki/紅樓夢/第003回',
    text: '宝玉早已看见了一个袅袅婷婷的女儿，便料定是林姑妈之女，忙来见礼。归了坐细看时，真是与众各别。只见：\n\n两弯似蹙非蹙笼烟眉，一双似喜非喜含情目。态生两靥之愁，娇袭一身之病。泪光点点，娇喘微微。闲静似娇花照水，行动如弱柳扶风。心较比干多一窍，病如西子胜三分。\n\n宝玉看罢，笑道：“这个妹妹我曾见过的。”\n贾母笑道：“又胡说了，你何曾见过？”\n宝玉笑道：“虽没见过，却看着面善，心里倒像是远别重逢的一般。”\n贾母笑道：“好，好！这么更相和睦了。”',
  },
  {
    id: 'pd_liaozhai_huapi',
    workTitle: '聊斋志异',
    chapterOrSection: '卷一·画皮',
    author: '蒲松龄',
    authorDeathYear: 1715,
    era: '清',
    register: 'classical_wenyan',
    directAliases: ['聊斋', '聊斋志异', '画皮', '蒲松龄'],
    genreTags: ['志怪', '中式志怪', '诡谈', '狐妖', '鬼怪', '奇谭', '文言小说', '聊斋风'],
    moodTags: ['诡谲', '幽微', '寒意', '异闻', '古宅', '暗影'],
    wikisourceUrl: 'https://zh.wikisource.org/wiki/聊齋誌異/第01卷/畫皮',
    text: '太原王生，早行，遇一女郎，抱襆独奔，甚艰于步。急走趁之，乃二八姝丽，心相爱乐。问：“何夙夜踽踽独行？”女曰：“行道之人，不能解愁忧，何劳相问。”生曰：“卿何愁忧？或可效力，不辞也。”女黯然曰：“父母贪赂，鬻妾朱门。嫡妒甚，朝詈而夕楚辱之，所弗堪也，将远遁耳。”问：“何之？”曰：“在亡之人，乌有定所。”生言：“敝庐不远，即烦枉顾。”女喜，从之。生代携襆物，导与同归。女顾室无人，问：“君何无家口？”答云：“斋耳。”女曰：“此所良佳。如怜妾而活之，须秘密，勿泄。”生诺之。乃与寝合。使匿密室，过数日而人不知也。',
  },
  {
    id: 'pd_laocan_ch02_tingshu',
    workTitle: '老残游记',
    chapterOrSection: '第二回·明湖湖边美人绝调',
    author: '刘鹗',
    authorDeathYear: 1909,
    era: '清末',
    register: 'classical_vernacular',
    directAliases: ['老残游记', '明湖居听书', '王小玉', '白妞', '刘鹗'],
    genreTags: ['晚清白话', '市井风物', '游记', '江湖见闻', '古风市井', '戏曲说书'],
    moodTags: ['感官', '白描', '控场', '传神', '热闹转静', '气韵'],
    wikisourceUrl: 'https://zh.wikisource.org/wiki/老殘遊記/第02回',
    text: '正在热闹哄哄的时节，只见那后台里，又出来了一位姑娘，年纪约十八九岁，装束与前一个毫无分别。瓜子脸儿，白净面皮，相貌不过中人以上之姿，只觉得秀而不媚，清而不寒。半低著头出来，立在半桌后面，把梨花简了当了几声。煞是奇怪，只是两片顽铁，到他手里，便有了五音十二律似的。又将鼓捶子轻轻的点了两下，方抬起头来，向台下一盼。那双眼睛，如秋水，如寒星，如宝珠，如白水银里头养著两丸黑水银，左右一顾一看，连那坐在远远墙角子里的人，都觉得王小玉看见我了，那坐得近的更不必说。就这一眼，满园子里便鸦雀无声，比皇帝出来还要静得很呢，连一根针跌在地下都听得见响！\n\n王小玉便启朱唇，发皓齿，唱了几句书儿。',
  },
  {
    id: 'pd_luxun_kongyiji',
    workTitle: '呐喊',
    chapterOrSection: '孔乙己',
    author: '鲁迅',
    authorDeathYear: 1936,
    era: '民国初年（1919）',
    register: 'modern_vernacular',
    directAliases: ['鲁迅', '孔乙己', '呐喊', '咸亨酒店', '鲁镇'],
    genreTags: ['民国', '市井世态', '冷峻白描', '现实主义', '乡土市井', '讽刺'],
    moodTags: ['冷峻', '克制', '微凉', '世态', '烟火', '短句'],
    wikisourceUrl: 'https://zh.wikisource.org/wiki/孔乙己',
    text: '鲁镇的酒店的格局，是和别处不同的：都是当街一个曲尺形的大柜台，柜里面豫备着热水，可以随时温酒。做工的人，傍午傍晚散了工，每每花四文铜钱，买一碗酒——这是二十多年前的事，现在每碗要涨到十文，——靠柜外站着，热热的喝了休息；倘肯多花一文，便可以买一碟盐煮笋，或者茴香豆，做下酒物了，如果出到了十几文，那就能买一样荤菜，但这些顾客，多是短衣帮，大抵没有这样阔绰。只有穿长衫的，才踱进店面隔壁的房子里，要酒要菜，慢慢地坐喝。',
  },
  {
    id: 'pd_luxun_guxiang',
    workTitle: '呐喊',
    chapterOrSection: '故乡',
    author: '鲁迅',
    authorDeathYear: 1936,
    era: '民国初年（1921）',
    register: 'modern_vernacular',
    directAliases: ['故乡', '闰土', '鲁迅', '呐喊'],
    genreTags: ['民国', '归乡', '怀旧文学', '乡土', '第一人称独白', '现实主义'],
    moodTags: ['深冬', '萧索', '悲凉', '克制', '苍黄', '寂寞', '余味'],
    wikisourceUrl: 'https://zh.wikisource.org/wiki/故鄉_(魯迅)',
    text: '我冒了严寒，回到相隔二千余里，别了二十余年的故乡去。\n\n时候既然是深冬；渐近故乡时，天气又阴晦了，冷风吹进船舱中，呜呜的响，从篷隙向外一望，苍黄的天底下，远近横着几个萧索的荒村，没有一些活气。我的心禁不住悲凉起来了。\n\n阿！这不是我二十年来时时记得的故乡？',
  },
  {
    id: 'pd_yudafu_gududeqiu',
    workTitle: '故都的秋',
    chapterOrSection: '全篇节选',
    author: '郁达夫',
    authorDeathYear: 1945,
    era: '民国（1934）',
    register: 'modern_vernacular',
    directAliases: ['故都的秋', '郁达夫', '北平的秋'],
    genreTags: ['民国散文', '抒情散文', '北平日常', '都市秋意', '文艺独白', '怀旧散文'],
    moodTags: ['清静', '悲凉', '秋意', '秋雨', '浓茶', '留白', '静谧', '微凉'],
    wikisourceUrl: 'https://zh.wikisource.org/wiki/故都的秋',
    text: '秋天，无论在什么地方的秋天，总是好的；可是啊，北国的秋，却特别地来得清，来得静，来得悲凉。我的不远千里，要从杭州赶上青岛，更要从青岛赶上北平来的理由，也不过想饱尝一尝这“秋”，这故都的秋味。\n\n不逢北国之秋，已将近十余年了。在南方每年到了秋天，总要想起陶然亭的芦花，钓鱼台的柳影，西山的虫唱，玉泉的夜月，潭柘寺的钟声。在北平即使不出门去吧，就是在皇城人海之中，租人家一椽破屋来住着，早晨起来，泡一碗浓茶，向院子一坐，你也能看得到很高很高的碧绿的天色，听得到青天下驯鸽的飞声。从槐树叶底，朝东细数着一丝一丝漏下来的日光，或在破壁腰中，静对着像喇叭似的牵牛花的蓝朵，自然而然地也能够感觉到十分的秋意。',
  },
  {
    id: 'pd_xiaohong_hulanhe',
    workTitle: '呼兰河传',
    chapterOrSection: '第一章·严冬小城',
    author: '萧红',
    authorDeathYear: 1942,
    era: '民国（1940）',
    register: 'modern_vernacular',
    directAliases: ['呼兰河传', '萧红', '呼兰河'],
    genreTags: ['民国', '小城日常', '乡土慢热', '白话小说', '东北小城', '生活流'],
    moodTags: ['严冬', '慢热', '烟火', '清透', '朴素', '孤独', '日常'],
    wikisourceUrl: 'https://zh.wikisource.org/wiki/呼蘭河傳/第一章',
    text: '严冬一封锁了大地的时候，则大地满地裂着口。从南到北，从东到西，几尺长的，一丈长的，还有好几丈长的，它们毫无方向的，便随时随地，只要严冬一到，大地就裂开口了。\n\n严寒把大地冻裂了。\n\n年老的人，一进屋用扫帚扫着胡子上的冰溜，一面说：“今天好冷啊！地冻裂了。”\n\n赶车的车夫，顶着三星，绕着大鞭子走了六七十里，天刚一曚亮，进了大店，第一句话就向客栈掌柜的说：“好厉害的天啊！小刀子一样。”\n\n等进了栈房，摘下狗皮帽子来，抽一袋烟之后，伸手去拿热馒头时看到，那伸出来的手在手背上有无数的裂口。\n\n人的手被冻裂了。',
  },
];

/**
 * Broad, non-work-specific modern craft calibration studies.
 * STRICTLY separate from real materials (`kind: 'original_calibration'`), NEVER referencing
 * or hardcoding any specific copyrighted modern book, author, character, or plot.
 * Used ONLY when no real prose excerpt matched and broad modern genre cues are clearly confirmed.
 */
export const BUILTIN_MODERN_CALIBRATION_PROFILES: readonly ModernCalibrationProfile[] = [
  {
    id: 'modern_urban_restraint',
    routeLabel: '现代都市 · 克制日常与情绪留白',
    purpose: 'atmosphere',
    genreTags: ['现代都市', '都市小说', '都市', '都市日常', '青春小说', '当代文学', '成长小说', '现代言情', '城市生活'],
    moodTags: ['雨夜', '留白', '克制', '烟火', '孤独', '怀旧', '慢热', '日常', '微凉'],
    text: '晚高峰刚退下去，路口那家修鞋摊已经收了帆布棚，只留水泥地上两道深色水渍。我提着两盒降价的冷便当拐进旧楼道，三楼感应灯坏了半个月，踩到第四级台阶才慢吞吞亮起一点发黄的光。钥匙插进锁孔时，屋里先传出烧水壶跳闸的轻响——很寻常的一声，却让人忽然把刚才在地铁里攥了一路的坏消息放慢了半拍。桌角还摊着上周没写完的搬家清单，笔帽没盖严，在白纸边洇出一小块蓝黑。谁也没开口提明天要不要续租，只是把塑料袋里的筷子拆开，各自先喝了半口温水。',
  },
  {
    id: 'modern_xuanhuan_momentum',
    routeLabel: '现代东方玄幻 · 压迫与快意破局节奏',
    purpose: 'conflict_pacing',
    genreTags: ['东方玄幻', '玄幻小说', '玄幻', '修真', '高武', '网络玄幻', '异界大陆', '热血玄幻', '奇幻', '武侠', 'fantasy'],
    moodTags: ['突破', '境界', '压迫', '反杀', '热血', '大开大合', '清算', '逆袭', '护短'],
    text: '演武台青石板被灵压碾出蛛网般的细纹，四周看客早退到了三丈开外。执事站在高阶上连剑都没拔，只凭一缕凝实的威压便压得人膝骨作响，笑声里带着懒得动手的轻慢：“三息之内交出牌子滚下台，饶你筋脉不断。”他没回嘴，抬手抹去唇角血线，把那股死死憋在丹田深处的滚烫灵火一口气撞向瓶颈。轰的一声闷响，堵了整整两年的气海壁垒当场炸开，狂风卷着碎石反扑上高阶——刚才还高高在上的笑意瞬间僵住。他提步踏前，声音不高，却震得满场鸦雀无声：“刚才那三息，换我替你数。”',
  },
  {
    id: 'modern_scifi_cold',
    routeLabel: '现代硬科幻 · 技术质感与冷峻推演',
    purpose: 'atmosphere',
    genreTags: ['硬科幻', '科幻小说', '科幻', '太空歌剧', '赛博朋克', '未来世界', '星际文明', '近未来', 'science fiction'],
    moodTags: ['轨道', '信号', '推演', '冷峻', '宇宙', '奇观', '机甲', '人工智能', '深空'],
    text: '凌晨三点十七分，阵列接收端第三次截获同一组低频脉冲。机房空调把室温压在十八度，金属机柜表面凝着极薄一层干冷白雾。值班工程师没有急着唤醒总控，只是把波形图放大到毫秒级——噪声底线下面，每隔七十三秒就会出现一次近乎完美的素数停顿。她盯着屏幕角落跳动的信噪比读数，手指停在红色告警键上方两厘米处迟迟没落下去。因为她很清楚，一旦按下确认键，这组数据就不再属于观测日志，而会变成整颗行星改写时间线的第一份证词。',
  },
  {
    id: 'modern_mystery_noir',
    routeLabel: '现代悬疑刑侦 · 现场细节与信息差推进',
    purpose: 'dialogue_rhythm',
    genreTags: ['现代悬疑', '刑侦', '推理小说', '侦探小说', '悬疑推理', '犯罪悬疑', '冷硬派', '悬疑', '克苏鲁', '诡秘', 'mystery novel'],
    moodTags: ['案发', '线索', '证词', '审讯', '真相', '破案', '疑点', '现场', '失踪'],
    text: '现场拉起警戒线时，雨刚停不到二十分钟。法医蹲在玄关瓷砖边，用镊子夹起半张沾了灰的便利店小票，打印时间停在昨晚十一点四十二分——比报案人坚称“早已锁门睡下”的时间晚了整整一个小时。客厅里茶杯倒扣在沥水架上，杯底却还留着一圈未干透的水印。“他说自己一个人住，”老刑警把证物袋举到灯下看了一眼，抬头望向二楼半掩的百叶窗，“可玄关鞋柜最里面那双男鞋，鞋带系的是左手结。”',
  },
  {
    id: 'modern_serial_dialogue',
    routeLabel: '现代连载 · 对话推进与小转折',
    purpose: 'dialogue_rhythm',
    genreTags: ['网络小说', '网文', '轻小说', 'web novel', 'light novel'],
    moodTags: ['连载', '反转', '日常'],
    text: '站台广播刚念完末班车的去向，女孩便夹着一个纸盒挤了进来。盒角湿了一块，里头有东西跟着车轮的节拍轻轻磕响。她把盒子往空座上一放，问售票员：“东西占座，也要买票吗？”售票员看了她一眼，把打票机调回起始站。“看它在哪儿下。”纸盒又响了两下。女孩没去按盒盖，只把刚捡到的工作证从口袋里掏出来，翻到背面：“您儿子的字，和您挺像。”这一次，男人把票撕得慢了些。',
  },
];

// ---------- Helpers: Strict Provenance Predicates ----------

export function isCatalogMetaItem(item: ReferenceBundleItem): boolean {
  return item.kind === REFERENCE_ITEM_KINDS.CATALOG_META;
}

export function isOriginalCalibrationItem(item: ReferenceBundleItem): boolean {
  return (
    item.kind === REFERENCE_ITEM_KINDS.ORIGINAL_CALIBRATION ||
    item.kind.startsWith(`${REFERENCE_ITEM_KINDS.ORIGINAL_CALIBRATION}:`)
  );
}

export function isRealProseReferenceItem(item: ReferenceBundleItem): boolean {
  return (
    item.kind === REFERENCE_ITEM_KINDS.USER_EXCERPT ||
    item.kind === REFERENCE_ITEM_KINDS.LICENSED_EXCERPT ||
    item.kind === REFERENCE_ITEM_KINDS.PUBLIC_DOMAIN_EXCERPT
  );
}

export function isRealReferenceMaterial(item: ReferenceBundleItem): boolean {
  return isRealProseReferenceItem(item) || isCatalogMetaItem(item);
}

export function isProseReferenceItem(item: ReferenceBundleItem): boolean {
  return isRealProseReferenceItem(item) || isOriginalCalibrationItem(item);
}

// ---------- Helpers: Normalization, Tokenization & Privacy-Safe Catalog Extraction ----------

function normalizeText(input: string): string {
  return input.replace(/\r\n/g, '\n').trim();
}

function sanitizeQueryForSearch(seed: string): string {
  return seed
    .replace(/[《》「」【】『』"'()（）]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractSearchTerms(input: string): string[] {
  const cleaned = sanitizeQueryForSearch(input).toLowerCase();
  if (!cleaned) return [];
  const rawParts = cleaned
    .split(/[\s,，。、;；:：|/\\\-—·•!?！？]+/)
    .map((p) => p.trim())
    .filter((p) => p.length >= 2);
  return Array.from(new Set(rawParts));
}

function extractCjkBigrams(input: string): Set<string> {
  const onlyCjk = input.replace(/[^\u4e00-\u9fff]/g, '');
  const bigrams = new Set<string>();
  for (let i = 0; i < onlyCjk.length - 1; i++) {
    bigrams.add(onlyCjk.slice(i, i + 2));
  }
  return bigrams;
}

function hasCjk(input: string): boolean {
  return /[\u4e00-\u9fff]/.test(input);
}

const PRIVATE_CREATIVE_INTENT_RE =
  /我想|我要|我希望|帮我|给我写|写一本|写个|主角叫|主角是|男主|女主|故事从|故事讲|开局|设定是|剧情|情节|大纲|我喜欢那种|不要后宫|别太虐|如果当初|我的经历|我大学|我昨晚|前任|暗恋|秘密|真实故事|请把|希望后面|顺便写|\b(?:i want|i hope|write me|write about|my (?:story|diary|secret|ex|character)|the protagonist)\b/i;
const SENSITIVE_PRIVATE_DATA_RE =
  /病历|肿瘤|病例|诊断|化验|处方|治疗方案|实验编号|体检|身份证|手机号|微信号|银行卡|密码|住址|工号|学号|简历|合同|账单|内部资料|机密/;

const GENERIC_GENRE_ONLY_TERMS = new Set([
  '古风', '古典', '古代', '江湖', '武侠', '侠客', '仙侠', '玄幻', '东方玄幻', '修真', '修仙',
  '神魔', '神话', '权谋', '朝堂', '宫斗', '宅斗', '世家', '志怪', '中式志怪', '奇谭',
  '现代', '当代', '都市', '现代都市', '都市日常', '校园', '青春', '职场', '生活流', '日常',
  '慢热', '慢热日常', '烟火', '克制', '留白', '孤独', '温暖', '治愈', '怀旧', '微凉',
  '科幻', '硬科幻', '太空', '星际', '赛博', '赛博朋克', '机甲', '末世', '废土', '未来',
  '悬疑', '推理', '刑侦', '侦探', '犯罪', '惊悚', '恐怖', '灵异', '民俗',
  '爽文', '热血', '复仇', '逆袭', '成长', '群像', '言情', '甜宠', '虐恋', '悲剧', '喜剧',
  '网络', '网文', '轻', '奇幻', 'fantasy', 'fiction', 'romance', 'mystery', 'thriller', 'scifi',
  '雨夜', '雪夜', '风雪', '暗流', '民国', '小城', '小城日常', '冷峻', '白描', '讽刺', '突破',
]);

const CATALOG_SENTENCE_PUNCTUATION = /[。！？!?；;……“”"‘’'「」]/;
const CATALOG_DELIMITERS = /[\s,，、/|｜+＋·]+/;
const CATALOG_TOKEN = /^[\p{L}\p{N}][\p{L}\p{N}_.-]*$/u;
const EXPLICIT_TITLE = /《([^《》]{1,60})》|〈([^〈〉]{1,60})〉|『([^『』]{1,60})』/g;
const HTTP_URL = /https?:\/\/[^\s<>"'《》〈〉『』，。、；！？）】]+/gi;

interface CatalogQueryPlan {
  queries: string[];
  titleHints: Array<{ title: string; author?: string; authorOptional?: boolean }>;
  urls: string[];
}

function isGenreOnly(term: string): boolean {
  const key = term.toLowerCase();
  return key === '小说' || key === 'novel' || key === 'science fiction' || key === 'light novel' ||
    GENERIC_GENRE_ONLY_TERMS.has(key.replace(/小说$/, ''));
}

function isLocalCreativeCueToken(part: string): boolean {
  return /^(?:我想|我要|我希望|我喜欢|我讨厌|我打算|我准备|我需要|我被|我曾经|我以前|关于|一种|如果|如何|为什么|怎么)/.test(part) ||
    ((part.match(/\p{Script=Han}/gu)?.length ?? 0) >= 6 &&
      /(?:使命|意义|命运|主题|成长|救赎|自我|寻找|探讨|经历|故事|人生|内心|世界观|设定)/.test(part));
}

function publicWorkUrl(raw: string): string | undefined {
  try {
    const url = new URL(raw);
    if (url.username || url.password || url.port || !['https:', 'http:'].includes(url.protocol)) {
      return;
    }
    const host = url.hostname.replace(/^www\./, '');
    const validPath =
      (host === 'zongheng.com' && /^\/detail\/\d+(?:\.html)?\/?$/.test(url.pathname)) ||
      (url.hostname === 'book.qidian.com' && /^\/info\/\d+\/?$/.test(url.pathname)) ||
      (host === 'wuxiaworld.com' && /^\/novel\/[a-z0-9-]+\/?$/i.test(url.pathname));
    if (!validPath) return;
    // Drop referral parameters and fragments. Fetch only the canonical book page over HTTPS.
    const canonicalHost = host === 'zongheng.com' || host === 'wuxiaworld.com'
      ? `www.${host}`
      : url.hostname;
    return `https://${canonicalHost}${url.pathname.replace(/\/$/, '')}`;
  } catch {
    return;
  }
}

function planCatalogQueries(seed: string): CatalogQueryPlan {
  const plan: CatalogQueryPlan = { queries: [], titleHints: [], urls: [] };
  const raw = normalizeText(seed || '');
  if (!raw || /[\n\r\u2028\u2029]/.test(raw) || SENSITIVE_PRIVATE_DATA_RE.test(raw)) return plan;

  plan.urls = [...new Set(
    [...raw.matchAll(HTTP_URL)].map((m) => publicWorkUrl(m[0])).filter((url) => url !== undefined),
  )].slice(0, 3);
  const text = raw.replace(HTTP_URL, ' ').trim();
  const bracketMatches = [...text.matchAll(EXPLICIT_TITLE)];
  if (bracketMatches.length > 0) {
    const outside = text.replace(EXPLICIT_TITLE, ' ').trim();
    const author = bracketMatches.length === 1 && outside.length >= 2 && outside.length <= 12 &&
      CATALOG_TOKEN.test(outside) && !PRIVATE_CREATIVE_INTENT_RE.test(outside) &&
      !isGenreOnly(outside) && !isLocalCreativeCueToken(outside)
      ? outside
      : undefined;
    // In a private pitch, only the contents of explicit public title markers are eligible.
    for (const match of bracketMatches) {
      const title = (match[1] ?? match[2] ?? match[3]).trim();
      if (!title || /[，,]/.test(title) || CATALOG_SENTENCE_PUNCTUATION.test(title) ||
          PRIVATE_CREATIVE_INTENT_RE.test(title) || isGenreOnly(title) || title.split(/\s+/).every(isGenreOnly)) continue;
      plan.titleHints.push({ title, author });
      if (author) plan.queries.push(`${title} ${author}`);
      plan.queries.push(title);
      if (plan.queries.length >= 3) break;
    }
  } else if (text && !isGenreOnly(text) && !CATALOG_SENTENCE_PUNCTUATION.test(text)) {
    const parts = text.split(CATALOG_DELIMITERS).filter(Boolean);
    const isCjk = hasCjk(text);
    if (parts.length <= (isCjk ? 4 : 6) && text.length <= (isCjk ? 64 : 80) && !PRIVATE_CREATIVE_INTENT_RE.test(parts.join(' ')) &&
        parts.every((part) => CATALOG_TOKEN.test(part) && part.length <= (hasCjk(part) ? 16 : 40))) {
      const tokens = parts.filter((part) => !isGenreOnly(part) && !isLocalCreativeCueToken(part));
      const hadLocalCreativeCue = parts.some(isLocalCreativeCueToken);
      if (tokens.length > 0) {
        const [first, second] = tokens;
        if (!second) {
          plan.queries.push(first);
          plan.titleHints.push({ title: first });
        } else if (isCjk) {
          if (tokens.length === 2 && !hadLocalCreativeCue) {
            plan.queries.push(`${first} ${second}`, first);
            plan.titleHints.push({ title: first, author: second });
          } else {
            plan.queries.push(first, `${first} ${second}`);
            plan.titleHints.push({ title: first, author: second, authorOptional: true });
          }
        } else {
          // An English phrase may be a full title or a title followed by an author's surname.
          const fullTitle = tokens.join(' ');
          const shorterTitle = tokens.slice(0, -1).join(' ');
          plan.queries.push(fullTitle, shorterTitle);
          plan.titleHints.push({ title: fullTitle });
          plan.titleHints.push({ title: shorterTitle, author: tokens.length > 2 ? tokens.at(-1) : undefined });
          if (tokens.length > 2) plan.titleHints.push({ title: first });
        }
      }
    }
  }

  plan.queries = [...new Set(plan.queries)];
  return plan;
}

/** The public lookup candidates are ordered by priority and omit private creative text. */
export function extractPublicCatalogQueries(seed: string): string[] {
  const { queries, urls } = planCatalogQueries(seed);
  return [...queries, ...urls];
}

export function extractPublicCatalogQuery(seed: string): string | null {
  return extractPublicCatalogQueries(seed)[0] ?? null;
}

interface SeedRegisterProfile {
  blockClassicalRegister: boolean;
  blockRepublicanPublicDomain: boolean;
  allowsWenyan: boolean;
  prefersClassical: boolean;
  isFuturisticOrHardScifi: boolean;
}

function analyzeSeedRegister(seed: string, catalogText = ''): SeedRegisterProfile {
  const combined = `${seed}\n${catalogText}`.toLowerCase();

  const isFuturisticOrHardScifi =
    /科幻|硬科幻|太空|星际|赛博|机甲|人工智能|末世废土|克苏鲁|外星|宇宙社会学|sci-fi|cyberpunk|space opera/.test(
      combined,
    );

  const modernYearMatch = catalogText.match(/首版年份[：:]\s*(\d{4})|\b(19[5-9]\d|20[0-2]\d)\s*年/);
  const year = Number(modernYearMatch?.[1] ?? modernYearMatch?.[2]);
  const hasModernPublishYear = year >= 1950;
  const explicitClassicalRegister = /古风|古典|文言|章回|仿古|明清|晚清/;
  const explicitRepublicanRegister = /民国|鲁迅|郁达夫|萧红|呐喊|呼兰河|故都的秋/;
  const seedCallsForClassicalRegister = explicitClassicalRegister.test(seed);
  const seedCallsForRepublicanRegister = explicitRepublicanRegister.test(seed);
  const catalogHasModernRegister =
    hasModernPublishYear ||
    /当代|现代|都市|悬疑|科幻|玄幻|奇幻|轻小说|网络小说|網絡小說|web novel|light novel|science fiction/i.test(catalogText) ||
    (/武侠|武俠/.test(catalogText) && !explicitClassicalRegister.test(catalogText));
  const catalogIsPost1950OrForeign =
    hasModernPublishYear ||
    /当代|日本文学|日本小说|日本作家|美国小说|英国小说|网络小说|网络作家|轻小说|web novel|light novel|克苏鲁/i.test(catalogText);

  const modernCues =
    /现代|当代|都市|职场|校园|青春小说|现代言情|现代悬疑|推理|侦探|刑侦|杀手|特工|重生都市|网文|网络小说|轻小说|日本文学|日本小说|美国小说|英国小说|摇滚|爵士|咖啡馆|公寓|地铁|手机|互联网/.test(
      combined,
    );

  const classicalCues =
    /古风|古典|古代|江湖|武侠|侠客|权谋|朝堂|宫廷|宫斗|宅斗|世家|神魔|神话|仙侠|聊斋|志怪|奇谭|三国|水浒|红楼|西游|老残|章回|演义|晚清|明清|史记/.test(
      combined,
    );

  const wenyanCues = /文言|聊斋|志怪|狐妖|诡谈|鬼怪|笔记小说|奇谭/.test(combined);

  return {
    blockClassicalRegister:
      (catalogHasModernRegister && !seedCallsForClassicalRegister) ||
      ((isFuturisticOrHardScifi || modernCues) && !classicalCues),
    blockRepublicanPublicDomain:
      catalogIsPost1950OrForeign && !seedCallsForRepublicanRegister,
    allowsWenyan: wenyanCues,
    prefersClassical: classicalCues && (!catalogHasModernRegister || seedCallsForClassicalRegister),
    isFuturisticOrHardScifi,
  };
}

function clampIfExplicitMax(text: string, maxChars?: number): string {
  const clean = normalizeText(text);
  if (typeof maxChars !== 'number' || !Number.isFinite(maxChars) || maxChars <= 0) {
    return clean;
  }
  if (clean.length <= maxChars) return clean;
  return clean.slice(0, Math.floor(maxChars)).trimEnd();
}

// ---------- Stage 2: Optional Online Verifiable Bibliographic Disambiguation ----------

interface CatalogCandidate {
  title: string;
  source: string;
  description?: string;
  authors?: string[];
  aliases?: string[];
  year?: number;
  subjects?: string[];
  explicitUrl?: boolean;
}

const CATALOG_CACHE_TTL_MS = 10 * 60_000;
const CATALOG_CACHE_MAX_ENTRIES = 64;
const catalogCache = new Map<string, {
  expiresAt: number;
  items: Promise<ReferenceBundleItem[]>;
}>();

function normalizeCatalogTitle(title: string): string {
  return title.normalize('NFKC').toLowerCase()
    .replace(/\s*\((?:小说|網絡小說|网络小说|作品|novel|book|web novel)\)\s*$/i, '')
    .replace(/[^\p{L}\p{N}]/gu, '');
}

function matchesCatalogAuthor(titleKey: string, hint: CatalogQueryPlan['titleHints'][number]): boolean {
  return Boolean(hint.author && titleKey === normalizeCatalogTitle(hint.author) &&
    titleKey !== normalizeCatalogTitle(hint.title));
}

function matchesListedCatalogAuthor(name: string, authorKey: string): boolean {
  return normalizeCatalogTitle(name) === authorKey ||
    (!hasCjk(authorKey) && name.normalize('NFKC').toLowerCase().split(/[^\p{L}\p{N}]+/u).includes(authorKey));
}

function scoreCatalogCandidate(candidate: CatalogCandidate, plan: CatalogQueryPlan): number {
  if (candidate.explicitUrl) return 20;
  const title = normalizeCatalogTitle(candidate.title);
  if (!title || /消歧义|消歧義|disambiguation/i.test(candidate.title) ||
      /可以指[：:]|may refer to:/i.test(candidate.description ?? '')) return 0;
  if (/^(?:list of |characters in )|角色列表|人物列表/i.test(candidate.title)) return 0;

  let bestScore = 0;
  const description = normalizeCatalogTitle(candidate.description ?? '');
  const authors = candidate.authors?.filter((name) => name.trim()) ?? [];
  for (const titleHint of plan.titleHints) {
    const { title: hint, author, authorOptional } = titleHint;
    const target = normalizeCatalogTitle(hint);
    if (!target) continue;
    const authorPage = matchesCatalogAuthor(title, titleHint);
    if (authorPage && authorOptional && !description.includes(target)) continue;
    const exact = title === target || candidate.aliases?.some((alias) => normalizeCatalogTitle(alias) === target);
    const partial = hasCjk(hint)
      ? target.length >= 2 && title.includes(target)
      : target.length >= 4 && ` ${sanitizeQueryForSearch(candidate.title).toLowerCase()} `
          .includes(` ${hint.toLowerCase()} `);
    if (!exact && !partial && !authorPage) continue;

    const authorKey = normalizeCatalogTitle(author ?? '');
    const corroborated = authorKey.length >= 2 &&
      (description.includes(authorKey) || authors.some((name) => matchesListedCatalogAuthor(name, authorKey)));
    if (!authorOptional && authorKey.length >= 2 && authors.length > 0 && !corroborated) {
      if (exact) return 0;
      continue;
    }
    const score = authorPage ? (description.includes(target) ? 12 : 5) : (exact ? 10 : 4) + (corroborated ? 6 : 0);
    bestScore = Math.max(bestScore, score);
  }
  return bestScore;
}

function formatCatalogItem(candidate: CatalogCandidate, authorPage: boolean): ReferenceBundleItem {
  const { title, source, authors, description, year, subjects } = candidate;
  const isCharacterPage = authorPage && /重要人物|虚构人物|主角|角色|天罡|地煞/.test(description ?? '');
  return {
    kind: REFERENCE_ITEM_KINDS.CATALOG_META,
    title: `书目消歧：${title}`,
    text: [
      '【可核实书目/百科消歧 · 非小说正文】',
      isCharacterPage ? `关联词条：${title}` : authorPage ? `作者：${title}` : `书名：《${title}》`,
      ...(authors?.length ? [`作者：${authors.join('、')}`] : []),
      ...(description ? [`简介：${description.slice(0, 320)}`] : []),
      ...(year ? [`首版年份：${year}`] : []),
      ...(subjects?.length ? [`题材标签：${subjects.join(' / ')}`] : []),
      '使用边界：仅用于核实作品身份、作者与题材脉络，严禁当作小说正文语感直接仿写。',
    ].join('\n'),
    source,
  };
}

function catalogFetchOptions(signal: AbortSignal, accept: string): RequestInit {
  return {
    headers: { Accept: accept, 'User-Agent': USER_AGENT },
    signal,
    redirect: 'error',
  };
}

async function fetchCatalogJson<T>(url: string, signal: AbortSignal, fetchImpl: typeof fetch): Promise<T | undefined> {
  const response = await fetchImpl(url, catalogFetchOptions(signal, 'application/json'));
  if (response.ok) return await response.json() as T;
  await response.body?.cancel();
}

async function queryWikipediaCatalog(
  query: string,
  lang: 'zh' | 'en',
  signal: AbortSignal,
  fetchImpl: typeof fetch,
): Promise<CatalogCandidate[]> {
  const variant = lang === 'zh' ? '&variant=zh-cn' : '';
  const infoProps = lang === 'zh' ? 'url|varianttitles' : 'url';
  const endpoint =
    `https://${lang}.wikipedia.org/w/api.php?action=query&generator=search` +
    `&gsrsearch=${encodeURIComponent(query)}&gsrlimit=4` +
    `&prop=extracts|info&exintro=1&explaintext=1&exchars=420&exlimit=4&inprop=${infoProps}&format=json&utf8=1${variant}`;
  const result = await fetchCatalogJson<{
    query?: { pages?: Record<string, {
      index?: number;
      title?: string;
      extract?: string;
      fullurl?: string;
      varianttitles?: Record<string, string>;
    }> };
  }>(endpoint, signal, fetchImpl);

  return Object.values(result?.query?.pages ?? {})
    .sort((a, b) => (a.index ?? 99) - (b.index ?? 99))
    .flatMap((page) => {
      const canonicalTitle = page.title?.trim();
      const title = page.varianttitles?.['zh-cn']?.trim() || canonicalTitle;
      const description = page.extract?.replace(/\s+/g, ' ').trim();
      if (!title || !description) return [];
      const url = page.fullurl?.trim() ||
        `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(title.replace(/\s+/g, '_'))}`;
      const aliases = canonicalTitle && title !== canonicalTitle ? [canonicalTitle] : undefined;
      return [{ title, description, aliases, source: `${url} (wikipedia_${lang}_api)` }];
    });
}

async function queryWikidataCatalog(
  query: string,
  lang: 'zh' | 'en',
  signal: AbortSignal,
  fetchImpl: typeof fetch,
): Promise<CatalogCandidate[]> {
  const endpoint = 'https://www.wikidata.org/w/api.php?action=wbsearchentities&format=json&limit=4' +
    `&language=${lang}&uselang=${lang}&search=${encodeURIComponent(query)}`;
  const result = await fetchCatalogJson<{
    search?: Array<{ id?: string; label?: string; description?: string; aliases?: string[] }>;
  }>(endpoint, signal, fetchImpl);

  return (result?.search ?? []).flatMap((entry) => {
    const title = entry.label?.trim();
    if (!title || !entry.id || !/^Q\d+$/.test(entry.id)) return [];
    return [{
      title,
      description: entry.description?.trim(),
      aliases: Array.isArray(entry.aliases) ? entry.aliases.filter((alias) => typeof alias === 'string') : [],
      source: `https://www.wikidata.org/wiki/${entry.id} (wikidata_${lang}_api)`,
    }];
  });
}

async function queryOpenLibraryCatalog(
  query: string,
  signal: AbortSignal,
  fetchImpl: typeof fetch,
): Promise<CatalogCandidate[]> {
  const endpoint = `https://openlibrary.org/search.json?q=${encodeURIComponent(query)}` +
    '&limit=4&fields=key,title,author_name,first_publish_year,subject';
  const result = await fetchCatalogJson<{
    docs?: Array<{ key?: string; title?: string; author_name?: string[]; first_publish_year?: number; subject?: string[] }>;
  }>(endpoint, signal, fetchImpl);

  return (result?.docs ?? []).flatMap((doc) => {
    const title = doc.title?.trim();
    if (!title) return [];
    const workKey = doc.key?.match(/^(?:\/works\/)?(OL\d+W)$/)?.[1];
    const url = workKey ? `https://openlibrary.org/works/${workKey}` : 'https://openlibrary.org/search.json';
    return [{
      title,
      authors: Array.isArray(doc.author_name) ? doc.author_name.filter((author) => typeof author === 'string').slice(0, 3) : [],
      year: typeof doc.first_publish_year === 'number' ? doc.first_publish_year : undefined,
      subjects: Array.isArray(doc.subject) ? doc.subject.filter((subject) => typeof subject === 'string').slice(0, 6) : [],
      source: `${url} (openlibrary_api)`,
    }];
  });
}

function cleanHtmlMetadata(text: string): string {
  const entities: Record<string, string> = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ' };
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (original, entity: string) => {
    if (entity[0] !== '#') return entities[entity.toLowerCase()] ?? original;
    const hex = entity[1].toLowerCase() === 'x';
    const codePoint = parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
    return codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : original;
  }).replace(/\s+/g, ' ').trim();
}

function selectWorkDescription(metadata: Map<string, string>, category?: string): string | undefined {
  const unwrap = (text?: string) => text?.replace(/^content\s*=\s*(["'])(.*)\1$/i, '$2').trim();
  const openGraph = unwrap(metadata.get('og:description'));
  const description = unwrap(metadata.get('description'));
  if (!openGraph || !description) return openGraph || description;

  const openGraphKey = openGraph.toLowerCase();
  const descriptionKey = description.toLowerCase();
  const addsGenre = (tag: string) => {
    const key = tag.toLowerCase();
    return descriptionKey.includes(key) && !openGraphKey.includes(key);
  };
  return (category && addsGenre(category)) || BUILTIN_MODERN_CALIBRATION_PROFILES.some(
    (profile) => profile.genreTags.some(addsGenre),
  ) ? description : openGraph;
}

async function queryPublicWorkMetadata(
  url: string,
  signal: AbortSignal,
  fetchImpl: typeof fetch,
): Promise<CatalogCandidate[]> {
  const res = await fetchImpl(url, catalogFetchOptions(signal, 'text/html'));
  const reader = res.body?.getReader();
  if (!reader) return [];
  let head = '';
  try {
    if (!res.ok || !res.headers.get('content-type')?.toLowerCase().includes('text/html')) return [];
    const decoder = new TextDecoder();
    let remaining = 64 * 1024;
    while (remaining > 0) {
      const { value, done } = await reader.read();
      if (done) {
        head += decoder.decode();
        break;
      }
      head += decoder.decode(value.subarray(0, remaining), { stream: true });
      remaining -= value.length;
      const end = head.search(/<\/head\s*>|<body\b/i);
      if (end !== -1) {
        head = head.slice(0, end);
        break;
      }
    }
  } finally {
    void reader.cancel().catch(() => undefined);
  }

  const metadata = new Map<string, string>();
  head = head.replace(/<!--[\s\S]*?-->|<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
  for (const tag of head.matchAll(/<meta\b(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi)) {
    const attrs = new Map(
      [...tag[0].matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+))/g)]
        .map(([, name, double, single, bare]) => [name.toLowerCase(), double ?? single ?? bare]),
    );
    const key = (attrs.get('property') ?? attrs.get('name'))?.toLowerCase();
    const content = attrs.get('content');
    if (key && content) metadata.set(key, cleanHtmlMetadata(content));
  }
  const htmlTitle = head.match(/<title\b[^>]*>([^<]*)<\/title\s*>/i)?.[1] ?? '';
  const title = metadata.get('og:novel:book_name') || metadata.get('og:title') || cleanHtmlMetadata(htmlTitle);
  if (!title) return [];
  const author = metadata.get('og:novel:author') || metadata.get('author');
  const category = metadata.get('og:novel:category');
  return [{
    title: title.slice(0, 120),
    description: selectWorkDescription(metadata, category),
    authors: author ? [author.slice(0, 120)] : [],
    subjects: category ? [category.slice(0, 120)] : [],
    source: `${url} (public_work_metadata)`,
    explicitUrl: true,
  }];
}

async function searchCatalog(
  plan: CatalogQueryPlan,
  timeoutMs: number,
  fetchImpl: typeof fetch,
): Promise<ReferenceBundleItem[]> {
  const controller = new AbortController();
  const { signal } = controller;
  const expiresAt = Date.now() + timeoutMs;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve();
    }, timeoutMs);
  });
  const querySources = (query: string) => {
    const lang = hasCjk(query) ? 'zh' : 'en';
    return [
      queryWikipediaCatalog(query, lang, signal, fetchImpl),
      queryWikidataCatalog(query, lang, signal, fetchImpl),
      queryOpenLibraryCatalog(query, signal, fetchImpl),
    ];
  };
  const collectMatches = async (requests: Promise<CatalogCandidate[]>[]) => {
    const batches: CatalogCandidate[][] = [];
    await Promise.race([
      deadline,
      Promise.allSettled(requests.map(async (request, index) => {
        const candidates = await request;
        if (!signal.aborted) batches[index] = candidates;
      })),
    ]);
    return batches.flat()
      .map((candidate) => ({ candidate, score: scoreCatalogCandidate(candidate, plan) }))
      .filter(({ score }) => score >= 4);
  };
  const [primary, fallback] = plan.queries;
  try {
    let matches = await collectMatches([
      ...(primary ? querySources(primary) : []),
      ...plan.urls.map((url) => queryPublicWorkMetadata(url, signal, fetchImpl)),
    ]);
    const remainingMs = expiresAt - Date.now();
    if (fallback && fallback !== primary && !signal.aborted && remainingMs > 0) {
      const listedAuthors = matches.flatMap(({ candidate }) => candidate.explicitUrl ? [] : candidate.authors ?? [])
        .filter((name) => name.trim());
      const uncorroboratedAuthor = remainingMs > 250 && listedAuthors.length > 0 &&
        plan.titleHints.some(({ author, authorOptional }) => {
          const authorKey = normalizeCatalogTitle(author ?? '');
          return authorOptional && authorKey && !listedAuthors.some((name) => matchesListedCatalogAuthor(name, authorKey));
        });
      if (!matches.length || uncorroboratedAuthor) {
        matches.push(...await collectMatches(querySources(fallback)));
      }
    }
    const author = plan.titleHints.find((hint) => !hint.authorOptional && hint.author && hasCjk(hint.author) &&
      matchesCatalogAuthor(normalizeCatalogTitle(hint.author), hint))?.author;
    if (!matches.length && author && !signal.aborted && expiresAt - Date.now() > 300) {
      matches = await collectMatches([queryWikipediaCatalog(author, 'zh', signal, fetchImpl)]);
    }

    const seen = new Set<string>();
    return matches.sort((a, b) => b.score - a.score).flatMap(({ candidate }) => {
      const key = normalizeCatalogTitle(candidate.title);
      if (seen.has(key)) return [];
      seen.add(key);
      const authorPage = !candidate.explicitUrl && plan.titleHints.some((hint) => matchesCatalogAuthor(key, hint));
      return [formatCatalogItem(candidate, authorPage)];
    });
  } finally {
    clearTimeout(timer);
  }
}

/** Queries only public title/author candidates and explicitly supplied public work URLs. */
export async function lookupOnlineCatalogMeta(
  seed: string,
  options?: { timeoutMs?: number; fetchImpl?: typeof fetch; maxItems?: number },
): Promise<ReferenceBundleItem[]> {
  const plan = planCatalogQueries(seed);
  if (!plan.queries.length && !plan.urls.length) return [];
  const fetchImpl = options?.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') return [];
  const timeoutMs = Math.max(1, options?.timeoutMs ?? DEFAULT_ONLINE_TIMEOUT_MS);
  const maxItems = Math.max(0, options?.maxItems ?? 2);
  if (maxItems === 0) return [];

  if (options?.fetchImpl) return (await searchCatalog(plan, timeoutMs, fetchImpl)).slice(0, maxItems);

  const cacheKey = JSON.stringify([
    plan.queries.map((query) => query.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()),
    plan.urls,
    plan.titleHints,
  ]);
  const now = Date.now();
  let cached = catalogCache.get(cacheKey);
  if (!cached || cached.expiresAt <= now) {
    cached = { expiresAt: now + CATALOG_CACHE_TTL_MS, items: searchCatalog(plan, timeoutMs, fetchImpl) };
    catalogCache.delete(cacheKey);
    catalogCache.set(cacheKey, cached);
    if (catalogCache.size > CATALOG_CACHE_MAX_ENTRIES) {
      const oldest = catalogCache.keys().next();
      if (!oldest.done) catalogCache.delete(oldest.value);
    }
  }
  return structuredClone((await cached.items).slice(0, maxItems));
}

// ---------- Stage 3: Local Licensed Corpus Retrieval ----------

interface LoadedLicensedEntry extends LocalLicensedRecord {
  relPath: string;
}

function parseFrontmatterTextFile(raw: string, relPath: string): LoadedLicensedEntry | null {
  const normalized = raw.replace(/\r\n/g, '\n').trim();
  if (!normalized) return null;

  const fmMatch = normalized.match(/^---\n([\s\S]*?)\n---\n([\s\S]+)$/);
  if (!fmMatch) {
    return null;
  }

  const headerLines = fmMatch[1].split('\n');
  const body = fmMatch[2].trim();
  if (body.length < 20) return null;

  const meta: Record<string, string> = {};
  for (const line of headerLines) {
    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const val = line.slice(idx + 1).trim();
    if (key && val) meta[key] = val;
  }

  const license = meta.license?.trim();
  if (!license) return null;

  const tags = meta.tags
    ? meta.tags
        .split(/[,，、/|]+/)
        .map((t) => t.trim())
        .filter(Boolean)
    : [];

  const register =
    meta.register === 'classical_wenyan' ||
    meta.register === 'classical_vernacular' ||
    meta.register === 'modern_vernacular'
      ? meta.register
      : undefined;

  return {
    title: meta.title || path.basename(relPath, path.extname(relPath)),
    author: meta.author,
    workTitle: meta.worktitle || meta.work,
    license,
    source: meta.source,
    register,
    tags,
    text: body,
    relPath,
  };
}

function validateJsonLicensedRecord(
  obj: unknown,
  relPath: string,
): LoadedLicensedEntry | null {
  if (!obj || typeof obj !== 'object') return null;
  const r = obj as Record<string, unknown>;
  const title = typeof r.title === 'string' ? r.title.trim() : '';
  const license = typeof r.license === 'string' ? r.license.trim() : '';
  const text = typeof r.text === 'string' ? r.text.trim() : '';
  if (!title || !license || text.length < 20) return null;

  const register =
    r.register === 'classical_wenyan' ||
    r.register === 'classical_vernacular' ||
    r.register === 'modern_vernacular'
      ? r.register
      : undefined;

  return {
    id: typeof r.id === 'string' ? r.id.trim() : undefined,
    title,
    author: typeof r.author === 'string' ? r.author.trim() : undefined,
    workTitle: typeof r.workTitle === 'string' ? r.workTitle.trim() : undefined,
    license,
    source: typeof r.source === 'string' ? r.source.trim() : undefined,
    register,
    tags: Array.isArray(r.tags)
      ? r.tags.filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
      : [],
    text,
    relPath,
  };
}

export async function loadLocalLicensedCorpus(corpusDir: string): Promise<LoadedLicensedEntry[]> {
  try {
    const stat = await fs.stat(corpusDir);
    if (!stat.isDirectory()) return [];
  } catch {
    return [];
  }

  const entries: LoadedLicensedEntry[] = [];

  async function walk(currentDir: string, depth: number): Promise<void> {
    if (depth > 2) return;
    let dirEntries;
    try {
      dirEntries = await fs.readdir(currentDir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const dirent of dirEntries) {
      if (dirent.name.startsWith('.')) continue;
      const fullPath = path.join(currentDir, dirent.name);
      if (dirent.isDirectory()) {
        await walk(fullPath, depth + 1);
        continue;
      }
      if (!dirent.isFile()) continue;

      const ext = path.extname(dirent.name).toLowerCase();
      if (ext !== '.json' && ext !== '.md' && ext !== '.txt') continue;

      const relPath = path.relative(corpusDir, fullPath).split(path.sep).join('/');
      let raw: string;
      try {
        raw = await fs.readFile(fullPath, 'utf8');
      } catch {
        continue;
      }

      if (ext === '.json') {
        try {
          const parsed = JSON.parse(raw) as unknown;
          const list = Array.isArray(parsed) ? parsed : [parsed];
          for (const item of list) {
            const valid = validateJsonLicensedRecord(item, relPath);
            if (valid) entries.push(valid);
          }
        } catch {
          // Ignore malformed JSON gracefully
        }
      } else {
        const parsed = parseFrontmatterTextFile(raw, relPath);
        if (parsed) entries.push(parsed);
      }
    }
  }

  await walk(corpusDir, 0);
  return entries;
}

function scoreLicensedEntry(
  entry: LoadedLicensedEntry,
  seed: string,
  catalogText: string,
  profile: SeedRegisterProfile,
): { score: number; directHit: boolean } {
  const queryCombined = `${seed}\n${catalogText}`.toLowerCase();
  const seedLower = seed.toLowerCase();
  const seedTerms = extractSearchTerms(seed);
  const queryBigrams = extractCjkBigrams(queryCombined);

  let score = 0;
  let directHit = false;

  for (const directField of [entry.workTitle, entry.title, entry.author]) {
    const clean = directField?.trim().toLowerCase();
    if (!clean || clean.length < 2) continue;
    if (seedLower.includes(clean)) {
      score += 10;
      directHit = true;
    } else if (queryCombined.includes(clean)) {
      score += 6;
    }
  }

  for (const tag of entry.tags ?? []) {
    const t = tag.trim().toLowerCase();
    if (t.length < 2) continue;
    if (seedLower.includes(t)) {
      score += 4;
    } else if (queryCombined.includes(t)) {
      score += 2.5;
    } else if (hasCjk(t)) {
      const tagBigrams = extractCjkBigrams(t);
      let overlap = 0;
      for (const bg of tagBigrams) {
        if (queryBigrams.has(bg)) overlap++;
      }
      if (overlap >= 1) score += Math.min(2, overlap);
    }
  }

  const searchable = `${entry.title} ${entry.workTitle ?? ''} ${(entry.tags ?? []).join(' ')}`.toLowerCase();
  for (const term of seedTerms) {
    if (searchable.includes(term)) {
      score += 3;
    }
  }

  if (!directHit && entry.register) {
    if (profile.blockClassicalRegister && entry.register !== 'modern_vernacular') {
      return { score: 0, directHit: false };
    }
    if (entry.register === 'classical_wenyan' && !profile.allowsWenyan) {
      return { score: 0, directHit: false };
    }
  }

  return { score, directHit };
}

// ---------- Stage 4: Curated Public-Domain Anthology Retrieval ----------

function scorePublicDomainEntry(
  entry: PublicDomainExcerptRecord,
  seed: string,
  catalogText: string,
  profile: SeedRegisterProfile,
): { score: number; directHit: boolean } {
  const seedLower = seed.toLowerCase();
  const combined = `${seed}\n${catalogText}`.toLowerCase();
  const queryBigrams = extractCjkBigrams(combined);

  let directHit = false;
  let score = 0;

  for (const alias of entry.directAliases) {
    const a = alias.toLowerCase();
    if (seedLower.includes(a)) {
      directHit = true;
      score += 12;
    } else if (catalogText.toLowerCase().includes(a)) {
      score += 5;
    }
  }

  if (directHit) {
    return { score, directHit: true };
  }

  if (profile.isFuturisticOrHardScifi) {
    return { score: 0, directHit: false };
  }
  if (profile.blockClassicalRegister && entry.register !== 'modern_vernacular') {
    return { score: 0, directHit: false };
  }
  if (profile.blockRepublicanPublicDomain && entry.register === 'modern_vernacular') {
    return { score: 0, directHit: false };
  }
  if (entry.register === 'classical_wenyan' && !profile.allowsWenyan) {
    return { score: 0, directHit: false };
  }
  if (profile.prefersClassical && entry.register === 'modern_vernacular') {
    return { score: 0, directHit: false };
  }

  let distinctMatches = 0;

  for (const tag of entry.genreTags) {
    const t = tag.toLowerCase();
    if (seedLower.includes(t)) {
      score += 3.5;
      distinctMatches++;
    } else if (combined.includes(t)) {
      score += 2;
      distinctMatches++;
    } else if (t.length >= 4) {
      const bgs = extractCjkBigrams(t);
      let hits = 0;
      for (const bg of bgs) {
        if (queryBigrams.has(bg)) hits++;
      }
      if (hits >= 2) {
        score += 2;
        distinctMatches++;
      }
    }
  }

  for (const mood of entry.moodTags) {
    const m = mood.toLowerCase();
    if (seedLower.includes(m)) {
      score += 2.5;
      distinctMatches++;
    } else if (combined.includes(m)) {
      score += 1.2;
      distinctMatches++;
    }
  }

  if (distinctMatches < 2 || score < 5) {
    return { score: 0, directHit: false };
  }

  return { score, directHit: false };
}

// ---------- Stage 5: Optional Explicitly Labeled Original Calibration (Modern-Genre Fallback) ----------

function scoreModernCalibrationProfile(
  profileItem: ModernCalibrationProfile,
  seed: string,
  catalogText: string,
  registerProfile: SeedRegisterProfile,
): number {
  if (registerProfile.prefersClassical && !/玄幻|修真|高武|异界/.test(`${seed}\n${catalogText}`)) {
    return 0;
  }
  if (
    profileItem.id === 'modern_xuanhuan_momentum' &&
    /克苏鲁/.test(`${seed}\n${catalogText}`) &&
    !/玄幻|修真|高武/.test(`${seed}\n${catalogText}`)
  ) {
    return 0;
  }

  const catalogLower = catalogText.toLowerCase();
  const seedLower = seed.toLowerCase();
  let score = 0;
  let genreHits = 0;
  let distinctHits = 0;
  let hasVerifiedGenre = false;

  for (const tag of profileItem.genreTags) {
    const t = tag.toLowerCase();
    const verified = catalogLower.includes(t);
    hasVerifiedGenre ||= verified;
    if (seedLower.includes(t)) {
      score += 4;
      genreHits++;
      distinctHits++;
    } else if (verified) {
      score += 4;
      genreHits++;
      distinctHits++;
    }
  }

  for (const mood of profileItem.moodTags) {
    const m = mood.toLowerCase();
    if (seedLower.includes(m)) {
      score += 2;
      distinctHits++;
    } else if (catalogLower.includes(m)) {
      score += 1.2;
      distinctHits++;
    }
  }

  // A verified catalog genre can stand on its own. Raw inspiration needs a second signal.
  if (genreHits < 1 || (!hasVerifiedGenre && (distinctHits < 2 || score < 5))) {
    return 0;
  }
  return score;
}

export function formatOriginalCalibrationItem(input: OriginalCalibrationInput): ReferenceBundleItem | null {
  const cleanText = typeof input.text === 'string' ? normalizeText(input.text) : '';
  if (cleanText.length < 20) return null;

  const rawTitle = input.title?.trim() || '语感试音样本';
  const title = rawTitle.startsWith('【可选原创试音') || rawTitle.startsWith('【原创试音')
    ? rawTitle
    : `【可选原创试音 · 非真实原著】${rawTitle}`;

  const notice =
    '【标注：以下为可选原创语感试音样本，非任何已出版作品原文或真实书摘，仅作节奏与语域参考】';
  const text = cleanText.startsWith('【标注：') ? cleanText : `${notice}\n${cleanText}`;

  const origin = input.origin?.trim() || 'caller_supplied';
  const purpose = input.purpose?.trim() || 'atmosphere';

  return {
    kind: REFERENCE_ITEM_KINDS.ORIGINAL_CALIBRATION,
    title,
    text,
    source: `original_calibration:${origin} | material=synthetic_optional | purpose=${purpose} | 非原著原文`,
  };
}

// ---------- Public Entry Point ----------

function resolveOnlineLookupEnabled(options?: BuildReferenceBundleOptions): boolean {
  if (typeof options?.enableOnlineLookup === 'boolean') {
    return options.enableOnlineLookup;
  }
  const envFlag = process.env.NOVEL_HARNESS_REFERENCE_ONLINE?.trim().toLowerCase();
  if (envFlag === '0' || envFlag === 'false' || envFlag === 'off') {
    return false;
  }
  if (envFlag === '1' || envFlag === 'true' || envFlag === 'on') {
    return true;
  }
  if (process.env.VITEST && !options?.fetchImpl) {
    return false;
  }
  return true;
}

export function resolveOriginalCalibrationFallbackEnabled(options?: BuildReferenceBundleOptions): boolean {
  if (typeof options?.enableOriginalCalibrationFallback === 'boolean') {
    return options.enableOriginalCalibrationFallback;
  }
  const envFlag = process.env.NOVEL_HARNESS_ORIGINAL_CALIBRATION?.trim().toLowerCase();
  if (envFlag === '0' || envFlag === 'false' || envFlag === 'off') {
    return false;
  }
  return true;
}

function resolveLocalCorpusDir(options?: BuildReferenceBundleOptions): string | null {
  if (options?.disableLocalCorpus) return null;
  if (options?.localCorpusDir?.trim()) return options.localCorpusDir.trim();
  if (process.env.NOVEL_HARNESS_LICENSED_CORPUS_DIR?.trim()) {
    return process.env.NOVEL_HARNESS_LICENSED_CORPUS_DIR.trim();
  }
  return DEFAULT_LICENSED_CORPUS_DIR;
}

/**
 * Builds a single-representation `ReferenceBundle` (`items` is the ONLY source representation).
 *
 * Design guarantees:
 * 1. `user_excerpt` & `licensed_excerpt` are preserved untruncated at collection time
 *    (write-time segment selection within budget happens downstream in `contextAssembler`).
 * 2. Outbound book lookup sends ONLY explicit public catalog terms via `extractPublicCatalogQueries`
 *    (never sends private creative pitches or reader excerpts), with strict timeout & reliable degradation.
 * 3. `catalog_meta` is strictly isolated from prose references (`非小说正文`).
 * 4. Public-domain excerpts apply both relevance & register-fidelity gates (`不相干宁缺勿滥`).
 * 5. When no real prose excerpt matches, optional `original_calibration` is strictly labeled
 *    as synthetic/non-original material and cleanly separated from real materials.
 */
export async function buildReferenceBundle(
  seed: string,
  userExcerpt?: string,
  options?: BuildReferenceBundleOptions,
): Promise<ReferenceBundle> {
  const cleanSeed = normalizeText(seed || '');
  const cleanUserExcerpt = normalizeText(userExcerpt || '');
  const items: ReferenceBundleItem[] = [];
  const notes: string[] = [];

  // 1. Reader-provided verbatim excerpt — NEVER silently truncated at collection time!
  if (cleanUserExcerpt.length > 0) {
    items.push({
      kind: REFERENCE_ITEM_KINDS.USER_EXCERPT,
      title: '读者自带参考原文',
      text: clampIfExplicitMax(cleanUserExcerpt, options?.maxUserExcerptChars),
      source: 'user_provided:direct_input | material=real_user_prose',
    });
  }

  // 2. Optional online verifiable bibliographic disambiguation
  let catalogMetaItems: ReferenceBundleItem[] = [];
  if (cleanSeed && resolveOnlineLookupEnabled(options)) {
    if (extractPublicCatalogQueries(cleanSeed).length === 0) {
      notes.push('输入为私密创作描述或纯题材词，未向外部书目服务发送查询以保护隐私。');
    } else {
      const maxItems = options?.maxCatalogMetaItems ?? 2;
      const previous = options?.previousBundle;
      catalogMetaItems = previous?.seed === cleanSeed
        ? previous.items.filter(isCatalogMetaItem).slice(0, maxItems)
        : await lookupOnlineCatalogMeta(cleanSeed, {
            timeoutMs: options?.onlineTimeoutMs,
            fetchImpl: options?.fetchImpl,
            maxItems,
          });
      items.push(...catalogMetaItems);
      if (catalogMetaItems.length === 0) {
        notes.push('在线公开书目检索未命中或超时，已安全降级为本地可核实来源，绝不编造百科。');
      }
    }
  }

  const catalogContextText = catalogMetaItems.map((i) => `${i.title}\n${i.text}`).join('\n');
  const registerProfile = analyzeSeedRegister(cleanSeed, catalogContextText);

  // 3. Local licensed corpus retrieval — preserved untruncated at collection time
  const localDir = resolveLocalCorpusDir(options);
  let licensedCount = 0;
  if (cleanSeed && localDir) {
    const corpusEntries = await loadLocalLicensedCorpus(localDir);
    const matched = corpusEntries
      .map((entry) => ({
        entry,
        ...scoreLicensedEntry(entry, cleanSeed, catalogContextText, registerProfile),
      }))
      .filter((x) => x.score >= 4)
      .sort((a, b) => b.score - a.score)
      .slice(0, options?.maxLicensedItems ?? 2);

    licensedCount = matched.length;
    for (const { entry } of matched) {
      const sourceParts = [
        `local_licensed:${entry.relPath}`,
        `license=${entry.license}`,
        'material=real_licensed_prose',
        ...(entry.author ? [`author=${entry.author}`] : []),
        ...(entry.source ? [`origin=${entry.source}`] : []),
      ];
      const title = entry.workTitle
        ? `《${entry.workTitle}》${entry.title !== entry.workTitle ? `·${entry.title}` : ''}（本地授权选段）`
        : `${entry.title}（本地授权选段）`;

      items.push({
        kind: REFERENCE_ITEM_KINDS.LICENSED_EXCERPT,
        title,
        text: clampIfExplicitMax(entry.text, options?.maxLicensedExcerptChars),
        source: sourceParts.join(' | '),
      });
    }
  }

  // 4. Verifiable public-domain anthology retrieval (strict relevance + register fidelity gate)
  const maxPd =
    options?.maxPublicDomainItems ??
    (cleanUserExcerpt.length > 0 || licensedCount > 0 ? 1 : 2);

  if (cleanSeed && maxPd > 0) {
    const scoredPd = PUBLIC_DOMAIN_EXCERPTS.map((entry) => ({
      entry,
      ...scorePublicDomainEntry(entry, cleanSeed, catalogContextText, registerProfile),
    }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, maxPd);

    for (const { entry } of scoredPd) {
      items.push({
        kind: REFERENCE_ITEM_KINDS.PUBLIC_DOMAIN_EXCERPT,
        title: `《${entry.workTitle}》${entry.chapterOrSection}（${entry.author} · 公版选段）`,
        text: entry.text,
        source: `public_domain:${entry.workTitle}/${entry.chapterOrSection} | material=real_public_domain_prose | author=${entry.author}(d.${entry.authorDeathYear}) | register=${entry.register} | ref=${entry.wikisourceUrl}`,
      });
    }
  }

  // 5. Optional explicitly labeled original calibration (strictly separate from real materials)
  const realProseItems = items.filter(isRealProseReferenceItem);

  if (options?.originalCalibration) {
    const cal = formatOriginalCalibrationItem(options.originalCalibration);
    if (cal) items.push(cal);
  } else if (realProseItems.length === 0 && resolveOriginalCalibrationFallbackEnabled(options)) {
    let calibration: ReferenceBundleItem | null = null;
    if (options?.generateOriginalCalibration) {
      try {
        const generated = await options.generateOriginalCalibration({
          seed: cleanSeed,
          catalogMeta: catalogMetaItems,
          realProseItems,
        });
        if (generated) {
          calibration = formatOriginalCalibrationItem({
            ...generated,
            origin: generated.origin || 'dynamic_generator',
          });
        }
      } catch {
        // The optional generator can fail without affecting the built-in fallback.
      }
    }

    if (!calibration) {
      const bestModern = BUILTIN_MODERN_CALIBRATION_PROFILES.map((profile) => ({
        profile,
        score: scoreModernCalibrationProfile(profile, cleanSeed, catalogContextText, registerProfile),
      }))
        .filter(({ score }) => score > 0)
        .sort((a, b) => b.score - a.score)[0]?.profile;
      if (bestModern) {
        calibration = formatOriginalCalibrationItem({
          title: bestModern.routeLabel,
          purpose: bestModern.purpose,
          text: bestModern.text,
          origin: `builtin_modern_route/${bestModern.id}`,
        });
        notes.push('当前无匹配真实正文选段，已附带可选原创试音样本供现代题材语感参考。');
      }
    }
    if (calibration) items.push(calibration);
  }

  if (cleanSeed && realProseItems.length === 0 && !items.some(isOriginalCalibrationItem)) {
    notes.push(
      '未匹配到与当前输入语域/题材高度相符的真实原文选段（坚持不相干宁缺勿滥，避免跨时代文风污染）。',
    );
  }

  return {
    items,
    seed: cleanSeed,
    notes,
    builtAt: new Date().toISOString(),
  };
}
