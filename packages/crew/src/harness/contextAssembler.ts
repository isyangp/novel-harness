import { Context, Service } from '@deepseek-ai/cordis';
import type {
  AssembledChapterContext,
  CodexEntry,
  ContextSlice,
  ContextSlot,
  StoryWorkspaceSnapshot,
} from '@novel-harness/contracts';
import '@novel-harness/kernel';

declare module '@deepseek-ai/cordis' {
  interface Context {
    contextAssembler: ContextAssemblerService;
  }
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

/**
 * Pure Novelcrafter/NovelAI-style On-Demand Codex Wake-Up algorithm.
 * Scans ONLY `recentProseTail + whisperMd + active pendingReaderNotes` so dormant items,
 * far-away places, and off-stage props consume ZERO tokens (curing "prop check-in KPI"!).
 */
export function selectActiveCodexEntries(params: {
  codex: CodexEntry[];
  scanText: string;
  nextChapterNumber: number;
  maxBudgetChars?: number;
  maxRecentExtras?: number;
}): CodexEntry[] {
  const {
    codex,
    scanText,
    nextChapterNumber,
    maxBudgetChars = 950,
    maxRecentExtras = 3,
  } = params;

  const nonArchived = codex.filter((e) => e.status !== 'archived');
  const selected: CodexEntry[] = [];
  const selectedIds = new Set<string>();
  let usedChars = 0;

  const tryAdd = (entry: CodexEntry, force = false): boolean => {
    if (selectedIds.has(entry.id)) return false;
    const entryLen = entry.title.length + entry.summary.length + 18;
    if (!force && usedChars + entryLen > maxBudgetChars) {
      return false;
    }
    selected.push(entry);
    selectedIds.add(entry.id);
    usedChars += entryLen;
    return true;
  };

  // Tier 1: Core `alwaysActive` protagonist/bond entries (at most 2, concise)
  for (const entry of nonArchived) {
    if (entry.alwaysActive) {
      tryAdd(entry, true);
    }
  }

  // Tier 2: Direct text hit on title or aliases inside recent prose tail + whisper + active reader notes
  const normalizedScan = scanText.toLowerCase();
  const matched: CodexEntry[] = [];
  for (const entry of nonArchived) {
    if (selectedIds.has(entry.id)) continue;
    const tokens = [entry.title, ...entry.aliases]
      .map((t) => t.trim())
      .filter((t) => t.length >= 2);
    const hit = tokens.some((tok) => normalizedScan.includes(tok.toLowerCase()));
    if (hit) {
      matched.push(entry);
    }
  }
  // Prefer most recently mentioned matches first when budget is tight
  matched.sort((a, b) => b.lastMentionedChapter - a.lastMentionedChapter);
  for (const entry of matched) {
    tryAdd(entry);
  }

  // Tier 3: Immediately adjacent active entries (`lastMentionedChapter >= currentChapter - 1`), capped tightly
  const recentCandidates = nonArchived
    .filter(
      (e) =>
        !selectedIds.has(e.id) &&
        e.status === 'active' &&
        (nextChapterNumber <= 1 || e.lastMentionedChapter >= nextChapterNumber - 1),
    )
    .sort((a, b) => b.lastMentionedChapter - a.lastMentionedChapter);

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
    codexBudgetChars?: number;
  }): AssembledChapterContext {
    const {
      bookTitle,
      nextChapterNumber,
      workspace,
      recentProseTail,
      codexBudgetChars = 950,
    } = params;

    const activeNotesText = workspace.pendingReaderNotes
      .filter((n) => n.status === 'active')
      .map((n) => `${n.note} ${n.selectedExcerpt ?? ''}`)
      .join('\n');

    const scanText = [
      recentProseTail.slice(-1600),
      workspace.whisperMd || '',
      activeNotesText,
    ].join('\n');

    const activeCodex = selectActiveCodexEntries({
      codex: workspace.codex,
      scanText,
      nextChapterNumber,
      maxBudgetChars: codexBudgetChars,
    });

    const slices: ContextSlice[] = [];

    // 1. Topmost byte-identical soul prefix (DeepSeek Prefix-Cache sweet spot!)
    const soulContent = workspace.soulMd.trim();
    slices.push({
      id: 'core.soul_prefix',
      slot: 'soul_prefix',
      priority: 100,
      content: soulContent,
    });

    // 2. Hierarchical timeline memory (`03_timeline.md`: compacted milestones + recent 3~5 chapter summaries)
    const timelineParts: string[] = [];
    if (workspace.volumeMilestonesMd.trim()) {
      timelineParts.push(`【前卷里程碑】\n${workspace.volumeMilestonesMd.trim()}`);
    }
    if (workspace.recentSummaries.length > 0) {
      const recentLines = workspace.recentSummaries
        .map((s) => `- 第${s.chapterNumber}章《${s.title}》：${s.summary}`)
        .join('\n');
      timelineParts.push(`【近期章节脉络】\n${recentLines}`);
    }
    if (timelineParts.length > 0) {
      slices.push({
        id: 'core.timeline_memory',
        slot: 'timeline_memory',
        priority: 80,
        content: timelineParts.join('\n\n'),
      });
    }

    // 3. On-demand awakened Codex entries ONLY (dormant items consume 0 tokens!)
    if (activeCodex.length > 0) {
      const codexLines = activeCodex
        .map((e) => {
          const aliasText = e.aliases.length > 0 ? `（又名：${e.aliases.join('、')}）` : '';
          const statusTag = e.status === 'deceased' ? '[已故]' : e.status === 'resolved' ? '[已结]' : '';
          return `- [${CATEGORY_LABEL[e.category]}] ${e.title}${aliasText}${statusTag}：${e.summary}`;
        })
        .join('\n');
      slices.push({
        id: 'core.codex_active',
        slot: 'codex_active',
        priority: 60,
        content: codexLines,
      });
    }

    // 4. Recent 1~2 chapters verbatim prose tail (~1500 chars) for seamless natural breath
    if (recentProseTail.trim()) {
      slices.push({
        id: 'core.recent_prose',
        slot: 'recent_prose',
        priority: 40,
        content: recentProseTail.trim().slice(-1800),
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
        recentProseTail,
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

    // Neutral, zero-wall, cross-chapter BYTE-IDENTICAL stablePrefixPrompt
    const soulPrefixBody = bySlot('soul_prefix');
    const stablePrefixPrompt = `你正在连载长篇中文小说《${bookTitle}》。请顺着故事与人物自然推进，保持属于这部作品自己的语感与呼吸。
需要新配角、新地名、新功法或新物件时，请自然起名并自由发挥，后台助理会自动记入手记防止前后重名或穿帮。
输出格式：直接输出纯净中文正文（禁止 JSON 或前言后记），第一行写 \`# 第X章 章节标题\`，空一行后一气呵成写出 2200~3000 字完整章节。

【本书手记 · 01_soul.md】
${soulPrefixBody}`;

    const dynamicSections: string[] = [];

    const timelineBody = bySlot('timeline_memory');
    if (timelineBody) {
      dynamicSections.push(`=== 03_timeline.md（前情脉络） ===\n${timelineBody}`);
    }

    const codexBody = bySlot('codex_active');
    if (codexBody) {
      dynamicSections.push(`=== 02_codex（本章相关手记词条，供参考防穿帮，不必刻意全部塞进本章） ===\n${codexBody}`);
    }

    const recentProseBody = bySlot('recent_prose');
    if (recentProseBody) {
      dynamicSections.push(`=== 上文末尾原文（请自然衔接，切勿重复前文已写内容） ===\n${recentProseBody}`);
    }

    const whisperBody = bySlot('whisper_tail');
    if (whisperBody) {
      dynamicSections.push(`=== 04_whisper.md（轻耳语） ===\n${whisperBody}`);
    }

    dynamicSections.push(
      nextChapterNumber === 1
        ? `现在请直接翻开第 1 章，写下《${bookTitle}》的开篇正文（以 \`# 第1章 标题\` 开头）：`
        : `现在请顺着上文自然续写第 ${nextChapterNumber} 章完整正文（以 \`# 第${nextChapterNumber}章 标题\` 开头）：`,
    );

    return {
      stablePrefixPrompt,
      dynamicUserPrompt: dynamicSections.join('\n\n'),
      activatedCodexIds: activeCodex.map((e) => e.id),
      activatedCodexTitles: activeCodex.map((e) => e.title),
      slices,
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
