import React, { useCallback, useEffect, useState } from 'react';
import type {
  HarnessRuntimeConfig,
  ProjectDetailResponse,
  StoryProject,
} from '@novel-harness/contracts';
import { Clapperboard, Cpu } from 'lucide-react';
import { api, type CatalogResponse } from './api';
import { LobbyView } from './components/LobbyView';
import { PilotView } from './components/PilotView';
import { ReaderView } from './components/ReaderView';
import { StudioConsoleModal } from './components/StudioConsoleModal';

export const App: React.FC = () => {
  const [catalog, setCatalog] = useState<CatalogResponse | null>(null);
  const [projects, setProjects] = useState<StoryProject[]>([]);
  const [activeDetail, setActiveDetail] = useState<ProjectDetailResponse | null>(null);
  const [showConsole, setShowConsole] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const notify = useCallback((msg: string) => {
    setToast(msg);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3800);
    return () => clearTimeout(t);
  }, [toast]);

  const refreshHome = useCallback(async () => {
    const [cat, projRes] = await Promise.all([api.getCatalog(), api.listProjects()]);
    setCatalog(cat);
    setProjects(projRes.projects);
  }, []);

  useEffect(() => {
    refreshHome()
      .catch((err) => notify(err instanceof Error ? err.message : '加载初始化数据失败'))
      .finally(() => setLoading(false));
  }, [refreshHome, notify]);

  const openProject = async (projectId: string) => {
    try {
      const detail = await api.getProject(projectId);
      setActiveDetail(detail);
      const projRes = await api.listProjects();
      setProjects(projRes.projects);
    } catch (err) {
      notify(err instanceof Error ? err.message : '打开剧场失败');
    }
  };

  const deleteProject = async (projectId: string) => {
    try {
      await api.deleteProject(projectId);
      setProjects((prev) => prev.filter((p) => p.id !== projectId));
      notify('已移出书架');
    } catch (err) {
      notify(err instanceof Error ? err.message : '删除失败');
    }
  };

  const handleConfigUpdated = (next: HarnessRuntimeConfig) => {
    setCatalog((prev) => (prev ? { ...prev, runtimeConfig: next } : prev));
  };

  if (loading || !catalog) {
    return (
      <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10 }}>
        <span className="spinner" /> 正在启动 StoryCrew · Novel Harness 影视城引擎...
      </div>
    );
  }

  const activeMode = catalog.runtimeConfig.activeMode;
  const activeRoute = catalog.runtimeConfig.roleRoutes.prose_renderer;
  const engineLabel =
    activeMode === 'standin'
      ? '横店走位替身引擎'
      : activeMode === 'dsh_sdk'
        ? `DeepSeek Harness SDK (${activeRoute?.model || 'dsh'})`
        : `实时模型 · ${activeRoute?.model || 'API'}`;

  const isReaderScreen = Boolean(
    activeDetail && activeDetail.project.selectedPilot && activeDetail.chapters.length > 0,
  );

  return (
    <>
      {toast && <div className="toast-banner">{toast}</div>}

      {/* Hide main lobby topbar during pure immersive reading */}
      {!isReaderScreen && (
        <header className="topbar">
          <div
            className="brand"
            onClick={() => {
              setActiveDetail(null);
              void refreshHome();
            }}
          >
            <div className="brand-mark">
              <Clapperboard size={18} />
            </div>
            <div>
              <span className="brand-title">StoryCrew · 私享剧场</span>
              <span className="brand-sub">Powered by Novel Harness × DeepSeek Cordis</span>
            </div>
          </div>

          <div className="topbar-actions">
            <button
              className="pill-btn"
              onClick={() => setShowConsole(true)}
              title="点击随时热切换大模型 / DeepSeek Harness (dsh) 后端或查看 Cordis 插件"
            >
              <span className={`engine-dot ${activeMode === 'standin' ? 'standin' : ''}`} />
              <Cpu size={14} />
              <span>{engineLabel}</span>
            </button>
          </div>
        </header>
      )}

      {!activeDetail && (
        <LobbyView
          hooks={catalog.hooks}
          presets={catalog.presets}
          projects={projects}
          onOpenProject={(id) => void openProject(id)}
          onProjectCreated={(id) => void openProject(id)}
          onDeleteProject={(id) => void deleteProject(id)}
          onNotify={notify}
        />
      )}

      {activeDetail && !isReaderScreen && (
        <PilotView
          detail={activeDetail}
          onBackLobby={() => {
            setActiveDetail(null);
            void refreshHome();
          }}
          onUpdated={(next) => setActiveDetail(next)}
          onNotify={notify}
        />
      )}

      {activeDetail && isReaderScreen && (
        <ReaderView
          detail={activeDetail}
          presets={catalog.presets}
          onBackLobby={() => {
            setActiveDetail(null);
            void refreshHome();
          }}
          onUpdated={(next) => setActiveDetail(next)}
          onOpenStudioConsole={() => setShowConsole(true)}
          onNotify={notify}
        />
      )}

      {showConsole && (
        <StudioConsoleModal
          config={catalog.runtimeConfig}
          plugins={catalog.plugins}
          roleLabels={catalog.roleLabels}
          onClose={() => setShowConsole(false)}
          onConfigUpdated={handleConfigUpdated}
          onNotify={notify}
        />
      )}
    </>
  );
};
