import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReadingVibePreset, ReferenceBundleItem, StoryVibeProfile, StoryWorkspaceSnapshot } from '@novel-harness/contracts';
import {
  buildReferenceBundle,
  CURATED_CRAFT_EXEMPLARS,
  extractPublicCatalogQueries,
  isOriginalCalibrationItem,
  lookupOnlineCatalogMeta,
  selectAdaptiveReferences,
  selectCuratedCraftExemplars,
  selectExcerptSegmentForBudget,
  storyCrewBundlePlugin,
} from '@novel-harness/crew';
import { NovelHarnessKernel, type ModelInvocationRequest } from '@novel-harness/kernel';
import { createNovelHarnessServer } from '../apps/server/src/index.js';

const mixedSeed = '我被创造的使命和意义 逆天邪神 夏倾月 命运之器';
const mixedQueries = ['逆天邪神', '逆天邪神 夏倾月'];
const catalogItem: ReferenceBundleItem = {
  kind: 'catalog_meta',
  title: '书目消歧：逆天邪神',
  text: '作者：火星引力',
};
const staleCalibration: ReferenceBundleItem = {
  kind: 'original_calibration',
  title: '旧试音',
  text: '开书前残留的试音材料',
  source: 'original_calibration:builtin_modern_route',
};
const vibe = (preset: ReadingVibePreset): StoryVibeProfile => ({
  preset,
  label: preset === 'sharp_tension' ? '宿命强拉扯' : preset,
  titleStyle: '短促',
  openingHookGoal: '争取出城的最后一个名额。',
});
const confirmedIntake = {
  bookTitle: '铜楼之下',
  epigraph: '谁也没等到响铃。',
  vibeProfile: vibe('sharp_tension'),
  worldStage: '东方玄幻',
  soulMd: '黑石塔守住了入海的最后一条路。余珍赶到时，缆车正要驶离城墙。她攥着车夫寄给弟弟的船票，得在换班以前找到那个少了一截车辕的车厢。守塔的人从未听过她的名字，却把她的鞋认了出来。',
  creativeBrief: '东方玄幻的冲突始于一张无法转让的船票。她与守塔人都有必须离开此地的理由，两人得在发车前决定谁来掌舵、谁来押住货。',
  initialCodex: [{ category: 'character', title: '余珍', aliases: [] as string[], summary: '要拦下缆车救弟弟。', alwaysActive: true }],
};
const curatedItems = (items: ReferenceBundleItem[]) =>
  items.filter(isOriginalCalibrationItem).map((item) => item.source?.match(/curated_craft_exemplar\/([^ ]+)/)?.[1]);

async function openKernel() {
  vi.stubEnv('NOVEL_HARNESS_REFERENCE_ONLINE', '0');
  vi.stubEnv('NOVEL_HARNESS_ORIGINAL_CALIBRATION', '1');
  vi.stubEnv('NOVEL_HARNESS_DYNAMIC_CALIBRATION', undefined);
  const kernel = new NovelHarnessKernel({ dbPath: ':memory:' });
  await kernel.ctx.plugin(storyCrewBundlePlugin);
  await kernel.start();
  kernel.router.updateConfig({ lookAheadEnabled: false, pipelineVersion: 'v3', activeProfile: 'webnovel-flow' });
  return kernel;
}

