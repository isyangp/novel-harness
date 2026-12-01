import crypto from 'node:crypto';
import { Context, Service } from '@deepseek-ai/cordis';
import type {
  CodexEntry,
  EmpathyIntakeChoice,
  EmpathyIntakeSession,
  EmpathyPromptStep,
  EmpathySliceOption,
  IntakeQuestion,
  IntakeQuestionAnswer,
  IntakeQuestionKind,
  ReadingVibePreset,
  ReferenceBundle,
  ReferenceBundleItem,
  ReferenceSourceAttribution,
  StepTelemetry,
  StoryVibeProfile,
  StoryWorkspaceSnapshot,
} from '@novel-harness/contracts';
import '@novel-harness/kernel';
import { invokeStructuredJson } from '../utils/llmJson.js';
import { selectCuratedCraftExemplars } from './craftExemplars.js';
import {
  buildReferenceBundle,
  formatOriginalCalibrationItem,
  isCatalogMetaItem,
  isOriginalCalibrationItem,
  isRealProseReferenceItem,
  REFERENCE_ITEM_KINDS,
  resolveOriginalCalibrationFallbackEnabled,
} from './referenceBundle.js';

declare module '@deepseek-ai/cordis' {
  interface Context {
    empathyIntake: EmpathyIntakeService;
  }
}

export interface CommittedIntakePayload {
  bookTitle: string;
  epigraph: string;
  workspace: StoryWorkspaceSnapshot & { vibeProfile: StoryVibeProfile };
  worldStage: string;
  vibeProfile: StoryVibeProfile;
  soulMd: string;
  creativeBrief: string;
  initialCodex: CodexEntry[];
  referenceBundle: ReferenceBundle;
  referenceSources: ReferenceSourceAttribution[];
  telemetrySteps: StepTelemetry[];
}

export interface StartIntakeOptions {
  userExcerpt?: string;
  flowMode?: 'formal' | 'legacy';
  maxRounds?: number;
  signal?: AbortSignal;
}

export interface StartIntakeParams extends StartIntakeOptions {
  query: string;
}

export interface AdvanceIntakeParams {
  sessionId: string;
  choice?: EmpathyIntakeChoice;
  choices?: EmpathyIntakeChoice[];
  userExcerpt?: string;
  signal?: AbortSignal;
}

export interface CommitIntakeParams {
  sessionId?: string;
  queryFallback?: string;
  userExcerpt?: string;
  choices?: EmpathyIntakeChoice[];
  skipAll?: boolean;
  signal?: AbortSignal;
}

const DEFAULT_ALLOW_SKIP_LABEL = '随缘，直接翻开第一页';
const DEFAULT_MAX_ROUNDS = 2;
const VALID_QUESTION_KINDS = new Set<IntakeQuestionKind>(['single', 'multi', 'rank', 'text']);
const VIBE_DEFAULTS: Record<ReadingVibePreset, Omit<StoryVibeProfile, 'preset'>> = {
  hot_blooded: {
    label: '热血破局',
    titleStyle: '直白凌厉，亮出主角的反击或破局筹码',
  },
  playful_witty: {
    label: '调皮机锋',
    titleStyle: '短促俏皮，用人物反差或一句机锋勾人',
  },
  sharp_tension: {
    label: '宿命强拉扯',
    titleStyle: '锋利醒目，把争权、反制或致命牵连摆上台面',
  },
  noir_suspense: {
    label: '冷峻悬疑',
    titleStyle: '冷利有钩子，从独有规则或异常事件落笔',
  },
  warm_slice: {
    label: '烟火暗涌',
    titleStyle: '从市井人情落笔，抓住本书独有的俏皮或锋芒',
  },
  literary_restraint: {
    label: '文艺留白',
    titleStyle: '从本书独有的画面或约定中取一个有余韵的书名',
  },
};

const VIBE_CUES: ReadonlyArray<readonly [ReadingVibePreset, RegExp]> = [
  ['playful_witty', /调皮|俏皮|轻快|带梗|沙雕|喜剧|搞笑|吐槽|机锋拌嘴|欢喜冤家|\b(?:playful|comedy|witty)\b/i],
  ['sharp_tension', /宿命(?:强)?拉扯|强拉扯|双强|大女主|爱恨|争权|权谋|权力博弈|\b(?:rivals|romantasy)\b/i],
  ['noir_suspense', /悬疑|惊悚|推理|刑侦|诡谲规则|规则怪谈|诡秘之主|信息差反转|\b(?:noir|suspense|mystery|thriller|horror)\b/i],
  ['warm_slice', /烟火|市井温情|治愈|温馨|日常流|隐杀|\b(?:cozy|slice[- ]of[- ]life)\b/i],
  ['hot_blooded', /热血|爽文|爽感|逆袭|玄幻|修仙|修真|逆天邪神|金手指|升级流|\b(?:progression fantasy|hot[- ]blooded)\b/i],
];

function isReadingVibePreset(value: string): value is ReadingVibePreset {
  return Object.hasOwn(VIBE_DEFAULTS, value);
}

function inferReadingVibe(
  readerSignals: string[],
  worldStage: string
): ReadingVibePreset {
  const preferences = readerSignals.map((text) =>
    text.replace(/(?:不要|不想要|不想看|别写|拒绝)[^，。；！、\n」]*/g, ''));
  // Older model prose often contains generic “克制” or “留白”. Require a reader signal for this preset.
  const literaryCue = /文艺留白|文艺慢热|慢热文艺|文艺(?:且|、|[， ]).{0,5}(?:慢热|留白)|\bliterary\s+slow[- ]burn\b/i;
  for (const text of preferences) {
    if (isReadingVibePreset(text)) return text;
    if (literaryCue.test(text)) return 'literary_restraint';
    const preset = VIBE_CUES.find(([, cue]) => cue.test(text))?.[0];
    if (preset) return preset;
  }
  return VIBE_CUES.find(([, cue]) => cue.test(worldStage))?.[0] ?? 'hot_blooded';
}

function normalizeVibeProfile(raw: unknown, inferPreset: () => ReadingVibePreset): StoryVibeProfile {
  const value = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
  const modelPreset = typeof value.preset === 'string' ? value.preset.trim() : '';
  const preset = isReadingVibePreset(modelPreset) ? modelPreset : inferPreset();
  const defaults = VIBE_DEFAULTS[preset];
  const clean = (field: string, limit: number) =>
    typeof value[field] === 'string' ? value[field].trim().replace(/\s+/g, ' ').slice(0, limit) : '';
  return {
    preset,
    label: clean('label', 40) || defaults.label,
    titleStyle: clean('titleStyle', 120) || defaults.titleStyle,
    ...(typeof value.omitEpigraph === 'boolean' ? { omitEpigraph: value.omitEpigraph } : {}),
  };
}

export function throwIfIntakeAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError');
}

function extractFirstHttpUrl(raw?: string): string | undefined {
  if (!raw) return undefined;
  const m = raw.match(/https?:\/\/[^\s|)]+/i);
  return m ? m[0] : undefined;
}

/**
 * Extracts a clean, provenance-honest source summary list from `ReferenceBundle.items`
 * (the single authoritative source representation).
 */
