import crypto from 'node:crypto';
import { Context, Service } from '@deepseek-ai/cordis';
import type {
  ArchivedVolumeRecord,
  CodexCategory,
  CodexEntry,
  PendingCompactionTask,
  StepTelemetry,
  StoryWorkspaceSnapshot,
  VerifiedQuoteAnchor,
} from '@novel-harness/contracts';
import '@novel-harness/kernel';
import { invokeStructuredJson } from '../utils/llmJson.js';
import {
  STAND_IN_COMPANION_NAME,
  STAND_IN_GUEST_NAMES,
  STAND_IN_LEAD_NAME,
} from './directStreamWriter.js';

declare module '@deepseek-ai/cordis' {
  interface Context {
    asyncScribe: AsyncScribeService;
  }
}

export interface ScribeUpsertItem {
  id?: string;
  category: CodexCategory;
  title: string;
  aliases?: string[];
  summary: string;
  detail?: string;
  keyQuotes?: string[];
  alwaysActive?: boolean;
  status?: CodexEntry['status'];
}

export const MIN_CHAPTERS_FOR_VOLUME_TRANSITION = 8;

export interface ScribeVolumeTransitionSignal {
  shouldTransition: boolean;
  isMajorStageJump?: boolean;
  narrowProseWindow?: boolean;
  compactPreviousChapters?: boolean;
  reason?: string;
  volumeTitle?: string;
}

export interface ScribeExtractionPayload {
  chapterSummary: string;
  emergentSoulMd?: string;
  chapterKeyQuotes?: Array<{ quote: string; note?: string }>;
  codexUpserts: ScribeUpsertItem[];
  wovenReaderNoteIds: string[];
  cliffhangerHook: string;
  volumeTransition?: ScribeVolumeTransitionSignal;
}

interface ChapterMemoryResult {
  workspace: StoryWorkspaceSnapshot;
  volumeTransitionTriggered: boolean;
  pendingCompaction?: PendingCompactionTask;
  addedCodexTitles: string[];
  updatedCodexTitles: string[];
  cliffhangerHook: string;
  telemetrySteps: StepTelemetry[];
}

interface CompactionResult {
  workspace: StoryWorkspaceSnapshot;
  compactionTriggered: boolean;
  archivedVolume?: ArchivedVolumeRecord;
  telemetrySteps: StepTelemetry[];
}

export interface AsyncScribeResult extends ChapterMemoryResult, CompactionResult {}

interface ChapterMemoryParams {
  workspace: StoryWorkspaceSnapshot;
  chapterNumber: number;
  chapterId?: string;
  chapterTitle: string;
  chapterContent: string;
  /** Only backfill the summary and verified quote anchors when newer chapters exist. */
  historicalBackfill?: boolean;
  signal?: AbortSignal;
}

export type QuoteVerificationResult =
  | { verified: true; quote: string; matchMode: 'exact' | 'normalized' }
  | { verified: false };

function normalizeKey(value: string): string {
  return value.trim().toLowerCase().replace(/[\s·\-—《》「」【】()（）]/g, '');
}

function normalizePunctuationChar(ch: string): string {
  if ('“”「」『』"'.includes(ch)) return '"';
  if ('‘’\''.includes(ch)) return '\'';
  if (ch === '，') return ',';
  if (ch === '。') return '.';
  if (ch === '！') return '!';
  if (ch === '？') return '?';
  if (ch === '：') return ':';
  if (ch === '；') return ';';
  if (ch === '—' || ch === '–') return '-';
  if (ch === '（') return '(';
  if (ch === '）') return ')';
  return ch;
}

function buildNormalizedWithMap(text: string): { norm: string; indexMap: number[] } {
  let norm = '';
  const indexMap: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (/\s/.test(ch)) continue;
    norm += normalizePunctuationChar(ch);
    indexMap.push(i);
  }
  return { norm, indexMap };
}

function stripOuterQuoteWrappers(text: string): string {
  const pairs: Array<[string, string]> = [
    ['「', '」'],
    ['『', '』'],
    ['“', '”'],
    ['"', '"'],
    ['‘', '’'],
    ['\'', '\''],
  ];
  let out = text.trim();
  for (const [open, close] of pairs) {
    if (out.startsWith(open) && out.endsWith(close) && out.length > open.length + close.length) {
      out = out.slice(open.length, out.length - close.length).trim();
    }
  }
  return out;
}

/**
 * Deterministic prose verification for model-proposed key quotes:
 * 1. Exact substring match against `chapterContent` -> `'exact'`.
 * 2. Whitespace & punctuation-normalized match with original index map -> slices and backfills
 *    the exact verbatim substring from `chapterContent` (`'normalized'`).
 * 3. Any paraphrased or hallucinated quote not present in `chapterContent` is strictly rejected.
 */
export function verifyQuoteAgainstProse(
  rawQuote: string,
  chapterContent: string,
): QuoteVerificationResult {
  if (!rawQuote || !chapterContent) return { verified: false };
  const trimmed = rawQuote.trim();
  const nonWsLen = trimmed.replace(/\s+/g, '').length;
  if (nonWsLen < 6 || trimmed.length > 180) {
    return { verified: false };
  }

  const candidates = [trimmed];
  const stripped = stripOuterQuoteWrappers(trimmed);
  if (stripped !== trimmed && stripped.replace(/\s+/g, '').length >= 6) {
    candidates.push(stripped);
  }

  // Pass 1: exact match
  for (const cand of candidates) {
    const idx = chapterContent.indexOf(cand);
    if (idx !== -1) {
      return {
        verified: true,
        quote: chapterContent.slice(idx, idx + cand.length),
        matchMode: 'exact',
      };
    }
  }

  // Pass 2: normalized whitespace/punctuation match with source-index backfill
  const { norm: normContent, indexMap } = buildNormalizedWithMap(chapterContent);
  for (const cand of candidates) {
    const { norm: normCand } = buildNormalizedWithMap(cand);
    if (normCand.length < 6) continue;
    const normIdx = normContent.indexOf(normCand);
    if (normIdx !== -1) {
      const origStart = indexMap[normIdx];
      const origEnd = indexMap[normIdx + normCand.length - 1] + 1;
      const verbatim = chapterContent.slice(origStart, origEnd).trim();
      if (verbatim.replace(/\s+/g, '').length >= 6) {
        return {
          verified: true,
          quote: verbatim,
          matchMode: 'normalized',
        };
      }
    }
  }

  return { verified: false };
}

