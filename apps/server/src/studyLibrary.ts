import type {
  CuratedPickItem,
  PresentationMode,
  StepTelemetry,
  StoryProject,
} from '@novel-harness/contracts';
import type { CanonStore } from '@novel-harness/canon';

export const DEFAULT_CURATED_PICKS: CuratedPickItem[] = [
  {
    id: 'preset_nitianxieshen',
    kind: 'preset',
    kicker: '星海 · 孤勇',
    title: '逆天邪神',
    line: '明知前路是整片苍穹的杀意，还是有人甘愿燃尽魂火，替你把天掀开一角。',
    query: '逆天邪神 火星引力 星瞳茉莉',
    inspirationKeywords: ['逆天邪神', '火星引力', '星瞳茉莉'],
    addedAt: '2026-01-01T00:00:03.000Z',
  },
  {
    id: 'preset_yinsha',
    kind: 'preset',
    kicker: '烟火 · 退路',
    title: '隐杀',
    line: '提过最冷的刀，才最舍不得傍晚菜市场和老街小馆里那一点安稳热气。',
    query: '隐杀 愤怒的香蕉',
    inspirationKeywords: ['隐杀', '愤怒的香蕉'],
    addedAt: '2026-01-01T00:00:02.000Z',
  },
  {
    id: 'preset_guimizhizhu',
    kind: 'preset',
    kicker: '雾都 · 余光',
    title: '诡秘之主',
    line: '灰雾之上扮演俯瞰众生的古老神明，人间灯下却只求守住几分寻常体温。',
    query: '诡秘之主 爱潜水的乌贼',
    inspirationKeywords: ['诡秘之主', '爱潜水的乌贼'],
    addedAt: '2026-01-01T00:00:01.000Z',
  },
];

const STOP_TOKENS = new Set([
  '的',
  '了',
  '和',
  '与',
  '或',
  '以及',
  '还有',
  '例如',
  '比如',
  '想看',
  '我想看',
  '帮我写',
  '请写',
  '风格',
  '类似',
]);

