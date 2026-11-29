import React, { useEffect, useState } from 'react';
import type {
  CrewPreset,
  LookAheadJobStatus,
  ProjectDetailResponse,
} from '@novel-harness/contracts';
import {
  ArrowLeft,
  ChevronRight,
  Film,
  GitBranch,
  Moon,
  Radio,
  Sparkles,
  Sun,
  Theater,
  X,
} from 'lucide-react';
import { api } from '../api';
import { BackstageDrawer } from './BackstageDrawer';

interface Props {
  detail: ProjectDetailResponse;
  presets: CrewPreset[];
  onBackLobby: () => void;
  onUpdated: (next: ProjectDetailResponse) => void;
  onOpenStudioConsole: () => void;
  onNotify: (msg: string) => void;
}

const QUICK_MOOD_BUTTONS = [
  { label: '这段太好嗑，加戏展开', instruction: '放大主角与核心红颜/宿敌之间的情绪拉扯与潜台词细节，让好嗑的张力彻底拉满。' },
  { label: '太便宜反派，重拍打脸', instruction: '不要轻放反派，安排干净利落的智谋与实力双重反杀，让对手当众吃瘪失态。' },
  { label: '别发刀了，救一下', instruction: '手下留情，避免核心角色遭受不可逆悲剧，在危机里埋下绝地转机与暖心守护。' },
  { label: '节奏有点水，加快推进', instruction: '砍掉寒暄过渡，立刻推进主线秘密揭晓或高燃名场面冲突，加大单章信息密度。' },
];

