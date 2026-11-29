# Novel Harness（StoryCrew v1.0）当前项目架构说明书与诚实交接清册

> **阅读对象**：产品发起人 & 下一阶段 **产品改进技术经理 Agent（Improvement Tech Lead Agent）**
> **交接原则**：**绝不粉饰，全透明 X 光透视**——明确划清 **“哪些是真钢筋水泥（可直接复用）”、“哪些是偏浅的初版流水线（需深化）”、“哪些是纯面具/占位替身（切勿当成真能力）”**，帮助改进团队站在已有底座上直接攻克核心命题（**如何用科学的叙事工程舞台 + 静谧美学界面，稳定写出前 3 章就钩住读者的好小说**）。

---

## 一、全局总览：当前系统到底是什么？

当前代码库位于 `/Users/yp/Desktop/tools/Novel Harness`，采用 **方案 2（DeepSeek Harness Cordis 微内核无头后台 + 独立 React 前端）** 的 npm workspaces Monorepo 架构：

```text
用户浏览器 (React 19 + Vite SPA)  ──►  apps/web/
                │ HTTP JSON (REST，目前非流式 SSE)
                ▼
本地无头网关 (Node 24 node:http)   ──►  apps/server/
                │ 进程内直接调用 Cordis Context
                ▼
┌─────────────────── Novel Harness Core (@deepseek-ai/cordis v4.1.0) ───────────────────┐
│                                                                                       │
│  packages/kernel/     Cordis 根容器、PluginRegistry、ModelRouter、LookAheadQueue      │
│  packages/canon/      Node 24 内置 SQLite 事件溯源库、物理信息隔离、DAG 平行宇宙分叉    │
│  packages/crew/       6 大剧组 Cordis 插件 + 编排器 + 3 套配方 + 6 张鱼钩 + 替身模板   │
│  packages/contracts/  前后端与所有插件共享的唯一 TypeScript 类型契约                    │
└───────────────────────────────────────────────────────────────────────────────────────┘
```

### 运行环境现状（重要）
* 宿主机 macOS (arm64) **未安装全局 Node.js / npm / Homebrew**。
* 项目已在根目录下自带便携版 **Node.js v24.22.3**（位于 `.runtime/node/bin/`，已加入 `.gitignore`）。
* 所有开发、构建、测试命令必须把 `.runtime/node/bin` 放进 `PATH`：
  ```bash
  export PATH="/Users/yp/Desktop/tools/Novel Harness/.runtime/node/bin:$PATH"
  cd "/Users/yp/Desktop/tools/Novel Harness"
  npm run build   # 构建 6 个工作区包
  npm test        # L1 单元 + L2 回归（7/7 通过）
  npm run eval    # L3 10章压测基准
  npm start       # 启动服务于 http://127.0.0.1:3480
  ```
* 持久化数据保存在 `data/novel-harness.db`（WAL 模式 SQLite）。

---

## 二、X 光清册：哪些是真可用底座？哪些是半成品？哪些是面具？

这是交接给改进经理最关键的一张表。请务必逐项核对：

### A. ✅ 真底座 / 生产级骨架（强烈建议保留复用，无需推倒重来）

| 模块 / 能力 | 文件位置 | 真实实现状态与已验证证据 |
| :--- | :--- | :--- |
| **DeepSeek Harness Cordis 微内核** | `packages/kernel/src/harness.ts` | **100% 真实**。直接运行官方 `@deepseek-ai/cordis` v4.1.0，所有核心服务与 6 大剧组插件均走严格的 `inject` 依赖注入与 `ctx.effect` / `fiber.dispose()` 可逆卸载（L1 测试已实证卸载无残留）。 |
| **SQLite 事件溯源与平行宇宙 DAG** | `packages/canon/src/store.ts` | **100% 真实**。使用 Node 24 内置 `node:sqlite` (`DatabaseSync`)，零原生编译依赖。含 6 张真实表（`projects` / `branches` / `chapters` / `preproduced_chapters` / `canon_events` / `runtime_config`）。章节按 Git 式 `parentChapterId` 形成血缘链，在任意章 `forkBranch()` 会克隆该章不可变 `worldSnapshot`，实现零污染时间倒带（L2 测试已实证：连跑 6 章后在第 3 章分叉，新分支精确回滚且主线纹丝不动）。 |
| **物理代码级角色信息隔离** | `packages/canon/src/isolation.ts` | **100% 真实**。`buildCharacterPrivateView(snapshot, actorId)` 从数据结构层面硬剔除他角的 `privateAgenda` 与未授权 `secrets`，输出可追踪的 `isolationAudit`（L1/L3 测试已实证）。 |
| **确定性世界状态机 Reducer 与校验** | `packages/canon/src/linter.ts` | **100% 真实**。纯函数 `applyStateDelta()` 不可变更新生死、伤势、衣着、道具、好感、秘密、伏笔、空投名场面；`lintWorldStateConsistency()` 拦截已死角色移动、未持有道具移除、悬空秘密引用。 |
| **版本号守卫的后台无感预拍队列** | `packages/kernel/src/lookahead.ts` | **100% 真实**。每章完结自动异步预拍第 $N+1$ 章存入 `preproduced_chapters`，命中翻页 < 20ms 秒开；一旦用户发对讲机指令、空投名场面、手动改人物状态或换配方，立即递增 `branch.revision`、`AbortController.abort()` 中止在途任务并清空旧缓存（L2/L4 实证）。 |
| **OpenAI 兼容 API 真实调用通道** | `packages/kernel/src/providers.ts` (`invokeOpenAICompat`) | **100% 真实**。标准 `fetch` 调 `${baseUrl}/chat/completions`，含 90s 超时、1 次自动退避重试、`json_object` 模式，支持 DeepSeek / OpenRouter / OpenAI / Gemini 兼容层 / 本地 Ollama。且支持 7 岗位分级路由与热切换持久化。 |
| **无头 HTTP 网关 + 静态 SPA 托管** | `apps/server/src/index.ts` | **100% 真实**。19 个 REST 接口全部打通；内置 `dispatch()` 内存请求分发器，使 L2 接口集成测试无需端口也能在沙箱中稳定运行。 |

