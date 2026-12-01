import React, { useEffect, useMemo, useRef, useState } from 'react';
import type {
  EmpathyIntakeChoice,
  EmpathyIntakeSession,
  EmpathyPromptStep,
  IntakeQuestion,
  IntakeQuestionAnswer,
  IntakeQuestionKind,
  ReferenceBundleItem,
  ReferenceSourceAttribution,
} from '@novel-harness/contracts';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  BookOpen,
  Check,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  FileText,
  HelpCircle,
  RotateCcw,
} from 'lucide-react';

export interface DraftQuestionAnswer {
  selectedOptionId?: string;
  selectedOptionIds?: string[];
  rankedOptionIds?: string[];
  textValue?: string;
  freeWhisper?: string;
}

interface Props {
  session: EmpathyIntakeSession;
  advancing?: boolean;
  committing: boolean;
  prelude: {
    bookTitle: string;
    epigraph?: string;
    referenceSources?: ReferenceSourceAttribution[];
  } | null;
  onCancel: () => void;
  onAdvanceTurn?: (payload: {
    choice: EmpathyIntakeChoice;
    choices: EmpathyIntakeChoice[];
    userExcerpt?: string;
  }) => Promise<EmpathyIntakeSession | null> | void;
  onCommit: (
    choices: EmpathyIntakeChoice[],
    skipAll: boolean,
    userExcerpt?: string,
  ) => void;
  onEnterFirstPage: () => void;
}

// ============================================================================
// Legacy-compatible pure helpers (preserved verbatim for existing regression tests)
// ============================================================================

export function buildStepChoice(
  stepIndex: number,
  selectedOptionId: string | undefined,
  freeWhisper: string,
): EmpathyIntakeChoice {
  const trimmedWhisper = freeWhisper.trim();
  return {
    stepIndex,
    optionId: selectedOptionId,
    freeWhisper: trimmedWhisper || undefined,
    skipped: !selectedOptionId && !trimmedWhisper,
  };
}

export function buildSkipAllChoices(
  confirmedChoices: EmpathyIntakeChoice[],
  stepIndex: number,
  selectedOptionId: string | undefined,
  freeWhisper: string,
): EmpathyIntakeChoice[] {
  const currentChoice = buildStepChoice(stepIndex, selectedOptionId, freeWhisper);
  return currentChoice.skipped ? confirmedChoices : [...confirmedChoices, currentChoice];
}

// ============================================================================
// Formal Multi-Round / Multi-Type / Merged-Question Pure Helpers
// ============================================================================

export function resolveStepQuestions(step?: EmpathyPromptStep): IntakeQuestion[] {
  if (!step) return [];
  if (Array.isArray(step.questions) && step.questions.length > 0) {
    return step.questions;
  }
  return [
    {
      id: `q_${step.stepIndex}_1`,
      kind:
        step.questionKind && step.questionKind !== 'group'
          ? step.questionKind
          : 'single',
      prompt: step.gentleQuestion,
      allowCustomNote: true,
      options: step.options ?? [],
    },
  ];
}

export function toggleMultiOption(
  current: string[],
  optionId: string,
  maxSelections?: number,
): string[] {
  if (current.includes(optionId)) {
    return current.filter((id) => id !== optionId);
  }
  if (typeof maxSelections === 'number' && maxSelections > 0 && current.length >= maxSelections) {
    return current;
  }
  return [...current, optionId];
}

export function toggleRankOption(current: string[], optionId: string): string[] {
  if (current.includes(optionId)) {
    return current.filter((id) => id !== optionId);
  }
  return [...current, optionId];
}

export function moveRankedOption(
  current: string[],
  optionId: string,
  direction: 'up' | 'down',
): string[] {
  const idx = current.indexOf(optionId);
  if (idx < 0) return current;
  const targetIdx = direction === 'up' ? idx - 1 : idx + 1;
  if (targetIdx < 0 || targetIdx >= current.length) return current;
  const next = [...current];
  const [moved] = next.splice(idx, 1);
  next.splice(targetIdx, 0, moved!);
  return next;
}

export function hasRichQuestionDraft(
  question: IntakeQuestion,
  draft?: DraftQuestionAnswer,
): boolean {
  if (!draft) return false;
  if (question.kind === 'single') {
    return Boolean(draft.selectedOptionId || draft.freeWhisper?.trim());
  }
  if (question.kind === 'multi') {
    return Boolean((draft.selectedOptionIds?.length ?? 0) > 0 || draft.freeWhisper?.trim());
  }
  if (question.kind === 'rank') {
    return Boolean((draft.rankedOptionIds?.length ?? 0) > 0 || draft.freeWhisper?.trim());
  }
  return Boolean(draft.textValue?.trim());
}

