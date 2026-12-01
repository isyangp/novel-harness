import { Context, Service } from '@deepseek-ai/cordis';
import type {
  AssembledChapterContext,
  CodexEntry,
  ContextSlice,
  ContextSlot,
  ModelProviderType,
  ReferenceInjectionTrace,
  StoryWorkspaceSnapshot,
} from '@novel-harness/contracts';
import { getActiveRecentProseMode } from '@novel-harness/kernel';
export { getActiveRecentProseMode } from '@novel-harness/kernel';

declare module '@deepseek-ai/cordis' {
  interface Context {
    contextAssembler: ContextAssemblerService;
  }
}

export type RecentProseMode = 'legacy_tail' | 'recent_full';

export interface RecentChapterInput {
  chapterNumber: number;
  title: string;
  content: string;
}

export interface SliceProviderInput {
  bookTitle: string;
  nextChapterNumber: number;
  workspace: StoryWorkspaceSnapshot;
  recentProseTail: string;
}

export type ContextSliceProvider = (
  input: SliceProviderInput,
) => ContextSlice | ContextSlice[] | null | undefined;

const CATEGORY_LABEL: Record<CodexEntry['category'], string> = {
  character: '人物',
  world_power: '世界/养成',
  location_faction: '地名/势力',
  thread_anchor: '线索/旧物',
};

const LEGACY_RECENT_TAIL_CHARS = 1800;
const CODEX_SCAN_TAIL_CHARS = 1600;
const DEFAULT_CODEX_BUDGET_CHARS = 2800;
const MAX_TIMELINE_MEMORY_CHARS = 6000;
const LOCAL_DEFAULT_MODEL_ALIASES = new Set([
  '', 'default', 'auto', 'codex-default', 'antigravity-default', 'dsh-sdk-minimal',
]);
export const MAX_RECENT_FULL_CHAPTERS = 8;
const WRITER_RESERVED_OUTPUT_TOKENS = 4400;
// Conservative planning estimate for unknown provider capacity (NOT a probed/vendor capacity).
const CONSERVATIVE_UNKNOWN_WINDOW_TOKENS = 16384;
// Conservative CJK/mixed chars-per-token estimate for input budgeting (stricter than 1.6 telemetry heuristic).
const CONSERVATIVE_CHARS_PER_TOKEN = 1.4;

const LEGACY_PROSE_HEADING = '=== 上文末尾原文（请自然衔接，切勿重复前文已写内容） ===';
const RECENT_FULL_PROSE_HEADING =
  '=== 近章全文原文（按时间先后排列，供自然衔接语感、情绪与细节；切勿重复前文已写内容） ===';
const VOLUME_SHIFT_PROSE_HEADING =
  '=== 近章全文原文（模型判定卷转换，已收窄为最近 1 章原文，请顺势开启新卷空气与格局；切勿重复前文已写内容） ===';
const DEGRADED_TAIL_PROSE_HEADING =
  '=== 上文末尾原文（因上下文预算降级衔接，请自然续写，切勿重复前文已写内容） ===';

const READER_CORRECTION_RE =
  /文风|语感|味道|气韵|节奏|语气|风格|氛围|画风|太淡|太水|太硬|太急|太慢|太散|跑偏|偏了|不像|拉回|回到|回调|找回|参考|借鉴|纠偏|不够|多一点|加点|少一点/;

const SCENE_KIND_CUES: Array<{ kindTokens: string[]; cueRe: RegExp }> = [
  {
    kindTokens: ['combat', 'action', 'battle', 'fight', 'conflict', '打斗', '战斗', '搏杀', '动作', '冲突'],
    cueRe: /战|打|刀|剑|枪|拳|掌|杀|血|攻|防|招式|交手|厮杀|追杀|破招|兵器|格挡|搏杀|暗器|围攻/,
  },
  {
    kindTokens: ['daily', 'slice', 'life', 'hearth', '烟火', '日常', '市井', '生活', '温情'],
    cueRe: /烟火|日常|市井|街坊|茶|酒|饭|碗|汤|灶|菜市|炉火|小馆|热气|安稳|闲谈|家常|晚饭/,
  },
  {
    kindTokens: ['dialogue', 'banter', 'conversation', '对话', '台词', '斗嘴', '交锋'],
    cueRe: /对话|台词|斗嘴|嘴硬|冷笑|试探|交锋|开口|问道|反问|回嘴|唇枪舌剑/,
  },
  {
    kindTokens: ['emotion', 'bond', 'romance', 'angst', '情感', '羁绊', '温柔', '虐'],
    cueRe: /心疼|舍不得|陪你|护短|温柔|牵挂|心动|羁绊|沉默|眼眶|泪|拥|回头|告别|承诺/,
  },
  {
    kindTokens: ['suspense', 'mystery', 'intrigue', 'politics', '悬疑', '权谋', '暗流', '推理'],
    cueRe: /秘密|暗查|怀疑|试探|局|线索|真相|伏笔|谋算|追踪|诡异|调查|账册|陷阱|内鬼|密信/,
  },
  {
    kindTokens: ['atmosphere', 'scenery', 'scene', 'mood', '氛围', '环境', '景物', '意境'],
    cueRe: /夜色|风雪|细雨|秋雨|雾|残月|油灯|屋檐|长街|寒意|寂静|古庙|雪夜/,
  },
];

const GENERAL_CALIBRATION_KIND_RE =
  /opening|hook|tone|style|voice|atmosphere|prose|user_excerpt|licensed_excerpt|public_domain_excerpt|original_calibration|开篇|开局|语感|文风|定调|试音/i;

const CJK_STOP_BIGRAMS = new Set([
  '这个', '那个', '一个', '什么', '已经', '没有', '可以', '因为', '所以', '他们',
  '我们', '自己', '时候', '东西', '地方', '就是', '不是', '还是', '一种', '一样',
  '不能', '不要', '如果', '但是', '只是', '这里', '那里', '现在', '之后', '之前',
  '里面', '外面', '起来', '出来', '下来', '过去', '过来', '知道', '觉得', '看着',
  '说道', '问道', '其实', '不过', '虽然', '或者', '而且', '然后', '开始', '继续',
  '参考', '风格', '选段', '原文', '语料', '样本', '来源', '片段', '公版', '授权',
]);

export interface NormalizedReferenceItem {
  kind: string;
  title: string;
  text: string;
  source?: string;
}

export type ReferenceAdaptationMode = ReferenceInjectionTrace['mode'];

export interface BookVoiceAssessment {
  established: boolean;
  ownProseChars: number;
  alignmentScore: number;
  reason:
    | 'insufficient_chapters'
    | 'insufficient_prose'
    | 'low_alignment'
    | 'aligned_own_voice'
    | 'mature_serial_prose';
}

export interface AdaptiveReferenceSelection {
  mode: ReferenceAdaptationMode;
  heading: string;
  items: NormalizedReferenceItem[];
  voiceAssessment?: BookVoiceAssessment;
  trace: ReferenceInjectionTrace;
}

const REFERENCE_CEILING_EARLY_CHARS = 3600;
const REFERENCE_CEILING_RECALL_CHARS = 2400;
const REFERENCE_CEILING_SCENE_CHARS = 750;
const MIN_USEFUL_REFERENCE_CHARS = 180;
const MIN_ESTABLISHED_PROSE_CHARS = 800;
const MATURE_SERIAL_PROSE_CHARS = 3600;