---

### B. 🟡 半成品 / 已跑通但工程深度偏浅（v2.0 核心攻坚区！）

| 模块 / 能力 | 文件位置 | 当前局限（为什么还写不出神作 / 体验还不够高级） |
| :--- | :--- | :--- |
| **演员隔离排练室（单回合局限）** | `packages/crew/src/plugins/actorSandbox.ts` | 目前仅是**单回合轮流发言**（A 演 1 轮 → B 演 1 轮 → C 演 1 轮），没有多回合你来我往的博弈、试探、认知错位碰撞与临时变卦。即使接顶级模型，也容易像“三人轮流朗诵”。 |
| **导演节拍规划（缺少戏剧物理场）** | `packages/crew/src/plugins/director.ts` | 目前只生成软性的 `beatSummary` / `dramaticObjective`，缺乏硬约束（不可逆倒计时、不对称筹码、场景物理阻隔墙、以及“本场未产生状态极性翻转则打回水章”的硬门禁）。 |
| **执笔渲染与质检（整章直出 + 缺剪辑减法）** | `packages/crew/src/plugins/proseAndCritic.ts` | ① 单次请求吐整章，未拆分为 3~4 个分镜机位（易后半段注水）；② 开头前 300 字未从输入层物理屏蔽世界观百科；③ 缺少独立的“手术刀剪辑师”减法工序来专删 AI 段末总结句与情绪标签；④ `criticLinter` 黑名单仅做静态子串匹配。 |
| **秘密泄漏检测（浅层词面匹配）** | `packages/canon/src/isolation.ts` (`detectSecretLeaks`) | 目前仅用 `text.includes(secret.title)` 检查字面标题泄漏。如果真模型用同义转述泄露了秘密，该函数抓不到，需升级语义级审计。 |
| **场务状态提取容错策略** | `packages/crew/src/plugins/proseAndCritic.ts` (`CanonStewardService`) | 当真模型返回不规范 JSON 时，当前会静默回退到 `defaultDelta`（固定给好感+4/-5、换固定场景名），可能导致真模型写出的剧情与状态机账本出现轻微脱节。 |
| **通信协议（非流式等待）** | `apps/server/src/index.ts` & `apps/web/src/api.ts` | 当前所有生成接口均为同步 JSON POST（无 SSE 流式输出）。替身模式下 100ms 看不出问题；**一旦接真 API，生成 3 版试片或完整一章会黑盒等待 15~45 秒**，急需升级 SSE 阶段播报与正文流式吐字。 |
| **前端视觉与信息密度** | `apps/web/src/styles.css` & `components/*` | 功能全通、零报错，但整体仍偏“重卡片/多标签”风格（尤其是阅读器章末同时堆了预拍条、花絮盒、对讲机盒），距离 Sudowrite / DeepSeek 官网那种「静谧留白 + 隐形交互」还有一档审美重构空间。 |

---

### C. 🎭 纯面具 / 走位替身 / 占位壳（务必清醒识别，切勿误判！）

