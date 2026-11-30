import React, { useCallback, useEffect, useState } from 'react';
import type {
  EmpathyIntakeChoice,
  EmpathyIntakeSession,
  HarnessRuntimeConfig,
  PresentationMode,
  ProjectDetailResponse,
  StoryProject,
} from '@novel-harness/contracts';
import { MoreHorizontal, SlidersHorizontal } from 'lucide-react';
import { api, type CatalogResponse } from './api';
import { EmpathyIntakeView } from './components/EmpathyIntakeView';
import { LobbyView } from './components/LobbyView';
import { ReaderView } from './components/ReaderView';
import { StudioConsoleModal } from './components/StudioConsoleModal';

type ThemeMode = 'paper' | 'charcoal';

function readStored<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

export const App: React.FC = () => {
  const [theme, setTheme] = useState<ThemeMode>(() => readStored<ThemeMode>('sc_theme', 'paper'));
  const [fontSize, setFontSize] = useState<number>(() => readStored<number>('sc_font_size', 19));
  const [rootMode, setRootMode] = useState<boolean>(() => readStored<boolean>('sc_root_mode', false));

  const [catalog, setCatalog] = useState<CatalogResponse | null>(null);
  const [projects, setProjects] = useState<StoryProject[]>([]);
  const [activeDetail, setActiveDetail] = useState<ProjectDetailResponse | null>(null);

  // Frontstage Empathy Intake state
  const [startingIntake, setStartingIntake] = useState(false);
  const [intakeSession, setIntakeSession] = useState<EmpathyIntakeSession | null>(null);
  const [committingIntake, setCommittingIntake] = useState(false);
  const [pendingProjectDetail, setPendingProjectDetail] = useState<ProjectDetailResponse | null>(null);
  const [autoStreamFirst, setAutoStreamFirst] = useState(false);

  const [showLobbyMenu, setShowLobbyMenu] = useState(false);
  const [showConsole, setShowConsole] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const presentationMode: PresentationMode = rootMode ? 'root' : 'reader';

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    window.localStorage.setItem('sc_theme', JSON.stringify(theme));
  }, [theme]);

  useEffect(() => {
    window.localStorage.setItem('sc_font_size', JSON.stringify(fontSize));
  }, [fontSize]);

  useEffect(() => {
    window.localStorage.setItem('sc_root_mode', JSON.stringify(rootMode));
  }, [rootMode]);

  const notify = useCallback((msg: string) => {
    setToast(msg);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3200);
    return () => clearTimeout(t);
  }, [toast]);

  const refreshHome = useCallback(async () => {
    const [cat, projRes] = await Promise.all([
      api.getCatalog(),
      api.listProjects(presentationMode),
    ]);
    setCatalog(cat);
    setProjects(projRes.projects);
  }, [presentationMode]);

  useEffect(() => {
    refreshHome()
      .catch((err) => notify(err instanceof Error ? err.message : '初始化失败'))
      .finally(() => setLoading(false));
  }, [refreshHome, notify]);

  // Re-fetch active project cleanly whenever Root Mode toggles so presentation boundary stays exact
  const handleToggleRootMode = async (next: boolean) => {
    setRootMode(next);
    if (activeDetail) {
      try {
        const refreshed = await api.getProject(activeDetail.project.id, next ? 'root' : 'reader');
        setActiveDetail(refreshed);
      } catch {
        // ignore
      }
    }
    notify(next ? '已开启 Root 高级模式' : '已切回纯净阅读模式');
  };

  const openProject = async (projectId: string) => {
    try {
      const detail = await api.getProject(projectId, presentationMode);
      setActiveDetail(detail);
      setIntakeSession(null);
      setPendingProjectDetail(null);
      setAutoStreamFirst(detail.chapters.length === 0);
    } catch (err) {
      notify(err instanceof Error ? err.message : '打开书卷失败');
    }
  };

  const deleteProject = async (projectId: string) => {
    try {
      await api.deleteProject(projectId);
      setProjects((prev) => prev.filter((p) => p.id !== projectId));
      notify('已移出书架');
    } catch (err) {
      notify(err instanceof Error ? err.message : '移除失败');
    }
  };

  const handleStartInspiration = async (query: string) => {
    setStartingIntake(true);
    try {
      const res = await api.startIntake(query);
      setIntakeSession(res.session);
      setPendingProjectDetail(null);
    } catch (err) {
      notify(err instanceof Error ? err.message : '共鸣采风启动失败');
    } finally {
      setStartingIntake(false);
    }
  };

  const handleCommitIntake = async (choices: EmpathyIntakeChoice[], skipAll: boolean) => {
    if (!intakeSession || committingIntake) return;
    setCommittingIntake(true);
    try {
      const res = await api.commitIntake({
        sessionId: intakeSession.id,
        queryFallback: intakeSession.sourceQuery,
        choices,
        skipAll,
      });
      setPendingProjectDetail(res.detail);
      void refreshHome();
    } catch (err) {
      notify(err instanceof Error ? err.message : '扉页建书失败');
    } finally {
      setCommittingIntake(false);
    }
  };

  const handleEnterFirstPage = () => {
    if (!pendingProjectDetail) return;
    setActiveDetail(pendingProjectDetail);
    setIntakeSession(null);
    setPendingProjectDetail(null);
    setAutoStreamFirst(true);
  };

  const handleConfigUpdated = (next: HarnessRuntimeConfig) => {
    setCatalog((prev) => (prev ? { ...prev, runtimeConfig: next } : prev));
  };

  if (loading || !catalog) {
    return (
      <div
        style={{
          minHeight: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 10,
          color: 'var(--ink-muted)',
          fontSize: 14,
        }}
      >
        <span className="spinner-ring" /> 正在步入私享书房…
      </div>
    );
  }

  const inReader = Boolean(activeDetail);
  const inIntake = !inReader && Boolean(intakeSession);

  return (
    <div onClick={() => showLobbyMenu && setShowLobbyMenu(false)}>
      {toast && <div className="toast-quiet">{toast}</div>}

      {/* Minimal Header for Lobby & Intake only (Reader has its own ultra-quiet sticky bar) */}
      {!inReader && (
        <header className="minimal-header">
          <button
            type="button"
            className="minimal-brand"
            onClick={() => {
              setIntakeSession(null);
              setPendingProjectDetail(null);
              setActiveDetail(null);
              void refreshHome();
            }}
          >
            <span className="minimal-brand-title">StoryCrew</span>
            <span className="minimal-brand-sub">私享书房</span>
          </button>

          <div className="header-actions" onClick={(e) => e.stopPropagation()}>
            {/* Engine console button is strictly hidden in Default Reader Mode */}
            {rootMode && (
              <button
                type="button"
                className="ghost-btn bordered"
                onClick={() => setShowConsole(true)}
              >
                <SlidersHorizontal size={14} /> 引擎
              </button>
            )}

            <button
              type="button"
              className="ghost-btn"
              aria-label="书房设置"
              onClick={() => setShowLobbyMenu((v) => !v)}
            >
              <MoreHorizontal size={17} />
            </button>

            {showLobbyMenu && (
              <div className="settings-popover">
                <div className="settings-row">
                  <span>纸色</span>
                  <div className="segmented">
                    <button
                      type="button"
                      className={theme === 'paper' ? 'on' : ''}
                      onClick={() => setTheme('paper')}
                    >
                      宣纸
                    </button>
                    <button
                      type="button"
                      className={theme === 'charcoal' ? 'on' : ''}
                      onClick={() => setTheme('charcoal')}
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
                        onClick={() => setFontSize(opt.size)}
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
                      解锁作者手记、模型引擎与角色心声
                    </div>
                  </div>
                  <button
                    type="button"
                    className={`switch-pill ${rootMode ? 'on' : ''}`}
                    aria-label="切换 Root 高级模式"
                    onClick={() => void handleToggleRootMode(!rootMode)}
                  >
                    <span className="switch-knob" />
                  </button>
                </div>
              </div>
            )}
          </div>
        </header>
      )}

      {!inReader && !inIntake && (
        <LobbyView
          projects={projects}
          starting={startingIntake}
          onStartInspiration={(q) => void handleStartInspiration(q)}
          onOpenProject={(id) => void openProject(id)}
          onDeleteProject={(id) => void deleteProject(id)}
        />
      )}

      {inIntake && intakeSession && (
        <EmpathyIntakeView
          session={intakeSession}
          committing={committingIntake}
          prelude={
            pendingProjectDetail
              ? {
                  bookTitle: pendingProjectDetail.project.title,
                  epigraph:
                    pendingProjectDetail.project.epigraph ||
                    pendingProjectDetail.project.prelude?.evocativeQuote ||
                    '',
                }
              : null
          }
          onCancel={() => {
            setIntakeSession(null);
            setPendingProjectDetail(null);
          }}
          onCommit={(choices, skipAll) => void handleCommitIntake(choices, skipAll)}
          onEnterFirstPage={handleEnterFirstPage}
        />
      )}

      {inReader && activeDetail && (
        <ReaderView
          detail={activeDetail}
          rootMode={rootMode}
          theme={theme}
          fontSize={fontSize}
          autoStreamFirstChapter={autoStreamFirst}
          onFirstChapterStreamHandled={() => setAutoStreamFirst(false)}
          onBackLobby={() => {
            setActiveDetail(null);
            void refreshHome();
          }}
          onUpdated={(next) => setActiveDetail(next)}
          onToggleTheme={setTheme}
          onChangeFontSize={setFontSize}
          onToggleRootMode={(next) => void handleToggleRootMode(next)}
          onOpenEngineConsole={() => setShowConsole(true)}
          onNotify={notify}
        />
      )}

      {rootMode && showConsole && (
        <StudioConsoleModal
          config={catalog.runtimeConfig}
          plugins={catalog.plugins}
          roleLabels={catalog.roleLabels}
          activeDetail={activeDetail}
          onClose={() => setShowConsole(false)}
          onConfigUpdated={handleConfigUpdated}
          onNotify={notify}
        />
      )}
    </div>
  );
};
