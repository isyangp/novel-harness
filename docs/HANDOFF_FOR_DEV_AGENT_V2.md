# 致开发 Agent 的交接手册：Novel Harness v2.0 叙事内核升级与 Phase 0.5 样章验证

> **发件人**：产品方案经理 & 产品发起人  
> **收件人**：开发 Agent（Tech Lead / Implementation Agent）  
> **核心原则**：**先验文字灵魂，暂缓大改前端！** 本次交付的最高优先级不是堆新页面，而是按 [UPGRADE_PLAN_V2_NOVEL_HARNESS.md](file:///Users/yp/Desktop/tools/Novel%20Harness/docs/UPGRADE_PLAN_V2_NOVEL_HARNESS.md) 升级 `Novel Harness` 核心写作链路，并用**真实 DeepSeek API**跑出一份可供产品发起人亲自盲读验收的 **3 章高质量对比样章包**。

---

## 一、开工前必读（摸清家底，绝不重复造轮子）

请先依次阅读以下 3 份文档，建立完整上下文：
1. [CURRENT_ARCHITECTURE_HANDOVER.md](file:///Users/yp/Desktop/tools/Novel%20Harness/docs/CURRENT_ARCHITECTURE_HANDOVER.md) —— 明确现有代码库哪些是真底座、哪些是面具、本地便携 Node 24 路径在哪；
2. [UPGRADE_PLAN_V2_NOVEL_HARNESS.md](file:///Users/yp/Desktop/tools/Novel%20Harness/docs/UPGRADE_PLAN_V2_NOVEL_HARNESS.md) —— **本次升级的唯一权威产品蓝图**（正式取代旧版 `CONCEPT_V2_EXPERIENCE.md`）；
3. [优秀的作品.md](file:///Users/yp/Desktop/tools/Novel%20Harness/docs/优秀的作品.md) —— 产品发起人亲选的审美标杆语料，请重点体会其中**情绪蓄水、具体烟火锚点、人物品格与极简人话收刀**的质感，并可作为首批本地「原文浸润语料库」种子素材。

### 明确边界：什么绝对不动，什么聚焦改造
* **✅ 保持不动 / 直接复用**：
  * `packages/kernel/src/harness.ts`（Cordis 微内核）、`lookahead.ts`（预拍队列）、`registry.ts`；
  * `packages/canon/src/store.ts`（SQLite 事件溯源与平行宇宙 DAG 分叉逻辑）、`isolation.ts`（物理信息隔离核心函数）；
  * `apps/web/` 全部前端页面——**Stage 1（Phase 0.5 灵魂验证期）不要重做前端样式！**（仅需确保 `npm run build` 和现有 L1/L2 测试因新增可选字段保持向后兼容、全绿通过即可；前端去电路板改造留到样章验收通过后的 Stage 2。）
* **🎯 本次聚焦攻坚目录**：
  * `packages/contracts/src/index.ts`（增量扩展类型，向后兼容）
  * `packages/kernel/src/providers.ts` & `router.ts`（拆除静默降级暗雷 + 确保非 JSON 文本与真实缓存统计）
  * `packages/canon/src/linter.ts`（支持三维活态账本增量归约）
  * `packages/crew/src/`（**核心重写/升级区**：原文浸润引擎 + 作家大脑三步主链 + 按需隔离排练 + 独立去油编辑）
  * `tests/eval/`（新增 Phase 0.5 真实 API 盲测样章生成脚本）

---

## 二、开工第一刀：必须先拆除的 3 颗旧代码暗雷

在跑真模型之前，请务必先清理以下 3 个会严重污染实验结果的旧实现：

1. **拆除“真 API 静默回退假模板”暗雷**
   * 现状问题：`director.ts` / `actorSandbox.ts` / `proseAndCritic.ts` / `dnaDecoder.ts` 在真实 API 模式下，只要 JSON 解析失败或长度不达标，就会静默回退到 `buildStandIn*` 假模板，导致用户分不清看到的是大模型还是硬编码模板。
   * **改造要求**：仅当 `activeMode === 'standin'` 时才允许走 `buildStandIn*`；一旦走真实 API（`openai_compat` / `dsh_sdk`），格式解析失败必须走**最多 1~2 次结构化修复重试**，若仍失败直接抛出明确可读错误，**严禁静默塞入假模板文本**！
2. **拆除“用 `jsonMode: true` 写小说正文”的紧箍咒**
   * 现状问题：[proseAndCritic.ts](file:///Users/yp/Desktop/tools/Novel%20Harness/packages/crew/src/plugins/proseAndCritic.ts#L191) 强迫主笔在 JSON 字符串里吐 2500 字小说，严重破坏模型的换行呼吸感、引号排版和文学流畅度，还极易触发截断或转义错误。
   * **改造要求**：**主笔（Master Drafter）与去油编辑（Ruthless Editor）一律设置 `jsonMode: false`，输出纯净自然中文小说文本！** 章节标题可用首行约定格式（如 `# 第X章 标题`）轻量提取；钩子与状态增量交由后续轻量场务步骤独立提取。
3. **拆除“用另一种 AI 腔替换旧 AI 腔”的假去油逻辑**
   * 现状问题：[proseAndCritic.ts](file:///Users/yp/Desktop/tools/Novel%20Harness/packages/crew/src/plugins/proseAndCritic.ts#L52-L73) 的 `sanitizeBlacklistClichés()` 把`嘴角勾起一抹`硬替换为`唇边挑起一分`、`空气仿佛凝固`替换为`满室骤然静得能听见灯芯爆响`，反而更酸臭、更像 AI。
   * **改造要求**：废除硬编码同义替换表，交由独立的**「去油编辑（Ruthless Editor）」**在语义和节奏层面做真减法与人话改写。

---

## 三、数据契约与记忆账本的增量升级（`contracts` + `canon`）

> 兼容要求：所有新增字段尽量设为可选或带安全默认值，保证旧数据库记录与既有 L1/L2 测试平滑通过。

### 1. 前台成品与后台电路板物理隔离（`BookDnaCard` 升级）
在 `packages/contracts/src/index.ts` 中，将“给读者看的”与“给剧组用的”彻底拆分：

```ts
// 前台可见：极简、克制、零“懂哥点评”
export interface ReaderPrelude {
  displayTitle: string;            // 如：星落彼岸 · 私享新篇
  evocativeQuote: string;          // 一句直击回忆的氛围引语/原著神韵（非分析评价！）
  moodWhisper: string;             // 一句极克制的诗意共鸣（绝不出现“我太懂你了/情绪毒药”等分析腔）
  optionalTweaks: DnaTweakOption[];// 2~3 个极轻的口味倾向，不喧宾夺主
}

// 后台机密：严禁直接透传到普通阅读/选品 UI！
export interface InternalStoryBible {
  sourceReference: string;         // 用户原始 Give Anything 输入
  emotionalSpine: string;          // 一句话灵魂母题（如：杀手拼命抓住烟火日常，又亲手推开）
  storyPremiseArc: string;         // 故事构想与前 10 章大势走向
  worldAndPowerSystem: string[];   // 世界观秩序、战力标尺、功法/权谋硬代价
  pacingProfile: 'slow_burn_warmth' | 'passionate_escalate' | 'suspense_irony';
  primingExcerpts: Array<{         // 【核心】原文情绪浸润切片（仅供后台暖场，严禁照抄正文）
    purpose: 'daily_breath' | 'emotional_peak' | 'action_tension';
    sourceLabel: string;
    excerpt: string;               // 150~350 字高浓度语感切片
  }>;
  styleTaboos: string[];           // 本风格绝对禁止的破坏氛围写法
}
```

### 2. 全息活人角色卡（`SeedCharacterSpec` & `CharacterState` 增量字段）
补充能真正让角色立住的“品格、性格、战力、执念与原声标本”字段：

```ts
export interface CharacterSoulProfile {
  virtueAndCode: string;           // 品格与底线（死也不退让的原则）
  temperamentAndFlaw: string;      // 性格底色 + 反差漏气口（哪里会犯傻/嘴硬/有烟火气）
  coreObsession: string;           // 核心执念（最想要又最怕失去的具体之物）
  powerTierAndCost: string;        // 战力/能力定位 + 动用底牌的硬代价
  speechTaboos: string[];          // 绝对不会怎么说话（如：不讲排比大道理、不端着打机锋）
  voiceSamples: string[];          // 3~5 句极具活人感的不同情绪原声例句（Few-Shot）
}
```

### 3. 三维活态记忆账本（`WorldSnapshot` 增量字段）
在现有 `characters` / `secrets` / `foreshadowing` 基础上，新增 3 项极轻但高杠杆的作家记忆结构，并在 `packages/canon/src/linter.ts` 的 `applyStateDelta()` 中实现确定性更新：

```ts
export type ChapterMoodPhase = 'build_up' | 'escalate' | 'payoff';

export interface LivingAnchor {
  id: string;
  label: string;                   // 如：补丁大熊猫玩偶 / 骨科小诊所约定
  emotionalWeight: string;         // 它为什么对角色重要（1 句话）
  introducedChapter: number;
  lastCallbackChapter?: number;
  status: 'active' | 'shattered' | 'fulfilled';
}

export interface UnpaidDebt {
  id: string;
  kind: 'thrill_grudge' | 'emotional_promise' | 'mystery_threat';
  summary: string;                 // 还没还的仇 / 还没兑现的诺 / 逼近的劫
  createdChapter: number;
  intensity: 1 | 2 | 3 | 4 | 5;
  resolved: boolean;
}

export interface MiniArcState {
  arcIndex: number;
  chapterInArc: number;            // 当前处于小周期第几章（1~5）
  plannedArcLength: number;        // 3~5 章
  currentPhase: ChapterMoodPhase;  // build_up(蓄水) | escalate(加压) | payoff(清偿)
  arcGoal: string;                 // 本小周期要兑现的核心情绪/剧情落点
}
```

---

## 四、`packages/crew` 核心写作管线重构规格

### 1. 原文情绪浸润引擎（`packages/crew/src/priming/`）
* 建立轻量本地标杆语料库（如 `packages/crew/src/priming/corpus.ts`），先收录 [优秀的作品.md](file:///Users/yp/Desktop/tools/Novel%20Harness/docs/优秀的作品.md) 中的《逆天邪神》《隐杀》《斗罗大陆》高情绪切片，以及后续可扩展的经典风味语料；
* **运行机制**：
  1. 当用户 Give Anything（书名 / 作者 / 角色 / 氛围）时，先检索本地语料库匹配最契合的原文切片；
  2. 若无本地精确命中，由强模型策划步在后台生成/召回 2~3 段高还原度的语感与情绪切片（含“日常呼吸切片”+“情感/动作高潮切片”）写入 `InternalStoryBible.primingExcerpts`；
  3. **前缀缓存黄金布局**：将 `InternalStoryBible` 中的**灵魂母题 + 原文情绪浸润切片 + 核心角色原声例句**打包为一个跨章字节恒定的 `storySoulPrefix`，置于主笔 `stablePrefixPrompt` 的最前端——既给模型做足“情绪暖场”，又最大化触发 DeepSeek 云端 Prefix-Cache！
  4. **防抄袭硬指令**：明确约束主笔“上述片段仅用于校准叙事呼吸、句子体温、克制程度与人物原声质感，严禁复述或照搬原著人名与桥段（除非用户显式选择了同人平行宇宙模式）”。

### 2. 新四步主链（替代旧的“每章硬排练 + JSON 缝合”）

请重构 `StoryCrewOrchestrator.runCrewPipeline`：

1. **Step 1：作家大脑轻定调（`StoryArchitect` / 升级 `director.ts` + `screenwriter.ts`）**
   * 输入：当前 `WorldSnapshot`（含三维账本 `MiniArcState` / `livingAnchors` / `unpaidDebts`）、用户最近递的纸条/空投名场面、上一章简要总结。
   * 输出轻量 JSON **`WriterStickyNote`（半页纸创作便利贴）**：
     * `moodPhase`: `'build_up' | 'escalate' | 'payoff'`（双轨调度，绝不强迫每章反转！）
     * `readerAftertaste`: 读完本章希望读者心里留下的那一口气（1 句话）
     * `povCharacterId`: 锁定单一贴身视角角色（**严禁全知上帝视角偷写他人内心**）
     * `hardBeats`: 2~3 条本章必须发生的硬事实（兼顾故事推进、情感流动与战力/世界硬规则）
     * `anchorsToTouch`: 本章顺手埋入或回收的 1~2 个具体生活/情感锚点
     * `needIsolatedRehearsal`: `boolean`（**按需开关**：仅当本场存在强信息差博弈、审讯试探或关键误解时为 `true`，普通日常蓄水章或直球情绪爆发章设为 `false`，省时省钱保文气！）
     * `rehearsalFocus`（可选）：仅当开关为 `true` 时，交代要碰出哪 2~3 句带信息差的交锋点。

2. **Step 1.5（按需旁路）：轻量信息隔离排练（`actorSandbox.ts`）**
   * 仅当 `needIsolatedRehearsal === true` 时触发；
   * 继续严格调用代码级 `buildCharacterPrivateView(snapshot, actorId)`，但只作为**“高张力对白/误解灵感素材”**喂给主笔参考，**绝不强迫主笔机械照抄 JSON 动作字段**。

3. **Step 2：主笔整章沉浸直出（`MasterDrafter` / 升级 `proseRenderer`）**
   * **`jsonMode: false`（关键！）**，`temperature: 0.85~0.95`（DeepSeek 创意写作区间，请实测微调）。
   * `stablePrefixPrompt`：恒定的 `storySoulPrefix`（原文情绪浸润切片 + 灵魂母题 + 角色活人档案与原声例句 + 核心世界与战力规则 + 基础写作纪律：80% 透明自然人话、20% 关键瞬间减速落刀、单 POV 贴身视角、开篇 300 字严禁科普世界观百科）。
   * `dynamicUserPrompt`：
     * **上一章最后 800~1200 字原文**（第 1 章衔接所选试片末尾）——这是保证连载语感丝滑无缝的最强抓手！
     * 本章 `WriterStickyNote`（半页纸便利贴）；
     * 当前场景事实（角色伤势/位置/战力状态/关键物品）；
     * 可选的隔离排练灵感切片。
   * 产出：完整流畅的 2000~3000 字整章初稿（纯文本）。

4. **Step 3：独立去油编辑（`RuthlessEditor` / 升级 `criticLinter`）**
   * **`jsonMode: false`**，较低温度（`0.3~0.4`），直接输出精修后的纯净成稿。
   * **去油手术刀 5 条铁律（只做减法与改人话，严禁画蛇添足扩写）**：
     1. **杀过度表演文学腔**：删掉密度过高的精巧比喻和刻意镜头特写（如“细纹正好映在瞳孔里”“声音像量尺一样”）；
     2. **杀段末总结与鸡汤升华**：一刀切掉“这一刻他终于明白……”“命运的齿轮开始转动……”“唯有懂局的人才知道……”这类说教尾句，让画面和对话自己停在余韵里；
     3. **杀塑料书面台词**：把角色嘴里端着架子、排比工整、像念剧本的台词，改成符合其原声标本的活人口语；
     4. **破节拍器句式**：打破连续多个等长句、高频“不是……而是……”“仿佛……一般”的 AI 节奏，在情感落刀或动作爆发处敢用极短句与留白；
     5. **守单 POV 红线**：删掉偷窥非视角角色内心活动的上帝视角旁白。
   * *注：原有的静态 AI 套话黑名单保留作为**后置体检告警/评测指标**，不再做低级硬编码字符串替换。*

5. **Step 4：后台场务记账 + 角色隐藏心声花絮（`canonSteward` + 按需 `secretDiary`）**
   * 用高速低价档模型（`jsonMode: true`，低温度 `0.2`）从**精修后的完整成稿**提取三维 `ChapterStateDelta`（注意：传给场务的正文不要再截断为 `slice(0, 1800)`，请传入全章正文，防止漏记章末事件！），执行 `applyStateDelta` + `lintWorldStateConsistency` 原子落库。
   * 用物理隔离视图 `buildCharacterPrivateView` 为本场 1~2 位关键非视角角色生成 **「片场花絮 / 未说出口的心声」**（产品核心增值体验，保留！）。

---

## 五、本次交付唯一首要目标：Phase 0.5 真实 API 盲测样章验证

**请按以下顺序推进，完成 Stage 1 后立即停下来，把样章交给产品发起人品鉴，再决定是否启动 Stage 2（SSE + 静谧前端 UI 改造）：**

### Stage 1 必交付清单（Milestone 0.5）
1. **核心代码改造完成且构建测试全绿**：
   * `npm run build` 零报错；
   * `npm test`（L1/L2 原有测试 + 新增的“禁止真 API 静默降级”“三维活态账本归约”“非 JSON 主笔输出”单测）全部通过。
2. **新增 Phase 0.5 盲测对比脚本**：`tests/eval/blind-taste-benchmark.ts`（增加 npm script `npm run sample:v2`）
   * 从环境变量读取真实密钥（如 `DEEPSEEK_API_KEY`、`DEEPSEEK_BASE_URL` 默认 `https://api.deepseek.com/v1`、`DEEPSEEK_MODEL` 默认 `deepseek-chat`），**绝不把 API Key 写入任何代码或日志**；
   * 针对产品发起人指定的经典风味（默认跑两组最能检验成色的风味，或支持命令行参数选择）：
     * **测试题 1（偏情感蓄水与克制刀）**：输入 `隐杀 愤怒的香蕉`（或 `逆天邪神 星瞳茉莉`，优先跑用户最想先看的一题，单题 3 章总费用约 ¥0.3~¥1.0）；
     * 同题并行/串行产出两份 **连续前 3 章完整小说**：
       * **盲测卷甲（裸写基线）**：仅用一段简洁自然的常规提示词，让同一个 DeepSeek 模型连写前 3 章；
       * **盲测卷乙（Novel Harness v2.0）**：完整跑通 `Give Anything → 后台 StoryBible + 原文情绪浸润 → 3 章波浪（蓄水→加压→清偿）→ 非 JSON 整章主笔 → 独立去油编辑 → 三维状态机` 真实代码链路，产出前 3 章 + 角色隐藏心声花絮 + 前台「书魂引子」预览文本。
   * 输出两份**干净的阅读版 Markdown 文件**到 `data/samples/` 目录（例如 `sample_blind_A.md`、`sample_blind_B.md`，外加一份独立的 `sample_reveal_and_telemetry.md` 揭晓哪份是新架构、记录真实 Token 消耗、Prefix-Cache 命中率、单章耗时与成本、以及后台的 `WriterStickyNote` 与账本变化）。
3. **验证完成后汇报**：
   * 向产品发起人直接提供那两份纯净样章文件路径，请发起人亲自盲读打分与挑刺；
   * 同步报告真实 DeepSeek API 下的单章平均耗时、真实缓存命中率与单章成本。

### Stage 2（等发起人读完样章签字“上头”后再启动）
* `apps/server` 升级 SSE 实时流式推送；
* `apps/web` 按 [UPGRADE_PLAN_V2_NOVEL_HARNESS.md](file:///Users/yp/Desktop/tools/Novel%20Harness/docs/UPGRADE_PLAN_V2_NOVEL_HARNESS.md) 第五节完成**电路板物理隔离**（砍掉“懂哥 DNA 卡”“导演画外音”“悬念剧透框”）与 Sudowrite / DeepSeek 级静谧放映厅美学重构。

---

## 六、环境提醒（防踩坑）
* 宿主机未全局安装 Node，所有命令务必前置便携版 Node 24：
  ```bash
  export PATH="/Users/yp/Desktop/tools/Novel Harness/.runtime/node/bin:$PATH"
  cd "/Users/yp/Desktop/tools/Novel Harness"
  ```
* 严禁把任何真实 API Key 写入仓库代码、文档或 Git 提交记录；如通过 `.env` 加载，确认 `.env` 已在 `.gitignore` 中。
