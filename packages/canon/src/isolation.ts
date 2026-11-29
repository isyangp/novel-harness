import type {
  CharacterPrivateView,
  IsolationAudit,
  WorldSecret,
  WorldSnapshot,
} from '@novel-harness/contracts';

/**
 * Physical code-level character information isolation boundary.
 * Strips all other characters' private agendas and any secret not known to `actorId`.
 */
export function buildCharacterPrivateView(
  snapshot: WorldSnapshot,
  actorId: string,
): CharacterPrivateView {
  const selfState = snapshot.characters.find((c) => c.id === actorId);
  if (!selfState) {
    throw new Error(`Character "${actorId}" not found in WorldSnapshot`);
  }

  const allowedSecretSet = new Set<string>(selfState.knownSecretIds);
  const knownSecrets: WorldSecret[] = [];
  const excludedSecretIds: string[] = [];

  for (const secret of snapshot.secrets) {
    const isAllowed =
      secret.revealedToAll ||
      secret.holderIds.includes(actorId) ||
      allowedSecretSet.has(secret.id);

    if (isAllowed) {
      knownSecrets.push({ ...secret, holderIds: [...secret.holderIds] });
    } else {
      excludedSecretIds.push(secret.id);
    }
  }

  const excludedAgendaActorIds: string[] = [];
  const otherCharactersPublic = snapshot.characters
    .filter((c) => c.id !== actorId)
    .map((c) => {
      if (c.privateAgenda.trim().length > 0) {
        excludedAgendaActorIds.push(c.id);
      }
      return {
        id: c.id,
        name: c.name,
        role: c.role,
        aliveStatus: c.aliveStatus,
        location: c.location,
        outfit: c.outfit,
        injuries: [...c.injuries],
        publicFacts: [...c.publicFacts],
        emotionalState: c.emotionalState,
      };
    });

  const isolationAudit: IsolationAudit = {
    actorId,
    allowedSecretIds: knownSecrets.map((s) => s.id),
    excludedSecretIds,
    excludedAgendaActorIds,
  };

  return {
    actorId: selfState.id,
    actorName: selfState.name,
    role: selfState.role,
    speechStyle: selfState.speechStyle,
    selfState: structuredClone(selfState),
    knownSecrets,
    otherCharactersPublic,
    currentSceneLocation: snapshot.currentSceneLocation,
    timelineLabel: snapshot.timelineLabel,
    recentPublicSummary: snapshot.recentSummary,
    isolationAudit,
  };
}

/**
 * Verifies that an actor's rehearsal output does not accidentally reference
 * secrets that were excluded from their private view.
 */
export function detectSecretLeaks(
  text: string,
  view: CharacterPrivateView,
  snapshot: WorldSnapshot,
): string[] {
  const excludedSet = new Set(view.isolationAudit.excludedSecretIds);
  const leakedTitles: string[] = [];

  for (const secret of snapshot.secrets) {
    if (!excludedSet.has(secret.id)) continue;
    const keyPhrase = secret.title.trim();
    if (keyPhrase.length >= 4 && text.includes(keyPhrase)) {
      leakedTitles.push(secret.title);
    }
  }

  return leakedTitles;
}