export function extractReferenceSources(
  bundle?: ReferenceBundle,
): ReferenceSourceAttribution[] {
  if (!bundle) return [];

  const result: ReferenceSourceAttribution[] = [];
  const seen = new Set<string>();

  const pushUnique = (item: ReferenceSourceAttribution) => {
    const key = `${item.sourceType}::${item.label}::${item.attribution ?? ''}`;
    if (seen.has(key)) return;
    seen.add(key);
    result.push(item);
  };

  for (const item of bundle.items ?? []) {
    if (!item || !item.text?.trim()) continue;
    const url = extractFirstHttpUrl(item.source);

    if (item.kind === REFERENCE_ITEM_KINDS.USER_EXCERPT) {
      pushUnique({
        sourceType: 'user_supplied',
        label: '用户自贴参考原文',
        attribution: item.title || '读者直接提供',
        verified: true,
      });
    } else if (item.kind === REFERENCE_ITEM_KINDS.CATALOG_META) {
      pushUnique({
        sourceType: 'verified_public_meta',
        label: '公开书目消歧信息',
        attribution: item.title.replace(/^书目消歧[：:]\s*/, '').trim() || item.source,
        sourceUrl: url,
        verified: true,
      });
    } else if (item.kind === REFERENCE_ITEM_KINDS.LICENSED_EXCERPT) {
      pushUnique({
        sourceType: 'licensed',
        label: '本地授权语料选段',
        attribution: item.title || item.source,
        sourceUrl: url,
        verified: true,
      });
    } else if (item.kind === REFERENCE_ITEM_KINDS.PUBLIC_DOMAIN_EXCERPT) {
      pushUnique({
        sourceType: 'public_domain',
        label: '公版原文选段',
        attribution: item.title || item.source,
        sourceUrl: url,
        verified: true,
      });
    } else if (isOriginalCalibrationItem(item)) {
      pushUnique({
        sourceType: 'original_calibration',
        label: '可选原创试音样本（非真实原著）',
        attribution: item.title || item.source,
        verified: false,
      });
    } else {
      pushUnique({
        sourceType: 'licensed',
        label: item.title || '参考条目',
        attribution: item.source,
        sourceUrl: url,
        verified: Boolean(url),
      });
    }
  }

  return result;
}

export function hasQuestionAnswerContent(answer?: IntakeQuestionAnswer): boolean {
  if (!answer || answer.skipped) return false;
  if (typeof answer.selectedOptionId === 'string' && answer.selectedOptionId.trim().length > 0) {
    return true;
  }
  if (
    Array.isArray(answer.selectedOptionIds) &&
    answer.selectedOptionIds.some((id) => typeof id === 'string' && id.trim().length > 0)
  ) {
    return true;
  }
  if (
    Array.isArray(answer.rankedOptionIds) &&
    answer.rankedOptionIds.some((id) => typeof id === 'string' && id.trim().length > 0)
  ) {
    return true;
  }
  if (typeof answer.textValue === 'string' && answer.textValue.trim().length > 0) {
    return true;
  }
  if (typeof answer.freeWhisper === 'string' && answer.freeWhisper.trim().length > 0) {
    return true;
  }
  return false;
}

export function hasIntakeChoiceContent(choice?: EmpathyIntakeChoice): boolean {
  if (!choice || choice.skipped) return false;
  if (typeof choice.optionId === 'string' && choice.optionId.trim().length > 0) {
    return true;
  }
  if (
    Array.isArray(choice.selectedOptionIds) &&
    choice.selectedOptionIds.some((id) => typeof id === 'string' && id.trim().length > 0)
  ) {
    return true;
  }
  if (
    Array.isArray(choice.rankedOptionIds) &&
    choice.rankedOptionIds.some((id) => typeof id === 'string' && id.trim().length > 0)
  ) {
    return true;
  }
  if (typeof choice.textValue === 'string' && choice.textValue.trim().length > 0) {
    return true;
  }
  if (typeof choice.freeWhisper === 'string' && choice.freeWhisper.trim().length > 0) {
    return true;
  }
  if (Array.isArray(choice.answers) && choice.answers.some((a) => hasQuestionAnswerContent(a))) {
    return true;
  }
  return false;
}

/**
 * Merges historical confirmed choices with incoming choices by `stepIndex`.
 * Later entries for the same `stepIndex` replace earlier ones if non-empty.
 */
export function mergeIntakeChoices(
  existing: EmpathyIntakeChoice[],
  incoming: EmpathyIntakeChoice[],
  preserveConfirmedAnswers = false,
): EmpathyIntakeChoice[] {
  const byStep = new Map<number, EmpathyIntakeChoice>();
  for (const item of existing) {
    if (!item || typeof item.stepIndex !== 'number') continue;
    byStep.set(item.stepIndex, item);
  }
  for (const item of incoming) {
    if (!item || typeof item.stepIndex !== 'number') continue;
    const prev = byStep.get(item.stepIndex);
    if (!prev || !hasIntakeChoiceContent(prev)) {
      byStep.set(item.stepIndex, item);
    } else if (hasIntakeChoiceContent(item)) {
      if (preserveConfirmedAnswers && prev.answers?.length && item.answers?.length) {
        const answers = new Map(prev.answers.map((answer) => [answer.questionId, answer]));
        for (const answer of item.answers) {
          if (hasQuestionAnswerContent(answer)) answers.set(answer.questionId, answer);
        }
        byStep.set(item.stepIndex, {
          ...item,
          answers: [...answers.values()],
          freeWhisper: item.freeWhisper?.trim() ? item.freeWhisper : prev.freeWhisper,
        });
      } else {
        byStep.set(item.stepIndex, item);
      }
    }
  }
  return Array.from(byStep.values()).sort((a, b) => a.stepIndex - b.stepIndex);
}

function getStepQuestions(step?: EmpathyPromptStep): IntakeQuestion[] {
  if (!step) return [];
  if (Array.isArray(step.questions) && step.questions.length > 0) {
    return step.questions;
  }
  return [
    {
      id: `q_${step.stepIndex}_1`,
      kind: 'single',
      prompt: step.gentleQuestion,
      allowCustomNote: true,
      options: step.options ?? [],
    },
  ];
}

function describeOptionText(opt?: EmpathySliceOption, fallbackId?: string): string {
  if (!opt) return fallbackId || '未命名选项';
  if (opt.label && opt.excerpt && opt.label !== opt.excerpt) {
    return `${opt.label}（${opt.excerpt}）`;
  }
  return opt.excerpt || opt.label || fallbackId || '未命名选项';
}

function formatSingleQuestionAnswer(
  question: IntakeQuestion | undefined,
  answer: IntakeQuestionAnswer,
): string {
  const dimTag = question?.targetDimension ? `[维度:${question.targetDimension}]` : '';
  const disambTag = question?.isDisambiguation ? '[歧义澄清]' : '';
  const prefix = `${disambTag}${dimTag}`;
  const promptTitle = question?.prompt || `问题 ${answer.questionId}`;
  const options = question?.options ?? [];
  const parts: string[] = [];
  const effectiveKind: IntakeQuestionKind =
    answer.kind ??
    question?.kind ??
    (answer.selectedOptionId
      ? 'single'
      : answer.selectedOptionIds?.length
        ? 'multi'
        : answer.rankedOptionIds?.length
          ? 'rank'
          : 'text');

  if (effectiveKind === 'single' && answer.selectedOptionId) {
    const opt = options.find((o) => o.id === answer.selectedOptionId);
    parts.push(
      `${prefix}在「${promptTitle}」中，读者单选了：“${describeOptionText(opt, answer.selectedOptionId)}”`,
    );
  } else if (effectiveKind === 'multi' && answer.selectedOptionIds?.length) {
    const picked = answer.selectedOptionIds
      .map((id) => describeOptionText(options.find((o) => o.id === id), id))
      .join('；');
    parts.push(`${prefix}在「${promptTitle}」中，读者多选了：${picked}`);
  } else if (effectiveKind === 'rank' && answer.rankedOptionIds?.length) {
    const ranked = answer.rankedOptionIds
      .map((id, idx) => `${idx + 1}. ${describeOptionText(options.find((o) => o.id === id), id)}`)
      .join(' > ');
    parts.push(`${prefix}在「${promptTitle}」中，读者按优先级排序（高→低）：${ranked}`);
  } else if (effectiveKind === 'text' && answer.textValue?.trim()) {
    parts.push(`${prefix}在「${promptTitle}」中，读者直接写下明确诉求：「${answer.textValue}」`);
  }

  if (effectiveKind !== 'text' && answer.textValue?.trim()) {
    parts.push(`补充说明：「${answer.textValue}」`);
  }
  if (answer.freeWhisper?.trim()) {
    parts.push(`并附言：「${answer.freeWhisper}」`);
  }

  return parts.join('，');
}