function useConfirmedIntake(
  kernel: NovelHarnessKernel,
  onWriter: (req: ModelInvocationRequest) => Promise<{ text: string }> = async () => {
    throw new Error('Unexpected prose_renderer call');
  },
  intake = confirmedIntake,
) {
  kernel.router.applyGlobalProvider('agent_bridge', 'milestone-b-test');
  const invoke = vi.fn(async (req: ModelInvocationRequest) =>
    req.role === 'prose_renderer' ? onWriter(req) : { text: JSON.stringify(intake) });
  kernel.router.setCustomInvoker(invoke);
  return invoke;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe('Mixed-intent catalog search', () => {
  it('queries the clean Wikidata title first while keeping local creative cues local', async () => {
    expect(extractPublicCatalogQueries(mixedSeed)).toEqual(mixedQueries);
    expect(extractPublicCatalogQueries('逆天邪神 夏倾月 命运之器')).toEqual(mixedQueries);
    expect(extractPublicCatalogQueries('青砖旧宅 祠堂密约 《逆天邪神》 血亲相认 长兄离家 雨中重逢')).toEqual(['逆天邪神']);
    expect(extractPublicCatalogQueries('关于勇气 逆天邪神')).toEqual(['逆天邪神']);
    expect(extractPublicCatalogQueries('《逆天邪神》 我被创造的使命和意义')).toEqual(['逆天邪神']);

    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input));
      return url.hostname === 'www.wikidata.org'
        ? Response.json({ search: [{ id: 'Q10', label: '逆天邪神', description: '火星引力创作的东方玄幻网络小说' }] })
        : Response.json({});
    });
    const bundle = await buildReferenceBundle(mixedSeed, '我的私藏正文', {
      fetchImpl, enableOnlineLookup: true, disableLocalCorpus: true,
    });

    expect(fetchImpl.mock.calls.map(([input]) => {
      const params = new URL(String(input)).searchParams;
      return params.get('gsrsearch') ?? params.get('search') ?? params.get('q');
    })).toEqual(['逆天邪神', '逆天邪神', '逆天邪神']);
    expect(bundle.items).toContainEqual(expect.objectContaining({
      ...catalogItem,
      text: expect.stringContaining('火星引力'),
      source: expect.stringContaining('wikidata_zh_api'),
    }));
  });

  it('keeps a valid first-person title and its explicit author', () => {
    expect(extractPublicCatalogQueries('我欲封天 耳根')).toEqual(['我欲封天 耳根', '我欲封天']);
    expect(extractPublicCatalogQueries('我的特工爷爷 洪金宝')).toEqual(['我的特工爷爷 洪金宝', '我的特工爷爷']);
    expect(extractPublicCatalogQueries('我在异乡寻找答案 逆天邪神')).toEqual(['逆天邪神']);
  });

  it('retains the title-only hit when the second token is a character and the qualified search misses', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (input) =>
      new URL(String(input)).searchParams.get('q') === '逆天邪神'
        ? Response.json({ docs: [{ title: '逆天邪神', author_name: ['火星引力'], key: 'OL101W' }] })
        : Response.json({}));
    const bundle = await buildReferenceBundle(mixedSeed, undefined, {
      fetchImpl, enableOnlineLookup: true, disableLocalCorpus: true,
    });
    expect(bundle.items).toContainEqual(expect.objectContaining({ ...catalogItem, text: expect.stringContaining('作者：火星引力') }));
    expect(fetchImpl).toHaveBeenCalledTimes(6);
    expect(new URL(String(fetchImpl.mock.calls[5][0])).searchParams.get('q')).toBe('逆天邪神 夏倾月');
  });

  it.each([['李四', 6], ['张三', 3]])(
    'queries the optional author only when primary metadata conflicts with %s',
    async (primaryAuthor, expectedCalls) => {
      const fetchImpl = vi.fn<typeof fetch>(async (input) => {
        const q = new URL(String(input)).searchParams.get('q');
        if (q === '归途') return Response.json({ docs: [{ title: '归途', author_name: [primaryAuthor], key: 'OL100W' }] });
        if (q === '归途 张三') return Response.json({ docs: [{ title: '归途', author_name: ['张·三'], key: 'OL200W' }] });
        return Response.json({});
      });
      expect(extractPublicCatalogQueries('归途 张三 旧城')).toEqual(['归途', '归途 张三']);
      const items = await lookupOnlineCatalogMeta('归途 张三 旧城', { fetchImpl });
      expect(items).toMatchObject([{
        title: '书目消歧：归途', source: expect.stringContaining(expectedCalls === 6 ? 'OL200W' : 'OL100W'),
      }]);
      expect(fetchImpl).toHaveBeenCalledTimes(expectedCalls);
    },
  );

  it('keeps the title-only hit when 250 ms remain for the optional author query', async () => {
    vi.useFakeTimers();
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      if (new URL(String(input)).searchParams.get('q') !== '归途') return Response.json({});
      await new Promise((resolve) => setTimeout(resolve, 750));
      return Response.json({ docs: [{ title: '归途', author_name: ['李四'], key: 'OL100W' }] });
    });
    const lookup = lookupOnlineCatalogMeta('归途 张三 旧城', { fetchImpl, timeoutMs: 1000 });
    await vi.advanceTimersByTimeAsync(750);
    expect(await lookup).toMatchObject([{ text: expect.stringContaining('作者：李四') }]);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it.each([
    '我被创造的使命和意义',
    '寻找儿时的故事 关于勇气',
    '如果把老屋搬走会怎样？ 逆天邪神',
    '我想写一本关于小城的小说 逆天邪神',
    '《逆天邪神》 手机号 12345678901',
    '青砖旧宅 祠堂密约 血亲相认 长兄离家 雨中重逢',
  ])('makes zero outbound requests for %s', async (seed) => {
    const fetchImpl = vi.fn<typeof fetch>(async () => Response.json({}));
    expect(extractPublicCatalogQueries(seed)).toEqual([]);
    const bundle = await buildReferenceBundle(seed, undefined, {
      fetchImpl, enableOnlineLookup: true, disableLocalCorpus: true,
    });
    expect(bundle.items.some((item) => item.kind === 'catalog_meta')).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('keeps explicit two-token author conflicts strict', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (input) =>
      new URL(String(input)).hostname === 'openlibrary.org'
        ? Response.json({ docs: [{ title: '隐杀', author_name: ['愤怒的香蕉'], key: 'OL221W' }] })
        : Response.json({}));
    expect(extractPublicCatalogQueries('隐杀 陌生作者')).toEqual(['隐杀 陌生作者', '隐杀']);
    const bundle = await buildReferenceBundle('隐杀 陌生作者', undefined, {
      fetchImpl, enableOnlineLookup: true, disableLocalCorpus: true,
    });
    expect(bundle.items.some((item) => item.kind === 'catalog_meta')).toBe(false);
    expect(fetchImpl).toHaveBeenCalled();
  });
});

