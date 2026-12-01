import { randomUUID } from 'node:crypto';
import { Context, Service } from '@deepseek-ai/cordis';
import {
  getManualWhisper,
  type StepTelemetry,
  type StoryWorkspaceSnapshot,
} from '@novel-harness/contracts';
import '@novel-harness/kernel';

declare module '@deepseek-ai/cordis' {
  interface Context {
    adaptiveDispatcher: AdaptiveDispatcherService;
  }
}

export interface DispatchEvaluation {
  shouldTrigger: boolean;
  reasons: Array<'reader_note' | 'volume_transition' | 'pacing_flat' | 'early_stall'>;
}

export interface AdaptiveDispatchResult {
  triggered: boolean;
  reasons: DispatchEvaluation['reasons'];
  workspace: StoryWorkspaceSnapshot;
  telemetrySteps: StepTelemetry[];
}

const MOVEMENT_KEYWORDS = /突破|反杀|死|斩|重伤|追杀|揭穿|暴露|背叛|决裂|摊牌|崩塌|失守|夺回|改写|缔约|爆发|逆转|翻盘/;
const STALL_CUES = /仍无从判断|说不准|暂未查明|决定再试|回去再想|继续排查|核对账|检修|报修|按兵不动/;
const EARLY_STALL_WHISPER = [
  '下一章让已经摆上场的筹码兑现一次：本书的核心规则当场收取代价，或让主角赢到一件看得见的东西。',
  '也可以让两个都不肯让步的人当面撞上，把胜负变成下一场戏躲不开的后果。',
].join('\n');

/**
 * Pure deterministic gate ensuring ~90% of normal chapters make ZERO dispatcher LLM calls!
 */
export function evaluateDispatchTriggers(params: {
  workspace: StoryWorkspaceSnapshot;
  compactionTriggered: boolean;
  volumeTransitionTriggered?: boolean;
  chapterNumber?: number;
}): DispatchEvaluation {
  const {
    workspace,
    compactionTriggered,
    volumeTransitionTriggered,
    chapterNumber = workspace.recentSummaries.at(-1)?.chapterNumber,
  } = params;
  const reasons: DispatchEvaluation['reasons'] = [];

  // Condition A: Active reader gravity note waiting to be gently woven
  const hasActiveNotes = workspace.pendingReaderNotes.some((n) => n.status === 'active');
  if (hasActiveNotes) {
    reasons.push('reader_note');
  }

  // Condition B: Genuine model-judged volume transition (compatible with legacy callers passing compactionTriggered)
  const isVolumeTransition =
    typeof volumeTransitionTriggered === 'boolean'
      ? volumeTransitionTriggered
      : compactionTriggered;
  if (isVolumeTransition) {
    reasons.push('volume_transition');
  }

  // Condition C: 4+ recent chapters show no consequential movement.
  if (workspace.recentSummaries.length >= 4) {
    const lastFour = workspace.recentSummaries.slice(-4);
    const allFlat = lastFour.every((s) => !MOVEMENT_KEYWORDS.test(s.summary));
    if (allFlat) {
      reasons.push('pacing_flat');
    }
  }

  if ((chapterNumber === 2 || chapterNumber === 3) &&
      workspace.vibeProfile?.preset !== 'literary_restraint' &&
      workspace.recentSummaries.length >= 2 &&
      workspace.recentSummaries.slice(-2).every(({ summary }) =>
        STALL_CUES.test(summary) && !MOVEMENT_KEYWORDS.test(summary))) {
    reasons.push('early_stall');
  }

  return {
    shouldTrigger: reasons.length > 0,
    reasons,
  };
}

/**
 * Ultra-restrained Adaptive Dispatcher (`after-chapter` cold path).
 * - Deterministic gate skips ~90% of normal chapters (0 LLM calls, clears stale auto whisper).
 * - Respects manual-edit precedence: author-edited `whisperMd` is never silently erased or clobbered.
 * - When triggered, writes ONLY 2~4 short natural lines into `04_whisper.md`,
 *   strictly honoring core character/story integrity (gentle gravity over 1~3 chapters, never hard-swerving).
 */
export class AdaptiveDispatcherService extends Service {
  constructor(ctx: Context) {
    super(ctx, 'adaptiveDispatcher');
  }