function computeInputCharBudget(windowTokens: number): number {
  const remainingAfterOutput = Math.max(0, windowTokens - WRITER_RESERVED_OUTPUT_TOKENS);
  const safetyMarginTokens = Math.min(
    1024,
    Math.floor(windowTokens * 0.08),
    Math.floor(remainingAfterOutput * 0.25),
  );
  return Math.floor((remainingAfterOutput - safetyMarginTokens) * CONSERVATIVE_CHARS_PER_TOKEN);
}

function formatRecentChapterBlock(ch: RecentChapterInput): string {
  const title = ch.title.trim() || `第${ch.chapterNumber}章`;
  return `<<< 第${ch.chapterNumber}章原文开始 | ${title} >>>\n${ch.content}\n<<< 第${ch.chapterNumber}章原文结束 >>>`;
}

/** The first chapter after a volume transition uses a single bridge chapter. */
export function getTargetRecentProseWindow(workspace?: StoryWorkspaceSnapshot): number {
  const savedWindow = workspace?.recentProseWindowChapters;
  if (savedWindow === 1) return 1;
  return savedWindow && savedWindow > 1
    ? Math.min(savedWindow, MAX_RECENT_FULL_CHAPTERS)
    : MAX_RECENT_FULL_CHAPTERS;
}