/**
 * Formats all collected intake answers into clear natural-language descriptions for prompts.
 * Preserves legacy wording verbatim for simple single-choice + freeWhisper payloads.
 */
export function formatChoicesForPrompt(
  session: EmpathyIntakeSession | undefined,
  choices: EmpathyIntakeChoice[],
): string[] {
  const lines: string[] = [];

  for (const c of choices) {
    if (!hasIntakeChoiceContent(c)) continue;
    const step = session?.steps.find((s) => s.stepIndex === c.stepIndex);
    const questions = getStepQuestions(step);

    if (Array.isArray(c.answers) && c.answers.length > 0) {
      for (const ans of c.answers) {
        if (!hasQuestionAnswerContent(ans)) continue;
        const q = questions.find((item) => item.id === ans.questionId) ?? questions[0];
        const line = formatSingleQuestionAnswer(q, ans);
        if (line) lines.push(line);
      }
      if (c.freeWhisper?.trim() && !c.answers.some((answer) => answer.freeWhisper === c.freeWhisper)) {
        lines.push(`第 ${c.stepIndex} 轮整屏附言：「${c.freeWhisper}」`);
      }
      continue;
    }

    // Legacy & flat single-question formatting (preserving exact baseline phrasing!)
    const primaryQ = questions[0];
    const parts: string[] = [];

    if (c.optionId) {
      const opt =
        step?.options.find((o) => o.id === c.optionId) ??
        primaryQ?.options.find((o) => o.id === c.optionId);
      if (step && opt) {
        parts.push(`在「${step.gentleQuestion}」中，读者轻选了片段：“${opt.excerpt}”`);
      } else {
        parts.push(`选择了 ${c.optionId}`);
      }
    } else if (c.selectedOptionIds?.length) {
      const picked = c.selectedOptionIds
        .map((id) => describeOptionText(primaryQ?.options.find((o) => o.id === id), id))
        .join('；');
      parts.push(`在「${step?.gentleQuestion || `第${c.stepIndex}轮`}」中，读者多选了：${picked}`);
    } else if (c.rankedOptionIds?.length) {
      const ranked = c.rankedOptionIds
        .map(
          (id, idx) =>
            `${idx + 1}. ${describeOptionText(primaryQ?.options.find((o) => o.id === id), id)}`,
        )
        .join(' > ');
      parts.push(
        `在「${step?.gentleQuestion || `第${c.stepIndex}轮`}」中，读者按优先级排序（高→低）：${ranked}`,
      );
    }
    if (c.textValue?.trim()) {
      parts.push(
        `在「${step?.gentleQuestion || `第${c.stepIndex}轮`}」中，读者直接写下明确诉求：「${c.textValue}」`,
      );
    }

    if (c.freeWhisper?.trim()) {
      parts.push(`并附言：「${c.freeWhisper}」`);
    }

    if (parts.length > 0) {
      lines.push(parts.join('，'));
    }
  }

  return lines;
}

function formatReferenceBundleForPrompt(bundle?: ReferenceBundle): string {
  const items = (bundle?.items ?? []).filter(
    (item) => isCatalogMetaItem(item) || isRealProseReferenceItem(item),
  );
  return items.length
    ? `【参考材料】\n${items.map((item) =>
        `- [${item.kind}] ${item.title}：${item.text.trim().slice(0, 420)}`,
      ).join('\n')}`
    : '';
}

function normalizeOptions(
  rawOpts: unknown,
  idPrefix: string,
  minLength = 2,
): EmpathySliceOption[] {
  if (!Array.isArray(rawOpts)) return [];
  const options: EmpathySliceOption[] = [];
  for (let idx = 0; idx < rawOpts.length && options.length < 5; idx++) {
    const o = rawOpts[idx] as Record<string, unknown> | undefined;
    if (!o || typeof o !== 'object') continue;
    const rawExcerpt =
      typeof o.excerpt === 'string' && o.excerpt.trim()
        ? o.excerpt.trim()
        : typeof o.label === 'string' && o.label.trim()
          ? o.label.trim()
          : '';
    if (rawExcerpt.length < minLength) continue;
    options.push({
      id: typeof o.id === 'string' && o.id.trim() ? o.id.trim() : `${idPrefix}_${idx + 1}`,
      excerpt: rawExcerpt,
      label: typeof o.label === 'string' && o.label.trim() ? o.label.trim() : undefined,
      caption: typeof o.caption === 'string' && o.caption.trim() ? o.caption.trim() : undefined,
    });
  }
  return options;
}

function normalizePromptStep(
  rawStep: Record<string, unknown>,
  fallbackStepIndex: number,
): EmpathyPromptStep | null {
  const stepIndex =
    typeof rawStep.stepIndex === 'number' && Number.isFinite(rawStep.stepIndex) && rawStep.stepIndex >= 1
      ? Math.floor(rawStep.stepIndex)
      : fallbackStepIndex;
  const allowSkipLabel =
    typeof rawStep.allowSkipLabel === 'string' && rawStep.allowSkipLabel.trim()
      ? rawStep.allowSkipLabel.trim()
      : DEFAULT_ALLOW_SKIP_LABEL;
  const recognitionNote =
    typeof rawStep.recognitionNote === 'string' && rawStep.recognitionNote.trim()
      ? rawStep.recognitionNote.trim()
      : undefined;
  const rationale =
    typeof rawStep.rationale === 'string' && rawStep.rationale.trim()
      ? rawStep.rationale.trim()
      : undefined;

  const rawQuestions = Array.isArray(rawStep.questions)
    ? (rawStep.questions as Array<Record<string, unknown>>)
    : [];

  if (rawQuestions.length > 0) {
    const questions: IntakeQuestion[] = [];
    for (let i = 0; i < Math.min(3, rawQuestions.length); i++) {
      const rq = rawQuestions[i];
      if (!rq || typeof rq !== 'object') continue;
      const prompt =
        typeof rq.prompt === 'string' && rq.prompt.trim().length >= 4 ? rq.prompt.trim() : '';
      if (!prompt) continue;

      const rawKind = typeof rq.kind === 'string' ? (rq.kind.trim() as IntakeQuestionKind) : 'single';
      const kind: IntakeQuestionKind = VALID_QUESTION_KINDS.has(rawKind) ? rawKind : 'single';
      const qId =
        typeof rq.id === 'string' && rq.id.trim() ? rq.id.trim() : `q_${stepIndex}_${i + 1}`;
      const options = normalizeOptions(rq.options, `${qId}_opt`, 2);

      if (kind !== 'text' && options.length < 2) {
        continue;
      }

      const maxSelections =
        kind === 'multi'
          ? Math.max(
              2,
              Math.min(
                options.length,
                typeof rq.maxSelections === 'number' ? Math.floor(rq.maxSelections) : 2,
              ),
            )
          : undefined;

      questions.push({
        id: qId,
        kind,
        prompt,
        helperText:
          typeof rq.helperText === 'string' && rq.helperText.trim()
            ? rq.helperText.trim()
            : undefined,
        targetDimension:
          typeof rq.targetDimension === 'string' && rq.targetDimension.trim()
            ? rq.targetDimension.trim()
            : undefined,
        isDisambiguation: rq.isDisambiguation === true || undefined,
        allowCustomNote:
          typeof rq.allowCustomNote === 'boolean' ? rq.allowCustomNote : kind !== 'text',
        maxSelections,
        placeholder:
          typeof rq.placeholder === 'string' && rq.placeholder.trim()
            ? rq.placeholder.trim()
            : undefined,
        options: kind === 'text' ? [] : options,
      });
    }

    if (questions.length === 0) return null;

    const first = questions[0]!;
    const gentleQuestion =
      typeof rawStep.gentleQuestion === 'string' && rawStep.gentleQuestion.trim().length >= 4
        ? rawStep.gentleQuestion.trim()
        : first.prompt;

    return {
      stepIndex,
      gentleQuestion,
      options: first.options,
      allowSkipLabel,
      questionKind: questions.length > 1 ? 'group' : first.kind,
      questions,
      recognitionNote,
      rationale,
    };
  }

  // Legacy single-step shape (`gentleQuestion` + `options`)
  if (typeof rawStep.gentleQuestion !== 'string' || rawStep.gentleQuestion.trim().length < 4) {
    return null;
  }
  const options = normalizeOptions(rawStep.options, `opt_${stepIndex}`, 2);
  if (options.length < 2) return null;

  const questionKind: IntakeQuestionKind =
    typeof rawStep.questionKind === 'string' &&
    VALID_QUESTION_KINDS.has(rawStep.questionKind as IntakeQuestionKind)
      ? (rawStep.questionKind as IntakeQuestionKind)
      : 'single';

  return {
    stepIndex,
    gentleQuestion: rawStep.gentleQuestion.trim(),
    options,
    allowSkipLabel,
    questionKind,
    questions: [
      {
        id: `q_${stepIndex}_1`,
        kind: questionKind,
        prompt: rawStep.gentleQuestion.trim(),
        allowCustomNote: true,
        options,
      },
    ],
    recognitionNote,
    rationale,
  };
}

