import React, { useState } from 'react';
import type { ProjectDetailResponse } from '@novel-harness/contracts';
import { ArrowLeft, Clapperboard, RefreshCw, Sparkles } from 'lucide-react';
import { api } from '../api';

interface Props {
  detail: ProjectDetailResponse;
  onBackLobby: () => void;
  onUpdated: (next: ProjectDetailResponse) => void;
  onNotify: (msg: string) => void;
}

export const PilotView: React.FC<Props> = ({
  detail,
  onBackLobby,
  onUpdated,
  onNotify,
}) => {
  const options = detail.project.latestPilotBatch?.options ?? [];
  const [activeIndex, setActiveIndex] = useState(0);
  const [feedback, setFeedback] = useState('');
  const [reshooting, setReshooting] = useState(false);
  const [selecting, setSelecting] = useState(false);

  const activePilot = options[activeIndex] ?? options[0];

  const handleReshoot = async () => {
    setReshooting(true);
    try {
      const res = await api.reshootPilots(detail.project.id, feedback.trim() || undefined);
      onUpdated(res.detail);
      setActiveIndex(0);
      setFeedback('');
      onNotify('导演已按新视角重拍 3 版试片！');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '重拍试片失败');
    } finally {
      setReshooting(false);
    }
  };

  const handleSelect = async () => {
    if (!activePilot) return;
    setSelecting(true);
    try {
      const next = await api.selectPilot(detail.project.id, activePilot.id);
      onUpdated(next);
      onNotify('已选定开场！剧组已正式开机并在后台为您预拍第 2 章');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '开拍失败');
    } finally {
      setSelecting(false);
    }
  };

  return (
    <div className="pilot-wrap">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 22 }}>
        <button className="pill-btn" onClick={onBackLobby}>
          <ArrowLeft size={15} /> 返回选品大厅
        </button>
        <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
          《{detail.project.title}》 · 先品鉴 3 版不同切入视角的试片，看上头再正式开拍
        </span>
      </div>

      <div className="pilot-tabs">
        {options.map((opt, idx) => (
          <button
            key={opt.id}
            className={`pilot-tab ${idx === activeIndex ? 'active' : ''}`}
            onClick={() => setActiveIndex(idx)}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
              <span className="tag thrill">{opt.angleLabel}</span>
              <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>约 {opt.wordCount} 字</span>
            </div>
            <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 6 }}>{opt.title}</div>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
              {opt.directorPitch}
            </div>
          </button>
        ))}
      </div>

      {activePilot && (
        <div className="pilot-stage">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 18 }}>
            <div>
              <span style={{ fontSize: 12, color: '#9e6b14', fontWeight: 700 }}>
                {activePilot.angleLabel} · 导演切入点
              </span>
              <h2 style={{ margin: '6px 0 0', fontFamily: 'var(--font-serif)', fontSize: 25 }}>
                {activePilot.title}
              </h2>
            </div>
            <button
              className="pill-btn primary"
              onClick={() => void handleSelect()}
              disabled={selecting}
              style={{ padding: '12px 24px', fontSize: 15 }}
            >
              {selecting ? <span className="spinner" /> : <Clapperboard size={16} />}
              {selecting ? '剧组开机排演第 1 章...' : '就按这版开拍！'}
            </button>
          </div>

          <div
            style={{
              padding: '12px 16px',
              borderRadius: 12,
              background: 'rgba(180, 120, 40, 0.1)',
              fontSize: 13,
              color: '#5d472c',
              marginBottom: 24,
            }}
          >
            <strong>导演画外音：</strong>
            {activePilot.directorPitch}
          </div>

          <div className="pilot-excerpt">{activePilot.excerpt}</div>

          <div
            style={{
              marginTop: 24,
              padding: '14px 18px',
              borderRadius: 12,
              borderLeft: '3px solid #d96b38',
              background: 'rgba(217, 107, 56, 0.08)',
              fontSize: 14,
              color: '#4f3622',
            }}
          >
            <strong>试片悬念钩子：</strong>
            {activePilot.hookLine}
          </div>
        </div>
      )}

      {/* Re-shoot with quick complaint */}
      <div
        className="backstage-card"
        style={{
          marginTop: 22,
          display: 'flex',
          gap: 10,
          alignItems: 'center',
          flexWrap: 'wrap',
        }}
      >
        <Sparkles size={16} style={{ color: 'var(--accent-gold)' }} />
        <input
          className="input-dark"
          style={{ flex: 1, minWidth: 240 }}
          value={feedback}
          onChange={(e) => setFeedback(e.target.value)}
          placeholder="三版都不够带感？随口吐槽一句（例如：开局太憋屈了，主角再硬气一点）…"
        />
        <button
          className="pill-btn"
          onClick={() => void handleReshoot()}
          disabled={reshooting}
        >
          {reshooting ? <span className="spinner" /> : <RefreshCw size={14} />}
          {reshooting ? '重拍三版中...' : '换一批切入点'}
        </button>
      </div>
    </div>
  );
};