function getWriterContextBudgetOverride(): number | undefined {
  const raw = process.env.NOVEL_HARNESS_WRITER_CONTEXT_BUDGET_TOKENS?.trim();
  if (!raw || !/^\d+$/.test(raw)) return undefined;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

export function resolveWriterContextBudgetTokens(
  modelName?: string,
  providerType?: ModelProviderType,
): number {
  const override = getWriterContextBudgetOverride();
  if (override !== undefined) return override;
  const name = modelName?.trim().toLowerCase() ?? '';
  if (/^(?:local|standin)(?:[/:.-]|$)/.test(name)) return CONSERVATIVE_UNKNOWN_WINDOW_TOKENS;
  const localRuntime = providerType === 'antigravity_local' ||
    providerType === 'codex_cli' || providerType === 'dsh_sdk';
  if (localRuntime && LOCAL_DEFAULT_MODEL_ALIASES.has(name)) return 65536;
  // Antigravity also accepts these bare Gemini model aliases.
  if (providerType === 'antigravity_local' && /^(?:pro|flash(?:[_-]lite)?)$/.test(name)) return 65536;
  const model = name.split('/').at(-1) ?? '';
  const longContextModel = /^(?:deepseek|qwen|kimi|moonshot|glm)(?:[.:-]|\d|$)|^(?:gpt-[56]|gpt-4o|gpt-4\.1|o[134]|gemini|claude)(?:[.:-]|$)/;
  return longContextModel.test(model) ? 65536 : CONSERVATIVE_UNKNOWN_WINDOW_TOKENS;
}

function formatLegacyTail(chapters: RecentChapterInput[]): string {
  if (chapters.length === 0) return '';
  return chapters
    .slice(-2)
    .map((ch) => `【${ch.title}】\n${ch.content}`)
    .join('\n\n')
    .slice(-LEGACY_RECENT_TAIL_CHARS);
}

function buildBudgetedRecentProse(
  candidates: RecentChapterInput[],
  fullHeading: string,
  getBudget: (includedChapterNumbers: number[], heading: string) => number,
): { heading: string; content: string; includedChapterNumbers: number[] } {
  const blocks = candidates.map(formatRecentChapterBlock);
  // Try the longest suffix first. Its cost includes only memory outside that suffix.
  for (let start = 0; start < candidates.length; start++) {
    const includedChapterNumbers = candidates.slice(start).map((ch) => ch.chapterNumber);
    const content = blocks.slice(start).join('\n\n');
    if (content.length <= getBudget(includedChapterNumbers, fullHeading)) {
      return { heading: fullHeading, content, includedChapterNumbers };
    }
  }

  const latest = candidates.at(-1);
  if (!latest) return { heading: fullHeading, content: '', includedChapterNumbers: [] };

  const title = latest.title.trim() || `第${latest.chapterNumber}章`;
  const header = `<<< 第${latest.chapterNumber}章末尾节选开始（因上下文预算降级，已省去前文） | ${title} >>>\n...`;
  const footer = `\n<<< 第${latest.chapterNumber}章末尾节选结束 >>>`;
  const bodyBudget = getBudget([], DEGRADED_TAIL_PROSE_HEADING) - header.length - footer.length;
  return {
    heading: DEGRADED_TAIL_PROSE_HEADING,
    content: bodyBudget > 0 ? `${header}${latest.content.trim().slice(-bodyBudget)}${footer}` : '',
    includedChapterNumbers: [],
  };
}

function buildTimelineMemory(
  workspace: StoryWorkspaceSnapshot,
  includedChapterNumbers: number[],
  maxChars: number,
): string {
  const fullProse = new Set(includedChapterNumbers);
  const summaryHeading = '【近期章节脉络】';
  const milestoneHeading = '【前卷里程碑】';
  const candidates = workspace.recentSummaries
    .filter((summary) => !fullProse.has(summary.chapterNumber) || summary.manuallyEdited)
    .sort((a, b) => Number(Boolean(b.manuallyEdited)) - Number(Boolean(a.manuallyEdited)) ||
      b.chapterNumber - a.chapterNumber);
  const selected: Array<{ chapterNumber: number; text: string }> = [];
  let summaryChars = summaryHeading.length;
  for (const summary of candidates) {
    const available = maxChars - summaryChars - 1;
    if (available <= 0) break;
    const quotes = summary.keyQuotes?.filter((quote) => !quote.excludedFromPrompt)
      .map((quote) => `[第${quote.chapterNumber}章]「${quote.quote}」`);
    const quotesText = quotes?.length ? `（关键原话：${quotes.join('；')}）` : '';
    const authorTag = summary.manuallyEdited ? '[作者修订] ' : '';
    const line = `- ${authorTag}第${summary.chapterNumber}章《${summary.title}》：${summary.summary}`;
    if (line.length > available && selected.length > 0) continue;
    const text = line.length > available
      ? `${line.slice(0, available - 1)}…`
      : line.length + quotesText.length <= available ? line + quotesText : line;
    selected.push({ chapterNumber: summary.chapterNumber, text });
    summaryChars += text.length + 1;
  }

  const summaryBlock = selected.length
    ? [summaryHeading, ...selected.sort((a, b) => a.chapterNumber - b.chapterNumber).map(({ text }) => text)].join('\n')
    : '';
  const milestoneBudget = maxChars - milestoneHeading.length - 1 -
    (summaryBlock ? summaryBlock.length + 2 : 0);
  let milestones = workspace.volumeMilestonesMd.trim();
  if (milestoneBudget <= 0) {
    milestones = '';
  } else if (milestones.length > milestoneBudget) {
    const start = milestones.length - milestoneBudget;
    const nextParagraph = milestones.indexOf('\n', start);
    milestones = milestones[start - 1] === '\n'
      ? milestones.slice(start)
      : nextParagraph >= 0 ? milestones.slice(nextParagraph + 1) : `…${milestones.slice(start + 1)}`;
    milestones = milestones.trimStart();
  }
  return [milestones && `${milestoneHeading}\n${milestones}`, summaryBlock]
    .filter(Boolean).join('\n\n');
}

function formatCodexEntryForPrompt(entry: CodexEntry): string {
  const aliasText = entry.aliases.length > 0 ? `（又名：${entry.aliases.join('、')}）` : '';
  const statusTag =
    entry.status === 'deceased'
      ? '[已故]'
      : entry.status === 'resolved'
        ? '[已结]'
        : entry.status === 'archived'
          ? '[旧档唤回]'
          : '';
  const lines = [`- [${CATEGORY_LABEL[entry.category]}] ${entry.title}${aliasText}${statusTag}：${entry.summary}`];
  if (!entry.detailStale && entry.detail?.trim()) {
    lines.push(`  细节：${entry.detail.trim()}`);
  }
  const quotes = entry.keyQuotes?.filter((q) => !q.excludedFromPrompt);
  if (quotes?.length) {
    const quoteText = quotes
      .slice(-2)
      .map((q) => `[第${q.chapterNumber}章]「${q.quote}」`)
      .join('；');
    lines.push(`  关键原话：${quoteText}`);
  }
  return lines.join('\n');
}

function extractDistinctiveTerms(text: string, maxTerms = 24): string[] {
  const terms = new Set<string>();
  const clean = text.toLowerCase();

  // Latin tokens >= 3 chars
  for (const m of clean.matchAll(/[a-z0-9_]{3,}/g)) {
    const tok = m[0];
    if (
      tok !== 'public_domain' &&
      tok !== 'licensed_excerpt' &&
      tok !== 'user_excerpt' &&
      tok !== 'original_calibration' &&
      tok !== 'http' &&
      tok !== 'https' &&
      tok !== 'org' &&
      tok !== 'wiki'
    ) {
      terms.add(tok);
    }
    if (terms.size >= maxTerms) return Array.from(terms);
  }

  // CJK segments -> 2-char bigrams (skipping common stop words)
  for (const seg of clean.match(/[\u4e00-\u9fff]{2,}/g) ?? []) {
    if (seg.length <= 4 && !CJK_STOP_BIGRAMS.has(seg)) {
      terms.add(seg);
    }
    for (let i = 0; i <= seg.length - 2; i++) {
      const bi = seg.slice(i, i + 2);
      if (!CJK_STOP_BIGRAMS.has(bi)) {
        terms.add(bi);
      }
      if (terms.size >= maxTerms) return Array.from(terms);
    }
  }
  return Array.from(terms);
}

function extractAnchorLabels(item: NormalizedReferenceItem): string[] {
  const anchors = new Set<string>();
  const addClean = (raw: string) => {
    const t = raw.trim().toLowerCase();
    if (t.length < 2) return;
    if (
      /^(public_domain|local_licensed|user_provided|original_calibration|direct_input|author|register|license|origin|ref|http|https|参考|风格|选段|语料|原文|样本|来源)$/i.test(
        t,
      )
    ) {
      return;
    }
    anchors.add(t);
  };

  for (const m of `${item.title} ${item.source ?? ''}`.matchAll(/《([^》]{2,20})》/g)) {
    addClean(m[1]);
  }
  for (const part of item.title.split(/[·•|丨/()（）—\-:\s]+/)) {
    const stripped = part.replace(/(风格参考|参考原文|本地授权选段|公版选段|原创试音样本)$/g, '');
    addClean(stripped);
  }
  if (item.source) {
    for (const part of item.source.split(/[|/:=·•,，()（）\s]+/)) {
      const stripped = part.replace(/(风格参考|参考原文|语料|选段)$/g, '');
      if (!stripped.startsWith('http') && !stripped.includes('.org')) {
        addClean(stripped);
      }
    }
  }
  return Array.from(anchors);
}

/**
 * Reads `ReferenceBundle.items` (the single authoritative source representation) into a
 * provenance-safe list, strictly excluding bibliographic `catalog_meta`.
 */
export function normalizeWorkspaceReferenceItems(
  bundle: StoryWorkspaceSnapshot['referenceBundle'],
): NormalizedReferenceItem[] {
  if (!bundle || typeof bundle !== 'object' || !Array.isArray(bundle.items)) return [];

  const out: NormalizedReferenceItem[] = [];
  const seen = new Set<string>();
  const push = (item: NormalizedReferenceItem) => {
    const kind = item.kind.trim();
    const title = item.title.trim();
    const text = item.text.trim();
    if (!text) return;
    // Provenance boundary: bibliographic metadata must NEVER be injected as fiction prose reference.
    if (kind.toLowerCase() === 'catalog_meta') return;
    const key = `${kind}::${title}::${text.slice(0, 60)}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({
      kind: kind || 'reference',
      title: title || '参考片段',
      text,
      source: item.source?.trim() || undefined,
    });
  };

  for (const item of bundle.items) {
    if (!item || typeof item.text !== 'string') continue;
    push({
      kind: typeof item.kind === 'string' ? item.kind : 'reference',
      title: typeof item.title === 'string' ? item.title : '参考片段',
      text: item.text,
      source: typeof item.source === 'string' ? item.source : undefined,
    });
  }

  return out;
}

/**
 * Write-time budget-aware segment selector for reference excerpts:
 * a) Full-text first: if the entire excerpt fits within `maxChars`, returns it untouched (no artificial 479-char chop).
 * b) Over-budget complete-paragraph selection: splits along natural paragraph boundaries, scores each complete
 *    paragraph against `focusText` (lexical terms + scene-kind cues, with dialogue/sensory density tie-breaking
 *    instead of blindly returning paragraph 0), and expands across complete paragraph boundaries within budget.
 *    Falls back to sentence splitting only if a single paragraph itself exceeds `maxChars`.
 */
export function selectExcerptSegmentForBudget(
  text: string,
  maxChars: number,
  focusText = '',
  chapterHint = 1,
): string {
  const clean = text.replace(/\r\n/g, '\n').trim();
  const limit = Math.max(0, Math.floor(maxChars)) || 0;
  if (clean.length <= limit) return clean;
  const ellipsis = '...';
  if (limit <= ellipsis.length) return clean.slice(0, limit);
  if (limit <= 2 * ellipsis.length) {
    return `${clean.slice(0, limit - ellipsis.length).trimEnd()}${ellipsis}`;
  }

  const rawParagraphs = clean
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean);

  const units: string[] = [];
  for (const para of rawParagraphs) {
    if (para.length <= limit) {
      units.push(para);
    } else {
      const sentences = para
        .split(/(?<=[。！？!?])/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (sentences.length > 1) {
        units.push(...sentences);
      } else {
        units.push(para);
      }
    }
  }

  const omissionChars = (start: number, end: number) =>
    (start > 0 ? ellipsis.length : 0) + (end < units.length - 1 ? ellipsis.length : 0);

  const lowerFocus = focusText.toLowerCase();
  const focusTerms = extractDistinctiveTerms(focusText, 48);
  const activeCueRegexes = SCENE_KIND_CUES.filter((c) => c.cueRe.test(lowerFocus)).map(
    (c) => c.cueRe,
  );

  let bestIdx = 0;
  let bestRelevance = -1;
  let bestTieScore = -1;

  for (let i = 0; i < units.length; i++) {
    const unit = units[i]!;
    const lowerUnit = unit.toLowerCase();
    let relevance = 0;
    for (const term of focusTerms) {
      if (lowerUnit.includes(term)) relevance += 2;
    }
    for (const cueRe of activeCueRegexes) {
      if (cueRe.test(lowerUnit)) relevance += 3;
    }

    // Stylistic density tie-breaker (dialogue / vivid punctuation / chapter rotation on Ch 2+ when unanchored)
    const hasDialogue = /[“”「」『』]/.test(unit) ? 3 : 0;
    const substantialPara = unit.length >= 45 && unit.length + omissionChars(i, i) <= limit ? 2 : 0;
    const chapterBias =
      chapterHint <= 1
        ? i === 0
          ? 2
          : 0
        : i === (chapterHint - 1) % units.length
          ? 2
          : 0;
    const tieScore = hasDialogue + substantialPara + chapterBias;

    if (
      relevance > bestRelevance ||
      (relevance === bestRelevance && tieScore > bestTieScore)
    ) {
      bestRelevance = relevance;
      bestTieScore = tieScore;
      bestIdx = i;
    }
  }

  let startIdx = bestIdx;
  let endIdx = bestIdx;
  let current = units[bestIdx]!;

  // Expand across complete paragraph/sentence units: forward first for reading flow, then backward
  while (endIdx + 1 < units.length) {
    const candidate = `${current}\n${units[endIdx + 1]!}`;
    if (candidate.length + omissionChars(startIdx, endIdx + 1) > limit) break;
    endIdx++;
    current = candidate;
  }
  while (startIdx - 1 >= 0) {
    const candidate = `${units[startIdx - 1]!}\n${current}`;
    if (candidate.length + omissionChars(startIdx - 1, endIdx) > limit) break;
    startIdx--;
    current = candidate;
  }

  const prefix = startIdx > 0 ? ellipsis : '';
  const suffix = endIdx < units.length - 1 ? ellipsis : '';
  if (current.length + omissionChars(startIdx, endIdx) <= limit) return `${prefix}${current}${suffix}`;

  // Clipping the anchor omits its end even when it is the last unit.
  return `${prefix}${current.slice(0, limit - prefix.length - ellipsis.length).trimEnd()}${ellipsis}`;
}

/**
 * Evaluates whether the book's own prose has actually established its voice, rather than blindly
 * equating `nextChapterNumber >= 3` with voice establishment:
 * - Requires both >= 2 written chapters AND substantial own prose volume (`>= 1000` chars).
 * - Checks actual alignment between existing own prose (`recentChapters` / `recentProseTail`) and
 *   the target creative profile (`soulMd` + `creativeBrief` + `referenceBundle` prose items) via
 *   register cue overlap and distinctive lexical overlap.
 * - Boundary: deterministic heuristic (0 extra hot-path LLM calls); once a long serial accumulates
 *   substantial multi-chapter prose (Ch 5+, >= 3600 chars), respects the book's own grown voice
 *   unless a reader correction explicitly recalls references.
 */
export function assessBookVoiceEstablishment(params: {
  workspace: StoryWorkspaceSnapshot;
  items: NormalizedReferenceItem[];
  nextChapterNumber: number;
  recentProseTail: string;
  recentChaptersCount: number;
  recentChapters?: RecentChapterInput[];
}): BookVoiceAssessment {
  const {
    workspace,
    items,
    nextChapterNumber,
    recentProseTail,
    recentChaptersCount,
    recentChapters,
  } = params;

  const hasFullRecentChapters = Boolean(recentChapters && recentChapters.length > 0);
  const ownProseText = hasFullRecentChapters
    ? recentChapters!
        .map((ch) => ch.content.trim())
        .filter(Boolean)
        .join('\n\n')
    : [recentProseTail.trim(), ...workspace.recentSummaries.map((s) => s.summary)]
        .filter(Boolean)
        .join('\n');
  const ownProseChars = ownProseText.replace(/\s+/g, '').length;
  const chapterCount = Math.max(recentChaptersCount, workspace.recentSummaries.length);

  if (nextChapterNumber < 3 || chapterCount < 2) {
    return {
      established: false,
      ownProseChars,
      alignmentScore: 0,
      reason: 'insufficient_chapters',
    };
  }

  // Enforce substantial prose volume when full recent chapters are available (or when tail is empty)
  if ((hasFullRecentChapters && ownProseChars < MIN_ESTABLISHED_PROSE_CHARS) || ownProseChars < 30) {
    return {
      established: false,
      ownProseChars,
      alignmentScore: 0,
      reason: 'insufficient_prose',
    };
  }

  // Long serials with substantial multi-chapter prose own their voice unless reader correction steers back
  if (nextChapterNumber >= 5 && ownProseChars >= MATURE_SERIAL_PROSE_CHARS) {
    return {
      established: true,
      ownProseChars,
      alignmentScore: 10,
      reason: 'mature_serial_prose',
    };
  }

  // Measure actual alignment between existing own prose and the target register (soul + brief + references)
  const lowerOwn = ownProseText.toLowerCase();
  const targetProfile = [
    workspace.soulMd,
    workspace.creativeBrief ?? '',
    workspace.readerIntent?.sourceQuery ?? '',
    ...(workspace.readerIntent?.confirmedPreferences ?? []),
    ...items.filter((i) => !i.kind.toLowerCase().startsWith('original_calibration'))
      .map((i) => `${i.kind} ${i.title} ${i.text}`),
  ]
    .join('\n')
    .toLowerCase();

  let alignmentScore = 0;
  for (const cue of SCENE_KIND_CUES) {
    const targetHasCue =
      cue.kindTokens.some((tok) => targetProfile.includes(tok)) || cue.cueRe.test(targetProfile);
    if (targetHasCue && cue.cueRe.test(lowerOwn)) {
      alignmentScore += 3;
    }
  }

  const ownTerms = extractDistinctiveTerms(lowerOwn, 48);
  let sharedTerms = 0;
  for (const term of ownTerms) {
    if (targetProfile.includes(term)) sharedTerms++;
  }
  alignmentScore += Math.min(sharedTerms, 8);

  // Require demonstrable alignment (e.g. >= 1 matching register cue OR >= 3 distinctive shared terms)
  if (alignmentScore >= 3) {
    return {
      established: true,
      ownProseChars,
      alignmentScore,
      reason: 'aligned_own_voice',
    };
  }

  return {
    established: false,
    ownProseChars,
    alignmentScore,
    reason: 'low_alignment',
  };
}

function countQueryTermHitsInItem(item: NormalizedReferenceItem, queryText: string): number {
  const queryTerms = extractDistinctiveTerms(queryText, 36);
  if (queryTerms.length === 0) return 0;
  const lowerItem = `${item.title}\n${item.text}`.toLowerCase();
  let hits = 0;
  for (const term of queryTerms) {
    if (lowerItem.includes(term)) hits++;
  }
  return hits;
}

function scoreKindAgainstText(item: NormalizedReferenceItem, lowerText: string): number {
  const kindAndTitle = `${item.kind} ${item.title}`.toLowerCase();
  let score = 0;
  for (const cue of SCENE_KIND_CUES) {
    const itemHasKind = cue.kindTokens.some((tok) => kindAndTitle.includes(tok));
    if (itemHasKind && cue.cueRe.test(lowerText)) {
      score += 24;
    }
  }
  return score;
}

function fidelityWeight(kind: string): number {
  const k = kind.toLowerCase();
  if (k === 'user_excerpt') return 18;
  if (k === 'licensed_excerpt') return 14;
  if (k === 'public_domain_excerpt') return 10;
  if (k.startsWith('original_calibration')) return 6;
  return 8;
}

/**
 * Adapts `workspace.referenceBundle` consumption to actual voice establishment, current scene,
 * reader steering, and remaining context budget (after reserving recent chapters & output tokens):
 * - a) Tries full reference excerpt first whenever remaining budget fits (no rigid 479-char chop!).
 * - b) When over budget, selects the most scene-relevant complete paragraph(s) along paragraph boundaries.
 * - c) Always respects `availableBudgetChars` computed AFTER reserving target recent chapters & 4400 output tokens.
 * - Evaluates own-prose voice maturity via `assessBookVoiceEstablishment` (actual prose volume & register
 *   alignment + reader correction state), not blindly `nextChapterNumber >= 3`.
 */
export function selectAdaptiveReferences(params: {
  workspace: StoryWorkspaceSnapshot;
  nextChapterNumber: number;
  recentProseTail: string;
  recentChaptersCount: number;
  recentChapters?: RecentChapterInput[];
  availableBudgetChars?: number;
  reservedFallbackBudgetChars?: number;
}): AdaptiveReferenceSelection {
  const {
    workspace,
    nextChapterNumber,
    recentProseTail,
    recentChaptersCount,
    recentChapters,
    availableBudgetChars,
    reservedFallbackBudgetChars,
  } = params;
  const items = normalizeWorkspaceReferenceItems(workspace.referenceBundle);
  const withTrace = (
    selection: Omit<AdaptiveReferenceSelection, 'trace'>,
    reason: string,
    budgetChars?: number,
  ): AdaptiveReferenceSelection => ({
    ...selection,
    trace: {
      mode: selection.mode,
      candidateCount: items.length,
      injectedCount: selection.items.length,
      injectedChars: selection.items.reduce((total, item) => total + item.text.length, 0),
      injectedTitles: selection.items.map((item) => item.title),
      injectedKinds: selection.items.map((item) => item.kind),
      reason,
      voiceReason: selection.voiceAssessment?.reason,
      budgetChars,
      chapterNumber: nextChapterNumber,
    },
  });
  if (items.length === 0) {
    return withTrace({ mode: 'none', heading: '', items: [] }, 'no_prose_candidates');
  }

  const activeNotesText = workspace.pendingReaderNotes
    .filter((n) => n.status === 'active')
    .map((n) => `${n.note} ${n.selectedExcerpt ?? ''}`)
    .join('\n');
  const whisperText = workspace.whisperMd?.trim() || '';
  const correctionSignalText = `${activeNotesText}\n${whisperText}`.trim();
  const lowerCorrection = correctionSignalText.toLowerCase();

  const latestSummary = workspace.recentSummaries[workspace.recentSummaries.length - 1]?.summary ?? '';
  const sceneText = `${recentProseTail.slice(-1200)}\n${latestSummary}\n${whisperText}`.trim();
  const lowerScene = sceneText.toLowerCase();
  const briefAndSoul = `${workspace.creativeBrief ?? ''}\n${workspace.soulMd}`.toLowerCase();

  const voiceAssessment = assessBookVoiceEstablishment({
    workspace,
    items,
    nextChapterNumber,
    recentProseTail,
    recentChaptersCount,
    recentChapters,
  });

  const directCorrectionHit = items.some((item) =>
    extractAnchorLabels(item).some((anchor) => lowerCorrection.includes(anchor)),
  );
  const readerCorrectionTriggered =
    correctionSignalText.length > 0 &&
    (directCorrectionHit || READER_CORRECTION_RE.test(correctionSignalText));

  // Resolve real budget (c: reserve recent prose & output first!)
  const resolveBudget = (modeCeiling: number, allowLatestChapterFallback: boolean): number => {
    if (availableBudgetChars === undefined) return modeCeiling;
    const primary = Math.min(modeCeiling, Math.max(0, Math.floor(availableBudgetChars)));
    if (primary >= MIN_USEFUL_REFERENCE_CHARS) return primary;
    if (
      allowLatestChapterFallback &&
      reservedFallbackBudgetChars !== undefined &&
      reservedFallbackBudgetChars >= MIN_USEFUL_REFERENCE_CHARS
    ) {
      // Explicit reader correction under tight 2-chapter budget: keep small slice only if latest chapter + output remain safe
      return Math.min(800, Math.floor(reservedFallbackBudgetChars));
    }
    return 0;
  };

  // (a) Full-excerpt first when it fits remaining budget; (b) complete-paragraph scene selection when over budget
  const fitWithinBudget = (
    ranked: Array<{ item: NormalizedReferenceItem; score: number }>,
    maxCount: number,
    budgetChars: number,
    focusText: string,
  ): NormalizedReferenceItem[] => {
    if (budgetChars < MIN_USEFUL_REFERENCE_CHARS) return [];
    const picked: NormalizedReferenceItem[] = [];
    let usedChars = 0;
    for (const { item } of ranked) {
      if (picked.length >= maxCount) break;
      const overhead = item.kind.length + item.title.length + (item.source?.length ?? 0) + 40;
      const remainingBudget = budgetChars - usedChars - overhead;
      if (remainingBudget < 120) continue;

      // (a) Try keeping the ENTIRE excerpt intact first; (b) only trim to best complete paragraph(s) if over budget!
      const selectedText =
        item.text.length <= remainingBudget
          ? item.text
          : selectExcerptSegmentForBudget(item.text, remainingBudget, focusText, nextChapterNumber);
      const estimatedLen = overhead + selectedText.length;
      if (usedChars + estimatedLen > budgetChars) continue;
      picked.push({ ...item, text: selectedText });
      usedChars += estimatedLen;
    }
    return picked;
  };

  // Mode 1: Reader correction / style-recall explicitly triggered -> recall matching references!
  if (readerCorrectionTriggered) {
    const scored = items
      .map((item) => {
        let score = 0;
        const anchors = extractAnchorLabels(item);
        for (const anchor of anchors) {
          if (lowerCorrection.includes(anchor)) score += 100;
        }
        score += scoreKindAgainstText(item, lowerCorrection) * 1.5;
        const termHits = countQueryTermHitsInItem(item, lowerCorrection);
        score += Math.min(termHits, 5) * 14;
        score += scoreKindAgainstText(item, lowerScene) * 0.4;
        return { item, score, baseTieBreak: fidelityWeight(item.kind) };
      })
      .sort((a, b) => b.score - a.score || b.baseTieBreak - a.baseTieBreak);

    const positive = scored.filter((s) => s.score > 0);
    const pool =
      positive.length > 0
        ? positive
        : scored
            .filter((s) => GENERAL_CALIBRATION_KIND_RE.test(s.item.kind) || fidelityWeight(s.item.kind) >= 8)
            .slice(0, 2);

    const recallBudget = resolveBudget(REFERENCE_CEILING_RECALL_CHARS, true);
    const chosen = fitWithinBudget(pool, 3, recallBudget, `${lowerCorrection}\n${lowerScene}`);
    if (chosen.length === 0) {
      return withTrace({ mode: 'none', heading: '', items: [], voiceAssessment },
        pool.length ? 'budget_exhausted' : 'reader_correction_no_match', recallBudget);
    }
    return withTrace({
      mode: 'reader_correction_recall',
      heading:
        '=== 读者纠偏唤回参考（读者提示回调语感/节奏，请自然吸收其中的气韵与技法融入后续行文，勿照抄参考段落） ===',
      items: chosen,
      voiceAssessment,
    }, 'reader_correction_recalled', recallBudget);
  }

  // Mode 2: Book voice not yet established (early chapters OR thin prose OR low alignment with target register)
  if (!voiceAssessment.established) {
    const earlyFocus = `${lowerScene}\n${briefAndSoul}`;
    const scored = items
      .map((item) => {
        let score = fidelityWeight(item.kind);
        if (nextChapterNumber <= 2 && /opening|hook|开篇|开局|tone|style|voice|语感|文风/i.test(`${item.kind} ${item.title}`)) {
          score += 20;
        }
        score += scoreKindAgainstText(item, earlyFocus);
        const overlap = countQueryTermHitsInItem(item, earlyFocus);
        score += Math.min(overlap, 4) * 6;
        return { item, score };
      })
      .sort((a, b) => b.score - a.score);

    const earlyBudget = resolveBudget(REFERENCE_CEILING_EARLY_CHARS, false);
    const chosen = fitWithinBudget(scored, 3, earlyBudget, earlyFocus);
    if (chosen.length === 0) {
      return withTrace({ mode: 'none', heading: '', items: [], voiceAssessment }, 'budget_exhausted', earlyBudget);
    }
    const heading =
      voiceAssessment.reason === 'low_alignment'
        ? '=== 采风参考语感（前文语感尚未稳定贴合目标气韵，继续提供参考校准，勿照抄参考段落） ==='
        : '=== 采风参考语感（开篇定调阶段参考，仅取节奏气韵与叙事技法，勿照抄参考段落） ===';
    return withTrace({
      mode: 'early_calibration',
      heading,
      items: chosen,
      voiceAssessment,
    }, 'early_calibration_injected', earlyBudget);
  }

  // Mode 3: Book voice genuinely established (sufficient own prose + aligned register) -> book's own prose leads;
  // strictly pull ONLY references clearly relevant to the current scene (irrelevant ones stay 0 tokens).
  const sceneScored = items
    .map((item) => {
      let score = 0;
      const anchors = extractAnchorLabels(item);
      for (const anchor of anchors) {
        if (lowerScene.includes(anchor)) score += 36;
      }
      const kindCueScore = scoreKindAgainstText(item, lowerScene);
      score += kindCueScore;

      const termHits = countQueryTermHitsInItem(item, lowerScene);
      // Require either a semantic/anchor hit OR >= 2 distinctive scene term overlaps to avoid noisy injection.
      if (termHits >= 2 || (score > 0 && termHits >= 1)) {
        score += Math.min(termHits, 5) * 8;
      }
      return { item, score };
    })
    .filter((x) => x.score >= 16)
    .sort((a, b) => b.score - a.score);

  const sceneBudget = resolveBudget(REFERENCE_CEILING_SCENE_CHARS, false);
  const chosen = fitWithinBudget(sceneScored, 2, sceneBudget, lowerScene);
  if (chosen.length === 0) {
    return withTrace({ mode: 'none', heading: '', items: [], voiceAssessment },
      sceneScored.length ? 'budget_exhausted' : 'voice_established_no_scene_match', sceneBudget);
  }
  return withTrace({
    mode: 'established_voice_scene',
    heading:
      '=== 按需场景参考（本书自身语感已立，请以近章正文为主，以下仅作当前场景技法辅助，严禁照搬） ===',
    items: chosen,
    voiceAssessment,
  }, 'scene_triggered_injected', sceneBudget);
}

/**
 * Pure Novelcrafter/NovelAI-style On-Demand Codex Wake-Up algorithm.
 * - Scans ONLY `recentProseTail (1600 chars) + whisperMd + active pendingReaderNotes` so dormant items
 *   in earlier full chapters consume ZERO tokens.
 * - Tier 2 direct hits PENETRATE `archived` entries so old/archived entries can always be recalled on demand!
 * - Tier 3 adjacent fallback strictly excludes `archived` so unmentioned archived entries stay dormant (0 tokens).
 */
export function selectActiveCodexEntries(params: {
  codex: CodexEntry[];
  scanText: string;
  priorityScanText?: string;
  nextChapterNumber: number;
  earliestFullProseChapter?: number;
  maxBudgetChars?: number;
  maxRecentExtras?: number;
}): CodexEntry[] {
  const {
    codex,
    scanText,
    priorityScanText = '',
    nextChapterNumber,
    earliestFullProseChapter = nextChapterNumber,
    maxBudgetChars = DEFAULT_CODEX_BUDGET_CHARS,
    maxRecentExtras = 3,
  } = params;

  const nonArchived = codex.filter((e) => e.status !== 'archived');
  const selected: CodexEntry[] = [];
  const selectedIds = new Set<string>();
  let usedChars = 0;

  const tryAdd = (entry: CodexEntry, force = false): boolean => {
    if (selectedIds.has(entry.id)) return false;
    const entryLen = formatCodexEntryForPrompt(entry).length + 4;
    if (!force && usedChars + entryLen > maxBudgetChars) {
      return false;
    }
    selected.push(entry);
    selectedIds.add(entry.id);
    usedChars += entryLen;
    return true;
  };

  // Tier 1: Core `alwaysActive` protagonist/bond entries (non-archived)
  for (const entry of nonArchived) {
    if (entry.alwaysActive) {
      tryAdd(entry, true);
    }
  }

  // Tier 2: Direct text hit on title or aliases inside scanText — penetrates `archived` for on-demand recall!
  const normalizedPriority = priorityScanText.toLowerCase();
  const normalizedScan = scanText.toLowerCase();
  const matched: Array<{ entry: CodexEntry; priorityHit: boolean }> = [];
  for (const entry of codex) {
    if (selectedIds.has(entry.id)) continue;
    const tokens = [entry.title, ...entry.aliases]
      .map((t) => t.trim())
      .filter((t) => t.length >= 2);
    if (tokens.length === 0) continue;
    const priorityHit =
      normalizedPriority.length > 0 &&
      tokens.some((tok) => normalizedPriority.includes(tok.toLowerCase()));
    const hit = priorityHit || tokens.some((tok) => normalizedScan.includes(tok.toLowerCase()));
    if (hit) {
      matched.push({ entry, priorityHit });
    }
  }
  // Prefer explicit whisper/reader-note recalls first, then most recently mentioned entries
  matched.sort((a, b) => {
    if (a.priorityHit !== b.priorityHit) return a.priorityHit ? -1 : 1;
    return b.entry.lastMentionedChapter - a.entry.lastMentionedChapter;
  });
  for (const { entry, priorityHit } of matched) {
    if (priorityHit) tryAdd(entry);
  }

  // Tier 2.5: Carry unresolved threads established outside the full-prose window.
  const isDistantThread = (entry: CodexEntry) =>
    entry.category === 'thread_anchor' && entry.status === 'active' &&
    entry.introducedChapter > 0 && entry.introducedChapter < earliestFullProseChapter;
  const matchedIds = new Set(matched.map(({ entry }) => entry.id));
  const distantThreads = nonArchived.filter((entry) => isDistantThread(entry) && !matchedIds.has(entry.id))
    .sort((a, b) => a.lastMentionedChapter - b.lastMentionedChapter);
  let distantAdded = 0;
  for (const entry of distantThreads) {
    if (distantAdded >= 2) break;
    if (tryAdd(entry)) distantAdded++;
  }

  for (const { entry, priorityHit } of matched) {
    if (!priorityHit) tryAdd(entry);
  }

  // Tier 3: Supplemental active entries favor history outside the window.
  const recentCandidates = nonArchived
    .filter((entry) => !selectedIds.has(entry.id) && entry.status === 'active' && !isDistantThread(entry) &&
      (entry.lastMentionedChapter >= nextChapterNumber - 1 ||
        (entry.introducedChapter > 0 && entry.introducedChapter < earliestFullProseChapter &&
          entry.lastMentionedChapter >= nextChapterNumber - 3)))
    .sort((a, b) =>
      Number(b.introducedChapter < earliestFullProseChapter) -
        Number(a.introducedChapter < earliestFullProseChapter) ||
      b.lastMentionedChapter - a.lastMentionedChapter,
    );

  let recentAdded = 0;
  for (const entry of recentCandidates) {
    if (recentAdded >= maxRecentExtras) break;
    if (tryAdd(entry)) {
      recentAdded++;
    }
  }

  return selected;
}

/**
 * `dsh`-style reversible Context Assembler Seam.
 * - Zero hardcoded literary dogmas / aesthetic walls in framework code!
 * - Strictly separates byte-identical `stablePrefixPrompt` (`01_soul.md`) for DeepSeek Prefix-Cache
 *   from NovelAI positional weight stack `dynamicUserPrompt` (`03_timeline` -> awakened `02_codex` -> `recent_prose` -> `04_whisper`).
 */
export class ContextAssemblerService extends Service {
  private readonly providers = new Map<string, ContextSliceProvider>();

  constructor(ctx: Context) {
    super(ctx, 'contextAssembler');
  }

  /**
   * Registers an extensible context slice provider with reversible disposal (`ctx.effect` friendly).
   */
  registerSliceProvider(id: string, provider: ContextSliceProvider): () => void {
    this.providers.set(id, provider);
    return () => {
      this.providers.delete(id);
    };
  }

  assemble(params: {
    bookTitle: string;
    nextChapterNumber: number;
    workspace: StoryWorkspaceSnapshot;
    recentProseTail: string;
    recentChapters?: RecentChapterInput[];
    codexBudgetChars?: number;
    modelName?: string;
    providerType?: ModelProviderType;
    contextWindowTokens?: number;
  }): AssembledChapterContext {
    const {
      bookTitle,
      nextChapterNumber,
      workspace,
      recentChapters,
      codexBudgetChars = DEFAULT_CODEX_BUDGET_CHARS,
    } = params;

    const legacyTail =
      params.recentProseTail || (recentChapters ? formatLegacyTail(recentChapters) : '');

    const activeNotesText = workspace.pendingReaderNotes
      .filter((n) => n.status === 'active')
      .map((n) => `${n.note} ${n.selectedExcerpt ?? ''}`)
      .join('\n');

    const priorityScanText = [workspace.whisperMd || '', activeNotesText].join('\n');

    // Keep Codex wake-up scan strictly on the latest ~1600-char tail + whisper + active notes
    // (never full multi-chapter prose), while allowing Tier-2 direct hits to recall archived entries.
    const scanText = [
      legacyTail.slice(-CODEX_SCAN_TAIL_CHARS),
      priorityScanText,
    ].join('\n');

    const slices: ContextSlice[] = [];
    const soulContent = workspace.soulMd.trim();
    if (soulContent) {
      slices.push({
        id: 'core.soul_prefix',
        slot: 'soul_prefix',
        priority: 100,
        content: soulContent,
      });
    }

    // 5. Bottommost NovelAI-style lightweight whisper (`04_whisper.md`, omitted completely when empty!)
    if (workspace.whisperMd.trim()) {
      slices.push({
        id: 'core.whisper_tail',
        slot: 'whisper_tail',
        priority: 10,
        content: workspace.whisperMd.trim(),
      });
    }

    // Collect slices from any dynamically mounted extension providers
    for (const provider of this.providers.values()) {
      const produced = provider({
        bookTitle,
        nextChapterNumber,
        workspace,
        recentProseTail: legacyTail,
      });
      if (!produced) continue;
      if (Array.isArray(produced)) {
        slices.push(...produced);
      } else {
        slices.push(produced);
      }
    }

    const bySlot = (slot: ContextSlot) =>
      slices
        .filter((s) => s.slot === slot && s.content.trim().length > 0)
        .sort((a, b) => b.priority - a.priority)
        .map((s) => s.content.trim())
        .join('\n\n');

    // Keep this prefix book-level so ordinary chapter progression preserves it byte for byte.
    const soulPrefixBody = bySlot('soul_prefix');
    const vibe = workspace.vibeProfile;
    const vibeLine = vibe ? `\n读感定调：${vibe.label}（书名与扉页语域：${vibe.titleStyle}）` : '';
    const creativeBriefText = workspace.creativeBrief?.trim() || '';
    const creativeBriefBlock = creativeBriefText
      ? `\n\n【创作简报 · creative_brief】\n${creativeBriefText}`
      : '';
    const legacyPrefix = `你正在连载长篇中文小说《${bookTitle}》。让人物的选择推动故事，写出这部作品自己的声音。${vibeLine}
需要新配角、新地名、新功法或新物件时，请自然起名并自由发挥，后台助理会自动记入手记防止前后重名或穿帮。
输出格式：直接输出纯净中文正文（禁止 JSON 或前言后记），第一行写 \`# 第X章 章节标题\`，空一行后一气呵成写出 2200~3000 字完整章节。

【本书手记 · 01_soul.md】
${soulPrefixBody}${creativeBriefBlock}`;

    const intent = workspace.readerIntent;
    const stablePrefixPrompt = intent
      ? [
          `你正在连载中文小说《${bookTitle}》。按读者想看的路子写自然、生动、让人入戏的完整章节，顺着已有正文续写。首行用 # 第X章 章节名，空一行后直接写正文。`,
          [
            '=== 读者灵感与偏好（原始原话，请忠实遵循其题材路子、口味与创作方向） ===',
            `原始灵感：${intent.sourceQuery}`,
            ...intent.confirmedPreferences.map((preference) => `- ${preference}`),
          ].join('\n'),
          soulPrefixBody && `=== 01_soul.md（已从正文长出的本书气质与主轴） ===\n${soulPrefixBody}`,
          creativeBriefText && `=== 创作简报 ===\n${creativeBriefText}`,
        ].filter(Boolean).join('\n\n')
      : legacyPrefix;
    const whisperBody = bySlot('whisper_tail');
    const closingLine =
      nextChapterNumber === 1
        ? `现在请直接翻开第 1 章，写下《${bookTitle}》的开篇正文（以 \`# 第1章 标题\` 开头）：`
        : `现在请顺着上文自然续写第 ${nextChapterNumber} 章完整正文（以 \`# 第${nextChapterNumber}章 标题\` 开头）：`;

    const useRecentFull =
      recentChapters !== undefined && getActiveRecentProseMode() === 'recent_full';
    const targetWindow = getTargetRecentProseWindow(workspace);
    const nonEmptyRecentChapters = recentChapters?.filter((ch) => ch.content.trim()) ?? [];
    const targetProseChapters = useRecentFull ? nonEmptyRecentChapters.slice(-targetWindow) : [];
    const activeProseHeading =
      targetWindow === 1 ? VOLUME_SHIFT_PROSE_HEADING : RECENT_FULL_PROSE_HEADING;

    const windowTokens = params.contextWindowTokens === undefined
      ? resolveWriterContextBudgetTokens(params.modelName, params.providerType)
      : getWriterContextBudgetOverride() ?? params.contextWindowTokens;
    const totalInputCharBudget = computeInputCharBudget(windowTokens);
    const timelineBudgetChars = Math.min(MAX_TIMELINE_MEMORY_CHARS, Math.floor(totalInputCharBudget * 0.3));

    const memoryFor = (includedChapterNumbers: number[]) => {
      const timeline = buildTimelineMemory(workspace, includedChapterNumbers, timelineBudgetChars);
      const activeCodex = selectActiveCodexEntries({
        codex: workspace.codex,
        scanText,
        priorityScanText,
        nextChapterNumber,
        earliestFullProseChapter: includedChapterNumbers[0],
        maxBudgetChars: codexBudgetChars,
      });
      const codex = activeCodex.map(formatCodexEntryForPrompt).join('\n');
      return { timeline, activeCodex, codex };
    };

    const extensionTimelineChars = bySlot('timeline_memory').length;
    const extensionCodexChars = bySlot('codex_active').length;
    const fixedPromptChars = stablePrefixPrompt.length + whisperBody.length +
      bySlot('recent_prose').length + closingLine.length + extensionTimelineChars +
      extensionCodexChars + 160;
    const freeCharsAfterProse = (chapters: RecentChapterInput[]) => {
      const { timeline, codex } = memoryFor(chapters.map((ch) => ch.chapterNumber));
      const proseChars = useRecentFull
        ? chapters.map(formatRecentChapterBlock).join('\n\n').length
        : Math.min(LEGACY_RECENT_TAIL_CHARS, legacyTail.trim().length);
      const headingChars = useRecentFull ? activeProseHeading.length : LEGACY_PROSE_HEADING.length;
      return Math.max(0, totalInputCharBudget - fixedPromptChars - headingChars -
        bySlot('reference_pack').length - timeline.length - codex.length - proseChars - 80);
    };

    // 3.5 Adaptive reference bundle consumption: (a) whole excerpt first -> (b) complete paragraph -> (c) reserve recent prose & output
    const referenceSelection = selectAdaptiveReferences({
      workspace,
      nextChapterNumber,
      recentProseTail: legacyTail,
      recentChaptersCount: nonEmptyRecentChapters.length,
      recentChapters: nonEmptyRecentChapters,
      availableBudgetChars: freeCharsAfterProse(targetProseChapters),
      reservedFallbackBudgetChars: freeCharsAfterProse(targetProseChapters.slice(-1)),
    });
    if (referenceSelection.items.length > 0) {
      const refLines = referenceSelection.items
        .map((item) => {
          const sourceText = item.source ? `（来源：${item.source}）` : '';
          const materialTag = item.kind.toLowerCase().startsWith('original_calibration')
            ? '（可选原创试音·非真实原著）'
            : '（真实材料）';
          return `- [${item.kind}]${materialTag} ${item.title}${sourceText}：${item.text}`;
        })
        .join('\n');
      slices.push({
        id: 'core.reference_pack',
        slot: 'reference_pack',
        priority: 50,
        content: refLines,
      });
    }

    const referenceBody = bySlot('reference_pack');
    const refHeading = referenceSelection.heading ||
      '=== 按需参考语感（仅作节奏气韵参考，勿照抄参考段落） ===';
    const remainingProseBudget = (included: number[], heading: string) => {
      const { timeline, codex } = memoryFor(included);
      return Math.max(0, totalInputCharBudget - fixedPromptChars - heading.length -
        timeline.length - codex.length - referenceBody.length -
        (referenceBody ? refHeading.length : 0));
    };
    const legacyProseBudget = useRecentFull ? 0
      : Math.min(LEGACY_RECENT_TAIL_CHARS, remainingProseBudget([], LEGACY_PROSE_HEADING));
    const prose = useRecentFull
      ? buildBudgetedRecentProse(targetProseChapters, activeProseHeading, remainingProseBudget)
      : {
          heading: LEGACY_PROSE_HEADING,
          content: legacyProseBudget > 0 ? legacyTail.trim().slice(-legacyProseBudget) : '',
          includedChapterNumbers: [],
        };

    const { timeline, activeCodex, codex } = memoryFor(prose.includedChapterNumbers);
    if (timeline) {
      slices.push({
        id: 'core.timeline_memory', slot: 'timeline_memory', priority: 80, content: timeline,
      });
    }
    if (codex) {
      slices.push({ id: 'core.codex_active', slot: 'codex_active', priority: 60, content: codex });
    }
    if (prose.content) {
      slices.push({ id: 'core.recent_prose', slot: 'recent_prose', priority: 40, content: prose.content });
    }

    const timelineBody = bySlot('timeline_memory');
    const codexBody = bySlot('codex_active');
    const dynamicSections: string[] = [];

    if (timelineBody) {
      dynamicSections.push(`=== 03_timeline.md（前情脉络） ===\n${timelineBody}`);
    }

    if (codexBody) {
      dynamicSections.push(`=== 02_codex（本章相关手记词条，供参考防穿帮，不必刻意全部塞进本章） ===\n${codexBody}`);
    }

    if (referenceBody) {
      dynamicSections.push(`${refHeading}\n${referenceBody}`);
    }

    const recentProseBody = bySlot('recent_prose');
    if (recentProseBody) {
      dynamicSections.push(`${prose.heading}\n${recentProseBody}`);
    }

    if (whisperBody) {
      dynamicSections.push(`=== 04_whisper.md（轻耳语） ===\n${whisperBody}`);
    }

    dynamicSections.push(closingLine);

    return {
      stablePrefixPrompt,
      dynamicUserPrompt: dynamicSections.join('\n\n'),
      activatedCodexIds: activeCodex.map((e) => e.id),
      activatedCodexTitles: activeCodex.map((e) => e.title),
      slices,
      referenceInjectionTrace: referenceSelection.trace,
    };
  }
}

export const contextAssemblerPlugin = {
  name: 'harness-context-assembler',
  inject: ['pluginRegistry'] as const,
  apply(ctx: Context): void {
    new ContextAssemblerService(ctx);
    const dispose = ctx.pluginRegistry.register({
      id: 'harness-context-assembler',
      name: '上下文切片装配接缝（Codex 按需唤醒）',
      version: '3.0.0',
      category: 'crew',
      description: 'dsh 风格可逆切片注册表 + Novelcrafter 按需唤醒算法 + DeepSeek 前缀缓存友好位置栈。',
      status: 'active',
      cordisService: 'contextAssembler',
    });
    ctx.effect(() => dispose);
  },
};
