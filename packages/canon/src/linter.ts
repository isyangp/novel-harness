import crypto from 'node:crypto';
import type {
  ChapterStateDelta,
  ContinuityIssue,
  WorldSnapshot,
} from '@novel-harness/contracts';

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function dedupeStrings(items: string[]): string[] {
  return Array.from(new Set(items.map((x) => x.trim()).filter(Boolean)));
}

/**
 * Pure deterministic WorldSnapshot reducer.
 * Never mutates the previous snapshot so Event-Sourcing and Branch Forking remain immutable.
 */
export function applyStateDelta(
  prev: WorldSnapshot,
  delta: ChapterStateDelta,
  nextChapterNumber: number,
): WorldSnapshot {
  const next: WorldSnapshot = structuredClone(prev);
  next.chapterNumber = nextChapterNumber;

  if (delta.timelineLabel) {
    next.timelineLabel = delta.timelineLabel;
  }
  if (delta.currentSceneLocation) {
    next.currentSceneLocation = delta.currentSceneLocation;
  }
  if (typeof delta.tensionDelta === 'number') {
    next.tensionLevel = clamp(next.tensionLevel + delta.tensionDelta, 10, 100);
  }

  // 1. Add newly created secrets first so characters can reference them
  if (delta.newSecrets?.length) {
    for (const s of delta.newSecrets) {
      const secretId = s.id || `sec_${crypto.randomUUID().slice(0, 8)}`;
      const exists = next.secrets.some((item) => item.id === secretId || item.title === s.title);
      if (!exists) {
        next.secrets.push({
          id: secretId,
          title: s.title,
          content: s.content,
          holderIds: dedupeStrings(s.holderIds),
          originChapter: nextChapterNumber,
          revealedToAll: Boolean(s.revealedToAll),
        });
        for (const holderId of s.holderIds) {
          const char = next.characters.find((c) => c.id === holderId);
          if (char) {
            char.knownSecretIds = dedupeStrings([...char.knownSecretIds, secretId]);
          }
        }
      }
    }
  }

  // 2. Apply character state transitions
  if (delta.characterUpdates?.length) {
    for (const upd of delta.characterUpdates) {
      const char = next.characters.find((c) => c.id === upd.characterId);
      if (!char) continue;

      if (upd.aliveStatus) char.aliveStatus = upd.aliveStatus;
      if (upd.location) char.location = upd.location;
      if (upd.outfit) char.outfit = upd.outfit;
      if (upd.emotionalState) char.emotionalState = upd.emotionalState;
      if (upd.privateAgenda) char.privateAgenda = upd.privateAgenda;

      if (upd.addInjuries?.length) {
        char.injuries = dedupeStrings([...char.injuries, ...upd.addInjuries]);
        if (char.aliveStatus === 'alive') {
          char.aliveStatus = 'injured';
        }
      }
      if (upd.removeInjuries?.length) {
        const removeSet = new Set(upd.removeInjuries);
        char.injuries = char.injuries.filter((inj) => !removeSet.has(inj));
        if (char.injuries.length === 0 && char.aliveStatus === 'injured') {
          char.aliveStatus = 'alive';
        }
      }

      if (upd.addItems?.length) {
        char.heldItems = dedupeStrings([...char.heldItems, ...upd.addItems]);
      }
      if (upd.removeItems?.length) {
        const removeSet = new Set(upd.removeItems);
        char.heldItems = char.heldItems.filter((item) => !removeSet.has(item));
      }

      if (typeof upd.affectionDelta === 'number') {
        char.affection = clamp(char.affection + upd.affectionDelta, -100, 100);
      }

      if (upd.addPublicFacts?.length) {
        char.publicFacts = dedupeStrings([...char.publicFacts, ...upd.addPublicFacts]).slice(-8);
      }

      if (upd.learnSecretIds?.length) {
        char.knownSecretIds = dedupeStrings([...char.knownSecretIds, ...upd.learnSecretIds]);
        for (const secId of upd.learnSecretIds) {
          const sec = next.secrets.find((s) => s.id === secId);
          if (sec && !sec.holderIds.includes(char.id)) {
            sec.holderIds.push(char.id);
          }
        }
      }
    }
  }

  // 3. Global secret reveals
  if (delta.revealSecretIds?.length) {
    const revealSet = new Set(delta.revealSecretIds);
    for (const sec of next.secrets) {
      if (revealSet.has(sec.id)) {
        sec.revealedToAll = true;
        sec.holderIds = next.characters.map((c) => c.id);
        for (const char of next.characters) {
          char.knownSecretIds = dedupeStrings([...char.knownSecretIds, sec.id]);
        }
      }
    }
  }

  // 4. Foreshadowing ledger updates
  if (delta.newForeshadowing?.length) {
    for (const f of delta.newForeshadowing) {
      if (!next.foreshadowing.some((existing) => existing.title === f.title)) {
        next.foreshadowing.push({
          id: `fs_${crypto.randomUUID().slice(0, 8)}`,
          title: f.title,
          description: f.description,
          plantedChapter: nextChapterNumber,
          status: 'open',
        });
      }
    }
  }
  if (delta.resolveForeshadowingIds?.length) {
    for (const res of delta.resolveForeshadowingIds) {
      const target = next.foreshadowing.find((f) => f.id === res.id);
      if (target) {
        target.status = 'resolved';
        target.resolvedChapter = nextChapterNumber;
        target.payoffNote = res.payoffNote;
      }
    }
  }

  // 5. Future beats progression
  if (delta.completedFutureBeatIds?.length) {
    const completedSet = new Set(delta.completedFutureBeatIds);
    for (const beat of next.futureBeats) {
      if (completedSet.has(beat.id)) {
        beat.status = 'completed';
        beat.completedChapter = nextChapterNumber;
      }
    }
  }
  for (const beat of next.futureBeats) {
    if (beat.status === 'pending' && nextChapterNumber > beat.pinnedAtChapter) {
      beat.status = 'weaving';
    }
  }

  // 6. Consume director directives applied in this chapter
  if (delta.consumedDirectiveIds?.length) {
    const consumedSet = new Set(delta.consumedDirectiveIds);
    next.pendingDirectives = next.pendingDirectives.filter((d) => !consumedSet.has(d.id));
  }

  // 7. Rolling compact summary
  if (delta.summaryAddition?.trim()) {
    const prefix = next.recentSummary ? `${next.recentSummary}\n` : '';
    const merged = `${prefix}第${nextChapterNumber}章：${delta.summaryAddition.trim()}`;
    const lines = merged.split('\n');
    next.recentSummary = lines.slice(-6).join('\n');
  }

  return next;
}

