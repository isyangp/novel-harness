import React, { useCallback, useEffect, useRef, useState } from 'react';
import type {
  CharacterSecretDiary,
  PresentationMode,
  ProjectDetailResponse,
} from '@novel-harness/contracts';
import {
  ArrowLeft,
  ArrowRight,
  BookMarked,
  Feather,
  GitBranch,
  MoreHorizontal,
  SlidersHorizontal,
  Sparkles,
  Square,
  X,
} from 'lucide-react';
import { api } from '../api';
import { AuthorNotebookDrawer } from './AuthorNotebookDrawer';

interface Props {
  detail: ProjectDetailResponse;
  rootMode: boolean;
  theme: 'paper' | 'charcoal';
  fontSize: number;
  autoStreamFirstChapter?: boolean;
  onFirstChapterStreamHandled?: () => void;
  onBackLobby: () => void;
  onUpdated: (next: ProjectDetailResponse) => void;
  onToggleTheme: (t: 'paper' | 'charcoal') => void;
  onChangeFontSize: (s: number) => void;
  onToggleRootMode: (next: boolean) => void;
  onOpenEngineConsole: () => void;
  onNotify: (msg: string) => void;
}

function splitStreamMarkdown(raw: string): { title: string; paragraphs: string[] } {
  const cleaned = raw.replace(/^```[a-z]*\s*/i, '').replace(/\s*```$/i, '').trimStart();
  const lines = cleaned.split('\n');
  let title = '';
  let bodyStart = 0;

  for (let i = 0; i < Math.min(3, lines.length); i++) {
    const t = lines[i].trim();
    if (!t) continue;
    const h = t.match(/^#{1,3}\s+(.+)$/);
    if (h) {
      title = h[1].trim();
      bodyStart = i + 1;
      break;
    }
    if (/^第[\d一二三四五六七八九十百千]+章/.test(t) && t.length <= 36) {
      title = t;
      bodyStart = i + 1;
      break;
    }
    break;
  }

  const body = lines.slice(bodyStart).join('\n').trim();
  const paragraphs = body
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean);

  return { title, paragraphs };
}

