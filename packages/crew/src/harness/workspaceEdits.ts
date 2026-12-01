import { randomUUID } from 'node:crypto';
import {
  getManualWhisper,
  type CodexEntry,
  type StoryWorkspaceSnapshot,
  type VerifiedQuoteAnchor,
  type WorkspaceCorrectionRecord,
  type WorkspaceManualEditableField,
  type WorkspacePatch,
} from '@novel-harness/contracts';

const manualFieldKinds = {
  soulMd: 'soul',
  creativeBrief: 'brief',
  volumeMilestonesMd: 'milestone',
  whisperMd: 'whisper',
} as const;
const codexFields = ['category', 'title', 'aliases', 'summary', 'detail', 'status', 'alwaysActive'] as const;

function mergeQuoteExclusions(
  current: VerifiedQuoteAnchor[] | undefined,
  incoming: VerifiedQuoteAnchor[] | undefined,
): VerifiedQuoteAnchor[] | undefined {
  if (!incoming) return current;
  return current?.map((quote) => {
    const toggle = incoming.find((candidate) =>
      candidate.chapterNumber === quote.chapterNumber &&
      candidate.chapterId === quote.chapterId &&
      candidate.quote === quote.quote,
    );
    return typeof toggle?.excludedFromPrompt === 'boolean' &&
      toggle.excludedFromPrompt !== Boolean(quote.excludedFromPrompt)
      ? { ...quote, excludedFromPrompt: toggle.excludedFromPrompt }
      : quote;
  });
}

export function applyWorkspacePatch(
  current: StoryWorkspaceSnapshot,
  patch: WorkspacePatch,
  deletedCodexIds: string[] = [],
  deletedSummaryChapters: number[] = [],
): StoryWorkspaceSnapshot {
  const now = new Date().toISOString();
  const corrections: WorkspaceCorrectionRecord[] = [];
  const record = (
    targetKind: WorkspaceCorrectionRecord['targetKind'],
    field: string,
    before: unknown,
    after: unknown,
    targetId?: string,
    chapterNumber?: number,
  ): boolean => {
    if (JSON.stringify(before) === JSON.stringify(after)) return false;
    const asText = (value: unknown) => typeof value === 'string' ? value : JSON.stringify(value);
    corrections.push({
      id: randomUUID(),
      targetKind,
      targetId,
      field,
      beforeValue: asText(before),
      afterValue: asText(after) ?? '',
      actor: 'author',
      source: 'author_notebook',
      chapterNumber,
      createdAt: now,
    });
    return true;
  };

  const codex = new Map(current.codex.map((entry) => [entry.id, entry]));
  const removedCodex = new Set(deletedCodexIds);
  for (const incoming of patch.codex ?? []) {
    if (removedCodex.has(incoming.id)) continue;
    const prev = codex.get(incoming.id);
    const next: CodexEntry = {
      category: 'character', title: '', aliases: [], summary: '', status: 'active',
      introducedChapter: 0, lastMentionedChapter: 0,
      ...prev,
      ...Object.fromEntries(Object.entries(incoming).filter(([, value]) => value !== undefined)),
      id: incoming.id,
      keyQuotes: mergeQuoteExclusions(prev?.keyQuotes, incoming.keyQuotes),
      detailStale: prev?.detailStale,
      manuallyEdited: prev?.manuallyEdited,
      manualUpdatedAt: prev?.manualUpdatedAt,
    };
    const beforeCount = corrections.length;
    for (const field of codexFields) record('codex', field, prev?.[field], next[field], next.id);
    record('codex', 'keyQuotes.excludedFromPrompt', prev?.keyQuotes, next.keyQuotes, next.id);
    if (incoming.detail !== undefined && incoming.detail !== prev?.detail) {
      next.detailStale = false;
    } else if (prev?.detail?.trim() && next.summary !== prev.summary) {
      next.detailStale = true;
    }
    if (corrections.length > beforeCount) {
      next.manuallyEdited = true;
      next.manualUpdatedAt = now;
      if (next.status !== 'archived') {
        next.archivedAtChapter = undefined;
        next.archivedReason = undefined;
      }
    }
    if (incoming.manuallyEdited === false) next.manuallyEdited = false;
    codex.set(next.id, next);
  }
  for (const id of removedCodex) {
    const prev = codex.get(id);
    if (prev && codex.delete(id)) record('codex', 'deleted', prev.title, '', id);
  }

  const summaries = new Map(current.recentSummaries.map((entry) => [entry.chapterNumber, entry]));
  const removedSummaries = new Set(deletedSummaryChapters);
  for (const incoming of patch.recentSummaries ?? []) {
    const chapter = incoming.chapterNumber;
    if (removedSummaries.has(chapter)) continue;
    const prev = summaries.get(chapter);
    const next = {
      chapterNumber: chapter,
      title: incoming.title ?? prev?.title ?? '',
      summary: incoming.summary ?? prev?.summary ?? '',
      keyQuotes: mergeQuoteExclusions(prev?.keyQuotes, incoming.keyQuotes),
      manuallyEdited: prev?.manuallyEdited,
    };
    const beforeCount = corrections.length;
    record('summary', 'title', prev?.title, next.title, String(chapter), chapter);
    record('summary', 'summary', prev?.summary, next.summary, String(chapter), chapter);
    record('summary', 'keyQuotes.excludedFromPrompt', prev?.keyQuotes, next.keyQuotes, String(chapter), chapter);
    if (corrections.length > beforeCount) next.manuallyEdited = true;
    if (incoming.manuallyEdited === false) next.manuallyEdited = false;
    summaries.set(chapter, next);
  }
  for (const chapter of removedSummaries) {
    const prev = summaries.get(chapter);
    if (prev && summaries.delete(chapter)) record('summary', 'deleted', prev.summary, '', String(chapter), chapter);
  }

  const next: StoryWorkspaceSnapshot = {
    ...current,
    codex: [...codex.values()],
    recentSummaries: [...summaries.values()].sort((a, b) => a.chapterNumber - b.chapterNumber),
  };
  const manualFields = new Set(current.manualEditedFields);
  for (const field of Object.keys(manualFieldKinds) as WorkspaceManualEditableField[]) {
    const value = patch[field];
    if (value === undefined) continue;
    if (field === 'whisperMd') {
      const manual = getManualWhisper(current);
      if (value === current.whisperMd || !record('whisper', field, manual, value)) continue;
      const auto = current.autoWhisperMd ??
        (current.manualEditedFields?.includes(field) ? undefined : current.whisperMd || undefined);
      if (value.trim()) manualFields.add(field);
      else manualFields.delete(field);
      next.autoWhisperMd = auto;
      next.whisperMd = [value.trim() ? value : '', auto].filter(Boolean).join('\n');
    } else if (record(manualFieldKinds[field], field, current[field], value)) {
      next[field] = value;
      manualFields.add(field);
    }
  }
  next.manualEditedFields = manualFields.size > 0 ? [...manualFields] : undefined;
  if (patch.referenceBundle !== undefined) next.referenceBundle = patch.referenceBundle;
  if (patch.pendingReaderNotes !== undefined) next.pendingReaderNotes = patch.pendingReaderNotes;
  if (patch.whisperArchive !== undefined) next.whisperArchive = patch.whisperArchive;
  if (corrections.length > 0) next.corrections = [...(current.corrections ?? []), ...corrections].slice(-100);
  return next;
}
