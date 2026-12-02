import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoryWorkspaceSnapshot } from '@novel-harness/contracts';
import {
  assessBookVoiceEstablishment,
  buildReferenceBundle,
  extractPublicCatalogQueries,
  isCatalogMetaItem,
  isOriginalCalibrationItem,
  lookupOnlineCatalogMeta,
  normalizeWorkspaceReferenceItems,
  resolveWriterContextBudgetTokens,
  storyCrewBundlePlugin,
  type ScribeVolumeTransitionSignal,
} from '@novel-harness/crew';
import { NovelHarnessKernel, type ModelInvocationRequest } from '@novel-harness/kernel';
import { extractInspirationKeywords } from '../apps/server/src/studyLibrary.js';
import { packReaderPages } from '../apps/web/src/components/ReaderView.js';

const PUBLIC_QUERY = '逆天邪神 火星引力 星瞳茉莉 彼岸修罗';
const EXPECTED_QUERIES = ['逆天邪神', '逆天邪神 火星引力'];
const EXEMPLAR_PLUGIN = 'crew.empathy-intake.craft-exemplar';
const protagonist = '许问秋';
const craftText = [
  '【样带一·节奏与气韵】',
  '水滴敲在搪瓷碗沿。送信人推门进来，鞋尖的雪已经化了，脚背上还留着一道湿印。'.repeat(5),
  '【样带二·对话与张力】',
  '邮差把沾泥的袋子放在木台上。“你说没见过他。”他用指甲刮去铜牌上的蜡，“那是谁替他签的字？”'.repeat(5),
].join('\n');
const intakeJson = JSON.stringify({
  bookTitle: '渡口余灯',
  epigraph: '雾里还亮着一盏灯。',
  worldStage: '现代都市',
  soulMd: `沿河城市缓慢醒来，读者逐步看见${protagonist}如何在新的生活秩序中找回判断力。`.repeat(3),
  creativeBrief: '保留余韵，让停顿落在动作之间。重要转折需要有预先留下的细节，允许不经解释的误会在几章之后才被解开。',
  initialCodex: [{ category: 'character', title: protagonist, summary: '独自回到城里。', alwaysActive: true }],
});

async function openKernel() {
  const kernel = new NovelHarnessKernel({ dbPath: ':memory:' });
  await kernel.ctx.plugin(storyCrewBundlePlugin);
  await kernel.start();
  kernel.router.updateConfig({ lookAheadEnabled: false, pipelineVersion: 'v3', activeProfile: 'webnovel-flow' });
  return kernel;
}

function workspaceWithSummaries(count: number): StoryWorkspaceSnapshot {
  return {
    version: 3,
    soulMd: '原创连载',
    codex: [{
      id: 'resolved',
      category: 'thread_anchor',
      title: '旧钞票',
      aliases: [],
      summary: '失物已认领',
      status: 'resolved',
      alwaysActive: false,
      introducedChapter: 1,
      lastMentionedChapter: 1,
    }],
    volumeMilestonesMd: '',
    recentSummaries: Array.from({ length: count }, (_, index) => ({
      chapterNumber: index + 1,
      title: `第${index + 1}章`,
      summary: '送信人找到了改建前的地址。',
    })),
    recentProseWindowChapters: 2,
    whisperMd: '',
    pendingReaderNotes: [],
  };
}