function mergeVerifiedQuotes(
  existing: VerifiedQuoteAnchor[] | undefined,
  incoming: VerifiedQuoteAnchor[],
  maxCount = 6,
): VerifiedQuoteAnchor[] {
  const out: VerifiedQuoteAnchor[] = existing ? structuredClone(existing) : [];
  const seen = new Set(out.map((q) => buildNormalizedWithMap(q.quote).norm));
  for (const q of incoming) {
    const key = buildNormalizedWithMap(q.quote).norm;
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(q);
  }
  out.sort((a, b) => a.chapterNumber - b.chapterNumber);
  return out.slice(-maxCount);
}

function verifyQuoteCandidates(params: {
  candidates: Array<{ quote: string; note?: string }>;
  chapterContent?: string;
  chapterNumber: number;
  chapterId?: string;
  maxCount?: number;
}): VerifiedQuoteAnchor[] {
  const { candidates, chapterContent, chapterNumber, chapterId, maxCount = 3 } = params;
  if (!chapterContent || candidates.length === 0) return [];
  const verified: VerifiedQuoteAnchor[] = [];
  const seen = new Set<string>();
  for (const item of candidates) {
    if (verified.length >= maxCount) break;
    const check = verifyQuoteAgainstProse(item.quote, chapterContent);
    if (!check.verified) continue;
    const key = buildNormalizedWithMap(check.quote).norm;
    if (seen.has(key)) continue;
    seen.add(key);
    verified.push({
      chapterNumber,
      chapterId,
      quote: check.quote,
      note: item.note?.trim() || undefined,
      matchMode: check.matchMode,
    });
  }
  return verified;
}

/**
 * Pure deterministic Codex upsert with smart dedupe (id -> exact/normalized title -> alias overlap):
 * - Completely eliminates the v1/v2 `UNKNOWN_CHARACTER` lock.
 * - Enforces manual-edit precedence: entries marked `manuallyEdited: true` NEVER have their
 *   author-edited text/status overwritten by background Scribe!
 * - Reactivates non-manually-locked `archived` entries when re-encountered in new prose.
 * - Verifies all proposed `keyQuotes` against `chapterContent` before storing with chapter numbers.
 */
export function mergeCodexUpserts(params: {
  existing: CodexEntry[];
  upserts: ScribeUpsertItem[];
  chapterNumber: number;
  chapterId?: string;
  chapterContent?: string;
}): {
  codex: CodexEntry[];
  addedTitles: string[];
  updatedTitles: string[];
} {
  const codex = structuredClone(params.existing);
  const addedTitles: string[] = [];
  const updatedTitles: string[] = [];

  for (const item of params.upserts) {
    const cleanTitle = item.title.trim();
    if (!cleanTitle || cleanTitle.length < 1) continue;
    const normTitle = normalizeKey(cleanTitle);
    const cleanAliases = Array.from(
      new Set((item.aliases ?? []).map((a) => a.trim()).filter((a) => a.length > 0 && a !== cleanTitle)),
    );
    const verifiedQuotes = verifyQuoteCandidates({
      candidates: (item.keyQuotes ?? []).map((q) => ({ quote: q })),
      chapterContent: params.chapterContent,
      chapterNumber: params.chapterNumber,
      chapterId: params.chapterId,
      maxCount: 2,
    });

    const match = codex.find((e) => {
      if (item.id && e.id === item.id) return true;
      if (normalizeKey(e.title) === normTitle) return true;
      if (e.aliases.some((al) => normalizeKey(al) === normTitle)) return true;
      if (cleanAliases.some((al) => normalizeKey(al) === normalizeKey(e.title))) return true;
      return false;
    });

    if (match) {
      match.lastMentionedChapter = Math.max(match.lastMentionedChapter, params.chapterNumber);
      if (verifiedQuotes.length > 0) {
        match.keyQuotes = mergeVerifiedQuotes(match.keyQuotes, verifiedQuotes, 6);
      }

      // Manual-edit precedence: NEVER overwrite human-edited fields or status!
      if (match.manuallyEdited) {
        updatedTitles.push(match.title);
        continue;
      }

      if (item.summary.trim().length > 0) {
        match.summary = item.summary.trim();
      }
      if (item.detail?.trim()) {
        match.detail = item.detail.trim();
        match.detailStale = false;
      }
      if (cleanAliases.length > 0) {
        match.aliases = Array.from(new Set([...match.aliases, ...cleanAliases])).slice(0, 8);
      }
      if (item.status) {
        match.status = item.status;
        if (item.status !== 'archived') {
          match.archivedAtChapter = undefined;
          match.archivedReason = undefined;
        }
      } else if (match.status === 'archived') {
        // Reactivate archived entry when Scribe detects it re-entering the narrative
        match.status = 'active';
        match.archivedAtChapter = undefined;
        match.archivedReason = undefined;
      }
      if (typeof item.alwaysActive === 'boolean') {
        match.alwaysActive = item.alwaysActive;
      }
      updatedTitles.push(match.title);
    } else {
      const created: CodexEntry = {
        id: item.id?.trim() || `cdx_${crypto.randomUUID().slice(0, 8)}`,
        category: item.category,
        title: cleanTitle,
        aliases: cleanAliases,
        summary: item.summary.trim() || '本章新出场设定',
        detail: item.detail?.trim() || undefined,
        keyQuotes: verifiedQuotes.length > 0 ? verifiedQuotes : undefined,
        alwaysActive: Boolean(item.alwaysActive),
        status: item.status ?? 'active',
        introducedChapter: params.chapterNumber,
        lastMentionedChapter: params.chapterNumber,
      };
      codex.push(created);
      addedTitles.push(created.title);
    }
  }

  return { codex, addedTitles, updatedTitles };
}

/**
 * Restores a previously folded volume archive back into `recentSummaries` and unarchives
 * any non-manually-edited Codex entries that were archived at that volume boundary.
 */
