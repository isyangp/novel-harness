import React, { useEffect, useState } from 'react';
import type { HarnessRuntimeConfig } from '@novel-harness/contracts';
import { Cpu, Home, ShieldAlert, SlidersHorizontal, X } from 'lucide-react';

interface Props {
  open: boolean;
  inIntake: boolean;
  rootMode: boolean;
  runtimeConfig: HarnessRuntimeConfig;
  onClose: () => void;
  onReturnLobby: () => void;
  onOpenModelAccess: () => void;
  onOpenAdvancedEngine: () => void;
  onToggleRootMode: (next: boolean) => void;
}

export const StudySidebar: React.FC<Props> = ({
  open,
  inIntake,
  rootMode,
  runtimeConfig,
  onClose,
  onReturnLobby,
  onOpenModelAccess,
  onOpenAdvancedEngine,
  onToggleRootMode,
}) => {
  const [armingRoot, setArmingRoot] = useState(false);

  useEffect(() => {
    if (!open) {
      setArmingRoot(false);
    }
  }, [open]);

  useEffect(() => {
    if (!armingRoot) return;
    const timer = window.setTimeout(() => setArmingRoot(false), 6000);
    return () => window.clearTimeout(timer);
  }, [armingRoot]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const writerRoute = runtimeConfig.roleRoutes.prose_renderer;
  const activeProvider = runtimeConfig.providers.find((p) => p.id === writerRoute?.providerId);
  const activeModelSummary = writerRoute?.model
    ? `${activeProvider?.name || writerRoute.providerId} · ${writerRoute.model}`
    : activeProvider?.name || '未配置';

  const handleRootSwitchClick = () => {
    if (rootMode) {
      setArmingRoot(false);
      onToggleRootMode(false);
      return;
    }
    if (!armingRoot) {
      setArmingRoot(true);
      return;
    }
    setArmingRoot(false);
    onToggleRootMode(true);
  };

  return (
    <div className="backdrop left" onClick={onClose}>
      <aside
        className="sidebar-panel"
        role="dialog"
        aria-modal="true"
        aria-label="StoryCrew 私享书房侧边栏"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="panel-head">
          <div>
            <h2 className="panel-title">StoryCrew</h2>
            <div style={{ fontSize: 11, color: 'var(--ink-muted)', letterSpacing: '0.12em', marginTop: 2 }}>
              私享书房
            </div>
          </div>
          <button type="button" className="ghost-btn" onClick={onClose} aria-label="关闭侧边栏">
            <X size={16} />
          </button>
        </div>

        <div className="sidebar-body">
          {inIntake && (
            <button
              type="button"
              className="sidebar-nav-item"
              onClick={() => {
                onReturnLobby();
                onClose();
              }}
            >
              <Home size={16} />
              <div className="sidebar-nav-text">
                <div className="sidebar-nav-title">返回私享书房</div>
                <div className="sidebar-nav-desc">回到主页与私享书架</div>
              </div>
            </button>
          )}

          <div className="sidebar-section-label">引擎与模型</div>

          {/* Model Access is decoupled from Advanced Mode: always available */}
          <button
            type="button"
            className="sidebar-nav-item"
            onClick={() => {
              onClose();
              onOpenModelAccess();
            }}
          >
            <Cpu size={16} />
            <div className="sidebar-nav-text">
              <div className="sidebar-nav-title">模型接入</div>
              <div className="sidebar-nav-desc">{activeModelSummary}</div>
            </div>
          </button>

          {/* Advanced Engine Console is ONLY available after Advanced Mode is turned on */}
          {rootMode && (
            <button
              type="button"
              className="sidebar-nav-item accent-outline"
              onClick={() => {
                onClose();
                onOpenAdvancedEngine();
              }}
            >
              <SlidersHorizontal size={16} />
              <div className="sidebar-nav-text">
                <div className="sidebar-nav-title">引擎高级设置</div>
                <div className="sidebar-nav-desc">Profile 路由、预拍开关、插件与遥测</div>
              </div>
            </button>
          )}

          <div className="settings-divider" style={{ margin: '18px 0' }} />

          <div className="sidebar-section-label">模式开关</div>

          <div className={`sidebar-root-card ${armingRoot ? 'arming' : ''}`}>
            <div className="settings-row" style={{ padding: 0 }}>
              <div>
                <div style={{ fontSize: 13, fontWeight: 500, color: 'var(--ink)' }}>
                  高级模式
                </div>
                <div style={{ fontSize: 12, color: 'var(--ink-muted)', marginTop: 3, lineHeight: 1.5 }}>
                  {rootMode
                    ? '已开启：解锁引擎高级设置、阅读手记与角色心声'
                    : '默认关闭，解锁引擎高级设置、阅读手记与角色心声'}
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={rootMode}
                aria-label={
                  rootMode
                    ? '关闭高级模式'
                    : armingRoot
                      ? '再按一次确认开启高级模式'
                      : '开启高级模式（需点击两次确认）'
                }
                className={`switch-pill ${rootMode ? 'on' : armingRoot ? 'arming' : ''}`}
                onClick={handleRootSwitchClick}
              >
                <span className="switch-knob" />
              </button>
            </div>

            <div className="root-arm-hint" aria-live="polite">
              {armingRoot ? (
                <button
                  type="button"
                  className="root-confirm-banner"
                  onClick={handleRootSwitchClick}
                >
                  <ShieldAlert size={13} />
                  <span>再按一次开启高级模式</span>
                </button>
              ) : null}
            </div>
          </div>
        </div>

        <div className="sidebar-footer">
          阅读背景、字号与翻页设置可在进入书卷后于右上角调整
        </div>
      </aside>
    </div>
  );
};
