import React, { useEffect, useMemo, useState } from 'react';
import type { CuratedPickItem, StoryProject } from '@novel-harness/contracts';
import {
  ArrowRight,
  BookmarkCheck,
  BookmarkPlus,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  Download,
  MoreHorizontal,
  Square,
  Trash2,
  X,
} from 'lucide-react';

interface Props {
  projects: StoryProject[];
  curatedPicks: CuratedPickItem[];
  starting: boolean;
  onStartInspiration: (query: string, userExcerpt?: string) => void;
  onOpenProject: (projectId: string) => void;
  onDeleteProject: (projectId: string) => void;
  onBatchDeleteProjects: (projectIds: string[]) => Promise<void>;
  onDownloadProjectTxt: (project: StoryProject) => void;
  onBatchDownloadTxt: (projectIds: string[]) => Promise<void>;
  onAddCuratedProjects: (projectIds: string[]) => Promise<void>;
  onRemoveCuratedPick: (pickIdOrProjectId: string) => Promise<void>;
}

const CURATED_FOLD_LIMIT = 6;
const SHELF_FOLD_LIMIT = 6;

export const LobbyView: React.FC<Props> = ({
  projects,
  curatedPicks,
  starting,
  onStartInspiration,
  onOpenProject,
  onDeleteProject,
  onBatchDeleteProjects,
  onDownloadProjectTxt,
  onBatchDownloadTxt,
  onAddCuratedProjects,
  onRemoveCuratedPick,
}) => {
  const [query, setQuery] = useState('');
  const [showExcerptBox, setShowExcerptBox] = useState(false);
  const [userExcerpt, setUserExcerpt] = useState('');
  const [curatedExpanded, setCuratedExpanded] = useState(false);
  const [shelfExpanded, setShelfExpanded] = useState(false);
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);

  // Multi-select batch mode for private shelf
  const [multiSelect, setMultiSelect] = useState(false);
  const [selection, setSelectedIds] = useState<string[]>([]);
  const [batchBusy, setBatchBusy] = useState(false);

  const curatedProjectIdSet = useMemo(() => {
    const set = new Set<string>();
    for (const item of curatedPicks) {
      if (item.kind === 'project' && item.projectId) {
        set.add(item.projectId);
      }
    }
    return set;
  }, [curatedPicks]);

  useEffect(() => {
    if (!openMenuId) return;
    const onDocClick = () => setOpenMenuId(null);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMenuId(null);
    };
    window.addEventListener('click', onDocClick);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('click', onDocClick);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [openMenuId]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = query.trim();
    if (!trimmed || starting) return;
    const trimmedExcerpt = userExcerpt.trim();
    onStartInspiration(trimmed, trimmedExcerpt || undefined);
  };

  const visibleCurated = curatedExpanded
    ? curatedPicks
    : curatedPicks.slice(0, CURATED_FOLD_LIMIT);
  const hasMoreCurated = curatedPicks.length > CURATED_FOLD_LIMIT;

  const visibleProjects = useMemo(
    () => shelfExpanded ? projects : projects.slice(0, SHELF_FOLD_LIMIT),
    [projects, shelfExpanded],
  );
  const hasMoreProjects = projects.length > SHELF_FOLD_LIMIT;
  const visibleIds = useMemo(() => new Set(visibleProjects.map((project) => project.id)), [visibleProjects]);
  const selectedIds = multiSelect ? selection.filter((id) => visibleIds.has(id)) : [];

  useEffect(() => {
    setSelectedIds((previous) => {
      const visible = multiSelect ? previous.filter((id) => visibleIds.has(id)) : [];
      return visible.length === previous.length ? previous : visible;
    });
  }, [multiSelect, visibleIds]);

  const toggleSelect = (projectId: string) => {
    setSelectedIds((prev) =>
      prev.includes(projectId) ? prev.filter((id) => id !== projectId) : [...prev, projectId],
    );
  };

  const allVisibleSelected =
    visibleProjects.length > 0 && visibleProjects.every((p) => selectedIds.includes(p.id));

  const handleToggleSelectAllVisible = () => {
    if (allVisibleSelected) {
      const visibleSet = new Set(visibleProjects.map((p) => p.id));
      setSelectedIds((prev) => prev.filter((id) => !visibleSet.has(id)));
    } else {
      setSelectedIds((prev) => {
        const merged = new Set(prev);
        for (const p of visibleProjects) merged.add(p.id);
        return Array.from(merged);
      });
    }
  };

  const runBatch = async (fn: () => Promise<void>, exitAfter = false) => {
    if (selectedIds.length === 0 || batchBusy) return;
    setBatchBusy(true);
    try {
      await fn();
      if (exitAfter) {
        setSelectedIds([]);
        setMultiSelect(false);
      }
    } finally {
      setBatchBusy(false);
    }
  };

  return (
    <main className="lobby-wrap">
      <section className="lobby-hero">
        <h1 className="lobby-headline">想翻开一本怎样的故事？</h1>
        <p className="lobby-sub">输入一部念念不忘的作品、一位作者、一个角色，或一句停在心里的画面</p>

        <form className="give-anything-box" onSubmit={handleSubmit}>
          <input
            className="give-anything-input"
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="例如：逆天邪神、隐杀、愤怒的香蕉，或“落雪夜里一间旧药铺”…"
            disabled={starting}
          />
          <button
            className="accent-btn"
            type="submit"
            disabled={!query.trim() || starting}
          >
            {starting ? <span className="spinner-ring" /> : <>开启 <ArrowRight size={14} /></>}
          </button>
        </form>

        <div className="lobby-excerpt-toggle-row">
          <button
            type="button"
            className={`ghost-btn ${showExcerptBox || userExcerpt.trim() ? 'active' : ''}`}
            disabled={starting}
            onClick={() => setShowExcerptBox((v) => !v)}
          >
            {userExcerpt.trim()
              ? `已附参考原文（${userExcerpt.trim().length} 字）`
              : showExcerptBox
                ? '收起参考原文'
                : '+ 贴几段你喜欢的原文（可选）'}
          </button>
        </div>

        {showExcerptBox && (
          <div className="lobby-excerpt-panel">
            <textarea
              className="field-textarea"
              rows={4}
              value={userExcerpt}
              onChange={(e) => setUserExcerpt(e.target.value)}
              disabled={starting}
              placeholder="可粘贴一段你喜欢的文风、节奏或对话原文（仅用于语感与节奏校准，严禁复刻原著人名与桥段）…"
            />
            <div className="lobby-excerpt-meta">
              <span>仅用于本次采风与开书语感参考，来源将透明标注为「用户自贴参考原文」</span>
              {userExcerpt.trim() && (
                <button
                  type="button"
                  className="ghost-btn"
                  style={{ padding: '2px 8px', fontSize: 12 }}
                  onClick={() => setUserExcerpt('')}
                >
                  清空
                </button>
              )}
            </div>
          </div>
        )}
      </section>

      {curatedPicks.length > 0 && (
        <section className="lobby-section">
          <div className="section-head-row">
            <h2 className="section-label" style={{ margin: 0 }}>
              今日拾遗
              {curatedPicks.length > 0 && (
                <span className="section-count">（{curatedPicks.length}）</span>
              )}
            </h2>
          </div>

          <div className="poster-grid">
            {visibleCurated.map((pick) => {
              const isUserProject = pick.kind === 'project' && Boolean(pick.projectId);
              return (
                <div key={pick.id} className={`poster-card-shell ${isUserProject ? 'user-pick' : ''}`}>
                  <button
                    type="button"
                    className="poster-card"
                    disabled={starting}
                    onClick={() => {
                      if (isUserProject && pick.projectId) {
                        onOpenProject(pick.projectId);
                      } else if (pick.query) {
                        onStartInspiration(pick.query);
                      }
                    }}
                  >
                    <div>
                      <div className="poster-kicker-row">
                        <span className="poster-kicker">{pick.kicker}</span>
                        {isUserProject && <span className="tag-subtle accent">已收入</span>}
                      </div>
                      <h3 className="poster-title">《{pick.title}》</h3>
                    </div>

                    <div>
                      <p className="poster-line">{pick.line}</p>
                      {(pick.creatorModel || (pick.inspirationKeywords && pick.inspirationKeywords.length > 0)) && (
                        <div className="poster-meta">
                          {pick.inspirationKeywords && pick.inspirationKeywords.length > 0 && (
                            <span title={pick.inspirationKeywords.join(' · ')}>
                              {pick.inspirationKeywords.slice(0, 3).join(' · ')}
                            </span>
                          )}
                          {pick.creatorModel && <span>创作者：{pick.creatorModel}</span>}
                        </div>
                      )}
                    </div>
                  </button>

                  <button
                    type="button"
                    className="poster-remove-btn"
                    title="移出今日拾遗"
                    aria-label={`将《${pick.title}》移出今日拾遗`}
                    onClick={(e) => {
                      e.stopPropagation();
                      void onRemoveCuratedPick(pick.id);
                    }}
                  >
                    <X size={13} />
                  </button>
                </div>
              );
            })}
          </div>

          {hasMoreCurated && (
            <div className="fold-bar">
              <button
                type="button"
                className="ghost-btn bordered"
                onClick={() => setCuratedExpanded((v) => !v)}
              >
                {curatedExpanded ? (
                  <>
                    <ChevronUp size={14} /> 收起至前 {CURATED_FOLD_LIMIT} 项
                  </>
                ) : (
                  <>
                    <ChevronDown size={14} /> 展开全部拾遗（余 {curatedPicks.length - CURATED_FOLD_LIMIT} 项）
                  </>
                )}
              </button>
            </div>
          )}
        </section>
      )}

      {projects.length > 0 && (
        <section className="lobby-section">
          <div className="section-head-row">
            <h2 className="section-label" style={{ margin: 0 }}>
              私享书架
              <span className="section-count">（共 {projects.length} 本）</span>
            </h2>

            <button
              type="button"
              className={`ghost-btn bordered ${multiSelect ? 'active' : ''}`}
              onClick={() => {
                setMultiSelect(!multiSelect);
                setOpenMenuId(null);
              }}
            >
              {multiSelect ? '退出多选' : '多选管理'}
            </button>
          </div>

          {multiSelect && (
            <div className="batch-bar" role="region" aria-label="书架批量操作">
              <div className="batch-bar-left">
                <button
                  type="button"
                  className="ghost-btn"
                  onClick={handleToggleSelectAllVisible}
                >
                  {allVisibleSelected ? <CheckSquare size={14} /> : <Square size={14} />}
                  {allVisibleSelected ? '取消全选' : '全选当前'}
                </button>
                <span className="batch-count">已选 {selectedIds.length} 本</span>
              </div>

              <div className="batch-bar-actions">
                <button
                  type="button"
                  className="subtle-btn compact"
                  disabled={selectedIds.length === 0 || batchBusy}
                  onClick={() => void runBatch(() => onBatchDownloadTxt(selectedIds))}
                >
                  <Download size={13} /> 下载全文 (.txt)
                </button>
                <button
                  type="button"
                  className="subtle-btn compact"
                  disabled={selectedIds.length === 0 || batchBusy}
                  onClick={() => void runBatch(() => onAddCuratedProjects(selectedIds), true)}
                >
                  <BookmarkPlus size={13} /> 加入拾遗
                </button>
                <button
                  type="button"
                  className="subtle-btn compact danger"
                  disabled={selectedIds.length === 0 || batchBusy}
                  onClick={() => {
                    if (window.confirm(`确定将这 ${selectedIds.length} 本书移出书架？`)) {
                      void runBatch(() => onBatchDeleteProjects(selectedIds), true);
                    }
                  }}
                >
                  <Trash2 size={13} /> 移出书架
                </button>
              </div>
            </div>
          )}

          <div className="shelf-list">
            {visibleProjects.map((proj) => {
              const isSelected = selectedIds.includes(proj.id);
              const isCurated = curatedProjectIdSet.has(proj.id);
              const keywords = proj.inspirationKeywords?.filter(Boolean) ?? [];
              const legacyStage = !keywords.length ? proj.customization?.worldStage?.trim() : '';

              return (
                <div
                  key={proj.id}
                  className={`shelf-row ${isSelected ? 'selected' : ''}`}
                >
                  {multiSelect && (
                    <button
                      type="button"
                      className="shelf-checkbox"
                      role="checkbox"
                      aria-checked={isSelected}
                      aria-label={`选择《${proj.title}》`}
                      onClick={() => toggleSelect(proj.id)}
                    >
                      {isSelected ? <CheckSquare size={17} /> : <Square size={17} />}
                    </button>
                  )}

                  <button
                    type="button"
                    className="shelf-main"
                    onClick={() => {
                      if (multiSelect) {
                        toggleSelect(proj.id);
                      } else {
                        onOpenProject(proj.id);
                      }
                    }}
                  >
                    <div className="shelf-title-line">
                      <span className="shelf-title">{proj.title}</span>
                      {typeof proj.chapterCount === 'number' && proj.chapterCount > 0 && (
                        <span className="tag-subtle">{proj.chapterCount} 章</span>
                      )}
                      {isCurated && <span className="tag-subtle accent">今日拾遗</span>}
                    </div>

                    <p className="shelf-epigraph">{proj.epigraph || proj.logline || '继续阅读'}</p>

                    <div className="shelf-meta-line">
                      <span className="shelf-meta-item">
                        <span className="shelf-meta-label">灵感词</span>
                        {keywords.length > 0 ? (
                          <span className="shelf-keyword-list">
                            {keywords.map((kw) => (
                              <span key={kw} className="keyword-chip">
                                {kw}
                              </span>
                            ))}
                          </span>
                        ) : legacyStage ? (
                          <span className="shelf-meta-muted">{legacyStage}（旧卷）</span>
                        ) : (
                          <span className="shelf-meta-muted">未记录</span>
                        )}
                      </span>

                      <span className="shelf-meta-item">
                        <span className="shelf-meta-label">创作者</span>
                        <span className={proj.creatorModel ? 'shelf-model-name' : 'shelf-meta-muted'}>
                          {proj.creatorModel || '未记录'}
                        </span>
                      </span>
                    </div>
                  </button>

                  {!multiSelect && (
                    <div
                      className="shelf-row-actions"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        className="ghost-btn"
                        aria-label={`《${proj.title}》更多操作`}
                        aria-expanded={openMenuId === proj.id}
                        aria-haspopup="menu"
                        onClick={() =>
                          setOpenMenuId((prev) => (prev === proj.id ? null : proj.id))
                        }
                      >
                        <MoreHorizontal size={16} />
                      </button>

                      {openMenuId === proj.id && (
                        <div className="row-action-menu" role="menu">
                          <button
                            type="button"
                            role="menuitem"
                            className="row-menu-item"
                            onClick={() => {
                              setOpenMenuId(null);
                              onDownloadProjectTxt(proj);
                            }}
                          >
                            <Download size={14} /> 下载全文 (.txt)
                          </button>

                          <button
                            type="button"
                            role="menuitem"
                            className="row-menu-item"
                            onClick={() => {
                              setOpenMenuId(null);
                              if (isCurated) {
                                void onRemoveCuratedPick(proj.id);
                              } else {
                                void onAddCuratedProjects([proj.id]);
                              }
                            }}
                          >
                            {isCurated ? (
                              <>
                                <BookmarkCheck size={14} /> 移出今日拾遗
                              </>
                            ) : (
                              <>
                                <BookmarkPlus size={14} /> 加入今日拾遗
                              </>
                            )}
                          </button>

                          <div className="settings-divider" style={{ margin: '4px 0' }} />

                          <button
                            type="button"
                            role="menuitem"
                            className="row-menu-item danger"
                            onClick={() => {
                              setOpenMenuId(null);
                              if (window.confirm(`确定将《${proj.title}》移出书架？`)) {
                                onDeleteProject(proj.id);
                              }
                            }}
                          >
                            <Trash2 size={14} /> 移出书架
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {hasMoreProjects && (
            <div className="fold-bar">
              <button
                type="button"
                className="ghost-btn bordered"
                onClick={() => setShelfExpanded((v) => !v)}
              >
                {shelfExpanded ? (
                  <>
                    <ChevronUp size={14} /> 收起至最近 {SHELF_FOLD_LIMIT} 本
                  </>
                ) : (
                  <>
                    <ChevronDown size={14} /> 展开全部书卷（余 {projects.length - SHELF_FOLD_LIMIT} 本）
                  </>
                )}
              </button>
            </div>
          )}
        </section>
      )}
    </main>
  );
};
