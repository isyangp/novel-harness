import React, { useEffect, useMemo, useState } from 'react';
import type {
  CodexCategory,
  CodexEntry,
  StoryWorkspaceSnapshot,
  WhisperArchiveEntry,
} from '@novel-harness/contracts';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Edit3,
  Plus,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../api';

interface Props {
  projectId: string;
  branchId: string;
  onClose: () => void;
  onSaved: () => void;
  onNotify: (msg: string) => void;
}

const CATEGORY_LABELS: Record<CodexCategory, string> = {
  character: '人物',
  world_power: '世界/养成',
  location_faction: '地名/势力',
  thread_anchor: '线索/旧物',
};

const FOLD_LIMIT = 3;

function splitVolumeMilestones(md: string): string[] {
  const trimmed = md.trim();
  if (!trimmed) return [];

  // Split by blank lines or markdown heading/list sections while preserving content cleanly
  const blocks = trimmed
    .split(/\n{2,}/)
    .map((b) => b.trim())
    .filter(Boolean);

  if (blocks.length > 1) return blocks;

  const lines = trimmed
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  return lines.length > 1 ? lines : blocks;
}

export const AuthorNotebookDrawer: React.FC<Props> = ({
  projectId,
  branchId,
  onClose,
  onSaved,
  onNotify,
}) => {
  const [tab, setTab] = useState<'soul' | 'codex' | 'timeline' | 'whisper'>('soul');
  const [workspace, setWorkspace] = useState<StoryWorkspaceSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [retryingChapterId, setRetryingChapterId] = useState<string | null>(null);

  // Auto-collapse states (default collapsed when > 3)
  const [summariesExpanded, setSummariesExpanded] = useState(false);
  const [milestonesExpanded, setMilestonesExpanded] = useState(false);
  const [editingMilestones, setEditingMilestones] = useState(false);
  const [notesExpanded, setNotesExpanded] = useState(false);
  const [archiveExpanded, setArchiveExpanded] = useState(false);

  useEffect(() => {
    setLoading(true);
    api
      .getWorkspace(projectId, branchId)
      .then((res) => setWorkspace(res.workspace))
      .catch((err) => onNotify(err instanceof Error ? err.message : '加载手记失败'))
      .finally(() => setLoading(false));
  }, [projectId, branchId, onNotify]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const handleSave = async () => {
    if (!workspace || saving) return;
    setSaving(true);
    try {
      const res = await api.updateWorkspace(projectId, {
        branchId,
        patch: workspace,
      });
      setWorkspace(res.workspace);
      onSaved();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '保存手记失败');
    } finally {
      setSaving(false);
    }
  };

  const handleRetryScribe = async (chapterId: string, chapterNumber: number) => {
    if (retryingChapterId) return;
    setRetryingChapterId(chapterId);
    try {
      const res = await api.retryChapterScribe(projectId, chapterId);
      setWorkspace(res.workspace);
      onSaved();
      onNotify(
        res.mode === 'historical_backfill'
          ? `已安全补记第 ${chapterNumber} 章摘要与原文锚点（未改动后续章节状态）`
          : `已重试补记第 ${chapterNumber} 章手记`,
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : `补记第 ${chapterNumber} 章失败`);
    } finally {
      setRetryingChapterId(null);
    }
  };

  const addCodexEntry = () => {
    if (!workspace) return;
    const latestCh = workspace.recentSummaries.reduce(
      (max, item) => Math.max(max, item.chapterNumber),
      0,
    );
    const entry: CodexEntry = {
      id: `cdx_${Date.now().toString(36)}`,
      category: 'character',
      title: '新词条',
      aliases: [],
      summary: '',
      alwaysActive: false,
      status: 'active',
      introducedChapter: latestCh,
      lastMentionedChapter: latestCh,
    };
    setWorkspace({ ...workspace, codex: [entry, ...workspace.codex] });
  };

  const updateCodex = (id: string, patch: Partial<CodexEntry>) => {
    if (!workspace) return;
    setWorkspace({
      ...workspace,
      codex: workspace.codex.map((item) => (item.id === id ? { ...item, ...patch } : item)),
    });
  };

  const removeCodex = (id: string) => {
    if (!workspace) return;
    setWorkspace({
      ...workspace,
      codex: workspace.codex.filter((item) => item.id !== id),
    });
  };

  // Mark current active whisperMd as completed (archive it instead of deleting!)
  const markCurrentWhisperDone = () => {
    if (!workspace || !workspace.whisperMd.trim()) return;
    const latestCh = workspace.recentSummaries.reduce(
      (max, item) => Math.max(max, item.chapterNumber),
      0,
    );
    const archivedItem: WhisperArchiveEntry = {
      id: `wh_${Date.now().toString(36)}`,
      content: workspace.whisperMd.trim(),
      chapterNumber: latestCh || undefined,
      status: 'completed',
      completedAt: new Date().toISOString(),
    };
    setWorkspace({
      ...workspace,
      whisperMd: '',
      whisperArchive: [archivedItem, ...(workspace.whisperArchive ?? [])],
    });
    onNotify('当前耳语已标记为已完成（请点击保存手记生效）');
  };

  const reactivateArchivedWhisper = (entry: WhisperArchiveEntry) => {
    if (!workspace) return;
    const merged = workspace.whisperMd.trim()
      ? `${workspace.whisperMd.trim()}\n${entry.content}`
      : entry.content;
    setWorkspace({
      ...workspace,
      whisperMd: merged,
      whisperArchive: (workspace.whisperArchive ?? []).filter((w) => w.id !== entry.id),
    });
    onNotify('已恢复至当前幕后耳语（请点击保存手记生效）');
  };

  // Toggle reader note status between active / woven (NEVER delete!)
  const toggleNoteCompleted = (noteId: string) => {
    if (!workspace) return;
    setWorkspace({
      ...workspace,
      pendingReaderNotes: workspace.pendingReaderNotes.map((n) =>
        n.id === noteId
          ? { ...n, status: n.status === 'active' ? 'woven' : 'active' }
          : n,
      ),
    });
  };

  // Newest-first sorted views across ALL sections
  const sortedCodex = useMemo(() => {
    if (!workspace) return [];
    return [...workspace.codex].sort((a, b) => {
      if (b.lastMentionedChapter !== a.lastMentionedChapter) {
        return b.lastMentionedChapter - a.lastMentionedChapter;
      }
      return b.introducedChapter - a.introducedChapter;
    });
  }, [workspace]);

  const sortedSummaries = useMemo(() => {
    if (!workspace) return [];
    return [...workspace.recentSummaries].sort((a, b) => b.chapterNumber - a.chapterNumber);
  }, [workspace]);

  const visibleSummaries = summariesExpanded
    ? sortedSummaries
    : sortedSummaries.slice(0, FOLD_LIMIT);

  const milestoneBlocksNewestFirst = useMemo(() => {
    if (!workspace) return [];
    return splitVolumeMilestones(workspace.volumeMilestonesMd).reverse();
  }, [workspace]);

  const visibleMilestones = milestonesExpanded
    ? milestoneBlocksNewestFirst
    : milestoneBlocksNewestFirst.slice(0, FOLD_LIMIT);

  const sortedNotes = useMemo(() => {
    if (!workspace) return [];
    return [...workspace.pendingReaderNotes].reverse().sort((a, b) => {
      if (b.createdAtChapter !== a.createdAtChapter) {
        return b.createdAtChapter - a.createdAtChapter;
      }
      return 0;
    });
  }, [workspace]);

  const visibleNotes = notesExpanded ? sortedNotes : sortedNotes.slice(0, FOLD_LIMIT);

  const sortedWhisperArchive = useMemo(() => {
    if (!workspace?.whisperArchive) return [];
    return [...workspace.whisperArchive].sort((a, b) =>
      b.completedAt.localeCompare(a.completedAt),
    );
  }, [workspace]);

  const visibleWhisperArchive = archiveExpanded
    ? sortedWhisperArchive
    : sortedWhisperArchive.slice(0, FOLD_LIMIT);

  return (
    <div className="backdrop right" onClick={onClose}>
      <aside
        className="drawer-panel"
        role="dialog"
        aria-modal="true"
        aria-label="作者手记"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="panel-head">
          <div>
            <h3 className="panel-title">作者手记</h3>
            <div style={{ fontSize: 12, color: 'var(--ink-muted)', marginTop: 2 }}>
              仅高级模式可见 · 随章节与分支原子快照
            </div>
          </div>
          <button type="button" className="ghost-btn" onClick={onClose} aria-label="关闭手记">
            <X size={16} />
          </button>
        </div>

        <div className="panel-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'soul'}
            className={`panel-tab ${tab === 'soul' ? 'active' : ''}`}
            onClick={() => setTab('soul')}
          >
            本书定调
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'codex'}
            className={`panel-tab ${tab === 'codex' ? 'active' : ''}`}
            onClick={() => setTab('codex')}
          >
            设定词条 ({workspace?.codex.length ?? 0})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'timeline'}
            className={`panel-tab ${tab === 'timeline' ? 'active' : ''}`}
            onClick={() => setTab('timeline')}
          >
            剧情脉络
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'whisper'}
            className={`panel-tab ${tab === 'whisper' ? 'active' : ''}`}
            onClick={() => setTab('whisper')}
          >
            幕后备忘
          </button>
        </div>

        <div className="panel-body">
          {loading || !workspace ? (
            <div style={{ color: 'var(--ink-muted)', fontSize: 13 }}>
              <span className="spinner-ring" style={{ marginRight: 8 }} /> 正在读取手记…
            </div>
          ) : (
            <>
              {tab === 'soul' && (
                <div>
                  <label className="field-label">
                    书魂底色与阅读语域（建议控制在 400 字以内，保持跨章稳定）
                  </label>
                  <textarea
                    className="field-textarea"
                    rows={10}
                    value={workspace.soulMd}
                    onChange={(e) => setWorkspace({ ...workspace, soulMd: e.target.value })}
                  />

                  {typeof workspace.creativeBrief === 'string' && workspace.creativeBrief.trim() && (
                    <div style={{ marginTop: 18 }}>
                      <label className="field-label">
                        创作简报（采风转译：明确要求、偏好优先级与可发挥余地）
                      </label>
                      <textarea
                        className="field-textarea"
                        rows={8}
                        value={workspace.creativeBrief}
                        onChange={(e) =>
                          setWorkspace({ ...workspace, creativeBrief: e.target.value })
                        }
                      />
                    </div>
                  )}

                  {workspace.referenceBundle && workspace.referenceBundle.items.length > 0 && (
                    <div style={{ marginTop: 18 }}>
                      <label className="field-label">
                        参考来源（{workspace.referenceBundle.items.length} 条 · 来源与用途隔离）
                      </label>
                      {workspace.referenceBundle.items.map((item, idx) => (
                        <div key={`${item.kind}_${idx}`} className="codex-item">
                          <div className="codex-item-top">
                            <span className="tag-subtle accent">{item.kind}</span>
                            <span style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
                              {item.title}
                            </span>
                          </div>
                          <div
                            style={{
                              fontSize: 12,
                              color: 'var(--ink-muted)',
                              wordBreak: 'break-all',
                            }}
                          >
                            出处：{item.source}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {tab === 'codex' && (
                <div>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      marginBottom: 14,
                    }}
                  >
                    <span style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
                      按最近提及排序 · 仅正文相关或紧邻词条唤醒入上下文
                    </span>
                    <button type="button" className="subtle-btn compact" onClick={addCodexEntry}>
                      <Plus size={13} /> 新增词条
                    </button>
                  </div>

                  {sortedCodex.map((entry) => (
                    <div key={entry.id} className="codex-item">
                      <div className="codex-item-top">
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 1 }}>
                          <select
                            className="reader-select"
                            value={entry.category}
                            onChange={(e) =>
                              updateCodex(entry.id, {
                                category: e.target.value as CodexCategory,
                              })
                            }
                          >
                            {(Object.keys(CATEGORY_LABELS) as CodexCategory[]).map((cat) => (
                              <option key={cat} value={cat}>
                                {CATEGORY_LABELS[cat]}
                              </option>
                            ))}
                          </select>
                          <input
                            className="field-input"
                            style={{ padding: '5px 8px', fontWeight: 500 }}
                            value={entry.title}
                            onChange={(e) => updateCodex(entry.id, { title: e.target.value })}
                          />
                        </div>

                        <select
                          className="reader-select"
                          value={entry.status}
                          onChange={(e) =>
                            updateCodex(entry.id, {
                              status: e.target.value as CodexEntry['status'],
                            })
                          }
                        >
                          <option value="active">活跃</option>
                          <option value="resolved">已结</option>
                          <option value="deceased">已故</option>
                          <option value="archived">归档</option>
                        </select>

                        <button
                          type="button"
                          className="ghost-btn"
                          title="删除词条"
                          onClick={() => removeCodex(entry.id)}
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
                        <input
                          className="field-input"
                          style={{ padding: '5px 8px', fontSize: 12 }}
                          placeholder="别名/称呼（用顿号或逗号分隔，供按需唤醒匹配）"
                          value={entry.aliases.join('、')}
                          onChange={(e) =>
                            updateCodex(entry.id, {
                              aliases: e.target.value
                                .split(/[、,，\s]+/)
                                .map((x) => x.trim())
                                .filter(Boolean),
                            })
                          }
                        />
                        <label
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            fontSize: 12,
                            color: 'var(--ink-muted)',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={Boolean(entry.alwaysActive)}
                            onChange={(e) =>
                              updateCodex(entry.id, { alwaysActive: e.target.checked })
                            }
                          />
                          常驻
                        </label>
                      </div>

                      <textarea
                        className="field-textarea"
                        rows={2}
                        value={entry.summary}
                        onChange={(e) => updateCodex(entry.id, { summary: e.target.value })}
                        placeholder="身份、境界/规则、当前状态…"
                      />
                    </div>
                  ))}
                </div>
              )}

              {tab === 'timeline' && (
                <div>
                  {/* Pending retryable Scribe backfills (shown only when a real cold-path failure occurred) */}
                  {workspace.pendingScribeBackfill && workspace.pendingScribeBackfill.length > 0 && (
                    <div style={{ marginBottom: 20 }}>
                      <div className="notebook-subhead">
                        <label className="field-label" style={{ margin: 0 }}>
                          待补记章节（{workspace.pendingScribeBackfill.length} 章 · 不影响正文续写）
                        </label>
                      </div>
                      {workspace.pendingScribeBackfill.map((item) => (
                        <div key={item.chapterId} className="codex-item">
                          <div className="codex-item-top">
                            <span style={{ fontSize: 12, fontWeight: 500 }}>
                              第 {item.chapterNumber} 章 · {item.title}
                            </span>
                            <button
                              type="button"
                              className="subtle-btn compact"
                              disabled={retryingChapterId !== null}
                              onClick={() => void handleRetryScribe(item.chapterId, item.chapterNumber)}
                            >
                              <RotateCcw size={12} />{' '}
                              {retryingChapterId === item.chapterId ? '补记中…' : '重试补记'}
                            </button>
                          </div>
                          <div style={{ fontSize: 12, color: 'var(--ink-muted)', lineHeight: 1.55 }}>
                            原因：{item.errorMessage}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Chapter Summaries FIRST, newest-first, auto-fold > 3 */}
                  <div style={{ marginBottom: 22 }}>
                    <div className="notebook-subhead">
                      <label className="field-label" style={{ margin: 0 }}>
                        章节摘要（共 {sortedSummaries.length} 章 · 最新优先）
                      </label>
                    </div>

                    {sortedSummaries.length === 0 ? (
                      <p style={{ fontSize: 13, color: 'var(--ink-muted)', marginTop: 8 }}>
                        暂无章节摘要
                      </p>
                    ) : (
                      <>
                        {visibleSummaries.map((item) => (
                          <div key={item.chapterNumber} className="codex-item">
                            <div style={{ fontSize: 12, color: 'var(--ink-muted)', marginBottom: 4 }}>
                              第 {item.chapterNumber} 章 · {item.title}
                            </div>
                            <div style={{ fontSize: 13, lineHeight: 1.7 }}>{item.summary}</div>
                          </div>
                        ))}

                        {sortedSummaries.length > FOLD_LIMIT && (
                          <button
                            type="button"
                            className="ghost-btn bordered"
                            style={{ width: '100%', justifyContent: 'center', marginTop: 4 }}
                            onClick={() => setSummariesExpanded((v) => !v)}
                          >
                            {summariesExpanded ? (
                              <>
                                <ChevronUp size={14} /> 收起至最近 {FOLD_LIMIT} 章
                              </>
                            ) : (
                              <>
                                <ChevronDown size={14} /> 展开更早摘要（余 {sortedSummaries.length - FOLD_LIMIT} 章）
                              </>
                            )}
                          </button>
                        )}
                      </>
                    )}
                  </div>

                  {/* Volume Milestones SECOND, newest-first, auto-fold > 3 */}
                  <div>
                    <div className="notebook-subhead">
                      <label className="field-label" style={{ margin: 0 }}>
                        前卷里程碑（{milestoneBlocksNewestFirst.length} 条 · 最新优先）
                      </label>
                      <button
                        type="button"
                        className="ghost-btn"
                        style={{ padding: '3px 8px', fontSize: 12 }}
                        onClick={() => setEditingMilestones((v) => !v)}
                      >
                        <Edit3 size={12} /> {editingMilestones ? '完成预览' : '编辑原文'}
                      </button>
                    </div>

                    {editingMilestones ? (
                      <textarea
                        className="field-textarea"
                        rows={7}
                        value={workspace.volumeMilestonesMd}
                        onChange={(e) =>
                          setWorkspace({ ...workspace, volumeMilestonesMd: e.target.value })
                        }
                        placeholder="暂无前卷里程碑（跨卷归档后自动浓缩生成，也可手写补充）"
                      />
                    ) : milestoneBlocksNewestFirst.length === 0 ? (
                      <p style={{ fontSize: 13, color: 'var(--ink-muted)', marginTop: 8 }}>
                        暂无前卷里程碑
                      </p>
                    ) : (
                      <>
                        {visibleMilestones.map((block, idx) => (
                          <div key={`${idx}_${block.slice(0, 12)}`} className="codex-item">
                            <div
                              style={{
                                fontSize: 13,
                                lineHeight: 1.75,
                                whiteSpace: 'pre-wrap',
                              }}
                            >
                              {block}
                            </div>
                          </div>
                        ))}

                        {milestoneBlocksNewestFirst.length > FOLD_LIMIT && (
                          <button
                            type="button"
                            className="ghost-btn bordered"
                            style={{ width: '100%', justifyContent: 'center', marginTop: 4 }}
                            onClick={() => setMilestonesExpanded((v) => !v)}
                          >
                            {milestonesExpanded ? (
                              <>
                                <ChevronUp size={14} /> 收起至最近 {FOLD_LIMIT} 条
                              </>
                            ) : (
                              <>
                                <ChevronDown size={14} /> 展开更早里程碑（余 {milestoneBlocksNewestFirst.length - FOLD_LIMIT} 条）
                              </>
                            )}
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>
              )}

              {tab === 'whisper' && (
                <div>
                  <div className="notebook-subhead">
                    <label className="field-label" style={{ margin: 0 }}>
                      当前幕后耳语（下章生效，无特殊情况可留空）
                    </label>
                    {workspace.whisperMd.trim() && (
                      <button
                        type="button"
                        className="subtle-btn compact"
                        onClick={markCurrentWhisperDone}
                      >
                        <CheckCircle2 size={12} /> 标记已完成
                      </button>
                    )}
                  </div>
                  <textarea
                    className="field-textarea"
                    rows={4}
                    value={workspace.whisperMd}
                    onChange={(e) => setWorkspace({ ...workspace, whisperMd: e.target.value })}
                    placeholder="当前为空。递轻纸条或换卷时会自动生成极轻提示，也可在此手写 1~2 句方向提醒。"
                  />

                  {/* Reader notes queue: newest-first, > 3 auto-fold, status toggle (NEVER delete) */}
                  <div style={{ marginTop: 22 }}>
                    <div className="notebook-subhead">
                      <label className="field-label" style={{ margin: 0 }}>
                        读者纸条记录（共 {sortedNotes.length} 条 · 最新优先，仅标记完成不删除）
                      </label>
                    </div>

                    {sortedNotes.length === 0 ? (
                      <p style={{ fontSize: 13, color: 'var(--ink-muted)', marginTop: 8 }}>
                        暂无读者轻纸条记录
                      </p>
                    ) : (
                      <>
                        {visibleNotes.map((n) => {
                          const isCompleted = n.status === 'woven';
                          return (
                            <div
                              key={n.id}
                              className={`codex-item ${isCompleted ? 'completed-item' : ''}`}
                            >
                              <div className="codex-item-top">
                                <span
                                  className={`tag-subtle ${!isCompleted ? 'accent' : ''}`}
                                >
                                  {isCompleted ? '已完成' : '待柔和融入'}
                                </span>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                  <span style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
                                    第 {n.createdAtChapter} 章递出
                                  </span>
                                  <button
                                    type="button"
                                    className="ghost-btn"
                                    style={{ padding: '2px 8px', fontSize: 11 }}
                                    onClick={() => toggleNoteCompleted(n.id)}
                                  >
                                    {isCompleted ? (
                                      <>
                                        <RotateCcw size={11} /> 恢复待融入
                                      </>
                                    ) : (
                                      <>
                                        <CheckCircle2 size={11} /> 标记完成
                                      </>
                                    )}
                                  </button>
                                </div>
                              </div>
                              {n.selectedExcerpt && (
                                <div
                                  style={{
                                    fontSize: 12,
                                    color: 'var(--ink-muted)',
                                    borderLeft: '2px solid var(--border-strong)',
                                    paddingLeft: 8,
                                    marginBottom: 6,
                                  }}
                                >
                                  「{n.selectedExcerpt}」
                                </div>
                              )}
                              <div style={{ fontSize: 13, lineHeight: 1.65 }}>{n.note}</div>
                            </div>
                          );
                        })}

                        {sortedNotes.length > FOLD_LIMIT && (
                          <button
                            type="button"
                            className="ghost-btn bordered"
                            style={{ width: '100%', justifyContent: 'center', marginTop: 4 }}
                            onClick={() => setNotesExpanded((v) => !v)}
                          >
                            {notesExpanded ? (
                              <>
                                <ChevronUp size={14} /> 收起至最近 {FOLD_LIMIT} 条
                              </>
                            ) : (
                              <>
                                <ChevronDown size={14} /> 展开更早纸条（余 {sortedNotes.length - FOLD_LIMIT} 条）
                              </>
                            )}
                          </button>
                        )}
                      </>
                    )}
                  </div>

                  {/* Completed Whisper Archive: newest-first, > 3 auto-fold, preserved forever */}
                  {sortedWhisperArchive.length > 0 && (
                    <div style={{ marginTop: 22 }}>
                      <div className="notebook-subhead">
                        <label className="field-label" style={{ margin: 0 }}>
                          已完成耳语归档（共 {sortedWhisperArchive.length} 条 · 最新优先）
                        </label>
                      </div>

                      {visibleWhisperArchive.map((entry) => (
                        <div key={entry.id} className="codex-item completed-item">
                          <div className="codex-item-top">
                            <span className="tag-subtle">已完成</span>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                              {entry.chapterNumber ? (
                                <span style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
                                  第 {entry.chapterNumber} 章节点
                                </span>
                              ) : null}
                              <button
                                type="button"
                                className="ghost-btn"
                                style={{ padding: '2px 8px', fontSize: 11 }}
                                onClick={() => reactivateArchivedWhisper(entry)}
                              >
                                <RotateCcw size={11} /> 重新启用
                              </button>
                            </div>
                          </div>
                          <div
                            style={{
                              fontSize: 13,
                              lineHeight: 1.65,
                              whiteSpace: 'pre-wrap',
                            }}
                          >
                            {entry.content}
                          </div>
                        </div>
                      ))}

                      {sortedWhisperArchive.length > FOLD_LIMIT && (
                        <button
                          type="button"
                          className="ghost-btn bordered"
                          style={{ width: '100%', justifyContent: 'center', marginTop: 4 }}
                          onClick={() => setArchiveExpanded((v) => !v)}
                        >
                          {archiveExpanded ? (
                            <>
                              <ChevronUp size={14} /> 收起至最近 {FOLD_LIMIT} 条
                            </>
                          ) : (
                            <>
                              <ChevronDown size={14} /> 展开更早已完成耳语（余 {sortedWhisperArchive.length - FOLD_LIMIT} 条）
                            </>
                          )}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        <div className="panel-footer">
          <span style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
            保存后自动作废旧预拍，绝不污染其它分支
          </span>
          <button
            type="button"
            className="accent-btn"
            style={{ padding: '8px 18px', fontSize: 13 }}
            disabled={loading || saving || !workspace}
            onClick={() => void handleSave()}
          >
            {saving ? '保存中…' : '保存手记'}
          </button>
        </div>
      </aside>
    </div>
  );
};
