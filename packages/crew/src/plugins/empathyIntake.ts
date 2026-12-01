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
  workspace: StoryWorkspaceSnapshot & { vibeProfile: StoryVibeProfile };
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
const OPENING_BRIEF_HEADING = '【开篇戏剧势能与黄金三章预期】';
const VIBE_DEFAULTS: Record<ReadingVibePreset, Omit<StoryVibeProfile, 'preset'>> = {
  hot_blooded: {
    label: '热血破局',
    titleStyle: '直白凌厉，亮出主角的反击或破局筹码',
    openingHookGoal: '让主角在压迫者当众宣布规矩时亮出反击筹码，先夺下一步主动权。',
  },
  playful_witty: {
    label: '调皮机锋',
    titleStyle: '短促俏皮，用人物反差或一句机锋勾人',
    openingHookGoal: '让主角和甩不掉的对手当面抢同一份筹码，一句抖机灵把自己也卷进局里。',
  },
  sharp_tension: {
    label: '宿命强拉扯',
    titleStyle: '锋利醒目，把争权、反制或致命牵连摆上台面',
    openingHookGoal: '让彼此握着对方软肋的两人在众人面前争一次决定权，谁先松手谁就要付账。',
  },
  noir_suspense: {
    label: '冷峻悬疑',
    titleStyle: '冷利有钩子，从独有规则或异常事件落笔',
    openingHookGoal: '让主角撞见一条反常规则当场生效，必须在危险逼近前决定信谁。',
  },
  warm_slice: {
    label: '烟火暗涌',
    titleStyle: '从市井人情落笔，抓住本书独有的俏皮或锋芒',
    openingHookGoal: '让一桩街坊间的日常请求打乱主角的盘算，从一句打趣或一次护短露出彼此真正想留住的东西。',
  },
  literary_restraint: {
    label: '文艺留白',
    titleStyle: '从本书独有的画面或约定中取一个有余韵的书名',
    openingHookGoal: '让主角在一件贴身的小事里碰到一条尚未说破的约定，并作出泄露内心愿望的选择。',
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
  ...storyFields: string[]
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
  for (const text of storyFields) {
    const preset = VIBE_CUES.find(([, cue]) => cue.test(text))?.[0];
    if (preset) return preset;
  }
  return 'hot_blooded';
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
    openingHookGoal: clean('openingHookGoal', 200) || defaults.openingHookGoal,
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
    return '（未获取到外部参考包。按读者已给出的戏剧前提推进，未核实的原著细节不得编造。）';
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
      '【书目核验状态】本次未检索到可核实的公开书目记录（离线、隐私保护跳过或小众/原创输入）。读者已给出明确戏剧前提时按其方向推进。只核对会改变第一章写法的实际分岔，绝不臆造原著剧情或台词。',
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

function buildStandInStartTurn(
  query: string,
  userExcerpt?: string,
): StandInTurnPlan {
  const q = query.trim();
  const hasExcerpt = Boolean(userExcerpt && userExcerpt.trim().length >= 80);
  const ambiguity = detectStandInAmbiguity(q);

  // 1. An ambiguous author or explicit direction fork changes the first scene.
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
        prompt: '开头三章，你最想先看到哪两种对手戏或回报？（可多选，最多 2 项）',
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
          : `关于「${q.slice(0, 20)}」，你更想让第一章从哪一种局面起手？`,
      helperText: '如实核对方向，不凭空编造未核实的原著设定',
      targetDimension: '题材与舞台确认',
      isDisambiguation: true,
      allowCustomNote: true,
      options: ambiguity.directions?.map((direction, idx) => ({
        id: `opt_direction_${idx + 1}`,
        excerpt: `让第一场戏走${direction}方向`,
      })) ?? [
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
          label: '市井烟火 · 人物拉扯',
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
        rationale: '确认会改变第一场戏的方向并允许直述硬边界',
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
      prompt: '翻开第一章，你最想看主角当场撞上哪件事？也可以补一句雷点。',
      targetDimension: '第一场戏与显式要求',
      placeholder: '例如：追债人找上门，偏偏来救场的是最不想见的人',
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
      prompt: '翻开第一章，你最想先看到哪一记反击或哪一种牵扯？',
      targetDimension: '第一场戏与核心兑现点',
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
      prompt: '头三章你更想读得痛快、俏皮，还是紧张？（最多选 2 项）',
      targetDimension: '读感气口',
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
    id: 'q_1_vibe',
    kind: 'single',
    prompt: '这本书读起来，你想要哪一种气口？',
    targetDimension: '读感气口',
    allowCustomNote: true,
    options: Object.entries(VIBE_DEFAULTS).map(([preset, vibe]) => ({
      id: `opt_vibe_${preset}`,
      label: vibe.label,
      excerpt: vibe.openingHookGoal,
    })),
  };
  const q2: IntakeQuestion = {
    id: 'q_1_opening',
    kind: 'text',
    prompt: '第一场戏里，你想让谁跟谁当面撞上，或者让主角当场碰到什么麻烦？',
    targetDimension: '第一场戏与核心兑现点',
    placeholder: '例如：当众被赶出师门时，偏偏只有他能救这座山',
    options: [],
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
      rationale: '第一轮对齐读感气口与第一场戏',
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
    prompt: '头三章里，下面哪样最该先兑现？请按优先级排序。',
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
    prompt: '还有没有一条明确底线或特别想看的对手戏？（可留空）',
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

function buildOpeningBrief(vibe: StoryVibeProfile): string {
  const firstScene = vibe.preset === 'literary_restraint' || vibe.preset === 'warm_slice'
    ? '开头几百字从贴身的动作和感官细节起笔，让一件只属于本书的事碰到主角的隐秘愿望，逼出一个有分量的小选择。'
    : '开头几百字就让本书独有的冲突、规则或异常砸到主角眼前，逼出一个当场的选择。前情穿插在行动里，直接略过与这一局无关的跑腿、盘账和修设备。';
  const payoff = vibe.preset === 'literary_restraint'
    ? '沿着具体动作与情感暗流兑现一次小回报，让第三章末人物的愿望、承诺或相处方式有看得见的变化，节奏保留读者选定的慢热。'
    : '前三章让本书的核心设定真正下场，给一次可见的回报或代价。第三章末改变局面或谁说了算，别让人物反复等待核实。';
  const craft = vibe.preset === 'literary_restraint'
    ? '让伏笔从生活细节和人物选择里长出来。'
    : '当场危机、反差筹码、以小博大、代价当场收账、章末强钩子都可以大胆用，靠具体人物选择和真实因果写出新鲜劲。';
  return `${OPENING_BRIEF_HEADING}
- 第一场戏：${vibe.openingHookGoal}${firstScene}
- 对手戏：让关键人物各自带着要办成的事进场，亮明彼此为什么甩不掉对方、为什么无法同时如愿。用动作、话锋或护短撞出关系，省掉礼貌分工。
- 黄金三章：${payoff}${craft}`;
}

function synthesizeCreativeBrief(params: {
  sourceQuery: string;
  worldStage: string;
  vibeProfile: StoryVibeProfile;
  choiceDescriptions: string[];
  referenceBundle: ReferenceBundle;
  referenceSources: ReferenceSourceAttribution[];
  hasExplicitSkip: boolean;
}): string {
  const {
    sourceQuery,
    worldStage,
    vibeProfile,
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
    `【明确要求】\n${
      explicitLines.length > 0
        ? explicitLines.map((l) => `- ${l}`).join('\n')
        : '- 读者未设额外硬性限制，以故事真实因果与角色逻辑为先。'
    }`,
    `【核心偏好与优先级】\n${
      preferenceLines.length > 0
        ? preferenceLines.map((l) => `- ${l}`).join('\n')
        : hasExplicitSkip
          ? '- 读者选择随缘直开，按灵感本身最自然的阅读语域与张力自由舒展。'
          : '- 围绕原始灵感所隐含的情绪节奏与核心冲突自然推进。'
    }`,
    `【弱推断与语域风向】\n- 当前读感为「${vibeProfile.label}」。语言强度跟着人物、对手戏和场景走，弱推断可随正文调整。\n- 故事长出自己的名字、地名和矛盾。`,
    `【可发挥余地与反预期空间】\n- 人物命运、新配角、势力与伏笔走向可自由发挥。反转须有前因，情绪回报落到人物的实际选择上。`,
    `【参考出处边界】\n- 当前参考来源：${sourceSummary}\n- 边界纪律：${
      hasProseRef
        ? '用户自贴/合规参考文本仅用于感受句式呼吸、对话质感与情绪密度，严禁复刻原著人名、地名与具体桥段。'
        : !hasCatalogRef
          ? '原始输入未核实到公开书目，严禁虚构任何“原著设定/经典台词”，全篇按原创世界自然展开。'
          : '书目信息仅作身份消歧与题材语域参照，不复刻既有作品人物与情节。'
    }`,
    buildOpeningBrief(vibeProfile),
  ];

  return parts.join('\n\n');
}

function buildStandInCommit(params: {
  query: string;
  choices: EmpathyIntakeChoice[];
  choiceDescriptions: string[];
  readerVibeSignals: string[];
  readerOpening?: string;
  referenceBundle: ReferenceBundle;
  referenceSources: ReferenceSourceAttribution[];
  skipAll?: boolean;
}): CommittedIntakePayload {
  const {
    query, choices, choiceDescriptions, readerVibeSignals, readerOpening, referenceBundle, referenceSources, skipAll,
  } = params;
  const clean = query.trim().replace(/[《》]/g, '') || '长夜灯火';
  const serializedChoices = JSON.stringify(choices);
  const isZhuixu =
    /赘婿|宁毅/.test(clean) || serializedChoices.includes('opt_disamb_zhuixu');
  const isNitian = /逆天邪神|火星引力|茉莉/.test(clean);
  const isYinsha =
    !isZhuixu &&
    (/隐杀|顾家明/.test(clean) ||
      serializedChoices.includes('opt_disamb_yinsha') ||
      ((/愤怒的香蕉/.test(clean) || clean === '香蕉') && !serializedChoices.includes('opt_disamb_blend')));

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

  const worldStage = isZhuixu ? '历史权谋' : isNitian ? '东方玄幻' : isYinsha ? '都市烟火' : '原创长篇';
  const vibeProfile = normalizeVibeProfile(undefined, () => inferReadingVibe(readerVibeSignals, worldStage));
  if (readerOpening) vibeProfile.openingHookGoal = readerOpening;
  if (vibeProfile.preset === 'playful_witty') vibeProfile.omitEpigraph = true;

  function finish(
    bookTitle: string,
    epigraph: string,
    soulMd: string,
    initialCodex: Array<Pick<CodexEntry, 'category' | 'title' | 'aliases' | 'summary'>>,
  ): CommittedIntakePayload {
    const tunedSoul = `${soulMd}\n读感：${vibeProfile.label}。让人物在行动里露出脾气，让每次得手或让步改变下一场戏。${choiceSummary ? `\n采风偏好：${choiceSummary}。` : ''}`;
    const creativeBrief = synthesizeCreativeBrief({
      sourceQuery: clean,
      worldStage,
      vibeProfile,
      choiceDescriptions,
      referenceBundle,
      referenceSources,
      hasExplicitSkip: Boolean(skipAll && choiceDescriptions.length === 0),
    });
    return {
      bookTitle,
      epigraph: vibeProfile.omitEpigraph ? '' : epigraph,
      worldStage,
      creativeBrief,
      referenceBundle,
      referenceSources,
      telemetrySteps: [],
      workspace: {
        version: 3,
        soulMd: tunedSoul,
        creativeBrief,
        vibeProfile,
        referenceBundle,
        codex: initialCodex.map((entry, index) => ({
          ...entry,
          id: ['codex_lead', 'codex_bond', 'codex_world'][index]!,
          alwaysActive: entry.category === 'character',
          status: 'active',
          introducedChapter: 0,
          lastMentionedChapter: 0,
        })),
        volumeMilestonesMd: '',
        recentSummaries: [],
        whisperMd: '',
        pendingReaderNotes: [],
      },
    };
  }

  if (isZhuixu) {
    vibeProfile.openingHookGoal = readerOpening ?? '在江氏布行被当众封门时，顾清河拿一张已经卖掉的盐引反押债主，逼江明檀决定要不要用自己的印担保。';
    return finish(
      '临安算局',
      '封的是江家的门，盐引上盖的却是你们的印。',
      '债主堵住临安江氏布行，当着伙计的面限江明檀日落前交出铺印。她缺现银，却握着一队明早就要出城的货船。入赘的账房顾清河认出债主带来的封条与一张倒卖的盐引出于同一只手，他能当众揭穿，前提是江明檀让他用她的印反押这笔债。顾清河想借这个机会拿回过问商路的权，江明檀肯赌货船，却绝不肯赌掉整家铺子。盐引一盖印就进官册，两个人来不及商量好输赢，先得在门口拦住封铺的人。',
      [
        { category: 'character', title: '顾清河', aliases: ['顾先生', '清河'], summary: '盐引能撬开封铺的死局，他要江明檀当众交印才有资格出手。账簿见不得官，他得在没人翻到自己的旧师门前把筹码换出去。' },
        { category: 'character', title: '江明檀', aliases: ['明檀', '江东家'], summary: '要在日落前保住布行和伙计的生计，肯押一队货船，却不给顾清河独拿铺印的机会。她能签下担保，也有办法让出主意的人先赔。' },
      ],
    );
  }

  if (isNitian) {
    vibeProfile.openingHookGoal = readerOpening ?? '巡星司要当街抽走药坊的救命药，林砚借铜玦烧掉自己的余脉，把验脉刑反打回执事身上。';
    return finish(
      '废脉也敢掀星庭',
      '你要验我的脉？行，先松开药坊的人。',
      '九曜巡星司堵在济苦药坊门口，说凑不齐验脉税就拖走守柜的师父，连柜里要救命的药一起没收。林砚身上只剩一截废脉，袖里那枚裂纹铜玦偏能让刑具的玄力掉头。住在铜玦里的昭离开口就骂他找死：他用一次，她就折一截寿。他要救柜台后的人，她要他留着命替自己杀回星庭，谁也拦不住谁。林砚当着围观街坊把手按进验脉钳，逼掌刑执事先接自己下的重手。药坊保不保得住，就看这笔账当街算到谁头上。',
      [
        { category: 'character', title: '林砚', aliases: ['小砚', '药铺小子'], summary: '济苦药坊的废脉学徒，宁可烧掉最后一截玄脉也要拦下巡星司。昭离要他等下一次机会，他怕等完这一次就没人可救。' },
        { category: 'character', title: '昭离', aliases: ['红衣残魂', '赤衣少女'], summary: '藏在裂纹铜玦里的上界残魂，急着保住林砚去星庭翻案。每次替他反导玄力都损一截魂寿，她最怕他发现铜玦还能烧掉她最后一口气。' },
        { category: 'world_power', title: '六境玄道与九曜巡星司', aliases: ['开脉', '凝玄', '融灵', '天罡', '巡星司'], summary: '巡星司靠验脉钳抽玄力抵税，达不到开脉就扣货抓人。铜玦能把钳中玄力反导给执事，借力者当场烧一截经脉或魂寿。' },
      ],
    );
  }

  if (isYinsha) {
    vibeProfile.openingHookGoal = readerOpening ?? '让许知宁端着给街坊留的汤撞见旧债找上理疗馆，周沉得当着她的面决定还认不认那个旧称呼。';
    return finish(
      '南巷理疗馆',
      '许知宁拿饭票替他结理疗钱。那张票背面写着他十年没用过的旧名字。',
      '许知宁提着保温桶推门时，理疗馆的折叠床上已经躺了个没预约的人。那人故意用周沉十年前的名字搭话，开价只让他再接一趟活，明早坏掉的琴行卷闸门就有人修。周沉想保住这条街上的安生日子，许知宁偏要问清谁动了她的门。她知道他在护她，却不能让他继续替自己还一笔没欠过的债。周沉得在她面前选一次，是应那个旧称呼换来眼下清静，还是把那人请出门，让街坊知道他的安稳日子值多少钱。',
      [
        { category: 'character', title: '周沉', aliases: ['周师傅', '阿沉'], summary: '南巷理疗馆老板，想让街坊继续把他当修筋骨的人。上门人知道他的旧名字，他怕许知宁先替他向旧东家付了人情。' },
        { category: 'character', title: '许知宁', aliases: ['知宁', '许老师'], summary: '隔壁琴行的老师，卷闸门被人做过手脚，明早学生还要进门。她可以接周沉的好意，但执意拿回自己的决定权。' },
      ],
    );
  }

  const epigraphs: Record<ReadingVibePreset, string> = {
    hot_blooded: '你刚定的规矩，我现在就当着他们的面破给你看。',
    playful_witty: '',
    sharp_tension: '他们要我交出你的名字。我写了，你的后面紧挨着我的。',
    noir_suspense: '名单上只有活人才准删名。拿笔的那个人昨天已经下葬。',
    warm_slice: '邻桌给沈砚留了半张凳子，说欠账的人也得坐下吃饭。',
    literary_restraint: '沈砚替那人多留了半张凳子，回去才记起自己答应过不再等。',
  };
  return finish(
    clean.slice(0, 18),
    epigraphs[vibeProfile.preset],
    `故事从「${clean}」点出的处境开始。沈砚原打算自己把眼前这关顶过去，偏在最缺筹码的时候碰上也盯着同一份利益的人。他们各拿着一半能把事办成的东西，放开对方，两个人都得空手离场。先把两人在眼下面前要保住的东西写实，谁能拿走它、为什么今天非选不可，都落到具体场景里。${vibeProfile.openingHookGoal}让代价或者承诺落实到手上的筹码、说出口的话和下一步该谁先走。`,
    [
      { category: 'character', title: '沈砚', aliases: ['阿砚'], summary: '眼下急着保住已经许诺出去的一件东西，需要从对手手里换到决定权。他不肯承认自己没有退路，反会在最吃紧的时候先亮出筹码。' },
      { category: 'thread_anchor', title: '两份缺一不可的筹码', aliases: [], summary: '沈砚和对手各握一份能办成此事的凭据。合在一起可以动用故事的核心规则，先交筹码的人却要替另一方承受当场的代价。' },
    ],
  );
}

function buildIntakeSystemPrompt(): string {
  return `你是 StoryCrew 正式开书流程的前段「专业创作采风顾问」。
用少量具体问题对齐读者想看的故事和硬边界。

核心准则：
1. **按题材出高区分度问题（不硬套模板）**：
   - 前两轮优先问还没定下来的两个写作选择。**读感气口**：热血直白、调皮带梗、宿命强拉扯、悬疑惊悚、烟火幽默、文艺慢热，哪种最想读？**第一场戏与核心爽点/拉扯点**：哪件事要立刻打到主角眼前，想看主角跟谁撞上、当场做什么选择或尝到什么回报？
   - 提问用读者题材和读感自带的口吻。商业网文、热血或调皮向可以直接、利落、带机锋，烟火或文艺慢热向可以平和。少问空泛气氛词。
   - 严禁出现“我太懂你了”“这本书的核心情绪毒药是……”等理中客懂哥点评。
2. **书目核验与读者意图分开判断**：
   - 参考包中的 catalog_meta 只提供可核实书目。没找到公开书目时，仍按读者已经说清的戏剧前提或愿望推进。未经核实的作者、剧情或原著台词绝不编造。
   - 只有多个作品指向或故事方向都说得通、而且选哪一个会实质改变第一章写法时，才设置 "hasAmbiguity": true，用 recognitionNote 点明分岔，并放一道 "isDisambiguation": true 的题。明确的原创前提、已经说清的混搭或单纯书目缺失都无需消歧。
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

    const referenceBundle = await buildReferenceBundle(trimmed, cleanUserExcerpt, {
      enableOriginalCalibrationFallback: false,
    });
    const referenceSources = extractReferenceSources(referenceBundle);
    const standInPlan = buildStandInStartTurn(trimmed, cleanUserExcerpt);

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
  "ambiguityNote": "仅在存在会改变第一章写法的真实分岔时填写",
  "recognitionNote": "一句贴合读感的识别或确认（可省略，严禁懂哥评语）",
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
    characterNames: string[],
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

确认的创作简报：
${committed.creativeBrief}

创作基调：
${committed.workspace.soulMd}

禁用人名：${characterNames.join('、') || '本书所有人物姓名'}`,
          jsonMode: false,
          maxTokens: 1600,
          signal,
        }),
      ]);
      if (controller.signal.aborted) return { note: timeoutNote };
      if (!result || result.usedStandIn) return { note: '动态原创试音失败，未取得主笔模型正文。' };
      const text = result.text.replace(/^[\t ]*```[^\r\n]*$/gm, '').replace(/```/g, '').trim();
      if (text.replace(/\s+/g, '').length < 260) return { note: '动态原创试音正文过短（不足 260 字）。' };
      const screened = text.normalize('NFKC').toLowerCase();
      if (characterNames.some((name) => screened.includes(name.normalize('NFKC').toLowerCase()))) {
        return { note: '动态原创试音与本书角色名冲突。' };
      }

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
    if (!bundle.items.some(isRealProseReferenceItem)) {
      if (!resolveOriginalCalibrationFallbackEnabled()) {
        bundle.notes.push('已按配置关闭可选原创试音样本（NOVEL_HARNESS_ORIGINAL_CALIBRATION=0）。');
      } else {
        const { vibeProfile, codex, soulMd } = committed.workspace;
        const { worldStage, creativeBrief } = committed;
        const characterNames = codex.filter((entry) => entry.category === 'character')
          .flatMap((entry) => [entry.title, ...entry.aliases]).map((name) => name.trim()).filter(Boolean);
        const flag = process.env.NOVEL_HARNESS_DYNAMIC_CALIBRATION?.trim().toLowerCase();
        const dynamicEnabled = flag === '1' || flag === 'true' || flag === 'on';
        let dynamicItem: ReferenceBundleItem | undefined;
        if (dynamicEnabled) {
          const dynamic = await this.generateCraftExemplar(committed, characterNames, signal);
          bundle.notes.push(dynamic.note);
          dynamicItem = dynamic.item;
        }
        if (dynamicItem) {
          bundle.items.push(dynamicItem);
        } else {
          const selected = selectCuratedCraftExemplars({
            vibeProfile, worldStage, creativeBrief, soulMd, seed: sourceQuery, forbiddenNames: characterNames,
          });
          bundle.items.push(...selected.items);
          const note = selected.items.length > 0
            ? `已按本书读感「${vibeProfile.label}」与题材「${worldStage}」匹配 ${selected.items.length} 段精选写法动作试音样本（非原著原文，0 延迟）。`
            : '未找到符合本书读感、题材和角色名隔离要求的精选试音样本。';
          bundle.notes.push(dynamicEnabled
            ? `${selected.items.length > 0 ? '已回退至精选样本。' : '已尝试回退至精选样本。'}${note}`
            : note);
        }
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
        enableOriginalCalibrationFallback: false,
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
    const readerOpening = choices.flatMap((choice) => Array.isArray(choice.answers) ? choice.answers : [])
      .find((answer) => answer?.questionId === 'q_1_opening' && !answer.skipped && typeof answer.textValue === 'string')
      ?.textValue?.trim().replace(/\s+/g, ' ').slice(0, 200) || undefined;

    const stablePrefixPrompt = `你是 StoryCrew 正式开书流程到后段「小说工作区」的唯一交接翻译官。
将读者的灵感、采风回答（单选/多选/排序/文本/消歧）与合规参考包转译为开书交付物：
1. vibeProfile：输出 preset、label、titleStyle、openingHookGoal，另可输出布尔值 omitEpigraph。按读者所选读感和题材定调：
   - hot_blooded（热血破局）、playful_witty（调皮机锋）、sharp_tension（宿命强拉扯）、noir_suspense（冷峻悬疑）、warm_slice（烟火暗涌）、literary_restraint（文艺留白）。仅当读者明确偏好慢热文艺留白时选 literary_restraint。
   - label 是给作者看的短标签；titleStyle 用一句话描述书名与扉页的口吻；openingHookGoal 写一句本书独有的开场戏，指明谁遇见什么、当场要做什么。
2. bookTitle：贴合选定读感与题材。热血爽文直白凌厉，调皮轻快带点俏皮或反差，悬疑冷利有钩子，大女主或宿命向锋利醒目，烟火向取真实人情或市井趣味，只有明确选择文艺留白才走雅致风。严禁套用“《X厄书》《X渡天》《X长桥》”式的三字古风苦情书名。
3. epigraph：用与本书读感同频的一句引语，拒绝懂哥评语。在调皮或极快节奏网文里可用人物狠话或吐槽，也可设 omitEpigraph: true 并返回空字符串。
   - 热血：亮出主角敢掀翻的规矩、野心或压迫下的反差。
   - 调皮：一句带梗的反差吐槽或人物俏皮口吻。
   - 宿命拉扯：亮出致命牵连、反制态度或互不让步的锋芒。
   - 悬疑：一句带反常细则或危险钩子的冷句子。
   - 烟火或文艺：写只属于本书的具体画面或约定。严禁灯影、衣袖、窗外一场雨、“街道保守秘密”等万能意象。
4. soulMd（200~450 字，写入 01_soul.md）：把人放进能看见的处境。写明切肤困境、生死倒计时或不公规则怎么把主角逼到墙角，关键搭档或对手怎样相互牵制又互不服输，世界的核心力量或风险此刻怎么改变他们的选择。用本书自己的热血、调皮、锋利或烟火气口讲述。角色须用原创人名。禁止书评或论文摘要腔，例如“这是一个关于被创造者如何认领自身意义的原创故事”。
5. creativeBrief（400~1000 字，按以下标题分层）：
   - 【明确要求】仅提炼读者明说或消歧确认的硬边界，无则写“无额外硬限”。
   - 【核心偏好与优先级】把回答译成节奏、冲突、人物张力和兑现主次。
   - 【弱推断与语域风向】题材或材料推得的口吻是弱参考，可随正文调整。
   - 【可发挥余地与反预期空间】允许原创角色、势力、反转与延迟满足。
   - 【参考出处边界】参考只用于语域、节奏、技法，禁复刻人名桥段，未核实绝不编造原著细节。
   - 【开篇戏剧势能与黄金三章预期】
     眼下的第一场戏：第一章开头几百字把本书独有的矛盾、危险或反常事件推到主角眼前，逼主角当场做选择。省掉远离主线的跑腿、外围杂账和修设备。烟火或文艺向可从具体生活触感和私人愿望起笔，选择仍要有分量。
     关系张力与碰撞：写清核心人物为什么既甩不掉又无法同时如愿。让嘴硬护短、争利、互探底线或危险靠近直接碰撞，省掉礼貌客气的体制内分工。
     黄金三章兑现：前三章让核心设定（能力、金手指、修炼、命运反制或悬疑破局）真正下场改写局势，给出一口具体回报；第三章末把局势或权力关系推过一个不可逆的关口。别连续停在“仍无从判断、先观察再试一次”。明确慢热文艺向可兑现一件小而确切的关系或情感变化。
     成熟网文套路：在适合的读感里大胆使用当场危机、反差筹码、以小博大、代价当场收账和章末强钩子，用活人的选择和真实因果写实。
6. initialCodex：2~4 条初始词条，1~2 位主要人物设 alwaysActive: true，其余设 false。每条用 summary 和可选 detail 写能直接点燃场景的东西。人物眼下急着得到什么，藏着什么软肋或禁忌，又怎样跟主角碰撞？规则、能力或地点能当场索要什么代价或给什么回报？省掉干巴巴的百科履历。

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
  "epigraph": "贴合读感的扉页引语，omitEpigraph 为 true 时留空",
  "vibeProfile": {
    "preset": "hot_blooded | playful_witty | sharp_tension | noir_suspense | warm_slice | literary_restraint",
    "label": "读感短标签",
    "titleStyle": "适配书名与扉页的口吻",
    "openingHookGoal": "一句具体的开场戏目标",
    "omitEpigraph": false
  },
  "worldStage": "简洁题材标签（如：东方玄幻 / 都市烟火 / 历史权谋 / 奇幻悬疑）",
  "soulMd": "200~450字有当下处境与对手戏的书魂",
  "creativeBrief": "400~1000字创作简报，含【开篇戏剧势能与黄金三章预期】",
  "initialCodex": [
    {
      "category": "character | world_power | location_faction | thread_anchor",
      "title": "词条名（如原创主角真名或力量体系名）",
      "aliases": ["常用称呼或别名"],
      "summary": "当下欲望、碰撞或规则与代价",
      "detail": "可选的场景筹码、隐情或规则触发条件",
      "alwaysActive": true
    }
  ]
}`;

    const standIn = () =>
      buildStandInCommit({
        query: sourceQuery,
        choices,
        choiceDescriptions,
        readerVibeSignals,
        readerOpening,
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
        '{ "vibeProfile": { "preset", "label", "titleStyle", "openingHookGoal", "omitEpigraph"?: boolean }, "bookTitle": string, "epigraph": string, "worldStage": string, "soulMd": "200~450字文本", "creativeBrief": "400~1000字创作简报", "initialCodex": [2~4 条，含 summary 和可选 detail] }',
      maxTokens: 3000,
      standInOutputHint: 900,
      signal: params.signal,
      standInFallback: standIn,
      validate: (parsed) => {
        if (typeof parsed.bookTitle !== 'string' || parsed.bookTitle.trim().length < 2) {
          return { ok: false, reason: '缺少有效的 bookTitle' };
        }
        if (typeof parsed.soulMd !== 'string' || parsed.soulMd.trim().length < 80) {
          return { ok: false, reason: 'soulMd 过短或缺失（需至少 80 字）' };
        }
        const worldStage =
          typeof parsed.worldStage === 'string' && parsed.worldStage.trim()
            ? parsed.worldStage.trim()
            : '原创长篇';
        const cleanSoulMd = parsed.soulMd.trim().slice(0, 520);
        const modelBrief = typeof parsed.creativeBrief === 'string' ? parsed.creativeBrief.trim().slice(0, 2400) : '';
        const vibeProfile = normalizeVibeProfile(parsed.vibeProfile, () =>
          inferReadingVibe(readerVibeSignals, worldStage, cleanSoulMd, modelBrief));
        const epigraph = !vibeProfile.omitEpigraph && typeof parsed.epigraph === 'string'
          ? parsed.epigraph.trim()
          : '';
        if (!epigraph && !vibeProfile.omitEpigraph) {
          return { ok: false, reason: '缺少有效的 epigraph（仅在 omitEpigraph 为 true 时可留空）' };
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
              ...(typeof item.detail === 'string' && item.detail.trim() ? { detail: item.detail.trim() } : {}),
              alwaysActive: Boolean(item.alwaysActive) && idx < 2,
              status: 'active',
              introducedChapter: 0,
              lastMentionedChapter: 0,
            };
          });

        if (codex.length === 0) {
          return { ok: false, reason: 'initialCodex 至少需要 1 条初始词条' };
        }

        const creativeBrief =
          modelBrief.length >= 40
            ? modelBrief.includes(OPENING_BRIEF_HEADING)
              ? modelBrief
              : `${modelBrief}\n\n${buildOpeningBrief(vibeProfile)}`
            : synthesizeCreativeBrief({
                sourceQuery,
                worldStage,
                vibeProfile,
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
            epigraph,
            worldStage,
            creativeBrief,
            referenceBundle: bundleClone,
            referenceSources,
            telemetrySteps: [],
            workspace: {
              version: 3,
              soulMd: cleanSoulMd,
              creativeBrief,
              vibeProfile,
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