export const ReaderView: React.FC<Props> = ({
  detail,
  rootMode,
  theme,
  fontSize,
  autoStreamFirstChapter,
  onFirstChapterStreamHandled,
  onBackLobby,
  onUpdated,
  onToggleTheme,
  onChangeFontSize,
  onToggleRootMode,
  onOpenEngineConsole,
  onNotify,
}) => {
  const [activeIndex, setActiveIndex] = useState(Math.max(0, detail.chapters.length - 1));
  const [streaming, setStreaming] = useState(false);
  const [streamRawText, setStreamRawText] = useState('');
  const abortRef = useRef<AbortController | null>(null);

  const [lookAheadReady, setLookAheadReady] = useState(detail.lookAhead?.status === 'ready');
  const [showSettings, setShowSettings] = useState(false);
  const [showNotebook, setShowNotebook] = useState(false);

  // Quiet Reader Note slip
  const [showNoteSlip, setShowNoteSlip] = useState(false);
  const [noteText, setNoteText] = useState('');
  const [selectedExcerpt, setSelectedExcerpt] = useState<string | undefined>(undefined);
  const [submittingNote, setSubmittingNote] = useState(false);

  // Text selection floating pill
  const [selectionPill, setSelectionPill] = useState<{
    text: string;
    x: number;
    y: number;
  } | null>(null);

  // "如果当初" Parallel Universe Fork modal
  const [showForkModal, setShowForkModal] = useState(false);
  const [forkHypothesis, setForkHypothesis] = useState('');
  const [forking, setForking] = useState(false);

  // Root-only on-demand Actor Whispers (`ext-offstage-actor`)
  const [whisperCache, setWhisperCache] = useState<Record<string, CharacterSecretDiary[]>>({});
  const [loadingWhisper, setLoadingWhisper] = useState(false);
  const [showWhispers, setShowWhispers] = useState(false);

  const [scrolled, setScrolled] = useState(false);
  const mode: PresentationMode = rootMode ? 'root' : 'reader';

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 24);
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => {
    if (activeIndex >= detail.chapters.length && detail.chapters.length > 0) {
      setActiveIndex(detail.chapters.length - 1);
    }
  }, [detail.chapters.length, activeIndex]);

  // Poll LookAhead quietly when reading the latest chapter
  useEffect(() => {
    if (streaming || detail.chapters.length === 0) return;
    let alive = true;
    const poll = async () => {
      try {
        const res = await api.getLookAhead(detail.project.id);
        if (alive) {
          setLookAheadReady(res.lookAhead.status === 'ready');
        }
      } catch {
        // Silent background check
      }
    };
    void poll();
    const timer = setInterval(poll, 3500);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [detail.project.id, detail.chapters.length, streaming]);

  const handleStreamNext = useCallback(
    async (branchIdOverride?: string) => {
      if (streaming) return;
      const controller = new AbortController();
      abortRef.current = controller;
      setStreaming(true);
      setStreamRawText('');
      setShowWhispers(false);

      try {
        await api.streamNextChapter(detail.project.id, {
          branchId: branchIdOverride || detail.project.activeBranchId,
          mode,
          signal: controller.signal,
          onToken: (chunk) => {
            setStreamRawText((prev) => prev + chunk);
          },
          onDone: ({ detail: nextDetail }) => {
            onUpdated(nextDetail);
            setActiveIndex(Math.max(0, nextDetail.chapters.length - 1));
            setStreamRawText('');
            setLookAheadReady(nextDetail.lookAhead?.status === 'ready');
            window.scrollTo({ top: 0, behavior: 'smooth' });
          },
        });
      } catch (err) {
        if (!controller.signal.aborted) {
          onNotify(err instanceof Error ? err.message : '生成中断，请稍后重试');
        }
      } finally {
        setStreaming(false);
        abortRef.current = null;
      }
    },
    [detail.project.id, detail.project.activeBranchId, mode, onNotify, onUpdated, streaming],
  );

  // Auto-stream Chapter 1 cleanly when entering directly from Empathy Intake!
  const autoTriggeredRef = useRef(false);
  useEffect(() => {
    if (
      autoStreamFirstChapter &&
      detail.chapters.length === 0 &&
      !streaming &&
      !autoTriggeredRef.current
    ) {
      autoTriggeredRef.current = true;
      onFirstChapterStreamHandled?.();
      void handleStreamNext();
    }
  }, [
    autoStreamFirstChapter,
    detail.chapters.length,
    streaming,
    handleStreamNext,
    onFirstChapterStreamHandled,
  ]);

  // Text selection listener inside prose body
  const handleMouseUpProse = () => {
    const sel = window.getSelection();
    const txt = sel?.toString().trim() ?? '';
    if (txt.length >= 6 && txt.length <= 160 && sel && sel.rangeCount > 0) {
      const rect = sel.getRangeAt(0).getBoundingClientRect();
      setSelectionPill({
        text: txt,
        x: rect.left + rect.width / 2,
        y: Math.max(54, rect.top - 10),
      });
    } else {
      setSelectionPill(null);
    }
  };

  const handleSendNote = async () => {
    if (!noteText.trim() || submittingNote) return;
    setSubmittingNote(true);
    try {
      const res = await api.submitReaderNote(
        detail.project.id,
        {
          branchId: detail.project.activeBranchId,
          note: noteText.trim(),
          selectedExcerpt,
        },
        mode,
      );
      onUpdated(res.detail);
      setNoteText('');
      setSelectedExcerpt(undefined);
      setShowNoteSlip(false);
      setLookAheadReady(false);
      onNotify('轻纸条已递出，将在后续章节顺滑融入');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '递纸条失败');
    } finally {
      setSubmittingNote(false);
    }
  };

  const handleFork = async () => {
    const current = detail.chapters[activeIndex];
    if (!current || !forkHypothesis.trim() || forking) return;
    setForking(true);
    try {
      const res = await api.forkUniverse(
        detail.project.id,
        {
          fromChapterId: current.id,
          hypothesis: forkHypothesis.trim(),
          autoProduceFirstChapter: false,
        },
        mode,
      );
      onUpdated(res.detail);
      setShowForkModal(false);
      setForkHypothesis('');
      onNotify(`已开启新线「${res.branch.name}」，正在续写分叉后的下一章…`);
      void handleStreamNext(res.branch.id);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '平行分叉失败');
    } finally {
      setForking(false);
    }
  };

  const handleSwitchBranch = async (branchId: string) => {
    try {
      const next = await api.switchBranch(detail.project.id, branchId, mode);
      onUpdated(next);
      setActiveIndex(Math.max(0, next.chapters.length - 1));
      setShowWhispers(false);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '切换分支失败');
    }
  };

  const handleLoadActorWhisper = async () => {
    const current = detail.chapters[activeIndex];
    if (!current || loadingWhisper) return;

    if (showWhispers) {
      setShowWhispers(false);
      return;
    }

    const existing = whisperCache[current.id] ?? current.secretDiaries;
    if (existing && existing.length > 0) {
      setWhisperCache((prev) => ({ ...prev, [current.id]: existing }));
      setShowWhispers(true);
      return;
    }

    setLoadingWhisper(true);
    try {
      const res = await api.generateActorWhisper(detail.project.id, current.id);
      setWhisperCache((prev) => ({ ...prev, [current.id]: res.diaries }));
      setShowWhispers(true);
      if (res.diaries.length === 0) {
        onNotify('本章暂无可独立展开的配角心声');
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '生成角色心声失败');
    } finally {
      setLoadingWhisper(false);
    }
  };

  const currentChapter = detail.chapters[activeIndex] ?? null;
  const isOnLatestChapter = activeIndex >= detail.chapters.length - 1;
  const streamParsed = streaming ? splitStreamMarkdown(streamRawText) : null;
  const currentWhispers = currentChapter
    ? whisperCache[currentChapter.id] ?? currentChapter.secretDiaries
    : [];

  return (
    <div className="reader-page" onClick={() => showSettings && setShowSettings(false)}>
      <header className={`reader-topbar ${scrolled ? 'scrolled' : ''}`}>
        <button type="button" className="ghost-btn" onClick={onBackLobby}>
          <ArrowLeft size={15} /> 书架
        </button>

        <div className="reader-center-nav">
          {detail.chapters.length > 0 && (
            <select
              className="reader-select"
              value={activeIndex}
              onChange={(e) => {
                setActiveIndex(Number(e.target.value));
                setShowWhispers(false);
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              aria-label="章节目录"
            >
              {detail.chapters.map((ch, idx) => (
                <option key={ch.id} value={idx}>
                  {ch.title}
                </option>
              ))}
            </select>
          )}

          {detail.branches.length > 1 && (
            <select
              className="reader-select"
              value={detail.project.activeBranchId}
              onChange={(e) => void handleSwitchBranch(e.target.value)}
              aria-label="平行分支"
            >
              {detail.branches.map((br) => (
                <option key={br.id} value={br.id}>
                  {br.name}
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="header-actions" onClick={(e) => e.stopPropagation()}>
          {rootMode && (
            <>
              <button
                type="button"
                className="ghost-btn bordered"
                onClick={() => setShowNotebook(true)}
              >
                <BookMarked size={14} /> 手记
              </button>
              <button
                type="button"
                className="ghost-btn bordered"
                onClick={onOpenEngineConsole}
              >
                <SlidersHorizontal size={14} /> 引擎
              </button>
            </>
          )}

          <button
            type="button"
            className="ghost-btn"
            aria-label="阅读设置"
            onClick={() => setShowSettings((v) => !v)}
          >
            <MoreHorizontal size={17} />
          </button>

          {showSettings && (
            <div className="settings-popover">
              <div className="settings-row">
                <span>纸色</span>
                <div className="segmented">
                  <button
                    type="button"
                    className={theme === 'paper' ? 'on' : ''}
                    onClick={() => onToggleTheme('paper')}
                  >
                    宣纸
                  </button>
                  <button
                    type="button"
                    className={theme === 'charcoal' ? 'on' : ''}
                    onClick={() => onToggleTheme('charcoal')}
                  >
                    深炭
                  </button>
                </div>
              </div>

              <div className="settings-row">
                <span>字号</span>
                <div className="segmented">
                  {[
                    { label: '小', size: 17 },
                    { label: '中', size: 19 },
                    { label: '大', size: 21 },
                  ].map((opt) => (
                    <button
                      key={opt.size}
                      type="button"
                      className={fontSize === opt.size ? 'on' : ''}
                      onClick={() => onChangeFontSize(opt.size)}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="settings-divider" />

              <div className="settings-row">
                <div>
                  <div style={{ color: 'var(--ink)' }}>Root 高级模式</div>
                  <div style={{ fontSize: 11, color: 'var(--ink-muted)', marginTop: 2 }}>
                    解锁作者手记、引擎与角色心声
                  </div>
                </div>
                <button
                  type="button"
                  className={`switch-pill ${rootMode ? 'on' : ''}`}
                  aria-label="切换 Root 高级模式"
                  onClick={() => onToggleRootMode(!rootMode)}
                >
                  <span className="switch-knob" />
                </button>
              </div>
            </div>
          )}
        </div>
      </header>

      <article className="reader-column" onMouseUp={handleMouseUpProse}>
        {/* Serene Title Epigraph Banner on Chapter 1 */}
        {(activeIndex === 0 || detail.chapters.length === 0) && (
          <div className="reader-epigraph-banner">
            <h1 className="reader-book-title">{detail.project.title}</h1>
            {(detail.project.epigraph || detail.project.prelude?.evocativeQuote) && (
              <p className="reader-book-epigraph">
                {detail.project.epigraph || detail.project.prelude?.evocativeQuote}
              </p>
            )}
          </div>
        )}

        {/* Live SSE Streaming View */}
        {streaming && (
          <div>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                marginBottom: 24,
              }}
            >
              <h2 className="chapter-heading" style={{ margin: 0 }}>
                {streamParsed?.title || `第${detail.chapters.length + 1}章`}
              </h2>
              <button
                type="button"
                className="ghost-btn"
                onClick={() => abortRef.current?.abort()}
              >
                <Square size={12} /> 暂停
              </button>
            </div>

            <div className="prose-body" style={{ fontSize }}>
              {streamParsed && streamParsed.paragraphs.length > 0 ? (
                streamParsed.paragraphs.map((para, idx) => (
                  <p key={idx}>
                    {para}
                    {idx === streamParsed.paragraphs.length - 1 && (
                      <span className="stream-cursor" />
                    )}
                  </p>
                ))
              ) : (
                <p style={{ textIndent: 0, color: 'var(--ink-muted)' }}>
                  <span className="spinner-ring" style={{ marginRight: 8, verticalAlign: -2 }} />
                  正在提笔落墨…
                </p>
              )}
            </div>
          </div>
        )}

        {/* Empty first-chapter fallback if user cancelled initial stream */}
        {!streaming && !currentChapter && (
          <div style={{ textAlign: 'center', padding: '48px 0' }}>
            <button type="button" className="accent-btn" onClick={() => void handleStreamNext()}>
              翻开第一章 <ArrowRight size={14} />
            </button>
          </div>
        )}

        {/* Pure Chapter Reading Body */}
        {!streaming && currentChapter && (
          <div>
            <h2 className="chapter-heading">{currentChapter.title}</h2>
            <div className="prose-body" style={{ fontSize }}>
              {currentChapter.content
                .split(/\n+/)
                .map((p) => p.trim())
                .filter(Boolean)
                .map((para, idx) => (
                  <p key={idx}>{para}</p>
                ))}
            </div>

            {/* Whisper-quiet Chapter Footer Microbar */}
            <div className="chapter-microbar">
              <div className="microbar-left">
                <button
                  type="button"
                  className={`microbar-link ${showNoteSlip ? 'accent' : ''}`}
                  onClick={() => {
                    setSelectedExcerpt(undefined);
                    setShowNoteSlip((v) => !v);
                  }}
                >
                  <Feather size={14} /> 递纸条
                </button>

                <button
                  type="button"
                  className="microbar-link"
                  onClick={() => setShowForkModal(true)}
                >
                  <GitBranch size={14} /> 如果当初
                </button>

                {/* Root-Only On-Demand Actor Whisper Button (100% hidden in Default Reader Mode!) */}
                {rootMode && (
                  <button
                    type="button"
                    className={`microbar-link ${showWhispers ? 'accent' : ''}`}
                    disabled={loadingWhisper}
                    onClick={() => void handleLoadActorWhisper()}
                  >
                    {loadingWhisper ? (
                      <span className="spinner-ring" />
                    ) : (
                      <Sparkles size={14} />
                    )}
                    角色心声
                  </button>
                )}
              </div>

              <div>
                {!isOnLatestChapter ? (
                  <button
                    type="button"
                    className="next-chapter-btn"
                    onClick={() => {
                      setActiveIndex(activeIndex + 1);
                      setShowWhispers(false);
                      window.scrollTo({ top: 0, behavior: 'smooth' });
                    }}
                  >
                    下一章 <ArrowRight size={14} />
                  </button>
                ) : (
                  <button
                    type="button"
                    className="next-chapter-btn"
                    onClick={() => void handleStreamNext()}
                  >
                    {lookAheadReady && <span className="ready-dot" title="下一章已备好" />}
                    下一章 <ArrowRight size={14} />
                  </button>
                )}
              </div>
            </div>

            {/* Quiet Inline Reader Note Slip */}
            {showNoteSlip && (
              <div className="inline-slip">
                {selectedExcerpt && (
                  <p className="inline-slip-quote">「{selectedExcerpt}」</p>
                )}
                <textarea
                  value={noteText}
                  onChange={(e) => setNoteText(e.target.value)}
                  placeholder="写一句你想跟幕后说的话，例如：接下来让老陈头露一手暗中本事，或者把节奏放慢一点…"
                  disabled={submittingNote}
                />
                <div className="inline-slip-footer">
                  <span>以故事自然逻辑为先，在后续 1~3 章柔和长出</span>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button
                      type="button"
                      className="ghost-btn"
                      onClick={() => {
                        setShowNoteSlip(false);
                        setSelectedExcerpt(undefined);
                      }}
                    >
                      收起
                    </button>
                    <button
                      type="button"
                      className="accent-btn"
                      style={{ padding: '6px 16px', fontSize: 13 }}
                      disabled={!noteText.trim() || submittingNote}
                      onClick={() => void handleSendNote()}
                    >
                      {submittingNote ? '递出中…' : '轻递纸条'}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Root-Only On-Demand Character Whispers */}
            {rootMode && showWhispers && currentWhispers.length > 0 && (
              <div className="whisper-cards">
                {currentWhispers.map((d, idx) => (
                  <div key={`${d.actorId}_${idx}`} className="whisper-card">
                    <div className="whisper-card-head">
                      <span>{d.title || `${d.actorName} · 镜头之外`}</span>
                      <span>{d.mood}</span>
                    </div>
                    <p className="whisper-card-body">{d.entry}</p>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </article>

      {/* Floating Selection Pill */}
      {selectionPill && (
        <button
          type="button"
          className="selection-pill"
          style={{ left: selectionPill.x, top: selectionPill.y }}
          onMouseDown={(e) => {
            e.preventDefault();
            setSelectedExcerpt(selectionPill.text);
            setShowNoteSlip(true);
            setSelectionPill(null);
          }}
        >
          <Feather size={12} /> 针对此处递句纸条
        </button>
      )}

      {/* Parallel Universe "如果当初" Modal */}
      {showForkModal && currentChapter && (
        <div className="backdrop" onClick={() => !forking && setShowForkModal(false)}>
          <div className="modal-panel narrow" onClick={(e) => e.stopPropagation()}>
            <div className="panel-head">
              <h3 className="panel-title">如果当初</h3>
              <button
                type="button"
                className="ghost-btn"
                onClick={() => !forking && setShowForkModal(false)}
              >
                <X size={16} />
              </button>
            </div>
            <div className="panel-body">
              <p style={{ fontSize: 13, color: 'var(--ink-muted)', marginTop: 0, lineHeight: 1.7 }}>
                从《{currentChapter.title}》之后开启一条平行时间线，原主线章节与手记保持纹丝不动。
              </p>
              <label className="field-label">你想让故事从这里转向哪里？</label>
              <textarea
                className="field-textarea"
                rows={3}
                value={forkHypothesis}
                onChange={(e) => setForkHypothesis(e.target.value)}
                placeholder="例如：这一夜他没有选择隐忍退让，而是当场掀桌远走他乡…"
              />
            </div>
            <div className="panel-footer">
              <button
                type="button"
                className="ghost-btn"
                disabled={forking}
                onClick={() => setShowForkModal(false)}
              >
                取消
              </button>
              <button
                type="button"
                className="accent-btn"
                disabled={!forkHypothesis.trim() || forking}
                onClick={() => void handleFork()}
              >
                {forking ? '开辟分叉中…' : '开启平行线'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Root-Only Author's Notebook Drawer */}
      {rootMode && showNotebook && (
        <AuthorNotebookDrawer
          projectId={detail.project.id}
          branchId={detail.project.activeBranchId}
          onClose={() => setShowNotebook(false)}
          onSaved={() => {
            setLookAheadReady(false);
            onNotify('作者手记已保存至当前分支');
          }}
          onNotify={onNotify}
        />
      )}
    </div>
  );
};