// ============================================================================
// Offline intake
// ============================================================================

interface StandInTurnPlan {
  readyToCommit: boolean;
  stopReason?: string;
  recognitionNote?: string;
  hasAmbiguity?: boolean;
  ambiguityNote?: string;
  step?: EmpathyPromptStep;
}

function detectStandInAmbiguity(
  query: string,
): { ambiguous: boolean; kind: 'banana_author' | 'squid_author' | 'direction_fork' | 'none'; note?: string; directions?: string[] } {
  const q = query.trim();
  const authorOnly = q
    .replace(/^(?:我想看|想看|想读|来本|来点)/, '')
    .replace(/(?:的(?:书|作品|风格))?[。！!？?]*$/, '')
    .trim();
  const directions = q.replace(/^(?:想看|想读)/, '').replace(/[？?]$/, '')
    .split(/\s*(?:还是|或者|\/|\bvs\b)\s*/i);
  const undecidedDirections = directions.length === 2 && directions[0] !== directions[1] &&
    directions.every((direction) => /^(?:《[^》]+》|玄幻|江湖|修仙|悬疑|科幻|权谋|都市|烟火|喜剧)$/.test(direction));

  if (/^(?:愤怒的)?香蕉$/.test(authorOnly)) {
    return {
      ambiguous: true,
      kind: 'banana_author',
      note: '「愤怒的香蕉」旗下作品气质差异很大：《隐杀》偏都市日常烟火与退路，《赘婿》偏历史商战与家国权谋，先对齐你想走的哪一脉。',
    };
  }
  if (/^(?:爱潜水的)?乌贼$/.test(authorOnly)) {
    return {
      ambiguous: true,
      kind: 'squid_author',
      note: '「爱潜水的乌贼」跨越西幻神秘学、东方武侠与废土多个赛道，不确定你心里想的是哪一种质地，先确认主航道。',
    };
  }
  if (undecidedDirections) {
    return {
      ambiguous: true,
      kind: 'direction_fork',
      directions,
      note: '这几个方向会让第一章发生不同的事，先挑你最想看到的开局。',
    };
  }
  return { ambiguous: false, kind: 'none' };
}

function buildStandInStartTurn(query: string, referenceBundle: ReferenceBundle): StandInTurnPlan {
  const ambiguity = detectStandInAmbiguity(query);
  const referencesWork = /《[^》]+》|逆天邪神|火星引力|茉莉|隐杀|顾家明|赘婿|诡秘之主/.test(query) ||
    referenceBundle.items.some((item) =>
      isCatalogMetaItem(item) || item.kind === REFERENCE_ITEM_KINDS.PUBLIC_DOMAIN_EXCERPT,
    );
  const questions: IntakeQuestion[] = [];
  if (ambiguity.ambiguous) {
    const directions = ambiguity.directions ?? (ambiguity.kind === 'banana_author'
      ? ['《隐杀》一路的都市烟火', '《赘婿》一路的历史权谋']
      : ['西幻悬疑', '东方武侠', '废土冒险']);
    questions.push({
      id: 'q_1_disamb',
      kind: 'single',
      prompt: '你更想读哪个方向？',
      targetDimension: '题材消歧',
      isDisambiguation: true,
      options: directions.map((direction, i) => ({
        id: `opt_disamb_${i + 1}`, label: direction, excerpt: direction,
      })),
    });
  }

  if (referencesWork || ambiguity.kind === 'banana_author' || ambiguity.kind === 'squid_author') {
    questions.push({
      id: 'q_1_reference',
      kind: 'single',
      prompt: '想借这个味道写原创，还是接着人物和世界写同人？',
      targetDimension: '参考用法',
      options: [
        { id: 'opt_remix', label: '原创借味', excerpt: '借读感，写新的世界和人物' },
        { id: 'opt_fanfic', label: '同人续写', excerpt: '沿用提到的角色或世界继续写' },
      ],
    });
  }

  if (!ambiguity.ambiguous) {
    const lanes: Array<[ReadingVibePreset, string, string]> = [
      ['hot_blooded', '热血玄幻升级爽文', '节奏利落，步步破局变强，看主角痛快反击与拿回报'],
      ['playful_witty', '轻松吐槽日常', '带梗轻快、嘴硬斗嘴，轻松氛围里有反差和笑点'],
      ['sharp_tension', '宿命强拉扯', '双强博弈、恩怨羁绊与锋利推拉，情绪张力拉满'],
      ['noir_suspense', '冷峻悬疑', '层层伏笔、诡谲规则或信息差反转，冷利有钩子'],
      ['warm_slice', '市井烟火', '活色生香的人情冷暖与日常细节，温和里有暗涌'],
      ['literary_restraint', '文艺留白', '节制叙事、重画面余韵与人物内心波澜'],
    ];
    const likelyLane = VIBE_CUES.find(([, cue]) => cue.test(query))?.[0];
    const options = [
      ...lanes.filter(([preset]) => preset === likelyLane),
      ...lanes.filter(([preset]) => preset !== likelyLane),
    ];
    questions.push({
      id: 'q_1_vibe',
      kind: 'single',
      prompt: '这本书想读起来是什么感觉？',
      targetDimension: '题材与读感',
      allowCustomNote: true,
      options: options.map(([preset, label, excerpt]) => ({ id: `opt_vibe_${preset}`, label, excerpt })),
    });
  }

  questions.push({
    id: 'q_1_opening',
    kind: 'text',
    prompt: '有没有想看的开场、元素，或明确不想看的内容？',
    targetDimension: '开篇与边界',
    placeholder: '可以留空',
    options: [],
  });

  return {
    readyToCommit: false,
    hasAmbiguity: ambiguity.ambiguous,
    ambiguityNote: ambiguity.note,
    step: {
      stepIndex: 1,
      gentleQuestion: questions[0].prompt,
      options: questions[0].options,
      allowSkipLabel: DEFAULT_ALLOW_SKIP_LABEL,
      questionKind: 'group',
      questions,
    },
  };
}