describe('Curated craft exemplar bank', () => {
  it('contains eight distinct, full-length craft actions with their character names indexed', () => {
    expect(CURATED_CRAFT_EXEMPLARS).toHaveLength(8);
    expect(new Set(CURATED_CRAFT_EXEMPLARS.map(({ craftAction }) => craftAction)).size).toBe(8);
    const allNames = CURATED_CRAFT_EXEMPLARS.flatMap(({ names }) => names);
    expect(new Set(allNames).size).toBe(allNames.length);
    for (const { text, names } of CURATED_CRAFT_EXEMPLARS) {
      expect(text.replace(/\s/g, '').length).toBeGreaterThanOrEqual(600);
      expect(text.length).toBeLessThanOrEqual(820);
      for (const name of names) expect(text).toContain(name);
    }
  });

  it.each([
    ['hot_blooded', '东方玄幻', 'hot_blooded_reversal', 'xuanhuan_bond_warmth'],
    ['playful_witty', '都市喜剧', 'playful_witty_banter'],
    ['sharp_tension', '东方玄幻', 'sharp_tension_destiny', 'xuanhuan_bond_warmth'],
    ['noir_suspense', '硬科幻悬疑', 'noir_suspense_cost', 'scifi_scale_crisis'],
    ['warm_slice', '都市烟火', 'warm_slice_undercurrent', 'playful_witty_banter'],
    ['literary_restraint', '小城', 'literary_restraint_image'],
  ] as const)('selects appropriate craft actions for %s', (preset, worldStage, first, second?: string) => {
    const { items, selectedIds } = selectCuratedCraftExemplars({
      vibeProfile: vibe(preset), worldStage, creativeBrief: '也参考文艺留白的具体意象。',
    });
    expect(selectedIds[0]).toBe(first);
    if (second) expect(selectedIds[1]).toBe(second);
    if (preset !== 'literary_restraint') {
      expect(items).toHaveLength(2);
      expect(selectedIds).not.toContain('literary_restraint_image');
      const chars = items.reduce((sum, item) => sum + item.text.length, 0);
      expect(chars).toBeGreaterThanOrEqual(1100);
      expect(chars).toBeLessThanOrEqual(1800);
    }
    expect(new Set(selectedIds).size).toBe(selectedIds.length);
    items.forEach((item, index) => {
      const record = CURATED_CRAFT_EXEMPLARS.find(({ id }) => id === selectedIds[index])!;
      expect(item.kind).toBe('original_calibration');
      expect(item.title).toContain(`${record.title}（${record.craftAction}）`);
      expect(item.text).toContain(record.text);
      expect(item.source).toBe(`original_calibration:curated_craft_exemplar/${record.id} | material=synthetic_optional | craft=${record.craftAction} | vibe=${preset} | 非原著原文`);
    });
  });

  it('leaves the second slot empty when no other exemplar scores for the book', () => {
    const { items, selectedIds } = selectCuratedCraftExemplars({
      vibeProfile: vibe('warm_slice'), worldStage: '末世废土',
    });
    expect(selectedIds).toEqual(['warm_slice_undercurrent']);
    expect(items).toHaveLength(1);
  });

  it('filters NFKC-normalized character names and obeys the item limit', () => {
    expect('李朔'.normalize('NFKC')).toBe('李朔');
    const selected = selectCuratedCraftExemplars({
      vibeProfile: vibe('hot_blooded'), worldStage: '东方玄幻',
      forbiddenNames: [' 赵立 ', '李朔'], maxItems: 1,
    });
    expect(selected.items).toHaveLength(1);
    expect(selected.selectedIds).not.toContain('hot_blooded_reversal');
    expect(selected.selectedIds).not.toContain('xuanhuan_bond_warmth');
  });
});