export function restoreArchivedVolume(
  workspace: StoryWorkspaceSnapshot,
  archiveId?: string,
): { workspace: StoryWorkspaceSnapshot; restoredVolume: ArchivedVolumeRecord | null } {
  const next = structuredClone(workspace);
  const archives = next.archivedVolumes ?? [];
  if (archives.length === 0) {
    return { workspace: next, restoredVolume: null };
  }

  const targetIdx = archiveId
    ? archives.findIndex((a) => a.id === archiveId)
    : archives.length - 1;
  if (targetIdx < 0) {
    return { workspace: next, restoredVolume: null };
  }

  const [restored] = archives.splice(targetIdx, 1);
  next.archivedVolumes = archives;

  // Restore all folded chapter summaries without overwriting manually edited newer summaries
  const byChapter = new Map(next.recentSummaries.map((s) => [s.chapterNumber, s]));
  for (const s of restored.summaries) {
    if (!byChapter.has(s.chapterNumber)) {
      byChapter.set(s.chapterNumber, structuredClone(s));
    }
  }
  next.recentSummaries = Array.from(byChapter.values()).sort(
    (a, b) => a.chapterNumber - b.chapterNumber,
  );

  // Remove the corresponding milestone line if unchanged inside volumeMilestonesMd
  if (next.volumeMilestonesMd.trim() && restored.milestone.trim()) {
    next.volumeMilestonesMd = next.volumeMilestonesMd
      .split('\n')
      .filter((line) => line.trim() !== restored.milestone.trim())
      .join('\n')
      .trim();
  }

  const previousStatuses = restored.archivedCodexEntries &&
    new Map(restored.archivedCodexEntries.map(({ id, previousStatus }) => [id, previousStatus]));
  for (const entry of next.codex) {
    if (entry.manuallyEdited) continue;
    const legacyMatch =
      typeof entry.archivedAtChapter === 'number' &&
      entry.archivedAtChapter >= restored.fromChapter &&
      entry.archivedAtChapter <= restored.toChapter + 1;
    const previousStatus = previousStatuses
      ? previousStatuses.get(entry.id)
      : legacyMatch ? 'active' : undefined;
    if (entry.status === 'archived' && previousStatus) {
      entry.status = previousStatus;
      entry.archivedAtChapter = undefined;
      entry.archivedReason = undefined;
    }
  }

  return { workspace: next, restoredVolume: restored };
}

function extractSampleQuoteFromProse(chapterContent: string): string | undefined {
  const quoted = chapterContent.match(/“([^”]{8,70})”/);
  if (quoted && quoted[0]) return quoted[0];
  const sentences = chapterContent
    .split(/[。！？\n]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 12 && s.length <= 70);
  return sentences[0];
}

function excerptForStandInSoul(chapterContent: string): string {
  const excerpt = chapterContent.trim().slice(0, 260);
  const sentenceEnd = Math.max(excerpt.lastIndexOf('。'), excerpt.lastIndexOf('！'), excerpt.lastIndexOf('？'));
  return sentenceEnd >= 119 ? excerpt.slice(0, sentenceEnd + 1) : excerpt;
}

function buildStandInScribeExtraction(params: {
  workspace: StoryWorkspaceSnapshot;
  chapterNumber: number;
  chapterTitle: string;
  chapterContent: string;
}): ScribeExtractionPayload {
  const { workspace, chapterNumber, chapterTitle, chapterContent } = params;
  const sampleQuote = extractSampleQuoteFromProse(chapterContent);
  const standInCharacters = [STAND_IN_LEAD_NAME, STAND_IN_COMPANION_NAME, ...STAND_IN_GUEST_NAMES];
  const paragraphs = chapterContent.trim().split(/\n+/);
  const upserts: ScribeUpsertItem[] = [];
  for (const name of standInCharacters) {
    const appearance = paragraphs.find((paragraph) => paragraph.includes(name));
    if (!appearance || workspace.codex.some((entry) => entry.title === name || entry.aliases.includes(name))) {
      continue;
    }
    upserts.push({
      category: 'character',
      title: name,
      aliases: [],
      summary: excerptForStandInSoul(appearance),
      alwaysActive: name === STAND_IN_LEAD_NAME || name === STAND_IN_COMPANION_NAME,
      status: 'active',
    });
  }

  const activeNoteIds = workspace.pendingReaderNotes
    .filter((n) => n.status === 'active' && chapterNumber > n.createdAtChapter)
    .map((n) => n.id);

  return {
    chapterSummary: `第${chapterNumber}章《${chapterTitle}》：${excerptForStandInSoul(chapterContent)}`,
    chapterKeyQuotes: sampleQuote ? [{ quote: sampleQuote, note: '本章关键对白/细节' }] : [],
    codexUpserts: upserts,
    wovenReaderNoteIds: activeNoteIds,
    cliffhangerHook: `长街夜色渐深，下一场变故正在逼近。`,
    volumeTransition: {
      shouldTransition: false,
    },
  };
}

/**
 * Cold-Path Async Scribe + Model-Driven Volume Transition & Recoverable Archival (`after-chapter`).
 * - Runs asynchronously after Chapter N finishes streaming (ZERO blocking for the reader!).
 * - Extracts richer factual summaries, deeper character/world details, and prose-verified verbatim
 *   quotes tagged with chapter numbers (hallucinated quotes are rejected deterministically).
 * - Cancels the rigid 6-chapter automatic cut: volume transition & narrowing the next chapter's
 *   recent-prose window to 1 chapter happen ONLY when the model judges a genuine volume transition.
 * - Preserves full folded summaries in `workspace.archivedVolumes` (100% recoverable archive),
 *   reactivates re-mentioned archived Codex entries, and enforces manual-edit precedence.
 */
export class AsyncScribeService extends Service {
  /** High safety ceiling ONLY to bound unbounded single-volume marathons (never triggers volume shift!). */
  static readonly SAFETY_SUMMARY_CAP = 16;
  static readonly SAFETY_KEEP_RECENT = 8;

  constructor(ctx: Context) {
    super(ctx, 'asyncScribe');
  }