  async maybeUpdateWhisper(params: {
    bookTitle: string;
    workspace: StoryWorkspaceSnapshot;
    compactionTriggered: boolean;
    volumeTransitionTriggered?: boolean;
    chapterNumber?: number;
    signal?: AbortSignal;
  }): Promise<AdaptiveDispatchResult> {
    const {
      bookTitle,
      workspace,
      compactionTriggered,
      volumeTransitionTriggered,
      chapterNumber = workspace.recentSummaries.at(-1)?.chapterNumber,
      signal,
    } = params;
    const nextWorkspace = structuredClone(workspace);
    const evalResult = evaluateDispatchTriggers({
      workspace: nextWorkspace,
      compactionTriggered,
      volumeTransitionTriggered,
      chapterNumber,
    });

    const manualWhisper = getManualWhisper(workspace);
    const previousAuto = (workspace.autoWhisperMd ??
      (workspace.manualEditedFields?.includes('whisperMd') ? '' : workspace.whisperMd)).trim();
    const updateAutoWhisper = (autoWhisper: string) => {
      const archive = nextWorkspace.whisperArchive ?? [];
      if (previousAuto && previousAuto !== autoWhisper &&
          archive.find((entry) => entry.source === 'auto')?.content !== previousAuto) {
        nextWorkspace.whisperArchive = [{
          id: randomUUID(),
          content: previousAuto,
          chapterNumber,
          status: 'completed',
          completedAt: new Date().toISOString(),
          source: 'auto',
          reason: autoWhisper ? 'auto_replaced' : 'auto_expired',
        }, ...archive];
      }
      nextWorkspace.autoWhisperMd = autoWhisper || undefined;
      nextWorkspace.whisperMd = [manualWhisper, autoWhisper].filter(Boolean).join('\n');
    };

    if (!evalResult.shouldTrigger) {
      updateAutoWhisper('');
      return {
        triggered: false,
        reasons: [],
        workspace: nextWorkspace,
        telemetrySteps: [],
      };
    }

    if (evalResult.reasons.length === 1 && evalResult.reasons[0] === 'early_stall') {
      updateAutoWhisper(EARLY_STALL_WHISPER);
      return {
        triggered: true,
        reasons: evalResult.reasons,
        workspace: nextWorkspace,
        telemetrySteps: [],
      };
    }

    // If the author wrote a manual whisper and the only trigger is heuristic pacing_flat, honor manual whisper!
    if (
      manualWhisper &&
      evalResult.reasons.length === 1 &&
      evalResult.reasons[0] === 'pacing_flat'
    ) {
      return {
        triggered: false,
        reasons: [],
        workspace: nextWorkspace,
        telemetrySteps: [],
      };
    }

    const activeNotes = nextWorkspace.pendingReaderNotes.filter((n) => n.status === 'active');
    const standInWhisperLines: string[] = [];
    if (activeNotes.length > 0) {
      standInWhisperLines.push(
        `读者轻纸条风向（以人物逻辑与故事自然表现力为先，可在未来 1~3 章顺滑长出，切忌生硬硬拐）：${activeNotes
          .map((n) => n.note)
          .join('；')}`,
      );
    }
    if (evalResult.reasons.includes('volume_transition')) {
      standInWhisperLines.push(
        '前一段风波已落幕成卷志，接下来可以自然换一口新空气，把格局或新舞台慢慢推开。',
      );
    }
    if (evalResult.reasons.includes('pacing_flat')) {
      standInWhisperLines.push(
        '最近几章偏平缓，若时机合适，不妨让一条早已存在的外部压力或人物私心自然冒头。',
      );
    }
    const hasEarlyStall = evalResult.reasons.includes('early_stall');
    if (hasEarlyStall) standInWhisperLines.push(EARLY_STALL_WHISPER);
    const standInWhisper = standInWhisperLines.join('\n');

    const stablePrefixPrompt = `你是长篇连载的幕后耳语顾问（Adaptive Dispatcher）。
往 \`04_whisper.md\` 写 **2~4 行自然、具体、贴合本书读感的提醒**（总字数不超过 140 字）。
铁律：
1. 绝不指手画脚管文笔、不列大纲、不强制单章硬拐！
2. 若读者递了轻纸条，务必提醒作家“以作品核心人物逻辑和表现力为主，在未来 1~3 章自然柔性长出来，不必急于一章强行塞满”。
3. 若有 early_stall，提醒下一章让核心设定兑现实际回报或规则代价，或让关键人物直接碰撞并留下后果。
4. 直接输出纯文本 2~4 行（不要 JSON、不要标题、不要解释）。`;

    const dynamicUserPrompt = `书名：《${bookTitle}》
${workspace.vibeProfile ? `读感：${workspace.vibeProfile.label}\n` : ''}触发原因：${evalResult.reasons.join(', ')}
${
  activeNotes.length > 0
    ? `待柔性融入的读者轻纸条：\n${activeNotes
        .map(
          (n) =>
            `- ${n.note}${n.selectedExcerpt ? `（针对片段：「${n.selectedExcerpt.slice(0, 60)}」）` : ''}`,
        )
        .join('\n')}`
    : ''
}
近期脉络：
${nextWorkspace.recentSummaries.slice(-3).map((s) => `- 第${s.chapterNumber}章：${s.summary}`).join('\n') || '（刚开篇）'}
${nextWorkspace.volumeMilestonesMd ? `卷志里程碑：\n${nextWorkspace.volumeMilestonesMd.slice(-300)}` : ''}

请写出 2~4 行极轻的 04_whisper.md 提醒文本：`;

    const res = await this.ctx.modelRouter.invoke({
      pluginId: 'harness.adaptive-dispatcher',
      role: 'adaptive_dispatcher',
      stablePrefixPrompt,
      dynamicUserPrompt,
      jsonMode: false,
      maxTokens: 260,
      signal,
      standInOutputHint: 120,
    });

    const generatedWhisper = res.usedStandIn
      ? standInWhisper
      : res.text
          .replace(/^```[a-z]*\s*/i, '')
          .replace(/\s*```$/i, '')
          .trim()
          .slice(0, 260);

    updateAutoWhisper(generatedWhisper === manualWhisper ? '' : generatedWhisper);

    return {
      triggered: true,
      reasons: evalResult.reasons,
      workspace: nextWorkspace,
      telemetrySteps: [res.telemetry],
    };
  }
}

export const adaptiveDispatcherPlugin = {
  name: 'harness-adaptive-dispatcher',
  inject: ['pluginRegistry', 'modelRouter'] as const,
  apply(ctx: Context): void {
    new AdaptiveDispatcherService(ctx);
    const dispose = ctx.pluginRegistry.register({
      id: 'harness-adaptive-dispatcher',
      name: '克制按需调度专家插件',
      version: '3.0.0',
      category: 'crew',
      role: 'adaptive_dispatcher',
      description: '常规章确定性跳过；在轻纸条、换卷、开篇打转或连续多章平缓时写 2~4 行幕后耳语。',
      status: 'active',
      cordisService: 'adaptiveDispatcher',
    });
    ctx.effect(() => dispose);
  },
};
