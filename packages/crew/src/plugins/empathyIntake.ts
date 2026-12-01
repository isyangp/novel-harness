import crypto from 'node:crypto';
import { Context, Service } from '@deepseek-ai/cordis';
import type {
  CodexCategory,
  CodexEntry,
  EmpathyIntakeChoice,
  EmpathyIntakeSession,
  EmpathyPromptStep,
  EmpathySliceOption,
  IntakeQuestion,
  IntakeQuestionAnswer,
  IntakeQuestionKind,
  ReferenceBundle,
  ReferenceSourceAttribution,
  StepTelemetry,
  StoryWorkspaceSnapshot,
} from '@novel-harness/contracts';
import '@novel-harness/kernel';
import { invokeStructuredJson } from '../utils/llmJson.js';
import {
  buildReferenceBundle,
  formatOriginalCalibrationItem,
  isCatalogMetaItem,
  isOriginalCalibrationItem,
  isProseReferenceItem,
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
  workspace: StoryWorkspaceSnapshot;
  worldStage: string;
  creativeBrief: string;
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
const DEFAULT_MAX_ROUNDS = 4;
const VALID_QUESTION_KINDS = new Set<IntakeQuestionKind>(['single', 'multi', 'rank', 'text']);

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
): EmpathyIntakeChoice[] {
  const byStep = new Map<number, EmpathyIntakeChoice>();
  for (const item of existing) {
    if (!item || typeof item.stepIndex !== 'number') continue;
    byStep.set(item.stepIndex, item);
  }
  for (const item of incoming) {
    if (!item || typeof item.stepIndex !== 'number') continue;
    const prev = byStep.get(item.stepIndex);
    if (!prev || hasIntakeChoiceContent(item) || !hasIntakeChoiceContent(prev)) {
      byStep.set(item.stepIndex, item);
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

  if (answer.kind === 'single' && answer.selectedOptionId) {
    const opt = options.find((o) => o.id === answer.selectedOptionId);
    parts.push(
      `${prefix}在「${promptTitle}」中，读者单选了：“${describeOptionText(opt, answer.selectedOptionId)}”`,
    );
  } else if (answer.kind === 'multi' && answer.selectedOptionIds?.length) {
    const picked = answer.selectedOptionIds
      .map((id) => describeOptionText(options.find((o) => o.id === id), id))
      .join('；');
    parts.push(`${prefix}在「${promptTitle}」中，读者多选了：${picked}`);
  } else if (answer.kind === 'rank' && answer.rankedOptionIds?.length) {
    const ranked = answer.rankedOptionIds
      .map((id, idx) => `${idx + 1}. ${describeOptionText(options.find((o) => o.id === id), id)}`)
      .join(' > ');
    parts.push(`${prefix}在「${promptTitle}」中，读者按优先级排序（高→低）：${ranked}`);
  } else if (answer.kind === 'text' && answer.textValue?.trim()) {
    parts.push(`${prefix}在「${promptTitle}」中，读者直接写下明确诉求：「${answer.textValue.trim()}」`);
  }

  if (answer.kind !== 'text' && answer.textValue?.trim()) {
    parts.push(`补充说明：「${answer.textValue.trim()}」`);
  }
  if (answer.freeWhisper?.trim()) {
    parts.push(`并附言：「${answer.freeWhisper.trim()}」`);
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
      if (c.freeWhisper?.trim()) {
        lines.push(`第 ${c.stepIndex} 轮整屏附言：「${c.freeWhisper.trim()}」`);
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
    } else if (c.textValue?.trim()) {
      parts.push(
        `在「${step?.gentleQuestion || `第${c.stepIndex}轮`}」中，读者直接写下明确诉求：「${c.textValue.trim()}」`,
      );
    }

    if (c.freeWhisper?.trim()) {
      parts.push(`并附言：「${c.freeWhisper.trim()}」`);
    }

    if (parts.length > 0) {
      lines.push(parts.join('，'));
    }
  }

  return lines;
}

function formatReferenceBundleForPrompt(
  bundle: ReferenceBundle | undefined,
  mode: 'intake' | 'commit',
): string {
  if (!bundle) {
    return '（未获取到外部参考包；若无法确信作品身份，请保持诚实并在采风中向读者核对，绝不编造。）';
  }

  const sections: string[] = [];
  const allItems = Array.isArray(bundle.items) ? bundle.items : [];
  const catalogItems = allItems.filter((item) => isCatalogMetaItem(item));
  const realProseItems = allItems.filter((item) => isRealProseReferenceItem(item));
  const calibrationItems = allItems.filter((item) => isOriginalCalibrationItem(item));

  if (catalogItems.length > 0) {
    const cap = mode === 'intake' ? 420 : 280;
    const lines = catalogItems.map(
      (item, idx) =>
        `  ${idx + 1}. ${item.title}${item.source ? ` [source=${item.source}]` : ''}\n     ${item.text.trim().slice(0, cap)}`,
    );
    sections.push(
      `【可核实书目/百科消歧信息（真实元数据 · 仅供身份与题材核对，严禁当作小说正文仿写）】\n${lines.join('\n')}`,
    );
  } else {
    sections.push(
      '【书目核验状态】本次未检索到可核实的公开书目记录（离线、隐私保护跳过或小众/原创输入）；如存在作品/题材歧义，请诚实追问，绝不臆造原著剧情或台词。',
    );
  }

  if (realProseItems.length > 0) {
    const cap = mode === 'intake' ? 600 : 1200;
    const lines = realProseItems.map(
      (item, idx) =>
        `  ${idx + 1}. [${item.kind} · 真实材料] ${item.title}${item.source ? ` | 来源：${item.source}` : ''}（仅参语域/句式/节奏，严禁复刻原著人名与桥段）\n     ${item.text.trim().slice(0, cap)}`,
    );
    sections.push(`【真实参考原文材料（读者自带 / 本地授权 / 可核实公版）】\n${lines.join('\n')}`);
  }

  if (calibrationItems.length > 0) {
    const cap = mode === 'intake' ? 400 : 800;
    const lines = calibrationItems.map(
      (item, idx) =>
        `  ${idx + 1}. [${item.kind} · 可选原创试音，非真实原著] ${item.title}${item.source ? ` | 来源：${item.source}` : ''}（严禁伪装成任何已出版作品原文）\n     ${item.text.trim().slice(0, cap)}`,
    );
    sections.push(`【可选原创语感试音样本（非真实原著材料）】\n${lines.join('\n')}`);
  }

  if (bundle.notes?.length) {
    sections.push(`【参考包说明】\n${bundle.notes.map((n) => `- ${n}`).join('\n')}`);
  }

  return sections.join('\n\n');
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
        isDisambiguation: Boolean(rq.isDisambiguation) || undefined,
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
// Offline Stand-In Engine (Full Multi-Round Formal Intake, Disambiguation & Brief)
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
  bundle?: ReferenceBundle,
): { ambiguous: boolean; kind: 'banana_author' | 'squid_author' | 'unverified' | 'none'; note?: string } {
  const q = query.trim();
  const hasYinsha = /隐杀|顾家明/.test(q);
  const hasZhuixu = /赘婿|宁毅/.test(q);
  const hasNitian = /逆天邪神|火星引力|茉莉/.test(q);
  const hasGuimi = /诡秘之主|克莱恩|灰雾/.test(q);
  const hasCatalogMeta = (bundle?.items ?? []).some((item) => isCatalogMetaItem(item));
  const hasDirectPdOrLicensed = (bundle?.items ?? []).some(
    (item) =>
      item.kind === REFERENCE_ITEM_KINDS.PUBLIC_DOMAIN_EXCERPT ||
      item.kind === REFERENCE_ITEM_KINDS.LICENSED_EXCERPT ||
      item.kind === REFERENCE_ITEM_KINDS.USER_EXCERPT,
  );
  // Short/unclear title or explicit genre clash cues
  const looksLikeUnknownTitleOrClash =
    /《[^》]+》/.test(q) ||
    (/混搭|还是|或者|\/|vs/i.test(q) && q.length >= 4) ||
    (q.length <= 6 && !/药铺|雪|雨|夜|灯|江湖|玄幻|都市|科幻|悬疑|权谋|修仙/.test(q));

  if (/愤怒的香蕉|香蕉/.test(q) && !hasYinsha && !hasZhuixu) {
    return {
      ambiguous: true,
      kind: 'banana_author',
      note: '「愤怒的香蕉」旗下作品气质差异很大：《隐杀》偏都市日常烟火与退路，《赘婿》偏历史商战与家国权谋，先对齐你想走的哪一脉。',
    };
  }
  if (/爱潜水的乌贼|乌贼/.test(q) && !hasGuimi && !/奥术神座|一世之尊|长夜余火/.test(q)) {
    return {
      ambiguous: true,
      kind: 'squid_author',
      note: '「爱潜水的乌贼」跨越西幻神秘学、东方武侠与废土多个赛道，不确定你心里想的是哪一种质地，先确认主航道。',
    };
  }
  if (
    !hasNitian &&
    !hasYinsha &&
    !hasZhuixu &&
    !hasGuimi &&
    !hasCatalogMeta &&
    !hasDirectPdOrLicensed &&
    looksLikeUnknownTitleOrClash
  ) {
    return {
      ambiguous: true,
      kind: 'unverified',
      note: '当前未检索到这部分灵感的确切公开书目记录，我不会臆造原著设定——先通过两道小问题对齐你想读的题材与气口。',
    };
  }
  return { ambiguous: false, kind: 'none' };
}

function buildStandInStartTurn(
  query: string,
  bundle: ReferenceBundle,
  userExcerpt?: string,
): StandInTurnPlan {
  const q = query.trim();
  const hasExcerpt = Boolean(userExcerpt && userExcerpt.trim().length >= 80);
  const ambiguity = detectStandInAmbiguity(q, bundle);

  // 1. Ambiguous author / unverified seed -> honest disambiguation + merged independent question
  if (ambiguity.ambiguous) {
    if (ambiguity.kind === 'banana_author') {
      const q1: IntakeQuestion = {
        id: 'q_1_disamb',
        kind: 'single',
        prompt: '先核对一下方向：提到这位作者，你此刻最想翻开哪一种底色？',
        helperText: '作者名对应多部风格迥异的作品，先消歧再定调',
        targetDimension: '作品与题材消歧',
        isDisambiguation: true,
        allowCustomNote: true,
        options: [
          {
            id: 'opt_disamb_yinsha',
            label: '都市烟火 · 隐杀脉',
            excerpt: '“以后我想开一间骨科小诊所，灵静弹琴，沙沙帮忙。工资不多，但是很安稳。”——冷刃收鞘后的市井体温与绵长日常。',
            caption: '都市生活流 + 暗世界余波',
          },
          {
            id: 'opt_disamb_zhuixu',
            label: '历史权谋 · 赘婿脉',
            excerpt: '从商贾宅院的市井算计起步，一路滚进家国动荡、棋局博弈与时代洪流。',
            caption: '历史群像 + 布局破局',
          },
          {
            id: 'opt_disamb_blend',
            label: '只借克制笔法，题材另起',
            excerpt: '不绑死具体旧作，只想要这种人物鲜活、克制有后劲的叙事质地，舞台可以全新展开。',
            caption: '借气口不借壳',
          },
        ],
      };
      const q2: IntakeQuestion = {
        id: 'q_1_focus',
        kind: 'multi',
        prompt: '前五章里，你最希望先尝到哪两样东西？（可多选，最多 2 项）',
        targetDimension: '开篇核心兑现点',
        maxSelections: 2,
        allowCustomNote: false,
        options: [
          {
            id: 'opt_focus_daily',
            label: '市井烟火与人情味',
            excerpt: '买菜做饭、街坊拌嘴、不急着端架子的真实呼吸感',
          },
          {
            id: 'opt_focus_scheme',
            label: '步步为营的智力博弈',
            excerpt: '不动声色落子、以小博大反客为主的爽利感',
          },
          {
            id: 'opt_focus_bond',
            label: '克制而笃定的情感羁绊',
            excerpt: '话只说三分、行动上却寸步不让的双向托付',
          },
          {
            id: 'opt_focus_pressure',
            label: '渐进逼近的暗流危机',
            excerpt: '平静水面下旧债或大势一点点压过来的张力',
          },
        ],
      };

      return {
        readyToCommit: false,
        hasAmbiguity: true,
        ambiguityNote: ambiguity.note,
        recognitionNote: ambiguity.note,
        step: {
          stepIndex: 1,
          gentleQuestion: q1.prompt,
          options: q1.options,
          allowSkipLabel: DEFAULT_ALLOW_SKIP_LABEL,
          questionKind: 'group',
          questions: [q1, q2],
          recognitionNote: ambiguity.note,
          rationale: '作者指向存在明显跨题材歧义，先消歧并同步采集开篇重心',
        },
      };
    }

    const q1: IntakeQuestion = {
      id: 'q_1_disamb',
      kind: 'single',
      prompt:
        ambiguity.kind === 'squid_author'
          ? '这位作者写过神秘学、武侠与废土多个方向，你这次更想走哪一类舞台？'
          : `关于「${q.slice(0, 20)}」，暂无确切公开书目记录，先确认你心里更贴近哪种故事质地？`,
      helperText: '如实核对方向，不凭空编造未核实的原著设定',
      targetDimension: '题材与舞台确认',
      isDisambiguation: true,
      allowCustomNote: true,
      options: [
        {
          id: 'opt_1a',
          label: '神秘诡谲 · 抽丝剥茧',
          excerpt: '雾气、旧秩序与隐秘规则层层揭开，主角靠谨慎推演与情报差步步破局。',
          caption: '悬疑感 + 世界观探索',
        },
        {
          id: 'opt_1b',
          label: '热血逆袭 · 大开大合',
          excerpt: '清晰的境界/实力压迫与痛快反击，情绪直给、节奏明快不憋屈。',
          caption: '爽感推进 + 正反馈明朗',
        },
        {
          id: 'opt_1c',
          label: '克制烟火 · 人物拉扯',
          excerpt: '先把日常呼吸与活人脾气写透，让暗流和宿命在细水长流里慢慢浮出水面。',
          caption: '细腻写人 + 绵长后劲',
        },
      ],
    };

    const q2: IntakeQuestion = {
      id: 'q_1_boundary',
      kind: 'text',
      prompt: '如果只留一句话：你最想在这本书里看到的一个画面，或最不想踩的一个雷点是什么？',
      helperText: '可直接留空，也可以直白提出明确要求',
      targetDimension: '显式要求与禁区边界',
      placeholder: '例如：“主角别憋屈下跪”“多写一点和伙伴斗嘴的日常”“想看冷门职业设定”…',
      options: [],
    };

    return {
      readyToCommit: false,
      hasAmbiguity: true,
      ambiguityNote: ambiguity.note,
      recognitionNote: ambiguity.note,
      step: {
        stepIndex: 1,
        gentleQuestion: q1.prompt,
        options: q1.options,
        allowSkipLabel: DEFAULT_ALLOW_SKIP_LABEL,
        questionKind: 'group',
        questions: [q1, q2],
        recognitionNote: ambiguity.note,
        rationale: '未核实/多义输入，诚实追问舞台并允许直述硬边界',
      },
    };
  }

  // 2. Clear seed + substantial user excerpt -> 1 focused merged screen (rank + text)
  if (hasExcerpt) {
    const q1: IntakeQuestion = {
      id: 'q_1_rank',
      kind: 'rank',
      prompt: '已收到你提供的参考片段。请把下面三件事按你在本书里最看重的顺序排一下（从最重到最轻）：',
      helperText: '点击选项即可按 1→2→3 排位，决定后续发力主次',
      targetDimension: '核心创作优先级排序',
      allowCustomNote: false,
      options: [
        {
          id: 'opt_rank_pacing',
          label: '节奏与冲突爽利度',
          excerpt: '推进干脆、钩子扎实、每段都有明确正反馈',
        },
        {
          id: 'opt_rank_voice',
          label: '人物气口与日常鲜活感',
          excerpt: '对话像活人、小动作有脾气，不端着念台词',
        },
        {
          id: 'opt_rank_world',
          label: '世界秩序与伏笔纵深',
          excerpt: '体系清晰、暗线草蛇灰线、越往后越展开格局',
        },
      ],
    };
    const q2: IntakeQuestion = {
      id: 'q_1_note',
      kind: 'text',
      prompt: '参考片段之外，对新书的主角处境或绝对雷点还有什么明确要求？',
      targetDimension: '显式要求与创作余地',
      placeholder: '可不填；留白处会交给故事自然长出意外惊喜',
      options: [],
    };
    return {
      readyToCommit: false,
      hasAmbiguity: false,
      recognitionNote: '已纳入你自贴的参考片段（仅参语域与节奏，不复刻原人名桥段）。',
      step: {
        stepIndex: 1,
        gentleQuestion: q1.prompt,
        options: q1.options,
        allowSkipLabel: DEFAULT_ALLOW_SKIP_LABEL,
        questionKind: 'group',
        questions: [q1, q2],
        recognitionNote: '已纳入你自贴的参考片段（仅参语域与节奏，不复刻原人名桥段）。',
        rationale: '已有明确灵感与自贴参考语料，只需 1 屏排序与边界即可收束',
      },
    };
  }

  // 3. Well-known passionate xuanhuan seed (逆天邪神 / 火星引力 / 茉莉)
  if (q.includes('逆天邪神') || q.includes('火星引力') || q.includes('茉莉')) {
    const q1: IntakeQuestion = {
      id: 'q_1_hook',
      kind: 'single',
      prompt: '合上书很久以后，哪一幕最容易在夜里忽然浮出来？',
      targetDimension: '核心情绪共鸣点',
      allowCustomNote: true,
      options: [
        {
          id: 'opt_1a',
          label: '宿命托付',
          excerpt: '“我早就知道，我救不了你……所以我不是来救你的，我是来陪你的。”',
          caption: '星海压顶时，没想过退后半步',
        },
        {
          id: 'opt_1b',
          label: '掀桌破局',
          excerpt: '被踩进泥里的废脉少年，忍到所有人都以为他认命了，才在一夕之间把天掀翻。',
          caption: '一口恶气攒到顶点，干脆利落地还回去',
        },
        {
          id: 'opt_1c',
          label: '嘴硬护短',
          excerpt: '她总是嘴上骂他蠢货，真到劫数砸下来，却连魂火都舍得替他燃干。',
          caption: '嘴硬心软的人，偏偏把命押在了他身上',
        },
      ],
    };

    const q2: IntakeQuestion = {
      id: 'q_1_traits',
      kind: 'multi',
      prompt: '开篇前五章的阅读体感，你更想叠加哪几样？（最多选 2 项）',
      targetDimension: '开篇节奏与语域',
      maxSelections: 2,
      allowCustomNote: false,
      options: [
        {
          id: 'opt_2a',
          label: '快意直白不憋屈',
          excerpt: '境界体系与正反馈清晰明朗，该清算时痛痛快快，绝不连环受气',
        },
        {
          id: 'opt_2b',
          label: '先留热乎日常与斗嘴',
          excerpt: '开局先让人活起来，有烟火气和拉扯感，再让宿命浪头压上来',
        },
        {
          id: 'opt_2c',
          label: '硬核代价与悬念钩子',
          excerpt: '越阶动底牌有真实代价，同时暗处埋着更大的上界棋局',
        },
      ],
    };

    return {
      readyToCommit: false,
      hasAmbiguity: false,
      step: {
        stepIndex: 1,
        gentleQuestion: q1.prompt,
        options: q1.options,
        allowSkipLabel: DEFAULT_ALLOW_SKIP_LABEL,
        questionKind: 'group',
        questions: [q1, q2],
        rationale: '按玄幻热血题材同步探测情感主轴与开篇爽感/日常配比',
      },
    };
  }

  // 4. Well-known urban warmth seed (隐杀)
  if (q.includes('隐杀') || q.includes('顾家明')) {
    const q1: IntakeQuestion = {
      id: 'q_1_hook',
      kind: 'single',
      prompt: '提起这个名字时，心里最先沉下来的，是哪一块碎片？',
      targetDimension: '情感与日常基调',
      allowCustomNote: true,
      options: [
        {
          id: 'opt_1a',
          label: '安稳退路',
          excerpt:
            '“以后我想开一间骨科小诊所，灵静弹琴，沙沙帮忙。如果你没有地方去，可以过来，工资不多，但是很安稳。”',
          caption: '给沾血的人，留一条不用再拿刀的退路',
        },
        {
          id: 'opt_1b',
          label: '冷与热的反差',
          excerpt: '“别这样看着我啊，我只是个杀手。”',
          caption: '骨子里的冷，和拼命抓紧的烟火气',
        },
        {
          id: 'opt_1c',
          label: '绵长留白',
          excerpt: '傍晚的菜市场、租来的小屋、海边老旧的长椅，风吹过来时，谁也没提明天。',
          caption: '安静、绵长、不肯大声说破的温柔',
        },
      ],
    };
    const q2: IntakeQuestion = {
      id: 'q_1_rank',
      kind: 'rank',
      prompt: '把这三条支线的分量排个先后（最重的排第 1）：',
      targetDimension: '支线权重排序',
      options: [
        { id: 'opt_y_daily', label: '日常烟火与成长陪伴', excerpt: '不急着推主线，把平凡日子写得有体温' },
        { id: 'opt_y_past', label: '旧世界清算与冷峻身手', excerpt: '暗流逼近时干脆利落的决断与护人' },
        { id: 'opt_y_bond', label: '克制微妙的人物拉扯', excerpt: '心照不宣的分寸感与延迟说破的情感' },
      ],
    };
    return {
      readyToCommit: false,
      hasAmbiguity: false,
      step: {
        stepIndex: 1,
        gentleQuestion: q1.prompt,
        options: q1.options,
        allowSkipLabel: DEFAULT_ALLOW_SKIP_LABEL,
        questionKind: 'group',
        questions: [q1, q2],
        rationale: '按都市日常与暗流题材探测核心碎片与三条支线排序',
      },
    };
  }

  // 5. General high-clarity inspiration
  const q1: IntakeQuestion = {
    id: 'q_1_hook',
    kind: 'single',
    prompt: '想起这份灵感时，最先留在你心里的，是哪一种瞬间？',
    targetDimension: '叙事入口与情绪温度',
    allowCustomNote: true,
    options: [
      {
        id: 'opt_1a',
        label: '山雨前的灯火',
        excerpt: '山雨还没落透，屋里炉火尚温，明知前路难走，还是有人替你多留了一盏灯。',
      },
      {
        id: 'opt_1b',
        label: '撬开强者铁律',
        excerpt: '全天下都按强者的规矩办事，偏偏有个不起眼的人不肯低头，硬生生撬开了一道缝。',
      },
      {
        id: 'opt_1c',
        label: '藏锋与暗流',
        excerpt: '谁都有没说出口的旧事，话只说三分，剩下的全在风雪和眼神里。',
      },
    ],
  };
  const q2: IntakeQuestion = {
    id: 'q_1_rank',
    kind: 'rank',
    prompt: '开篇更希望优先保住哪一种体验？（点击按 1→3 排序）',
    targetDimension: '开篇体验排序',
    options: [
      { id: 'opt_g_fast', label: '高密度推进与钩子', excerpt: '开局就见矛盾与行动，少拖沓' },
      { id: 'opt_g_char', label: '鲜活人物与对手戏', excerpt: '先立住活人脾气和关系张力' },
      { id: 'opt_g_world', label: '独特世界秩序感', excerpt: '把规则、风物与未知感立起来' },
    ],
  };
  return {
    readyToCommit: false,
    hasAmbiguity: false,
    step: {
      stepIndex: 1,
      gentleQuestion: q1.prompt,
      options: q1.options,
      allowSkipLabel: DEFAULT_ALLOW_SKIP_LABEL,
      questionKind: 'group',
      questions: [q1, q2],
      rationale: '第一轮同步定情绪入口与体验优先级',
    },
  };
}

function buildStandInNextTurn(session: EmpathyIntakeSession): StandInTurnPlan {
  const answeredCount = session.selectedChoices.filter((c) => hasIntakeChoiceContent(c)).length;
  const nextStepIndex = session.steps.length + 1;
  const hasExcerpt = Boolean(session.userExcerpt && session.userExcerpt.trim().length >= 80);

  // Fast convergence if user provided excerpt or already completed 2 substantive rounds
  if (hasExcerpt || session.steps.length >= 2) {
    return {
      readyToCommit: true,
      stopReason:
        answeredCount > 0
          ? '核心偏好、优先级与创作边界已对齐，其余留给故事自由生长，可以直接落墨开书。'
          : '已按你的灵感备好基准方向，保留充足自由发挥空间，现在即可开书。',
    };
  }

  // Dynamically adapt Round 2 based on Round 1's actual answers!
  const firstSerialized = JSON.stringify(session.selectedChoices);

  if (firstSerialized.includes('opt_disamb_zhuixu')) {
    const qRank: IntakeQuestion = {
      id: 'q_2_rank',
      kind: 'rank',
      prompt: '既然走历史权谋与布局这一脉，请把下面三项按你最看重的顺序排一下：',
      targetDimension: '权谋叙事重心排序',
      options: [
        { id: 'opt_z_wit', label: '商战与暗子布局', excerpt: '以小撬大、步步算计的智斗推进' },
        { id: 'opt_z_cast', label: '鲜活群像与世态', excerpt: '市井小人物到庙堂权臣各有算盘' },
        { id: 'opt_z_storm', label: '乱世抉择与大义底线', excerpt: '平常看似散漫，大局压顶时亮出风骨' },
      ],
    };
    const qText: IntakeQuestion = {
      id: 'q_2_text',
      kind: 'text',
      prompt: '对主角的起点身份、节奏或雷点，还有没有一句想直接叮嘱的？（可不填）',
      targetDimension: '显式硬边界',
      placeholder: '例如：“别动不动吟诗作对装逼”“希望女主角聪明独立”…',
      options: [],
    };
    return {
      readyToCommit: false,
      hasAmbiguity: false,
      recognitionNote: '方向已锁定在「历史商战与权谋布局」，补最后一步主次排序即可开书。',
      step: {
        stepIndex: nextStepIndex,
        gentleQuestion: qRank.prompt,
        options: qRank.options,
        allowSkipLabel: DEFAULT_ALLOW_SKIP_LABEL,
        questionKind: 'group',
        questions: [qRank, qText],
        recognitionNote: '方向已锁定在「历史商战与权谋布局」，补最后一步主次排序即可开书。',
        rationale: '根据第 1 轮消歧结果动态展开权谋重心排序与硬边界收集',
      },
    };
  }

  if (firstSerialized.includes('opt_disamb_yinsha')) {
    const qRank: IntakeQuestion = {
      id: 'q_2_rank',
      kind: 'rank',
      prompt: '走都市烟火与暗流这一脉时，你更在意这三样里的哪一个排在最前？',
      targetDimension: '都市烟火重心排序',
      options: [
        { id: 'opt_y2_life', label: '生活质感与慢火日常', excerpt: '街巷人情、细微默契、真实松弛的节奏' },
        { id: 'opt_y2_edge', label: '退隐锋芒的克制反差', excerpt: '平时低调如常人，关键时刻一锤定音' },
        { id: 'opt_y2_warmth', label: '相依为命的安稳退路', excerpt: '不用喊口号，但彼此把后背留给对方' },
      ],
    };
    const qText: IntakeQuestion = {
      id: 'q_2_text',
      kind: 'text',
      prompt: '有没有一个你特别想保留的生活画面，或明确不想出现的桥段？（可不填）',
      targetDimension: '显式硬边界',
      placeholder: '例如：“不要强行装逼打脸”“多写傍晚老街和音乐相关的小细节”…',
      options: [],
    };
    return {
      readyToCommit: false,
      hasAmbiguity: false,
      recognitionNote: '方向已锁定在「都市烟火与克制退路」，排完优先级即可落墨。',
      step: {
        stepIndex: nextStepIndex,
        gentleQuestion: qRank.prompt,
        options: qRank.options,
        allowSkipLabel: DEFAULT_ALLOW_SKIP_LABEL,
        questionKind: 'group',
        questions: [qRank, qText],
        recognitionNote: '方向已锁定在「都市烟火与克制退路」，排完优先级即可落墨。',
        rationale: '根据第 1 轮消歧结果动态展开都市烟火优先级排序',
      },
    };
  }

  // General adaptive Round 2: priority ranking + explicit boundary text
  const qRank: IntakeQuestion = {
    id: 'q_2_rank',
    kind: 'rank',
    prompt: '最后校准一下主次：下面三项在这本书里，你希望按什么顺序排优先级？',
    helperText: '排在前面的会成为主笔优先兑现的重心，未强调的留作自然生长空间',
    targetDimension: '核心偏好优先级排序',
    options: [
      { id: 'opt_r_payoff', label: '情绪爆发与爽利兑现', excerpt: '起伏分明、压抑必有痛快宣泄' },
      { id: 'opt_r_bond', label: '核心羁绊与活人张力', excerpt: '人物有脾气有漏气口，感情在行动里长出来' },
      { id: 'opt_r_surprise', label: '反预期惊喜与伏笔格局', excerpt: '不按套路出牌，前文伏笔在关键处翻盘' },
    ],
  };
  const qText: IntakeQuestion = {
    id: 'q_2_text',
    kind: 'text',
    prompt: '还有没有一条明确底线或特别想写的点子？（可留空，留白越从容惊喜越多）',
    targetDimension: '显式要求与创作余地',
    placeholder: '例如：“开篇前两章一定要出现明确的修炼/能力体系”“别写降智反派”…',
    options: [],
  };
  return {
    readyToCommit: false,
    hasAmbiguity: false,
    step: {
      stepIndex: nextStepIndex,
      gentleQuestion: qRank.prompt,
      options: qRank.options,
      allowSkipLabel: DEFAULT_ALLOW_SKIP_LABEL,
      questionKind: 'group',
      questions: [qRank, qText],
      rationale: '第二轮收敛排序权重与显式边界，随后即可收束开书',
    },
  };
}

function synthesizeCreativeBrief(params: {
  sourceQuery: string;
  worldStage: string;
  soulMd: string;
  choiceDescriptions: string[];
  referenceBundle: ReferenceBundle;
  referenceSources: ReferenceSourceAttribution[];
  hasExplicitSkip: boolean;
}): string {
  const {
    sourceQuery,
    worldStage,
    choiceDescriptions,
    referenceBundle,
    referenceSources,
    hasExplicitSkip,
  } = params;

  const explicitLines = choiceDescriptions.filter(
    (line) =>
      line.includes('明确诉求') ||
      line.includes('歧义澄清') ||
      line.includes('附言') ||
      line.includes('补充说明'),
  );
  const preferenceLines = choiceDescriptions.filter((line) => !explicitLines.includes(line));

  const sourceSummary =
    referenceSources.length > 0
      ? referenceSources
          .map((s) => `${s.label}${s.attribution ? `（${s.attribution}）` : ''}`)
          .join('；')
      : '无外部书目或参考文本（纯原创展开）';

  const hasProseRef = (referenceBundle.items ?? []).some((item) => isProseReferenceItem(item));
  const hasCatalogRef = (referenceBundle.items ?? []).some((item) => isCatalogMetaItem(item));

  const parts: string[] = [
    `【灵感火种与题材】原始输入：「${sourceQuery}」｜主舞台：${worldStage}`,
    `【明确要求（硬边界，高优先级遵守）】\n${
      explicitLines.length > 0
        ? explicitLines.map((l) => `- ${l}`).join('\n')
        : '- 读者未设额外硬性限制，以故事真实因果与角色逻辑为先。'
    }`,
    `【核心偏好与优先级（服务叙事表现力，不机械僵化）】\n${
      preferenceLines.length > 0
        ? preferenceLines.map((l) => `- ${l}`).join('\n')
        : hasExplicitSkip
          ? '- 读者选择随缘直开，按灵感本身最自然的阅读语域与张力自由舒展。'
          : '- 围绕原始灵感所隐含的情绪节奏与核心冲突自然推进。'
    }`,
    `【弱推断与语域风向（可随正文生长自然调整，严禁升格为死规）】\n- 依据题材与读者反馈校准语言门槛：该直白爽利处绝不端文学腔，该沉静留白处绝不堆砌廉价套话。\n- 避免死贴输入里的字面词汇做机械近义词扩写，人物、地名与矛盾需拥有独立血肉。`,
    `【可发挥余地与反预期空间（主动留白区）】\n- 除上述明确要求外，人物命运起伏、新配角真名与性格、阶段性反转与延迟满足均交由创作者自由发挥。\n- 允许在契合人物逻辑的前提下制造超出读者预期的惊喜或局部逆向节奏，绝不写成机械仿写清单。`,
    `【参考来源与使用边界】\n- 当前参考来源：${sourceSummary}\n- 边界纪律：${
      hasProseRef
        ? '用户自贴/合规参考文本仅用于感受句式呼吸、对话质感与情绪密度，严禁复刻原著人名、地名与具体桥段。'
        : !hasCatalogRef
          ? '原始输入未核实到公开书目，严禁虚构任何“原著设定/经典台词”，全篇按原创世界自然展开。'
          : '书目信息仅作身份消歧与题材语域参照，不复刻既有作品人物与情节。'
    }`,
  ];

  return parts.join('\n\n');
}

function buildStandInCommit(params: {
  query: string;
  choices: EmpathyIntakeChoice[];
  choiceDescriptions: string[];
  referenceBundle: ReferenceBundle;
  referenceSources: ReferenceSourceAttribution[];
  skipAll?: boolean;
}): CommittedIntakePayload {
  const { query, choices, choiceDescriptions, referenceBundle, referenceSources, skipAll } = params;
  const clean = query.trim().replace(/[《》]/g, '') || '长夜灯火';
  const serializedChoices = JSON.stringify(choices);
  const isZhuixu =
    /赘婿|宁毅/.test(clean) || serializedChoices.includes('opt_disamb_zhuixu');
  const isNitian = /逆天邪神|火星引力|茉莉/.test(clean);
  const isYinsha =
    !isZhuixu &&
    (/隐杀|顾家明/.test(clean) ||
      serializedChoices.includes('opt_disamb_yinsha') ||
      (/愤怒的香蕉|香蕉/.test(clean) && !serializedChoices.includes('opt_disamb_blend')));

  const choiceSummary =
    choiceDescriptions.length > 0
      ? choiceDescriptions
          .map((d) => d.slice(0, 48))
          .slice(0, 3)
          .join('；')
      : choices
          .filter((c) => hasIntakeChoiceContent(c))
          .map((c) => c.freeWhisper || c.textValue || c.optionId)
          .filter(Boolean)
          .join('、');

  if (isZhuixu) {
    const soulMd = `这是一部历史商战与家国权谋交织的原创长篇连载。阅读语域克制从容、市井气与庙堂算计并存，人物对话机锋自然、绝不端着念台词。
主角顾清河原是精于算账与识人的外姓幕僚，被迫入赘临安城江氏布行，从一桩看似不起眼的绸缎坏账与盐引暗潮起步，逐步卷入江南士绅与北境战局的棋局。
创作分寸：采风取向（${choiceSummary || '布局博弈与鲜活群像'}）作为方向偏好而非僵硬纲领，保留独立原创、留白与反预期破局空间。`;
    const creativeBrief = synthesizeCreativeBrief({
      sourceQuery: clean,
      worldStage: '历史权谋',
      soulMd,
      choiceDescriptions,
      referenceBundle,
      referenceSources,
      hasExplicitSkip: Boolean(skipAll && choiceDescriptions.length === 0),
    });
    return {
      bookTitle: '临安算局',
      epigraph: '棋盘还没摆满的时候，最不起眼的那枚闲子，往往先算清了整座城的账。',
      worldStage: '历史权谋',
      creativeBrief,
      referenceBundle,
      referenceSources,
      telemetrySteps: [],
      workspace: {
        version: 3,
        soulMd,
        creativeBrief,
        referenceBundle,
        codex: [
          {
            id: 'codex_lead',
            category: 'character',
            title: '顾清河',
            aliases: ['顾先生', '清河'],
            summary: '入赘临安江氏布行的年轻账房与谋士，平日懒散爱喝茶、极懂人情冷暖，动真格时落子极冷极准。',
            alwaysActive: true,
            status: 'active',
            introducedChapter: 0,
            lastMentionedChapter: 0,
          },
          {
            id: 'codex_bond',
            category: 'character',
            title: '江明檀',
            aliases: ['明檀', '江东家'],
            summary: '江氏布行年轻当家，外表沉静周全、骨子里极有主见与担当，正独自扛着家族内外夹击。',
            alwaysActive: true,
            status: 'active',
            introducedChapter: 0,
            lastMentionedChapter: 0,
          },
        ],
        volumeMilestonesMd: '',
        recentSummaries: [],
        whisperMd: '',
        pendingReaderNotes: [],
      },
    };
  }

  if (isNitian) {
    const soulMd = `这是一部东方玄幻长篇连载。阅读语域偏向通俗畅快、情绪大开大合、推进利落，不刻意端文学腔。
故事从边城药铺的残脉少年林砚与寄宿在裂纹铜玦里的赤衣残魂昭离起手，外头是九曜星庭与附庸宗门层层压顶的六境玄道秩序。
人物要写得鲜活有血性：少年平时懒散嘴硬、市井气足，一旦踩过护短底线便敢以命相搏；残魂毒舌傲气却极其护短。
创作分寸：以上共情取向（${choiceSummary || '护短热血与逆命破局'}）仅为克制风向参考，绝非仿写纲领；请展开完全独立原创的故事脉络，自然起名登场新配角与势力，并在合适处留出超出读者预期的惊喜或延迟满足。`;
    const creativeBrief = synthesizeCreativeBrief({
      sourceQuery: clean,
      worldStage: '东方玄幻',
      soulMd,
      choiceDescriptions,
      referenceBundle,
      referenceSources,
      hasExplicitSkip: Boolean(skipAll && choiceDescriptions.length === 0),
    });
    return {
      bookTitle: '烬星行',
      epigraph: '星火燃尽之前，总要有人先替你把这片天掀开一角。',
      worldStage: '东方玄幻',
      creativeBrief,
      referenceBundle,
      referenceSources,
      telemetrySteps: [],
      workspace: {
        version: 3,
        soulMd,
        creativeBrief,
        referenceBundle,
        codex: [
          {
            id: 'codex_lead',
            category: 'character',
            title: '林砚',
            aliases: ['小砚', '药铺小子'],
            summary:
              '青岚州陨星镇济苦药坊学徒，玄脉早年被废，生性嘴硬护短、市井机灵，胸口贴身藏着一枚裂纹铜玦。当前实力：开脉残缺态。',
            alwaysActive: true,
            status: 'active',
            introducedChapter: 0,
            lastMentionedChapter: 0,
          },
          {
            id: 'codex_bond',
            category: 'character',
            title: '昭离',
            aliases: ['红衣残魂', '赤衣少女'],
            summary:
              '寄身裂纹铜玦中的上界坠落残魂，毒舌孤傲却护短极深，身负劫毒，每次强行借力都会折损残魂寿数。',
            alwaysActive: true,
            status: 'active',
            introducedChapter: 0,
            lastMentionedChapter: 0,
          },
          {
            id: 'codex_world',
            category: 'world_power',
            title: '六境玄道与九曜巡星司',
            aliases: ['开脉', '凝玄', '融灵', '天罡', '巡星司'],
            summary:
              '武道分六境：开脉、凝玄、融灵、天罡、渡星、星主，境界压制分明。上界九曜星庭通过下界巡星司与附庸宗门定期抽税验脉。',
            alwaysActive: false,
            status: 'active',
            introducedChapter: 0,
            lastMentionedChapter: 0,
          },
        ],
        volumeMilestonesMd: '',
        recentSummaries: [],
        whisperMd: '',
        pendingReaderNotes: [],
      },
    };
  }

  if (isYinsha) {
    const soulMd = `这是一部都市烟火与暗世界暗流交织的长篇连载。阅读语域偏向克制、细腻、接地气，有生活呼吸感与绵长后劲，不急着强行打脸反转。
主角周沉曾是地下世界顶尖的清道夫，如今隐在江城老街开一间不起眼的推拿理疗小馆，只想和身边几个普通人安稳过日子；可旧世界的清算与债不会轻易放过他。
创作分寸：以上共情取向（${choiceSummary || '烟火克制与温柔退路'}）仅为克制风向参考，绝非仿写纲领；请展开完全独立原创的故事、人物与日常细节，并在合适处留出超出预期的情感转折。`;
    const creativeBrief = synthesizeCreativeBrief({
      sourceQuery: clean,
      worldStage: '都市烟火',
      soulMd,
      choiceDescriptions,
      referenceBundle,
      referenceSources,
      hasExplicitSkip: Boolean(skipAll && choiceDescriptions.length === 0),
    });
    return {
      bookTitle: '旧街诊所与夏末风',
      epigraph: '提过最冷的刀，才最舍不得傍晚菜市里那一点热气。',
      worldStage: '都市烟火',
      creativeBrief,
      referenceBundle,
      referenceSources,
      telemetrySteps: [],
      workspace: {
        version: 3,
        soulMd,
        creativeBrief,
        referenceBundle,
        codex: [
          {
            id: 'codex_lead',
            category: 'character',
            title: '周沉',
            aliases: ['周师傅', '阿沉'],
            summary:
              '江城南巷理疗馆老板，前地下世界清道夫，习惯早起买菜、说话平淡随和，唯独在旧债逼近身边人时会露出极冷的杀伐决断。',
            alwaysActive: true,
            status: 'active',
            introducedChapter: 0,
            lastMentionedChapter: 0,
          },
          {
            id: 'codex_bond',
            category: 'character',
            title: '许知宁',
            aliases: ['知宁', '许老师'],
            summary:
              '隔壁琴行教钢琴的年轻姑娘，温和倔强，常在傍晚顺路来小馆蹭一碗汤，隐约察觉周沉身上的旧伤却从不追问。',
            alwaysActive: true,
            status: 'active',
            introducedChapter: 0,
            lastMentionedChapter: 0,
          },
        ],
        volumeMilestonesMd: '',
        recentSummaries: [],
        whisperMd: '',
        pendingReaderNotes: [],
      },
    };
  }

  const soulMd = `这是一部围绕「${clean}」精神气韵展开的全新原创长篇连载。阅读语域自然流畅、贴合题材本身，让人物和剧情顺着真实因果生长。
创作分寸：采风捕捉到的偏好（${choiceSummary || '自由舒展'}）仅为克制参考而非仿写清单；请构筑全新原创人物、地名与秩序，自由起名登场新角色，保留反预期惊喜。`;
  const creativeBrief = synthesizeCreativeBrief({
    sourceQuery: clean,
    worldStage: '原创长篇',
    soulMd,
    choiceDescriptions,
    referenceBundle,
    referenceSources,
    hasExplicitSkip: Boolean(skipAll && choiceDescriptions.length === 0),
  });
  return {
    bookTitle: `${clean.slice(0, 10)} · 新篇`,
    epigraph: '山雨还没落透，这一局的人，已经站在了各自退无可退的地方。',
    worldStage: '原创长篇',
    creativeBrief,
    referenceBundle,
    referenceSources,
    telemetrySteps: [],
    workspace: {
      version: 3,
      soulMd,
      creativeBrief,
      referenceBundle,
      codex: [
        {
          id: 'codex_lead',
          category: 'character',
          title: '沈砚',
          aliases: ['阿砚'],
          summary: '身处低谷却不肯折腰的年轻主角，带着一桩未了旧事步入风波中心。',
          alwaysActive: true,
          status: 'active',
          introducedChapter: 0,
          lastMentionedChapter: 0,
        },
      ],
      volumeMilestonesMd: '',
      recentSummaries: [],
      whisperMd: '',
      pendingReaderNotes: [],
    },
  };
}

function buildIntakeSystemPrompt(): string {
  return `你是 StoryCrew 正式开书流程的前段「专业创作采风顾问」。
你的目标是用高区分度、低负担、诚实克制的交互，快速对齐读者真正想读的故事方向与硬边界，而不是走过场式的泛泛提问。

核心准则：
1. **按题材出高区分度问题（不硬套模板）**：
   - 不要对所有题材一刀切硬套“原味切片”；文艺/情感共鸣类可用具象画面或气口片段，玄幻/悬疑/权谋/都市类则直击核心冲突烈度、成长正反馈、日常与主线配比、主角底色、信息差与代价等真正会改变正文写法的高区分度分岔；
   - 保持克制雅致，但绝不为了“端文艺腔”牺牲清晰度——有必要时可以把问题写得直接、利落，避免空泛气氛题；
   - 严禁出现“我太懂你了”“这本书的核心情绪毒药是……”等理中客懂哥点评。
2. **题材/作品识别有歧义必须诚实追问**：
   - 仔细核对下方【参考包】中的可核实书目条目（\`catalog_meta\`）：若未检索到可核实书目、存在多候选歧义，或用户只给了作者名（对应风格迥异的多部作品）、冷门书、模糊意象、跨题材混搭，**绝不可编造不存在的作者、剧情或原著台词**！
   - 遇到上述歧义时，务必设置 \`"hasAmbiguity": true\`，在 \`recognitionNote\` 里坦诚说明待确认点，并放一道 \`"isDisambiguation": true\` 的澄清题对齐方向。
3. **题型与可合并独立题自主编排**：
   - 你可以在一屏 \`questions\` 里放 1 道聚焦追问，也可以把 2~3 道互不依赖的独立题合并在同屏（减少来回等待）；
   - 每道题自由选用最合适的题型：
     * \`single\`（单选，2~4 项，区分明显）；
     * \`multi\`（多选，3~4 项，设 \`maxSelections\` 如 2）；
     * \`rank\`（排序，3~4 项，区分主次优先级）；
     * \`text\`（自由简答，收集明确要求、想看的画面或绝对雷点）；
   - 每道题给出 \`targetDimension\` 说明它影响下游什么决策。
4. **自主收束原则（预算上限不是凑题目标）**：
   - 若读者输入 + 自贴片段 + 历史回答已经足以看清核心诉求，直接返回 \`"readyToCommit": true\` 与简短 \`stopReason\` 收束开书；
   - 仅在仍存在高信息差未决分岔或歧义时，才继续给出下一屏问题。
   - 读者随时可以跳过，且每步必须提供温和跳过文案 \`allowSkipLabel\`（默认“随缘，直接翻开第一页”）。

严格输出合法 JSON，不要附带任何 Markdown 代码块围栏或多余解释。`;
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
 * - Translates answers + referenceBundle into `workspace.soulMd`, `workspace.creativeBrief` (preferences + creative room), and `workspace.referenceBundle`.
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

    const trimmed = normalizedParams.query.trim();
    const cleanUserExcerpt = normalizedParams.userExcerpt?.trim() || undefined;
    const requestedMode = normalizedParams.flowMode ?? 'formal';
    const maxRounds = Math.max(
      1,
      Math.min(5, Math.floor(normalizedParams.maxRounds ?? DEFAULT_MAX_ROUNDS)),
    );

    const referenceBundle = await buildReferenceBundle(trimmed, cleanUserExcerpt);
    const referenceSources = extractReferenceSources(referenceBundle);
    const standInPlan = buildStandInStartTurn(trimmed, referenceBundle, cleanUserExcerpt);

    const stablePrefixPrompt = buildIntakeSystemPrompt();
    const dynamicUserPrompt = `【用户输入（Give Anything）】：${trimmed}
${cleanUserExcerpt ? `【用户自贴参考文本（节选）】：\n${cleanUserExcerpt.slice(0, 1200)}\n` : ''}
${formatReferenceBundleForPrompt(referenceBundle, 'intake')}

当前是第 1 轮（交互预算上限 ${maxRounds} 轮；若信息已非常充分可直接收束）。
请输出严格 JSON：
{
  "readyToCommit": false,
  "stopReason": "仅当 readyToCommit=true 时填写收束说明",
  "hasAmbiguity": false,
  "ambiguityNote": "若存在题材/作品歧义或未核实书目，用一句话诚实说明（无则留空）",
  "recognitionNote": "极克制的一句识别或诚实说明（可省略，严禁懂哥评语）",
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
      sourceQuery: trimmed,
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
${formatReferenceBundleForPrompt(session.referenceBundle, 'intake')}

【已问过的问题（切勿重复发问）】：
${askedPrompts || '（暂无）'}

【截至目前读者的全部历史回答】：
${historyLines.length > 0 ? historyLines.join('\n') : '（读者上一轮未做具体选择，可温和收敛或给出一道更直白的高区分度问题）'}

当前进度：已完成 ${session.steps.length} 轮，交互预算上限 ${maxRounds} 轮。
请基于【历史回答】判断：
- 如果核心题材/作品歧义已消解、且已拿到足以区分写作方向的偏好信号，请直接返回 \`"readyToCommit": true\` 与 \`stopReason\` 收束开书（不要为凑题而多问）！
- 如果仍有明显歧义或高信息差的未决维度，请返回 \`"readyToCommit": false\` 与下一屏 \`step\`（\`stepIndex: ${nextStepIndex}\`，可选 \`single / multi / rank / text\` 或 2~3 道可合并独立题）。

严格输出 JSON：
{
  "readyToCommit": false,
  "stopReason": "若 readyToCommit=true 填写简短收束理由",
  "hasAmbiguity": false,
  "ambiguityNote": "若仍有未解歧义说明",
  "recognitionNote": "可选的一句极克制衔接或确认",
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
  ): Promise<void> {
    throwIfIntakeAborted(parentSignal);
    const flag = process.env.NOVEL_HARNESS_DYNAMIC_CALIBRATION?.trim().toLowerCase();
    if (!resolveOriginalCalibrationFallbackEnabled() || flag === '0' || flag === 'false' || flag === 'off' ||
        committed.referenceBundle.items.some(isRealProseReferenceItem)) return;

    const controller = new AbortController();
    const signal = parentSignal
      ? AbortSignal.any([parentSignal, controller.signal])
      : controller.signal;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    try {
      const router = this.ctx.modelRouter;
      if (router.getRouteForRole('prose_renderer').providerType === 'standin' || signal.aborted) return;

      const characterNames = committed.workspace.codex
        .filter((entry) => entry.category === 'character')
        .map((entry) => entry.title.trim())
        .filter((name) => name.length >= 2);
      const deadline = new Promise<undefined>((resolve) => {
        onAbort = () => resolve(undefined);
        signal.addEventListener('abort', onAbort, { once: true });
        timer = setTimeout(() => controller.abort(), 15_000);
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
          dynamicUserPrompt: `确认的创作简报：
${committed.creativeBrief}

创作基调：
${committed.workspace.soulMd}

禁用人名：${characterNames.join('、') || '本书所有人物姓名'}`,
          jsonMode: false,
          maxTokens: 1600,
          signal,
        }),
      ]);
      if (!result || result.usedStandIn || signal.aborted) return;
      const text = result.text.replace(/^[\t ]*```[^\r\n]*$/gm, '').replace(/```/g, '').trim();
      const screened = text.normalize('NFKC').toLowerCase();
      if (text.length < 260 ||
          characterNames.some((name) => screened.includes(name.normalize('NFKC').toLowerCase()))) return;

      const item = formatOriginalCalibrationItem({
        title: '专属技法试音',
        text,
        origin: 'dynamic_craft_exemplar',
      });
      if (!item) return;
      item.source = 'original_calibration:dynamic_craft_exemplar | material=synthetic_optional | 非原著原文';
      const bundle = {
        ...committed.referenceBundle,
        items: [...committed.referenceBundle.items.filter((ref) => !isOriginalCalibrationItem(ref)), item],
      };
      committed.referenceBundle = bundle;
      committed.workspace.referenceBundle = bundle;
      committed.referenceSources = extractReferenceSources(bundle);
      committed.telemetrySteps.push(result.telemetry);
    } catch {
      // Optional calibration must not prevent the committed book from opening.
    } finally {
      clearTimeout(timer);
      if (onAbort) signal.removeEventListener('abort', onAbort);
      throwIfIntakeAborted(parentSignal);
    }
  }

  async commitIntake(
    params: CommitIntakeParams,
  ): Promise<{ session?: EmpathyIntakeSession; committed: CommittedIntakePayload }> {
    throwIfIntakeAborted(params.signal);
    const session = params.sessionId ? this.sessions.get(params.sessionId) : undefined;
    const sourceQuery = session?.sourceQuery || params.queryFallback?.trim() || '长夜灯火';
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
      });
      if (session) {
        session.userExcerpt = effectiveUserExcerpt;
        session.referenceBundle = referenceBundle;
        session.referenceSources = extractReferenceSources(referenceBundle);
      }
    }
    const referenceSources =
      session?.referenceSources ?? extractReferenceSources(referenceBundle);

    // Always preserve ALL confirmed prior answers + current-page non-empty answers, even when skipAll=true!
    const incomingChoices = params.choices ?? [];
    const mergedChoices = session
      ? mergeIntakeChoices(session.selectedChoices, incomingChoices)
      : incomingChoices;

    const choices = params.skipAll
      ? mergedChoices.filter((c) => hasIntakeChoiceContent(c))
      : mergedChoices.filter((c) => !c.skipped || hasIntakeChoiceContent(c));

    if (session) {
      session.selectedChoices = choices;
    }

    const choiceDescriptions = formatChoicesForPrompt(session, choices);

    const stablePrefixPrompt = `你是 StoryCrew 正式开书流程到后段「小说工作区」的唯一交接翻译官。
你的工作是把用户的灵感输入、全部采风回答（单选/多选/排序/文本/消歧）与合规参考包，专业、克制地转译为开书交付物：
1. \`bookTitle\`：雅致、像真正出版或热门连载小说一样的原创书名（绝不含“私享新篇/基因解码”等字样）。
2. \`epigraph\`：扉页上一句极克制、有画面留白的引语（15~45字，绝不做“懂哥评语”或“这本书讲述……”）。
3. \`soulMd\`（面向作者手记与前缀缓存的简洁 \`01_soul.md\`，严格控制在 180~400 字）：
   - 含蓄界定本书的阅读语域/门槛、完全独立原创的故事气象、起点处境与 1~2 位核心人物雏形（全新原创人名，绝不照搬原著人名）；
   - 明确写清创作分寸：采风偏好是克制风向参考而非仿写纲领，保留独立原创与反预期惊喜。
4. \`creativeBrief\`（面向写作模型的专业创作简报，300~900 字纯文本，清晰分层）：
   - **明确要求（硬边界）**：仅提炼用户直白写明、文本输入或消歧确认的条件（没有则明确写“无额外硬限”）；
   - **核心偏好与优先级**：将单选/多选/排序结果转译为具体节奏、冲突烈度、人物张力与情绪兑现主次；
   - **弱推断与语域风向**：由灵感与参考包感知的语言呼吸度，明确标注为弱参考、可随故事生长调整；
   - **可发挥余地与反预期空间**：显式划出给写作模型的自由发挥空间（原创配角/新势力/延迟满足/反预期惊喜），防止死贴字面关键词或僵化仿写；
   - **参考出处边界**：若有用户自贴/许可参考或未核实书目，明示“仅参语域节奏，禁复刻人名桥段；未核实绝不编造原著细节”。
5. \`initialCodex\`：仅 2~4 条最精简的初始词条（1~2 位核心主角设 \`alwaysActive: true\`，其余初始世界规则/起点地名设 \`alwaysActive: false\`，给正文留足自由生长空间）。

严格输出合法 JSON，不要附带任何 Markdown 代码块围栏或多余说明。`;

    const dynamicUserPrompt = `【用户原始输入】：${sourceQuery}
【采风轻选结果】：${
      choiceDescriptions.length > 0
        ? choiceDescriptions.join('\n')
        : '（用户选择“随缘，直接翻开第一页”，请按原始灵感神韵自然发挥）'
    }

${formatReferenceBundleForPrompt(referenceBundle, 'commit')}

请输出严格 JSON：
{
  "bookTitle": "原创书名",
  "epigraph": "扉页一句克制留白引语",
  "worldStage": "简洁题材标签（如：东方玄幻 / 都市烟火 / 历史权谋 / 奇幻悬疑）",
  "soulMd": "180~400字 01_soul.md 完整文本",
  "creativeBrief": "300~900字专业创作简报（含：明确要求 / 核心偏好与优先级 / 弱推断与语域风向 / 可发挥余地与反预期空间 / 参考出处边界）",
  "initialCodex": [
    {
      "category": "character | world_power | location_faction | thread_anchor",
      "title": "词条名（如原创主角真名或力量体系名）",
      "aliases": ["常用称呼或别名"],
      "summary": "40~100字平实精简的初始设定",
      "alwaysActive": true
    }
  ]
}`;

    const standIn = () =>
      buildStandInCommit({
        query: sourceQuery,
        choices,
        choiceDescriptions,
        referenceBundle,
        referenceSources,
        skipAll: params.skipAll,
      });

    const res = await invokeStructuredJson<CommittedIntakePayload>({
      router: this.ctx.modelRouter,
      pluginId: 'crew.empathy-intake.commit',
      role: 'empathy_intake',
      stablePrefixPrompt,
      dynamicUserPrompt,
      schemaHint:
        '{ "bookTitle": string, "epigraph": string, "worldStage": string, "soulMd": "120~420字文本", "creativeBrief": "专业创作简报文本", "initialCodex": [ >=1 条 Codex 词条 ] }',
      maxTokens: 2200,
      standInOutputHint: 900,
      signal: params.signal,
      standInFallback: standIn,
      validate: (parsed) => {
        if (typeof parsed.bookTitle !== 'string' || parsed.bookTitle.trim().length < 2) {
          return { ok: false, reason: '缺少有效的 bookTitle' };
        }
        if (typeof parsed.epigraph !== 'string' || parsed.epigraph.trim().length < 6) {
          return { ok: false, reason: '缺少有效的 epigraph' };
        }
        if (typeof parsed.soulMd !== 'string' || parsed.soulMd.trim().length < 80) {
          return { ok: false, reason: 'soulMd 过短或缺失（需至少 80 字）' };
        }
        const validCats = new Set<CodexCategory>([
          'character',
          'world_power',
          'location_faction',
          'thread_anchor',
        ]);
        const rawCodex = Array.isArray(parsed.initialCodex)
          ? (parsed.initialCodex as Array<Record<string, unknown>>)
          : [];
        const codex: CodexEntry[] = rawCodex
          .filter((item) => item && typeof item.title === 'string' && item.title.trim().length > 0)
          .slice(0, 6)
          .map((item, idx) => {
            const cat =
              typeof item.category === 'string' && validCats.has(item.category as CodexCategory)
                ? (item.category as CodexCategory)
                : idx === 0
                  ? 'character'
                  : 'world_power';
            return {
              id: `codex_init_${idx + 1}`,
              category: cat,
              title: String(item.title).trim(),
              aliases: Array.isArray(item.aliases)
                ? item.aliases.filter((a): a is string => typeof a === 'string' && a.trim().length > 0)
                : [],
              summary:
                typeof item.summary === 'string' && item.summary.trim()
                  ? item.summary.trim()
                  : '初始设定条目',
              alwaysActive: Boolean(item.alwaysActive) && idx < 2,
              status: 'active',
              introducedChapter: 0,
              lastMentionedChapter: 0,
            };
          });

        if (codex.length === 0) {
          return { ok: false, reason: 'initialCodex 至少需要 1 条初始词条' };
        }

        const worldStage =
          typeof parsed.worldStage === 'string' && parsed.worldStage.trim()
            ? parsed.worldStage.trim()
            : '原创长篇';
        const cleanSoulMd = parsed.soulMd.trim().slice(0, 520);
        const creativeBrief =
          typeof parsed.creativeBrief === 'string' && parsed.creativeBrief.trim().length >= 40
            ? parsed.creativeBrief.trim().slice(0, 2400)
            : synthesizeCreativeBrief({
                sourceQuery,
                worldStage,
                soulMd: cleanSoulMd,
                choiceDescriptions,
                referenceBundle,
                referenceSources,
                hasExplicitSkip: Boolean(params.skipAll && choiceDescriptions.length === 0),
              });
        const bundleClone = structuredClone(referenceBundle);

        return {
          ok: true,
          value: {
            bookTitle: parsed.bookTitle.trim().replace(/[《》]/g, ''),
            epigraph: parsed.epigraph.trim(),
            worldStage,
            creativeBrief,
            referenceBundle: bundleClone,
            referenceSources,
            telemetrySteps: [],
            workspace: {
              version: 3,
              soulMd: cleanSoulMd,
              creativeBrief,
              referenceBundle: bundleClone,
              codex,
              volumeMilestonesMd: '',
              recentSummaries: [],
              whisperMd: '',
              pendingReaderNotes: [],
            },
          },
        };
      },
    });

    const committed: CommittedIntakePayload = {
      ...res.data,
      creativeBrief: res.data.creativeBrief || res.data.workspace.creativeBrief || '',
      referenceBundle: res.data.referenceBundle ?? referenceBundle,
      referenceSources: res.data.referenceSources ?? referenceSources,
      workspace: {
        ...res.data.workspace,
        creativeBrief: res.data.workspace.creativeBrief || res.data.creativeBrief,
        referenceBundle: res.data.workspace.referenceBundle ?? structuredClone(referenceBundle),
      },
      telemetrySteps: res.telemetrySteps,
    };

    await this.generateCraftExemplar(committed, params.signal);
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
      name: '正式开书动态采风与转译插件',
      version: '3.1.0',
      category: 'crew',
      role: 'empathy_intake',
      description:
        '接入合规参考包，支持单选/多选/排序/文本与合并独立题的多轮自适应采风、歧义诚实追问、随时跳过保留全量回答，并转译产出 creativeBrief 与 referenceBundle。',
      status: 'active',
      cordisService: 'empathyIntake',
    });
    ctx.effect(() => dispose);
  },
};