  async processChapter(params: ChapterMemoryParams): Promise<AsyncScribeResult> {
    const memory = await this.extractChapterMemory(params);
    if (!memory.pendingCompaction) return { ...memory, compactionTriggered: false };
    const { pendingCompaction, ...extraction } = memory;
    const compaction = await this.executeCompaction({
      workspace: memory.workspace,
      task: pendingCompaction,
      currentChapterNumber: params.chapterNumber,
      signal: params.signal,
    });
    return {
      ...extraction,
      ...compaction,
      telemetrySteps: [...memory.telemetrySteps, ...compaction.telemetrySteps],
    };
  }

  async extractChapterMemory(params: ChapterMemoryParams): Promise<ChapterMemoryResult> {
    const {
      workspace,
      chapterNumber,
      chapterId,
      chapterTitle,
      chapterContent,
      historicalBackfill = false,
      signal,
    } = params;
    const nextWorkspace = structuredClone(workspace);
    const shouldCrystallizeSoul = !historicalBackfill && !workspace.soulMd.trim() &&
      !workspace.manualEditedFields?.includes('soulMd');
    const telemetrySteps: StepTelemetry[] = [];

    const existingIndex = nextWorkspace.codex
      .map(
        (e) =>
          `- id=${e.id} | [${e.category}] ${e.title}${e.aliases.length ? `(别名:${e.aliases.join('、')})` : ''} | status=${e.status}${e.manuallyEdited ? ' | 人工编辑优先' : ''}`,
      )
      .join('\n');

    const activeNotes = historicalBackfill
      ? '（历史章节补记模式：不得修改当前读者纸条）'
      : nextWorkspace.pendingReaderNotes
          .filter((n) => n.status === 'active')
          .map((n) => `- id=${n.id}：${n.note}`)
          .join('\n');

    const recentContextLines = nextWorkspace.recentSummaries
      .slice(-6)
      .map((s) => `- 第${s.chapterNumber}章《${s.title}》：${s.summary}`)
      .join('\n');

    const stablePrefixPrompt = `你是 Novel Harness v3.0 后台冷路径的「笔记秘书（Async Scribe）」。
你的职责是忠实阅读刚刚完稿的整章正文，帮作者维护充实、可靠、可溯源的连载记忆：
1. \`chapterSummary\`：用 120~260 字平实、无空洞抒情的厚摘要记录本章不可逆事实——关键事件经过、地点、伤势/得失/数字、人物关系或情绪变化、未结悬念与承诺。时间点（如当夜或前夜）、谁下令和谁行动、事件是否已了结（resolved）均以正文明示为准，未完结的伏笔或线索不得记作 resolved。
2. \`chapterKeyQuotes\`（0~2 条）：从本章正文中**一字不差摘录**最值得记住的关键原话（承诺、揭秘、人物脾气或高情绪句）。系统会自动与正文原文逐字核对，改写或编造的原话会被丢弃！
3. \`codexUpserts\`（\`02_codex\` 活态词条增量更新）：
   - 时间点、指令与动作归属及 resolved 状态均以正文明示为准，未完结的伏笔或线索不得标为 resolved。
   - 完全欢迎自由登记新出场的配角/NPC、功法/世界规则、地名势力、情感旧物或线索；
   - 若词条已在「已有词条索引」中存在（包括 \`status=archived\` 的旧词条），请沿用其原 \`id\` 或精确 \`title\` 更新最新状态；标记「人工编辑优先」的词条以作者手写为准；
   - 除了简明 \`summary\`（40~110 字），请补充 \`detail\`（60~180 字充实记忆：人物关系、伤势/持有物、动机承诺、性格细节）以及 0~2 条来自本章正文的原话 \`keyQuotes\`（逐字摘录，不得改写）；
   - 只对极少数核心主角设 \`alwaysActive: true\`，其余一律 \`false\`（按需唤醒）。
4. \`volumeTransition\`（模型判定换卷）：
   - 取消固定章数切卷！仅当本章**真正完成一个大阶段/核心矛盾收束、准备切换大舞台或开启新一卷**时，才把 \`shouldTransition\` 设为 \`true\` 并说明 \`reason\` 与刚落幕这一卷的 \`volumeTitle\`；
   - 每卷至少积累 ${MIN_CHAPTERS_FOR_VOLUME_TRANSITION} 章才可换卷，重大阶段跃迁也须满足门槛；
   - \`narrowProseWindow\` 和 \`compactPreviousChapters\` 默认开启。若新卷仍需常规近章窗口或前章摘要仍需保留，分别设为 \`false\`；
   - 常规推进章一律设为 \`false\`！
5. \`wovenReaderNoteIds\`：若待融入的读者轻纸条意图已在本章自然体现，返回对应 id；否则留空数组。${shouldCrystallizeSoul
  ? '\n6. `emergentSoulMd`：用 120~260 字归纳正文已展现的核心人物关系与性格底色、世界规则与氛围基调、核心矛盾与悬念。忠实描述正文，不补写未展示的设定。'
  : ''}

严格输出合法 JSON（不要 Markdown 代码块围栏或额外说明）。`;

    const dynamicUserPrompt = `【已有 02_codex 词条索引（含已归档旧词条，供更新与防重名）】：
${existingIndex || '（暂无）'}

【近期前情摘要（供判断是否完成阶段收束并换卷）】：
${recentContextLines || '（刚开篇）'}

【当前待融入的读者轻纸条】：
${activeNotes || '（暂无）'}

【刚刚完稿的第 ${chapterNumber} 章 · ${chapterTitle}（全文未截断）】：
${chapterContent}

请输出严格 JSON：
{
  "chapterSummary": "120~260字平实厚摘要（关键事件、地点、伤势得失、关系/情绪变化、未结牵挂）",${shouldCrystallizeSoul
    ? '\n  "emergentSoulMd": "120~260字，从本章正文提炼的本书气质与主轴",'
    : ''}
  "chapterKeyQuotes": [
    { "quote": "从本章正文一字不差摘录的关键原话", "note": "一句话说明为何重要" }
  ],
  "codexUpserts": [
    {
      "id": "若是更新已有词条可填原id，新增词条留空或省略",
      "category": "character | world_power | location_faction | thread_anchor",
      "title": "词条名称（新NPC真名/地名/功法/线索）",
      "aliases": ["文中出现的称呼或简称"],
      "summary": "简明扼要的最新身份与状态（40~110字）",
      "detail": "充实记忆细节：人物关系、持有物/伤势、承诺动机与本阶段变化（60~180字）",
      "keyQuotes": ["从本章正文一字不差摘录的该角色/设定关键原话"],
      "alwaysActive": false,
      "status": "active | resolved | deceased"
    }
  ],
  "wovenReaderNoteIds": [],
  "cliffhangerHook": "一句话概括本章结尾留给读者的牵挂",
  "volumeTransition": {
    "shouldTransition": false,
    "reason": "仅当本章真正收束一卷、下一章将开启新卷新舞台时填原因，否则留空",
    "volumeTitle": "可选：刚落幕这一卷的简短卷名",
    "isMajorStageJump": false,
    "narrowProseWindow": true,
    "compactPreviousChapters": true
  }
}`;

    const validCategories = new Set<CodexCategory>([
      'character',
      'world_power',
      'location_faction',
      'thread_anchor',
    ]);
    const validStatuses = new Set<CodexEntry['status']>(['active', 'resolved', 'deceased']);

    const extracted = await invokeStructuredJson<ScribeExtractionPayload>({
      router: this.ctx.modelRouter,
      pluginId: 'harness.async-scribe.extract',
      role: 'async_scribe',
      stablePrefixPrompt,
      dynamicUserPrompt,
      schemaHint:
        `{ "chapterSummary": string,${shouldCrystallizeSoul ? ' "emergentSoulMd"?: string,' : ''} "chapterKeyQuotes"?: [{ quote, note? }], "codexUpserts": [{ category, title, summary, detail?, keyQuotes?, aliases?, status? }], "wovenReaderNoteIds": string[], "cliffhangerHook": string, "volumeTransition"?: { shouldTransition: boolean, reason?, volumeTitle?, isMajorStageJump?, narrowProseWindow?, compactPreviousChapters? } }`,
      maxTokens: 3600,
      maxRepairRetries: 1,
      lengthTruncationRetry: {
        retryMaxTokens: 6000,
        buildCompactPrompt: (orig) =>
          `${orig}\n\n【紧凑输出重试】上一次请求触发输出长度上限（finish_reason=length）。请减少内部冗长推演，直接输出精炼、完整闭合的合法 JSON：chapterSummary 控制在 100~180 字，codexUpserts 仅列本章最关键的 1~4 项变更，chapterKeyQuotes 与 keyQuotes 各最多 1 条。`,
      },
      signal,
      standInOutputHint: 520,
      standInFallback: () => ({
        ...buildStandInScribeExtraction({
          workspace: nextWorkspace,
          chapterNumber,
          chapterTitle,
          chapterContent,
        }),
        ...(shouldCrystallizeSoul && { emergentSoulMd: excerptForStandInSoul(chapterContent) }),
      }),
      validate: (parsed) => {
        if (typeof parsed.chapterSummary !== 'string' || parsed.chapterSummary.trim().length < 8) {
          return { ok: false, reason: '缺少有效的 chapterSummary' };
        }

        const rawChapterQuotes = Array.isArray(parsed.chapterKeyQuotes)
          ? (parsed.chapterKeyQuotes as Array<Record<string, unknown> | string>)
          : [];
        const chapterKeyQuotes: Array<{ quote: string; note?: string }> = [];
        for (const q of rawChapterQuotes) {
          if (typeof q === 'string' && q.trim()) {
            chapterKeyQuotes.push({ quote: q.trim() });
          } else if (q && typeof q === 'object' && typeof q.quote === 'string' && q.quote.trim()) {
            chapterKeyQuotes.push({
              quote: q.quote.trim(),
              note: typeof q.note === 'string' && q.note.trim() ? q.note.trim() : undefined,
            });
          }
        }

        const rawUpserts = Array.isArray(parsed.codexUpserts)
          ? (parsed.codexUpserts as Array<Record<string, unknown>>)
          : [];
        const codexUpserts: ScribeUpsertItem[] = rawUpserts
          .filter((u) => u && typeof u.title === 'string' && u.title.trim().length > 0)
          .map((u) => ({
            id: typeof u.id === 'string' && u.id.trim() ? u.id.trim() : undefined,
            category:
              typeof u.category === 'string' && validCategories.has(u.category as CodexCategory)
                ? (u.category as CodexCategory)
                : 'character',
            title: String(u.title).trim(),
            aliases: Array.isArray(u.aliases)
              ? u.aliases.filter((a): a is string => typeof a === 'string' && a.trim().length > 0)
              : [],
            summary: typeof u.summary === 'string' ? u.summary.trim() : '',
            detail: typeof u.detail === 'string' && u.detail.trim() ? u.detail.trim() : undefined,
            keyQuotes: Array.isArray(u.keyQuotes)
              ? u.keyQuotes.filter((q): q is string => typeof q === 'string' && q.trim().length > 0)
              : undefined,
            alwaysActive: typeof u.alwaysActive === 'boolean' ? u.alwaysActive : undefined,
            status:
              typeof u.status === 'string' && validStatuses.has(u.status as CodexEntry['status'])
                ? (u.status as CodexEntry['status'])
                : undefined,
          }));

        const wovenReaderNoteIds = Array.isArray(parsed.wovenReaderNoteIds)
          ? parsed.wovenReaderNoteIds.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
          : [];

        const rawVt =
          parsed.volumeTransition && typeof parsed.volumeTransition === 'object'
            ? (parsed.volumeTransition as Record<string, unknown>)
            : undefined;
        const volumeTransition: ScribeVolumeTransitionSignal | undefined = rawVt
          ? {
              shouldTransition: rawVt.shouldTransition === true,
              isMajorStageJump: rawVt.isMajorStageJump === true,
              narrowProseWindow: rawVt.narrowProseWindow !== false,
              compactPreviousChapters: rawVt.compactPreviousChapters !== false,
              reason:
                typeof rawVt.reason === 'string' && rawVt.reason.trim()
                  ? rawVt.reason.trim()
                  : undefined,
              volumeTitle:
                typeof rawVt.volumeTitle === 'string' && rawVt.volumeTitle.trim()
                  ? rawVt.volumeTitle.trim()
                  : undefined,
            }
          : undefined;

        return {
          ok: true,
          value: {
            chapterSummary: parsed.chapterSummary.trim(),
            ...(shouldCrystallizeSoul && typeof parsed.emergentSoulMd === 'string' && {
              emergentSoulMd: parsed.emergentSoulMd.trim(),
            }),
            chapterKeyQuotes,
            codexUpserts,
            wovenReaderNoteIds,
            cliffhangerHook:
              typeof parsed.cliffhangerHook === 'string' && parsed.cliffhangerHook.trim()
                ? parsed.cliffhangerHook.trim()
                : '余波未歇，前路暗流涌动。',
            volumeTransition,
          },
        };
      },
    });

    telemetrySteps.push(...extracted.telemetrySteps);

    const verifiedChapterQuotes = verifyQuoteCandidates({
      candidates: extracted.data.chapterKeyQuotes ?? [],
      chapterContent,
      chapterNumber,
      chapterId,
      maxCount: 2,
    });

    // Historical backfill safety gate: ONLY insert ordered summary + verified verbatim quote anchors!
    // Strictly forbids overwriting current Codex state, touching pendingReaderNotes, or triggering volume shift/archival.
    if (historicalBackfill) {
      const updatedQuoteCodexTitles: string[] = [];
      for (const item of extracted.data.codexUpserts) {
        const cleanTitle = item.title.trim();
        if (!cleanTitle || !item.keyQuotes?.length) continue;
        const normTitle = normalizeKey(cleanTitle);
        const cleanAliases = (item.aliases ?? []).map((a) => a.trim()).filter(Boolean);
        const match = nextWorkspace.codex.find((e) => {
          if (item.id && e.id === item.id) return true;
          if (normalizeKey(e.title) === normTitle) return true;
          if (e.aliases.some((al) => normalizeKey(al) === normTitle)) return true;
          if (cleanAliases.some((al) => normalizeKey(al) === normalizeKey(e.title))) return true;
          return false;
        });
        if (!match) continue;
        const verifiedCodexQuotes = verifyQuoteCandidates({
          candidates: item.keyQuotes.map((q) => ({ quote: q })),
          chapterContent,
          chapterNumber,
          chapterId,
          maxCount: 2,
        });
        if (verifiedCodexQuotes.length > 0) {
          match.keyQuotes = mergeVerifiedQuotes(match.keyQuotes, verifiedCodexQuotes, 6);
          updatedQuoteCodexTitles.push(match.title);
        }
      }

      // If this chapter falls within an already-archived volume range, backfill into that archive in chapter order;
      // otherwise backfill into `recentSummaries` in strict ascending chapterNumber order.
      const targetArchive = (nextWorkspace.archivedVolumes ?? []).find(
        (vol) => chapterNumber >= vol.fromChapter && chapterNumber <= vol.toChapter,
      );
      const summaryBucket = targetArchive ? targetArchive.summaries : nextWorkspace.recentSummaries;
      const existingSummary = summaryBucket.find((s) => s.chapterNumber === chapterNumber);
      const backfilledSummary = existingSummary?.manuallyEdited
        ? {
            ...existingSummary,
            keyQuotes:
              existingSummary.keyQuotes && existingSummary.keyQuotes.length > 0
                ? existingSummary.keyQuotes
                : verifiedChapterQuotes.length > 0
                  ? verifiedChapterQuotes
                  : undefined,
          }
        : {
            chapterNumber,
            title: chapterTitle,
            summary: extracted.data.chapterSummary,
            keyQuotes: verifiedChapterQuotes.length > 0 ? verifiedChapterQuotes : undefined,
          };

      const nextBucket = [
        ...summaryBucket.filter((s) => s.chapterNumber !== chapterNumber),
        backfilledSummary,
      ].sort((a, b) => a.chapterNumber - b.chapterNumber);

      if (targetArchive) {
        targetArchive.summaries = nextBucket;
      } else {
        nextWorkspace.recentSummaries = nextBucket;
      }

      return {
        workspace: nextWorkspace,
        volumeTransitionTriggered: false,
        addedCodexTitles: [],
        updatedCodexTitles: updatedQuoteCodexTitles,
        cliffhangerHook: extracted.data.cliffhangerHook,
        telemetrySteps,
      };
    }

    if (shouldCrystallizeSoul && extracted.data.emergentSoulMd?.trim()) {
      nextWorkspace.soulMd = extracted.data.emergentSoulMd.trim();
      nextWorkspace.soulEmergentFromProse = true;
    }

    // 1. Merge free-growing Codex entries with quote verification & manual-edit precedence
    const merged = mergeCodexUpserts({
      existing: nextWorkspace.codex,
      upserts: extracted.data.codexUpserts,
      chapterNumber,
      chapterId,
      chapterContent,
    });
    nextWorkspace.codex = merged.codex;

    // 2. Deterministically refresh `lastMentionedChapter` AND reactivate re-mentioned archived entries
    const lowerProse = chapterContent.toLowerCase();
    for (const entry of nextWorkspace.codex) {
      const tokens = [entry.title, ...entry.aliases].filter((t) => t.trim().length >= 2);
      if (tokens.some((tok) => lowerProse.includes(tok.toLowerCase()))) {
        entry.lastMentionedChapter = Math.max(entry.lastMentionedChapter, chapterNumber);
        if (entry.status === 'archived' && !entry.manuallyEdited) {
          entry.status = 'active';
          entry.archivedAtChapter = undefined;
          entry.archivedReason = undefined;
        }
      }
    }

    // 3. Mark woven reader notes
    if (extracted.data.wovenReaderNoteIds.length > 0) {
      const wovenSet = new Set(extracted.data.wovenReaderNoteIds);
      for (const note of nextWorkspace.pendingReaderNotes) {
        if (wovenSet.has(note.id)) {
          note.status = 'woven';
        }
      }
    }

    // 4. Record chapter summary with verified verbatim quotes
    const existingSummary = nextWorkspace.recentSummaries.find(
      (s) => s.chapterNumber === chapterNumber,
    );
    const nextSummaryEntry = existingSummary?.manuallyEdited
      ? {
          ...existingSummary,
          keyQuotes:
            existingSummary.keyQuotes && existingSummary.keyQuotes.length > 0
              ? existingSummary.keyQuotes
              : verifiedChapterQuotes.length > 0
                ? verifiedChapterQuotes
                : undefined,
        }
      : {
          chapterNumber,
          title: chapterTitle,
          summary: extracted.data.chapterSummary,
          keyQuotes: verifiedChapterQuotes.length > 0 ? verifiedChapterQuotes : undefined,
        };

    nextWorkspace.recentSummaries = [
      ...nextWorkspace.recentSummaries.filter((s) => s.chapterNumber !== chapterNumber),
      nextSummaryEntry,
    ].sort((a, b) => a.chapterNumber - b.chapterNumber);

    // 5. Decide volume transition, the near-prose window, and archival independently.
    const transition = extracted.data.volumeTransition;
    const lastTransition = nextWorkspace.lastVolumeTransitionChapter;
    const lastArchived = nextWorkspace.archivedVolumes?.at(-1);
    const lastVolumeEnd = lastTransition ?? (lastArchived ? lastArchived.toChapter + 1 : 0);
    const chaptersSinceLastVolume = chapterNumber - lastVolumeEnd;
    const volumeTransitionTriggered = transition?.shouldTransition === true &&
      nextWorkspace.recentSummaries.length >= MIN_CHAPTERS_FOR_VOLUME_TRANSITION &&
      chaptersSinceLastVolume >= MIN_CHAPTERS_FOR_VOLUME_TRANSITION;

    let foldCount = 0;
    if (volumeTransitionTriggered) {
      nextWorkspace.recentProseWindowChapters = transition.narrowProseWindow === false ? undefined : 1;
      nextWorkspace.lastVolumeTransitionChapter = chapterNumber;
      if (transition.compactPreviousChapters !== false) {
        foldCount = nextWorkspace.recentSummaries.length - 1;
      }
    } else {
      if (nextWorkspace.recentProseWindowChapters === 1 && chapterNumber > (lastTransition ?? 0)) {
        delete nextWorkspace.recentProseWindowChapters;
      }
      if (nextWorkspace.recentSummaries.length >= AsyncScribeService.SAFETY_SUMMARY_CAP) {
        foldCount = nextWorkspace.recentSummaries.length - AsyncScribeService.SAFETY_KEEP_RECENT;
      }
    }

    // A new volume boundary can extend an unfinished archive. A safety fold keeps the existing task.
    const previousTask = nextWorkspace.pendingCompaction;
    if (foldCount > 0 && (!previousTask || volumeTransitionTriggered)) {
      const firstChapter = nextWorkspace.recentSummaries[0].chapterNumber;
      nextWorkspace.pendingCompaction = {
        id: previousTask?.id ?? `vol_${crypto.randomUUID().slice(0, 8)}`,
        fromChapter: Math.min(previousTask?.fromChapter ?? firstChapter, firstChapter),
        toChapter: nextWorkspace.recentSummaries[foldCount - 1].chapterNumber,
        foldCount,
        volumeTitle: volumeTransitionTriggered ? transition.volumeTitle : undefined,
        transitionReason: volumeTransitionTriggered ? transition.reason : 'long_volume_safety_archive',
        archiveCodex: volumeTransitionTriggered,
      };
    }

    return {
      workspace: nextWorkspace,
      volumeTransitionTriggered,
      pendingCompaction: nextWorkspace.pendingCompaction,
      addedCodexTitles: merged.addedTitles,
      updatedCodexTitles: merged.updatedTitles,
      cliffhangerHook: extracted.data.cliffhangerHook,
      telemetrySteps,
    };
  }