export function hasDraftStepAnswer(
  step: EmpathyPromptStep | undefined,
  draftsByQuestionId: Record<string, DraftQuestionAnswer>,
  stepFreeWhisper = '',
): boolean {
  if (stepFreeWhisper.trim().length > 0) return true;
  const questions = resolveStepQuestions(step);
  return questions.some((q) => hasRichQuestionDraft(q, draftsByQuestionId[q.id]));
}

export function buildRichStepChoice(
  step: EmpathyPromptStep,
  draftsByQuestionId: Record<string, DraftQuestionAnswer>,
  stepFreeWhisper = '',
): EmpathyIntakeChoice {
  const questions = resolveStepQuestions(step);
  const pageWhisper = stepFreeWhisper.trim() ? stepFreeWhisper : undefined;
  const answers: IntakeQuestionAnswer[] = [];

  for (const q of questions) {
    const draft = draftsByQuestionId[q.id];
    const qWhisper = draft?.freeWhisper?.trim() ? draft.freeWhisper : undefined;
    const qText = draft?.textValue?.trim() ? draft.textValue : undefined;

    if (q.kind === 'single') {
      const selectedOptionId = draft?.selectedOptionId?.trim() || undefined;
      if (selectedOptionId || qWhisper) {
        answers.push({
          questionId: q.id,
          kind: 'single',
          selectedOptionId,
          freeWhisper: qWhisper,
          skipped: false,
        });
      }
    } else if (q.kind === 'multi') {
      const selectedOptionIds = (draft?.selectedOptionIds ?? []).filter(Boolean);
      if (selectedOptionIds.length > 0 || qWhisper) {
        answers.push({
          questionId: q.id,
          kind: 'multi',
          selectedOptionIds: selectedOptionIds.length > 0 ? selectedOptionIds : undefined,
          freeWhisper: qWhisper,
          skipped: false,
        });
      }
    } else if (q.kind === 'rank') {
      const rankedOptionIds = (draft?.rankedOptionIds ?? []).filter(Boolean);
      if (rankedOptionIds.length > 0 || qWhisper) {
        answers.push({
          questionId: q.id,
          kind: 'rank',
          rankedOptionIds: rankedOptionIds.length > 0 ? rankedOptionIds : undefined,
          freeWhisper: qWhisper,
          skipped: false,
        });
      }
    } else if (q.kind === 'text') {
      if (qText) {
        answers.push({
          questionId: q.id,
          kind: 'text',
          textValue: qText,
          skipped: false,
        });
      }
    }
  }

  const isEmpty = answers.length === 0 && !pageWhisper;
  if (questions.length === 1) {
    const onlyQ = questions[0]!;
    const onlyAns = answers[0];
    const combinedWhisper = onlyAns?.freeWhisper || pageWhisper;
    if (onlyQ.kind === 'single') {
      return {
        stepIndex: step.stepIndex,
        optionId: onlyAns?.selectedOptionId,
        freeWhisper: combinedWhisper,
        answers: onlyAns ? [onlyAns] : undefined,
        skipped: isEmpty,
      };
    }
    if (onlyQ.kind === 'multi') {
      return {
        stepIndex: step.stepIndex,
        selectedOptionIds: onlyAns?.selectedOptionIds,
        freeWhisper: combinedWhisper,
        answers: onlyAns ? [onlyAns] : undefined,
        skipped: isEmpty,
      };
    }
    if (onlyQ.kind === 'rank') {
      return {
        stepIndex: step.stepIndex,
        rankedOptionIds: onlyAns?.rankedOptionIds,
        freeWhisper: combinedWhisper,
        answers: onlyAns ? [onlyAns] : undefined,
        skipped: isEmpty,
      };
    }
    return {
      stepIndex: step.stepIndex,
      textValue: onlyAns?.textValue,
      freeWhisper: pageWhisper,
      answers: onlyAns ? [onlyAns] : undefined,
      skipped: isEmpty,
    };
  }

  return {
    stepIndex: step.stepIndex,
    answers: answers.length > 0 ? answers : undefined,
    freeWhisper: pageWhisper,
    skipped: isEmpty,
  };
}

