import React, { useCallback, useEffect, useRef, useState } from 'react';
import type {
  CrewRole,
  HarnessProfileId,
  HarnessRuntimeConfig,
  LocalRuntimeDetectionStatus,
  LocalRuntimeMode,
  LocalRuntimeReasoningEffort,
  ModelProviderType,
  ProjectDetailResponse,
  ProviderEndpointConfig,
  RegisteredPluginInfo,
  RuntimeConfigPatch,
} from '@novel-harness/contracts';
import { Check, HelpCircle, RefreshCw, X } from 'lucide-react';
import { api } from '../api';

function isLocalSubscriptionType(type: ModelProviderType): boolean {
  return type === 'antigravity_local' || type === 'codex_cli' || type === 'dsh_sdk';
}

function getLocalModelPlaceholder(type: ModelProviderType): string {
  if (type === 'antigravity_local') {
    return 'antigravity-default（使用本机默认，或填 gemini-4-neon / gemini-4-carbon / claude-sonnet-5-5）';
  }
  if (type === 'codex_cli') {
    return 'codex-default（使用本机默认，或填具体模型名）';
  }
  return 'dsh-sdk-minimal（或填具体模型名）';
}

function getLocalBinaryPlaceholder(type: ModelProviderType): string {
  if (type === 'antigravity_local') {
    return '留空自动探测 agy 或 Python SDK，或填 ~/.local/bin/agy / python3 路径';
  }
  if (type === 'codex_cli') {
    return '留空自动探测 ChatGPT/Codex CLI，或填 codex 可执行文件路径';
  }
  return '留空自动探测本机 dsh，或填 dsh 可执行文件路径';
}

interface Props {
  mode: 'models' | 'advanced';
  config: HarnessRuntimeConfig;
  plugins: RegisteredPluginInfo[];
  roleLabels: Record<CrewRole, { title: string; tier: 'creative' | 'fast'; desc: string }>;
  activeDetail?: ProjectDetailResponse | null;
  onClose: () => void;
  onConfigUpdated: (next: HarnessRuntimeConfig) => void;
  onNotify: (msg: string) => void;
}

const CORE_V3_ROLES: CrewRole[] = [
  'empathy_intake',
  'prose_renderer',
  'async_scribe',
  'adaptive_dispatcher',
  'actor_sandbox',
];

const PROFILES: Array<{ id: HarnessProfileId; name: string; desc: string }> = [
  {
    id: 'webnovel-flow',
    name: 'webnovel-flow（默认网文极简流）',
    desc: '热路径单次 SSE 流式直出，冷路径异步记账与卷志折叠；省一半以上 Token，保留自然松弛感。',
  },
  {
    id: 'literary-polish',
    name: 'literary-polish（文学精修扩展位）',
    desc: '面向短篇/严肃文学的扩展预留 Profile（当前复用极简内核）。',
  },
  {
    id: 'legacy-v2',
    name: 'legacy-v2（兼容 v2 流水线）',
    desc: '兼容旧版 v2 多步骤流水线项目。',
  },
];

const THREE_GIANTS_EXAMPLES = [
  {
    vendor: 'DeepSeek（官方）',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat（或 deepseek-reasoner）',
    keyFormat: 'sk-xxxxxxxx（DeepSeek 开放平台申请）',
  },
  {
    vendor: 'OpenAI（官方 / 兼容）',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4.1 / gpt-5（填写账号可用模型名）',
    keyFormat: 'sk-proj-xxxxxxxx（OpenAI Platform 申请）',
  },
  {
    vendor: 'Google Gemini（OpenAI 兼容端点）',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    model: 'gemini-2.5-pro / gemini-2.5-flash',
    keyFormat: 'AIzaSyxxxxxxxx（Google AI Studio 申请）',
  },
];

