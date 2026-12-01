import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type {
  CharacterSecretDiary,
  PresentationMode,
  ProjectDetailResponse,
} from '@novel-harness/contracts';
import {
  ArrowLeft,
  ArrowRight,
  BookMarked,
  ChevronLeft,
  ChevronRight,
  Feather,
  GitBranch,
  Minus,
  Plus,
  RotateCcw,
  Sliders,
  Sparkles,
  Square,
  X,
} from 'lucide-react';
import { api } from '../api';
import {
  DEFAULT_READER_PREFS,
  READER_FONT_STACKS,
  type ReaderFontFamily,
  type ReaderPreferences,
  type ReaderTheme,
} from '../readerPrefs';
import { AuthorNotebookDrawer } from './AuthorNotebookDrawer';

interface Props {
  detail: ProjectDetailResponse;
  rootMode: boolean;
  readerPrefs: ReaderPreferences;
  autoStreamFirstChapter?: boolean;
  onFirstChapterStreamHandled?: () => void;
  onBackLobby: () => void;
  onUpdated: (next: ProjectDetailResponse) => void;
  onChangeReaderPrefs: (patch: Partial<ReaderPreferences>) => void;
  onResetReaderPrefs: () => void;
  onNotify: (msg: string) => void;
}

const THEME_OPTIONS: Array<{ id: ReaderTheme; label: string; swatch: string; ink: string }> = [
  { id: 'paper', label: '宣纸', swatch: '#faf8f4', ink: '#1c1b19' },
  { id: 'parchment', label: '羊皮', swatch: '#f4ecd8', ink: '#3b2f23' },
  { id: 'sage', label: '护眼绿', swatch: '#e4eedb', ink: '#243225' },
  { id: 'slate', label: '素灰', swatch: '#eaecf0', ink: '#1f2329' },
  { id: 'charcoal', label: '深炭', swatch: '#111113', ink: '#eae6df' },
];

const FONT_OPTIONS: Array<{ id: ReaderFontFamily; label: string }> = [
  { id: 'serif', label: '宋体' },
  { id: 'kaiti', label: '楷体' },
  { id: 'heiti', label: '黑体' },
  { id: 'system', label: '系统' },
];

const LINE_HEIGHT_OPTIONS = [
  { label: '紧', value: 1.7 },
  { label: '适', value: 2.0 },
  { label: '舒', value: 2.3 },
  { label: '宽', value: 2.6 },
];

const PARAGRAPH_SPACING_OPTIONS = [
  { label: '紧', value: 0.9 },
  { label: '适中', value: 1.35 },
  { label: '宽', value: 1.8 },
];

const WIDTH_OPTIONS = [
  { label: '窄', value: 580 },
  { label: '标', value: 680 },
  { label: '宽', value: 800 },
  { label: '舒', value: 940 },
];

interface ReaderPage {
  showHeading: boolean;
  paragraphs: string[];
}