export function mergeClientChoices(
  existing: EmpathyIntakeChoice[],
  incoming: EmpathyIntakeChoice,
): EmpathyIntakeChoice[] {
  const byStep = new Map<number, EmpathyIntakeChoice>();
  for (const item of existing) {
    byStep.set(item.stepIndex, item);
  }
  byStep.set(incoming.stepIndex, incoming);
  return Array.from(byStep.values()).sort((a, b) => a.stepIndex - b.stepIndex);
}

/**
 * Anytime-skip builder for formal multi-round intake:
 * preserves EVERY confirmed answer from prior rounds, any just-submitted in-flight
 * turn answers, AND EVERY non-empty draft on the current page.
 */
export function buildRichSkipAllChoices(
  confirmedChoices: EmpathyIntakeChoice[],
  currentStep: EmpathyPromptStep | undefined,
  draftsByQuestionId: Record<string, DraftQuestionAnswer>,
  stepFreeWhisper = '',
  inFlightSubmittedChoices?: EmpathyIntakeChoice[],
): EmpathyIntakeChoice[] {
  let merged = confirmedChoices.filter((c) => !c.skipped);
  if (inFlightSubmittedChoices && inFlightSubmittedChoices.length > 0) {
    for (const item of inFlightSubmittedChoices) {
      if (!item.skipped) {
        merged = mergeClientChoices(merged, item);
      }
    }
  }
  if (!currentStep) return merged;
  const currentChoice = buildRichStepChoice(currentStep, draftsByQuestionId, stepFreeWhisper);
  if (currentChoice.skipped) {
    return merged;
  }
  return mergeClientChoices(merged, currentChoice);
}

function extractHttpUrl(raw?: string): string | undefined {
  if (!raw) return undefined;
  const m = raw.match(/https?:\/\/[^\s|)]+/i);
  return m ? m[0] : undefined;
}

export function formatReferenceItemKindLabel(kind: string): {
  label: string;
  boundary: string;
  verified: boolean;
} {
  switch (kind) {
    case 'user_excerpt':
      return {
        label: '用户自贴参考原文',
        boundary: '仅参语感与节奏，禁复刻人名桥段',
        verified: true,
      };
    case 'catalog_meta':
      return {
        label: '公开书目消歧信息',
        boundary: '仅作作品/题材核对，不作小说正文仿写',
        verified: true,
      };
    case 'public_domain_excerpt':
      return {
        label: '公版原文选段',
        boundary: '可核实公版语感参考',
        verified: true,
      };
    case 'licensed_excerpt':
      return {
        label: '本地授权语料选段',
        boundary: '已获授权参考文本',
        verified: true,
      };
    case 'original_calibration':
      return {
        label: '原创语感试音样本（非原著）',
        boundary: '原创试音，非已出版作品原文',
        verified: false,
      };
    default:
      return {
        label: '参考条目',
        boundary: '参考素材',
        verified: false,
      };
  }
}

/**
 * Collects reference source attributions using `session.referenceBundle.items` as primary truth,
 * falling back to `session.referenceSources` and any prelude-level summary.
 */
export function collectDisplayReferenceSources(
  session: EmpathyIntakeSession,
  fallbackSources?: ReferenceSourceAttribution[],
): ReferenceSourceAttribution[] {
  const results: ReferenceSourceAttribution[] = [];
  const seen = new Set<string>();

  const pushUnique = (item: ReferenceSourceAttribution) => {
    const key = `${item.sourceType}::${item.label}::${item.attribution ?? ''}`;
    if (seen.has(key)) return;
    seen.add(key);
    results.push(item);
  };

  for (const rawItem of session.referenceBundle?.items ?? []) {
    if (!rawItem?.text?.trim()) continue;
    const meta = formatReferenceItemKindLabel(rawItem.kind);
    const sourceType: ReferenceSourceAttribution['sourceType'] =
      rawItem.kind === 'user_excerpt'
        ? 'user_supplied'
        : rawItem.kind === 'catalog_meta'
          ? 'verified_public_meta'
          : rawItem.kind === 'public_domain_excerpt'
            ? 'public_domain'
            : rawItem.kind === 'original_calibration'
              ? 'original_calibration'
              : 'licensed';
    pushUnique({
      sourceType,
      label: meta.label,
      attribution: rawItem.title?.replace(/^书目消歧[：:]\s*/, '').trim() || rawItem.source,
      sourceUrl: extractHttpUrl(rawItem.source),
      verified: meta.verified,
    });
  }

  for (const src of session.referenceSources ?? []) {
    if (src?.label?.trim()) pushUnique(src);
  }
  for (const src of fallbackSources ?? []) {
    if (src?.label?.trim()) pushUnique(src);
  }
  return results;
}