function buildStandInNextTurn(session: EmpathyIntakeSession): StandInTurnPlan {
  const disambiguation = session.steps[0]?.questions?.find((question) => question.isDisambiguation);
  const answer = session.selectedChoices.find((choice) => choice.stepIndex === 1);
  const resolved = answer?.answers?.some((item) =>
    item.questionId === disambiguation?.id && hasQuestionAnswerContent(item),
  ) || (answer && !answer.answers?.length && hasIntakeChoiceContent(answer));
  if (session.hasAmbiguity && disambiguation && !resolved && session.steps.length === 1) {
    return {
      readyToCommit: false,
      hasAmbiguity: true,
      ambiguityNote: session.ambiguityNote,
      step: {
        stepIndex: 2,
        gentleQuestion: disambiguation.prompt,
        options: disambiguation.options,
        allowSkipLabel: DEFAULT_ALLOW_SKIP_LABEL,
        questionKind: 'single',
        questions: [disambiguation],
      },
    };
  }
  return { readyToCommit: true, stopReason: '方向已清楚，可以开书。' };
}

function buildIntakeSystemPrompt(): string {
  return `帮读者选定想看的故事。第一轮只用一屏，最多三道简短、具体的问题，已经说清的就略过。
- 提到作品、作者或角色时，确认是原创借味还是同人续写。若确实有两个会改变写法的方向（如悬疑还是修仙），用一道 isDisambiguation 题问清楚，并标记 hasAmbiguity。书目只用于核对，查不到本身不构成歧义。
- 题材或读感还没定时，给几条贴合这条灵感的选项，如热血玄幻升级爽文、轻松吐槽日常、宿命强拉扯、冷峻悬疑、市井烟火、暗黑诡谲、文艺留白。
- 可选问一句想看的开场、元素或雷点，允许留空。
通常一轮就够。只有方向仍有实质分岔才追问。可以随时跳过，方向清楚就返回 readyToCommit: true。只输出 JSON。`;
}

function validateTurnPayload(
  parsed: Record<string, unknown>,
  expectedStepIndex: number,
  allowMultiStepLegacy: boolean,
): { ok: true; value: { readyToCommit: boolean; stopReason?: string; recognitionNote?: string; hasAmbiguity?: boolean; ambiguityNote?: string; steps: EmpathyPromptStep[]; legacyStatic: boolean } } | { ok: false; reason: string } {
  const readyToCommit = parsed.readyToCommit === true;
  const stopReason =
    typeof parsed.stopReason === 'string' && parsed.stopReason.trim()
      ? parsed.stopReason.trim()
      : undefined;
  const recognitionNote =
    typeof parsed.recognitionNote === 'string' && parsed.recognitionNote.trim()
      ? parsed.recognitionNote.trim()
      : undefined;
  const hasAmbiguity =
    typeof parsed.hasAmbiguity === 'boolean' ? parsed.hasAmbiguity : undefined;
  const ambiguityNote =
    typeof parsed.ambiguityNote === 'string' && parsed.ambiguityNote.trim()
      ? parsed.ambiguityNote.trim()
      : undefined;

  if (readyToCommit) {
    return {
      ok: true,
      value: {
        readyToCommit: true,
        stopReason: stopReason || '核心偏好已清晰，可直接落墨开书。',
        recognitionNote,
        hasAmbiguity: false,
        ambiguityNote: undefined,
        steps: [],
        legacyStatic: false,
      },
    };
  }

  // Accept either formal single `step` OR array `steps` (also backwards-compatible with legacy mocks)
  const steps: EmpathyPromptStep[] = [];
  let legacyStatic = false;

  if (parsed.step && typeof parsed.step === 'object' && !Array.isArray(parsed.step)) {
    const normalized = normalizePromptStep(
      {
        recognitionNote,
        ...(parsed.step as Record<string, unknown>),
      },
      expectedStepIndex,
    );
    if (normalized) {
      steps.push(normalized);
    }
  } else if (Array.isArray(parsed.steps)) {
    const rawSteps = parsed.steps as Array<Record<string, unknown>>;
    const limit = allowMultiStepLegacy ? Math.min(4, rawSteps.length) : 1;
    const allLackQuestions = rawSteps.every((s) => !Array.isArray(s?.questions));
    if (allowMultiStepLegacy && rawSteps.length > 1 && allLackQuestions && parsed.readyToCommit === undefined) {
      legacyStatic = true;
    }
    for (let i = 0; i < Math.min(limit, rawSteps.length); i++) {
      const normalized = normalizePromptStep(
        {
          ...(i === 0 && recognitionNote ? { recognitionNote } : {}),
          ...(rawSteps[i] ?? {}),
        },
        allowMultiStepLegacy ? i + 1 : expectedStepIndex,
      );
      if (normalized) {
        steps.push(normalized);
      }
    }
  }

  if (steps.length === 0) {
    return {
      ok: false,
      reason: '未返回 readyToCommit=true 且缺少有效的 step / steps（需包含合法 questions 或至少 2 个选项）',
    };
  }

  const inferredAmbiguity =
    hasAmbiguity ??
    steps.some((s) => (s.questions ?? []).some((q) => Boolean(q.isDisambiguation)));

  return {
    ok: true,
    value: {
      readyToCommit: false,
      stopReason,
      recognitionNote,
      hasAmbiguity: inferredAmbiguity,
      ambiguityNote: ambiguityNote || (inferredAmbiguity ? recognitionNote : undefined),
      steps,
      legacyStatic,
    },
  };
}

/**
 * Formal Book-Opening Empathy Intake Service:
 * - Integrates `./referenceBundle` (`buildReferenceBundle(seed, userExcerpt)`) into both intake & commit.
 * - Supports adaptive multi-round questioning across `single`, `multi`, `rank`, `text`, and merged independent questions.
 * - Honestly disambiguates ambiguous/unverified genres & works without fabricating facts.
 * - Allows model convergence (`readyToCommit`) AND user skip-anytime preserving every confirmed + current-page answer.
 * - Saves the reader’s seed and answers alongside the reference bundle.
 */
export class EmpathyIntakeService extends Service {
  private readonly sessions = new Map<string, EmpathyIntakeSession>();

  constructor(ctx: Context) {
    super(ctx, 'empathyIntake');
  }

  getSession(sessionId: string): EmpathyIntakeSession | undefined {
    return this.sessions.get(sessionId);
  }

