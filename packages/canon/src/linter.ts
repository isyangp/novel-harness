import crypto from 'node:crypto';
import type {
  ChapterMoodPhase,
  ChapterStateDelta,
  ContinuityIssue,
  LivingAnchor,
  MiniArcState,
  UnpaidDebt,
  WorldSnapshot,
} from '@novel-harness/contracts';

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function dedupeStrings(items: string[]): string[] {
  return Array.from(new Set(items.map((x) => x.trim()).filter(Boolean)));
}

/**
 * Pure deterministic 3~5 chapter dual-track wave scheduler:
 * - Ch 1 in arc (or Ch 1..planned-2): build_up (蓄水)
 * - Ch planned-1: escalate (加压)
 * - Ch planned: payoff (清偿)
 * Automatically rolls cleanly into the next Mini-Arc after payoff completes.
 */
export function computeNextMiniArcState(
  prev: MiniArcState | undefined,
  nextChapterNumber: number,
  override?: Partial<MiniArcState>,
): MiniArcState {
  const baseLength = Math.max(3, Math.min(5, override?.plannedArcLength ?? prev?.plannedArcLength ?? 3));

  let arcIndex = prev?.arcIndex ?? 1;
  let chapterInArc: number;

  if (!prev || nextChapterNumber <= 1) {
    arcIndex = 1;
    chapterInArc = Math.max(1, nextChapterNumber);
  } else if (prev.chapterInArc >= prev.plannedArcLength || prev.currentPhase === 'payoff') {
    arcIndex = prev.arcIndex + 1;
    chapterInArc = 1;
  } else {
    chapterInArc = prev.chapterInArc + 1;
  }

  let computedPhase: ChapterMoodPhase;
  if (chapterInArc >= baseLength) {
    computedPhase = 'payoff';
  } else if (chapterInArc === baseLength - 1) {
    computedPhase = 'escalate';
  } else {
    computedPhase = 'build_up';
  }

  return {
    arcIndex: override?.arcIndex ?? arcIndex,
    chapterInArc: override?.chapterInArc ?? chapterInArc,
    plannedArcLength: baseLength,
    currentPhase: override?.currentPhase ?? computedPhase,
    arcGoal:
      override?.arcGoal?.trim() ||
      prev?.arcGoal ||
      (arcIndex === 1
        ? '黄金三章小波浪：立活人与切肤困境 → 危机与实力压迫加码 → 首次硬核破局与情感锚点兑现'
        : `第 ${arcIndex} 卷弧：蓄水埋锚 → 局势与战力加压 → 情绪与债务集中清偿`),
  };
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

  // 8. v2.0 3D Living Canon Ledger (Power Scale + Living Anchors + Unpaid Debts + Mini-Arc Wave)
  const hasV2State =
    Boolean(prev.schemaVersion && prev.schemaVersion >= 2) ||
    Boolean(prev.livingAnchors?.length) ||
    Boolean(prev.unpaidDebts?.length) ||
    Boolean(prev.powerScaleRules?.length) ||
    Boolean(prev.miniArc) ||
    Boolean(delta.powerScaleUpdates?.length) ||
    Boolean(delta.newAnchors?.length) ||
    Boolean(delta.updateAnchors?.length) ||
    Boolean(delta.newDebts?.length) ||
    Boolean(delta.resolveDebtIds?.length) ||
    Boolean(delta.miniArcUpdate);

  if (hasV2State) {
    next.schemaVersion = Math.max(prev.schemaVersion ?? 1, 2);

    // 8a. Hard world & power scale rules
    const prevPowerRules = next.powerScaleRules ?? [];
    if (delta.powerScaleUpdates?.length) {
      next.powerScaleRules = dedupeStrings([...prevPowerRules, ...delta.powerScaleUpdates]).slice(-12);
    } else if (!next.powerScaleRules) {
      next.powerScaleRules = [];
    }

    // 8b. Living emotional/sensory anchors (rolling compact ledger)
    const anchors: LivingAnchor[] = next.livingAnchors ? [...next.livingAnchors] : [];
    if (delta.newAnchors?.length) {
      for (const item of delta.newAnchors) {
        const cleanLabel = item.label.trim();
        if (!cleanLabel) continue;
        if (!anchors.some((a) => a.label === cleanLabel || (item.id && a.id === item.id))) {
          anchors.push({
            id: item.id || `anc_${crypto.randomUUID().slice(0, 8)}`,
            label: cleanLabel,
            emotionalWeight: item.emotionalWeight.trim() || '承载角色温度与执念的具体细节',
            introducedChapter: nextChapterNumber,
            status: 'active',
          });
        }
      }
    }
    if (delta.updateAnchors?.length) {
      for (const upd of delta.updateAnchors) {
        const target = anchors.find(
          (a) => a.id === upd.idOrLabel || a.label === upd.idOrLabel || a.label.includes(upd.idOrLabel),
        );
        if (target) {
          if (upd.callback) target.lastCallbackChapter = nextChapterNumber;
          if (upd.status) target.status = upd.status;
        }
      }
    }
    // Keep all active anchors (up to 7 most recent) plus recent settled ones (max 10 total)
    const activeAnchors = anchors.filter((a) => a.status === 'active').slice(-7);
    const settledAnchors = anchors.filter((a) => a.status !== 'active').slice(-3);
    next.livingAnchors = [...activeAnchors, ...settledAnchors];

    // 8c. Unpaid debts (thrill / emotional / mystery)
    const debts: UnpaidDebt[] = next.unpaidDebts ? [...next.unpaidDebts] : [];
    if (delta.newDebts?.length) {
      for (const d of delta.newDebts) {
        const cleanSummary = d.summary.trim();
        if (!cleanSummary) continue;
        if (!debts.some((existing) => existing.summary === cleanSummary || (d.id && existing.id === d.id))) {
          const clampedIntensity = clamp(Math.round(d.intensity ?? 3), 1, 5) as 1 | 2 | 3 | 4 | 5;
          debts.push({
            id: d.id || `debt_${crypto.randomUUID().slice(0, 8)}`,
            kind: d.kind,
            summary: cleanSummary,
            createdChapter: nextChapterNumber,
            intensity: clampedIntensity,
            resolved: false,
          });
        }
      }
    }
    if (delta.resolveDebtIds?.length) {
      const resolveSet = new Set(delta.resolveDebtIds);
      for (const d of debts) {
        if (resolveSet.has(d.id) || resolveSet.has(d.summary)) {
          d.resolved = true;
        }
      }
    }
    const openDebts = debts.filter((d) => !d.resolved).slice(-8);
    const closedDebts = debts.filter((d) => d.resolved).slice(-4);
    next.unpaidDebts = [...openDebts, ...closedDebts];

    // 8d. Mini-Arc wave progression
    next.miniArc = computeNextMiniArcState(prev.miniArc, nextChapterNumber, delta.miniArcUpdate);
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