describe('Post-intake calibration', () => {
  it('uses the confirmed vibe and genre, replaces old samples, and performs zero extra writer calls', async () => {
    const kernel = await openKernel();
    try {
      const { session } = await kernel.ctx.empathyIntake.startIntake('随缘');
      session.referenceBundle = { items: [catalogItem, staleCalibration], notes: ['保留书目说明'] };
      const invoke = useConfirmedIntake(kernel);
      const { committed } = await kernel.ctx.empathyIntake.commitIntake({ sessionId: session.id, skipAll: true });

      expect(invoke.mock.calls.map(([req]) => req.role)).toEqual(['empathy_intake']);
      expect(committed.workspace.vibeProfile.preset).toBe('sharp_tension');
      expect(committed.worldStage).toBe('东方玄幻');
      expect(curatedItems(committed.referenceBundle.items)).toEqual(['sharp_tension_destiny', 'xuanhuan_bond_warmth']);
      expect(committed.referenceBundle.items).toContainEqual(catalogItem);
      expect(committed.referenceSources.map(({ sourceType }) => sourceType))
        .toEqual(['verified_public_meta', 'original_calibration', 'original_calibration']);
      expect(committed.workspace.referenceBundle).toEqual(committed.referenceBundle);
      expect(committed.referenceBundle.notes).toContain('保留书目说明');
      expect(committed.referenceBundle.notes?.join('\n')).toContain('「宿命强拉扯」与题材「东方玄幻」匹配 2 段');
    } finally {
      await kernel.stop();
    }
  });

  it('excludes the committed codex names and aliases when selecting curated material', async () => {
    const kernel = await openKernel();
    try {
      useConfirmedIntake(kernel, undefined, {
        ...confirmedIntake,
        initialCodex: [{ ...confirmedIntake.initialCodex[0], title: '周苹', aliases: ['李朔'] }],
      });
      const { committed } = await kernel.ctx.empathyIntake.commitIntake({ skipAll: true });
      const ids = curatedItems(committed.referenceBundle.items);
      expect(ids).toHaveLength(2);
      expect(ids).not.toContain('sharp_tension_destiny');
      expect(ids).not.toContain('xuanhuan_bond_warmth');
    } finally {
      await kernel.stop();
    }
  });

  it('gives reader prose precedence even with dynamic opt-in and a stale sample', async () => {
    const kernel = await openKernel();
    try {
      vi.stubEnv('NOVEL_HARNESS_DYNAMIC_CALIBRATION', '1');
      const { session } = await kernel.ctx.empathyIntake.startIntake('随缘', { userExcerpt: '读者直接提供的小说选段。' });
      session.referenceBundle!.items.push(staleCalibration);
      const invoke = useConfirmedIntake(kernel);
      const { committed } = await kernel.ctx.empathyIntake.commitIntake({ sessionId: session.id, skipAll: true });
      expect(committed.referenceBundle.items.map(({ kind }) => kind)).toEqual(['user_excerpt']);
      expect(committed.referenceSources.map(({ sourceType }) => sourceType)).toEqual(['user_supplied']);
      expect(invoke.mock.calls.map(([req]) => req.role)).toEqual(['empathy_intake']);
    } finally {
      await kernel.stop();
    }
  });

  it('honors strict opt-out even when dynamic calibration is enabled', async () => {
    const kernel = await openKernel();
    try {
      vi.stubEnv('NOVEL_HARNESS_ORIGINAL_CALIBRATION', '0');
      vi.stubEnv('NOVEL_HARNESS_DYNAMIC_CALIBRATION', '1');
      const invoke = useConfirmedIntake(kernel);
      const { committed } = await kernel.ctx.empathyIntake.commitIntake({ skipAll: true });
      expect(curatedItems(committed.referenceBundle.items)).toEqual([]);
      expect(committed.referenceBundle.notes).toContain('已按配置关闭可选原创试音样本（NOVEL_HARNESS_ORIGINAL_CALIBRATION=0）。');
      expect(invoke.mock.calls.map(([req]) => req.role)).toEqual(['empathy_intake']);
    } finally {
      await kernel.stop();
    }
  });

  it.each([['50', 1_000], ['1250', 1_250], ['120001', 120_000]])(
    'reports a stalled dynamic writer at the effective deadline for %s ms and falls back',
    async (setting, timeoutMs) => {
      const kernel = await openKernel();
      try {
        vi.stubEnv('NOVEL_HARNESS_DYNAMIC_CALIBRATION', '1');
        vi.stubEnv('NOVEL_HARNESS_CALIBRATION_TIMEOUT_MS', setting);
        vi.useFakeTimers();
        let writerStarted!: (signal: AbortSignal | undefined) => void;
        const writerSignal = new Promise<AbortSignal | undefined>((resolve) => { writerStarted = resolve; });
        const invoke = useConfirmedIntake(kernel, (req) => {
          writerStarted(req.signal);
          return new Promise(() => undefined);
        });
        const commit = kernel.ctx.empathyIntake.commitIntake({ skipAll: true });
        const signal = await writerSignal;
        expect(invoke.mock.lastCall?.[0].role).toBe('prose_renderer');
        await vi.advanceTimersByTimeAsync(timeoutMs - 1);
        expect(signal?.aborted).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        expect(signal?.aborted).toBe(true);
        const { committed } = await commit;
        expect(curatedItems(committed.referenceBundle.items)).toEqual(['sharp_tension_destiny', 'xuanhuan_bond_warmth']);
        expect(committed.referenceBundle.notes).toContain(`动态原创试音超时（${timeoutMs} ms）。`);
        expect(committed.referenceBundle.notes?.join('\n')).toContain('已回退至精选样本');
      } finally {
        vi.useRealTimers();
        await kernel.stop();
      }
    },
  );
});

