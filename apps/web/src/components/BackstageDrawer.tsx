import React, { useState } from 'react';
import type {
  ChapterNode,
  CrewPreset,
  ProjectDetailResponse,
} from '@novel-harness/contracts';
import {
  Activity,
  Bookmark,
  GitBranch,
  Lock,
  Pin,
  Settings2,
  Users,
  X,
} from 'lucide-react';
import { api } from '../api';

interface Props {
  detail: ProjectDetailResponse;
  currentChapter?: ChapterNode;
  presets: CrewPreset[];
  onClose: () => void;
  onUpdated: (next: ProjectDetailResponse) => void;
  onOpenStudioConsole: () => void;
  onNotify: (msg: string) => void;
}

export const BackstageDrawer: React.FC<Props> = ({
  detail,
  currentChapter,
  presets,
  onClose,
  onUpdated,
  onOpenStudioConsole,
  onNotify,
}) => {
  const [tab, setTab] = useState<'cast' | 'beats' | 'branches' | 'blackbox'>('cast');
  const [beatInput, setBeatInput] = useState('');
  const [beatWithin, setBeatWithin] = useState(4);
  const [busy, setBusy] = useState(false);

  const snapshot = detail.activeSnapshot;

  const handlePinBeat = async () => {
    if (!beatInput.trim()) return;
    setBusy(true);
    try {
      const next = await api.pinFutureBeat(detail.project.id, beatInput.trim(), beatWithin);
      onUpdated(next);
      setBeatInput('');
      onNotify(`已空投未来名场面，导演将在未来 ${beatWithin} 章内顺滑铺垫引爆！`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '空投失败');
    } finally {
      setBusy(false);
    }
  };

  const handleSwitchBranch = async (branchId: string) => {
    setBusy(true);
    try {
      const next = await api.switchBranch(detail.project.id, branchId);
      onUpdated(next);
      onNotify('已切换世界线，世界状态机已精确同步至该分支快照');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '切换分支失败');
    } finally {
      setBusy(false);
    }
  };

  const handleSwitchPreset = async (presetId: string) => {
    setBusy(true);
    try {
      const next = await api.switchPreset(detail.project.id, presetId);
      onUpdated(next);
      onNotify('已切换剧组文风配方包，后续章节将采用新风格排演');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '切换失败');
    } finally {
      setBusy(false);
    }
  };

  const handleQuickPatchAffection = async (charId: string, delta: number, current: number) => {
    try {
      const next = await api.patchCharacter(detail.project.id, charId, {
        affection: Math.max(-100, Math.min(100, current + delta)),
      });
      onUpdated(next);
      onNotify('已微调角色状态并同步至世界状态机');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '修改失败');
    }
  };

  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <aside className="drawer-panel" onClick={(e) => e.stopPropagation()}>
        <div
          style={{
            padding: '18px 20px 14px',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            borderBottom: '1px solid var(--border-subtle)',
          }}
        >
          <div>
            <strong style={{ fontSize: 16, fontFamily: 'var(--font-serif)' }}>
              总导演后台 · 剧组白板
            </strong>
            <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
              确定性世界状态机 · 当前位于第 {snapshot.chapterNumber} 章 · 张力 {snapshot.tensionLevel}/100
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="pill-btn" onClick={onOpenStudioConsole} title="切换底层模型">
              <Settings2 size={14} /> 换模型
            </button>
            <button className="pill-btn" onClick={onClose} aria-label="收起后台">
              <X size={15} />
            </button>
          </div>
        </div>

        <div className="drawer-tabs">
          <button
            className={`drawer-tab ${tab === 'cast' ? 'active' : ''}`}
            onClick={() => setTab('cast')}
          >
            <Users size={13} style={{ marginRight: 5, verticalAlign: -2 }} />
            人物卡
          </button>
          <button
            className={`drawer-tab ${tab === 'beats' ? 'active' : ''}`}
            onClick={() => setTab('beats')}
          >
            <Bookmark size={13} style={{ marginRight: 5, verticalAlign: -2 }} />
            伏笔与空投
          </button>
          <button
            className={`drawer-tab ${tab === 'branches' ? 'active' : ''}`}
            onClick={() => setTab('branches')}
          >
            <GitBranch size={13} style={{ marginRight: 5, verticalAlign: -2 }} />
            平行宇宙 ({detail.branches.length})
          </button>
          <button
            className={`drawer-tab ${tab === 'blackbox' ? 'active' : ''}`}
            onClick={() => setTab('blackbox')}
          >
            <Activity size={13} style={{ marginRight: 5, verticalAlign: -2 }} />
            剧组黑匣子
          </button>
        </div>

        <div className="drawer-body">
          {tab === 'cast' && (
            <div>
              {snapshot.characters.map((char) => {
                const knownSecrets = snapshot.secrets.filter((s) =>
                  char.knownSecretIds.includes(s.id) || s.revealedToAll,
                );
                return (
                  <div key={char.id} className="backstage-card">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <div>
                        <strong style={{ fontSize: 15 }}>{char.name}</strong>
                        <span className="tag thrill" style={{ marginLeft: 8 }}>
                          {char.role}
                        </span>
                        <span className="tag jade" style={{ marginLeft: 6 }}>
                          {char.aliveStatus}
                        </span>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                        好感 {char.affection}
                        <button
                          className="chip-btn"
                          style={{ padding: '2px 7px' }}
                          onClick={() => void handleQuickPatchAffection(char.id, 10, char.affection)}
                        >
                          +10
                        </button>
                        <button
                          className="chip-btn"
                          style={{ padding: '2px 7px' }}
                          onClick={() => void handleQuickPatchAffection(char.id, -10, char.affection)}
                        >
                          -10
                        </button>
                      </div>
                    </div>

                    <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 8, lineHeight: 1.7 }}>
                      <div>📍 当前位置：{char.location}</div>
                      <div>👘 穿着外观：{char.outfit}</div>
                      <div>🎒 持有道具：{char.heldItems.join('、') || '无'}</div>
                      <div>🩹 伤势记录：{char.injuries.join('、') || '完好'}</div>
                      <div>🎭 隐秘动机（仅该演员沙箱可见）：{char.privateAgenda}</div>
                      <div style={{ marginTop: 4 }}>
                        <Lock size={11} style={{ verticalAlign: -1, marginRight: 4, color: 'var(--accent-gold)' }} />
                        掌握秘密：{knownSecrets.map((s) => `「${s.title}」`).join(' ') || '暂无'}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {tab === 'beats' && (
            <div>
              <div className="backstage-card">
                <strong style={{ fontSize: 14, display: 'flex', alignItems: 'center', gap: 6 }}>
                  <Pin size={14} style={{ color: 'var(--accent-gold)' }} /> 空投未来名场面
                </strong>
                <p style={{ fontSize: 12, color: 'var(--text-muted)', margin: '6px 0 10px' }}>
                  往未来剧情路线图里钉一张纸条，导演和编剧会自动把前面几章的逻辑顺滑接过去。
                </p>
                <textarea
                  className="textarea-dark"
                  rows={2}
                  value={beatInput}
                  onChange={(e) => setBeatInput(e.target.value)}
                  placeholder="例如：未来 4 章内安排一场雨夜重逢，让对方无意看到旧伤疤"
                />
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 10 }}>
                  <label style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                    目标兑现窗口：未来
                    <input
                      className="input-dark"
                      type="number"
                      min={1}
                      max={10}
                      value={beatWithin}
                      onChange={(e) => setBeatWithin(Number(e.target.value || 4))}
                      style={{ width: 56, margin: '0 6px', display: 'inline-block' }}
                    />
                    章内
                  </label>
                  <button
                    className="pill-btn primary"
                    onClick={() => void handlePinBeat()}
                    disabled={busy || !beatInput.trim()}
                  >
                    钉入路线图
                  </button>
                </div>
              </div>

              {snapshot.futureBeats.length > 0 && (
                <div style={{ marginBottom: 16 }}>
                  <span className="option-label">已钉入的未来名场面</span>
                  {snapshot.futureBeats.map((beat) => (
                    <div key={beat.id} className="backstage-card">
                      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                        <strong style={{ fontSize: 13 }}>{beat.instruction}</strong>
                        <span className={`tag ${beat.status === 'completed' ? 'jade' : 'thrill'}`}>
                          {beat.status === 'completed'
                            ? `第${beat.completedChapter}章已兑现`
                            : beat.status === 'weaving'
                              ? '铺垫中'
                              : '待排期'}
                        </span>
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 5 }}>
                        第 {beat.pinnedAtChapter} 章空投 · 预期 {beat.targetWithinChapters} 章内引爆
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <div>
                <span className="option-label">未回收伏笔账本 ({snapshot.foreshadowing.length})</span>
                {snapshot.foreshadowing.map((fs) => (
                  <div key={fs.id} className="backstage-card">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <strong style={{ fontSize: 13 }}>{fs.title}</strong>
                      <span className={`tag ${fs.status === 'resolved' ? 'jade' : 'regret'}`}>
                        {fs.status === 'resolved' ? `第${fs.resolvedChapter}章已回收` : `第${fs.plantedChapter}章埋设`}
                      </span>
                    </div>
                    <p style={{ fontSize: 12, color: 'var(--text-secondary)', margin: '6px 0 0', lineHeight: 1.55 }}>
                      {fs.description}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          )}

          {tab === 'branches' && (
            <div>
              <p style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 0 }}>
                所有分支共享 SQLite 事件溯源底座，切换平行宇宙时，人物生死、道具与秘密账本精确回溯到对应世界线。
              </p>
              {detail.branches.map((br) => {
                const isActive = br.id === detail.project.activeBranchId;
                return (
                  <div
                    key={br.id}
                    className="backstage-card"
                    style={{
                      borderColor: isActive ? 'var(--accent-gold)' : undefined,
                      background: isActive ? 'rgba(229, 169, 76, 0.08)' : undefined,
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <div>
                        <strong style={{ fontSize: 14 }}>{br.name}</strong>
                        {isActive && (
                          <span className="tag jade" style={{ marginLeft: 8 }}>
                            当前所在世界线
                          </span>
                        )}
                      </div>
                      {!isActive && (
                        <button
                          className="pill-btn primary"
                          style={{ padding: '5px 12px', fontSize: 12 }}
                          onClick={() => void handleSwitchBranch(br.id)}
                          disabled={busy}
                        >
                          切回这条线
                        </button>
                      )}
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 6 }}>
                      {br.forkFromChapterNumber > 0
                        ? `从第 ${br.forkFromChapterNumber} 章分叉 · 假设：${br.forkHypothesis}`
                        : '故事初始主时间线'}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {tab === 'blackbox' && (
            <div>
              <div className="backstage-card">
                <span className="option-label">当前剧组配方切换（热生效）</span>
                <div className="chip-row">
                  {presets.map((p) => (
                    <button
                      key={p.id}
                      className={`choice-chip ${detail.project.activePresetId === p.id ? 'selected' : ''}`}
                      onClick={() => void handleSwitchPreset(p.id)}
                      disabled={busy}
                    >
                      {p.name}
                    </button>
                  ))}
                </div>
              </div>

              {currentChapter && (
                <>
                  <div className="backstage-card">
                    <strong style={{ fontSize: 14 }}>本章质检与性能账单（第 {currentChapter.chapterNumber} 章）</strong>
                    <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 8, lineHeight: 1.8 }}>
                      <div>审片评分：{currentChapter.criticReport.score} / 5.0（{currentChapter.criticReport.passed ? '放行' : '告警'}）</div>
                      <div>AI 禁词黑名单命中：{currentChapter.criticReport.blacklistHits.length} 次</div>
                      <div>后台 NG 重拍次数：{currentChapter.telemetry.ngRetries} 次</div>
                      <div>
                        总耗时：{currentChapter.telemetry.totalLatencyMs} ms · 前缀缓存命中率：
                        {Math.round(currentChapter.telemetry.prefixCacheHitRate * 100)}% · 预估成本：¥
                        {currentChapter.telemetry.totalCostCnyEst.toFixed(4)}
                      </div>
                      <div>审片评语：{currentChapter.criticReport.feedback}</div>
                    </div>
                  </div>

                  <span className="option-label">演员信息隔离排练室审计实录</span>
                  {currentChapter.rehearsalTurns.map((turn, idx) => (
                    <div key={`${turn.actorId}_${idx}`} className="backstage-card">
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <strong style={{ fontSize: 13 }}>{turn.actorName}</strong>
                        <span className="tag jade">
                          已物理屏蔽 {turn.isolationAudit.excludedSecretIds.length} 条他角秘密 ·{' '}
                          {turn.isolationAudit.excludedAgendaActorIds.length} 份私密动机
                        </span>
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 8, lineHeight: 1.65 }}>
                        <div>台词：{turn.spokenDialogue}</div>
                        <div>潜台词：{turn.subtext}</div>
                        <div style={{ color: '#f296a8' }}>内心 OS：{turn.hiddenThought}</div>
                      </div>
                    </div>
                  ))}
                </>
              )}
            </div>
          )}
        </div>
      </aside>
    </div>
  );
};