function BookTelemetry({ detail }: { detail: ProjectDetailResponse | null | undefined }) {
  if (!detail?.chapters.length) return null;
  const { chapters } = detail;
  const totalCost = chapters.reduce((sum, chapter) => sum + (chapter.telemetry?.totalCostCnyEst ?? 0), 0);
  const avgCache = Math.round(
    chapters.reduce((sum, chapter) => sum + (chapter.telemetry?.prefixCacheHitRate ?? 0), 0) /
      chapters.length * 100,
  );
  return (
    <div className="codex-item" style={{ marginBottom: 16 }}>
      <div style={{ fontSize: 13, fontWeight: 500, marginBottom: 8 }}>
        《{detail.project.title}》实测遥测（{chapters.length} 章）
      </div>
      <div style={{ display: 'flex', gap: 18, fontSize: 12, color: 'var(--ink-secondary)' }}>
        <span>累计预估花费：¥{totalCost.toFixed(4)}</span>
        <span>均章：¥{(totalCost / chapters.length).toFixed(4)}</span>
        <span>前缀缓存命中率：{avgCache}%</span>
      </div>
    </div>
  );
}

export const StudioConsoleModal: React.FC<Props> = ({
  mode,
  config,
  plugins,
  roleLabels,
  activeDetail,
  onClose,
  onConfigUpdated,
  onNotify,
}) => {
  const [tab, setTab] = useState<'profile' | 'telemetry'>('profile');
  const [draft, setDraft] = useState<HarnessRuntimeConfig>(() => structuredClone(config));
  const [saving, setSaving] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, { ok: boolean; message: string }>>({});
  const [localStatuses, setLocalStatuses] = useState<Record<string, LocalRuntimeDetectionStatus>>({});
  const [detectingLocals, setDetectingLocals] = useState(false);

  // Keyboard- and hover-accessible "?" popover for DeepSeek / OpenAI / Google Gemini
  const [helpOpen, setHelpOpen] = useState(false);
  const [helpPinned, setHelpPinned] = useState(false);
  const helpWrapRef = useRef<HTMLDivElement | null>(null);
  const helpBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    setDraft(structuredClone(config));
  }, [config]);

  const refreshLocalRuntimes = useCallback(async () => {
    setDetectingLocals(true);
    try {
      const { runtimes } = await api.detectLocalRuntimes();
      const map: Record<string, LocalRuntimeDetectionStatus> = {};
      for (const status of runtimes) {
        map[status.providerId] = status;
      }
      setLocalStatuses(map);
    } catch {
      // Keep UI responsive if detection endpoint fails
    } finally {
      setDetectingLocals(false);
    }
  }, []);

  useEffect(() => {
    if (mode === 'models') {
      void refreshLocalRuntimes();
    }
  }, [mode, refreshLocalRuntimes]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (helpOpen || helpPinned) {
          e.stopPropagation();
          setHelpOpen(false);
          setHelpPinned(false);
          helpBtnRef.current?.focus();
          return;
        }
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [helpOpen, helpPinned, onClose]);

  const isHelpVisible = helpOpen || helpPinned;

  const updateProvider = (id: string, patch: Partial<ProviderEndpointConfig>) => {
    setDraft((prev) => ({
      ...prev,
      providers: prev.providers.map((p) => (p.id === id ? { ...p, ...patch } : p)),
    }));
  };

  const saveDraft = async () => {
    const roleRoutes: RuntimeConfigPatch['roleRoutes'] = {};
    for (const role of Object.keys(draft.roleRoutes) as CrewRole[]) {
      if (JSON.stringify(draft.roleRoutes[role]) !== JSON.stringify(config.roleRoutes[role])) {
        roleRoutes[role] = draft.roleRoutes[role];
      }
    }
    const { runtimeConfig } = await api.updateRuntimeConfig({ ...draft, roleRoutes });
    setDraft(runtimeConfig);
    onConfigUpdated(runtimeConfig);
  };

  const handleQuickSwitch = async (providerId: string) => {
    setSaving(true);
    try {
      await saveDraft();
      const target = draft.providers.find((p) => p.id === providerId);
      const res = await api.switchProvider(providerId, target?.defaultModel);
      setDraft(res.runtimeConfig);
      onConfigUpdated(res.runtimeConfig);
      onNotify(`已切换模型接入至「${target?.name || providerId}」`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '切换失败');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveAll = async () => {
    setSaving(true);
    try {
      await saveDraft();
      onNotify(mode === 'models' ? '模型接入配置已保存并生效' : '引擎高级配置已热生效');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async (providerId: string) => {
    setTestingId(providerId);
    try {
      await saveDraft();
      const res = await api.testProvider(providerId);
      setTestResults((prev) => ({
        ...prev,
        [providerId]: { ok: res.ok, message: `${res.message} (${res.latencyMs}ms)` },
      }));
    } catch (err) {
      setTestResults((prev) => ({
        ...prev,
        [providerId]: { ok: false, message: err instanceof Error ? err.message : '测试失败' },
      }));
    } finally {
      setTestingId(null);
    }
  };

  const handleRedetectLocals = async () => {
    setDetectingLocals(true);
    try {
      if (JSON.stringify(draft.providers) !== JSON.stringify(config.providers)) {
        await saveDraft();
      }
      await refreshLocalRuntimes();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '重新探测失败');
      setDetectingLocals(false);
    }
  };

  const renderProviderCard = (provider: ProviderEndpointConfig) => {
    const isCurrent = draft.roleRoutes.prose_renderer?.providerId === provider.id;
    const probe = testResults[provider.id];
    const localStatus = localStatuses[provider.id];
    const isLocal = isLocalSubscriptionType(provider.type);

    const statusBadgeClass = localStatus
      ? localStatus.ready
        ? 'ready'
        : localStatus.installed
          ? 'warn'
          : 'missing'
      : 'missing';

    const statusBadgeText = detectingLocals && !localStatus
      ? '探测中…'
      : !localStatus
        ? '待探测'
        : localStatus.ready
          ? `已就绪${localStatus.version ? ` · ${localStatus.version}` : ''}`
          : localStatus.installed
            ? localStatus.authenticated === false
              ? '已安装 · 待登录'
              : '已安装 · 需检查'
            : '未检测到运行时';

    return (
      <div key={provider.id} className="codex-item">
        <div className="codex-item-top">
          <div style={{ minWidth: 0 }}>
            <div className="provider-title-row">
              <div style={{ fontSize: 14, fontWeight: 500 }}>{provider.name}</div>
              {isLocal && (
                <span className={`runtime-status-badge ${statusBadgeClass}`}>
                  {statusBadgeText}
                </span>
              )}
            </div>
            <div style={{ fontSize: 12, color: 'var(--ink-muted)', marginTop: 2 }}>
              {provider.notes}
            </div>
          </div>
          <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
            <button
              type="button"
              className="subtle-btn"
              disabled={testingId === provider.id}
              onClick={() => void handleTest(provider.id)}
            >
              {testingId === provider.id ? '检测中…' : '测连'}
            </button>
            <button
              type="button"
              className={isCurrent ? 'accent-btn' : 'subtle-btn'}
              style={{ padding: '7px 14px', fontSize: 12 }}
              disabled={saving}
              onClick={() => void handleQuickSwitch(provider.id)}
            >
              {isCurrent ? (
                <>
                  <Check size={12} /> 使用中
                </>
              ) : (
                '启用'
              )}
            </button>
          </div>
        </div>

        {provider.type === 'openai_compat' && (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '1fr 1fr',
              gap: 10,
              marginTop: 10,
            }}
          >
            <div>
              <label className="field-label">Base URL</label>
              <input
                className="field-input"
                value={provider.baseUrl || ''}
                onChange={(e) =>
                  updateProvider(provider.id, { baseUrl: e.target.value })
                }
              />
            </div>
            <div>
              <label className="field-label">默认模型</label>
              <input
                className="field-input"
                value={provider.defaultModel}
                onChange={(e) =>
                  updateProvider(provider.id, { defaultModel: e.target.value })
                }
              />
            </div>
            <div style={{ gridColumn: '1 / -1' }}>
              <label className="field-label">
                API Key（仅存本机 SQLite，前端脱敏显示，绝不提交代码库）
              </label>
              <input
                className="field-input"
                type="password"
                autoComplete="off"
                placeholder="sk-..."
                value={provider.apiKey || ''}
                onChange={(e) =>
                  updateProvider(provider.id, { apiKey: e.target.value })
                }
              />
            </div>
          </div>
        )}

        {isLocal && (
          <>
            {localStatus && (
              <div className="runtime-detect-hint">
                <div>{localStatus.summary}</div>
                {localStatus.installHint && (
                  <div style={{ color: 'var(--ink-muted)', marginTop: 2 }}>
                    {localStatus.installHint}
                  </div>
                )}
              </div>
            )}

            <div style={{ marginTop: 10 }}>
              <label className="field-label">默认模型 / 档位</label>
              <input
                className="field-input"
                placeholder={getLocalModelPlaceholder(provider.type)}
                value={provider.defaultModel}
                onChange={(e) =>
                  updateProvider(provider.id, { defaultModel: e.target.value })
                }
              />
            </div>

            <details className="local-runtime-advanced">
              <summary>高级选项（自定义路径 / 推理强度 / 运行形态）</summary>
              <div className="local-runtime-advanced-grid">
                <div style={{ gridColumn: '1 / -1' }}>
                  <label className="field-label">自定义可执行文件路径（留空自动探测）</label>
                  <input
                    className="field-input"
                    placeholder={getLocalBinaryPlaceholder(provider.type)}
                    value={provider.binaryPath || ''}
                    onChange={(e) =>
                      updateProvider(provider.id, { binaryPath: e.target.value })
                    }
                  />
                </div>

                {(provider.type === 'codex_cli' || provider.type === 'antigravity_local') && (
                  <div>
                    <label className="field-label">推理强度</label>
                    <select
                      className="field-input"
                      value={provider.reasoningEffort || ''}
                      onChange={(e) =>
                        updateProvider(provider.id, {
                          reasoningEffort: (e.target.value || undefined) as
                            | LocalRuntimeReasoningEffort
                            | undefined,
                        })
                      }
                    >
                      <option value="">默认（按岗位自适应）</option>
                      <option value="low">low（最快）</option>
                      <option value="medium">medium（均衡）</option>
                      <option value="high">high（深度思考）</option>
                      <option value="xhigh">xhigh（极深思考）</option>
                    </select>
                  </div>
                )}

                {(provider.type === 'codex_cli' || provider.type === 'antigravity_local') && (
                  <div>
                    <label className="field-label">运行形态</label>
                    <select
                      className="field-input"
                      value={provider.runtimeMode || 'auto'}
                      onChange={(e) =>
                        updateProvider(provider.id, {
                          runtimeMode: e.target.value as LocalRuntimeMode,
                        })
                      }
                    >
                      {provider.type === 'codex_cli' ? (
                        <>
                          <option value="auto">自动优选（app-server 真流式）</option>
                          <option value="app_server">app-server（stdio JSON-RPC 流式）</option>
                          <option value="cli">CLI（codex exec --json）</option>
                        </>
                      ) : (
                        <>
                          <option value="auto">自动探测（优先 agy CLI / 备选 Python SDK）</option>
                          <option value="cli">Antigravity CLI（agy）</option>
                          <option value="sdk_sidecar">Python SDK（google-antigravity）</option>
                        </>
                      )}
                    </select>
                  </div>
                )}

                {provider.type === 'dsh_sdk' && (
                  <div style={{ gridColumn: '1 / -1' }}>
                    <label className="field-label">dsh Profile</label>
                    <input
                      className="field-input"
                      placeholder="sdk-minimal"
                      value={provider.dshProfile || ''}
                      onChange={(e) =>
                        updateProvider(provider.id, { dshProfile: e.target.value })
                      }
                    />
                  </div>
                )}
              </div>
            </details>
          </>
        )}

        {probe && (
          <div
            style={{
              marginTop: 8,
              fontSize: 12,
              color: probe.ok ? 'var(--accent)' : '#b44',
            }}
          >
            {probe.message}
          </div>
        )}
      </div>
    );
  };

  const visibleProviders = draft.providers.filter((p) => p.id !== 'agent_bridge');
  const cloudApiProviders = visibleProviders.filter((p) => p.type === 'openai_compat');
  const localSubProviders = visibleProviders.filter((p) => isLocalSubscriptionType(p.type));
  const standinProviders = visibleProviders.filter((p) => p.type === 'standin');

  return (
    <div
      className="backdrop"
      onClick={() => {
        if (helpPinned) {
          setHelpPinned(false);
          setHelpOpen(false);
          return;
        }
        onClose();
      }}
    >
      <div
        className="modal-panel studio-console-panel"
        role="dialog"
        aria-modal="true"
        aria-label={mode === 'models' ? '模型接入设置' : '引擎高级设置'}
        onClick={(e) => {
          e.stopPropagation();
          if (helpPinned && helpWrapRef.current && !helpWrapRef.current.contains(e.target as Node)) {
            setHelpPinned(false);
            setHelpOpen(false);
          }
        }}
      >
        <div className="panel-head">
          <div className="studio-panel-heading">
            <div className="studio-panel-title-row">
              <h3 className="panel-title">
                {mode === 'models' ? '模型接入' : '引擎高级设置'}
              </h3>
              {mode === 'models' && (
                <div
                  ref={helpWrapRef}
                  className="help-tip-wrap"
                  onMouseEnter={() => setHelpOpen(true)}
                  onMouseLeave={() => {
                    if (!helpPinned) setHelpOpen(false);
                  }}
                  onFocus={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget)) setHelpOpen(true);
                  }}
                  onBlur={(e) => {
                    if (!helpWrapRef.current?.contains(e.relatedTarget as Node)) {
                      setHelpOpen(false);
                      setHelpPinned(false);
                    }
                  }}
                >
                  <button
                    ref={helpBtnRef}
                    type="button"
                    className={`help-tip-btn ${isHelpVisible ? 'active' : ''}`}
                    aria-label="查看 DeepSeek、OpenAI、Google Gemini 填写示例"
                    aria-expanded={isHelpVisible}
                    aria-controls="three-giants-examples"
                    onClick={() => {
                      const next = !helpPinned;
                      setHelpPinned(next);
                      setHelpOpen(next);
                    }}
                  >
                    <HelpCircle size={16} aria-hidden="true" />
                  </button>

                  {isHelpVisible && (
                    <div
                      id="three-giants-examples"
                      role="region"
                      aria-label="御三家接口填写示例"
                      className="help-tip-popover"
                    >
                      <div className="help-tip-head">
                        <span>御三家填写示例（OpenAI 兼容格式）</span>
                        <button
                          type="button"
                          className="ghost-btn"
                          style={{ padding: '2px 6px' }}
                          aria-label="关闭填写示例"
                          onClick={() => {
                            setHelpOpen(false);
                            setHelpPinned(false);
                            helpBtnRef.current?.focus();
                          }}
                        >
                          <X size={13} />
                        </button>
                      </div>
                      <div className="help-tip-list">
                        {THREE_GIANTS_EXAMPLES.map((ex) => (
                          <div key={ex.vendor} className="help-tip-card">
                            <div className="help-tip-vendor">{ex.vendor}</div>
                            <div className="help-tip-row">
                              <span>Base URL：</span>
                              <code>{ex.baseUrl}</code>
                            </div>
                            <div className="help-tip-row">
                              <span>默认模型：</span>
                              <code>{ex.model}</code>
                            </div>
                            <div className="help-tip-row">
                              <span>API Key：</span>
                              <span>{ex.keyFormat}</span>
                            </div>
                          </div>
                        ))}
                      </div>
                      <div className="help-tip-foot">
                        提示：密钥仅存于本机数据库且界面自动脱敏；按 Esc 可关闭此提示。
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
            <div style={{ fontSize: 12, color: 'var(--ink-muted)', marginTop: 2 }}>
              {mode === 'models'
                ? '支持云端 API Key（DeepSeek / OpenAI / Gemini）与本机订阅引擎（Antigravity / Codex / dsh）'
                : '仅高级模式可见 · Profile 路由、跨后端混搭、预拍控制与内核插件遥测'}
            </div>
          </div>

          <button type="button" className="ghost-btn" onClick={onClose} aria-label="关闭窗口">
            <X size={16} />
          </button>
        </div>

        {mode === 'advanced' && (
          <div className="panel-tabs">
            <button
              type="button"
              className={`panel-tab ${tab === 'profile' ? 'active' : ''}`}
              onClick={() => setTab('profile')}
            >
              Profile 与路由
            </button>
            <button
              type="button"
              className={`panel-tab ${tab === 'telemetry' ? 'active' : ''}`}
              onClick={() => setTab('telemetry')}
            >
              遥测与插件 ({plugins.length})
            </button>
          </div>
        )}

        <div className="panel-body">
          {mode === 'models' && (
            <div>
              {cloudApiProviders.length > 0 && (
                <section className="provider-group" aria-label="云端 / 兼容 API">
                  <div className="provider-group-head">
                    <div>
                      <div className="provider-group-title">云端 / 兼容 API（需 API Key）</div>
                      <div className="provider-group-sub">
                        DeepSeek 官方、OpenAI、Google Gemini、OpenRouter 或本地 Ollama
                      </div>
                    </div>
                  </div>
                  {cloudApiProviders.map(renderProviderCard)}
                </section>
              )}

              {localSubProviders.length > 0 && (
                <section className="provider-group" aria-label="本机订阅引擎">
                  <div className="provider-group-head">
                    <div>
                      <div className="provider-group-title">
                        本机订阅引擎（免 API Key · 复用本机官方登录）
                      </div>
                      <div className="provider-group-sub">
                        严格只读沙箱隔离，仅调用官方 CLI / SDK，支持真流式输出与按岗位混搭
                      </div>
                    </div>
                    <button
                      type="button"
                      className="ghost-btn bordered"
                      style={{ padding: '4px 10px', fontSize: 11 }}
                      disabled={detectingLocals}
                      onClick={() => void handleRedetectLocals()}
                    >
                      <RefreshCw size={12} className={detectingLocals ? 'spin-icon' : ''} />
                      {detectingLocals ? '探测中…' : '重新探测'}
                    </button>
                  </div>
                  {localSubProviders.map(renderProviderCard)}
                </section>
              )}

              {standinProviders.length > 0 && (
                <section className="provider-group" aria-label="离线走位替身">
                  <div className="provider-group-head">
                    <div>
                      <div className="provider-group-title">离线验城引擎（零成本）</div>
                      <div className="provider-group-sub">无需联网或订阅，用于快速体验功能流程</div>
                    </div>
                  </div>
                  {standinProviders.map(renderProviderCard)}
                </section>
              )}
            </div>
          )}

          {mode === 'advanced' && tab === 'profile' && (
            <div>
              <label className="field-label">执行 Profile</label>
              {PROFILES.map((prof) => {
                const active = (draft.activeProfile ?? 'webnovel-flow') === prof.id;
                return (
                  <div
                    key={prof.id}
                    className="codex-item"
                    style={{
                      cursor: 'pointer',
                      borderColor: active ? 'var(--accent)' : undefined,
                    }}
                    onClick={() =>
                      setDraft((prev) => ({
                        ...prev,
                        activeProfile: prof.id,
                        pipelineVersion: prof.id === 'legacy-v2' ? 'v2' : 'v3',
                      }))
                    }
                  >
                    <div className="codex-item-top" style={{ marginBottom: 4 }}>
                      <strong style={{ fontSize: 13 }}>{prof.name}</strong>
                      {active && <span className="tag-subtle accent">当前生效</span>}
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--ink-muted)' }}>{prof.desc}</div>
                  </div>
                );
              })}

              <div className="settings-row" style={{ margin: '12px 0' }}>
                <div>
                  <div style={{ fontSize: 13 }}>后台无感预拍（LookAheadQueue）</div>
                  <div style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
                    读当前章时后台静默准备下一章，翻页秒开
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={draft.lookAheadEnabled}
                  className={`switch-pill ${draft.lookAheadEnabled ? 'on' : ''}`}
                  onClick={() =>
                    setDraft((prev) => ({ ...prev, lookAheadEnabled: !prev.lookAheadEnabled }))
                  }
                >
                  <span className="switch-knob" />
                </button>
              </div>

              <label className="field-label" style={{ marginTop: 14 }}>
                v3 核心岗位分级路由（支持跨后端混搭）
              </label>
              <div style={{ fontSize: 11, color: 'var(--ink-muted)', marginBottom: 8 }}>
                可自由组合不同引擎，例如主笔使用 Google Antigravity 写文笔、采风与后台记账使用 OpenAI Codex 或 DeepSeek；变更路由将自动作废旧预拍缓存。
              </div>
              {CORE_V3_ROLES.map((role) => {
                const route = draft.roleRoutes[role];
                const meta = roleLabels[role];
                if (!route || !meta) return null;
                return (
                  <div key={role} className="codex-item" style={{ padding: 12 }}>
                    <div className="codex-item-top" style={{ marginBottom: 6 }}>
                      <span style={{ fontSize: 13, fontWeight: 500 }}>{meta.title}</span>
                      <span className="tag-subtle">{meta.tier === 'creative' ? '强模型' : '高速低价'}</span>
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 78px', gap: 8 }}>
                      <select
                        className="field-input"
                        value={route.providerId}
                        onChange={(e) => {
                          const p = draft.providers.find((x) => x.id === e.target.value);
                          setDraft((prev) => ({
                            ...prev,
                            roleRoutes: {
                              ...prev.roleRoutes,
                              [role]: {
                                ...prev.roleRoutes[role],
                                providerId: e.target.value,
                                model: p?.defaultModel || prev.roleRoutes[role].model,
                              },
                            },
                          }));
                        }}
                      >
                        {draft.providers
                          .filter((p) => p.id !== 'agent_bridge')
                          .map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name}
                            </option>
                          ))}
                      </select>
                      <input
                        className="field-input"
                        value={route.model}
                        onChange={(e) =>
                          setDraft((prev) => ({
                            ...prev,
                            roleRoutes: {
                              ...prev.roleRoutes,
                              [role]: { ...prev.roleRoutes[role], model: e.target.value },
                            },
                          }))
                        }
                      />
                      <input
                        className="field-input"
                        type="number"
                        step="0.05"
                        min="0"
                        max="1.5"
                        value={route.temperature}
                        onChange={(e) =>
                          setDraft((prev) => ({
                            ...prev,
                            roleRoutes: {
                              ...prev.roleRoutes,
                              [role]: {
                                ...prev.roleRoutes[role],
                                temperature: Number(e.target.value) || 0.7,
                              },
                            },
                          }))
                        }
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {mode === 'advanced' && tab === 'telemetry' && (
            <div>
              <BookTelemetry detail={activeDetail} />

              <label className="field-label">已挂载 Cordis 内核与扩展插件</label>
              {plugins.map((pl) => (
                <div key={pl.id} className="codex-item" style={{ padding: 12 }}>
                  <div className="codex-item-top" style={{ marginBottom: 4 }}>
                    <span style={{ fontSize: 13, fontWeight: 500 }}>
                      {pl.name}{' '}
                      <span style={{ fontSize: 11, color: 'var(--ink-muted)' }}>v{pl.version}</span>
                    </span>
                    <span className={`tag-subtle ${pl.status === 'active' ? 'accent' : ''}`}>
                      {pl.status === 'active'
                        ? '运行中'
                        : pl.status === 'standby'
                          ? '默认休眠'
                          : '预留插槽'}
                    </span>
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--ink-muted)' }}>{pl.description}</div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="panel-footer">
          <button type="button" className="ghost-btn" onClick={onClose}>
            关闭
          </button>
          <button
            type="button"
            className="accent-btn"
            style={{ padding: '8px 18px', fontSize: 13 }}
            disabled={saving}
            onClick={() => void handleSaveAll()}
          >
            {saving ? '保存中…' : '保存并生效'}
          </button>
        </div>
      </div>
    </div>
  );
};