function extraction(volumeTransition?: ScribeVolumeTransitionSignal, keyQuote?: string) {
  return {
    text: JSON.stringify({
      chapterSummary: '送信人先核对了收据，再把沾泥的包裹送往旧码头。',
      chapterKeyQuotes: keyQuote ? [{ quote: keyQuote }] : [],
      codexUpserts: keyQuote ? [{
        category: 'character',
        title: '罗师傅',
        summary: '守着码头的旧仓库，记得收据的来历。',
        keyQuotes: [keyQuote],
      }] : [],
      wovenReaderNoteIds: [],
      cliffhangerHook: '收据背面的叠印露出另一行地址。',
      volumeTransition,
    }),
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Public catalog grounding', () => {
  it('decomposes public keywords and ranks exact title with corroborated author across concurrent sources', async () => {
    expect(extractPublicCatalogQueries(PUBLIC_QUERY)).toEqual(EXPECTED_QUERIES);
    expect(extractPublicCatalogQueries('玄幻 逆天邪神｜火星引力')).toEqual(['逆天邪神 火星引力', '逆天邪神']);
    expect(extractPublicCatalogQueries('《三体》 与 〈球状闪电〉 / 『流浪地球』'))
      .toEqual(['三体', '球状闪电', '流浪地球']);
    expect(extractPublicCatalogQueries('《三体》 刘慈欣')).toEqual(['三体 刘慈欣', '三体']);

    const calls: Array<{ url: URL; signal?: AbortSignal | null; userAgent: string | null }> = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      calls.push({ url, signal: init?.signal, userAgent: new Headers(init?.headers).get('User-Agent') });
      if (url.hostname === 'zh.wikipedia.org') {
        return Response.json({ query: { pages: {
          '1': { title: '逆天邪神（小说）', extract: '这是一部东方玄幻网络小说。' },
          '2': { title: '逆天邪神角色列表', extract: '内容提到作者火星引力和小说人物。' },
        } } });
      }
      if (url.hostname === 'www.wikidata.org') {
        return Response.json({ search: [
          { id: 'Q10', label: '逆天邪神', description: '火星引力创作的奇幻网络小说' },
          { id: 'Q11', label: '火星引力', description: '创作了逆天邪神的网络小说作者' },
        ] });
      }
      return Response.json({ docs: [{ key: '/works/OL123W', title: '未收录的作品', author_name: ['火星引力'] }] });
    };

    const lookup = lookupOnlineCatalogMeta(PUBLIC_QUERY, { fetchImpl });
    expect(calls).toHaveLength(3);
    expect(new Set(calls.map(({ signal }) => signal)).size).toBe(1);
    expect(calls.map(({ url }) => url.hostname)).toEqual(['zh.wikipedia.org', 'www.wikidata.org', 'openlibrary.org']);
    expect(calls.map(({ url }) =>
      url.searchParams.get('gsrsearch') ?? url.searchParams.get('search') ?? url.searchParams.get('q')))
      .toEqual(Array(3).fill(EXPECTED_QUERIES[0]));
    expect(calls[0].url.searchParams.get('variant')).toBe('zh-cn');
    expect(calls[1].url.searchParams.get('language')).toBe('zh');
    expect(calls[0].userAgent).toBe('NovelHarness/3.5 (https://github.com/isyangp/novel-harness; local reading assistant)');
    const items = await lookup;
    expect(calls).toHaveLength(3);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ kind: 'catalog_meta', title: '书目消歧：逆天邪神' });
    expect(items[0].source).toContain('wikidata_zh_api');
    expect(items[0].text).toContain('非小说正文');
    expect(items[1].text).toContain('作者：火星引力');

    await lookupOnlineCatalogMeta(PUBLIC_QUERY, { fetchImpl });
    expect(calls).toHaveLength(6);
  });

  it('tries the title-only batch after the primary batch misses and uses the Simplified page title', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input));
      const pages = url.searchParams.get('gsrsearch') === '隐杀'
        ? { '1': { title: '隱殺', varianttitles: { 'zh-cn': '隐杀' }, extract: '一部网络小说。' } }
        : {};
      return Response.json({ query: { pages } });
    });
    const result = lookupOnlineCatalogMeta('隐杀 愤怒的香蕉', { fetchImpl });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(await result).toMatchObject([{ title: '书目消歧：隐杀' }]);
    expect(fetchImpl).toHaveBeenCalledTimes(6);
    expect(new Set(fetchImpl.mock.calls.map(([, init]) => init?.signal)).size).toBe(1);
  });

  it('rejects a same-title hit with a conflicting author and tries the title-only fallback', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const query = new URL(String(input)).searchParams.get('q');
      if (query === '归途 张三') {
        return Response.json({ docs: [{ key: '/works/OL12W', title: '归途', author_name: ['李四', '张三丰'] }] });
      }
      if (query === '归途') {
        return Response.json({ docs: [{ key: '/works/OL34W', title: '归途', author_name: ['张·三'] }] });
      }
      return Response.json({});
    });

    const items = await lookupOnlineCatalogMeta('《归途》 张三', { fetchImpl });
    expect(fetchImpl).toHaveBeenCalledTimes(6);
    expect(items).toMatchObject([{ title: '书目消歧：归途', source: expect.stringContaining('OL34W') }]);
  });

  it('grounds a work through one Wikipedia author lookup when both title queries miss', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input));
      const pages = url.searchParams.get('gsrsearch') === '愤怒的香蕉'
        ? { '1': { title: '愤怒的香蕉', extract: '网络小说作家，著有《异域求生日记》、《隐杀》、《异化》、《赘婿》等小说。' } }
        : {};
      return Response.json({ query: { pages } });
    });

    const items = await lookupOnlineCatalogMeta('隐杀 愤怒的香蕉', { fetchImpl });
    expect(fetchImpl).toHaveBeenCalledTimes(7);
    const [authorRequest, init] = fetchImpl.mock.calls[6];
    const url = new URL(String(authorRequest));
    expect(url.hostname).toBe('zh.wikipedia.org');
    expect(url.searchParams.get('gsrsearch')).toBe('愤怒的香蕉');
    expect(url.searchParams.get('variant')).toBe('zh-cn');
    expect(init?.signal).toBe(fetchImpl.mock.calls[0][1]?.signal);
    expect(items).toMatchObject([{ kind: 'catalog_meta', title: '书目消歧：愤怒的香蕉' }]);
    expect(items[0].text).toContain('作者：愤怒的香蕉');
    expect(items[0].text).toContain('《隐杀》');
  });

  it('skips the author request when the title batches leave 300 ms or less', async () => {
    vi.useFakeTimers();
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input));
      if (url.searchParams.get('gsrsearch') === '隐杀 愤怒的香蕉') {
        await new Promise((resolve) => setTimeout(resolve, 700));
      }
      return Response.json({});
    });

    const lookup = lookupOnlineCatalogMeta('隐杀 愤怒的香蕉', { timeoutMs: 1000, fetchImpl });
    await vi.advanceTimersByTimeAsync(700);
    expect(await lookup).toEqual([]);
    expect(fetchImpl).toHaveBeenCalledTimes(6);
  });

  it('uses a single deadline and keeps completed sources even when another source ignores abort', async () => {
    vi.useFakeTimers();
    const signals: AbortSignal[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      signals.push(init!.signal!);
      if (String(input).includes('wikipedia.org')) return new Promise(() => undefined);
      if (String(input).includes('wikidata.org')) {
        return Response.json({ search: [{ id: 'Q30', label: '三体', description: '科幻' }] });
      }
      return Response.json({ docs: [] });
    };
    const lookup = lookupOnlineCatalogMeta('三体', { timeoutMs: 50, fetchImpl });
    expect(signals).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(50);
    expect(signals.every((signal) => signal.aborted)).toBe(true);
    expect(await lookup).toMatchObject([{ title: '书目消歧：三体' }]);
  });

  it('allows only public title markers or canonical book metadata URLs within private text', async () => {
    for (const seed of [
      '纯题材 现代 小说。', '古风 江湖 雪夜 复仇', '我想写我前任的日记',
      'I   want this character gone', 'science fiction',
      '《三体》\n私密草稿', '“这句台词别传出去”', '第一段…第二段',
      'https://www.wuxiaworld.com/novel/example/chapter-1',
      'https://book.qidian.com.evil.example/info/1234',
    ]) expect(extractPublicCatalogQueries(seed)).toEqual([]);
    expect(extractPublicCatalogQueries('我想用《三体》作为参考，保留我自己的秘密。')).toEqual(['三体']);

    const cancel = vi.fn();
    const pull = vi.fn();
    const fetchImpl = vi.fn<typeof fetch>(async () => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(
            '<html><head><title>站点标题</title><meta content="公开书名 &amp; 副题" property="og:title">' +
            '<meta property="og:description" content="奇幻小说"><meta name="author" content="公开作者"></head>' +
            '<body><meta property="og:description" content="CHAPTER_BODY"></body>',
          ));
        },
        pull,
        cancel,
      }, { highWaterMark: 0 });
      return new Response(body, { headers: { 'content-type': 'text/html; charset=utf-8' } });
    });

    const bundle = await buildReferenceBundle(
      '我想写私密段落。 https://book.qidian.com/info/1234/?tracking=PRIVATE_DATA#PRIVATE_FRAGMENT',
      '私人节选 EXCERPT_SECRET',
      { fetchImpl, enableOnlineLookup: true, disableLocalCorpus: true },
    );
    expect(fetchImpl).toHaveBeenCalledExactlyOnceWith(
      'https://book.qidian.com/info/1234',
      expect.objectContaining({ redirect: 'error' }),
    );
    expect(pull).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledOnce();
    const item = bundle.items.find(isCatalogMetaItem)!;
    expect(item.title).toContain('公开书名 & 副题');
    expect(item.text).toContain('公开作者');
    expect(item.text).not.toContain('CHAPTER_BODY');
  });

  it('blocks sensitive seeds and limits unbracketed CJK to four tokens while keeping longer English titles', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => Response.json({}));
    for (const seed of [
      '张三 肿瘤病历 体检', '治疗方案 实验编号 2026', '手机号 12345678901',
      '《归途》 身份证', '合同 机密 https://www.zongheng.com/detail/408586',
      `${PUBLIC_QUERY} 护短`, `${PUBLIC_QUERY} 护短 境界`,
    ]) {
      expect(extractPublicCatalogQueries(seed)).toEqual([]);
      expect(await lookupOnlineCatalogMeta(seed, { fetchImpl })).toEqual([]);
    }
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(extractPublicCatalogQueries(PUBLIC_QUERY)).toEqual(EXPECTED_QUERIES);
    expect(extractPublicCatalogQueries('《逆天邪神》 火星引力 星瞳茉莉 彼岸修罗 护短 境界')).toEqual(['逆天邪神']);
    expect(extractPublicCatalogQueries('The Wind from the Golden Sea')[0]).toBe('The Wind from the Golden Sea');
  });

  it.each([
    { description: '', expected: '纵横小说网提供作品简介。' },
    { description: '一部玄幻奇幻长篇。', expected: '一部玄幻奇幻长篇。' },
  ])('reads publisher book fields and cleans the description ($expected)', async ({ description, expected }) => {
    const fetchImpl: typeof fetch = async () => new Response(
      '<html><head><title>站点标题</title>' +
      '<meta property="og:title" content="纵横小说网 - 逆天邪神">' +
      '<meta property="og:novel:book_name" content="逆天邪神">' +
      '<meta property="og:novel:author" content="火星引力">' +
      '<meta property="og:novel:category" content="玄幻奇幻">' +
      '<meta property="og:description" content="content=&quot;纵横小说网提供作品简介。&quot;">' +
      `<meta name="description" content="${description}"></head></html>`,
      { headers: { 'content-type': 'text/html; charset=utf-8' } },
    );
    const bundle = await buildReferenceBundle('https://www.zongheng.com/detail/408586', undefined, {
      fetchImpl, enableOnlineLookup: true, disableLocalCorpus: true,
    });
    const item = bundle.items.find(isCatalogMetaItem)!;
    expect(item.title).toBe('书目消歧：逆天邪神');
    expect(item.text).toContain('作者：火星引力');
    expect(item.text).toContain('题材标签：玄幻奇幻');
    expect(item.text).toContain(`简介：${expected}\n`);
    expect(item.text).not.toContain('content=');
    expect(bundle.items.some(isOriginalCalibrationItem)).toBe(false);
  });

  it('caches global lookups and reuses the same catalog throughout excerpt edits and clearing', async () => {
    vi.stubEnv('NOVEL_HARNESS_REFERENCE_ONLINE', '1');
    const fetchImpl = vi.fn<typeof fetch>(async (input) =>
      String(input).includes('wikidata.org')
        ? Response.json({ search: [{ id: 'Q25', label: '渡河小史', description: '网络小说' }] })
        : Response.json({}),
    );
    vi.stubGlobal('fetch', fetchImpl);
    const kernel = await openKernel();
    try {
      const seed = '渡河小史 林渡';
      const { session } = await kernel.ctx.empathyIntake.startIntake({ query: seed, maxRounds: 1 });
      const catalog = session.referenceBundle?.items.filter(isCatalogMetaItem);
      expect(catalog).toHaveLength(1);
      expect(fetchImpl).toHaveBeenCalledTimes(3);

      await kernel.ctx.empathyIntake.startIntake(seed);
      expect(fetchImpl).toHaveBeenCalledTimes(3);

      const now = Date.now();
      vi.spyOn(Date, 'now').mockReturnValue(now + 11 * 60_000);
      const edited = await kernel.ctx.empathyIntake.advanceIntake({
        sessionId: session.id,
        userExcerpt: '这一段原文只留给采风与写作。',
      });
      expect(edited.session.referenceBundle?.items.filter(isCatalogMetaItem)).toEqual(catalog);
      expect(edited.session.referenceBundle?.items.some((item) => item.kind === 'user_excerpt')).toBe(true);

      const { committed } = await kernel.ctx.empathyIntake.commitIntake({ sessionId: session.id, userExcerpt: '' });
      expect(committed.referenceBundle.items.filter(isCatalogMetaItem)).toEqual(catalog);
      expect(committed.referenceBundle.items.some((item) => item.kind === 'user_excerpt')).toBe(false);
      expect(fetchImpl).toHaveBeenCalledTimes(3);

      await kernel.ctx.empathyIntake.startIntake(seed);
      expect(fetchImpl).toHaveBeenCalledTimes(6);
    } finally {
      await kernel.stop();
    }
  });
});