  async startIntake(
    queryOrParams: string | StartIntakeParams,
    optionsOrSignal?: AbortSignal | StartIntakeOptions,
  ): Promise<{ session: EmpathyIntakeSession; telemetrySteps: StepTelemetry[] }> {
    const normalizedParams: StartIntakeParams =
      typeof queryOrParams === 'string'
        ? optionsOrSignal && 'aborted' in optionsOrSignal
          ? { query: queryOrParams, signal: optionsOrSignal }
          : { query: queryOrParams, ...(optionsOrSignal ?? {}) }
        : queryOrParams;

    const cleanUserExcerpt = normalizedParams.userExcerpt?.trim() || undefined;
    const requestedMode = normalizedParams.flowMode ?? 'formal';
    const maxRounds = Math.max(
      1,
      Math.min(5, Math.floor(normalizedParams.maxRounds ?? DEFAULT_MAX_ROUNDS)),
    );

    throwIfIntakeAborted(normalizedParams.signal);
    const referenceBundle = await buildReferenceBundle(normalizedParams.query, cleanUserExcerpt, {
      enableOriginalCalibrationFallback: false,
    });
    const referenceSources = extractReferenceSources(referenceBundle);
    const standInPlan = buildStandInStartTurn(normalizedParams.query, referenceBundle);

    const stablePrefixPrompt = buildIntakeSystemPrompt();
    const dynamicUserPrompt = `【用户输入（Give Anything）】：${normalizedParams.query}
${cleanUserExcerpt ? `【用户自贴参考文本（节选）】：\n${cleanUserExcerpt.slice(0, 1200)}\n` : ''}
${formatReferenceBundleForPrompt(referenceBundle)}

当前是第 1 轮（交互预算上限 ${maxRounds} 轮；若信息已非常充分可直接收束）。
请输出严格 JSON：
{
  "readyToCommit": false,
  "stopReason": "仅当 readyToCommit=true 时填写收束说明",
  "hasAmbiguity": false,
  "ambiguityNote": "仅在存在会改变第一章写法的真实分岔时填写",
  "recognitionNote": "可选的简短确认",
  "step": {
    "stepIndex": 1,
    "allowSkipLabel": "随缘，直接翻开第一页",
    "questions": [
      {
        "id": "q_1_1",
        "kind": "single | multi | rank | text",
        "prompt": "高区分度问题（按题材定制，直击影响写法的真实分岔）",
        "helperText": "可选简短操作或消歧说明",
        "targetDimension": "对应下游维度（如：作品消歧/节奏烈度/情绪重心/硬边界）",
        "isDisambiguation": false,
        "allowCustomNote": true,
        "maxSelections": 2,
        "placeholder": "仅 text 题填写占位引导",
        "options": [
          { "id": "opt_1a", "label": "短标签", "excerpt": "具体而有区分度的选项内容", "caption": "可选注脚" }
        ]
      }
    ]
  }
}`;

    const res = await invokeStructuredJson<{
      readyToCommit: boolean;
      stopReason?: string;
      recognitionNote?: string;
      hasAmbiguity?: boolean;
      ambiguityNote?: string;
      steps: EmpathyPromptStep[];
      legacyStatic: boolean;
    }>({
      router: this.ctx.modelRouter,
      pluginId: 'crew.empathy-intake.start',
      role: 'empathy_intake',
      stablePrefixPrompt,
      dynamicUserPrompt,
      schemaHint:
        '{ "readyToCommit": boolean, "hasAmbiguity"?: boolean, "recognitionNote"?: string, "step": { "stepIndex": 1, "allowSkipLabel": string, "questions": [{ "id", "kind": "single|multi|rank|text", "prompt", "options": [...] }] } }',
      maxTokens: 1600,
      standInOutputHint: 560,
      signal: normalizedParams.signal,
      standInFallback: () => ({
        readyToCommit: standInPlan.readyToCommit,
        stopReason: standInPlan.stopReason,
        recognitionNote: standInPlan.recognitionNote,
        hasAmbiguity: standInPlan.hasAmbiguity,
        ambiguityNote: standInPlan.ambiguityNote,
        steps: standInPlan.step ? [standInPlan.step] : [],
        legacyStatic: false,
      }),
      validate: (parsed) => validateTurnPayload(parsed, 1, true),
    });

    const effectiveFlowMode: 'formal' | 'legacy' =
      requestedMode === 'legacy' || res.data.legacyStatic ? 'legacy' : 'formal';

    const session: EmpathyIntakeSession = {
      id: `intake_${crypto.randomUUID().slice(0, 8)}`,
      sourceQuery: normalizedParams.query,
      userExcerpt: cleanUserExcerpt,
      referenceBundle,
      referenceSources,
      steps: res.data.steps,
      selectedChoices: [],
      flowMode: effectiveFlowMode,
      readyToCommit: res.data.readyToCommit,
      stopReason: res.data.stopReason,
      roundCount: res.data.steps.length,
      maxRounds,
      hasAmbiguity: res.data.hasAmbiguity,
      ambiguityNote: res.data.ambiguityNote,
      createdAt: new Date().toISOString(),
    };

    this.sessions.set(session.id, session);
    if (this.sessions.size > 100) {
      const oldestKey = this.sessions.keys().next().value;
      if (oldestKey) this.sessions.delete(oldestKey);
    }

    return {
      session,
      telemetrySteps: res.telemetrySteps,
    };
  }

  /**
   * Advances a formal multi-round intake session by one turn:
   * - Persists the submitted answer(s) into `session.selectedChoices`
   * - Rebuilds `referenceBundle` if user newly pasted/edited a reference excerpt
   * - Lets the model either converge (`readyToCommit: true`) or propose the next targeted screen
   *   (single / multi / rank / text / merged independent questions) based on full history.
   */
  async advanceIntake(
    params: AdvanceIntakeParams,
  ): Promise<{ session: EmpathyIntakeSession; telemetrySteps: StepTelemetry[] }> {
    throwIfIntakeAborted(params.signal);
    const session = this.sessions.get(params.sessionId);
    if (!session) {
      throw new Error(`采风会话不存在或已过期: ${params.sessionId}`);
    }

    const incoming: EmpathyIntakeChoice[] = [];
    if (Array.isArray(params.choices)) {
      incoming.push(...params.choices);
    }
    if (params.choice) {
      incoming.push(params.choice);
    }

    session.selectedChoices = mergeIntakeChoices(session.selectedChoices, incoming).filter((c) =>
      hasIntakeChoiceContent(c),
    );

    if (params.userExcerpt !== undefined) {
      const nextExcerpt = params.userExcerpt.trim() || undefined;
      if (nextExcerpt !== session.userExcerpt) {
        session.userExcerpt = nextExcerpt;
        session.referenceBundle = await buildReferenceBundle(session.sourceQuery, nextExcerpt, {
          previousBundle: session.referenceBundle,
          enableOriginalCalibrationFallback: false,
        });
        session.referenceSources = extractReferenceSources(session.referenceBundle);
      }
    }

    const maxRounds = session.maxRounds ?? DEFAULT_MAX_ROUNDS;
    const nextStepIndex = session.steps.length + 1;

    // Respect budget ceiling cleanly without wasting an extra model turn
    if (session.flowMode === 'legacy' || nextStepIndex > maxRounds) {
      session.readyToCommit = true;
      session.stopReason = '已收齐关键偏好，现在即可落墨开书。';
      session.hasAmbiguity = false;
      session.ambiguityNote = undefined;
      return { session, telemetrySteps: [] };
    }

    const historyLines = formatChoicesForPrompt(session, session.selectedChoices);
    const askedPrompts = session.steps
      .flatMap((s) =>
        getStepQuestions(s).map((q) => `- 第${s.stepIndex}轮 [${q.kind}] ${q.prompt}`),
      )
      .join('\n');

    const stablePrefixPrompt = buildIntakeSystemPrompt();
    const dynamicUserPrompt = `【用户输入（Give Anything）】：${session.sourceQuery}
${session.userExcerpt ? `【用户自贴参考文本（节选）】：\n${session.userExcerpt.slice(0, 1200)}\n` : ''}
${formatReferenceBundleForPrompt(session.referenceBundle)}

【已问过的问题（切勿重复发问）】：
${askedPrompts || '（暂无）'}

【截至目前读者的全部历史回答】：
${historyLines.length > 0 ? historyLines.join('\n') : '（读者上一轮未做具体选择，可温和收敛或给出一道更直白的高区分度问题）'}

已完成 ${session.steps.length} 轮。方向已清楚则返回 readyToCommit: true。只有还有实质分岔才给下一屏。

严格输出 JSON：
{
  "readyToCommit": false,
  "stopReason": "若 readyToCommit=true 填写简短收束理由",
  "hasAmbiguity": false,
  "ambiguityNote": "若仍有未解歧义说明",
  "recognitionNote": "可选的一句自然衔接或确认",
  "step": {
    "stepIndex": ${nextStepIndex},
    "allowSkipLabel": "随缘，直接翻开第一页",
    "questions": [ ... ]
  }
}`;

    const standInNext = buildStandInNextTurn(session);

    const res = await invokeStructuredJson<{
      readyToCommit: boolean;
      stopReason?: string;
      recognitionNote?: string;
      hasAmbiguity?: boolean;
      ambiguityNote?: string;
      steps: EmpathyPromptStep[];
      legacyStatic: boolean;
    }>({
      router: this.ctx.modelRouter,
      pluginId: 'crew.empathy-intake.turn',
      role: 'empathy_intake',
      stablePrefixPrompt,
      dynamicUserPrompt,
      schemaHint:
        '{ "readyToCommit": boolean, "stopReason"?: string, "step"?: { "stepIndex": number, "allowSkipLabel": string, "questions": [{ "id", "kind": "single|multi|rank|text", "prompt", "options": [...] }] } }',
      maxTokens: 1500,
      standInOutputHint: 480,
      signal: params.signal,
      standInFallback: () => ({
        readyToCommit: standInNext.readyToCommit,
        stopReason: standInNext.stopReason,
        recognitionNote: standInNext.recognitionNote,
        hasAmbiguity: standInNext.hasAmbiguity,
        ambiguityNote: standInNext.ambiguityNote,
        steps: standInNext.step ? [standInNext.step] : [],
        legacyStatic: false,
      }),
      validate: (parsed) => validateTurnPayload(parsed, nextStepIndex, false),
    });

    if (res.data.readyToCommit || res.data.steps.length === 0) {
      session.readyToCommit = true;
      session.stopReason = res.data.stopReason || '偏好已清晰，可直接落墨开书。';
      session.hasAmbiguity = false;
      session.ambiguityNote = undefined;
    } else {
      const nextStep = res.data.steps[0]!;
      nextStep.stepIndex = nextStepIndex;
      session.steps.push(nextStep);
      session.roundCount = session.steps.length;
      session.readyToCommit = false;
      session.stopReason = undefined;
      session.hasAmbiguity = res.data.hasAmbiguity;
      session.ambiguityNote = res.data.ambiguityNote;
    }

    return {
      session,
      telemetrySteps: res.telemetrySteps,
    };
  }

