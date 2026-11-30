# 致开发 Agent 的交接单：Novel Harness v3.0 减法重构与 15 章真实追更验收

> **发件人**：产品方案经理 & 产品发起人  
> **收件人**：开发 Agent（Tech Lead / Implementation Agent）  
> **唯一权威设计依据**：[NOVEL_HARNESS_V3_BLUEPRINT.md](file:///Users/yp/Desktop/tools/Novel%20Harness/docs/NOVEL_HARNESS_V3_BLUEPRINT.md)  
> **开发总原则**：这是一次**优雅的架构减法与产品升维**——**保留并复用全部真底座**，拆除 v1/v2 写死在代码里的重型拍戏流水线、道具打卡约束、僵硬角色 ID 枷锁和前端暴露电路板的“懂哥/试片/捏脸”界面，落地 `dsh` 风格的**小说毛坯房内核 + 前段共情采风 + 双模式静谧阅读器**，并直接通过真实 **DeepSeek API** 跑通 15 章长程追更验收！

---

## 一、版本隔离与资产继承清单（绝不推倒重来）

### 1. Git 分支策略
* 当前仓库已有 `v1.0.0` 只读标签（`main`）与 `upgrade/v2.0-writer-mind-harness` 分支（`ee9dfa5`）。
* 请从当前干净基线切出新分支 **`feat/v3.0-minimal-harness`** 进行开发，绝不覆盖 `v1.0.0` 标签，也不要破坏本地历史 `data/novel-harness.db`（建议 v3 采用向后兼容 Schema 迁移，或在独立表/可选列上平滑升级）。

### 2. 明确划清：直接复用 vs 做减法重构

| 目录 / 模块 | 处理策略 | 具体动作 |
| :--- | :--- | :--- |
| **`packages/kernel/`** | **90% 直接复用 + 补流式** | 保留 `@deepseek-ai/cordis` 微内核、`PluginRegistry`、`ModelRouter`（含非 `standin` 禁止静默降级、DeepSeek 真实 `prompt_cache_hit_tokens` 统计、`agent_bridge` 与 `dsh_sdk` 适配）、`LookAheadQueue` 版本号守卫预拍队列。<br>**增量补齐**：在 `providers.ts` 与 `router.ts` 为 `openai_compat`（DeepSeek）增加真正的 **SSE 流式吐字接口**（`invokeStream()` / `onToken` 回调），确保直出第 N 章时读者 2 秒内看到文字流式浮现。 |
| **`packages/canon/`** | **保留事件溯源与分叉底座 + 承载活态手稿** | 完整保留 Node 24 内置 SQLite 事件溯源库、`branches`/`chapters`/`canon_events` 表、Git 式零污染 `forkBranch()` 平行宇宙分叉与物理代码级隔离辅助工具。<br>**平滑升级**：在 `WorldSnapshot` 上支持 `workspace?: StoryWorkspaceSnapshot`（承载 `01_soul.md`、`02_codex` 词条数组、`03_timeline.md`、`04_whisper.md`），每次章节落盘与分叉直接原子快照整份工作区！ |
| **`packages/contracts/`** | **精简扩展 v3 契约** | 新增 `EmpathyIntakeSession`、`StoryWorkspaceSnapshot`、`CodexEntry`、`ContextSlice`、`HarnessProfileId`、`PresentationMode` 等干净类型，保留旧字段可选以不破坏已有数据。 |
| **`packages/crew/`** | **核心做减法重构区！** | **拆墙瘦身**：废除默认强制执行的 6 步串行流水线（不再每章强跑 `director` 便利贴 + 强制打卡所有道具 + `ruthlessEditor` 重写整章 + `严禁编造 characterId` 死校验 + 每章自动生成花絮）。<br>**重组为 `dsh` 风格极简插件组**：① 前段 `crew-empathy-intake`；② 上下文切片装配接缝 `contextAssembler`；③ 默认 `webnovel-flow` Profile（`loop-direct-stream` 单次流式直出 + `after-scribe` 后台笔记秘书与 Codex 卷志折叠 + `after-dispatcher` 克制按需轻耳语）；④ 休眠扩展插件 `ext-offstage-actor`（仅 Root 点击按需生成角色心声）。 |
| **`apps/server/`** | **新增 SSE 流式 + 采风 + Root 隔离接口** | 保留 `dispatch()` 内存测试能力与静态 SPA 托管；新增共情采风接口、SSE 章节流式生成端点、Root 手稿读写接口、按需角色心声接口，并按 `presentation-boundary` 在普通视图 DTO 中剥离后台手稿与遥测电路板。 |
| **`apps/web/`** | **静谧双模式全面换装** | 砍掉“懂哥 DNA 卡”“三版试片 `PilotView`”“捏脸弹窗”“章末大卡片堆叠”；落地极简首屏 + 共情采风页 + 默认 95% 纯净追更阅读器（宣纸/深炭双色板）+ 默认关闭的克制 Root 模式暗格。 |

---

## 二、核心数据结构契约（`packages/contracts/src/index.ts`）

> 设计原则：面向自由生长的活态 Markdown，**严禁再出现“严禁编造 characterId”或把道具/风格写死成僵硬枚举表的反模式**。

```ts
export type PresentationMode = 'reader' | 'root';
export type HarnessProfileId = 'webnovel-flow' | 'literary-polish' | 'legacy-v2';

// 1. 活态手稿工作区（借鉴 Codex/Anthropic 文件系统 + Novelcrafter Codex + NovelAI 位置栈）
export type CodexCategory = 'character' | 'world_power' | 'location_faction' | 'thread_anchor';

export interface CodexEntry {
  id: string;
  category: CodexCategory;
  title: string;                 // 如：江灼 / 老陈头（济苦药坊老药师） / 逆星焚脉 / 陨星镇
  aliases: string[];             // 别名/称呼（供按需唤醒匹配，如 ["老头儿", "老药师"]）
  summary: string;               // 极简自由 Markdown 内容（含身份、境界/规则、生死状态、关键进展）
  alwaysActive?: boolean;        // 仅极少数核心主角可设 true，绝大多数 NPC/地点/线索为 false（按需唤醒！）
  status: 'active' | 'resolved' | 'deceased' | 'archived';
  introducedChapter: number;
  lastMentionedChapter: number;
}

export interface StoryWorkspaceSnapshot {
  version: 3;
  soulMd: string;                // 01_soul.md (<400字，跨章字节恒定，顶置吃满 DeepSeek Prefix-Cache！)
  codex: CodexEntry[];           // 02_codex/ 活态百科词条库（自由增改新 NPC 与设定，防重名防穿帮）
  volumeMilestonesMd: string;    // 03_timeline.md 上半部：每 5~8 章 Codex 式折叠压缩的卷志里程碑
  recentSummaries: Array<{       // 03_timeline.md 下半部：最近 3~5 章平实摘要（满 6 章触发折叠）
    chapterNumber: number;
    title: string;
    summary: string;
  }>;
  whisperMd: string;             // 04_whisper.md NovelAI 式贴底轻耳语（0~4行，平时可空！）
  pendingReaderNotes: Array<{    // 读者递出的轻纸条引力队列（柔和融入，不硬拐）
    id: string;
    note: string;
    selectedExcerpt?: string;
    createdAtChapter: number;
    status: 'active' | 'woven';
  }>;
}

// 2. 前段独立产品层：高级共情采风（Empathy Intake）
export interface EmpathySliceOption {
  id: string;
  excerpt: string;               // 40~120字尽量原汁原味的记忆切片（零 AI 点评！）
  caption?: string;              // 极轻出处或极简留白注脚（可选，绝不写分析评价）
}

export interface EmpathyPromptStep {
  stepIndex: number;             // 1 或 2（最多 2 步，极轻！）
  gentleQuestion: string;        // 咨询师式轻投射提问（绝不问“你喜欢什么类型/要不要后宫”）
  options: EmpathySliceOption[]; // 2~3 个原汁原味切片
  allowSkipLabel: string;        // 如：“随缘，直接翻开第一页”
}

export interface EmpathyIntakeSession {
  id: string;
  sourceQuery: string;           // 用户 Give Anything 原始输入
  steps: EmpathyPromptStep[];    // 动态生成的 1~2 步共情采风
  selectedChoices: Array<{ stepIndex: number; optionId?: string; skipped?: boolean; freeWhisper?: string }>;
  prelude?: {                    // 扉页书魂引子（克制留白，零懂哥评语）
    bookTitle: string;
    epigraph: string;            // 一句氛围引语/神韵留白
  };
  createdAt: string;
}

// 3. dsh 风格可逆上下文切片接缝（Context Assembler Seam）
export type ContextSlot =
  | 'soul_prefix'        // 1. 最顶置：01_soul.md（字节恒定，吃满 Prefix-Cache）
  | 'timeline_memory'    // 2. 分层记忆点：卷志 + 近期章摘要
  | 'codex_active'       // 3. 按需唤醒的 Codex 词条（绝不全量倾倒！）
  | 'recent_prose'       // 4. 最近 1~2 章原文尾段（保自然呼吸感）
  | 'whisper_tail';      // 5. 最贴底：04_whisper.md 轻耳语（高位置权重，极简克制）

export interface ContextSlice {
  id: string;
  slot: ContextSlot;
  priority: number;
  content: string;
}
```

---

## 三、两大核心模块工程规格

### 模块 A：前段共情采风插件（`packages/crew/src/plugins/empathyIntake.ts`）

> 隔离红线：本模块专注“懂读者、给仪式感”，**绝不干涉后段怎么写正文**；它对后段的唯一输出就是项目初始化的 `01_soul.md` + 极简初始 `02_codex` 种子 + 扉页 `prelude`。

1. **`startIntake(query: string)`**：
   * 接收用户的 Give Anything（书名 / 作者 / 角色 / 经典桥段 / 一句画面）。
   * 调一次强模型（`jsonMode: true`），要求其动态完成：
     * 找回或高保真还原该灵感最令老粉动容的 **2~3 段极短、原汁原味的切片**（40~120 字，不加分析评价）；
     * 设计 **1~2 步咨询师式投射轻问题**（根据输入动态构思，绝不写死模板、绝不问“你喜欢后宫还是纯爱 / 甜度几分”）。
2. **`commitIntake(sessionId, choices, skipAll?)`**：
   * 即便用户一路点了“随缘跳过”，依然能优雅完成建书。
   * 调一次模型将“原始输入 + 用户轻选的隐性倾向”**克制转译**为两件东西：
     1. **前台扉页 `prelude`**（雅致书名 + 一句零说教的氛围引语）；
     2. **后台项目手稿 `01_soul.md`**（< 400 字）：
        * 含蓄界定本书的**阅读语域/门槛**（如“顺滑直白、情绪大开大合的通俗爽感”或“沉郁克制、重生活烟火的细腻叙事”或“留白意象的文学质感”）；
        * 勾勒原创故事的初始气象与人物雏形；
        * 明确写一条创作分寸：**“上述偏好仅为克制参考，而非仿写清单；请展开独立原创故事，并在合适处制造超出读者预期的惊喜或延迟满足。”**
   * 创建项目与初始工作区快照，**立即流式生成/翻开第 1 章**（彻底砍掉三版试片等待与挑选环节！）。

---

### 模块 B：后段 `dsh` 风格毛坯房内核与 `webnovel-flow` Profile（`packages/crew/src/harness/`）

#### 1. `ContextAssemblerService`（上下文切片装配接缝）
* 仿照 `dsh` 可逆副作用，支持任意插件通过 `registerSliceProvider()` 挂载切片，卸载时自动清理。
* **实现「Codex 按需唤醒算法」（根治《卷甲》道具每章打卡感的关键！）**：
  * 扫描 **上一章末尾 1500 字原文 + 当前 `04_whisper.md` + 待融入轻纸条**；
  * 对 `02_codex` 里的词条按以下规则精准挑选（总预算严控在 **约 600~1000 字以内**，绝不全量倾倒）：
    1. `alwaysActive === true` 的 1~2 位绝对主角（简明档案）；
    2. 标题或 `aliases` 在扫描文本中被命中的配角/NPC、地名、功法或线索词条；
    3. `lastMentionedChapter >= currentChapter - 1` 的紧邻活跃词条（最多补 3~4 条）；
    4. 未命中的其余所有旧道具、远方地名、退场 NPC **全部静默休眠，不占 1 个 Token！**
* **输出精确的缓存友好双段消息**：
  * `stablePrefixPrompt`：仅放极简极中立的作家身份句（3 行以内，**零文学教条围墙！**） + **`01_soul.md`**（跨章字节 100% 恒定，直接吃满 DeepSeek Prefix-Cache！）；
  * `dynamicUserPrompt`：按 NovelAI 位置栈严格拼装 `03_timeline.md` → `按需唤醒的 02_codex` → `最近 1~2 章原文尾段（约 1500 字）` → `04_whisper.md 贴底轻耳语（有则放，无则空）`。

#### 2. 热路径：`DirectStreamWriterPlugin`（`write-chapter` 默认主循环）
* **单次强模型流式直出**（`jsonMode: false`，通过 SSE 边生成边推送到前端阅读器，支持 `AbortSignal` 随时中止）；
* **绝不默认执行二次重写/去油循环/黑名单硬替换**；
* 系统指令极简且赋能，不设死板围墙：只提醒模型“第一行写 `# 第X章 章节标题`，空一行直接一气呵成写 2200~3000 字正文；需要新配角、新地名、新招式时请顺着故事自然起名并自由发挥，后台助理会自动帮你记进手记防重名”。

#### 3. 冷路径（后台异步，完全不阻塞读者阅读第 N 章！）
章节正文流式完成后，先立即向前端落盘展示正文，然后在后台异步依次跑 3 个极轻动作：
1. **`AsyncScribePlugin`（笔记秘书 + Codex 式分层折叠）**：
   * 调一次低价快模型（如 `deepseek-chat`，低温度 `0.2`）通读刚刚完稿的整章正文 + 当前已有 `02_codex` 标题清单；
   * 增量提取：
     * 本章新出场的有戏份 NPC（登记真名、别名、身份、境界、状态）、新确立的功法/世界规则/地名、新埋或已结的情感线索，以及已有词条的状态变更（重伤/突破/死亡/离场）；
     * 本章 2~3 句平实摘要追加到 `recentSummaries`。
   * **Codex 式定期大折叠（Compaction）**：当 `recentSummaries.length >= 6` 时，触发一次轻量折叠调用，将最早的 4~5 章摘要浓缩为 100~150 字的不可逆里程碑追加进 `volumeMilestonesMd`，同时把已退场/已完结的陈旧 Codex 词条归档为 `status: 'archived'`——**保证连载 100 章手稿永远轻盈如初！**
2. **`AdaptiveDispatcherPlugin`（极克制的按需调度专家）**：
   * 先用**纯确定性规则检查**是否需要唤醒（90% 普通章节直接跳过，0 次 LLM 调用！）：
     * 触发条件 A：存在 `status === 'active'` 的读者轻纸条尚未写入耳语；
     * 触发条件 B：刚刚完成了一次卷志折叠（换卷节点，轻轻校准下一卷大势风向）；
     * 触发条件 C：连续 4 章以上均无明显情绪起伏或外部压力（仅作极温和提醒）。
   * 唤醒时只输出 **2~4 行自然语言** 更新 `04_whisper.md`（若读者递了纸条，明确要求“以作品核心人物逻辑和表现力为主，未来 1~3 章顺滑自然长出来，切忌生硬硬拐”）；若纸条意图已在本章自然落地，则由笔记秘书将其标记为 `woven` 并清空对应耳语。
3. **`LookAheadQueue` 后台无感预拍**：
   * 笔记秘书落盘新快照后，自动静默调度第 N+1 章的后台直出缓存（如用户在阅读中递了新纸条、在 Root 修改了手稿、或发起了平行分叉，立即按版本号中止并作废旧预拍）。

#### 4. 默认休眠插件：`OffstageActorPlugin`（按需点击，零默认消耗）
* **默认不随章节自动运行！**
* 仅当用户在 **Root 高级模式** 下，主动点击某章的「偷看角色心声」时，触发 `POST /api/projects/:id/chapters/:chId/actor-whisper`：
  * 从 `02_codex` 选取该章登场的非视角关键配角，利用物理信息隔离裁剪视图，实时生成 1~2 段镜头外的真实内心暗记并缓存入库，后续再看秒开。

---

## 四、服务端接口与前端双模式换装清单

### 1. 服务端增量与清理（`apps/server/src/index.ts`）
* `POST /api/intake/start` — Give Anything 发起动态共情采风；
* `POST /api/intake/commit` — 提交轻选或跳过，生成 `01_soul.md` 与扉页引子并创建项目；
* `POST /api/projects/:id/chapters/stream` — **SSE 流式直出下一章**（若命中预拍缓存则瞬间流式吐出，未命中则实时转发 DeepSeek token 流；同时推送极轻状态事件如 `done`）；
* `POST /api/projects/:id/notes` — 读者递轻纸条（加入引力队列 + 作废旧预拍 + 重新触发后台轻耳语）；
* `POST /api/projects/:id/fork` — 任意章节“如果当初”平行宇宙分叉（克隆该章不可变 `StoryWorkspaceSnapshot`，零污染）；
* **Root 专属接口**（仅 Root 模式前端调用）：
  * `GET /api/projects/:id/workspace` & `PUT /api/projects/:id/workspace` — 查看/轻改 `01_soul.md`、`02_codex`、`03_timeline.md`、`04_whisper.md`；
  * `POST /api/projects/:id/chapters/:chId/actor-whisper` — 按需生成该章隐藏角色心声。
* **电路板隔离**：`GET /api/projects/:id` 默认返回干净的阅读视图（不返回冗长后台调试日志与手稿原文，或严格受 `?mode=root` 控制）。

### 2. 前端双模式静谧重构（`apps/web/`）
严格落实 **Sudowrite / DeepSeek / Apple Books 级克制美学**：
* **双色板**：日间「美术馆宣纸 `#FAF8F4` / 墨炭字 `#1C1B19`」+ 夜间「独立影院深炭 `#111113` / 温润象牙白 `#EAE6DF`」，单一点缀色（深松烟金 `#9A6B2F`），彻底消灭渐变大卡片、彩色 `TOP 1` 标签与厚边框。
* **页面极简流**：
  1. **首屏大厅（`LobbyView`）**：安静居中的 Give Anything 输入框 + 3 张极干净海报风今日推荐 + 简洁书架列表；右上角仅一粒极轻 `•••` 按钮（切换宣纸/深炭、字号、以及深藏在内的「Root 高级模式」开关）。
  2. **共情采风页（`EmpathyIntakeView`，正式替代旧 `PilotView`）**：纸面居中呈现极短原汁原味切片与轻提问，右下角永远有温和的「随缘，直接翻开第一页」；完成后展示极简扉页引子，一键平滑进入第 1 章流式阅读。
  3. **纯净阅读器（`ReaderView`）**：
     * **默认模式**：95% 纯文字空间，无任何 AI 痕迹、无手稿入口、无角色心声按钮、无模型状态条；章末仅一条极轻的透明微栏：`递纸条` · `如果当初` · `下一章 →`；划选正文轻柔浮现 `针对此处递句纸条`。
     * **Root 模式（开启后仍克制）**：右上角浮现 `手记`（打开可查看/轻改 4 份 Markdown 手稿的极简侧抽屉）与 `引擎`（模型/Profile/真实缓存成本控制台）；章末微栏克制增加 `角色心声`（按需点击实时生成）。

---

## 五、分阶段交付与 15 章真实 DeepSeek API 验收标准

请按以下两个清晰检查点交付，每一步都必须真实跑通、不留面具：

### Checkpoint 1：内核减法重构 + 自动化测试全绿 + 15 章长程实测脚本
1. `npm run build` 全部 6 个工作区零报错；
2. `npm test` 全部通过，且必须新增覆盖以下 v3 核心机制的自动化测试：
   * `Codex 按需唤醒`：验证 20 条 Codex 词条里，只有当前提及/紧邻的 3~5 条进入上下文，未提及词条 0 注入；
   * `自由新增 NPC & 防重名`：验证笔记秘书可自由登记新 NPC 真名入 `02_codex`，绝无旧版 `UNKNOWN_CHARACTER` 拦截；
   * `Codex 式定期卷志折叠`：模拟连写 8 章，验证第 6 章自动触发折叠压缩，`recentSummaries` 保持精简且里程碑保留关键事实；
   * `平行宇宙工作区快照零污染`：第 8 章分叉后修改手稿/递纸条，原分支工作区与章节纹丝不动；
   * `Root 按需角色心声`：默认连写章节时 `actor-whisper` 调用次数为 **0**，显式点击接口才按需生成并缓存。
3. **新增真实长程验证脚本** `tests/eval/longrun-v3-verify.ts`（`npm run verify:longrun`）：
   * 支持直接读取本机环境变量 `DEEPSEEK_API_KEY`（严禁硬编码进代码或日志）；
   * 支持参数 `--query`（例如 `"逆天邪神 火星引力"` 或 `"隐杀 愤怒的香蕉"`）、`--chapters=12`（默认 12~15 章）；
   * 自动完整跑通：`Give Anything 共情采风 → 01_soul.md 交接 → 连跑 12~15 章单次直出 + 后台笔记秘书 + 卷志折叠`，并在第 5 章自动注入 1 条模拟轻纸条、在第 8 章自动执行 1 次平行宇宙分叉测试；
   * 在 `data/v3-longrun/` 下输出干净可读的整本 Markdown 样稿 + 幕后报告（展示每章 `02_codex` 唤醒命中数、卷志折叠快照、DeepSeek 真实 `prompt_cache_hit_tokens` 命中率、单章耗时与单章真实花费）。

### Checkpoint 2：SSE 流式网关 + 双模式静谧前端联调交付
1. 完成 `apps/server` SSE 流式吐字与 Root 隔离接口改造；
2. 完成 `apps/web` 双模式静谧换装（默认纯净追更阅读器 + 克制 Root 模式）；
3. 端到端走查完整链路并验证 `启动私享剧场.command` 一键双击开箱即用，交付产品发起人用真实 DeepSeek API 亲自上手追更验收！

---

### 环境提示
* 宿主机未全局安装 Node，所有命令请务必前置便携 Node 24：
  ```bash
  export PATH="/Users/yp/Desktop/tools/Novel Harness/.runtime/node/bin:$PATH"
  cd "/Users/yp/Desktop/tools/Novel Harness"
  ```
* 严禁把任何真实 API Key 写入仓库代码、文档或 Git 提交记录。