/**
 * Deterministic continuity verifier run before canonizing a chapter.
 */
export function lintWorldStateConsistency(
  prev: WorldSnapshot,
  next: WorldSnapshot,
  delta: ChapterStateDelta,
): ContinuityIssue[] {
  const issues: ContinuityIssue[] = [];

  for (const upd of delta.characterUpdates ?? []) {
    const prevChar = prev.characters.find((c) => c.id === upd.characterId);
    if (!prevChar) {
      issues.push({
        code: 'UNKNOWN_CHARACTER',
        severity: 'error',
        message: `状态更新引用了不存在的角色 ID: ${upd.characterId}`,
        characterId: upd.characterId,
      });
      continue;
    }

    // Dead character acting without explicit status change
    if (prevChar.aliveStatus === 'dead' && (!upd.aliveStatus || upd.aliveStatus === 'dead')) {
      if (upd.location && upd.location !== prevChar.location) {
        issues.push({
          code: 'DEAD_CHARACTER_MOVED',
          severity: 'error',
          message: `已死亡角色「${prevChar.name}」在未复活情况下移动至 ${upd.location}`,
          characterId: prevChar.id,
        });
      }
    }

    // Removing an item not held by the character
    if (upd.removeItems?.length) {
      for (const item of upd.removeItems) {
        if (!prevChar.heldItems.includes(item)) {
          issues.push({
            code: 'UNHELD_ITEM_REMOVED',
            severity: 'warning',
            message: `角色「${prevChar.name}」原本并未持有道具「${item}」，无法移除`,
            characterId: prevChar.id,
          });
        }
      }
    }
  }

  // Verify secret integrity in resulting snapshot
  const validSecretIds = new Set(next.secrets.map((s) => s.id));
  for (const char of next.characters) {
    for (const secId of char.knownSecretIds) {
      if (!validSecretIds.has(secId)) {
        issues.push({
          code: 'DANGLING_SECRET_REF',
          severity: 'error',
          message: `角色「${char.name}」引用了不存在的秘密 ID: ${secId}`,
          characterId: char.id,
        });
      }
    }
  }

  return issues;
}
