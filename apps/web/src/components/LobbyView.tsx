import React, { useState } from 'react';
import type {
  BookDnaCard,
  CrewPreset,
  HookCard,
  StoryCustomization,
  StoryProject,
} from '@novel-harness/contracts';
import { BookOpen, Clapperboard, Flame, Search, Sparkles, Trash2, X } from 'lucide-react';
import { api } from '../api';

interface Props {
  hooks: HookCard[];
  presets: CrewPreset[];
  projects: StoryProject[];
  onOpenProject: (projectId: string) => void;
  onProjectCreated: (projectId: string) => void;
  onDeleteProject: (projectId: string) => void;
  onNotify: (msg: string) => void;
}

const WORLD_STAGES = ['东方玄幻', '古代权谋', '现代豪门', '赛博都市', '西幻奇谈'];
const TENSIONS = ['宿敌拉扯', '双向奔赴', '病娇独占', '群像修罗场'];
const SWEET_ANGST = ['极致爽甜', '先极致委屈再十倍奉还', '刀里找糖意难平'];

export const LobbyView: React.FC<Props> = ({
  hooks,
  presets,
  projects,
  onOpenProject,
  onProjectCreated,
  onDeleteProject,
  onNotify,
}) => {
  const [query, setQuery] = useState('');
  const [decoding, setDecoding] = useState(false);
  const [dnaCard, setDnaCard] = useState<BookDnaCard | null>(null);
  const [dnaTweaks, setDnaTweaks] = useState<string[]>([]);
  const [dnaPresetId, setDnaPresetId] = useState<string>('xuanhuan_passion');

  // Lightweight AI-photo-studio-style customization modal for Hook cards
  const [selectedHook, setSelectedHook] = useState<HookCard | null>(null);
  const [hookCustom, setHookCustom] = useState<StoryCustomization | null>(null);
  const [launching, setLaunching] = useState(false);

  const handleDecode = async (inputQuery?: string) => {
    const q = (inputQuery ?? query).trim();
    if (!q) {
      onNotify('请输入一本让你念念不忘的书名、角色或名场面');
      return;
    }
    setQuery(q);
    setDecoding(true);
    try {
      const res = await api.decodeDna(q);
      setDnaCard(res.dnaCard);
      setDnaTweaks(
        res.dnaCard.recommendedTweaks.filter((t) => t.defaultChecked).map((t) => t.label),
      );
      setDnaPresetId(res.dnaCard.suggestedCustomization.presetId);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'DNA 解码失败');
    } finally {
      setDecoding(false);
    }
  };

  const openHookStudio = (hook: HookCard) => {
    setSelectedHook(hook);
    setHookCustom({
      worldStage: hook.worldStage,
      relationshipTension: hook.relationshipTension,
      sweetAngstRatio: hook.sweetAngstRatio,
      mode: hook.mode,
      presetId: hook.defaultPresetId,
      tweaks: [],
      customWish: '',
    });
  };

  const launchFromHook = async () => {
    if (!selectedHook || !hookCustom) return;
    setLaunching(true);
    try {
      const detail = await api.createFromHook({
        hookId: selectedHook.id,
        customization: hookCustom,
      });
      setSelectedHook(null);
      onProjectCreated(detail.project.id);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '开拍失败');
    } finally {
      setLaunching(false);
    }
  };

  const launchFromDna = async () => {
    if (!dnaCard) return;
    setLaunching(true);
    try {
      const detail = await api.createFromDna({
        dnaCard,
        customization: {
          ...dnaCard.suggestedCustomization,
          presetId: dnaPresetId,
          tweaks: dnaTweaks,
        },
      });
      setDnaCard(null);
      onProjectCreated(detail.project.id);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '开拍失败');
    } finally {
      setLaunching(false);
    }
  };

  const toggleDnaTweak = (label: string) => {
    setDnaTweaks((prev) =>
      prev.includes(label) ? prev.filter((item) => item !== label) : [...prev, label],
    );
  };

  return (
    <div className="lobby-wrap">
      {/* Hero + Minimal Book DNA Decoder */}
      <section className="hero-section">
        <div className="hero-eyebrow">
          <Sparkles size={13} /> 无需写一个字 · AI 六人专业剧组实时排演你的私享连载
        </div>
        <h1 className="hero-title">挑一个让你心痒的开局，剩下的交给剧组</h1>
        <p className="hero-desc">
          像挑 AI 写真或点播剧集一样点选爽点，或丢入一本念念不忘的书名——先看 3 版高燃试片，看爽了再开拍连载。
        </p>

        <div className="dna-search-box">
          <Search size={18} style={{ color: 'var(--text-muted)', alignSelf: 'center', marginLeft: 10 }} />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void handleDecode();
            }}
            placeholder="告诉我一本让你念念不忘的书 / 角色 / 名场面（例如：逆天邪神 火星引力）"
          />
          <button
            className="pill-btn primary"
            onClick={() => void handleDecode()}
            disabled={decoding}
            style={{ borderRadius: 12, padding: '10px 20px' }}
          >
            {decoding ? <span className="spinner" /> : <Sparkles size={15} />}
            {decoding ? '解码 DNA...' : '解码书魂'}
          </button>
        </div>

        <div className="quick-examples">
          <span>试试老书友常点：</span>
          {['逆天邪神 火星引力', '诡秘之主', '庆余年'].map((sample) => (
            <button
              key={sample}
              className="chip-btn"
              onClick={() => void handleDecode(sample)}
              disabled={decoding}
            >
              《{sample.split(' ')[0]}》
            </button>
          ))}
        </div>
      </section>

      {/* Decoded Book DNA Card */}
      {dnaCard && (
        <section className="dna-panel">
          <div className="dna-header">
            <div>
              <span className="tag thrill">懂哥式作品 DNA 卡</span>
              <h2 style={{ margin: '8px 0 4px', fontFamily: 'var(--font-serif)', fontSize: 24 }}>
                {dnaCard.bookTitle}
              </h2>
            </div>
            <button className="pill-btn" onClick={() => setDnaCard(null)}>
              <X size={15} /> 收起
            </button>
          </div>

          <div className="dna-poison">
            <strong>核心情绪毒药：</strong>
            {dnaCard.emotionalPoison}
          </div>

          <div className="dna-grid">
            {dnaCard.classicHooks.map((anchor) => (
              <div key={anchor.id} className="dna-anchor-card">
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
                  <strong style={{ fontSize: 14 }}>{anchor.label}</strong>
                  <span className={`tag ${anchor.type}`}>
                    {anchor.type === 'thrill' ? '经典爽点' : '刻骨意难平'}
                  </span>
                </div>
                <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.6 }}>
                  {anchor.description}
                </div>
              </div>
            ))}
          </div>

          <div style={{ marginBottom: 16 }}>
            <span className="option-label">底层规则骨架：</span>
            <div className="chip-row">
              {dnaCard.worldRuleSkeleton.map((rule, idx) => (
                <span key={idx} className="choice-chip" style={{ cursor: 'default' }}>
                  {rule}
                </span>
              ))}
            </div>
          </div>

          <div style={{ marginBottom: 18 }}>
            <span className="option-label">一键口味微调（默认已选最上头配方）：</span>
            <div className="chip-row">
              {dnaCard.recommendedTweaks.map((tw) => {
                const checked = dnaTweaks.includes(tw.label);
                return (
                  <button
                    key={tw.id}
                    className={`choice-chip ${checked ? 'selected' : ''}`}
                    onClick={() => toggleDnaTweak(tw.label)}
                  >
                    {checked ? '✓ ' : '+ '}
                    {tw.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 12,
              paddingTop: 14,
              borderTop: '1px solid var(--border-subtle)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>剧组配方：</span>
              {presets.map((p) => (
                <button
                  key={p.id}
                  className={`chip-btn ${dnaPresetId === p.id ? 'active' : ''}`}
                  onClick={() => setDnaPresetId(p.id)}
                >
                  {p.name.replace('剧组', '')}
                </button>
              ))}
            </div>

            <button
              className="pill-btn primary"
              onClick={() => void launchFromDna()}
              disabled={launching}
              style={{ padding: '11px 24px', fontSize: 14 }}
            >
              {launching ? <span className="spinner" /> : <Clapperboard size={16} />}
              {launching ? '剧组正在试拍三版开场...' : '立即试拍三版高燃开场 →'}
            </button>
          </div>
        </section>
      )}

      {/* Existing Bookshelf Strip */}
      {projects.length > 0 && (
        <section style={{ marginBottom: 38 }}>
          <div className="section-header">
            <h2 className="section-title">我的在追私享剧场</h2>
            <span className="section-sub">随时回到上次追更的章节与平行宇宙</span>
          </div>
          <div className="shelf-grid">
            {projects.map((proj) => (
              <div key={proj.id} className="shelf-card">
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                    <strong style={{ fontFamily: 'var(--font-serif)', fontSize: 17 }}>
                      {proj.title}
                    </strong>
                    <button
                      className="chip-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeleteProject(proj.id);
                      }}
                      title="移出书架"
                      style={{ padding: '4px 7px' }}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                  <p style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.55, margin: '8px 0 0' }}>
                    {proj.logline.slice(0, 72)}...
                  </p>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                    {proj.customization.worldStage} · {proj.customization.relationshipTension}
                  </span>
                  <button
                    className="pill-btn primary"
                    onClick={() => onOpenProject(proj.id)}
                    style={{ padding: '6px 14px', fontSize: 12 }}
                  >
                    <BookOpen size={13} />
                    {proj.selectedPilot ? '继续追更' : '去挑试片'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Hook Blind-Box Wall */}
      <section>
        <div className="section-header">
          <h2 className="section-title">鱼钩盲盒墙 · 点选即拍</h2>
          <span className="section-sub">挑一个心头好名场面，3 次点击内奉上 3 版试片</span>
        </div>

        <div className="hook-grid">
          {hooks.map((hook) => (
            <article
              key={hook.id}
              className="hook-card"
              onClick={() => openHookStudio(hook)}
            >
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span className="tag thrill">
                    <Flame size={11} style={{ marginRight: 3, verticalAlign: -1 }} />
                    {hook.badge}
                  </span>
                  <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{hook.worldStage}</span>
                </div>
                <h3 className="hook-card-title">{hook.title}</h3>
                <p className="hook-card-subtitle">{hook.subtitle}</p>
                <p className="hook-card-tagline">{hook.tagline}</p>
              </div>

              <div className="hook-meta">
                <span>
                  {hook.relationshipTension} · {hook.sweetAngstRatio}
                </span>
                <span style={{ color: 'var(--accent-gold)', fontWeight: 600 }}>定制开拍 →</span>
              </div>
            </article>
          ))}
        </div>
      </section>

      {/* Photo-Studio Style Quick Customization Modal */}
      {selectedHook && hookCustom && (
        <div className="modal-backdrop" onClick={() => setSelectedHook(null)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 16 }}>
              <div>
                <span className="tag thrill">{selectedHook.badge}</span>
                <h2 style={{ margin: '8px 0 4px', fontFamily: 'var(--font-serif)', fontSize: 24 }}>
                  {selectedHook.title}
                </h2>
                <p style={{ margin: 0, fontSize: 13, color: 'var(--text-secondary)' }}>
                  {selectedHook.samplePremise}
                </p>
              </div>
              <button className="pill-btn" onClick={() => setSelectedHook(null)}>
                <X size={15} />
              </button>
            </div>

            <div className="option-group">
              <span className="option-label">1. 世界舞台</span>
              <div className="chip-row">
                {WORLD_STAGES.map((stage) => (
                  <button
                    key={stage}
                    className={`choice-chip ${hookCustom.worldStage === stage ? 'selected' : ''}`}
                    onClick={() => setHookCustom({ ...hookCustom, worldStage: stage })}
                  >
                    {stage}
                  </button>
                ))}
              </div>
            </div>

            <div className="option-group">
              <span className="option-label">2. 关系张力</span>
              <div className="chip-row">
                {TENSIONS.map((t) => (
                  <button
                    key={t}
                    className={`choice-chip ${hookCustom.relationshipTension === t ? 'selected' : ''}`}
                    onClick={() => setHookCustom({ ...hookCustom, relationshipTension: t })}
                  >
                    {t}
                  </button>
                ))}
              </div>
            </div>

            <div className="option-group">
              <span className="option-label">3. 糖刀配比</span>
              <div className="chip-row">
                {SWEET_ANGST.map((ratio) => (
                  <button
                    key={ratio}
                    className={`choice-chip ${hookCustom.sweetAngstRatio === ratio ? 'selected' : ''}`}
                    onClick={() => setHookCustom({ ...hookCustom, sweetAngstRatio: ratio })}
                  >
                    {ratio}
                  </button>
                ))}
              </div>
            </div>

            <div className="option-group">
              <span className="option-label">4. 选用剧组配方</span>
              <div className="chip-row">
                {presets.map((p) => (
                  <button
                    key={p.id}
                    className={`choice-chip ${hookCustom.presetId === p.id ? 'selected' : ''}`}
                    onClick={() => setHookCustom({ ...hookCustom, presetId: p.id })}
                  >
                    {p.name}
                  </button>
                ))}
              </div>
            </div>

            <div className="option-group">
              <span className="option-label">可选：顺嘴给导演塞一句偏心要求（可留空）</span>
              <input
                className="input-dark"
                value={hookCustom.customWish || ''}
                onChange={(e) => setHookCustom({ ...hookCustom, customWish: e.target.value })}
                placeholder="例如：主角嘴巴毒一点、千万别原谅反派、配角戏份有趣些…"
              />
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 22 }}>
              <button className="pill-btn" onClick={() => setSelectedHook(null)}>
                再看看别的
              </button>
              <button
                className="pill-btn primary"
                onClick={() => void launchFromHook()}
                disabled={launching}
                style={{ padding: '10px 22px', fontSize: 14 }}
              >
                {launching ? <span className="spinner" /> : <Clapperboard size={16} />}
                {launching ? '剧组正在排演三版试片...' : '一键试拍三版开场 →'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
