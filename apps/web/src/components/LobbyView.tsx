import React, { useState } from 'react';
import type { StoryProject } from '@novel-harness/contracts';
import { ArrowRight, Trash2 } from 'lucide-react';

interface Props {
  projects: StoryProject[];
  starting: boolean;
  onStartInspiration: (query: string) => void;
  onOpenProject: (projectId: string) => void;
  onDeleteProject: (projectId: string) => void;
}

const CURATED_POSTERS = [
  {
    kicker: '星海 · 孤勇',
    title: '逆天邪神',
    line: '明知前路是整片苍穹的杀意，还是有人甘愿燃尽魂火，替你把天掀开一角。',
    query: '逆天邪神 火星引力 星瞳茉莉',
  },
  {
    kicker: '烟火 · 退路',
    title: '隐杀',
    line: '提过最冷的刀，才最舍不得傍晚菜市场和老街小馆里那一点安稳热气。',
    query: '隐杀 愤怒的香蕉',
  },
  {
    kicker: '雾都 · 余光',
    title: '诡秘之主',
    line: '灰雾之上扮演俯瞰众生的古老神明，人间灯下却只求守住几分寻常体温。',
    query: '诡秘之主 爱潜水的乌贼',
  },
];

export const LobbyView: React.FC<Props> = ({
  projects,
  starting,
  onStartInspiration,
  onOpenProject,
  onDeleteProject,
}) => {
  const [query, setQuery] = useState('');

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = query.trim();
    if (!trimmed || starting) return;
    onStartInspiration(trimmed);
  };

  return (
    <main className="lobby-wrap">
      <section className="lobby-hero">
        <h1 className="lobby-headline">想翻开一本怎样的故事？</h1>
        <p className="lobby-sub">输入一部念念不忘的作品、一位作者、一个角色，或一句停在心里的画面</p>

        <form className="give-anything-box" onSubmit={handleSubmit}>
          <input
            className="give-anything-input"
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="例如：逆天邪神、隐杀、愤怒的香蕉，或“落雪夜里一间旧药铺”…"
            disabled={starting}
          />
          <button
            className="accent-btn"
            type="submit"
            disabled={!query.trim() || starting}
          >
            {starting ? <span className="spinner-ring" /> : <>开启 <ArrowRight size={14} /></>}
          </button>
        </form>
      </section>

      <section>
        <h2 className="section-label">今日拾遗</h2>
        <div className="poster-grid">
          {CURATED_POSTERS.map((poster) => (
            <button
              key={poster.title}
              type="button"
              className="poster-card"
              disabled={starting}
              onClick={() => onStartInspiration(poster.query)}
            >
              <div>
                <div className="poster-kicker">{poster.kicker}</div>
                <h3 className="poster-title">《{poster.title}》</h3>
              </div>
              <p className="poster-line">{poster.line}</p>
            </button>
          ))}
        </div>
      </section>

      {projects.length > 0 && (
        <section>
          <h2 className="section-label">私享书架</h2>
          <div className="shelf-list">
            {projects.map((proj) => (
              <div key={proj.id} className="shelf-row">
                <button
                  type="button"
                  className="shelf-main"
                  onClick={() => onOpenProject(proj.id)}
                >
                  <div className="shelf-title">{proj.title}</div>
                  <p className="shelf-epigraph">{proj.epigraph || proj.logline || '继续阅读'}</p>
                </button>
                <button
                  type="button"
                  className="ghost-btn"
                  title="移出书架"
                  onClick={() => onDeleteProject(proj.id)}
                >
                  <Trash2 size={14} />
                </button>
              </div>
            ))}
          </div>
        </section>
      )}
    </main>
  );
};