  async executeCompaction(params: {
    workspace: StoryWorkspaceSnapshot;
    task: PendingCompactionTask;
    currentChapterNumber: number;
    signal?: AbortSignal;
  }): Promise<CompactionResult> {
    const { workspace, currentChapterNumber, signal } = params;
    const task = workspace.pendingCompaction ?? params.task;
    if (task.id !== params.task.id) {
      return { workspace, compactionTriggered: false, telemetrySteps: [] };
    }

    const toFold = workspace.recentSummaries.filter(
      (summary) => summary.chapterNumber >= task.fromChapter && summary.chapterNumber <= task.toChapter,
    );
    const alreadyArchived = workspace.archivedVolumes?.some((volume) => volume.id === task.id);
    if (alreadyArchived || !toFold.length || toFold.length !== task.foldCount ||
        toFold.at(-1)?.chapterNumber !== task.toChapter ||
        toFold.length >= workspace.recentSummaries.length) {
      return {
        workspace: { ...workspace, pendingCompaction: undefined },
        compactionTriggered: false,
        telemetrySteps: [],
      };
    }

    const compacted = await this.compactVolume({ workspace, task, toFold, currentChapterNumber, signal });
    return {
      workspace: {
        ...workspace,
        pendingCompaction: undefined,
        volumeMilestonesMd: compacted.volumeMilestonesMd,
        recentSummaries: compacted.remainingSummaries,
        codex: compacted.compactedCodex,
        archivedVolumes: [...(workspace.archivedVolumes ?? []), compacted.archivedVolume],
      },
      compactionTriggered: true,
      archivedVolume: compacted.archivedVolume,
      telemetrySteps: compacted.telemetrySteps,
    };
  }

