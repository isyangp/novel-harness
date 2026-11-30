import crypto from 'node:crypto';
import { Context, Service } from '@deepseek-ai/cordis';
import type {
  CodexCategory,
  CodexEntry,
  StepTelemetry,
  StoryWorkspaceSnapshot,
} from '@novel-harness/contracts';
import '@novel-harness/kernel';
import { invokeStructuredJson } from '../utils/llmJson.js';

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
  alwaysActive?: boolean;
  status?: CodexEntry['status'];
}

export interface ScribeExtractionPayload {
  chapterSummary: string;
  codexUpserts: ScribeUpsertItem[];
  wovenReaderNoteIds: string[];
  cliffhangerHook: string;
}

export interface AsyncScribeResult {
  workspace: StoryWorkspaceSnapshot;
  compactionTriggered: boolean;
  addedCodexTitles: string[];
  updatedCodexTitles: string[];
  cliffhangerHook: string;
  telemetrySteps: StepTelemetry[];
}

function normalizeKey(value: string): string {
  return value.trim().toLowerCase().replace(/[\s·\-—《》「」【】()（）]/g, '');
}

/**
 * Pure deterministic Codex upsert with smart dedupe (id -> exact/normalized title -> alias overlap).
 * Completely eliminates the v1/v2 `UNKNOWN_CHARACTER` lock: any new named NPC, place, power rule,
 * or thread introduced freely in the prose is cleanly archived without duplicates!
 */
