import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReferenceBundle, StoryWorkspaceSnapshot } from '@novel-harness/contracts';
import {
  buildReferenceBundle,
  extractPublicCatalogQuery,
  isCatalogMetaItem,
  isOriginalCalibrationItem,
  isProseReferenceItem,
  isRealProseReferenceItem,
  isRealReferenceMaterial,
  normalizeWorkspaceReferenceItems,
  PUBLIC_DOMAIN_EXCERPTS,
  REFERENCE_ITEM_KINDS,
  selectAdaptiveReferences,
  selectExcerptSegmentForBudget,
} from '@novel-harness/crew';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  vi.unstubAllEnvs();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('ReferenceBundle 语料来源模块：单一 items 表示 / 查书隐私门禁 / 无静默截断与写作选段 / 合规来源与现代路线', () => {
  it('1. ReferenceBundle.items 为唯一来源表示：无双重写入槽位，且读者长语料采集时不默默截断', async () => {
    const paragraphs = Array.from({ length: 12 }, (_, idx) => {
      if (idx === 8) {
        return '第九段核心雨夜现场：青铜旧锁在雨夜阁楼里咔哒弹开，陈旧黑胶唱片停在最后半拍，对面窗台掠过一道拎着折叠雨伞的背影。';
      }
      return `第${idx + 1}段日常铺垫：午后阳光透过旧百叶窗洒在木地板上，街口早点摊收起了木凳，远处电车叮当驶过青石路口，空气里有温热豆浆和微潮的风声。`.repeat(
        7,
      );
    });
    const longUserExcerpt = paragraphs.join('\n\n');
    expect(longUserExcerpt.length).toBeGreaterThan(4500);

    const bundle: ReferenceBundle = await buildReferenceBundle('雨夜旧阁楼 悬疑线索', longUserExcerpt, {
      enableOnlineLookup: false,
      disableLocalCorpus: true,
    });

    // Single source representation: NO redundant dual-write properties!
    const raw = bundle as unknown as Record<string, unknown>;
    expect(Array.isArray(bundle.items)).toBe(true);
    expect('licensedExcerpts' in raw).toBe(false);
    expect('labeledOriginalExemplars' in raw).toBe(false);
    expect('catalogIdentity' in raw).toBe(false);
    expect('sources' in raw).toBe(false);

    // User excerpt preserved 100% verbatim without silent truncation!
    const userItem = bundle.items.find((i) => i.kind === REFERENCE_ITEM_KINDS.USER_EXCERPT);
    expect(userItem).toBeDefined();
    expect(userItem!.text).toBe(longUserExcerpt);
    expect(userItem!.text.length).toBe(longUserExcerpt.length);
    expect(userItem!.text).not.toContain('已按长度上限截断');
    expect(userItem!.source).toContain('user_provided:direct_input');
    expect(isRealProseReferenceItem(userItem!)).toBe(true);
    expect(isOriginalCalibrationItem(userItem!)).toBe(false);

    // Write-time segment selection within budget picks the relevant 9th paragraph, NOT blindly head-slicing!
    const selectedSegment = selectExcerptSegmentForBudget(
      userItem!.text,
      360,
      '今晚戏份回到雨夜阁楼，青铜旧锁和黑胶唱片再次出现',
    );
    expect(selectedSegment.length).toBeLessThanOrEqual(360);
    expect(selectedSegment).toContain('青铜旧锁');
    expect(selectedSegment).toContain('雨夜阁楼');

    // Also verify selectAdaptiveReferences in established Ch 3+ detects paragraph 9 inside full untruncated user_excerpt
    const workspace: StoryWorkspaceSnapshot = {
      version: 3,
      soulMd: '现代都市悬疑长篇。',
      creativeBrief: '保持冷静克制的现场感。',
      referenceBundle: bundle,
      codex: [],
      volumeMilestonesMd: '',
      recentSummaries: [
        { chapterNumber: 1, title: '第1章', summary: '主角住进老街阁楼。' },
        { chapterNumber: 2, title: '第2章', summary: '夜里发现奇怪的旧锁。' },
      ],
      whisperMd: '',
      pendingReaderNotes: [],
    };

    const adaptive = selectAdaptiveReferences({
      workspace,
      nextChapterNumber: 3,
      recentProseTail: '雨水顺着窗沿滴落，他盯着阁楼门上那把青铜旧锁，耳边仿佛又响起停在半拍的黑胶唱片声。',
      recentChaptersCount: 2,
    });
    expect(adaptive.mode).toBe('established_voice_scene');
    expect(adaptive.items).toHaveLength(1);
    expect(adaptive.items[0]!.text).toContain('青铜旧锁');
    expect(adaptive.items[0]!.text.length).toBeLessThanOrEqual(700);
  });

  it('2. 在线查书隐私门禁：只发送明确公开书目词，绝不提交私密灵感段落或读者节选', async () => {
    // Direct public book/author terms allowed
    expect(extractPublicCatalogQuery('挪威的森林 村上春树')).toBe('挪威的森林 村上春树');
    expect(extractPublicCatalogQuery('《三体》 刘慈欣')).toBe('三体 刘慈欣');

    // Private inspiration wrapping a bracketed book title -> extracts ONLY the bracketed title!
    expect(
      extractPublicCatalogQuery(
        '我想写一个像《挪威的森林》那样带着我大学暗恋与失恋秘密的私人故事，主角叫陈默。',
      ),
    ).toBe('挪威的森林');

    // Pure private creative pitch / multiline / dialogue / pure generic genre tags -> blocked (null)!
    expect(
      extractPublicCatalogQuery('我想写一个关于我前任在雨夜失踪后留下日记的私密悬疑故事，主角叫林深'),
    ).toBeNull();
    expect(extractPublicCatalogQuery('第一行草稿\n第二行私密设定')).toBeNull();
    expect(extractPublicCatalogQuery('“你真的不打算回去了吗？”他低声问道。')).toBeNull();
    expect(extractPublicCatalogQuery('古风 江湖 雪夜 复仇')).toBeNull();

    // Verify outbound fetch calls NEVER receive private text or userExcerpt
    const calledUrls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      calledUrls.push(url);
      if (url.includes('wikipedia.org')) {
        return new Response(
          JSON.stringify({
            query: {
              pages: {
                '101': {
                  index: 1,
                  title: '挪威的森林',
                  fullurl: 'https://zh.wikipedia.org/wiki/%E6%8C%AA%E5%A8%81%E7%9A%84%E6%A3%AE%E6%9E%97',
                  extract: '《挪威的森林》是日本作家村上春树于1987年出版的长篇现代都市青春小说。',
                },
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ docs: [] }), { status: 200 });
    };

    const secretInspiration = '我大学前任的私密日记细节SECRET_PRIVATE_NOTE';
    const secretExcerpt = '这是读者贴进来的私人节选SECRET_USER_EXCERPT_DO_NOT_SEND';

    const bundle = await buildReferenceBundle(
      `希望像《挪威的森林》那样，融进${secretInspiration}`,
      secretExcerpt,
      {
        enableOnlineLookup: true,
        fetchImpl: mockFetch,
        disableLocalCorpus: true,
      },
    );

    expect(calledUrls.length).toBeGreaterThan(0);
    for (const u of calledUrls) {
      const decoded = decodeURIComponent(u);
      expect(decoded).toContain('挪威的森林');
      expect(decoded).not.toContain('SECRET_PRIVATE_NOTE');
      expect(decoded).not.toContain('SECRET_USER_EXCERPT_DO_NOT_SEND');
      expect(decoded).not.toContain('私密日记');
    }

    // Pure private seed without bracketed book title triggers ZERO outbound requests
    const privateCalledUrls: string[] = [];
    await buildReferenceBundle(
      '我想写一个关于我大学前任失踪的都市故事，主角叫林深，暗恋十年不敢开口',
      secretExcerpt,
      {
        enableOnlineLookup: true,
        fetchImpl: async (input) => {
          privateCalledUrls.push(String(input));
          return new Response('{}', { status: 200 });
        },
        disableLocalCorpus: true,
      },
    );
    expect(privateCalledUrls).toHaveLength(0);

    // catalog_meta is strictly separated from prose and excluded from writer reference pack!
    const catalogItem = bundle.items.find(isCatalogMetaItem);
    expect(catalogItem).toBeDefined();
    expect(catalogItem!.text).toContain('非小说正文');
    expect(catalogItem!.source).toContain('wikipedia_zh_api');
    expect(isProseReferenceItem(catalogItem!)).toBe(false);
    expect(isRealReferenceMaterial(catalogItem!)).toBe(true);

    const normalizedForWriter = normalizeWorkspaceReferenceItems(bundle);
    expect(normalizedForWriter.some((i) => i.kind === REFERENCE_ITEM_KINDS.CATALOG_META)).toBe(false);
    expect(normalizedForWriter.some((i) => i.kind === REFERENCE_ITEM_KINDS.USER_EXCERPT)).toBe(true);
  });

  it('3. 在线查书超时、异常与 Open Library 降级：可靠不抛错、不编造出处', async () => {
    // Case A: Wikipedia hangs -> aborts on timeout -> Open Library succeeds
    const timeoutAndFallbackFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.includes('wikipedia.org')) {
        return await new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        });
      }
      return new Response(
        JSON.stringify({
          docs: [
            {
              key: '/works/OL12345W',
              title: 'Norwegian Wood',
              author_name: ['Haruki Murakami'],
              first_publish_year: 1987,
              subject: ['Fiction', 'Tokyo', 'Coming of age'],
            },
          ],
        }),
        { status: 200 },
      );
    };

    const resFallback = await buildReferenceBundle('Norwegian Wood Murakami', undefined, {
      enableOnlineLookup: true,
      onlineTimeoutMs: 120,
      fetchImpl: timeoutAndFallbackFetch,
      disableLocalCorpus: true,
      enableOriginalCalibrationFallback: false,
    });
    const olItem = resFallback.items.find(isCatalogMetaItem);
    expect(olItem).toBeDefined();
    expect(olItem!.source).toContain('https://openlibrary.org/works/OL12345W');
    expect(olItem!.text).toContain('1987');
    expect(olItem!.text).toContain('非小说正文');

    // Case B: All endpoints fail with HTTP 500 / malformed JSON -> clean graceful fallback, zero fabricated items
    const failingFetch: typeof fetch = async () => new Response('not-json', { status: 500 });
    const resFailed = await buildReferenceBundle('某本冷门书 某作者', undefined, {
      enableOnlineLookup: true,
      onlineTimeoutMs: 150,
      fetchImpl: failingFetch,
      disableLocalCorpus: true,
      enableOriginalCalibrationFallback: false,
    });
    expect(resFailed.items).toEqual([]);
    expect((resFailed.notes ?? []).join('\n')).toContain('降级');
  });

  it('4. 本地授权语料目录检索：要求明确 license、保留长文本不静默截断、不相关返回 0 条', async () => {
    const corpusDir = await makeTempDir('nh-licensed-corpus-');
    const longLicensedBody =
      '授权正文首段：深秋港口起雾，汽笛声穿过集装箱码头。\n\n' +
      '授权正文展开：'.repeat(180) +
      '她在值班室台灯下折好那张潮湿的船期表，没有抬头，只把热茶往桌沿推了半寸。';

    // Valid licensed JSON entry
    await fs.writeFile(
      path.join(corpusDir, 'harbor.json'),
      JSON.stringify([
        {
          id: 'lic_harbor_01',
          title: '雾港夜班',
          workTitle: '雾港记事',
          author: '授权作者甲',
          license: 'CC-BY-4.0',
          source: 'studio_authorized_pack',
          register: 'modern_vernacular',
          tags: ['现代都市', '港口', '悬疑', '克制', '雾夜'],
          text: longLicensedBody,
        },
      ]),
      'utf8',
    );

    // Valid licensed Markdown with frontmatter
    await fs.writeFile(
      path.join(corpusDir, 'bamboo.md'),
      `---
title: 竹林夜雨
workTitle: 寒山剑录
author: 授权作者乙
license: Author-Written-Permission-2026
source: internal_archive
register: classical_vernacular
tags: 古风, 江湖, 剑客, 夜雨
---
夜雨打透青竹笠，他按住腰间断剑，听见三丈外枯叶轻响半声。`,
      'utf8',
    );

    // Unlicensed raw dump (missing license) -> MUST be rejected!
    await fs.writeFile(
      path.join(corpusDir, 'unlabeled.txt'),
      '这是一段没有任何授权声明的神秘港城雾夜文本，绝不应该被纳入合规语料库。',
      'utf8',
    );

    // Relevant modern harbor query -> retrieves full untruncated licensed JSON entry, rejects unlabeled & classical
    const generateOriginalCalibration = vi.fn(async () => ({ text: '这段原创试音本应在真实正文入包后直接跳过，因此不会出现。' }));
    const hitHarbor = await buildReferenceBundle('现代都市 港口 雾夜 悬疑', undefined, {
      enableOnlineLookup: false,
      localCorpusDir: corpusDir,
      generateOriginalCalibration,
    });
    const licensedItems = hitHarbor.items.filter(
      (i) => i.kind === REFERENCE_ITEM_KINDS.LICENSED_EXCERPT,
    );
    expect(licensedItems).toHaveLength(1);
    expect(licensedItems[0]!.title).toContain('雾港记事');
    expect(licensedItems[0]!.text).toBe(longLicensedBody);
    expect(licensedItems[0]!.source).toContain('license=CC-BY-4.0');
    expect(licensedItems[0]!.source).toContain('local_licensed:harbor.json');
    expect(hitHarbor.items.some((i) => i.text.includes('没有任何授权声明'))).toBe(false);
    // Since real licensed prose matched, no synthetic calibration fallback should be added
    expect(hitHarbor.items.some(isOriginalCalibrationItem)).toBe(false);
    expect(generateOriginalCalibration).not.toHaveBeenCalled();

    // Irrelevant query -> 0 licensed items ("不相干宁缺勿滥")
    const missRes = await buildReferenceBundle('星际虫族 机甲 宇宙战舰', undefined, {
      enableOnlineLookup: false,
      localCorpusDir: corpusDir,
      enableOriginalCalibrationFallback: false,
    });
    expect(missRes.items).toEqual([]);
  });

  it('5. 可核实公版选集按相关性与语域保真检索：古典匹配精准、跨时代/无关输入宁缺勿滥', async () => {
    // Every built-in PD excerpt has authorDeathYear <= 1945 & wikisource URL
    for (const entry of PUBLIC_DOMAIN_EXCERPTS) {
      expect(entry.authorDeathYear).toBeLessThanOrEqual(1945);
      expect(entry.wikisourceUrl).toContain('zh.wikisource.org');
      expect(entry.text.length).toBeGreaterThan(50);
    }

    // Direct classical match -> Shuihu
    const shuihu = await buildReferenceBundle('水浒传 林冲 风雪', undefined, {
      enableOnlineLookup: false,
      disableLocalCorpus: true,
    });
    const pdShuihu = shuihu.items.filter((i) => i.kind === REFERENCE_ITEM_KINDS.PUBLIC_DOMAIN_EXCERPT);
    expect(pdShuihu.length).toBeGreaterThanOrEqual(1);
    expect(pdShuihu[0]!.title).toContain('水浒传');
    expect(pdShuihu[0]!.source).toContain('zh.wikisource.org');
    expect(isRealProseReferenceItem(pdShuihu[0]!)).toBe(true);

    // Thematic classical match -> Zhiguai -> Liaozhai
    const zhiguai = await buildReferenceBundle('中式志怪 狐妖 诡谲 古宅', undefined, {
      enableOnlineLookup: false,
      disableLocalCorpus: true,
    });
    expect(
      zhiguai.items.some(
        (i) => i.kind === REFERENCE_ITEM_KINDS.PUBLIC_DOMAIN_EXCERPT && i.title.includes('聊斋志异'),
      ),
    ).toBe(true);

    // Republic-era quiet everyday match -> modern vernacular PD (Xiaohong / Luxun)
    const minguo = await buildReferenceBundle('民国 小城日常 慢热 孤独 烟火', undefined, {
      enableOnlineLookup: false,
      disableLocalCorpus: true,
    });
    expect(
      minguo.items.some(
        (i) => i.kind === REFERENCE_ITEM_KINDS.PUBLIC_DOMAIN_EXCERPT && i.title.includes('呼兰河传'),
      ),
    ).toBe(true);

    // Hard sci-fi -> ZERO classical/Republic PD contamination!
    const scifiNoCal = await buildReferenceBundle('硬科幻 太空 宇宙社会学', undefined, {
      enableOnlineLookup: false,
      disableLocalCorpus: true,
      enableOriginalCalibrationFallback: false,
    });
    expect(scifiNoCal.items).toEqual([]);

    // Unrelated gibberish -> ZERO items (neither PD nor synthetic calibration!)
    const gibberish = await buildReferenceBundle('xyz999 量子马铃薯 毫无关联', undefined, {
      enableOnlineLookup: false,
      disableLocalCorpus: true,
    });
    expect(gibberish.items).toEqual([]);
  });

  it('6. 无匹配真实原文时的现代类型路线：明确标签区分可选原创试音与真实材料，且无硬编码现代作品剧情', async () => {
    vi.stubEnv('NOVEL_HARNESS_ORIGINAL_CALIBRATION', undefined);
    const defaultBundle = await buildReferenceBundle('现代都市 克制日常 雨夜 留白', undefined, {
      enableOnlineLookup: false, disableLocalCorpus: true,
    });
    expect(defaultBundle.items).toEqual([]);
    const explicitBundle = await buildReferenceBundle('现代都市 克制日常 雨夜 留白', undefined, {
      enableOnlineLookup: false, disableLocalCorpus: true, enableOriginalCalibrationFallback: true,
    });
    expect(explicitBundle.items.filter(isOriginalCalibrationItem)).toHaveLength(1);
    vi.stubEnv('NOVEL_HARNESS_ORIGINAL_CALIBRATION', 'true');
    // Case A: Modern genre signals directly in seed -> attaches 1 clearly labeled optional original_calibration
    const modernUrban = await buildReferenceBundle('现代都市 克制日常 雨夜 留白', undefined, {
      enableOnlineLookup: false,
      disableLocalCorpus: true,
    });
    expect(modernUrban.items.some(isRealProseReferenceItem)).toBe(false);
    const calItems = modernUrban.items.filter(isOriginalCalibrationItem);
    expect(calItems).toHaveLength(1);
    expect(calItems[0]!.kind).toBe(REFERENCE_ITEM_KINDS.ORIGINAL_CALIBRATION);
    expect(calItems[0]!.title).toContain('可选原创试音');
    expect(calItems[0]!.title).toContain('非真实原著');
    expect(calItems[0]!.text).toContain('非任何已出版作品原文');
    expect(calItems[0]!.source).toContain('material=synthetic_optional');
    expect(isRealReferenceMaterial(calItems[0]!)).toBe(false);
    expect(isProseReferenceItem(calItems[0]!)).toBe(true);

    // Case B: Modern genre discovered ONLY via verifiable online catalog_meta (ZERO hardcoded book names!)
    const mockModernWiki: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('wikipedia.org')) {
        return new Response(
          JSON.stringify({
            query: {
              pages: {
                '202': {
                  index: 1,
                  title: '三体',
                  fullurl: 'https://zh.wikipedia.org/wiki/%E4%B8%89%E4%BD%93',
                  extract: '《三体》是刘慈欣于2006年发表的长篇硬科幻小说，讲述地球文明与深空外星文明的博弈与推演。',
                },
              },
            },
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ docs: [] }), { status: 200 });
    };

    const threeBody = await buildReferenceBundle('三体 刘慈欣', undefined, {
      enableOnlineLookup: true,
      fetchImpl: mockModernWiki,
      disableLocalCorpus: true,
    });
    const realMeta = threeBody.items.filter(isCatalogMetaItem);
    const syntheticCal = threeBody.items.filter(isOriginalCalibrationItem);
    expect(realMeta).toHaveLength(1);
    expect(threeBody.items.filter(isRealProseReferenceItem)).toHaveLength(0);
    expect(syntheticCal).toHaveLength(1);
    expect(syntheticCal[0]!.title).toContain('现代硬科幻');
    // Strict provenance separation: meta is real material (non-prose), calibration is synthetic (non-real)
    expect(isRealReferenceMaterial(realMeta[0]!)).toBe(true);
    expect(isRealReferenceMaterial(syntheticCal[0]!)).toBe(false);

    // Case C: Opting out of original calibration leaves ONLY verifiable real materials (catalog_meta)
    const threeBodyRealOnly = await buildReferenceBundle('三体 刘慈欣', undefined, {
      enableOnlineLookup: true,
      fetchImpl: mockModernWiki,
      disableLocalCorpus: true,
      enableOriginalCalibrationFallback: false,
    });
    expect(threeBodyRealOnly.items).toHaveLength(1);
    expect(threeBodyRealOnly.items[0]!.kind).toBe(REFERENCE_ITEM_KINDS.CATALOG_META);

    // Case D: Offline bare modern book name with zero generic genre words -> honest empty items (no hardcoding!)
    const bareModernOffline = await buildReferenceBundle('逆天邪神 火星引力', undefined, {
      enableOnlineLookup: false,
      disableLocalCorpus: true,
    });
    expect(bareModernOffline.items).toEqual([]);
  });
});