const INSPIRATION_DELIMITERS = /[\s,，、;；/|·《》〈〉『』“”"「」【】()（）+＋]+/;
const CHINESE_CLAUSE_PARTICLES = new Set(['的', '里', '中', '与', '和', '、', '，', ',', '。', '！', '？']);
const CHINESE_WORDS = new Intl.Segmenter('zh', { granularity: 'word' });

function extractChineseSentenceTags(text: string): string[] | undefined {
  const titles: string[] = [];
  const remainder = text.replace(/《([^《》]+)》|〈([^〈〉]+)〉|『([^『』]+)』/g, (_, a, b, c) => {
    titles.push(a ?? b ?? c);
    return '，';
  });
  const clauses = remainder.split(/[，、,。！？]+/);
  if (/[^\p{Script=Han}，、,。！？]/u.test(remainder) ||
      (!clauses.some((clause) => clause.length > 14) && !(titles.length && remainder.length + titles.join('').length > 14))) {
    return;
  }

  const tags = [...titles];
  for (const clause of clauses) {
    const trimmed = clause.replace(/^(?:(?:我想(?:看|写)?|我希望|想看|想写|帮我写|请写|类似|关于|比如)的?)+/, '');
    let phrase = '';
    for (const { segment } of CHINESE_WORDS.segment(trimmed)) {
      const isParticle = CHINESE_CLAUSE_PARTICLES.has(segment);
      if (isParticle || phrase.length + segment.length > 12) {
        if (phrase.length >= 2 && !STOP_TOKENS.has(phrase)) tags.push(phrase);
        phrase = '';
      }
      if (!isParticle) phrase += segment;
    }
    if (phrase.length >= 2 && !STOP_TOKENS.has(phrase)) tags.push(phrase);
  }

  return [...new Set(tags)].slice(0, 4);
}

export function extractInspirationKeywords(
  query?: string,
  extraWhispers?: string[],
): string[] {
  const sources = [query ?? '', ...(extraWhispers ?? [])];
  const seen = new Set<string>();
  const result: string[] = [];

  for (const raw of sources) {
    const trimmed = raw.trim();
    if (!trimmed) continue;

    const candidates = extractChineseSentenceTags(trimmed) ?? trimmed
      .split(INSPIRATION_DELIMITERS)
      .map((item) => item.trim())
      .filter((item) => item.length > 0 && !STOP_TOKENS.has(item));
    for (const token of candidates) {
      const clean = token.length > 24 ? token.slice(0, 24) : token;
      const key = clean.toLowerCase();
      if (!clean || seen.has(key)) continue;
      seen.add(key);
      result.push(clean);
      if (result.length >= 8) return result;
    }
  }

  return result;
}

export function extractRealModelFromSteps(steps?: StepTelemetry[]): string | undefined {
  if (!steps || steps.length === 0) return undefined;
  const preferred =
    steps.find((s) => s.role === 'prose_renderer' && s.model?.trim()) ??
    steps.find((s) => s.role === 'screenwriter' && s.model?.trim()) ??
    steps.find((s) => s.role === 'empathy_intake' && s.model?.trim()) ??
    steps.find((s) => s.model?.trim());
  return preferred?.model?.trim() || undefined;
}

export function buildCuratedMap(picks: CuratedPickItem[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const item of picks) {
    if (item.kind === 'project' && item.projectId) {
      map.set(item.projectId, item.addedAt);
    }
  }
  return map;
}

export function enrichProjectForDisplay(
  canon: CanonStore,
  project: StoryProject,
  mode: PresentationMode,
  curatedMap?: Map<string, string>,
): StoryProject {
  const realChapterModel = canon.getProjectRealCreatorModel(project.id, project.activeBranchId);
  const creatorModel = realChapterModel || project.creatorModel?.trim() || undefined;
  const chapterCount = canon.getProjectChapterCount(project.id, project.activeBranchId);

  let inspirationKeywords = project.inspirationKeywords?.filter(Boolean);
  if (!inspirationKeywords || inspirationKeywords.length === 0) {
    const fallbackQuery = project.sourceQuery || project.dnaCard?.sourceQuery;
    if (fallbackQuery?.trim()) {
      inspirationKeywords = extractInspirationKeywords(fallbackQuery);
    } else {
      inspirationKeywords = undefined;
    }
  }

  const curatedAt = curatedMap?.get(project.id) ?? project.curatedAt;

  const enriched: StoryProject = {
    ...project,
    creatorModel,
    chapterCount,
    inspirationKeywords,
    curatedAt,
  };

  if (mode !== 'root') {
    enriched.dnaCard = undefined;
    enriched.storyBible = undefined;
  }

  return enriched;
}

export function resolveCuratedPicks(canon: CanonStore): CuratedPickItem[] {
  const stored = canon.getCuratedPicks();
  const base = stored ? structuredClone(stored) : structuredClone(DEFAULT_CURATED_PICKS);
  const resolved: CuratedPickItem[] = [];

  for (const item of base) {
    if (item.kind === 'preset') {
      resolved.push(item);
      continue;
    }
    if (!item.projectId) continue;
    const project = canon.getProject(item.projectId);
    if (!project) continue;

    const enriched = enrichProjectForDisplay(canon, project, 'reader');
    resolved.push({
      ...item,
      title: enriched.title,
      kicker: enriched.customization.worldStage?.trim() || item.kicker || '私享书卷',
      line:
        enriched.epigraph?.trim() ||
        enriched.logline?.trim() ||
        item.line ||
        '继续翻阅你的专属故事',
      inspirationKeywords: enriched.inspirationKeywords,
      creatorModel: enriched.creatorModel,
      chapterCount: enriched.chapterCount,
    });
  }

  return resolved;
}

export function addProjectsToCurated(canon: CanonStore, projectIds: string[]): CuratedPickItem[] {
  const stored = canon.getCuratedPicks();
  const current = stored ? structuredClone(stored) : structuredClone(DEFAULT_CURATED_PICKS);
  const uniqueIds = Array.from(new Set(projectIds.map((id) => id.trim()).filter(Boolean)));
  if (uniqueIds.length === 0) {
    return resolveCuratedPicks(canon);
  }

  const nowBase = Date.now();
  const additions: CuratedPickItem[] = [];
  const addedIdSet = new Set<string>();

  uniqueIds.forEach((projectId, idx) => {
    const project = canon.getProject(projectId);
    if (!project) return;
    const enriched = enrichProjectForDisplay(canon, project, 'reader');
    const addedAt = new Date(nowBase - idx).toISOString();
    additions.push({
      id: `pick_proj_${project.id}`,
      kind: 'project',
      projectId: project.id,
      title: enriched.title,
      kicker: enriched.customization.worldStage?.trim() || '私享书卷',
      line: enriched.epigraph?.trim() || enriched.logline?.trim() || '继续翻阅你的专属故事',
      inspirationKeywords: enriched.inspirationKeywords,
      creatorModel: enriched.creatorModel,
      chapterCount: enriched.chapterCount,
      addedAt,
    });
    addedIdSet.add(project.id);
  });

  if (additions.length === 0) {
    return resolveCuratedPicks(canon);
  }

  const remaining = current.filter(
    (item) => !(item.kind === 'project' && item.projectId && addedIdSet.has(item.projectId)),
  );
  const next = [...additions, ...remaining];
  canon.saveCuratedPicks(next);
  return resolveCuratedPicks(canon);
}

export function removeCuratedPick(
  canon: CanonStore,
  pickIdOrProjectId: string,
): CuratedPickItem[] {
  const stored = canon.getCuratedPicks();
  const current = stored ? structuredClone(stored) : structuredClone(DEFAULT_CURATED_PICKS);
  const next = current.filter(
    (item) => item.id !== pickIdOrProjectId && item.projectId !== pickIdOrProjectId,
  );
  canon.saveCuratedPicks(next);
  return resolveCuratedPicks(canon);
}

export function sanitizeExportFilename(title: string): string {
  const cleaned = title
    .replace(/[\\/:*?"<>|\r\n]+/g, '_')
    .trim()
    .slice(0, 60);
  return `${cleaned || 'story'}.txt`;
}

export function buildProjectExportTxt(
  canon: CanonStore,
  projectId: string,
  branchId?: string,
): { filename: string; content: string; chapterCount: number } | null {
  const project = canon.getProject(projectId);
  if (!project) return null;

  const targetBranchId = branchId || project.activeBranchId;
  const branch = canon.getBranch(targetBranchId);
  const chapters = canon.getChapterLineage(targetBranchId);
  const enriched = enrichProjectForDisplay(canon, project, 'reader');

  const lines: string[] = [];
  lines.push(`《${enriched.title}》`);
  if (enriched.epigraph || enriched.logline) {
    lines.push(enriched.epigraph || enriched.logline);
  }
  lines.push('');

  if (enriched.creatorModel) {
    lines.push(`创作者：${enriched.creatorModel}`);
  }
  if (enriched.inspirationKeywords && enriched.inspirationKeywords.length > 0) {
    lines.push(`灵感词：${enriched.inspirationKeywords.join(' · ')}`);
  }
  if (branch && branch.name && branch.name !== '主线') {
    lines.push(`时间线分支：${branch.name}`);
  }
  lines.push(`已收章节：共 ${chapters.length} 章`);
  lines.push('');

  if (chapters.length === 0) {
    lines.push('（当前尚无已生成正文）');
  } else {
    for (const ch of chapters) {
      lines.push('========================================');
      lines.push('');
      lines.push(ch.title || `第${ch.chapterNumber}章`);
      lines.push('');
      lines.push(ch.content.trim());
      lines.push('');
    }
  }

  return {
    filename: sanitizeExportFilename(enriched.title),
    content: lines.join('\n').trimEnd() + '\n',
    chapterCount: chapters.length,
  };
}