  /**
   * Folds completed chapter summaries into a crisp milestone in `volumeMilestonesMd`, stores the full
   * raw folded summaries inside a recoverable `ArchivedVolumeRecord`, and (on volume transitions)
   * gently archives resolved/long-dormant non-core & non-manually-edited Codex entries.
   */
  private async compactVolume(params: {
    workspace: StoryWorkspaceSnapshot;
    currentChapterNumber: number;
    task: PendingCompactionTask;
    toFold: StoryWorkspaceSnapshot['recentSummaries'];
    signal?: AbortSignal;
  }): Promise<{
    volumeMilestonesMd: string;
    remainingSummaries: StoryWorkspaceSnapshot['recentSummaries'];
    compactedCodex: CodexEntry[];
    archivedVolume: ArchivedVolumeRecord;
    telemetrySteps: StepTelemetry[];
  }> {
    const { workspace, currentChapterNumber, task, toFold, signal } = params;
    const { volumeTitle, transitionReason, archiveCodex } = task;
    const foldedNumbers = new Set(toFold.map((summary) => summary.chapterNumber));
    const remainingSummaries = workspace.recentSummaries.filter(
      (summary) => !foldedNumbers.has(summary.chapterNumber),
    );
    const firstCh = toFold[0]?.chapterNumber ?? 1;
    const lastCh = toFold[toFold.length - 1]?.chapterNumber ?? currentChapterNumber;
    const prefixLabel = volumeTitle
      ? `【第${firstCh}~${lastCh}章卷志 · ${volumeTitle}】`
      : `【第${firstCh}~${lastCh}章卷志】`;

    const standInMilestone = `${prefixLabel}${toFold
      .map((s) => s.summary.replace(/第\d+章《[^》]+》：?/, '').slice(0, 38))
      .join('；')}。`;

    const stablePrefixPrompt = `你是长篇小说的「卷志压缩归档员（Codex Compaction）」。
请把下面一卷的章节摘要，浓缩成一段 120~200 字的【不可逆卷志里程碑】：
- 只保留会持续影响后续剧情的硬事实：谁死了/重伤/离场、舞台迁往何处、获得了什么核心机缘或突破、结了什么死仇或关键羁绊、遗留了什么未解悬念；
- 扔掉过程性铺垫和琐碎对话；
- 严格输出合法 JSON：{ "milestone": "120~200字卷志里程碑（不带前缀）" }`;

    const dynamicUserPrompt = `待折叠的第 ${firstCh}~${lastCh} 章摘要：
${toFold
  .map((s) => {
    const quote = s.keyQuotes?.find((anchor) => !anchor.excludedFromPrompt);
    const q = quote ? `（原话：「${quote.quote}」）` : '';
    return `- 第${s.chapterNumber}章《${s.title}》：${s.summary}${q}`;
  })
  .join('\n')}
${transitionReason ? `\n换卷依据：${transitionReason}` : ''}

已有前卷里程碑（避免重复）：
${workspace.volumeMilestonesMd || '（暂无）'}

请输出浓缩里程碑 JSON。`;

    const res = await invokeStructuredJson<string>({
      router: this.ctx.modelRouter,
      pluginId: 'harness.async-scribe.compact',
      role: 'async_scribe',
      stablePrefixPrompt,
      dynamicUserPrompt,
      schemaHint: '{ "milestone": "80~220字不可逆卷志里程碑" }',
      maxTokens: 1200,
      maxRepairRetries: 1,
      lengthTruncationRetry: {
        retryMaxTokens: 2400,
        buildCompactPrompt: (orig) =>
          `${orig}\n\n【紧凑输出重试】请直接输出单行合法 JSON：{ "milestone": "90~160字硬事实里程碑" }，避免冗长思考。`,
      },
      signal,
      standInOutputHint: 160,
      standInFallback: () => standInMilestone,
      validate: (parsed) => {
        if (typeof parsed.milestone !== 'string' || parsed.milestone.trim().length < 20) {
          return { ok: false, reason: '缺少有效的 milestone 折叠内容' };
        }
        return {
          ok: true,
          value: `${prefixLabel}${parsed.milestone.trim().replace(/^【第[\d~-]+章卷志[^】]*】/, '')}`,
        };
      },
    });

    const milestoneLine = res.data.trim();
    const volumeMilestonesMd = [workspace.volumeMilestonesMd.trim(), milestoneLine]
      .filter(Boolean)
      .join('\n');

    // Archive ONLY resolved or long-dormant non-core, non-manually-edited Codex entries (100% recoverable!)
    const archivedCodexEntries: NonNullable<ArchivedVolumeRecord['archivedCodexEntries']> = [];
    const compactedCodex = archiveCodex
      ? workspace.codex.map((entry) => {
          if (entry.alwaysActive || entry.manuallyEdited) return entry;
          if (entry.status === 'resolved') {
            archivedCodexEntries.push({ id: entry.id, previousStatus: entry.status });
            return {
              ...entry,
              status: 'archived' as const,
              archivedAtChapter: currentChapterNumber,
              archivedReason: 'resolved_on_volume_transition',
            };
          }
          if (
            entry.status === 'active' && entry.category !== 'thread_anchor' &&
            currentChapterNumber - entry.lastMentionedChapter >= 8
          ) {
            archivedCodexEntries.push({ id: entry.id, previousStatus: entry.status });
            return {
              ...entry,
              status: 'archived' as const,
              archivedAtChapter: currentChapterNumber,
              archivedReason: 'dormant_on_volume_transition',
            };
          }
          return entry;
        })
      : workspace.codex;

    const archivedVolume: ArchivedVolumeRecord = {
      id: task.id,
      fromChapter: firstCh,
      toChapter: lastCh,
      volumeTitle: volumeTitle || undefined,
      milestone: milestoneLine,
      transitionReason: transitionReason || undefined,
      summaries: structuredClone(toFold),
      archivedCodexEntries,
      archivedAt: new Date().toISOString(),
    };

    return {
      volumeMilestonesMd,
      remainingSummaries,
      compactedCodex,
      archivedVolume,
      telemetrySteps: res.telemetrySteps,
    };
  }
}

export const asyncScribePlugin = {
  name: 'harness-async-scribe',
  inject: ['pluginRegistry', 'modelRouter'] as const,
  apply(ctx: Context): void {
    new AsyncScribeService(ctx);
    const dispose = ctx.pluginRegistry.register({
      id: 'harness-async-scribe',
      name: '后台笔记秘书与模型判定换卷归档插件',
      version: '3.1.0',
      category: 'crew',
      role: 'async_scribe',
      description:
        '冷路径厚摘要、正文核对原话（带章节号）、模型判定换卷并收窄新卷首章近章窗口，保留可恢复归档，支持旧词条按需唤回与人工编辑优先。',
      status: 'active',
      cordisService: 'asyncScribe',
    });
    ctx.effect(() => dispose);
  },
};