const QUESTION_KIND_BADGE: Record<IntakeQuestionKind, string> = {
  single: '单选',
  multi: '多选',
  rank: '排序',
  text: '自由简答',
};

export function formatQuestionKindInstruction(
  kind: IntakeQuestionKind,
  optionsCount: number,
  maxSelections?: number,
  selectedCount = 0,
): string {
  if (kind === 'single') {
    return '点击择一项，再点可取消';
  }
  if (kind === 'multi') {
    const cap = maxSelections ?? Math.min(3, optionsCount || 2);
    return `最多可选 ${cap} 项（已选 ${selectedCount} 项）`;
  }
  if (kind === 'rank') {
    return '按看重程度依次点击排序，可用 ↑ ↓ 微调';
  }
  return '自由写下想法，也可留空';
}

/**
 * Resolves `userExcerpt` sent to `/turn` or `/commit`:
 * - `undefined`: unchanged from current session (inherit session's excerpt)
 * - `""`: explicitly cleared a previously attached excerpt (signal removal to server)
 * - non-empty string: newly added or edited excerpt
 */
export function resolveSubmittedUserExcerpt(
  draftExcerpt: string,
  sessionExcerpt?: string,
): string | undefined {
  const trimmedDraft = draftExcerpt.trim();
  const trimmedSession = (sessionExcerpt ?? '').trim();
  if (trimmedDraft === trimmedSession) {
    return undefined;
  }
  return trimmedDraft;
}

// ============================================================================
// Component
// ============================================================================