  private async generateCraftExemplar(
    committed: CommittedIntakePayload,
    parentSignal?: AbortSignal,
  ): Promise<{ item?: ReferenceBundleItem; note: string }> {
    throwIfIntakeAborted(parentSignal);
    const configuredTimeout = process.env.NOVEL_HARNESS_CALIBRATION_TIMEOUT_MS?.trim();
    const parsedTimeout = configuredTimeout ? Number(configuredTimeout) : NaN;
    const timeoutMs = Number.isFinite(parsedTimeout)
      ? Math.min(120_000, Math.max(1_000, Math.floor(parsedTimeout)))
      : 45_000;
    const timeoutNote = `动态原创试音超时（${timeoutMs} ms）。`;

    const controller = new AbortController();
    const signal = parentSignal
      ? AbortSignal.any([parentSignal, controller.signal])
      : controller.signal;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    try {
      const router = this.ctx.modelRouter;
      if (router.getRouteForRole('prose_renderer').providerType === 'standin') {
        return { note: '主笔模型为替身，已跳过动态原创试音。' };
      }
      const deadline = new Promise<undefined>((resolve) => {
        onAbort = () => resolve(undefined);
        signal.addEventListener('abort', onAbort, { once: true });
        timer = setTimeout(() => controller.abort(), timeoutMs);
      });
      const result = await Promise.race([
        deadline,
        router.invoke({
          pluginId: 'crew.empathy-intake.craft-exemplar',
          role: 'prose_renderer',
          stablePrefixPrompt: `根据已确认的语感、节奏与张力目标写两段独立的原创试音，共 1000～1600 字。
分别以【样带一·节奏与气韵】和【样带二·对话与张力】开头，直接输出纯文本。
两段均须使用与本书人物、情节和场景完全无关的临时人物和独立场景。不得提及或复用本书人名。
不得模仿或复制任何受版权保护作品的情节、人名或引文。仅写具体感官叙事与对话，禁止元评论、技法解释、抽象说教或围栏。`,
          dynamicUserPrompt: `确认的读感：${committed.workspace.vibeProfile.label}
确认的题材：${committed.worldStage}

读者原始灵感：${committed.workspace.readerIntent?.sourceQuery}
读者确认的偏好：${committed.workspace.readerIntent?.confirmedPreferences.join('\n')}`,
          jsonMode: false,
          maxTokens: 1600,
          signal,
        }),
      ]);
      if (controller.signal.aborted) return { note: timeoutNote };
      if (!result || result.usedStandIn) return { note: '动态原创试音失败，未取得主笔模型正文。' };
      const text = result.text.replace(/^[\t ]*```[^\r\n]*$/gm, '').replace(/```/g, '').trim();
      if (text.replace(/\s+/g, '').length < 260) return { note: '动态原创试音正文过短（不足 260 字）。' };
      const item = formatOriginalCalibrationItem({
        title: '专属技法试音',
        text,
        origin: 'dynamic_craft_exemplar',
      });
      if (!item) return { note: '动态原创试音失败，无法格式化正文。' };
      item.source = 'original_calibration:dynamic_craft_exemplar | material=synthetic_optional | 非原著原文';
      committed.telemetrySteps.push(result.telemetry);
      return { item, note: '已生成动态原创技法试音样本（非原著原文）。' };
    } catch {
      return { note: controller.signal.aborted ? timeoutNote : '动态原创试音失败，主笔模型调用出错。' };
    } finally {
      clearTimeout(timer);
      if (onAbort) signal.removeEventListener('abort', onAbort);
      throwIfIntakeAborted(parentSignal);
    }
  }

  private async attachPostIntakeCalibration(
    committed: CommittedIntakePayload,
    sourceQuery: string,
    signal?: AbortSignal,
  ): Promise<void> {
    throwIfIntakeAborted(signal);
    const bundle = {
      ...committed.referenceBundle,
      items: committed.referenceBundle.items.filter((item) => !isOriginalCalibrationItem(item)),
      notes: [...(committed.referenceBundle.notes ?? [])],
    };
    if (!bundle.items.some(isRealProseReferenceItem) && resolveOriginalCalibrationFallbackEnabled()) {
      const { vibeProfile, worldStage } = committed;
      const flag = process.env.NOVEL_HARNESS_DYNAMIC_CALIBRATION?.trim().toLowerCase();
      const dynamicEnabled = flag === '1' || flag === 'true' || flag === 'on';
      const dynamic = dynamicEnabled ? await this.generateCraftExemplar(committed, signal) : undefined;
      if (dynamic) bundle.notes.push(dynamic.note);
      if (dynamic?.item) {
        bundle.items.push(dynamic.item);
      } else {
        const selected = selectCuratedCraftExemplars({ vibeProfile, worldStage, seed: sourceQuery });
        bundle.items.push(...selected.items);
        const note = selected.items.length > 0
          ? `已为「${vibeProfile.label}」与「${worldStage}」匹配 ${selected.items.length} 段原创试音样本。`
          : '未找到匹配读感和题材的精选试音样本。';
        bundle.notes.push(dynamicEnabled && selected.items.length > 0 ? `已回退至精选样本。${note}` : note);
      }
    }
    committed.referenceBundle = bundle;
    committed.workspace.referenceBundle = bundle;
    committed.referenceSources = extractReferenceSources(bundle);
  }

