import React, { useState } from 'react';
import type {
  CrewRole,
  HarnessProfileId,
  HarnessRuntimeConfig,
  ProjectDetailResponse,
  ProviderEndpointConfig,
  RegisteredPluginInfo,
} from '@novel-harness/contracts';
import { Check, X } from 'lucide-react';
import { api } from '../api';

interface Props {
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

export const StudioConsoleModal: React.FC<Props> = ({
  config,
  plugins,
  roleLabels,
  activeDetail,
  onClose,
  onConfigUpdated,
  onNotify,
}) => {
  const [tab, setTab] = useState<'engines' | 'profile' | 'telemetry'>('engines');
  const [draft, setDraft] = useState<HarnessRuntimeConfig>(() => structuredClone(config));
  const [saving, setSaving] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, { ok: boolean; message: string }>>({});

  const updateProvider = (id: string, patch: Partial<ProviderEndpointConfig>) => {
    setDraft((prev) => ({
      ...prev,
      providers: prev.providers.map((p) => (p.id === id ? { ...p, ...patch } : p)),
    }));
  };

  const handleQuickSwitch = async (providerId: string) => {
    setSaving(true);
    try {
      await api.updateRuntimeConfig(draft);
      const target = draft.providers.find((p) => p.id === providerId);
      const res = await api.switchProvider(providerId, target?.defaultModel);
      setDraft(res.runtimeConfig);
      onConfigUpdated(res.runtimeConfig);
      onNotify(`已切换全部岗位至「${target?.name || providerId}」`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '切换失败');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveAll = async () => {
    setSaving(true);
    try {
      const res = await api.updateRuntimeConfig(draft);
      setDraft(res.runtimeConfig);
      onConfigUpdated(res.runtimeConfig);
      onNotify('毛坯房引擎配置已热生效');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async (providerId: string) => {
    setTestingId(providerId);
    try {
      await api.updateRuntimeConfig(draft);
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

  const chapters = activeDetail?.chapters ?? [];
  const totalCost = chapters.reduce((s, c) => s + (c.telemetry?.totalCostCnyEst ?? 0), 0);
  const avgCache =
    chapters.length > 0
      ? Math.round(
          (chapters.reduce((s, c) => s + (c.telemetry?.prefixCacheHitRate ?? 0), 0) /
            chapters.length) *
            100,
        )
      : 0;

  return (
    <div className="backdrop" onClick={onClose}>
      <div className="modal-panel" onClick={(e) => e.stopPropagation()}>
        <div className="panel-head">
          <div>
            <h3 className="panel-title">毛坯房引擎控制台</h3>
            <div style={{ fontSize: 12, color: 'var(--ink-muted)', marginTop: 2 }}>
              Novel Harness v3.0 · DeepSeek 原生 SSE 流式与前缀缓存
            </div>
          </div>
          <button type="button" className="ghost-btn" onClick={onClose} aria-label="关闭控制台">
            <X size={16} />
          </button>
        </div>

        <div className="panel-tabs">
          <button
            type="button"
            className={`panel-tab ${tab === 'engines' ? 'active' : ''}`}
            onClick={() => setTab('engines')}
          >
            模型接入
          </button>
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

        <div className="panel-body">
          {tab === 'engines' && (
            <div>
              {draft.providers
                .filter((p) => p.id !== 'agent_bridge')
                .map((provider) => {
                  const isCurrent = draft.roleRoutes.prose_renderer?.providerId === provider.id;
                  const probe = testResults[provider.id];
                  return (
                    <div key={provider.id} className="codex-item">
                      <div className="codex-item-top">
                        <div>
                          <div style={{ fontSize: 14, fontWeight: 500 }}>{provider.name}</div>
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
                              placeholder="sk-..."
                              value={provider.apiKey || ''}
                              onChange={(e) =>
                                updateProvider(provider.id, { apiKey: e.target.value })
                              }
                            />
                          </div>
                        </div>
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
                })}
            </div>
          )}

          {tab === 'profile' && (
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
                  className={`switch-pill ${draft.lookAheadEnabled ? 'on' : ''}`}
                  onClick={() =>
                    setDraft((prev) => ({ ...prev, lookAheadEnabled: !prev.lookAheadEnabled }))
                  }
                >
                  <span className="switch-knob" />
                </button>
              </div>

              <label className="field-label" style={{ marginTop: 14 }}>
                v3 核心岗位分级路由
              </label>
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

          {tab === 'telemetry' && (
            <div>
              {activeDetail && chapters.length > 0 && (
                <div className="codex-item" style={{ marginBottom: 16 }}>
                  <div style={{ fontSize: 13, fontWeight: 500, marginBottom: 8 }}>
                    《{activeDetail.project.title}》实测遥测（{chapters.length} 章）
                  </div>
                  <div style={{ display: 'flex', gap: 18, fontSize: 12, color: 'var(--ink-secondary)' }}>
                    <span>累计预估花费：¥{totalCost.toFixed(4)}</span>
                    <span>均章：¥{(totalCost / Math.max(1, chapters.length)).toFixed(4)}</span>
                    <span>前缀缓存命中率：{avgCache}%</span>
                  </div>
                </div>
              )}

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