describe('Prose-first calibration', () => {
  it('skips the generator for reader prose and public-domain prose, and honors explicit calibration', async () => {
    vi.stubEnv('NOVEL_HARNESS_ORIGINAL_CALIBRATION', 'on');
    const generateOriginalCalibration = vi.fn(async () => ({ text: craftText }));
    const options = { enableOnlineLookup: false, disableLocalCorpus: true, generateOriginalCalibration };
    const user = await buildReferenceBundle('现代都市 克制', '读者提供的真实原句。', options);
    expect(user.items.map((item) => item.kind)).toContain('user_excerpt');
    const publicDomain = await buildReferenceBundle('《红楼梦》', undefined, options);
    expect(publicDomain.items.map((item) => item.kind)).toContain('public_domain_excerpt');
    expect([...user.items, ...publicDomain.items].some(isOriginalCalibrationItem)).toBe(false);
    const explicit = await buildReferenceBundle('《红楼梦》', undefined, {
      ...options, originalCalibration: { text: craftText }, enableOriginalCalibrationFallback: false,
    });
    expect(explicit.items.some(isOriginalCalibrationItem)).toBe(true);
    expect(generateOriginalCalibration).not.toHaveBeenCalled();
  });

  it.each(['throw', 'null', 'short'] as const)('keeps a built-in fallback when the generator returns %s', async (mode) => {
    vi.stubEnv('NOVEL_HARNESS_ORIGINAL_CALIBRATION', '1');
    const generateOriginalCalibration = vi.fn(async () => {
      if (mode === 'throw') throw new Error('generator unavailable');
      return mode === 'null' ? null : { text: '短样本' };
    });
    const bundle = await buildReferenceBundle('现代都市 克制日常 雨夜 留白', undefined, {
      enableOnlineLookup: false, disableLocalCorpus: true, generateOriginalCalibration,
    });
    expect(generateOriginalCalibration).toHaveBeenCalledOnce();
    expect(bundle.items.filter(isOriginalCalibrationItem)).toMatchObject([
      { source: expect.stringContaining('builtin_modern_route') },
    ]);
  });

  it.each(['网络小说', '奇幻', '玄幻', '武侠', '都市', '悬疑', '科幻', '轻小说'])(
    'matches a modern fallback using verified catalog genre %s alone',
    async (genre) => {
      vi.stubEnv('NOVEL_HARNESS_ORIGINAL_CALIBRATION', '1');
      const bundle = await buildReferenceBundle('归港录', undefined, {
        enableOnlineLookup: true,
        disableLocalCorpus: true,

        fetchImpl: async () => Response.json({ search: [{ id: 'Q20', label: '归港录', description: genre }] }),
      });
      expect(bundle.items.map((item) => item.kind)).toEqual(['catalog_meta', 'original_calibration']);
    },
  );

  it.each(['valid', 'short', 'error', 'disabled', 'reader prose'] as const)(
    'commits against agent_bridge with the %s exemplar outcome',
    async (mode) => {
      vi.stubEnv('NOVEL_HARNESS_ORIGINAL_CALIBRATION', '1');
      vi.stubEnv('NOVEL_HARNESS_DYNAMIC_CALIBRATION', mode === 'disabled' ? 'OFF' : '1');
      const kernel = await openKernel();
      kernel.router.applyGlobalProvider('agent_bridge', 'gpt-6.1-terra');
      const invoker = vi.fn(async (req: ModelInvocationRequest) => {
        if (req.pluginId === 'crew.empathy-intake.commit') return { text: intakeJson };
        expect(req.pluginId).toBe(EXEMPLAR_PLUGIN);
        expect(req).toMatchObject({ role: 'prose_renderer', maxTokens: 1600, jsonMode: false });
        expect(req.signal?.aborted).toBe(false);
        expect(req.stablePrefixPrompt).toContain('情节、人名或引文');
        expect(req.dynamicUserPrompt).toContain('现代都市 克制日常 雨夜 留白');
        if (mode === 'error') throw new Error('temporary exemplar error');
        if (mode === 'short') return { text: craftText.slice(0, 259) };
        return { text: ['```text', craftText, '```'].join('\n') };
      });
      kernel.router.setCustomInvoker(invoker);
      try {
        const { committed } = await kernel.ctx.empathyIntake.commitIntake({
          queryFallback: '现代都市 克制日常 雨夜 留白',
          userExcerpt: mode === 'reader prose' ? '自带真实原文选段。' : undefined,
          skipAll: true,
        });
        const exemplarCalls = invoker.mock.calls.filter(([req]) => req.pluginId === EXEMPLAR_PLUGIN);
        expect(exemplarCalls).toHaveLength(mode === 'disabled' || mode === 'reader prose' ? 0 : 1);

        const samples = committed.referenceBundle.items.filter(isOriginalCalibrationItem);
        if (mode === 'valid') {
          expect(committed.referenceBundle.notes).toContain('已生成动态原创技法试音样本（非原著原文）。');
          expect(samples).toHaveLength(1);
          expect(samples[0].source).toBe('original_calibration:dynamic_craft_exemplar | material=synthetic_optional | 非原著原文');
          expect(samples[0].text).toContain(craftText);
          expect(samples[0].text).not.toContain('```');
          expect(committed.referenceSources).toMatchObject([
            { sourceType: 'original_calibration', verified: false, attribution: expect.stringContaining('专属技法试音') },
          ]);
          expect(committed.workspace.referenceBundle).toEqual(committed.referenceBundle);

          const assessmentParams = {
            workspace: workspaceWithSummaries(2),
            nextChapterNumber: 3,
            recentProseTail: craftText,
            recentChaptersCount: 2,
          };
          const samplesForWriter = normalizeWorkspaceReferenceItems(committed.referenceBundle);
          expect(samplesForWriter).toHaveLength(1);
          const baseline = assessBookVoiceEstablishment({ ...assessmentParams, items: [] });
          expect(assessBookVoiceEstablishment({ ...assessmentParams, items: samplesForWriter })).toEqual(baseline);
          expect(assessBookVoiceEstablishment({
            ...assessmentParams,
            items: samplesForWriter.map((sample) => ({ ...sample, kind: 'user_excerpt' })),
          }).alignmentScore).toBeGreaterThan(baseline.alignmentScore);
        } else if (mode === 'reader prose') {
          expect(samples).toEqual([]);
        } else {
          expect(samples).toHaveLength(2);
          expect(samples.every((item) => item.source?.includes('curated_craft_exemplar/'))).toBe(true);
          const failure = { short: '正文过短', error: '主笔模型调用出错', disabled: '' }[mode];
          if (failure) {
            expect(committed.referenceBundle.notes?.join('\n')).toContain(failure);
            expect(committed.referenceBundle.notes?.join('\n')).toContain('已回退至精选样本');
          }
        }
      } finally {
        await kernel.stop();
      }
    },
  );

  it('uses curated samples when dynamic calibration is enabled and the writer route is standin', async () => {
    vi.stubEnv('NOVEL_HARNESS_ORIGINAL_CALIBRATION', '1');
    vi.stubEnv('NOVEL_HARNESS_DYNAMIC_CALIBRATION', '1');
    const kernel = await openKernel();
    try {
      const routeCall = vi.spyOn(kernel.router, 'invoke');
      const { committed } = await kernel.ctx.empathyIntake.commitIntake({
        queryFallback: '现代都市 克制日常 雨夜 留白', skipAll: true,
      });
      expect(routeCall.mock.calls.map(([req]) => req.pluginId)).toEqual(['crew.empathy-intake.commit']);
      const samples = committed.referenceBundle.items.filter(isOriginalCalibrationItem);
      expect(samples).toHaveLength(2);
      expect(samples.every((item) => item.source?.includes('curated_craft_exemplar/'))).toBe(true);
      expect(committed.referenceBundle.notes?.join('\n')).toContain('主笔模型为替身');
    } finally {
      await kernel.stop();
    }
  });

  it.each(['0', 'false', 'off'])('skips all calibration when the original calibration switch is %s', async (flag) => {
    vi.stubEnv('NOVEL_HARNESS_ORIGINAL_CALIBRATION', flag);
    vi.stubEnv('NOVEL_HARNESS_DYNAMIC_CALIBRATION', 'on');
    const kernel = await openKernel();
    kernel.router.applyGlobalProvider('agent_bridge', 'test-calibration-off');
    const invoker = vi.fn(async (req: ModelInvocationRequest) => ({
      text: req.pluginId === EXEMPLAR_PLUGIN ? craftText : intakeJson,
    }));
    kernel.router.setCustomInvoker(invoker);
    try {
      const { committed } = await kernel.ctx.empathyIntake.commitIntake({
        queryFallback: '现代都市 克制日常 雨夜 留白', skipAll: true,
      });
      expect(invoker.mock.calls.map(([req]) => req.pluginId)).toEqual(['crew.empathy-intake.commit']);
      expect(committed.referenceBundle.items.filter(isOriginalCalibrationItem)).toEqual([]);
    } finally {
      await kernel.stop();
    }
  });

  it.each(['before', 'during', 'after'] as const)('aborts book creation %s the exemplar without persisting a project', async (timing) => {
    vi.stubEnv('NOVEL_HARNESS_ORIGINAL_CALIBRATION', 'on');
    vi.stubEnv('NOVEL_HARNESS_DYNAMIC_CALIBRATION', 'on');
    const kernel = await openKernel();
    kernel.router.applyGlobalProvider('agent_bridge', 'test-aborted-intake');
    const controller = new AbortController();
    const reason = new DOMException('Reader canceled intake', 'AbortError');
    const invoker = vi.fn(async (req: ModelInvocationRequest) => {
      if (req.pluginId === 'crew.empathy-intake.commit') return { text: intakeJson };
      if (timing === 'during') return new Promise<{ text: string }>(() => undefined);
      return { text: craftText };
    });
    kernel.router.setCustomInvoker(invoker);
    try {
      if (timing === 'before') controller.abort();
      if (timing === 'after') {
        const intake = kernel.ctx.empathyIntake;
        const commitIntake = intake.commitIntake.bind(intake);
        vi.spyOn(intake, 'commitIntake').mockImplementationOnce(async (params) => {
          const committed = await commitIntake(params);
          controller.abort(reason);
          return committed;
        });
      }

      const commit = kernel.ctx.storyCrew.commitEmpathyIntake({
        queryFallback: '现代都市 克制日常 雨夜 留白', skipAll: true, signal: controller.signal,
      });
      const rejected = timing === 'before'
        ? expect(commit).rejects.toMatchObject({ name: 'AbortError' })
        : expect(commit).rejects.toBe(reason);
      if (timing === 'during') {
        await vi.waitFor(() => expect(invoker.mock.lastCall?.[0].pluginId).toBe(EXEMPLAR_PLUGIN));
        controller.abort(reason);
        expect(invoker.mock.lastCall?.[0].signal?.aborted).toBe(true);
      }
      await rejected;
      expect(kernel.canon.listProjects()).toEqual([]);
      if (timing === 'before') expect(invoker).not.toHaveBeenCalled();
    } finally {
      await kernel.stop();
    }
  });

  it('bounds a stalled writer and returns curated samples at the default deadline', async () => {
    vi.stubEnv('NOVEL_HARNESS_ORIGINAL_CALIBRATION', '1');
    const kernel = await openKernel();
    vi.stubEnv('NOVEL_HARNESS_DYNAMIC_CALIBRATION', '1');
    vi.stubEnv('NOVEL_HARNESS_CALIBRATION_TIMEOUT_MS', undefined);
    vi.useFakeTimers();
    kernel.router.applyGlobalProvider('agent_bridge', 'test-stalled-writer');
    const invoker = vi.fn(async (req: ModelInvocationRequest) => {
      if (req.pluginId === 'crew.empathy-intake.commit') return { text: intakeJson };
      return new Promise<{ text: string }>(() => undefined);
    });
    kernel.router.setCustomInvoker(invoker);
    try {
      const commit = kernel.ctx.empathyIntake.commitIntake({
        queryFallback: '现代都市 克制日常 雨夜 留白', skipAll: true,
      });
      await vi.waitFor(() => expect(invoker.mock.lastCall?.[0].pluginId).toBe(EXEMPLAR_PLUGIN));
      const signal = invoker.mock.lastCall![0].signal;
      expect(signal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(45_000);
      expect(signal?.aborted).toBe(true);
      const { committed } = await commit;
      const samples = committed.referenceBundle.items.filter(isOriginalCalibrationItem);
      expect(samples).toHaveLength(2);
      expect(samples.every((item) => item.source?.includes('curated_craft_exemplar/'))).toBe(true);
      expect(committed.referenceBundle.notes?.join('\n')).toContain('动态原创试音超时（45000 ms）');
    } finally {
      await kernel.stop();
    }
  });

});

describe('Writer context budget', () => {
  it('uses vetted family caps and accepts only positive integer environment overrides', () => {
    vi.stubEnv('NOVEL_HARNESS_WRITER_CONTEXT_BUDGET_TOKENS', undefined);
    for (const name of ['deepseek-chat', 'gpt-6.1-terra', 'qwen3-32b', 'claude-4-sonnet', 'kimi-k2.5', 'moonshot-v1', 'glm-5']) {
      expect(resolveWriterContextBudgetTokens(name)).toBe(65536);
    }
    for (const name of ['unknown-local', 'standin', undefined]) {
      expect(resolveWriterContextBudgetTokens(name)).toBe(16384);
    }
    for (const badOverride of ['0', '-99', '12000.5', 'NaN', '1e4']) {
      vi.stubEnv('NOVEL_HARNESS_WRITER_CONTEXT_BUDGET_TOKENS', badOverride);
      expect(resolveWriterContextBudgetTokens('deepseek-chat')).toBe(65536);
    }
    vi.stubEnv('NOVEL_HARNESS_WRITER_CONTEXT_BUDGET_TOKENS', '12500');
    expect(resolveWriterContextBudgetTokens('gpt-6.1-terra')).toBe(12500);
    expect(resolveWriterContextBudgetTokens('unknown-local')).toBe(12500);
  });

  it('passes the routed model into the writer, retains both long chapters and budgets the milestone tail', async () => {
    vi.stubEnv('NOVEL_HARNESS_WRITER_CONTEXT_BUDGET_TOKENS', undefined);
    vi.stubEnv('NOVEL_HARNESS_RECENT_PROSE_MODE', 'recent_full');
    const kernel = await openKernel();
    try {
      const { project } = await kernel.ctx.storyCrew.commitEmpathyIntake({ queryFallback: '雨夜留灯', skipAll: true });
      const workspace = {
        ...workspaceWithSummaries(14),
        soulMd: '旧码头的灯亮起来了。'.repeat(420),
        volumeMilestonesMd: Array.from({ length: 100 }, (_, index) =>
          `里程碑${String(index + 1).padStart(3, '0')}：${'离港后保管钥匙。'.repeat(9)}`,
        ).join('\n'),
      };
      const recentChapters = [
        { chapterNumber: 13, title: '寄存', content: '第十三章起笔。' + '甲'.repeat(4490) + '第十三章末。' },
        { chapterNumber: 14, title: '取件', content: '第十四章起笔。' + '乙'.repeat(4490) + '第十四章末。' },
      ];
      const params = { project, workspace, recentChapters, nextChapterNumber: 15, recentProseTail: '' };
      const invoker = vi.fn(async (_req: ModelInvocationRequest) => ({
        text: '# 河面上的灯\n\n' + '雾又沿着堤坝退了回去。'.repeat(50),
      }));
      kernel.router.setCustomInvoker(invoker);
      kernel.router.applyGlobalProvider('agent_bridge', 'deepseek-chat');
      await kernel.ctx.directStreamWriter.writeChapterStream(params);
      const modern = invoker.mock.lastCall![0].dynamicUserPrompt;
      expect(modern).toContain(recentChapters[0].content);
      expect(modern).toContain(recentChapters[1].content);
      const milestones = modern.match(/【前卷里程碑】\n(.*?)\n【近期章节脉络】/s)?.[1];
      expect(milestones?.trim().length).toBeLessThan(6000);
      expect(milestones).toMatch(/^里程碑\d{3}：/);
      expect(milestones).toContain('里程碑100：');
      expect(milestones).not.toContain('里程碑001：');
      expect(workspace.volumeMilestonesMd).toContain('里程碑001：');

      kernel.router.applyGlobalProvider('agent_bridge', 'unknown-local');
      await kernel.ctx.directStreamWriter.writeChapterStream(params);
      const unknown = invoker.mock.lastCall![0].dynamicUserPrompt;
      expect(unknown).not.toContain(recentChapters[0].content);
      expect(unknown).toContain(recentChapters[1].content);
      expect(unknown).toContain('里程碑100：');
      expect(unknown).toContain('第十四章末。');
    } finally {
      await kernel.stop();
    }
  });
});

describe('Stage-separated memory', () => {
  it('counts eight new chapters from the transition immediately after the legacy archive', async () => {
    const kernel = await openKernel();
    let volumeTransition: ScribeVolumeTransitionSignal = { shouldTransition: true };
    const invoker = vi.fn(async (_req: ModelInvocationRequest) => extraction(volumeTransition));
    kernel.router.applyGlobalProvider('agent_bridge', 'test-scribe');
    kernel.router.setCustomInvoker(invoker);
    try {
      const scribe = kernel.ctx.asyncScribe;
      const workspace = workspaceWithSummaries(14);
      // An older volume was restored while the later archive (chapters 5–7) is still folded.
      workspace.archivedVolumes = [{
        id: 'vol_2', fromChapter: 5, toChapter: 7, milestone: '旧渡口结案。',
        summaries: workspace.recentSummaries.splice(4, 3), archivedAt: '2026-01-01',
      }];
      const params = { workspace, chapterNumber: 15, chapterTitle: '旧址', chapterContent: '她推开了木门。' };

      const suppressed = await scribe.extractChapterMemory(params);
      expect(suppressed.volumeTransitionTriggered).toBe(false);
      expect(suppressed.workspace.lastVolumeTransitionChapter).toBeUndefined();
      expect(suppressed.workspace.recentProseWindowChapters).toBe(2);
      expect(suppressed.pendingCompaction).toBeUndefined();

      volumeTransition = {
        shouldTransition: true, isMajorStageJump: true, narrowProseWindow: false, compactPreviousChapters: false,
      };
      const eligible = { ...params, workspace: suppressed.workspace, chapterNumber: 16 };
      const major = await scribe.extractChapterMemory(eligible);
      expect(major.volumeTransitionTriggered).toBe(true);
      expect(major.workspace.lastVolumeTransitionChapter).toBe(16);
      expect(major.workspace.recentProseWindowChapters).toBeUndefined();
      expect(major.pendingCompaction).toBeUndefined();

      volumeTransition = { shouldTransition: true, narrowProseWindow: false };
      const next = await scribe.extractChapterMemory(eligible);
      expect(next.volumeTransitionTriggered).toBe(true);
      expect(next.workspace.recentProseWindowChapters).toBeUndefined();
      expect(next.pendingCompaction).toMatchObject({ fromChapter: 1, toChapter: 15, foldCount: 12, archiveCodex: true });
      expect(next.workspace.recentSummaries).toHaveLength(13);
      expect(invoker.mock.calls.map(([req]) => req.pluginId)).toEqual(Array(3).fill('harness.async-scribe.extract'));
    } finally {
      await kernel.stop();
    }
  });

  it('fires the safety archive at 16 summaries, keeps eight and is idempotent on retry', async () => {
    const kernel = await openKernel();
    const invoker = vi.fn(async (req: ModelInvocationRequest) =>
      req.pluginId === 'harness.async-scribe.extract'
        ? extraction({ shouldTransition: false })
        : { text: JSON.stringify({ milestone: '送信人将包裹落在旧码头，遗失的钥匙最后仍由码头工人保管。' }) },
    );
    kernel.router.applyGlobalProvider('agent_bridge', 'test-scribe');
    kernel.router.setCustomInvoker(invoker);
    try {
      const scribe = kernel.ctx.asyncScribe;
      const prose = { chapterTitle: '旧址', chapterContent: '她推开了木门。' };
      const belowThreshold = await scribe.extractChapterMemory({
        ...prose, workspace: workspaceWithSummaries(14), chapterNumber: 15,
      });
      expect(belowThreshold.pendingCompaction).toBeUndefined();
      const memory = await scribe.extractChapterMemory({
        ...prose, workspace: workspaceWithSummaries(15), chapterNumber: 16,
      });
      expect(memory.volumeTransitionTriggered).toBe(false);
      expect(memory.workspace.recentProseWindowChapters).toBe(2);
      expect(memory.workspace.lastVolumeTransitionChapter).toBeUndefined();
      const task = memory.pendingCompaction!;
      expect(task).toMatchObject({ fromChapter: 1, toChapter: 8, foldCount: 8, archiveCodex: false });
      expect(memory.workspace.recentSummaries).toHaveLength(16);

      const archive = await scribe.executeCompaction({ workspace: memory.workspace, task, currentChapterNumber: 16 });
      expect(archive.compactionTriggered).toBe(true);
      expect(archive.archivedVolume?.summaries).toHaveLength(8);
      expect(archive.workspace.pendingCompaction).toBeUndefined();
      expect(archive.workspace.recentSummaries.map(({ chapterNumber }) => chapterNumber)).toEqual([9, 10, 11, 12, 13, 14, 15, 16]);
      expect(archive.workspace.codex[0].status).toBe('resolved');
      expect(archive.workspace.recentProseWindowChapters).toBe(2);

      const again = await scribe.executeCompaction({ workspace: archive.workspace, task, currentChapterNumber: 17 });
      expect(again.compactionTriggered).toBe(false);
      expect(again.workspace).toEqual(archive.workspace);
      expect(invoker.mock.calls.filter(([req]) => req.pluginId === 'harness.async-scribe.compact')).toHaveLength(1);
    } finally {
      await kernel.stop();
    }
  });

  it('extends a failed archive through the newest accepted volume boundary', async () => {
    const kernel = await openKernel();
    kernel.router.applyGlobalProvider('agent_bridge', 'test-compaction-merge');
    kernel.router.setCustomInvoker(async (req) => req.pluginId === 'harness.async-scribe.extract'
      ? extraction({ shouldTransition: true, volumeTitle: '新渡口', reason: '渡口旧案正式收束。' })
      : { text: JSON.stringify({ milestone: '送信人在旧码头找到原始收据，钥匙最后仍由码头工人保管。' }) });
    const workspace = workspaceWithSummaries(9);
    workspace.lastVolumeTransitionChapter = 2;
    const previousTask = {
      id: 'vol_pending', fromChapter: 1, toChapter: 1, foldCount: 1, archiveCodex: false,
      volumeTitle: '旧渡口', transitionReason: '旧边界', failedAt: '2026-01-01', errorMessage: 'stale error',
    };
    workspace.pendingCompaction = previousTask;
    try {
      const scribe = kernel.ctx.asyncScribe;
      const memory = await scribe.extractChapterMemory({
        workspace, chapterNumber: 10, chapterTitle: '新渡口', chapterContent: '她推开了木门。',
      });
      expect(memory.volumeTransitionTriggered).toBe(true);
      expect(memory.workspace.lastVolumeTransitionChapter).toBe(10);
      expect(memory.pendingCompaction).toEqual({
        id: previousTask.id, fromChapter: 1, toChapter: 9, foldCount: 9, archiveCodex: true,
        volumeTitle: '新渡口', transitionReason: '渡口旧案正式收束。',
      });
      const archive = await scribe.executeCompaction({
        workspace: memory.workspace, task: previousTask, currentChapterNumber: 10,
      });
      expect(archive.compactionTriggered).toBe(true);
      expect(archive.archivedVolume?.volumeTitle).toBe('新渡口');
      expect(archive.archivedVolume?.summaries.map(({ chapterNumber }) => chapterNumber)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
      expect(archive.workspace.recentSummaries.map(({ chapterNumber }) => chapterNumber)).toEqual([10]);
      expect(archive.workspace.codex[0].status).toBe('archived');
      expect(archive.workspace.pendingCompaction).toBeUndefined();
    } finally {
      await kernel.stop();
    }
  });

  it.each(['failure', 'success', 'concurrent edit'] as const)('publishes head retry memory before compaction: %s', async (outcome) => {
    const kernel = await openKernel();
    try {
      const { canon } = kernel;
      const crew = kernel.ctx.storyCrew;
      const { project } = await crew.commitEmpathyIntake({ queryFallback: '雨夜留灯', skipAll: true });
      const branchId = project.activeBranchId;
      for (let n = 1; n <= 7; n++) {
        await crew.produceNextChapter(project.id);
      }
      const keyQuote = '别等潮水盖过第三道石阶。';
      const scribe = kernel.ctx.asyncScribe;
      vi.spyOn(scribe, 'extractChapterMemory').mockRejectedValueOnce(new Error('scribe unavailable'));
      vi.spyOn(console, 'error').mockImplementation(() => {});

      const atCompaction: { chapter?: ReturnType<typeof canon.getChapter> } = {};
      let activeAtCompaction: StoryWorkspaceSnapshot | undefined;
      kernel.router.applyGlobalProvider('agent_bridge', 'test-retry-stage-split');
      kernel.router.setCustomInvoker(async (req) => {
        switch (req.pluginId) {
          case 'harness.direct-stream-writer':
            return { text: `# 旧码头\n\n罗师傅说：“${keyQuote}”` + '船影在白雾里一寸寸退远了。'.repeat(30) };
          case 'harness.async-scribe.extract':
            return extraction({ shouldTransition: true, volumeTitle: '渡口旧案' }, keyQuote);
          case 'harness.async-scribe.compact': {
            const headId = canon.getBranch(branchId)?.headChapterId;
            if (headId) atCompaction.chapter = canon.getChapter(headId);
            activeAtCompaction = canon.getActiveSnapshot(project.id, branchId).workspace;
            if (outcome === 'failure') throw new Error('retry compaction unavailable');
            if (outcome === 'concurrent edit' && activeAtCompaction) {
              canon.saveWorkspaceOverride(project.id, branchId, { ...activeAtCompaction, soulMd: '作者的新手记' });
            }
            return { text: JSON.stringify({ milestone: '旧码头仍由罗师傅掌管，等潮水盖过石阶就无法再取回收据。' }) };
          }
          default:
            throw new Error(`Unexpected invocation: ${req.pluginId}`);
        }
      });

      const head = await crew.produceNextChapter(project.id);
      expect(head.scribeState?.status).toBe('failed_retryable');
      expect(canon.getActiveSnapshot(project.id, branchId).workspace?.pendingScribeBackfill)
        .toMatchObject([{ chapterId: head.id }]);

      const retried = await crew.retryChapterScribe({ projectId: project.id, chapterId: head.id });
      expect(retried.mode).toBe('head_full');
      expect(atCompaction.chapter).toMatchObject({ id: head.id, scribeState: { status: 'completed' } });
      expect(activeAtCompaction).toEqual(atCompaction.chapter?.worldSnapshot.workspace);
      expect(activeAtCompaction?.pendingScribeBackfill).toBeUndefined();
      expect(activeAtCompaction?.recentSummaries[7]).toMatchObject({
        chapterNumber: 8, summary: expect.stringContaining('核对了收据'), keyQuotes: [{ quote: keyQuote }],
      });
      expect(activeAtCompaction?.codex).toEqual(expect.arrayContaining([expect.objectContaining({ title: '罗师傅' })]));
      expect(retried.revision).toBe(canon.getBranchRevision(branchId));
      expect(retried.workspace).toEqual(canon.getActiveSnapshot(project.id, branchId).workspace);
      expect(retried.chapter.scribeState?.status).toBe('completed');

      const archives = canon.getRecentEvents(project.id).filter((event) => event.type === 'VOLUME_COMPACTED');
      if (outcome === 'concurrent edit') {
        expect(retried.workspace.soulMd).toBe('作者的新手记');
        expect(retried.workspace.pendingCompaction).toEqual(activeAtCompaction?.pendingCompaction);
        expect(canon.getChapter(head.id)?.worldSnapshot.workspace).toEqual(activeAtCompaction);
        expect(archives).toHaveLength(0);
      } else if (outcome === 'failure') {
        expect(retried.workspace).toEqual(canon.getChapter(head.id)?.worldSnapshot.workspace);
        expect(retried.workspace.recentSummaries).toEqual(activeAtCompaction?.recentSummaries);
        expect(retried.workspace.pendingCompaction).toMatchObject({
          ...activeAtCompaction?.pendingCompaction,
          errorMessage: 'retry compaction unavailable', failedAt: expect.any(String),
        });
        expect(archives).toHaveLength(0);
      } else {
        expect(retried.workspace).toEqual(canon.getChapter(head.id)?.worldSnapshot.workspace);
        expect(retried.workspace.pendingCompaction).toBeUndefined();
        expect(retried.workspace.recentSummaries.map(({ chapterNumber }) => chapterNumber)).toEqual([8]);
        expect(archives).toMatchObject([{ chapterNumber: 8, payload: { chapterId: head.id } }]);
      }
    } finally {
      await kernel.stop();
    }
  });

  it('persists extracted summary, Codex and verified quotes before compaction, and retries the same task on the next chapter', async () => {
    const kernel = await openKernel();
    const keyQuote = '别等潮水盖过第三道石阶。';
    try {
      const crew = kernel.ctx.storyCrew;
      const { project } = await crew.commitEmpathyIntake({ queryFallback: '雨夜留灯', skipAll: true });
      const branchId = project.activeBranchId;
      const dispatch = vi.spyOn(kernel.ctx.adaptiveDispatcher, 'maybeUpdateWhisper');
      const lookAhead = vi.spyOn(crew, 'triggerLookAhead');
      for (let n = 1; n <= 7; n++) {
        await crew.produceNextChapter(project.id);
      }
      let failedOnce = false;
      let stageOneDuringCompaction: ReturnType<typeof kernel.canon.getChapter> = null;
      kernel.router.applyGlobalProvider('agent_bridge', 'test-cold-path');
      kernel.router.setCustomInvoker(async (req) => {
        switch (req.pluginId) {
          case 'harness.direct-stream-writer':
            return {
              text: `# 码头近了\n\n罗师傅把灯往门后挪了挪。“${keyQuote}”他将收据推到对岸来人的手边。` +
                '船影缩在雾里，缆绳一声接着一声打在潮湿的石墩上。'.repeat(15),
            };
          case 'harness.async-scribe.extract': {
            const chapterNumber = Number(req.dynamicUserPrompt.match(/完稿的第 (\d+) 章/)?.[1]);
            return extraction({ shouldTransition: chapterNumber === 8 }, keyQuote);
          }
          case 'harness.async-scribe.compact': {
            if (!failedOnce) {
              failedOnce = true;
              const head = kernel.canon.getBranch(branchId)?.headChapterId;
              stageOneDuringCompaction = head ? kernel.canon.getChapter(head) : null;
              throw new Error('injected compaction failure');
            }
            return { text: JSON.stringify({ milestone: '旧码头的仓库仍由罗师傅掌管，唯一留给送信人的线索是河面上的灯和旧收据。' }) };
          }
          case 'harness.adaptive-dispatcher':
            return { text: '先核对收据，再决定如何渡河。' };
          default:
            throw new Error(`Unexpected invocation: ${req.pluginId}`);
        }
      });

      const eighth = await crew.produceNextChapter(project.id);
      const persisted = kernel.canon.getChapter(eighth.id)!;
      const workspace = persisted.worldSnapshot.workspace!;
      expect(stageOneDuringCompaction).toMatchObject({
        id: eighth.id,
        scribeState: { status: 'completed' },
        worldSnapshot: { workspace: {
          recentSummaries: expect.arrayContaining([{ chapterNumber: 8, title: eighth.title, summary: expect.any(String),
            keyQuotes: expect.arrayContaining([expect.objectContaining({ quote: keyQuote, chapterId: eighth.id })]) }]),
          codex: expect.arrayContaining([expect.objectContaining({ title: '罗师傅' })]),
        } },
      });
      expect(workspace.recentSummaries.map(({ chapterNumber }) => chapterNumber)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
      expect(workspace.codex.find((entry) => entry.title === '罗师傅')?.keyQuotes?.[0].quote).toBe(keyQuote);
      expect(workspace.pendingCompaction).toMatchObject({
        fromChapter: 1, toChapter: 7, foldCount: 7, archiveCodex: true,
        failedAt: expect.any(String), errorMessage: expect.stringContaining('injected compaction failure'),
      });
      expect(persisted.compactionTriggered).toBe(false);
      expect(persisted.volumeTransitionTriggered).toBe(true);
      expect(dispatch).toHaveBeenLastCalledWith(expect.objectContaining({ chapterNumber: 8 }));
      expect(lookAhead).toHaveBeenLastCalledWith(project.id, branchId, expect.objectContaining({ id: eighth.id }));
      expect(kernel.canon.getRecentEvents(project.id).filter((event) => event.type === 'VOLUME_COMPACTED')).toHaveLength(0);

      const ninth = await crew.produceNextChapter(project.id);
      const recovered = kernel.canon.getChapter(ninth.id)!;
      const recoveredWs = recovered.worldSnapshot.workspace!;
      expect(recovered.compactionTriggered).toBe(true);
      expect(recovered.volumeTransitionTriggered).toBe(false);
      expect(recoveredWs.pendingCompaction).toBeUndefined();
      expect(recoveredWs.recentSummaries.map(({ chapterNumber }) => chapterNumber)).toEqual([8, 9]);
      expect(recoveredWs.archivedVolumes?.[0]).toMatchObject({
        id: workspace.pendingCompaction?.id,
        summaries: [1, 2, 3, 4, 5, 6, 7].map(chapterNumber => ({ chapterNumber })),
      });
      expect(kernel.canon.getRecentEvents(project.id).filter((event) => event.type === 'VOLUME_COMPACTED'))
        .toMatchObject([{ chapterNumber: 9, payload: { archivedVolumeId: workspace.pendingCompaction?.id } }]);
    } finally {
      await kernel.stop();
    }
  });
});

describe('Inspiration tags', () => {
  it('keeps explicit tokens and extracts compact tags from unbroken Chinese sentences', () => {
    expect(extractInspirationKeywords(PUBLIC_QUERY)).toEqual(PUBLIC_QUERY.split(' '));
    expect(extractInspirationKeywords('逆天邪神，火星引力、星瞳茉莉/彼岸修罗')).toEqual(PUBLIC_QUERY.split(' '));
    expect(extractInspirationKeywords('我想看《逆天邪神》里的宗门暗斗与少年成长')).toEqual(['逆天邪神', '宗门暗斗', '少年成长']);
    expect(extractInspirationKeywords('一座潮湿城市里的旧书店和常年失眠的守夜人'))
      .toEqual(['一座潮湿城市', '旧书店', '常年失眠', '守夜人']);
    expect(extractInspirationKeywords('风雪古城中少年与旧友的告别')).toEqual(['风雪古城中少年与旧友的告别']);
    const unpunctuated = extractInspirationKeywords('暮色深沉少年独自穿过积雪覆盖荒野寻找失踪伙伴');
    expect(unpunctuated.length).toBeGreaterThanOrEqual(2);
    expect(unpunctuated.every((tag) => tag.length <= 12)).toBe(true);
  });
});

describe('Reader pagination', () => {
  it('reserves the epigraph height on the first page and leaves later pages their full space', () => {
    const params = {
      pageHeight: 400,
      headingHeight: 70,
      paragraphs: [
        { text: '第一段', height: 140 },
        { text: '第二段', height: 120 },
        { text: '第三段', height: 270 },
      ],
    };
    expect(packReaderPages({ ...params, epigraphHeight: 0 }).pages).toEqual([
      { showHeading: true, paragraphs: ['第一段', '第二段'] },
      { showHeading: false, paragraphs: ['第三段'] },
    ]);
    expect(packReaderPages({ ...params, epigraphHeight: 155 })).toEqual({
      firstPageHeight: 245,
      pages: [
        { showHeading: true, paragraphs: ['第一段'] },
        { showHeading: false, paragraphs: ['第二段', '第三段'] },
      ],
    });
    expect(packReaderPages({ ...params, epigraphHeight: 250 }).pages[0]).toEqual({
      showHeading: true, paragraphs: [],
    });
  });
});