export function packReaderPages(params: {
  paragraphs: Array<{ text: string; height: number }>;
  pageHeight: number;
  headingHeight: number;
  epigraphHeight: number;
}): { pages: ReaderPage[]; firstPageHeight: number } {
  const { paragraphs, pageHeight, headingHeight, epigraphHeight } = params;
  const firstPageHeight = Math.max(0, pageHeight - epigraphHeight);
  const pages: ReaderPage[] = [{ showHeading: true, paragraphs: [] }];
  let currentPage = pages[0];
  let usedHeight = headingHeight;

  for (const { text, height } of paragraphs) {
    if (!text) continue;
    const availableHeight = currentPage.showHeading ? firstPageHeight : pageHeight;
    const canStartNextPage = currentPage.paragraphs.length > 0 || (epigraphHeight > 0 && currentPage.showHeading);
    if (canStartNextPage && usedHeight + height > availableHeight) {
      currentPage = { showHeading: false, paragraphs: [] };
      pages.push(currentPage);
      usedHeight = 0;
    }
    currentPage.paragraphs.push(text);
    usedHeight += height;
  }
  return { pages, firstPageHeight };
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
  readerPrefs,
  autoStreamFirstChapter,
  onFirstChapterStreamHandled,
  onBackLobby,
  onUpdated,
  onChangeReaderPrefs,
  onResetReaderPrefs,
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

  // Paginated ("左右翻页") mode state — exact paragraph-packed pages (zero clipping / zero bleed)
  const [pageIndex, setPageIndex] = useState(0);
  const [pages, setPages] = useState<ReaderPage[]>([]);
  const pendingLandOnLastPageRef = useRef<{ chapterId: string; branchId: string } | null>(null);
  const [pageHeights, setPageHeights] = useState<{ first: number; regular: number }>();
  const measureBoxRef = useRef<HTMLDivElement | null>(null);

  const [scrolled, setScrolled] = useState(false);
  const mode: PresentationMode = rootMode ? 'root' : 'reader';
  const isPaginated = readerPrefs.pageMode === 'paginated' && !streaming;

  const currentChapter = detail.chapters[activeIndex] ?? null;
  const currentParagraphs = useMemo(
    () => currentChapter?.content.split(/\n+/).map((p) => p.trim()).filter(Boolean) ?? [],
    [currentChapter?.content],
  );
  const branchId = detail.project.activeBranchId;
  const showBookOpening = activeIndex === 0 || detail.chapters.length === 0;
  const epigraph = (detail.project.epigraph ?? detail.project.prelude?.evocativeQuote)?.trim();
  const epigraphBanner = (
    <div className="reader-epigraph-banner">
      <h1 className="reader-book-title">{detail.project.title}</h1>
      {epigraph && <p className="reader-book-epigraph">{epigraph}</p>}
    </div>
  );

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

  useLayoutEffect(() => {
    const landing = pendingLandOnLastPageRef.current;
    if (isPaginated && landing?.chapterId === currentChapter?.id && landing?.branchId === branchId) return;
    pendingLandOnLastPageRef.current = null;
    setPageIndex(0);
  }, [currentChapter?.id, branchId, isPaginated]);

  // Deterministically pack heading + paragraphs into clean non-overlapping pages
  const computePages = useCallback(() => {
    if (!isPaginated || !currentChapter) {
      setPages([]);
      return;
    }
    const container = measureBoxRef.current;
    if (!container) return;

    const maxPageHeight = Math.min(700, Math.max(0, window.innerHeight - 280));
    const bannerEl = container.querySelector<HTMLElement>('.reader-epigraph-banner');
    const headingEl = container.querySelector<HTMLElement>('[data-measure-heading]');
    const paraEls = Array.from(container.querySelectorAll<HTMLElement>('[data-measure-para]'));

    const outerHeight = (el: HTMLElement): number => {
      const style = window.getComputedStyle(el);
      const mt = parseFloat(style.marginTop) || 0;
      const mb = parseFloat(style.marginBottom) || 0;
      return el.getBoundingClientRect().height + mt + mb;
    };

    const { pages: builtPages, firstPageHeight } = packReaderPages({
      paragraphs: paraEls.map((el, index) => ({ text: currentParagraphs[index], height: outerHeight(el) })),
      pageHeight: maxPageHeight,
      headingHeight: headingEl ? outerHeight(headingEl) : 0,
      epigraphHeight: bannerEl ? outerHeight(bannerEl) : 0,
    });
    setPages(builtPages);
    setPageHeights({ first: firstPageHeight, regular: maxPageHeight });
    const landing = pendingLandOnLastPageRef.current;
    if (landing?.chapterId === currentChapter.id && landing.branchId === branchId) {
      pendingLandOnLastPageRef.current = null;
      setPageIndex(builtPages.length - 1);
    } else {
      setPageIndex((prev) => Math.min(prev, builtPages.length - 1));
    }
  }, [isPaginated, currentChapter, currentParagraphs, branchId]);

  useLayoutEffect(() => {
    if (!isPaginated) return;
    computePages();
    window.addEventListener('resize', computePages);
    return () => {
      window.removeEventListener('resize', computePages);
    };
  }, [
    isPaginated,
    computePages,
    activeIndex,
    detail.project.title,
    epigraph,
    readerPrefs.fontFamily,
    readerPrefs.fontSize,
    readerPrefs.lineHeight,
    readerPrefs.paragraphSpacing,
    readerPrefs.columnWidth,
    readerPrefs.firstLineIndent,
  ]);

  const pageCount = Math.max(1, pages.length);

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
            setPageIndex(0);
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

  const isOnLatestChapter = activeIndex >= detail.chapters.length - 1;

  const handleTurnPrevPage = useCallback(() => {
    if (pageIndex > 0) {
      setPageIndex((p) => p - 1);
    } else if (activeIndex > 0) {
      const previous = detail.chapters[activeIndex - 1];
      if (!previous) return;
      pendingLandOnLastPageRef.current = { chapterId: previous.id, branchId };
      setActiveIndex(activeIndex - 1);
      setShowWhispers(false);
    }
  }, [pageIndex, activeIndex, detail.chapters, branchId]);

  const handleTurnNextPage = useCallback(() => {
    if (pageIndex < pageCount - 1) {
      setPageIndex((p) => p + 1);
    } else if (!isOnLatestChapter) {
      setActiveIndex((idx) => idx + 1);
      setShowWhispers(false);
      setPageIndex(0);
    } else {
      void handleStreamNext();
    }
  }, [pageIndex, pageCount, isOnLatestChapter, handleStreamNext]);

  useEffect(() => {
    if (!showSettings) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowSettings(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showSettings]);

  // Keyboard page turning when in paginated mode (ignore when typing in inputs/modals)
  useEffect(() => {
    if (!isPaginated || showForkModal || showNotebook || showNoteSlip) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;
      if (e.key === 'ArrowRight' || e.key === 'PageDown') {
        e.preventDefault();
        handleTurnNextPage();
      } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        e.preventDefault();
        handleTurnPrevPage();
      } else if (e.key === 'Escape' && showSettings) {
        setShowSettings(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    isPaginated,
    showForkModal,
    showNotebook,
    showNoteSlip,
    showSettings,
    handleTurnNextPage,
    handleTurnPrevPage,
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
      setPageIndex(0);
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

  const streamParsed = streaming ? splitStreamMarkdown(streamRawText) : null;
  const currentWhispers = currentChapter
    ? whisperCache[currentChapter.id] ?? currentChapter.secretDiaries
    : [];
  const activePage = pages[pageIndex] ?? { showHeading: true, paragraphs: currentParagraphs };

  const proseStyle: React.CSSProperties = {
    fontSize: readerPrefs.fontSize,
    fontFamily: READER_FONT_STACKS[readerPrefs.fontFamily],
    lineHeight: readerPrefs.lineHeight,
    ['--prose-para-gap' as string]: `${readerPrefs.paragraphSpacing}em`,
    ['--prose-indent' as string]: readerPrefs.firstLineIndent ? '2em' : '0',
  };

  const isDefaultPrefs =
    JSON.stringify(readerPrefs) === JSON.stringify(DEFAULT_READER_PREFS);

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
                setPageIndex(0);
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

        {/* Right topbar: ONLY Reading Settings (+ Notebook in Advanced Mode). NEVER Engine! */}
        <div className="header-actions" onClick={(e) => e.stopPropagation()}>
          {rootMode && (
            <button
              type="button"
              className="ghost-btn bordered"
              onClick={() => setShowNotebook(true)}
            >
              <BookMarked size={14} /> 手记
            </button>
          )}

          <button
            type="button"
            className={`ghost-btn bordered ${showSettings ? 'active' : ''}`}
            aria-label="阅读设置"
            aria-expanded={showSettings}
            onClick={() => setShowSettings((v) => !v)}
          >
            <Sliders size={14} /> 阅读设置
          </button>

          {showSettings && (
            <div className="settings-popover reader-settings-popover" role="region" aria-label="个性化阅读设置">
              <div className="settings-pop-head">
                <span>阅读设置</span>
                {!isDefaultPrefs && (
                  <button
                    type="button"
                    className="ghost-btn"
                    style={{ padding: '2px 8px', fontSize: 11 }}
                    onClick={onResetReaderPrefs}
                  >
                    <RotateCcw size={11} /> 恢复默认
                  </button>
                )}
              </div>

              <div className="settings-block">
                <div className="settings-block-label">背景纸色</div>
                <div className="theme-swatch-row">
                  {THEME_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      className={`theme-swatch-btn ${readerPrefs.theme === opt.id ? 'on' : ''}`}
                      onClick={() => onChangeReaderPrefs({ theme: opt.id })}
                    >
                      <span
                        className="theme-swatch-dot"
                        style={{ background: opt.swatch, color: opt.ink }}
                      >
                        文
                      </span>
                      <span>{opt.label}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="settings-row">
                <span>字体</span>
                <div className="segmented">
                  {FONT_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      className={readerPrefs.fontFamily === opt.id ? 'on' : ''}
                      onClick={() => onChangeReaderPrefs({ fontFamily: opt.id })}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="settings-row">
                <span>字号</span>
                <div className="stepper-control">
                  <button
                    type="button"
                    aria-label="减小字号"
                    disabled={readerPrefs.fontSize <= 14}
                    onClick={() =>
                      onChangeReaderPrefs({ fontSize: Math.max(14, readerPrefs.fontSize - 1) })
                    }
                  >
                    <Minus size={12} />
                  </button>
                  <span className="stepper-val">{readerPrefs.fontSize}px</span>
                  <button
                    type="button"
                    aria-label="增大字号"
                    disabled={readerPrefs.fontSize >= 28}
                    onClick={() =>
                      onChangeReaderPrefs({ fontSize: Math.min(28, readerPrefs.fontSize + 1) })
                    }
                  >
                    <Plus size={12} />
                  </button>
                </div>
              </div>

              <div className="settings-row">
                <span>行距</span>
                <div className="segmented">
                  {LINE_HEIGHT_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      className={readerPrefs.lineHeight === opt.value ? 'on' : ''}
                      onClick={() => onChangeReaderPrefs({ lineHeight: opt.value })}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="settings-row">
                <span>段距</span>
                <div className="segmented">
                  {PARAGRAPH_SPACING_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      className={readerPrefs.paragraphSpacing === opt.value ? 'on' : ''}
                      onClick={() => onChangeReaderPrefs({ paragraphSpacing: opt.value })}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="settings-row">
                <span>版心宽度</span>
                <div className="segmented">
                  {WIDTH_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      className={readerPrefs.columnWidth === opt.value ? 'on' : ''}
                      onClick={() => onChangeReaderPrefs({ columnWidth: opt.value })}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="settings-row">
                <span>首行缩进</span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={readerPrefs.firstLineIndent}
                  aria-label="切换首行缩进"
                  className={`switch-pill ${readerPrefs.firstLineIndent ? 'on' : ''}`}
                  onClick={() =>
                    onChangeReaderPrefs({ firstLineIndent: !readerPrefs.firstLineIndent })
                  }
                >
                  <span className="switch-knob" />
                </button>
              </div>

              <div className="settings-divider" />

              <div className="settings-row">
                <span>翻页方式</span>
                <div className="segmented">
                  <button
                    type="button"
                    className={readerPrefs.pageMode === 'scroll' ? 'on' : ''}
                    onClick={() => onChangeReaderPrefs({ pageMode: 'scroll' })}
                  >
                    上下滚动
                  </button>
                  <button
                    type="button"
                    className={readerPrefs.pageMode === 'paginated' ? 'on' : ''}
                    onClick={() => onChangeReaderPrefs({ pageMode: 'paginated' })}
                  >
                    左右翻页
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </header>

      <article
        className="reader-column"
        style={{ maxWidth: readerPrefs.columnWidth }}
        onMouseUp={handleMouseUpProse}
      >
        {/* Serene Title Epigraph Banner on Chapter 1 (in scroll mode or page 1) */}
        {showBookOpening && (!isPaginated || pageIndex === 0) && epigraphBanner}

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

            <div className="prose-body" style={proseStyle}>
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
            {isPaginated ? (
              <div className="paginated-shell">
                {/* Invisible layout measurer matching exact prose width & typography */}
                <div ref={measureBoxRef} className="paginated-measurer" aria-hidden="true">
                  {showBookOpening && epigraphBanner}
                  <h2 className="chapter-heading" data-measure-heading="true">
                    {currentChapter.title}
                  </h2>
                  <div className="prose-body" style={proseStyle}>
                    {currentParagraphs.map((para, idx) => (
                      <p key={idx} data-measure-para="true">
                        {para}
                      </p>
                    ))}
                  </div>
                </div>

                {/* Active discrete page — zero horizontal clipping or neighbor bleed */}
                <div
                  className="paginated-page-frame"
                  style={{ minHeight: pageIndex === 0 ? pageHeights?.first : pageHeights?.regular }}
                >
                  {activePage.showHeading && (
                    <h2 className="chapter-heading">{currentChapter.title}</h2>
                  )}
                  <div className="prose-body" style={proseStyle}>
                    {activePage.paragraphs.map((para, idx) => (
                      <p key={`${pageIndex}_${idx}`}>{para}</p>
                    ))}
                  </div>
                </div>

                <div className="paginated-controls">
                  <button
                    type="button"
                    className="subtle-btn compact"
                    disabled={pageIndex === 0 && activeIndex === 0}
                    onClick={handleTurnPrevPage}
                  >
                    <ChevronLeft size={14} />
                    {pageIndex === 0 && activeIndex > 0 ? '上一章' : '上一页'}
                  </button>

                  <span className="paginated-indicator">
                    第 {pageIndex + 1} / {pageCount} 页 · 支持键盘 ← / → 翻页
                  </span>

                  <button
                    type="button"
                    className="subtle-btn compact"
                    onClick={handleTurnNextPage}
                  >
                    {pageIndex >= pageCount - 1 ? (
                      <>
                        {lookAheadReady && isOnLatestChapter && (
                          <span className="ready-dot" title="下一章已备好" />
                        )}
                        下一章 <ChevronRight size={14} />
                      </>
                    ) : (
                      <>
                        下一页 <ChevronRight size={14} />
                      </>
                    )}
                  </button>
                </div>
              </div>
            ) : (
              <>
                <h2 className="chapter-heading">{currentChapter.title}</h2>
                <div className="prose-body" style={proseStyle}>
                  {currentChapter.content
                    .split(/\n+/)
                    .map((p) => p.trim())
                    .filter(Boolean)
                    .map((para, idx) => (
                      <p key={idx}>{para}</p>
                    ))}
                </div>
              </>
            )}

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
                      setPageIndex(0);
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
