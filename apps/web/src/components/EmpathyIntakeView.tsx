import React, { useState } from 'react';
import type {
  EmpathyIntakeChoice,
  EmpathyIntakeSession,
} from '@novel-harness/contracts';
import { ArrowLeft, ArrowRight } from 'lucide-react';

interface Props {
  session: EmpathyIntakeSession;
  committing: boolean;
  prelude: { bookTitle: string; epigraph: string } | null;
  onCancel: () => void;
  onCommit: (choices: EmpathyIntakeChoice[], skipAll: boolean) => void;
  onEnterFirstPage: () => void;
}

export const EmpathyIntakeView: React.FC<Props> = ({
  session,
  committing,
  prelude,
  onCancel,
  onCommit,
  onEnterFirstPage,
}) => {
  const [stepIdx, setStepIdx] = useState(0);
  const [choices, setChoices] = useState<EmpathyIntakeChoice[]>([]);
  const [selectedOptionId, setSelectedOptionId] = useState<string | undefined>(undefined);
  const [freeWhisper, setFreeWhisper] = useState('');

  if (prelude) {
    return (
      <main className="prelude-stage">
        <div className="intake-step-meta">扉页</div>
        <h1 className="prelude-title">{prelude.bookTitle}</h1>
        <p className="prelude-epigraph">{prelude.epigraph}</p>
        <button type="button" className="accent-btn" onClick={onEnterFirstPage}>
          翻开第一章 <ArrowRight size={14} />
        </button>
      </main>
    );
  }

  const currentStep = session.steps[stepIdx];
  if (!currentStep) return null;

  const isLastStep = stepIdx >= session.steps.length - 1;

  const handleAdvance = () => {
    const stepChoice: EmpathyIntakeChoice = {
      stepIndex: currentStep.stepIndex,
      optionId: selectedOptionId,
      freeWhisper: freeWhisper.trim() || undefined,
      skipped: !selectedOptionId && !freeWhisper.trim(),
    };
    const nextChoices = [...choices, stepChoice];
    if (isLastStep) {
      onCommit(nextChoices, false);
    } else {
      setChoices(nextChoices);
      setSelectedOptionId(undefined);
      setFreeWhisper('');
      setStepIdx(stepIdx + 1);
    }
  };

  const handleSkipAll = () => {
    onCommit(choices, true);
  };

  return (
    <main className="intake-wrap">
      <div style={{ marginBottom: 28 }}>
        <button type="button" className="ghost-btn" onClick={onCancel} disabled={committing}>
          <ArrowLeft size={14} /> 返回书房
        </button>
      </div>

      <div className="intake-step-meta">
        共鸣采风 · {stepIdx + 1} / {session.steps.length}
      </div>

      <h1 className="intake-question">{currentStep.gentleQuestion}</h1>

      <div className="slice-list">
        {currentStep.options.map((opt) => {
          const isSelected = selectedOptionId === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              className={`slice-card ${isSelected ? 'selected' : ''}`}
              disabled={committing}
              onClick={() => setSelectedOptionId(isSelected ? undefined : opt.id)}
            >
              <p className="slice-excerpt">{opt.excerpt}</p>
              {opt.caption && <p className="slice-caption">{opt.caption}</p>}
            </button>
          );
        })}
      </div>

      <input
        className="whisper-input-line"
        type="text"
        value={freeWhisper}
        onChange={(e) => setFreeWhisper(e.target.value)}
        placeholder="或者，留下一句自己的念头（可不填）…"
        disabled={committing}
      />

      <div className="intake-footer">
        <button
          type="button"
          className="accent-btn"
          disabled={committing || (!selectedOptionId && !freeWhisper.trim())}
          onClick={handleAdvance}
        >
          {committing ? (
            <>
              <span className="spinner-ring" /> 正在落墨扉页…
            </>
          ) : isLastStep ? (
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
          className="ghost-btn"
          disabled={committing}
          onClick={handleSkipAll}
        >
          {currentStep.allowSkipLabel || '随缘，直接翻开第一页'}
        </button>
      </div>
    </main>
  );
};