describe('Reference injection observability', () => {
  it('reserves both omission markers when the best paragraph fills the excerpt budget', () => {
    const bestParagraph = '铜铃'.repeat(70);
    const limit = bestParagraph.length;
    const sideParagraph = '巷子的窗户一扇扇关上了。'.repeat(3);
    const opening = selectExcerptSegmentForBudget(`${bestParagraph}\n${sideParagraph}`, limit, '铜铃');
    expect(opening).toBe(`${bestParagraph.slice(0, -3)}...`);
    const middle = selectExcerptSegmentForBudget(`${sideParagraph}\n${bestParagraph}\n${sideParagraph}`, limit, '铜铃');
    expect(middle).toBe(`...${bestParagraph.slice(0, -6)}...`);
    for (const smallLimit of [0, 1, 3, 5, 20]) {
      expect(selectExcerptSegmentForBudget(bestParagraph, smallLimit).length).toBeLessThanOrEqual(smallLimit);
    }
  });

  it('injects a clipped opening paragraph at the exact remaining budget', () => {
    const opening = '铜铃'.repeat(70);
    const excerpt: ReferenceBundleItem = {
      kind: 'user_excerpt', title: '铜铃', text: `${opening}\n人群渐次散去。`,
    };
    const budget = opening.length + excerpt.kind.length + excerpt.title.length + 40;
    const selection = selectAdaptiveReferences({
      workspace: {
        version: 3, soulMd: '铜铃', codex: [], volumeMilestonesMd: '', recentSummaries: [],
        whisperMd: '', pendingReaderNotes: [], referenceBundle: { items: [excerpt] },
      },
      nextChapterNumber: 1, recentProseTail: '', recentChaptersCount: 0, availableBudgetChars: budget,
    });
    expect(selection.items[0]?.text).toBe(`${opening.slice(0, -3)}...`);
    expect(selection.trace).toMatchObject({
      reason: 'early_calibration_injected', injectedCount: 1, injectedChars: opening.length, budgetChars: budget,
    });
  });

  it('traces full early calibration, no-candidate, and budget exhaustion outcomes', async () => {
    const kernel = await openKernel();
    try {
      const { committed } = await kernel.ctx.empathyIntake.commitIntake({ queryFallback: '逆天邪神', skipAll: true });
      const { workspace } = committed;
      const candidates = workspace.referenceBundle!.items;
      candidates.push(catalogItem);
      const assemble = (overrides?: Partial<Parameters<typeof kernel.ctx.contextAssembler.assemble>[0]>) =>
        kernel.ctx.contextAssembler.assemble({
          bookTitle: committed.bookTitle, workspace, nextChapterNumber: 1, recentProseTail: '',
          contextWindowTokens: 16_384, ...overrides,
        });

      for (const nextChapterNumber of [1, 2]) {
        const assembled = assemble({ nextChapterNumber });
        expect(assembled.referenceInjectionTrace).toMatchObject({
          mode: 'early_calibration', reason: 'early_calibration_injected', candidateCount: 2, injectedCount: 2,
          injectedKinds: ['original_calibration', 'original_calibration'], chapterNumber: nextChapterNumber,
          voiceReason: 'insufficient_chapters',
        });
        const { injectedChars, injectedTitles, budgetChars } = assembled.referenceInjectionTrace!;
        const prose = candidates.filter(isOriginalCalibrationItem);
        expect(injectedTitles.slice().sort()).toEqual(prose.map((item) => item.title).sort());
        expect(injectedChars).toBe(prose.reduce((sum, item) => sum + item.text.length, 0));
        expect(injectedChars).toBeGreaterThanOrEqual(1100);
        expect(budgetChars).toBeGreaterThanOrEqual(2600);
        expect(assembled.dynamicUserPrompt).not.toContain(catalogItem.title);
        for (const item of prose) expect(assembled.dynamicUserPrompt).toContain(item.text);
      }

      expect(assemble({ workspace: { ...workspace, referenceBundle: { items: [catalogItem] } } }).referenceInjectionTrace)
        .toMatchObject({ mode: 'none', candidateCount: 0, injectedCount: 0, injectedChars: 0,
          injectedTitles: [], injectedKinds: [], reason: 'no_prose_candidates' });
      expect(assemble({ contextWindowTokens: 4400 }).referenceInjectionTrace).toMatchObject({
        mode: 'none', candidateCount: 2, injectedCount: 0, reason: 'budget_exhausted', budgetChars: 0,
      });
    } finally {
      await kernel.stop();
    }
  });

  it('traces established voice with and without a scene match, and explicit reader recall', async () => {
    const kernel = await openKernel();
    try {
      const { items } = selectCuratedCraftExemplars({
        vibeProfile: vibe('hot_blooded'), worldStage: '东方玄幻',
      });
      const workspace: StoryWorkspaceSnapshot = {
        version: 3, soulMd: '为故乡修好水坝。', codex: [], volumeMilestonesMd: '',
        recentSummaries: [], whisperMd: '', pendingReaderNotes: [],
        referenceBundle: { items },
      };
      const recentChapters = [3, 4].map((chapterNumber) => ({
        chapterNumber, title: '浇筑', content: '堤坝合拢前，村民分批拖来砂石。'.repeat(150),
      }));
      const assemble = (recentProseTail: string, whisperMd = '') =>
        kernel.ctx.contextAssembler.assemble({
          bookTitle: '堤坝合拢', workspace: { ...workspace, whisperMd }, nextChapterNumber: 5,
          recentChapters, recentProseTail, contextWindowTokens: 16_384,
        }).referenceInjectionTrace;

      expect(assemble('砂石在堤坝下沉降。')).toMatchObject({
        mode: 'none', reason: 'voice_established_no_scene_match', candidateCount: 2,
        injectedCount: 0, voiceReason: 'mature_serial_prose',
      });
      expect(assemble('半口窑火。')).toMatchObject({
        mode: 'established_voice_scene', reason: 'scene_triggered_injected', candidateCount: 2,
        injectedCount: 1, voiceReason: 'mature_serial_prose', injectedTitles: [items[0].title],
      });
      expect(assemble('砂石在堤坝下沉降。', '语感回调，参考半口窑火。')).toMatchObject({
        mode: 'reader_correction_recall', reason: 'reader_correction_recalled',
        injectedTitles: expect.arrayContaining([items[0].title]), budgetChars: 2400,
      });
    } finally {
      await kernel.stop();
    }
  });

  it.each(['standin', 'agent_bridge'] as const)('persists an accurate %s trace through concurrent workspace edits and strips it in reader DTOs', async (provider) => {
    const kernel = await openKernel();
    try {
      const { project } = await kernel.ctx.storyCrew.commitEmpathyIntake({ queryFallback: '逆天邪神', skipAll: true });
      const invoke = vi.fn(async (_req: ModelInvocationRequest) => ({
        text: `# 风过旧门\n\n${'余珍掂了掂钥匙，把最轻的那把递到门房手里。'.repeat(18)}`,
      }));
      if (provider === 'agent_bridge') {
        const { prose_renderer } = kernel.router.getConfig().roleRoutes;
        kernel.router.updateConfig({
          roleRoutes: { prose_renderer: { ...prose_renderer, providerId: provider, model: 'milestone-b-writer' } },
        });
        kernel.router.setCustomInvoker(invoke);
      }
      const workspaceEdit = '流式写作期间保存的手记';
      let savedEdit = false;
      const chapter = await kernel.ctx.storyCrew.produceNextChapterStream(project.id, {
        awaitColdPath: true,
        callbacks: {
          onToken: () => {
            if (savedEdit) return;
            savedEdit = true;
            const workspace = kernel.canon.getActiveSnapshot(project.id, project.activeBranchId).workspace!;
            kernel.canon.saveWorkspaceOverride(project.id, project.activeBranchId, { ...workspace, soulMd: workspaceEdit });
          },
        },
      });
      expect(savedEdit).toBe(true);
      const root = kernel.ctx.storyCrew.getProjectDetailForPresentation(project.id, 'root');
      const trace = root.chapters[0].referenceInjectionTrace;
      expect(trace).toEqual(chapter.referenceInjectionTrace);
      expect(root.activeSnapshot.workspace?.lastReferenceTrace).toEqual(chapter.referenceInjectionTrace);
      expect(root.activeSnapshot.workspace?.soulMd).toBe(workspaceEdit);
      expect(trace).toMatchObject({ candidateCount: 2, chapterNumber: 1, voiceReason: 'insufficient_chapters' });
      if (provider === 'standin') {
        expect(trace).toMatchObject({
          mode: 'none', reason: 'standin_bypassed', injectedCount: 0, injectedChars: 0, injectedTitles: [], injectedKinds: [],
        });
      } else {
        expect(trace).toMatchObject({ mode: 'early_calibration', reason: 'early_calibration_injected', injectedCount: 2 });
        expect(trace?.injectedChars).toBeGreaterThanOrEqual(1100);
        expect(invoke).toHaveBeenCalledOnce();
        const prompt = invoke.mock.calls[0][0].dynamicUserPrompt;
        const items = root.activeSnapshot.workspace?.referenceBundle?.items.filter(isOriginalCalibrationItem) ?? [];
        expect(items).toHaveLength(2);
        expect(trace?.injectedChars).toBe(items.reduce((sum, item) => sum + item.text.length, 0));
        for (const item of items) expect(prompt).toContain(item.text);
      }

      const reader = kernel.ctx.storyCrew.getProjectDetailForPresentation(project.id, 'reader');
      expect(reader.chapters[0].referenceInjectionTrace).toBeUndefined();
      expect(reader.chapters[0].worldSnapshot.workspace).toBeUndefined();
      expect(reader.activeSnapshot.workspace).toBeUndefined();
      expect(JSON.stringify(reader)).not.toMatch(/referenceInjectionTrace|lastReferenceTrace/);
      expect(JSON.stringify(kernel.ctx.storyCrew.sanitizeChapterForReader(chapter)))
        .not.toMatch(/referenceInjectionTrace|lastReferenceTrace/);
    } finally {
      await kernel.stop();
    }
  });

  it('strips the trace from the reader SSE completion on a non-active branch', async () => {
    vi.stubEnv('NOVEL_HARNESS_REFERENCE_ONLINE', '0');
    vi.stubEnv('NOVEL_HARNESS_ORIGINAL_CALIBRATION', '1');
    const server = await createNovelHarnessServer({ listen: false, dbPath: ':memory:' });
    const { canon, ctx, router } = server.kernel;
    router.updateConfig({ lookAheadEnabled: false });
    try {
      const { project } = await ctx.storyCrew.commitEmpathyIntake({ queryFallback: '逆天邪神', skipAll: true });
      const opening = await ctx.storyCrew.produceNextChapterStream(project.id, { awaitColdPath: true });
      const fork = canon.forkBranch({
        projectId: project.id, parentBranchId: project.activeBranchId,
        fromChapterId: opening.id, name: '平行线', hypothesis: '在此留步',
      });
      const result = await server.dispatch<string>('POST', `/api/projects/${project.id}/chapters/stream?mode=reader`, { branchId: fork.id });
      expect(result.status).toBe(200);
      const done = JSON.parse(result.data.match(/event: done\ndata: (.+)\n/)![1]);
      expect(done.chapter.branchId).toBe(fork.id);
      expect(done.detail.chapters.map(({ id }: { id: string }) => id)).toEqual([opening.id]);
      expect(canon.getChapter(done.chapter.id)?.referenceInjectionTrace?.chapterNumber).toBe(2);
      expect(result.data).not.toMatch(/referenceInjectionTrace|lastReferenceTrace/);
      await ctx.storyCrew.waitForColdPath(project.id, fork.id);
    } finally {
      await server.close();
    }
  });
});