export function mergeCodexUpserts(params: {
  existing: CodexEntry[];
  upserts: ScribeUpsertItem[];
  chapterNumber: number;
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

    const match = codex.find((e) => {
      if (item.id && e.id === item.id) return true;
      if (normalizeKey(e.title) === normTitle) return true;
      if (e.aliases.some((al) => normalizeKey(al) === normTitle)) return true;
      if (cleanAliases.some((al) => normalizeKey(al) === normalizeKey(e.title))) return true;
      return false;
    });

    if (match) {
      if (item.summary.trim().length > 0) {
        match.summary = item.summary.trim();
      }
      if (cleanAliases.length > 0) {
        match.aliases = Array.from(new Set([...match.aliases, ...cleanAliases])).slice(0, 8);
      }
      if (item.status) {
        match.status = item.status;
      }
      if (typeof item.alwaysActive === 'boolean') {
        match.alwaysActive = item.alwaysActive;
      }
      match.lastMentionedChapter = Math.max(match.lastMentionedChapter, params.chapterNumber);
      updatedTitles.push(match.title);
    } else {
      const created: CodexEntry = {
        id: item.id?.trim() || `cdx_${crypto.randomUUID().slice(0, 8)}`,
        category: item.category,
        title: cleanTitle,
        aliases: cleanAliases,
        summary: item.summary.trim() || '本章新出场设定',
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

function buildStandInScribeExtraction(params: {
  workspace: StoryWorkspaceSnapshot;
  chapterNumber: number;
  chapterTitle: string;
  chapterContent: string;
}): ScribeExtractionPayload {
  const { workspace, chapterNumber, chapterTitle, chapterContent } = params;
  const npcPool = ['老陈头', '赵掌柜', '沈三爷', '韩七', '周娘子', '陆执事', '陈阿福', '许九'];
  const mentionedNpc = npcPool.find((n) => chapterContent.includes(n));

  const upserts: ScribeUpsertItem[] = [];
  if (mentionedNpc) {
    upserts.push({
      category: 'character',
      title: mentionedNpc,
      aliases: [],
      summary: `第${chapterNumber}章新登场的街坊/知情配角，在《${chapterTitle}》中传递了城东新动向。`,
      alwaysActive: false,
      status: 'active',
    });
  }

  const activeNoteIds = workspace.pendingReaderNotes
    .filter((n) => n.status === 'active' && chapterNumber > n.createdAtChapter)
    .map((n) => n.id);

  return {
    chapterSummary: `第${chapterNumber}章《${chapterTitle}》：${mentionedNpc ? `${mentionedNpc}带来城中风声，` : ''}局势继续暗中酝酿，主角在夜色中迈出下一步。`,
    codexUpserts: upserts,
    wovenReaderNoteIds: activeNoteIds,
    cliffhangerHook: `长街夜色渐深，下一场变故正在逼近。`,
  };
}

/**
 * Cold-Path Async Scribe + Codex-Style Periodic Volume Compaction (`after-chapter`).
 * - Runs asynchronously after Chapter N finishes streaming (ZERO blocking for the reader!).
 * - Freely registers newly invented NPCs, world/power rules, locations, and threads into `02_codex`
 *   with automatic dedupe (ZERO `UNKNOWN_CHARACTER` errors!).
 * - Automatically triggers Codex-style Compaction whenever `recentSummaries.length >= 6`,
 *   folding the oldest 4 chapters into a 100~150 char irreversible milestone in `volumeMilestonesMd`
 *   and archiving settled/stale Codex entries so 200-chapter serials stay feather-light.
 */
export class AsyncScribeService extends Service {
  static readonly COMPACTION_THRESHOLD = 6;
  static readonly COMPACTION_FOLD_COUNT = 4;

  constructor(ctx: Context) {
    super(ctx, 'asyncScribe');
  }

  async processChapter(params: {
    workspace: StoryWorkspaceSnapshot;
    chapterNumber: number;
    chapterTitle: string;
    chapterContent: string;
    signal?: AbortSignal;
  }): Promise<AsyncScribeResult> {
    const { workspace, chapterNumber, chapterTitle, chapterContent, signal } = params;
    const nextWorkspace = structuredClone(workspace);
    const telemetrySteps: StepTelemetry[] = [];

    const existingIndex = nextWorkspace.codex
      .map(
        (e) =>
          `- id=${e.id} | [${e.category}] ${e.title}${e.aliases.length ? `(别名:${e.aliases.join('、')})` : ''} | status=${e.status}`,
      )
      .join('\n');

    const activeNotes = nextWorkspace.pendingReaderNotes
      .filter((n) => n.status === 'active')
      .map((n) => `- id=${n.id}：${n.note}`)
      .join('\n');

    const stablePrefixPrompt = `你是 Novel Harness v3.0 后台冷路径的「笔记秘书（Async Scribe）」。
你的唯一职责是忠实阅读刚刚完稿的整章正文，帮作者维护两份极轻的手记：
1. \`02_codex\` 活态词条增量更新：
   - **完全欢迎并自由登记正文里新出场的任何有戏份配角/NPC（真名、别名、身份、境界/能力、生死与当前状态）**、新确立的功法/世界规则、新地名势力、新埋或已结的情感小物/线索；
   - 若某人物/设定已在下方「已有词条索引」中存在，请沿用其原 \`id\` 或精确 \`title\` 更新最新状态（如突破境界、重伤、死亡、离场、线索了结），避免重复建档和前后重名！
   - 注意：只对极少数绝对核心主角设 \`alwaysActive: true\`，绝大多数 NPC、地点、功法、旧物一律设为 \`alwaysActive: false\`（让系统按需唤醒，避免刷屏打卡）。
2. \`chapterSummary\`：用 2~3 句平实、无抒情的大白话记录本章不可逆事实（发生了什么、谁出场/受伤/死亡、去了哪、留下了什么牵挂）。
3. \`wovenReaderNoteIds\`：如果下方待融入的读者轻纸条意图已在本章自然体现，返回对应 id；未体现则留空数组，等待后续章节自然融入。

严格输出合法 JSON（不要 Markdown 代码块围栏或额外说明）。`;

    const dynamicUserPrompt = `【已有 02_codex 词条索引（用于更新与防重名）】：
${existingIndex || '（暂无）'}

【当前待融入的读者轻纸条】：
${activeNotes || '（暂无）'}

【刚刚完稿的第 ${chapterNumber} 章 · ${chapterTitle}（全文未截断）】：
${chapterContent}

请输出严格 JSON：
{
  "chapterSummary": "2~3句平实事实摘要（50~110字）",
  "codexUpserts": [
    {
      "id": "若是更新已有词条可填原id，新增词条留空或省略",
      "category": "character | world_power | location_faction | thread_anchor",
      "title": "词条名称（新NPC真名/地名/功法/线索）",
      "aliases": ["文中出现的称呼或简称"],
      "summary": "简明扼要的最新事实与状态（30~90字）",
      "alwaysActive": false,
      "status": "active | resolved | deceased"
    }
  ],
  "wovenReaderNoteIds": [],
  "cliffhangerHook": "一句话概括本章结尾留给读者的牵挂"
}`;

    const validCategories = new Set<CodexCategory>([
      'character',
      'world_power',
      'location_faction',
      'thread_anchor',
    ]);
    const validStatuses = new Set<CodexEntry['status']>(['active', 'resolved', 'deceased', 'archived']);

    const extracted = await invokeStructuredJson<ScribeExtractionPayload>({
      router: this.ctx.modelRouter,
      pluginId: 'harness.async-scribe.extract',
      role: 'async_scribe',
      stablePrefixPrompt,
      dynamicUserPrompt,
      schemaHint:
        '{ "chapterSummary": string, "codexUpserts": [{ category, title, summary, aliases?, status? }], "wovenReaderNoteIds": string[], "cliffhangerHook": string }',
      maxTokens: 1500,
      signal,
      standInOutputHint: 360,
      standInFallback: () =>
        buildStandInScribeExtraction({
          workspace: nextWorkspace,
          chapterNumber,
          chapterTitle,
          chapterContent,
        }),
      validate: (parsed) => {
        if (typeof parsed.chapterSummary !== 'string' || parsed.chapterSummary.trim().length < 8) {
          return { ok: false, reason: '缺少有效的 chapterSummary' };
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
            alwaysActive: typeof u.alwaysActive === 'boolean' ? u.alwaysActive : undefined,
            status:
              typeof u.status === 'string' && validStatuses.has(u.status as CodexEntry['status'])
                ? (u.status as CodexEntry['status'])
                : undefined,
          }));

        const wovenReaderNoteIds = Array.isArray(parsed.wovenReaderNoteIds)
          ? parsed.wovenReaderNoteIds.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
          : [];

        return {
          ok: true,
          value: {
            chapterSummary: parsed.chapterSummary.trim(),
            codexUpserts,
            wovenReaderNoteIds,
            cliffhangerHook:
              typeof parsed.cliffhangerHook === 'string' && parsed.cliffhangerHook.trim()
                ? parsed.cliffhangerHook.trim()
                : '余波未歇，前路暗流涌动。',
          },
        };
      },
    });

    telemetrySteps.push(...extracted.telemetrySteps);

    // 1. Merge free-growing Codex entries cleanly
    const merged = mergeCodexUpserts({
      existing: nextWorkspace.codex,
      upserts: extracted.data.codexUpserts,
      chapterNumber,
    });
    nextWorkspace.codex = merged.codex;

    // 2. Also refresh `lastMentionedChapter` deterministically for any existing entry mentioned in the prose
    const lowerProse = chapterContent.toLowerCase();
    for (const entry of nextWorkspace.codex) {
      if (entry.status === 'archived') continue;
      const tokens = [entry.title, ...entry.aliases].filter((t) => t.trim().length >= 2);
      if (tokens.some((tok) => lowerProse.includes(tok.toLowerCase()))) {
        entry.lastMentionedChapter = Math.max(entry.lastMentionedChapter, chapterNumber);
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

    // 4. Append chapter factual summary (replace if re-taking same chapterNumber)
    nextWorkspace.recentSummaries = [
      ...nextWorkspace.recentSummaries.filter((s) => s.chapterNumber !== chapterNumber),
      {
        chapterNumber,
        title: chapterTitle,
        summary: extracted.data.chapterSummary,
      },
    ].sort((a, b) => a.chapterNumber - b.chapterNumber);

    // 5. Codex-style Periodic Compaction when recentSummaries hits threshold (>= 6)
    let compactionTriggered = false;
    if (nextWorkspace.recentSummaries.length >= AsyncScribeService.COMPACTION_THRESHOLD) {
      const compacted = await this.compactVolume({
        workspace: nextWorkspace,
        currentChapterNumber: chapterNumber,
        signal,
      });
      nextWorkspace.volumeMilestonesMd = compacted.volumeMilestonesMd;
      nextWorkspace.recentSummaries = compacted.remainingSummaries;
      nextWorkspace.codex = compacted.compactedCodex;
      telemetrySteps.push(...compacted.telemetrySteps);
      compactionTriggered = true;
    }

    return {
      workspace: nextWorkspace,
      compactionTriggered,
      addedCodexTitles: merged.addedTitles,
      updatedCodexTitles: merged.updatedTitles,
      cliffhangerHook: extracted.data.cliffhangerHook,
      telemetrySteps,
    };
  }

  /**
   * Codex-style Compaction: folds oldest 4 chapters into a crisp 100~150 char irreversible
   * volume milestone and archives resolved/deceased/stale Codex entries so long serials stay light.
   */
  private async compactVolume(params: {
    workspace: StoryWorkspaceSnapshot;
    currentChapterNumber: number;
    signal?: AbortSignal;
  }): Promise<{
    volumeMilestonesMd: string;
    remainingSummaries: StoryWorkspaceSnapshot['recentSummaries'];
    compactedCodex: CodexEntry[];
    telemetrySteps: StepTelemetry[];
  }> {
    const { workspace, currentChapterNumber, signal } = params;
    const toFold = workspace.recentSummaries.slice(0, AsyncScribeService.COMPACTION_FOLD_COUNT);
    const remainingSummaries = workspace.recentSummaries.slice(AsyncScribeService.COMPACTION_FOLD_COUNT);
    const firstCh = toFold[0]?.chapterNumber ?? 1;
    const lastCh = toFold[toFold.length - 1]?.chapterNumber ?? currentChapterNumber;

    const standInMilestone = `【第${firstCh}~${lastCh}章卷志】${toFold
      .map((s) => s.summary.replace(/第\d+章《[^》]+》：?/, '').slice(0, 34))
      .join('；')}。`;

    const stablePrefixPrompt = `你是长篇小说的「卷志压缩归档员（Codex Compaction）」。
请把下面几章的过程摘要，浓缩成一段 100~150 字的【不可逆卷志里程碑】：
- 只保留会永久影响后续剧情的硬事实：谁死了或重伤、去了哪里、突破了什么境界/得了什么核心机缘、结了什么死仇或关键羁绊；
- 扔掉过程性铺垫和琐碎对话；
- 严格输出合法 JSON：{ "milestone": "100~150字卷志里程碑（不带前缀）" }`;

    const dynamicUserPrompt = `待折叠的第 ${firstCh}~${lastCh} 章摘要：
${toFold.map((s) => `- 第${s.chapterNumber}章《${s.title}》：${s.summary}`).join('\n')}

已有前卷里程碑（避免重复）：
${workspace.volumeMilestonesMd || '（暂无）'}

请输出浓缩里程碑 JSON。`;

    const res = await invokeStructuredJson<string>({
      router: this.ctx.modelRouter,
      pluginId: 'harness.async-scribe.compact',
      role: 'async_scribe',
      stablePrefixPrompt,
      dynamicUserPrompt,
      schemaHint: '{ "milestone": "60~180字不可逆卷志里程碑" }',
      maxTokens: 450,
      signal,
      standInOutputHint: 140,
      standInFallback: () => standInMilestone,
      validate: (parsed) => {
        if (typeof parsed.milestone !== 'string' || parsed.milestone.trim().length < 20) {
          return { ok: false, reason: '缺少有效的 milestone 折叠内容' };
        }
        return {
          ok: true,
          value: `【第${firstCh}~${lastCh}章卷志】${parsed.milestone.trim().replace(/^【第[\d~-]+章卷志】/, '')}`,
        };
      },
    });

    const volumeMilestonesMd = [workspace.volumeMilestonesMd.trim(), res.data.trim()]
      .filter(Boolean)
      .join('\n');

    // Archive resolved or long-dormant non-core Codex entries while keeping `alwaysActive` and active recent ones
    const compactedCodex = workspace.codex.map((entry) => {
      if (entry.alwaysActive) return entry;
      if (entry.status === 'resolved') {
        return { ...entry, status: 'archived' as const };
      }
      if (
        entry.status === 'active' &&
        currentChapterNumber - entry.lastMentionedChapter >= 8
      ) {
        return { ...entry, status: 'archived' as const };
      }
      return entry;
    });

    return {
      volumeMilestonesMd,
      remainingSummaries,
      compactedCodex,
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
      name: '后台笔记秘书与卷志折叠插件',
      version: '3.0.0',
      category: 'crew',
      role: 'async_scribe',
      description: '冷路径自由增量登记新 NPC/世界养成/线索（彻底取消角色 ID 硬锁），满 6 章自动执行 Codex 式卷志折叠归档。',
      status: 'active',
      cordisService: 'asyncScribe',
    });
    ctx.effect(() => dispose);
  },
};