export const ReaderView: React.FC<Props> = ({
  detail,
  presets,
  onBackLobby,
  onUpdated,
  onOpenStudioConsole,
  onNotify,
}) => {
  const chapters = detail.chapters;
  const [selectedIndex, setSelectedIndex] = useState(() => Math.max(0, chapters.length - 1));
  const [theme, setTheme] = useState<'paper' | 'night'>('paper');
  const [fontSize, setFontSize] = useState(19);
  const [showBackstage, setShowBackstage] = useState(false);
  const [showDiaries, setShowDiaries] = useState(false);

  // Walkie-Talkie state
  const [noteInput, setNoteInput] = useState('');
  const [selectedExcerpt, setSelectedExcerpt] = useState('');
  const [sendingNote, setSendingNote] = useState(false);
  const [turningPage, setTurningPage] = useState(false);

  // Parallel Universe Fork modal
  const [showForkModal, setShowForkModal] = useState(false);
  const [forkName, setForkName] = useState('');
  const [forkHypothesis, setForkHypothesis] = useState('');
  const [forking, setForking] = useState(false);

  // Look-ahead live status polling while reading latest chapter
  const [lookAhead, setLookAhead] = useState<LookAheadJobStatus>(detail.lookAhead);

  useEffect(() => {
    setLookAhead(detail.lookAhead);
  }, [detail.lookAhead]);

  useEffect(() => {
    if (selectedIndex >= chapters.length && chapters.length > 0) {
      setSelectedIndex(chapters.length - 1);
    }
  }, [chapters.length, selectedIndex]);

  useEffect(() => {
    if (lookAhead.status !== 'producing' && lookAhead.status !== 'queued') return;
    const timer = setInterval(async () => {
      try {
        const res = await api.getLookAhead(detail.project.id);
        setLookAhead(res.lookAhead);
      } catch {
        // ignore transient poll errors
      }
    }, 1500);
    return () => clearInterval(timer);
  }, [detail.project.id, lookAhead.status]);

  const currentChapter = chapters[selectedIndex];
  const isLatestChapter = selectedIndex === chapters.length - 1;
  const activeBranch = detail.branches.find((b) => b.id === detail.project.activeBranchId);

  const handleTextSelection = () => {
    const sel = window.getSelection()?.toString().trim() || '';
    if (sel.length >= 6 && sel.length <= 160) {
      setSelectedExcerpt(sel);
    }
  };

  const handleNextChapter = async () => {
    if (!isLatestChapter) {
      setSelectedIndex((i) => Math.min(chapters.length - 1, i + 1));
      setShowDiaries(false);
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }

    setTurningPage(true);
    try {
      const started = performance.now();
      const res = await api.nextChapter(detail.project.id, detail.project.activeBranchId);
      const elapsed = Math.round(performance.now() - started);
      onUpdated(res.detail);
      setSelectedIndex(res.detail.chapters.length - 1);
      setShowDiaries(false);
      window.scrollTo({ top: 0, behavior: 'smooth' });
      if (res.chapter.isPreproduced) {
        onNotify(`✨ 预拍命中！第 ${res.chapter.chapterNumber} 章秒开（${elapsed}ms）`);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '生成下一章失败');
    } finally {
      setTurningPage(false);
    }
  };

  const handleSendDirective = async (opts: {
    kind: 'quick_button' | 'free_note' | 'paragraph_note';
    label?: string;
    instruction: string;
    retakeCurrentChapter?: boolean;
  }) => {
    if (!opts.instruction.trim()) return;
    setSendingNote(true);
    try {
      const res = await api.sendDirective(detail.project.id, {
        branchId: detail.project.activeBranchId,
        kind: opts.kind,
        label: opts.label,
        instruction: opts.instruction.trim(),
        selectedExcerpt: selectedExcerpt || undefined,
        retakeCurrentChapter: opts.retakeCurrentChapter,
      });
      onUpdated(res.detail);
      setNoteInput('');
      setSelectedExcerpt('');
      onNotify(
        opts.retakeCurrentChapter
          ? '🎬 导演已按新指令当场重拍本章！'
          : '🎙️ 指令已送达片场对讲机：旧预拍已作废，剧组正按新要求重排下一章',
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '发送指令失败');
    } finally {
      setSendingNote(false);
    }
  };

  const handleFork = async () => {
    if (!currentChapter || !forkHypothesis.trim()) return;
    setForking(true);
    try {
      const res = await api.forkUniverse(detail.project.id, {
        fromChapterId: currentChapter.id,
        branchName: forkName.trim() || undefined,
        hypothesis: forkHypothesis.trim(),
        autoProduceFirstChapter: true,
      });
      onUpdated(res.detail);
      setSelectedIndex(res.detail.chapters.length - 1);
      setShowForkModal(false);
      setForkName('');
      setForkHypothesis('');
      setShowDiaries(false);
      window.scrollTo({ top: 0, behavior: 'smooth' });
      onNotify(`🔀 平行宇宙「${res.branch.name}」已开启！世界状态精确倒带至第 ${currentChapter.chapterNumber} 章`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '平行宇宙分叉失败');
    } finally {
      setForking(false);
    }
  };

  if (!currentChapter) {
    return (
      <div className="pilot-wrap" style={{ textAlign: 'center', paddingTop: 100 }}>
        <p>该分支尚未开机拍摄章节。</p>
        <button className="pill-btn primary" onClick={() => void handleNextChapter()}>
          立刻开拍第一章
        </button>
      </div>
    );
  }

  const paragraphs = currentChapter.content
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  return (
    <div className={`reader-shell ${theme}`}>
      {/* Minimal Clean Reader Header */}
      <header className="reader-nav">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <button className="reader-icon-btn" onClick={onBackLobby}>
            <ArrowLeft size={14} /> 书架
          </button>
          <span style={{ fontWeight: 700, fontFamily: 'var(--font-serif)', fontSize: 15 }}>
            {detail.project.title}
          </span>
          {activeBranch && (
            <span
              className="tag thrill"
              style={{ cursor: 'pointer' }}
              onClick={() => setShowBackstage(true)}
              title="点击管理平行宇宙分支"
            >
              <GitBranch size={11} style={{ marginRight: 3, verticalAlign: -1 }} />
              {activeBranch.name}
            </span>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <select
            className="reader-icon-btn"
            style={{ padding: '5px 10px' }}
            value={selectedIndex}
            onChange={(e) => {
              setSelectedIndex(Number(e.target.value));
              setShowDiaries(false);
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
          >
            {chapters.map((ch, idx) => (
              <option key={ch.id} value={idx} style={{ color: '#222' }}>
                {ch.title}
              </option>
            ))}
          </select>

          <button
            className="reader-icon-btn"
            onClick={() => setFontSize((s) => Math.max(15, s - 1))}
            title="缩小字号"
          >
            A-
          </button>
          <button
            className="reader-icon-btn"
            onClick={() => setFontSize((s) => Math.min(25, s + 1))}
            title="放大字号"
          >
            A+
          </button>
          <button
            className="reader-icon-btn"
            onClick={() => setTheme((t) => (t === 'paper' ? 'night' : 'paper'))}
            title="切换宣纸/暗夜阅读模式"
          >
            {theme === 'paper' ? <Moon size={14} /> : <Sun size={14} />}
          </button>
          <button
            className="reader-icon-btn"
            onClick={() => setShowBackstage(true)}
            style={{ fontWeight: 600 }}
          >
            <Film size={14} /> 剧组后台
          </button>
        </div>
      </header>

      {/* Pure Immersive Reading Column */}
      <main className="reader-article" onMouseUp={handleTextSelection}>
        <h1 className="chapter-heading">{currentChapter.title}</h1>
        <div className="chapter-meta-line">
          <span>{currentChapter.worldSnapshot.timelineLabel}</span>
          <span>📍 {currentChapter.worldSnapshot.currentSceneLocation}</span>
          <span>约 {currentChapter.wordCount} 字</span>
          {currentChapter.isPreproduced && <span>⚡ 后台无感预拍命中</span>}
        </div>

        <div className="chapter-prose" style={{ fontSize }}>
          {paragraphs.map((para, idx) =>
            para === '***' || para === '---' ? (
              <p key={idx} className="scene-break">
                ✦ ✦ ✦
              </p>
            ) : (
              <p key={idx}>{para}</p>
            ),
          )}
        </div>

        <div className="cliffhanger-box">
          <strong>下回暗涌：</strong>
          {currentChapter.cliffhangerHook}
        </div>

        {/* End-of-Chapter Producer Controls */}
        <section className="producer-dock">
          {/* Primary Next Chapter + Look-Ahead Status */}
          <div className="dock-card next-chapter-bar">
            <div>
              {isLatestChapter ? (
                lookAhead.status === 'ready' ? (
                  <span className="lookahead-pill ready">
                    <Sparkles size={13} /> 第 {currentChapter.chapterNumber + 1} 章已在后台预拍就绪 · 翻页秒开
                  </span>
                ) : lookAhead.status === 'producing' ? (
                  <span className="lookahead-pill producing">
                    <span className="spinner" /> 剧组正在后台悄悄排演第 {currentChapter.chapterNumber + 1} 章…
                  </span>
                ) : (
                  <span style={{ fontSize: 12, opacity: 0.7 }}>
                    点击右侧立即让 6 人剧组排演第 {currentChapter.chapterNumber + 1} 章
                  </span>
                )
              ) : (
                <span style={{ fontSize: 12, opacity: 0.7 }}>
                  正在回看第 {currentChapter.chapterNumber} 章（共 {chapters.length} 章）
                </span>
              )}
            </div>

            <div style={{ display: 'flex', gap: 10 }}>
              <button
                className="reader-icon-btn"
                onClick={() => setShowForkModal(true)}
                title="保留当前世界线，从本章结尾倒带分叉出平行宇宙"
              >
                <GitBranch size={14} /> 如果当初（在此分叉）
              </button>
              <button
                className="pill-btn primary"
                onClick={() => void handleNextChapter()}
                disabled={turningPage}
                style={{ padding: '10px 20px', fontSize: 14 }}
              >
                {turningPage ? <span className="spinner" /> : null}
                {turningPage
                  ? '剧组排演中...'
                  : isLatestChapter
                    ? `追更第 ${currentChapter.chapterNumber + 1} 章`
                    : '下一章'}
                <ChevronRight size={16} />
              </button>
            </div>
          </div>

          {/* Backstage Secret Diaries */}
          <div className="dock-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Theater size={17} style={{ color: 'var(--accent-rose)' }} />
                <strong>片场花絮 · 角色暗线内心日记</strong>
                <span style={{ fontSize: 12, opacity: 0.65 }}>
                  （演员隔离排演时未写入正文的真实心声）
                </span>
              </div>
              <button
                className="reader-icon-btn"
                onClick={() => setShowDiaries((v) => !v)}
              >
                {showDiaries ? '收起花絮' : `解锁偷看 (${currentChapter.secretDiaries.length} 位角色)`}
              </button>
            </div>

            {showDiaries && (
              <div className="diary-grid">
                {currentChapter.secretDiaries.map((diary) => (
                  <div key={diary.actorId} className="diary-card">
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
                      <strong>
                        {diary.actorName} · {diary.title}
                      </strong>
                      <span className="tag regret">{diary.mood}</span>
                    </div>
                    <p style={{ margin: 0, fontSize: 14, lineHeight: 1.75, fontFamily: 'var(--font-serif)' }}>
                      {diary.entry}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Walkie-Talkie Quick Tweaks */}
          <div className="dock-card">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
              <Radio size={16} style={{ color: 'var(--accent-ember)' }} />
              <strong>片场对讲机 · 出品人随手点菜</strong>
              <span style={{ fontSize: 12, opacity: 0.65 }}>
                （随时指挥下一章走向，或让剧组重拍本章）
              </span>
            </div>

            {selectedExcerpt && (
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  padding: '8px 12px',
                  borderRadius: 10,
                  background: 'rgba(229, 169, 76, 0.14)',
                  fontSize: 12,
                  marginBottom: 10,
                }}
              >
                <span>已引用划选段落：「{selectedExcerpt.slice(0, 50)}…」</span>
                <button
                  className="reader-icon-btn"
                  style={{ padding: '2px 6px' }}
                  onClick={() => setSelectedExcerpt('')}
                >
                  <X size={12} />
                </button>
              </div>
            )}

            <div className="walkie-chips">
              {QUICK_MOOD_BUTTONS.map((btn) => (
                <button
                  key={btn.label}
                  className="walkie-chip"
                  disabled={sendingNote}
                  onClick={() =>
                    void handleSendDirective({
                      kind: 'quick_button',
                      label: btn.label,
                      instruction: btn.instruction,
                    })
                  }
                >
                  {btn.label}
                </button>
              ))}
            </div>

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <input
                className="input-adaptive"
                style={{ flex: 1, minWidth: 220 }}
                value={noteInput}
                onChange={(e) => setNoteInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && noteInput.trim()) {
                    void handleSendDirective({
                      kind: selectedExcerpt ? 'paragraph_note' : 'free_note',
                      instruction: noteInput,
                    });
                  }
                }}
                placeholder="给导演递张大白话纸条（例如：下一章让女主偷偷听到男主当年离开的真相）…"
              />
              <button
                className="pill-btn primary"
                disabled={sendingNote || !noteInput.trim()}
                onClick={() =>
                  void handleSendDirective({
                    kind: selectedExcerpt ? 'paragraph_note' : 'free_note',
                    instruction: noteInput,
                  })
                }
              >
                {sendingNote ? <span className="spinner" /> : null}
                递给下一章
              </button>
              {isLatestChapter && (
                <button
                  className="reader-icon-btn"
                  disabled={sendingNote || !noteInput.trim()}
                  onClick={() =>
                    void handleSendDirective({
                      kind: selectedExcerpt ? 'paragraph_note' : 'free_note',
                      instruction: noteInput,
                      retakeCurrentChapter: true,
                    })
                  }
                >
                  按此重拍本章
                </button>
              )}
            </div>
          </div>
        </section>
      </main>

      {/* Floating Walkie-Talkie when user selects prose text */}
      {selectedExcerpt && (
        <div className="selection-float">
          <Radio size={14} style={{ color: 'var(--accent-gold)' }} />
          <span>已划选段落，直接到下方对讲机输入改戏指令</span>
          <button
            className="chip-btn"
            onClick={() => {
              document.querySelector('.walkie-chips')?.scrollIntoView({ behavior: 'smooth' });
            }}
          >
            去递纸条
          </button>
          <button className="chip-btn" onClick={() => setSelectedExcerpt('')}>
            <X size={12} />
          </button>
        </div>
      )}

      {/* Parallel Universe Fork Modal */}
      {showForkModal && (
        <div className="modal-backdrop" onClick={() => setShowForkModal(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
              <div>
                <span className="tag thrill">平行宇宙倒带分叉</span>
                <h2 style={{ margin: '8px 0 0', fontFamily: 'var(--font-serif)', fontSize: 22 }}>
                  如果当初在第 {currentChapter.chapterNumber} 章末尾…
                </h2>
              </div>
              <button className="pill-btn" onClick={() => setShowForkModal(false)}>
                <X size={15} />
              </button>
            </div>
            <p style={{ fontSize: 13, color: 'var(--text-secondary)', marginTop: 0, lineHeight: 1.65 }}>
              系统会完整保留「{activeBranch?.name}」，并把所有人物生死、道具、伤势与秘密账本精确倒带回第{' '}
              {currentChapter.chapterNumber} 章完结快照，按你的新假设开启一条全新支线！
            </p>
            <div className="option-group">
              <label className="option-label">平行宇宙名称（可选）</label>
              <input
                className="input-dark"
                value={forkName}
                onChange={(e) => setForkName(e.target.value)}
                placeholder="例如：黑化掀桌线 / 当场坦白HE线"
              />
            </div>
            <div className="option-group">
              <label className="option-label">新的走向假设（必填）</label>
              <textarea
                className="textarea-dark"
                rows={3}
                value={forkHypothesis}
                onChange={(e) => setForkHypothesis(e.target.value)}
                placeholder="例如：主角不再隐忍，当场掏出全部密账把反派逼入绝境，并顺势揭开当年救命真相！"
              />
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
              <button className="pill-btn" onClick={() => setShowForkModal(false)}>
                取消
              </button>
              <button
                className="pill-btn primary"
                disabled={forking || !forkHypothesis.trim()}
                onClick={() => void handleFork()}
              >
                {forking ? <span className="spinner" /> : <GitBranch size={15} />}
                {forking ? '正在开启平行宇宙...' : '开启平行宇宙并开拍新章 →'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Collapsible Showrunner Backstage Drawer */}
      {showBackstage && (
        <BackstageDrawer
          detail={detail}
          currentChapter={currentChapter}
          presets={presets}
          onClose={() => setShowBackstage(false)}
          onUpdated={onUpdated}
          onOpenStudioConsole={() => {
            setShowBackstage(false);
            onOpenStudioConsole();
          }}
          onNotify={onNotify}
        />
      )}
    </div>
  );
};
