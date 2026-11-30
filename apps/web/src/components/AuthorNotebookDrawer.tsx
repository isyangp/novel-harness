import React, { useEffect, useState } from 'react';
import type {
  CodexCategory,
  CodexEntry,
  StoryWorkspaceSnapshot,
} from '@novel-harness/contracts';
import { Plus, Trash2, X } from 'lucide-react';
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

  useEffect(() => {
    setLoading(true);
    api
      .getWorkspace(projectId, branchId)
      .then((res) => setWorkspace(res.workspace))
      .catch((err) => onNotify(err instanceof Error ? err.message : '加载手记失败'))
      .finally(() => setLoading(false));
  }, [projectId, branchId, onNotify]);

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

  const addCodexEntry = () => {
    if (!workspace) return;
    const entry: CodexEntry = {
      id: `cdx_${Date.now().toString(36)}`,
      category: 'character',
      title: '新词条',
      aliases: [],
      summary: '',
      alwaysActive: false,
      status: 'active',
      introducedChapter: workspace.recentSummaries[workspace.recentSummaries.length - 1]?.chapterNumber ?? 0,
      lastMentionedChapter: workspace.recentSummaries[workspace.recentSummaries.length - 1]?.chapterNumber ?? 0,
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

  return (
    <div className="backdrop right" onClick={onClose}>
      <aside className="drawer-panel" onClick={(e) => e.stopPropagation()}>
        <div className="panel-head">
          <div>
            <h3 className="panel-title">作者手记</h3>
            <div style={{ fontSize: 12, color: 'var(--ink-muted)', marginTop: 2 }}>
              仅 Root 模式可见 · 随章节与分支原子快照
            </div>
          </div>
          <button type="button" className="ghost-btn" onClick={onClose} aria-label="关闭手记">
            <X size={16} />
          </button>
        </div>

        <div className="panel-tabs">
          <button
            type="button"
            className={`panel-tab ${tab === 'soul' ? 'active' : ''}`}
            onClick={() => setTab('soul')}
          >
            01_soul.md
          </button>
          <button
            type="button"
            className={`panel-tab ${tab === 'codex' ? 'active' : ''}`}
            onClick={() => setTab('codex')}
          >
            02_codex ({workspace?.codex.length ?? 0})
          </button>
          <button
            type="button"
            className={`panel-tab ${tab === 'timeline' ? 'active' : ''}`}
            onClick={() => setTab('timeline')}
          >
            03_timeline
          </button>
          <button
            type="button"
            className={`panel-tab ${tab === 'whisper' ? 'active' : ''}`}
            onClick={() => setTab('whisper')}
          >
            04_whisper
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
                    书魂底色与隐式阅读语域（建议控制在 400 字以内；跨章字节恒定以吃满前缀缓存）
                  </label>
                  <textarea
                    className="field-textarea"
                    rows={12}
                    value={workspace.soulMd}
                    onChange={(e) => setWorkspace({ ...workspace, soulMd: e.target.value })}
                  />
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
                      按需唤醒：仅正文提及或紧邻词条进入上下文，未提及自动休眠
                    </span>
                    <button type="button" className="subtle-btn" onClick={addCodexEntry}>
                      <Plus size={13} /> 新增词条
                    </button>
                  </div>

                  {workspace.codex.map((entry) => (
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
                  <label className="field-label">
                    前卷里程碑（满 6 章自动触发 Codex 式卷志折叠归档）
                  </label>
                  <textarea
                    className="field-textarea"
                    rows={6}
                    value={workspace.volumeMilestonesMd}
                    onChange={(e) =>
                      setWorkspace({ ...workspace, volumeMilestonesMd: e.target.value })
                    }
                    placeholder="暂无已折叠卷志里程碑（连载满 6 章后自动浓缩生成）"
                  />

                  <div style={{ marginTop: 18 }}>
                    <label className="field-label">
                      近期章节平实摘要（{workspace.recentSummaries.length} 条）
                    </label>
                    {workspace.recentSummaries.length === 0 ? (
                      <p style={{ fontSize: 13, color: 'var(--ink-muted)' }}>暂无章节摘要</p>
                    ) : (
                      workspace.recentSummaries.map((item) => (
                        <div key={item.chapterNumber} className="codex-item">
                          <div style={{ fontSize: 12, color: 'var(--ink-muted)', marginBottom: 4 }}>
                            第 {item.chapterNumber} 章 · {item.title}
                          </div>
                          <div style={{ fontSize: 13, lineHeight: 1.7 }}>{item.summary}</div>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}

              {tab === 'whisper' && (
                <div>
                  <label className="field-label">
                    04_whisper.md 贴底轻耳语（0~4 行自然语言，无特殊情况可留空）
                  </label>
                  <textarea
                    className="field-textarea"
                    rows={5}
                    value={workspace.whisperMd}
                    onChange={(e) => setWorkspace({ ...workspace, whisperMd: e.target.value })}
                    placeholder="当前为空。递轻纸条或换卷时会自动生成极轻提示，也可在此手写 1~2 句方向提醒。"
                  />

                  {workspace.pendingReaderNotes.length > 0 && (
                    <div style={{ marginTop: 20 }}>
                      <label className="field-label">读者轻纸条引力队列</label>
                      {workspace.pendingReaderNotes.map((n) => (
                        <div key={n.id} className="codex-item">
                          <div className="codex-item-top">
                            <span
                              className={`tag-subtle ${n.status === 'active' ? 'accent' : ''}`}
                            >
                              {n.status === 'active' ? '待柔和融入' : '已自然落地'}
                            </span>
                            <span style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
                              第 {n.createdAtChapter} 章递出
                            </span>
                          </div>
                          <div style={{ fontSize: 13, lineHeight: 1.65 }}>{n.note}</div>
                        </div>
                      ))}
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
