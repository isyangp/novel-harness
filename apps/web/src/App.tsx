import React, { useCallback, useEffect, useRef, useState } from 'react';
import type {
  CuratedPickItem,
  EmpathyIntakeChoice,
  EmpathyIntakeSession,
  HarnessRuntimeConfig,
  PresentationMode,
  ProjectDetailResponse,
  StoryProject,
} from '@novel-harness/contracts';
import { Menu } from 'lucide-react';
import { api, type CatalogResponse } from './api';
import { IntakeFlowController } from './intakeFlowController';
import { EmpathyIntakeView } from './components/EmpathyIntakeView';
import { LobbyView } from './components/LobbyView';
import { ReaderView } from './components/ReaderView';
import { StudioConsoleModal } from './components/StudioConsoleModal';
import { StudySidebar } from './components/StudySidebar';
import {
  DEFAULT_READER_PREFS,
  loadReaderPreferences,
  saveReaderPreferences,
  type ReaderPreferences,
} from './readerPrefs';

function readStored<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function triggerTextDownload(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const App: React.FC = () => {
  const [readerPrefs, setReaderPrefs] = useState<ReaderPreferences>(() => loadReaderPreferences());
  // Advanced mode defaults OFF; toggled via two-click confirmation in sidebar
  const [rootMode, setRootMode] = useState<boolean>(() => readStored<boolean>('sc_root_mode', false));

  const [catalog, setCatalog] = useState<CatalogResponse | null>(null);
  const [curatedPicks, setCuratedPicks] = useState<CuratedPickItem[]>([]);
  const [projects, setProjects] = useState<StoryProject[]>([]);
  const [activeDetail, setActiveDetail] = useState<ProjectDetailResponse | null>(null);

  // Frontstage Formal Multi-Round Empathy Intake state
  const [startingIntake, setStartingIntake] = useState(false);
  const [advancingIntake, setAdvancingIntake] = useState(false);
  const [intakeSession, setIntakeSession] = useState<EmpathyIntakeSession | null>(null);
  const [committingIntake, setCommittingIntake] = useState(false);
  const [pendingProjectDetail, setPendingProjectDetail] = useState<ProjectDetailResponse | null>(null);
  const [autoStreamFirst, setAutoStreamFirst] = useState(false);

  const [showSidebar, setShowSidebar] = useState(false);
  const [consoleMode, setConsoleMode] = useState<'models' | 'advanced' | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const presentationMode: PresentationMode = rootMode ? 'root' : 'reader';

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', readerPrefs.theme);
    saveReaderPreferences(readerPrefs);
  }, [readerPrefs]);

  useEffect(() => {
    try {
      window.localStorage.setItem('sc_root_mode', JSON.stringify(rootMode));
    } catch {
      // ignore storage errors
    }
    if (!rootMode && consoleMode === 'advanced') {
      setConsoleMode(null);
    }
  }, [rootMode, consoleMode]);

  const notify = useCallback((msg: string) => {
    setToast(msg);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3200);
    return () => clearTimeout(t);
  }, [toast]);

  const refreshHome = useCallback(async () => {
    const [cat, projRes, curatedRes] = await Promise.all([
      api.getCatalog(),
      api.listProjects(presentationMode),
      api.getCuratedPicks(),
    ]);
    setCatalog(cat);
    setProjects(projRes.projects);
    setCuratedPicks(curatedRes.picks);
  }, [presentationMode]);

  useEffect(() => {
    refreshHome()
      .catch((err) => notify(err instanceof Error ? err.message : '初始化失败'))
      .finally(() => setLoading(false));
  }, [refreshHome, notify]);

  const handleChangeReaderPrefs = useCallback((patch: Partial<ReaderPreferences>) => {
    setReaderPrefs((prev) => ({ ...prev, ...patch }));
  }, []);

  const handleResetReaderPrefs = useCallback(() => {
    setReaderPrefs(DEFAULT_READER_PREFS);
    notify('已恢复默认阅读设置');
  }, [notify]);

  // Re-fetch active project cleanly whenever Advanced Mode toggles so presentation boundary stays exact
  const handleToggleRootMode = async (next: boolean) => {
    setRootMode(next);
    if (!next && consoleMode === 'advanced') {
      setConsoleMode(null);
    }
    if (activeDetail) {
      try {
        const refreshed = await api.getProject(activeDetail.project.id, next ? 'root' : 'reader');
        setActiveDetail(refreshed);
      } catch {
        // ignore
      }
    }
    notify(next ? '已开启高级模式' : '已关闭高级模式');
  };

  const openProject = async (projectId: string) => {
    try {
      const detail = await api.getProject(projectId, presentationMode);
      intakeControllerRef.current?.reset();
      setActiveDetail(detail);
      setAutoStreamFirst(detail.chapters.length === 0);
    } catch (err) {
      notify(err instanceof Error ? err.message : '打开书卷失败');
    }
  };

  const deleteProject = async (projectId: string) => {
    try {
      const res = await api.deleteProject(projectId);
      setProjects((prev) => prev.filter((p) => p.id !== projectId));
      if (res.curatedPicks) {
        setCuratedPicks(res.curatedPicks);
      }
      notify('已移出书架');
    } catch (err) {
      notify(err instanceof Error ? err.message : '移除失败');
    }
  };

  const handleBatchDeleteProjects = async (projectIds: string[]) => {
    try {
      const res = await api.batchDeleteProjects(projectIds);
      const removedSet = new Set(res.deletedIds);
      setProjects((prev) => prev.filter((p) => !removedSet.has(p.id)));
      setCuratedPicks(res.curatedPicks);
      notify(`已将 ${res.deletedIds.length} 本书卷移出书架`);
    } catch (err) {
      notify(err instanceof Error ? err.message : '批量移除失败');
    }
  };

  const handleDownloadProjectTxt = (project: StoryProject) => {
    const url = api.getExportTxtUrl(project.id, project.activeBranchId);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${project.title}.txt`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    notify(`正在下载《${project.title}》全文 (.txt)`);
  };

  const handleBatchDownloadTxt = async (projectIds: string[]) => {
    try {
      const res = await api.batchExportProjects(projectIds);
      if (res.files.length === 1) {
        triggerTextDownload(res.files[0].filename, res.files[0].content);
        notify(`已下载《${res.files[0].filename}》`);
        return;
      }
      const combined = res.files
        .map((f) => `${'='.repeat(48)}\n${f.content.trim()}\n`)
        .join('\n\n');
      triggerTextDownload(`StoryCrew_合集_${res.files.length}本.txt`, combined);
      notify(`已打包下载 ${res.files.length} 本书卷全文 (.txt)`);
    } catch (err) {
      notify(err instanceof Error ? err.message : '下载全文失败');
    }
  };

  const handleAddCuratedProjects = async (projectIds: string[]) => {
    try {
      const res = await api.addCuratedProjects(projectIds);
      setCuratedPicks(res.picks);
      notify(
        projectIds.length === 1
          ? '已加入「今日拾遗」并排在前面'
          : `已将 ${projectIds.length} 本书卷加入「今日拾遗」`,
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : '加入今日拾遗失败');
    }
  };

  const handleRemoveCuratedPick = async (pickIdOrProjectId: string) => {
    try {
      const res = await api.removeCuratedPick(pickIdOrProjectId);
      setCuratedPicks(res.picks);
      notify('已移出「今日拾遗」');
    } catch (err) {
      notify(err instanceof Error ? err.message : '移出今日拾遗失败');
    }
  };

  const refreshHomeRef = useRef<() => Promise<void>>(refreshHome);
  refreshHomeRef.current = refreshHome;

  const intakeControllerRef = useRef<IntakeFlowController | null>(null);
  if (!intakeControllerRef.current) {
    intakeControllerRef.current = new IntakeFlowController({
      advanceIntake: (payload, signal) => api.advanceIntake(payload, signal),
      commitIntake: (payload, signal) => api.commitIntake(payload, signal),
      onSessionChange: (next) => setIntakeSession(next),
      onPreludeDetail: (detail) => setPendingProjectDetail(detail),
      onAdvancingChange: (v) => setAdvancingIntake(v),
      onCommittingChange: (v) => setCommittingIntake(v),
      onCommittedSuccess: () => {
        void refreshHomeRef.current();
      },
      onNotify: (msg) => setToast(msg),
    });
  }

  const handleStartInspiration = async (query: string, userExcerpt?: string) => {
    setStartingIntake(true);
    try {
      const trimmedExcerpt = userExcerpt?.trim() || undefined;
      const res = await api.startIntake(
        query,
        trimmedExcerpt ? { userExcerpt: trimmedExcerpt } : undefined,
      );
      intakeControllerRef.current?.beginSession(res.session);
    } catch (err) {
      notify(err instanceof Error ? err.message : '共鸣采风启动失败');
    } finally {
      setStartingIntake(false);
    }
  };

  const handleAdvanceIntake = async (payload: {
    choice: EmpathyIntakeChoice;
    choices: EmpathyIntakeChoice[];
    userExcerpt?: string;
  }): Promise<EmpathyIntakeSession | null> => {
    return (await intakeControllerRef.current?.advanceTurn(payload)) ?? null;
  };

  const handleCommitIntake = async (
    choices: EmpathyIntakeChoice[],
    skipAll: boolean,
    userExcerpt?: string,
  ) => {
    await intakeControllerRef.current?.commit({ choices, skipAll, userExcerpt });
  };

  const handleCancelIntake = () => {
    intakeControllerRef.current?.reset();
  };

  const handleEnterFirstPage = () => {
    if (!pendingProjectDetail) return;
    const detailToOpen = pendingProjectDetail;
    intakeControllerRef.current?.reset();
    setActiveDetail(detailToOpen);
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
    <div>
      {toast && <div className="toast-quiet">{toast}</div>}

      {/* Minimal Header for Lobby & Intake: Top-left opens Study Sidebar, Top-right strictly EMPTY! */}
      {!inReader && (
        <header className="minimal-header">
          <button
            type="button"
            className="minimal-brand"
            aria-label="打开 StoryCrew 私享书房侧边栏"
            aria-expanded={showSidebar}
            onClick={() => setShowSidebar(true)}
          >
            <Menu size={16} className="brand-menu-icon" />
            <span className="minimal-brand-title">StoryCrew</span>
            <span className="minimal-brand-sub">私享书房</span>
          </button>
        </header>
      )}

      {!inReader && !inIntake && (
        <LobbyView
          projects={projects}
          curatedPicks={curatedPicks}
          starting={startingIntake}
          onStartInspiration={(q, excerpt) => void handleStartInspiration(q, excerpt)}
          onOpenProject={(id) => void openProject(id)}
          onDeleteProject={(id) => void deleteProject(id)}
          onBatchDeleteProjects={handleBatchDeleteProjects}
          onDownloadProjectTxt={handleDownloadProjectTxt}
          onBatchDownloadTxt={handleBatchDownloadTxt}
          onAddCuratedProjects={handleAddCuratedProjects}
          onRemoveCuratedPick={handleRemoveCuratedPick}
        />
      )}

      {inIntake && intakeSession && (
        <EmpathyIntakeView
          session={intakeSession}
          advancing={advancingIntake}
          committing={committingIntake}
          prelude={
            pendingProjectDetail
              ? {
                  bookTitle: pendingProjectDetail.project.title,
                  epigraph:
                    pendingProjectDetail.project.epigraph ||
                    pendingProjectDetail.project.prelude?.evocativeQuote ||
                    '',
                  referenceSources:
                    pendingProjectDetail.project.prelude?.referenceSources ??
                    intakeSession.referenceSources,
                }
              : null
          }
          onCancel={handleCancelIntake}
          onAdvanceTurn={handleAdvanceIntake}
          onCommit={(choices, skipAll, userExcerpt) =>
            void handleCommitIntake(choices, skipAll, userExcerpt)
          }
          onEnterFirstPage={handleEnterFirstPage}
        />
      )}

      {inReader && activeDetail && (
        <ReaderView
          detail={activeDetail}
          rootMode={rootMode}
          readerPrefs={readerPrefs}
          autoStreamFirstChapter={autoStreamFirst}
          onFirstChapterStreamHandled={() => setAutoStreamFirst(false)}
          onBackLobby={() => {
            setActiveDetail(null);
            void refreshHome();
          }}
          onUpdated={(next) => setActiveDetail(next)}
          onChangeReaderPrefs={handleChangeReaderPrefs}
          onResetReaderPrefs={handleResetReaderPrefs}
          onNotify={notify}
        />
      )}

      <StudySidebar
        open={!inReader && showSidebar}
        inIntake={inIntake}
        rootMode={rootMode}
        runtimeConfig={catalog.runtimeConfig}
        onClose={() => setShowSidebar(false)}
        onReturnLobby={() => {
          intakeControllerRef.current?.reset();
          setActiveDetail(null);
          void refreshHome();
        }}
        onOpenModelAccess={() => setConsoleMode('models')}
        onOpenAdvancedEngine={() => setConsoleMode('advanced')}
        onToggleRootMode={(next) => void handleToggleRootMode(next)}
      />

      {consoleMode && (consoleMode === 'models' || rootMode) && (
        <StudioConsoleModal
          mode={consoleMode}
          config={catalog.runtimeConfig}
          plugins={catalog.plugins}
          roleLabels={catalog.roleLabels}
          activeDetail={activeDetail}
          onClose={() => setConsoleMode(null)}
          onConfigUpdated={handleConfigUpdated}
          onNotify={notify}
        />
      )}
    </div>
  );
};
