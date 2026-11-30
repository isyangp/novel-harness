import { Context, Service } from '@deepseek-ai/cordis';
import { buildCharacterPrivateView } from '@novel-harness/canon';
import type {
  ChapterNode,
  CharacterSecretDiary,
  CodexEntry,
  StepTelemetry,
  WorldSnapshot,
} from '@novel-harness/contracts';
import '@novel-harness/kernel';
import { invokeStructuredJson } from '../utils/llmJson.js';

declare module '@deepseek-ai/cordis' {
  interface Context {
    offstageActor: OffstageActorService;
  }
}

export interface OnDemandActorWhisperResult {
  diaries: CharacterSecretDiary[];
  fromCache: boolean;
  telemetrySteps: StepTelemetry[];
}

/**
 * Dormant Extension Plugin (`ext-offstage-actor`, status: 'standby').
 * - NEVER invoked during default chapter writing or normal Reader Mode (0 tokens, 0 latency!).
 * - Invoked ONLY when a Root-mode user explicitly clicks「角色心声」on a specific chapter.
 * - Uses physical information isolation (stripping unrelated characters' private agendas/secrets)
 *   and caches results on the chapter node so repeat views are instant.
 */
export class OffstageActorService extends Service {
  constructor(ctx: Context) {
    super(ctx, 'offstageActor');
  }

