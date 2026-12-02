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
  reasons: Array<'reader_note' | 'volume_transition'>;
}

export interface AdaptiveDispatchResult {
  triggered: boolean;
  reasons: DispatchEvaluation['reasons'];
  workspace: StoryWorkspaceSnapshot;
  telemetrySteps: StepTelemetry[];
}

export function evaluateDispatchTriggers(params: {
  workspace: StoryWorkspaceSnapshot;
  compactionTriggered: boolean;
  volumeTransitionTriggered?: boolean;
  /** @deprecated Accepted for compatibility and ignored. */
  chapterNumber?: number;
}): DispatchEvaluation {
  const { workspace, compactionTriggered, volumeTransitionTriggered } = params;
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

  return {
    shouldTrigger: reasons.length > 0,
    reasons,
  };
}

/**
 * Ultra-restrained Adaptive Dispatcher (`after-chapter` cold path).
 * - Without an active reader note or volume transition, skips the model (0 LLM calls, clears stale auto whisper).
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
    const standInWhisper = standInWhisperLines.join('\n');

    const stablePrefixPrompt = `你是长篇连载的幕后耳语顾问（Adaptive Dispatcher）。
请用 2~4 行纯文本（不超过 140 字）轻提示故事方向。读者纸条可顺着人物关系在未来 1~3 章自然柔性融入，不必急于单章强行塞满。换卷可留意上一卷的余波。具体开场、动作与场景细节由主笔决定。`;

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
      description: '常规章确定性跳过；在有待融入的读者纸条或换卷时写 2~4 行幕后耳语。',
      status: 'active',
      cordisService: 'adaptiveDispatcher',
    });
    ctx.effect(() => dispose);
  },
};