| 面具项目 | 所在文件与函数 | 真相说明与潜在踩坑警告 |
| :--- | :--- | :--- |
| **1. 走位替身引擎（默认开启）** | `packages/kernel/src/providers.ts` (`buildStandInResult`) + 各插件中的 `buildStandIn*` / `renderStandInChapterProse` | **100% 本地硬编码模板拼接，未调任何 LLM！** 仅用于零成本验证引擎机制与 UI 流程。<br>⚠️ **高危隐藏坑**：当前在真实 API 模式下，如果大模型输出的 JSON 解析失败或字段缺失，**插件会自动静默降级回退到这些假模板**！改进经理在真模型调优时，必须将“静默回退假模板”改为“结构化重试 + 显式告警”，以免误把假模板当成大模型生成结果。 |
| **2. DeepSeek Harness (`dsh_sdk`) 适配通道** | `packages/kernel/src/providers.ts` (`invokeDshSdk`) | **已按官方 `@deepseek-ai/dsh-sdk-client` v0.0.1-rc.1 类型签名写完真实调用代码，但从未真机拉起过 `dsh` 子进程实测！** 原因：本机未安装 `@deepseek-ai/dsh` CLI 与鉴权凭证；且当前实现是“每次调用新起并销毁一个子进程”，真跑 6 步剧组会太慢（真正启用时需改造为长驻复用连接池）。 |
| **3. Prefix-Cache 命中率统计** | `packages/kernel/src/providers.ts` (`PrefixCacheTracker`) | 仅在 `openai_compat` 响应带回 `usage.prompt_cache_hit_tokens` 时为真实云端命中；其余情况（含 `standin`、`L3 eval` 里的 `82%`）仅是本地对 `stablePrefixPrompt` 做 SHA-256 哈希去重后的**结构模拟命中率**。此外，目前部分插件的 `stablePrefixPrompt` 混入了变化参数，还未做到严格“跨章字节完全一致”的云端缓存最优布局。 |
| **4. 成本与 Token 估算** | `packages/kernel/src/providers.ts` (`estimateTokens` / `estimateCostCny`) | `openai_compat` 返回 `usage` 时 Token 数为真实值，否则按 `chars / 1.6` 粗估；人民币成本是按 DeepSeek 级别估算的固定系数，不区分不同厂商实际定价。 |
| **5. 三个未来扩展插槽** | `packages/kernel/src/registry.ts` (`seedExtensionSlots`) | `ext-illustrator`、`ext-tts-narrator`、`ext-comic-storyboard` **目前只是注册表里的静态展示卡片**，仅用于向用户和开发者说明插槽设计，背后尚无钩子回调或实现代码。 |
| **6. 预置书库 DNA（逆天邪神 / 诡秘之主）** | `packages/crew/src/plugins/dnaDecoder.ts` (`buildKnownBookDna`) | 在 `standin` 模式下，这两本书走的是手写精编模板，其他书名走通用模板；接真 API 后才由大模型实时解码任意书名。 |
| **7. 安全与本地限定边界** | `packages/canon/src/store.ts` & `apps/server/src/index.ts` | API Key 明文存在本地 `data/novel-harness.db` 的 `runtime_config` 表中（仅对前端展示做掩码）；网关绑定 `127.0.0.1`、无登录鉴权、CORS 全放开——仅适用于个人本机私享，不适合直接暴露公网。 |

---

## 三、核心数据流与文件地图（给改进经理的快速定位索引）

### 1. 一章小说的真实执行链路（`StoryCrewOrchestrator.runCrewPipeline`）
1. `packages/canon/src/store.ts` → `getActiveSnapshot(projectId, branchId)` 读取最新章不可变快照 + 叠加未消费的 `pendingDirectives` / `futureBeats` / `characterPatches`。
2. `packages/crew/src/plugins/screenwriter.ts` → 扫描伏笔账本与空投名场面，给出 `ScreenwriterBrief`。
3. `packages/crew/src/plugins/director.ts` → 吸收对讲机指令与编剧建议，产出 `ChapterBeatPlan`（含 `focalActorIds`）。
4. `packages/crew/src/plugins/actorSandbox.ts` → 对每个 `actorId` 调用 `buildCharacterPrivateView(snapshot, actorId)` 实施物理信息隔离 → 产出 `turns[]` 与 `secretDiaries[]` + `detectSecretLeaks()`。
5. NG 质检重试循环（最多 `1 + maxNgRetries` 次）：
   * `ProseRendererService.renderChapter()` 渲染正文；
   * `CanonStewardService.extractAndCanonize()` 提取 `ChapterStateDelta` → `applyStateDelta()` → `lintWorldStateConsistency()`；
   * `CriticLinterService.reviewChapter()` 查 AI 禁词黑名单 + 连贯性告警 + 审片打分；不达标则把 `feedback` 喂回 `renderChapter()` 静默重拍。
6. `CanonStore.appendChapter()` 原子写入 `chapters` 表 + 更新 `branches.head_chapter_id` + 写入 `CHAPTER_CANONIZED` 事件。
7. `LookAheadQueueService.schedule()` 立即在后台静默预拍第 $N+1$ 章写入 `preproduced_chapters`。