  async generateForChapter(params: {
    chapter: ChapterNode;
    snapshot: WorldSnapshot;
    signal?: AbortSignal;
  }): Promise<OnDemandActorWhisperResult> {
    const { chapter, snapshot, signal } = params;

    // Return cached whispers immediately if already generated on demand
    if (chapter.secretDiaries && chapter.secretDiaries.length > 0) {
      return {
        diaries: chapter.secretDiaries,
        fromCache: true,
        telemetrySteps: [],
      };
    }

    const telemetrySteps: StepTelemetry[] = [];
    const diaries: CharacterSecretDiary[] = [];
    const ws = snapshot.workspace;

    // Select 1~2 non-protagonist characters who actually appeared in this chapter
    const candidates: Array<{
      id: string;
      name: string;
      role: CharacterSecretDiary['role'];
      privateContext: string;
    }> = [];

    if (ws && ws.codex.length > 0) {
      const allCharEntries = ws.codex.filter((e: CodexEntry) => e.category === 'character');
      const nonArchivedChars = allCharEntries.filter((e) => e.status !== 'archived');
      const primaryLead =
        nonArchivedChars.find((e) => e.alwaysActive) ??
        nonArchivedChars[0] ??
        allCharEntries[0];
      const lowerProse = chapter.content.toLowerCase();

      // Characters who actually appeared in this chapter are eligible even if previously archived!
      const appearedOthers = allCharEntries
        .filter((e) => e.id !== primaryLead?.id)
        .filter((e) => {
          const toks = [e.title, ...e.aliases].filter((t) => t.trim().length >= 2);
          return toks.some((tok) => lowerProse.includes(tok.toLowerCase()));
        })
        .slice(0, 2);

      const fallbackTargets =
        appearedOthers.length > 0
          ? appearedOthers
          : nonArchivedChars.filter((e) => e.id !== primaryLead?.id).slice(0, 1);

      for (const target of fallbackTargets) {
        // Physical isolation: ONLY give this character their own Codex card + public prose excerpt,
        // NEVER other characters' Codex entries or global hidden threads!
        const detailText = target.detail?.trim() ? `；记忆细节：${target.detail.trim()}` : '';
        candidates.push({
          id: target.id,
          name: target.title,
          role: target.alwaysActive ? 'love_interest' : 'ally',
          privateContext: `你的个人档案（仅你自己可见）：${target.title}（${target.aliases.join('、') || '无别名'}）—— ${target.summary}${detailText}`,
        });
      }
    } else if (snapshot.characters.length > 0) {
      const nonLeads = snapshot.characters
        .filter((c) => c.role !== 'protagonist' && c.aliveStatus !== 'dead')
        .slice(0, 2);
      for (const c of nonLeads) {
        const view = buildCharacterPrivateView(snapshot, c.id);
        candidates.push({
          id: view.actorId,
          name: view.actorName,
          role: view.role,
          privateContext: `你的身份：${view.selfState.archetype}；你的私密盘算：${view.selfState.privateAgenda}；你已知的秘密：${view.knownSecrets.map((s) => s.title).join('、') || '暂无'}`,
        });
      }
    }

    if (candidates.length === 0) {
      return { diaries: [], fromCache: false, telemetrySteps: [] };
    }

    for (const actor of candidates) {
      const standInDiary: CharacterSecretDiary = {
        actorId: actor.id,
        actorName: actor.name,
        role: actor.role,
        title: `${actor.name} · 镜头之外`,
        mood: '藏锋未言',
        entry: `第${chapter.chapterNumber}章落幕后，${actor.name}独自站在影子里停了片刻。刚才当面没说出口的那半句话，其实一直压在喉咙口，只等风再起的时候再作计较。`,
      };

      const stablePrefixPrompt = `此刻你独立扮演角色【${actor.name}】。
镜头已经关了，旁人都不在。请基于你亲眼所见与你自己的脾气，写一段 80~150 字第一人称的【未说出口的真实心声】。
铁律：绝不可上帝视角偷窥你不知道的秘密或别人心里在想什么；说活人话，禁止书面总结腔。
严格输出合法 JSON：{ "title": "6~14字标题", "mood": "2~6字心境", "entry": "80~150字第一人称内心独白" }`;

      const dynamicUserPrompt = `${actor.privateContext}
第 ${chapter.chapterNumber} 章《${chapter.title}》中公开发生的片段：
${chapter.content.slice(-1800)}

请以【${actor.name}】第一人称输出隐藏心声 JSON。`;

      const res = await invokeStructuredJson<CharacterSecretDiary>({
        router: this.ctx.modelRouter,
        pluginId: `ext.offstage-actor.${actor.id}`,
        role: 'actor_sandbox',
        stablePrefixPrompt,
        dynamicUserPrompt,
        schemaHint: '{ "title": string, "mood": string, "entry": "80~150字第一人称心声" }',
        maxTokens: 420,
        signal,
        standInOutputHint: 160,
        standInFallback: () => standInDiary,
        validate: (parsed) => {
          if (typeof parsed.entry !== 'string' || parsed.entry.trim().length < 20) {
            return { ok: false, reason: 'entry 缺失或过短' };
          }
          return {
            ok: true,
            value: {
              actorId: actor.id,
              actorName: actor.name,
              role: actor.role,
              title:
                typeof parsed.title === 'string' && parsed.title.trim()
                  ? parsed.title.trim()
                  : `${actor.name} · 镜头之外`,
              mood:
                typeof parsed.mood === 'string' && parsed.mood.trim()
                  ? parsed.mood.trim()
                  : '心事暗涌',
              entry: parsed.entry.trim(),
            },
          };
        },
      });

      telemetrySteps.push(...res.telemetrySteps);
      diaries.push(res.data);
    }

    return {
      diaries,
      fromCache: false,
      telemetrySteps,
    };
  }
}

export const offstageActorPlugin = {
  name: 'ext-offstage-actor',
  inject: ['pluginRegistry', 'modelRouter'] as const,
  apply(ctx: Context): void {
    new OffstageActorService(ctx);
    const dispose = ctx.pluginRegistry.register({
      id: 'ext-offstage-actor',
      name: '按需角色心声与离线暗线扩展',
      version: '3.0.0',
      category: 'extension',
      role: 'actor_sandbox',
      description: '默认休眠（常规追更 0 调用、0 Token）；仅在 Root 模式显式点击某章「角色心声」时物理隔离实时生成并缓存。',
      status: 'standby',
      cordisService: 'offstageActor',
    });
    ctx.effect(() => dispose);
  },
};