export const EmpathyIntakeView: React.FC<Props> = ({
  session,
  advancing = false,
  committing,
  prelude,
  onCancel,
  onAdvanceTurn,
  onCommit,
  onEnterFirstPage,
}) => {
  const [stepIdx, setStepIdx] = useState(0);
  const [choices, setChoices] = useState<EmpathyIntakeChoice[]>(() =>
    session.selectedChoices.filter((c) => !c.skipped),
  );
  const [drafts, setDrafts] = useState<Record<string, DraftQuestionAnswer>>({});
  const [stepWhisper, setStepWhisper] = useState('');
  const [userExcerpt, setUserExcerpt] = useState(session.userExcerpt ?? '');
  const [showExcerptEditor, setShowExcerptEditor] = useState(false);
  const [showSourcesDetail, setShowSourcesDetail] = useState(false);
  const inFlightChoicesRef = useRef<EmpathyIntakeChoice[] | null>(null);

  // Reset cleanly when a brand-new intake session begins
  useEffect(() => {
    inFlightChoicesRef.current = null;
    setStepIdx(Math.max(0, session.steps.length - 1));
    setChoices(session.selectedChoices.filter((c) => !c.skipped));
    setDrafts({});
    setStepWhisper('');
    setUserExcerpt(session.userExcerpt ?? '');
    setShowExcerptEditor(false);
    setShowSourcesDetail(false);
  }, [session.id]);

  // In formal multi-round mode, jump to newly appended turn whenever backend returns a follow-up step
  const isFormalMode = session.flowMode !== 'legacy';
  useEffect(() => {
    if (isFormalMode && session.steps.length > 0) {
      const latestIdx = session.steps.length - 1;
      setStepIdx((prev) => (latestIdx > prev ? latestIdx : prev));
    }
    if (session.selectedChoices.length > 0) {
      setChoices((prev) => {
        const byStep = new Map<number, EmpathyIntakeChoice>();
        for (const c of prev) byStep.set(c.stepIndex, c);
        for (const c of session.selectedChoices) {
          if (!c.skipped) byStep.set(c.stepIndex, c);
        }
        return Array.from(byStep.values()).sort((a, b) => a.stepIndex - b.stepIndex);
      });
    }
  }, [isFormalMode, session.steps.length, session.selectedChoices]);

  // Lock answer inputs & primary submit while advancing or committing,
  // but NEVER lock "skip & open book" or "cancel" during an in-flight follow-up turn.
  const inputLocked = advancing || committing;
  const bundleItems: ReferenceBundleItem[] = session.referenceBundle?.items ?? [];
  const displaySources = useMemo(
    () => collectDisplayReferenceSources(session, prelude?.referenceSources),
    [session, prelude?.referenceSources],
  );

  // ---- Prelude Stage (扉页) ----
  if (prelude) {
    const epigraph = prelude.epigraph?.trim();
    return (
      <main className="prelude-stage">
        <div className="intake-step-meta">扉页</div>
        <h1 className="prelude-title">{prelude.bookTitle}</h1>
        {epigraph && <p className="prelude-epigraph">{epigraph}</p>}

        {displaySources.length > 0 && (
          <div className="prelude-sources-box">
            <div className="prelude-sources-line">
              <BookOpen size={13} />
              <span>
                参考来源：
                {displaySources
                  .map((s) => `${s.label}${s.attribution ? `（${s.attribution}）` : ''}`)
                  .join(' · ')}
              </span>
            </div>
          </div>
        )}

        <button type="button" className="accent-btn" onClick={onEnterFirstPage}>
          翻开第一章 <ArrowRight size={14} />
        </button>
      </main>
    );
  }

  const currentStep = session.steps[stepIdx];
  const questions = resolveStepQuestions(currentStep);
  const maxRounds = session.maxRounds ?? 4;
  const isAtRoundCeiling = isFormalMode && session.steps.length >= maxRounds;
  const isLastLegacyStep = !isFormalMode && stepIdx >= session.steps.length - 1;
  const shouldCommitOnPrimary =
    Boolean(session.readyToCommit) ||
    !currentStep ||
    !onAdvanceTurn ||
    isAtRoundCeiling ||
    isLastLegacyStep;

  const canSubmitCurrent =
    !currentStep ||
    Boolean(session.readyToCommit) ||
    hasDraftStepAnswer(currentStep, drafts, stepWhisper);

  const updateQuestionDraft = (
    questionId: string,
    updater: (prev: DraftQuestionAnswer) => DraftQuestionAnswer,
  ) => {
    setDrafts((prev) => ({
      ...prev,
      [questionId]: updater(prev[questionId] ?? {}),
    }));
  };

  const normalizedUserExcerpt = resolveSubmittedUserExcerpt(userExcerpt, session.userExcerpt);

  const handlePrimaryAdvance = async () => {
    if (inputLocked) return;

    // Immediate convergence with no active question
    if (!currentStep) {
      onCommit(choices, false, normalizedUserExcerpt);
      return;
    }

    const currentChoice = buildRichStepChoice(currentStep, drafts, stepWhisper);
    const nextChoices = currentChoice.skipped
      ? choices
      : mergeClientChoices(choices, currentChoice);

    if (shouldCommitOnPrimary) {
      setChoices(nextChoices);
      onCommit(nextChoices, false, normalizedUserExcerpt);
      return;
    }

    if (isFormalMode && onAdvanceTurn) {
      inFlightChoicesRef.current = nextChoices;
      try {
        const updated = await onAdvanceTurn({
          choice: currentChoice,
          choices: nextChoices,
          userExcerpt: normalizedUserExcerpt,
        });
        if (updated) {
          setChoices(nextChoices);
          if (!updated.readyToCommit) {
            setDrafts({});
            setStepWhisper('');
          }
        }
      } finally {
        if (inFlightChoicesRef.current === nextChoices) {
          inFlightChoicesRef.current = null;
        }
      }
      return;
    }

    // Legacy static multi-step progression
    setChoices(nextChoices);
    setDrafts({});
    setStepWhisper('');
    setStepIdx(stepIdx + 1);
  };

  const handleSkipAll = () => {
    if (committing) return;
    const allChoices = buildRichSkipAllChoices(
      choices,
      currentStep,
      drafts,
      stepWhisper,
      advancing ? (inFlightChoicesRef.current ?? undefined) : undefined,
    );
    onCommit(allChoices, true, normalizedUserExcerpt);
  };

  const isMultiQuestionScreen = questions.length > 1;
  const isSingleLegacyStyle =
    questions.length === 1 && questions[0]?.kind === 'single';
  const recognitionBanner = currentStep?.recognitionNote || session.ambiguityNote;
  const hasAnyCollectedAnswer =
    choices.length > 0 ||
    Boolean(advancing && inFlightChoicesRef.current && inFlightChoicesRef.current.length > 0) ||
    hasDraftStepAnswer(currentStep, drafts, stepWhisper);

  return (
    <main className="intake-wrap">
      <div className="intake-topbar">
        <button type="button" className="ghost-btn" onClick={onCancel} disabled={committing}>
          <ArrowLeft size={14} /> 返回书房
        </button>

        <button
          type="button"
          className={`ghost-btn ${showExcerptEditor || userExcerpt.trim() ? 'active' : ''}`}
          disabled={inputLocked}
          onClick={() => setShowExcerptEditor((v) => !v)}
        >
          <FileText size={13} />
          {userExcerpt.trim()
            ? `已附参考原文 (${userExcerpt.trim().length}字)`
            : '+ 贴几段你喜欢的原文（可选）'}
        </button>
      </div>

      {/* Reference Sources Strip (from ReferenceBundle.items) */}
      <div className="intake-sources-bar">
        <button
          type="button"
          className="intake-sources-toggle"
          onClick={() => setShowSourcesDetail((v) => !v)}
        >
          <span className="intake-sources-summary">
            <BookOpen size={13} />
            <span>
              参考来源：
              {displaySources.length > 0
                ? displaySources.map((s) => s.label).join(' · ')
                : '无外部书目（纯灵感原创）'}
            </span>
          </span>
          {bundleItems.length > 0 &&
            (showSourcesDetail ? <ChevronUp size={13} /> : <ChevronDown size={13} />)}
        </button>

        {showSourcesDetail && bundleItems.length > 0 && (
          <div className="intake-sources-detail">
            {bundleItems.map((item, idx) => {
              const meta = formatReferenceItemKindLabel(item.kind);
              const url = extractHttpUrl(item.source);
              return (
                <div key={`${item.kind}_${idx}`} className="intake-source-card">
                  <div className="intake-source-head">
                    <span className={`tag-subtle ${meta.verified ? 'accent' : ''}`}>
                      {meta.label}
                    </span>
                    <span className="intake-source-boundary">{meta.boundary}</span>
                  </div>
                  <div className="intake-source-title">{item.title}</div>
                  <div className="intake-source-origin">
                    <span>出处：{item.source}</span>
                    {url && (
                      <a
                        href={url}
                        target="_blank"
                        rel="noreferrer"
                        className="intake-source-link"
                      >
                        核验链接 <ExternalLink size={11} />
                      </a>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Collapsible Self-Supplied Excerpt Editor */}
      {showExcerptEditor && (
        <div className="intake-excerpt-drawer">
          <div className="intake-excerpt-head">
            <label className="field-label" style={{ margin: 0 }}>
              自贴参考原文（仅参语域与节奏，禁复刻原著人名与桥段）
            </label>
            {userExcerpt.trim() && (
              <button
                type="button"
                className="ghost-btn"
                style={{ padding: '2px 8px', fontSize: 12 }}
                disabled={inputLocked}
                onClick={() => setUserExcerpt('')}
              >
                清空
              </button>
            )}
          </div>
          <textarea
            className="field-textarea"
            rows={4}
            value={userExcerpt}
            onChange={(e) => setUserExcerpt(e.target.value)}
            disabled={inputLocked}
            placeholder="可随时补充或修改一段你喜欢的原文片段，下一步追问或直接开书时会自动纳入参考包…"
          />
        </div>
      )}

      {/* Calm Frontstage Label (internal round counts & ceiling kept out of frontstage) */}
      <div className="intake-step-meta">
        {isFormalMode ? '创作采风' : '共鸣采风'}
      </div>

      {/* Honest Recognition / Ambiguity Notice */}
      {recognitionBanner && (
        <div
          className={`intake-recognition-note ${session.hasAmbiguity ? 'ambiguous' : ''}`}
          role="note"
        >
          {session.hasAmbiguity && <HelpCircle size={15} className="intake-note-icon" />}
          <span>{recognitionBanner}</span>
        </div>
      )}

      {/* Case 1: Model converged immediately without needing questions */}
      {!currentStep ? (
        <div className="intake-converged-box">
          <h1 className="intake-question">灵感已足够清晰，可直接落墨开书</h1>
          {session.stopReason && <p className="intake-helper">{session.stopReason}</p>}
          <div className="intake-footer">
            <button
              type="button"
              className="accent-btn"
              disabled={committing}
              onClick={() => void handlePrimaryAdvance()}
            >
              {committing ? (
                <>
                  <span className="spinner-ring" /> 正在落墨扉页…
                </>
              ) : (
                <>
                  落墨成篇 <ArrowRight size={14} />
                </>
              )}
            </button>
          </div>
        </div>
      ) : (
        <>
          {/* Questions List (supports single screen OR merged independent questions) */}
          <div className="intake-question-stack">
            {questions.map((q) => {
              const draft = drafts[q.id] ?? {};
              const selectedMulti = draft.selectedOptionIds ?? [];
              const rankedIds = draft.rankedOptionIds ?? [];
              const multiCap = q.maxSelections ?? Math.min(3, q.options.length || 2);

              return (
                <section
                  key={q.id}
                  className={isMultiQuestionScreen ? 'intake-question-block' : 'intake-question-solo'}
                >
                  <div className="intake-q-head">
                    <span className={`tag-subtle ${q.isDisambiguation ? 'accent' : ''}`}>
                      {q.isDisambiguation
                        ? `方向确认 · ${QUESTION_KIND_BADGE[q.kind]}`
                        : QUESTION_KIND_BADGE[q.kind]}
                    </span>
                    <span className="intake-q-hint">
                      {formatQuestionKindInstruction(
                        q.kind,
                        q.options.length,
                        q.maxSelections,
                        selectedMulti.length,
                      )}
                    </span>
                    {q.kind === 'rank' && rankedIds.length > 0 && (
                      <button
                        type="button"
                        className="ghost-btn"
                        style={{ padding: '2px 8px', fontSize: 12, marginLeft: 'auto' }}
                        disabled={inputLocked}
                        onClick={() =>
                          updateQuestionDraft(q.id, (prev) => ({
                            ...prev,
                            rankedOptionIds: [],
                          }))
                        }
                      >
                        <RotateCcw size={11} /> 重置排序
                      </button>
                    )}
                  </div>

                  {isMultiQuestionScreen ? (
                    <h2 className="intake-sub-question">{q.prompt}</h2>
                  ) : (
                    <h1 className="intake-question">{q.prompt}</h1>
                  )}

                  {q.helperText && <p className="intake-helper">{q.helperText}</p>}

                  {/* SINGLE SELECT */}
                  {q.kind === 'single' && (
                    <div className="slice-list">
                      {q.options.map((opt) => {
                        const isSelected = draft.selectedOptionId === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            className={`slice-card ${isSelected ? 'selected' : ''}`}
                            disabled={inputLocked}
                            onClick={() =>
                              updateQuestionDraft(q.id, (prev) => ({
                                ...prev,
                                selectedOptionId: isSelected ? undefined : opt.id,
                              }))
                            }
                          >
                            {opt.label && opt.label.trim() !== opt.excerpt.trim() && (
                              <div className="slice-label">{opt.label}</div>
                            )}
                            <p className="slice-excerpt">{opt.excerpt}</p>
                            {opt.caption && <p className="slice-caption">{opt.caption}</p>}
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {/* MULTI SELECT */}
                  {q.kind === 'multi' && (
                    <div className="slice-list">
                      {q.options.map((opt) => {
                        const isSelected = selectedMulti.includes(opt.id);
                        const capReached = !isSelected && selectedMulti.length >= multiCap;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            className={`slice-card multi-card ${isSelected ? 'selected' : ''} ${
                              capReached ? 'capped' : ''
                            }`}
                            disabled={inputLocked || capReached}
                            onClick={() =>
                              updateQuestionDraft(q.id, (prev) => ({
                                ...prev,
                                selectedOptionIds: toggleMultiOption(
                                  prev.selectedOptionIds ?? [],
                                  opt.id,
                                  multiCap,
                                ),
                              }))
                            }
                          >
                            <div className="slice-card-row">
                              <span className={`multi-check ${isSelected ? 'on' : ''}`}>
                                {isSelected && <Check size={12} />}
                              </span>
                              <div style={{ flex: 1 }}>
                                {opt.label && opt.label.trim() !== opt.excerpt.trim() && (
                                  <div className="slice-label">{opt.label}</div>
                                )}
                                <p className="slice-excerpt">{opt.excerpt}</p>
                                {opt.caption && <p className="slice-caption">{opt.caption}</p>}
                              </div>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {/* RANKING */}
                  {q.kind === 'rank' && (
                    <div className="slice-list">
                      {q.options.map((opt) => {
                        const rankIdx = rankedIds.indexOf(opt.id);
                        const isRanked = rankIdx >= 0;
                        return (
                          <div
                            key={opt.id}
                            className={`slice-card rank-card ${isRanked ? 'selected' : ''}`}
                          >
                            <button
                              type="button"
                              className="rank-card-main"
                              disabled={inputLocked}
                              onClick={() =>
                                updateQuestionDraft(q.id, (prev) => ({
                                  ...prev,
                                  rankedOptionIds: toggleRankOption(
                                    prev.rankedOptionIds ?? [],
                                    opt.id,
                                  ),
                                }))
                              }
                            >
                              <span className={`rank-badge ${isRanked ? 'on' : ''}`}>
                                {isRanked ? rankIdx + 1 : '·'}
                              </span>
                              <div style={{ flex: 1, textAlign: 'left' }}>
                                {opt.label && opt.label.trim() !== opt.excerpt.trim() && (
                                  <div className="slice-label">{opt.label}</div>
                                )}
                                <p className="slice-excerpt">{opt.excerpt}</p>
                                {opt.caption && <p className="slice-caption">{opt.caption}</p>}
                              </div>
                            </button>

                            {isRanked && (
                              <div className="rank-controls">
                                <button
                                  type="button"
                                  className="ghost-btn"
                                  style={{ padding: '4px 6px' }}
                                  aria-label="上移优先级"
                                  disabled={inputLocked || rankIdx === 0}
                                  onClick={() =>
                                    updateQuestionDraft(q.id, (prev) => ({
                                      ...prev,
                                      rankedOptionIds: moveRankedOption(
                                        prev.rankedOptionIds ?? [],
                                        opt.id,
                                        'up',
                                      ),
                                    }))
                                  }
                                >
                                  <ArrowUp size={13} />
                                </button>
                                <button
                                  type="button"
                                  className="ghost-btn"
                                  style={{ padding: '4px 6px' }}
                                  aria-label="下移优先级"
                                  disabled={inputLocked || rankIdx === rankedIds.length - 1}
                                  onClick={() =>
                                    updateQuestionDraft(q.id, (prev) => ({
                                      ...prev,
                                      rankedOptionIds: moveRankedOption(
                                        prev.rankedOptionIds ?? [],
                                        opt.id,
                                        'down',
                                      ),
                                    }))
                                  }
                                >
                                  <ArrowDown size={13} />
                                </button>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {/* FREE TEXT */}
                  {q.kind === 'text' && (
                    <textarea
                      className="field-textarea intake-text-area"
                      rows={3}
                      value={draft.textValue ?? ''}
                      onChange={(e) =>
                        updateQuestionDraft(q.id, (prev) => ({
                          ...prev,
                          textValue: e.target.value,
                        }))
                      }
                      placeholder={
                        q.placeholder || '直接写下你最看重的点或明确雷点（可留空）…'
                      }
                      disabled={inputLocked}
                    />
                  )}

                  {/* Optional per-question whisper inside merged screens */}
                  {isMultiQuestionScreen && q.allowCustomNote && q.kind !== 'text' && (
                    <input
                      className="whisper-input-line compact"
                      type="text"
                      value={draft.freeWhisper ?? ''}
                      onChange={(e) =>
                        updateQuestionDraft(q.id, (prev) => ({
                          ...prev,
                          freeWhisper: e.target.value,
                        }))
                      }
                      placeholder="对这题补充一句自己的想法（可不填）…"
                      disabled={inputLocked}
                    />
                  )}
                </section>
              );
            })}
          </div>

          {/* Single-question whisper line (keeps classic serene single-question feel!) */}
          {isSingleLegacyStyle && (
            <input
              className="whisper-input-line"
              type="text"
              value={stepWhisper}
              onChange={(e) => setStepWhisper(e.target.value)}
              placeholder="或者，留下一句自己的念头（可不填）…"
              disabled={inputLocked}
            />
          )}

          {/* Footer: Primary Advance/Commit + Anytime Skip (ALWAYS available even while a follow-up turn is in flight!) */}
          <div className="intake-footer">
            <button
              type="button"
              className="accent-btn"
              disabled={inputLocked || !canSubmitCurrent}
              onClick={() => void handlePrimaryAdvance()}
            >
              {committing ? (
                <>
                  <span className="spinner-ring" /> 正在落墨扉页…
                </>
              ) : advancing ? (
                <>
                  <span className="spinner-ring" /> 正在准备下一问…
                </>
              ) : shouldCommitOnPrimary ? (
                <>
                  落墨成篇 <ArrowRight size={14} />
                </>
              ) : (
                <>
                  继续 <ArrowRight size={14} />
                </>
              )}
            </button>

            <button
              type="button"
              className={advancing && !committing ? 'subtle-btn' : 'ghost-btn'}
              disabled={committing}
              onClick={handleSkipAll}
            >
              {advancing && !committing
                ? hasAnyCollectedAnswer
                  ? '不等追问，带着已选直接开书'
                  : '不等追问，直接翻开第一页'
                : hasAnyCollectedAnswer
                  ? '够了，带着已选直接开书'
                  : currentStep.allowSkipLabel || '随缘，直接翻开第一页'}
            </button>
          </div>
        </>
      )}
    </main>
  );
};