  async commitIntake(
    params: CommitIntakeParams,
  ): Promise<{ session?: EmpathyIntakeSession; committed: CommittedIntakePayload }> {
    throwIfIntakeAborted(params.signal);
    const session = params.sessionId ? this.sessions.get(params.sessionId) : undefined;
    const sourceQuery = session?.sourceQuery ?? params.queryFallback ?? '长夜灯火';
    const effectiveUserExcerpt =
      params.userExcerpt !== undefined
        ? params.userExcerpt.trim() || undefined
        : session?.userExcerpt;

    // Ensure referenceBundle is always built & up-to-date even for direct commit calls
    let referenceBundle = session?.referenceBundle;
    if (
      !referenceBundle ||
      (params.userExcerpt !== undefined && effectiveUserExcerpt !== session?.userExcerpt)
    ) {
      referenceBundle = await buildReferenceBundle(sourceQuery, effectiveUserExcerpt, {
        previousBundle: referenceBundle,
        enableOriginalCalibrationFallback: false,
      });
      if (session) {
        session.userExcerpt = effectiveUserExcerpt;
        session.referenceBundle = referenceBundle;
        session.referenceSources = extractReferenceSources(referenceBundle);
      }
    }

    // Always preserve ALL confirmed prior answers + current-page non-empty answers, even when skipAll=true!
    const incomingChoices = params.choices ?? [];
    const mergedChoices = session
      ? mergeIntakeChoices(session.selectedChoices, incomingChoices, Boolean(params.skipAll))
      : incomingChoices;

    const choices = params.skipAll
      ? mergedChoices.filter((c) => hasIntakeChoiceContent(c))
      : mergedChoices.filter((c) => !c.skipped || hasIntakeChoiceContent(c));

    if (session) {
      session.selectedChoices = choices;
    }

    const choiceDescriptions = formatChoicesForPrompt(session, choices);
    const selectedVibe = choices.flatMap((choice) => [
      choice.optionId,
      ...(Array.isArray(choice.answers)
        ? choice.answers.filter((answer) => answer && !answer.skipped).map((answer) => answer.selectedOptionId)
        : []),
    ]).reverse().find((id) => typeof id === 'string' && id.startsWith('opt_vibe_'))?.slice('opt_vibe_'.length);
    const readerVibeSignals = [
      selectedVibe ?? '',
      ...choiceDescriptions.map((line) => line.replace(/在「[^」]+」中，读者/g, '')),
      sourceQuery,
    ];
    const stablePrefixPrompt = `为读者生成小说封面信息，只输出 JSON。
bookTitle 是贴合题材和读感的书名。epigraph 是一行短引语，可用 omitEpigraph: true 并返回空字符串。worldStage 是简短的题材标签。可附上 vibeProfile 标明读感及书名口吻。`;
    const dynamicUserPrompt = `【读者原始灵感】${sourceQuery}
【读者确认的偏好】
${choiceDescriptions.join('\n')}

${formatReferenceBundleForPrompt(referenceBundle)}`;

    type Cover = Pick<CommittedIntakePayload, 'bookTitle' | 'epigraph' | 'worldStage'> & {
      vibeProfile: StoryVibeProfile;
    };

    const res = await invokeStructuredJson<Cover>({
      router: this.ctx.modelRouter,
      pluginId: 'crew.empathy-intake.commit',
      role: 'empathy_intake',
      stablePrefixPrompt,
      dynamicUserPrompt,
      schemaHint:
        '{ "bookTitle": string, "epigraph": string, "worldStage": string, "vibeProfile"?: { "preset": "hot_blooded|playful_witty|sharp_tension|noir_suspense|warm_slice|literary_restraint", "label": string, "titleStyle": string, "omitEpigraph"?: boolean } }',
      maxTokens: 600,
      standInOutputHint: 120,
      signal: params.signal,
      standInFallback: () => {
        const seed = sourceQuery.trim().replace(/[《》]/g, '');
        const preset = inferReadingVibe(readerVibeSignals, seed);
        const stages: Array<[RegExp, string]> = [
          [/玄幻|修仙|修真|逆天邪神/, '东方玄幻'],
          [/权谋|赘婿/, '历史权谋'],
          [/悬疑|推理|怪谈/, '悬疑'],
          [/市井烟火|都市烟火|隐杀/, '都市烟火'],
        ];
        const worldStage = readerVibeSignals
          .map((text) => stages.find(([cue]) => cue.test(text))?.[1])
          .find(Boolean) ?? '原创长篇';
        return {
          bookTitle: seed.split(/[\n，。！？]/, 1)[0].slice(0, 18).trim() || '长夜灯火',
          epigraph: '',
          worldStage,
          vibeProfile: normalizeVibeProfile({ omitEpigraph: true }, () => preset),
        };
      },
      validate: (parsed) => {
        const bookTitle = typeof parsed.bookTitle === 'string'
          ? parsed.bookTitle.replace(/[《》]/g, '').trim().slice(0, 48)
          : '';
        if (!bookTitle) return { ok: false, reason: '缺少有效的 bookTitle' };
        const worldStage = typeof parsed.worldStage === 'string'
          ? parsed.worldStage.trim().slice(0, 32) || '原创长篇'
          : '原创长篇';
        const vibeProfile = normalizeVibeProfile(parsed.vibeProfile, () =>
          inferReadingVibe(readerVibeSignals, worldStage));
        const epigraph = !vibeProfile.omitEpigraph && typeof parsed.epigraph === 'string'
          ? parsed.epigraph.trim().replace(/\s*\r?\n\s*/g, ' ').slice(0, 100)
          : '';
        if (!epigraph) vibeProfile.omitEpigraph = true;
        return { ok: true, value: { bookTitle, epigraph, worldStage, vibeProfile } };
      },
    });

    const { vibeProfile, ...cover } = res.data;
    const committed: CommittedIntakePayload = {
      ...cover,
      vibeProfile,
      soulMd: '',
      creativeBrief: '',
      initialCodex: [],
      referenceBundle,
      referenceSources: extractReferenceSources(referenceBundle),
      telemetrySteps: res.telemetrySteps,
      workspace: {
        version: 3,
        readerIntent: {
          sourceQuery,
          confirmedPreferences: choiceDescriptions,
          hasExplicitSkip: Boolean(params.skipAll),
        },
        soulMd: '',
        soulEmergentFromProse: false,
        creativeBrief: '',
        vibeProfile,
        referenceBundle,
        codex: [],
        volumeMilestonesMd: '',
        recentSummaries: [],
        whisperMd: '',
        pendingReaderNotes: [],
      },
    };

    await this.attachPostIntakeCalibration(committed, sourceQuery, params.signal);
    throwIfIntakeAborted(params.signal);

    if (session) {
      session.prelude = {
        bookTitle: committed.bookTitle,
        epigraph: committed.epigraph,
        referenceSources: committed.referenceSources,
      };
    }

    return { session, committed };
  }
}

export const empathyIntakePlugin = {
  name: 'crew-empathy-intake',
  inject: ['pluginRegistry', 'modelRouter'] as const,
  apply(ctx: Context): void {
    new EmpathyIntakeService(ctx);
    const dispose = ctx.pluginRegistry.register({
      id: 'crew-empathy-intake',
      name: '开书采风与封面插件',
      version: '3.1.0',
      category: 'crew',
      role: 'empathy_intake',
      description:
        '接入合规参考包，澄清故事方向，保留读者原话并生成封面。',
      status: 'active',
      cordisService: 'empathyIntake',
    });
    ctx.effect(() => dispose);
  },
};