### 2. 关键文件职责速查表
```text
docs/
├── 立项评审.md                      # 最初产品立项原文（根目录）
├── PRD.md                           # v2.0 横店优先产品需求书
├── GUIDANCE_FOR_TECH_LEAD.md        # 产品方给技术经理的建议与红线
├── RFC_ARCHITECTURE.md              # v1.0 方案 2 架构设计书
├── CONCEPT_V2_EXPERIENCE.md         # v2.0 叙事物理舞台 + 静谧美学概念体验稿（下阶段核心蓝图！）
└── CURRENT_ARCHITECTURE_HANDOVER.md # 本文档（现状 X 光交接清册）

packages/
├── contracts/src/index.ts           # 全局唯一 TS 类型定义（改数据结构先改这里）
├── canon/src/
│   ├── store.ts                     # SQLite 事件溯源库 + DAG 章节树 + 分叉 + 预拍缓存
│   ├── isolation.ts                 # 物理代码级信息隔离视图 + 泄漏初检
│   └── linter.ts                    # 状态机纯函数 applyStateDelta + 一致性校验
├── kernel/src/
│   ├── harness.ts                   # @deepseek-ai/cordis 根容器启动与销毁
│   ├── config.ts                    # 默认 Provider / 7 岗位路由配置
│   ├── providers.ts                 # StandIn / OpenAI 兼容 / dsh-sdk-client 适配器
│   ├── router.ts                    # Cordis Service: ModelRouterService（热切换/持久化）
│   ├── registry.ts                  # Cordis Service: PluginRegistryService
│   └── lookahead.ts                 # Cordis Service: LookAheadQueueService
└── crew/src/
    ├── catalog.ts                   # 6 张鱼钩卡片、3 套剧组配方、AI 禁词黑名单
    ├── orchestrator.ts              # Cordis Service: StoryCrewOrchestrator + Bundle 注册
    └── plugins/                     # dnaDecoder / director / screenwriter / actorSandbox / proseAndCritic

apps/
├── server/src/index.ts              # 19 个 REST API + 静态资源托管 + dispatch()
└── web/src/
    ├── App.tsx / api.ts / styles.css
    └── components/                  # LobbyView / PilotView / ReaderView / BackstageDrawer / StudioConsoleModal

tests/
├── l1-unit.test.ts                  # Cordis DI/卸载、信息隔离、禁词门禁、状态校验
├── l2-continuity-fork.test.ts       # 6章→第3章分叉零污染、预拍命中与作废、API 闭环
└── eval/narrative-eval.ts           # L3 13章压力评测脚本
```

---

## 四、给“产品改进技术经理”的直接建议（如何少走弯路）

结合产品发起人的最新共识（见 [CONCEPT_V2_EXPERIENCE.md](file:///Users/yp/Desktop/tools/Novel%20Harness/docs/CONCEPT_V2_EXPERIENCE.md)），改进阶段**不需要重写 `kernel` 和 `canon`**，建议按以下高杠杆顺序切入：

1. **先拆掉“静默回退假模板”开关**：在真 API 模式下关闭 `fallback` 掩盖，增加严格 JSON Schema 修复重试 + 错误透出，确保真模型实测 100% 真实可见。
2. **优先攻坚 `packages/crew`（叙事工程 2.0）**：
   * 给 `director.ts` 加上硬结构的 **Scene Physics（倒计时 / 不对称筹码 / 场景阻隔 / 极性位移门禁）**；
   * 把 `actorSandbox.ts` 从单回合升级为 **3~5 回合“认知错位”真实对抗排练**；
   * 把 `proseAndCritic.ts` 拆成 **前 300 字世界观隔离罩 + 分镜机位逐镜拍摄（3~4 镜）+ 独立剪辑师“手术刀减法”**；
   * 在 `tests/eval/` 与后台增加 **A/B 盲测竞技场（单模型裸写 vs 2.0 剧组舞台）**，用真 API 跑实测数据说话！
3. **升级 `apps/server` 为 SSE 实时流式推送**：真模型拍戏时实时播报剧组当前环节（“演员正在隔音排练室第 2 轮交锋… → 剪辑师正在精修镜头…”）并流式吐出正文，消除长等待焦虑。
4. **最后再重塑 `apps/web` 为 Sudowrite / DeepSeek 级“静谧放映厅”UI**：大幅去噪留白、隐藏多余卡片与彩色 Tag、阅读器底部改为极轻浮光微栏 + 划词即浮出微菜单。
5. **如后续真要启用 `dsh_sdk` 模式**：把 `invokeDshSdk` 改造为常驻复用的 `DeepSeekHarness` 子进程池，并补齐本机 `@deepseek-ai/dsh` 探活与初始化引导。
