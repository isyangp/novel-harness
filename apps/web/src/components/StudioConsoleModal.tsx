import React, { useState } from 'react';
import type {
  CrewRole,
  HarnessRuntimeConfig,
  ProviderEndpointConfig,
  RegisteredPluginInfo,
} from '@novel-harness/contracts';
import { CheckCircle2, Cpu, Plug, RefreshCw, ShieldCheck, X } from 'lucide-react';
import { api } from '../api';

interface Props {
  config: HarnessRuntimeConfig;
  plugins: RegisteredPluginInfo[];
  roleLabels: Record<CrewRole, { title: string; tier: 'creative' | 'fast'; desc: string }>;
  onClose: () => void;
  onConfigUpdated: (next: HarnessRuntimeConfig) => void;
  onNotify: (msg: string) => void;
}

export const StudioConsoleModal: React.FC<Props> = ({
  config,
  plugins,
  roleLabels,
  onClose,
  onConfigUpdated,
  onNotify,
}) => {
  const [tab, setTab] = useState<'engines' | 'routes' | 'plugins'>('engines');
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
      // Persist any edited provider keys/baseUrls first
      await api.updateRuntimeConfig(draft);
      const target = draft.providers.find((p) => p.id === providerId);
      const res = await api.switchProvider(providerId, target?.defaultModel);
      setDraft(res.runtimeConfig);
      onConfigUpdated(res.runtimeConfig);
      onNotify(`已一键切换全剧组引擎至「${target?.name || providerId}」`);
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
      onNotify('横店影城引擎配置已保存并热生效');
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

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card wide" onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
          <div>
            <h2 style={{ margin: 0, fontSize: 20, fontFamily: 'var(--font-serif)' }}>
              横店影城控制台 · Novel Harness 内核
            </h2>
            <p style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--text-muted)' }}>
              铁打的横店，流水的演员——随时热切换底层大模型或 DeepSeek Harness (dsh) 后端，影城与剧情状态纹丝不动
            </p>
          </div>
          <button className="pill-btn" onClick={onClose} aria-label="关闭控制台">
            <X size={16} />
          </button>
        </div>

        <div className="drawer-tabs" style={{ padding: 0, marginBottom: 18 }}>
          <button
            className={`drawer-tab ${tab === 'engines' ? 'active' : ''}`}
            onClick={() => setTab('engines')}
          >
            <Cpu size={14} style={{ marginRight: 6, verticalAlign: -2 }} />
            模型后端热切换
          </button>
          <button
            className={`drawer-tab ${tab === 'routes' ? 'active' : ''}`}
            onClick={() => setTab('routes')}
          >
            <RefreshCw size={14} style={{ marginRight: 6, verticalAlign: -2 }} />
            7 岗位分级路由
          </button>
          <button
            className={`drawer-tab ${tab === 'plugins' ? 'active' : ''}`}
            onClick={() => setTab('plugins')}
          >
            <Plug size={14} style={{ marginRight: 6, verticalAlign: -2 }} />
            Cordis 插件与扩展插槽 ({plugins.length})
          </button>
        </div>

        {tab === 'engines' && (
          <div>
            <div style={{ display: 'grid', gap: 12, marginBottom: 18 }}>
              {draft.providers.map((provider) => {
                const isActive =
                  draft.roleRoutes.prose_renderer?.providerId === provider.id;
                const test = testResults[provider.id];
                return (
                  <div
                    key={provider.id}
                    className="backstage-card"
                    style={{
                      borderColor: isActive ? 'var(--accent-gold)' : undefined,
                      background: isActive ? 'rgba(229, 169, 76, 0.08)' : undefined,
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 10,
                        marginBottom: 8,
                      }}
                    >
                      <div>
                        <strong style={{ fontSize: 15 }}>{provider.name}</strong>
                        {isActive && (
                          <span className="tag jade" style={{ marginLeft: 8 }}>
                            当前主力引擎
                          </span>
                        )}
                      </div>
                      <div style={{ display: 'flex', gap: 8 }}>
                        <button
                          className="pill-btn"
                          onClick={() => handleTest(provider.id)}
                          disabled={testingId === provider.id}
                        >
                          {testingId === provider.id ? '探测中...' : '测试连通'}
                        </button>
                        <button
                          className={`pill-btn ${isActive ? '' : 'primary'}`}
                          onClick={() => handleQuickSwitch(provider.id)}
                          disabled={saving}
                        >
                          {isActive ? '已启用' : '一键切到此引擎'}
                        </button>
                      </div>
                    </div>

                    {provider.notes && (
                      <p style={{ margin: '0 0 10px', fontSize: 12, color: 'var(--text-secondary)' }}>
                        {provider.notes}
                      </p>
                    )}

                    {provider.type === 'openai_compat' && (
                      <div
                        style={{
                          display: 'grid',
                          gridTemplateColumns: '1.2fr 1.2fr 0.9fr',
                          gap: 10,
                          marginTop: 8,
                        }}
                      >
                        <div>
                          <label className="option-label">Base URL</label>
                          <input
                            className="input-dark"
                            value={provider.baseUrl || ''}
                            onChange={(e) => updateProvider(provider.id, { baseUrl: e.target.value })}
                            placeholder="https://api.deepseek.com/v1"
                          />
                        </div>
                        <div>
                          <label className="option-label">API Key</label>
                          <input
                            className="input-dark"
                            type="password"
                            value={provider.apiKey || ''}
                            onChange={(e) => updateProvider(provider.id, { apiKey: e.target.value })}
                            placeholder="sk-..."
                          />
                        </div>
                        <div>
                          <label className="option-label">默认模型</label>
                          <input
                            className="input-dark"
                            value={provider.defaultModel}
                            onChange={(e) =>
                              updateProvider(provider.id, { defaultModel: e.target.value })
                            }
                            placeholder="deepseek-chat"
                          />
                        </div>
                      </div>
                    )}

                    {provider.type === 'dsh_sdk' && (
                      <div
                        style={{
                          display: 'grid',
                          gridTemplateColumns: '1fr 1fr 1fr',
                          gap: 10,
                          marginTop: 8,
                        }}
                      >
                        <div>
                          <label className="option-label">dsh Profile</label>
                          <input
                            className="input-dark"
                            value={provider.dshProfile || 'sdk-minimal'}
                            onChange={(e) =>
                              updateProvider(provider.id, { dshProfile: e.target.value })
                            }
                          />
                        </div>
                        <div>
                          <label className="option-label">启动命令（留空默认 npx）</label>
                          <input
                            className="input-dark"
                            value={provider.baseUrl || ''}
                            onChange={(e) => updateProvider(provider.id, { baseUrl: e.target.value })}
                            placeholder="npx"
                          />
                        </div>
                        <div>
                          <label className="option-label">路由模型名</label>
                          <input
                            className="input-dark"
                            value={provider.defaultModel}
                            onChange={(e) =>
                              updateProvider(provider.id, { defaultModel: e.target.value })
                            }
                          />
                        </div>
                      </div>
                    )}

                    {test && (
                      <div
                        style={{
                          marginTop: 10,
                          fontSize: 12,
                          color: test.ok ? '#7ee3be' : '#f296a8',
                        }}
                      >
                        {test.ok ? '✓ ' : '✗ '}
                        {test.message}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            <div className="backstage-card">
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 18, alignItems: 'center' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
                  <input
                    type="checkbox"
                    checked={draft.lookAheadEnabled}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, lookAheadEnabled: e.target.checked }))
                    }
                  />
                  启用后台静默预拍第 N+1 章（追更秒开）
                </label>

                <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
                  AI 味禁词严格度：
                  <select
                    className="select-dark"
                    style={{ width: 120 }}
                    value={draft.aiBlacklistStrictness}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        aiBlacklistStrictness: e.target.value as 'standard' | 'strict',
                      }))
                    }
                  >
                    <option value="standard">标准门禁</option>
                    <option value="strict">严苛洁癖</option>
                  </select>
                </label>

                <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
                  最大 NG 重拍次数：
                  <input
                    className="input-dark"
                    type="number"
                    min={0}
                    max={5}
                    style={{ width: 70 }}
                    value={draft.maxNgRetries}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        maxNgRetries: Number(e.target.value || 0),
                      }))
                    }
                  />
                </label>
              </div>
            </div>
          </div>
        )}

        {tab === 'routes' && (
          <div>
            <p style={{ fontSize: 13, color: 'var(--text-secondary)', marginTop: 0 }}>
              你可以为不同剧组岗位混搭不同模型：例如让「总导演 / 演员沙箱 / 执笔渲染」使用顶级文笔模型，让「编剧 / 场务状态官 / 毒舌审片官」使用高速低价模型，兼顾文笔与成本。
            </p>
            {(Object.keys(roleLabels) as CrewRole[]).map((role) => {
              const meta = roleLabels[role];
              const route = draft.roleRoutes[role];
              return (
                <div
                  key={role}
                  className="backstage-card"
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '1.3fr 1fr 1fr 0.6fr',
                    gap: 10,
                    alignItems: 'center',
                  }}
                >
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 14 }}>
                      {meta.title}
                      <span
                        className={`tag ${meta.tier === 'creative' ? 'thrill' : 'jade'}`}
                        style={{ marginLeft: 8 }}
                      >
                        {meta.tier === 'creative' ? '核心创意位' : '高速结构位'}
                      </span>
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 3 }}>
                      {meta.desc}
                    </div>
                  </div>
                  <select
                    className="select-dark"
                    value={route.providerId}
                    onChange={(e) => {
                      const chosen = draft.providers.find((p) => p.id === e.target.value);
                      setDraft((prev) => ({
                        ...prev,
                        roleRoutes: {
                          ...prev.roleRoutes,
                          [role]: {
                            ...prev.roleRoutes[role],
                            providerId: e.target.value,
                            model: chosen?.defaultModel || prev.roleRoutes[role].model,
                          },
                        },
                      }));
                    }}
                  >
                    {draft.providers.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name.split('（')[0]}
                      </option>
                    ))}
                  </select>
                  <input
                    className="input-dark"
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
                  <label style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                    <input
                      type="checkbox"
                      checked={route.enablePrefixCache}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          roleRoutes: {
                            ...prev.roleRoutes,
                            [role]: {
                              ...prev.roleRoutes[role],
                              enablePrefixCache: e.target.checked,
                            },
                          },
                        }))
                      }
                    />{' '}
                    缓存
                  </label>
                </div>
              );
            })}
          </div>
        )}

        {tab === 'plugins' && (
          <div>
            <p style={{ fontSize: 13, color: 'var(--text-secondary)', marginTop: 0 }}>
              底层运行于真正的 DeepSeek Harness <code>@deepseek-ai/cordis</code> 插件微内核。以下为当前已热挂载的系统插件与未来扩展插槽：
            </p>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              {plugins.map((plugin) => (
                <div key={plugin.id} className="backstage-card" style={{ marginBottom: 0 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <strong style={{ fontSize: 14 }}>{plugin.name}</strong>
                    <span
                      className={`tag ${
                        plugin.status === 'active' ? 'jade' : 'thrill'
                      }`}
                    >
                      {plugin.status === 'active' ? '运行中' : '预留扩展插槽'}
                    </span>
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)', margin: '4px 0 8px' }}>
                    {plugin.id} · v{plugin.version}
                    {plugin.cordisService ? ` · ctx.${plugin.cordisService}` : ''}
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.55 }}>
                    {plugin.description}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 18 }}>
          <span style={{ fontSize: 12, color: 'var(--text-muted)', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <ShieldCheck size={14} /> 所有配置保存在本地 SQLite，不上传任何第三方服务器
          </span>
          <div style={{ display: 'flex', gap: 10 }}>
            <button className="pill-btn" onClick={onClose}>
              关闭
            </button>
            <button className="pill-btn primary" onClick={handleSaveAll} disabled={saving}>
              <CheckCircle2 size={15} />
              {saving ? '保存中...' : '保存并立即生效'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
