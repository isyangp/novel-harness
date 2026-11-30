# 致测试 Agent 的交接手册：StoryCrew × Novel Harness v3.0 架构、Workflow 与测试指南

> **发件人**：开发经理（Tech Lead）  
> **收件人**：测试 Agent（QA / Verification Agent）  
> **适用版本**：`feat/v3.0-minimal-harness`（已打基线标签 `v3.0.0-rc1`，当前包含 `7745612` 等增量修复）  
> **权威设计参考**：[NOVEL_HARNESS_V3_BLUEPRINT.md](./NOVEL_HARNESS_V3_BLUEPRINT.md) ｜ [v2复盘与v3定型会议纪要.md](./v2%E5%A4%8D%E7%9B%98%E4%B8%8Ev3%E5%AE%9A%E5%9E%8B%E4%BC%9A%E8%AE%AE%E7%BA%AA%E8%A6%81.md) ｜ [CURRENT_ARCHITECTURE_HANDOVER.md](./CURRENT_ARCHITECTURE_HANDOVER.md)  
> **最新用户试用反馈**：[v3试用报告.txt](./v3%E8%AF%95%E7%94%A8%E6%8A%A5%E5%91%8A.txt)（重点关注 API 稳定性与厂商兼容性加固）

---

## 一、运行环境、版本拓扑与测试红线

### 1. 环境前置（必看）
宿主机 macOS (arm64) 未安装全局 Node.js / npm，项目内置了便携版 **Node.js v24.22.3**（`.runtime/node/bin/`）。所有命令必须先导入便携路径：

```bash
export PATH="/Users/yp/Desktop/tools/Novel Harness/.runtime/node/bin:$PATH"
cd "/Users/yp/Desktop/tools/Novel Harness"
```

### 2. Git 版本隔离拓扑
| 分支 / 标签 | 定位 | 说明 |
| :--- | :--- | :--- |
| `main` / `v1.0.0` | v1.0 原始基线 | 只读保留，切勿覆盖 |
| `upgrade/v2.0-writer-mind-harness` / `v2.0.0-alpha` | v2.0 盲测归档 | 重流水线历史对照版 |
| `feat/v3.0-minimal-harness` / `v3.0.0-rc1` | **当前待测主分支** | v3.0 极简毛坯房内核 + 共情采风 + 双模式静谧前端 |

> **当前工作区状态提示**：测试前请先执行 `git status` 与 `git diff`，确认 `packages/kernel/src/providers.ts` 与 `router.ts` 是否存在尚未提交的兼容层微调，确保测试基于正确构建产物（修改源码后务必先 `npm run build`）。

### 3. 测试安全与数据隔离红线
1. **严禁破坏存量用户数据库**：项目根目录下 `data/novel-harness.db` 存有历史项目，自动化测试与临时手工测试务必使用 `dbPath: ':memory:'` 或通过环境变量 `NOVEL_HARNESS_DB=/tmp/nh-test.db` 隔离运行；仅做只读兼容性校验时才可读取历史库。
2. **凭证安全红线**：严禁将任何真实 API Key（DeepSeek / OpenAI / Gemini）写入代码、测试脚本、日志、报告或 Git 提交；真实接口测试一律通过环境变量（如 `DEEPSEEK_API_KEY`）或本机运行态临时配置传入。
3. **测试范围红线**：严禁绕过接口隔离或伪造测试通过；如发现 API 失败、格式校验失败或界面电路板泄漏，直接按第六节模板记录真实复现路径与证据。

---

## 二、v3.0 系统架构 X 光全景

v3.0 彻底放弃了 v1/v2“每章强制 6 步串行拍戏 + 硬编码文风教条 + 锁死角色 ID”的重流水线，收敛为 **「前段产品特色层（共情采风）× 后段 `dsh` 精神毛坯房内核 × 呈现层双模式物理隔离」** 的 npm workspaces Monorepo 架构：

```text
用户浏览器 (React 19 + Vite SPA) ────────────────────► apps/web/
   │  默认模式：95% 纯净追更阅读器（宣纸/深炭双色板，零电路板）
   │  Root 模式（默认关闭）：解锁作者手记、模型引擎、按需角色心声
   ▼  HTTP JSON + 原生 SSE (POST /api/projects/:id/chapters/stream)
本地无头网关 (Node 24 node:http) ────────────────────► apps/server/
   │  Presentation Boundary（?mode=root vs 默认 reader 强裁剪）
   │  内置 dispatch() 内存请求分发器（无需端口即可测 REST & SSE）
   ▼
┌────────────── Novel Harness v3.0 Core (@deepseek-ai/cordis) ──────────────┐
│                                                                           │
│  packages/contracts/  全局共享 TS 契约（StoryWorkspaceSnapshot / Intake）  │
│                                                                           │
│  packages/kernel/     Cordis 根容器、PluginRegistry、LookAheadQueue、      │
│                       ModelRouter（invoke + SSE invokeStream + 缓存追踪）  │
│                                                                           │
│  packages/canon/      Node 24 内置 node:sqlite 事件溯源库、Git 式 DAG      │
│                       章节血缘链与零污染平行宇宙分叉、物理信息隔离视图       │
│                                                                           │
│  packages/crew/                                                           │
│   ├─【前段】empathyIntake      Give Anything → 1~2步原味切片投射采风       │
│   ├─【接缝】contextAssembler   dsh可逆切片 + Codex按需唤醒 + 位置权重栈     │
│   ├─【热路径】directStreamWriter  单次强模型 SSE 流式直出（零重写循环）     │
│   ├─【冷路径】asyncScribe         后台自由记账 NPC + 满6章卷志折叠归档     │
│   ├─【冷路径】adaptiveDispatcher  90%零调用，按需写 0~4 行贴底轻耳语       │
│   ├─【休眠位】offstageActor       默认休眠0消耗，仅Root点击按需生成心声    │
│   └─【兼容层】v1/v2 插件保留（legacy-v2 Profile 与既有测试向后兼容）        │
└───────────────────────────────────────────────────────────────────────────┘
```

### 1. 四层活态手稿工作区（`StoryWorkspaceSnapshot`，随章节原子快照落盘）
取代了旧版僵硬的 RPG 角色/道具状态机，全部自由生长在每个项目自己的工作区中：
* **`01_soul.md`（`soulMd`）**：< 400 字书魂底色、隐式阅读语域与反预期创作分寸。**跨章字节 100% 恒定**，置顶于 `stablePrefixPrompt`，最大化触发云端 Prefix-Cache。
* **`02_codex`（`codex: CodexEntry[]`）**：四类自由 Markdown 词条（`character` / `world_power` / `location_faction` / `thread_anchor`），支持 `aliases` 别名数组与 `status`（`active | resolved | deceased | archived`）。**彻底取消旧版 `UNKNOWN_CHARACTER` 硬锁**，主笔可自由起名新 NPC，由后台笔记秘书自动建档与别名去重。
* **`03_timeline.md`（`volumeMilestonesMd` + `recentSummaries`）**：两级分层记忆点——近期章摘要保留最近 3~5 章，一旦达到 **6 章**，自动折叠最早 4 章为 100~150 字不可逆里程碑追加进 `volumeMilestonesMd`，同时归档陈旧/已完结 Codex 词条。
* **`04_whisper.md`（`whisperMd` + `pendingReaderNotes`）**：NovelAI 式贴底轻耳语（0~4 行自然语言，无特殊事项时为空字符串且不注入 Prompt）；读者递出的纸条进入 `pendingReaderNotes` 引力队列。

### 2. 五大永久原语接缝（测试重点边界）
1. **Workspace & Event-Log Seam**（`packages/canon/src/store.ts`）：工作区原子快照、只追加 `canon_events`、分支隔离 `pending_overlay_json.workspaceOverride`、零污染 `forkBranch()`。
2. **Context Assembler Seam**（`packages/crew/src/harness/contextAssembler.ts`）：支持 `registerSliceProvider()` 可逆挂载；按固定位置栈输出：
   * `stablePrefixPrompt`：`[3行中立赋能指令（零文风围墙）] + [01_soul.md]`
   * `dynamicUserPrompt`：`[03_timeline.md] → [按需唤醒的 02_codex（预算≤950字）] → [最近1~2章原文尾段（≤1800字）] → [04_whisper.md（非空才注入）]`
3. **Model Router Seam**（`packages/kernel/src/router.ts` & `providers.ts`）：支持 4 种后端模式（见下表），非 `standin` 模式下**严禁静默降级回退假模板**。
4. **Chapter Lifecycle & LookAhead Seam**（`packages/crew/src/orchestrator.ts` & `packages/kernel/src/lookahead.ts`）：热冷分离 + `inFlightColdPaths` 串行防竞态守卫 + 分支 `revision` 版本号守卫的预拍缓存。
5. **Presentation Boundary Contract**（`StoryCrewOrchestrator.getProjectDetailForPresentation` & `apps/server/src/index.ts`）：`reader` 模式物理剥离 `workspace`、`dnaCard`、`storyBible`、`secretDiaries`、`telemetry.steps`、`recentEvents`；仅显式 `?mode=root` 才开放完整幕后观测。

### 3. 四种模型通道真相表（测试时切勿混淆！）
| 通道 `providerType` | `usedStandIn` | 真实网络 | 用途与测试价值 |
| :--- | :---: | :---: | :--- |
| **`standin`**（默认初始态） | `true` | 无 | 零成本离线验收全链路机制、SSE 分片吐字、前端交互、卷志折叠与分叉逻辑；**不代表真实文笔**。 |
| **`agent_bridge`** | `false` | 无（进程内 `CustomModelInvoker`） | 单元测试与无状态子 Agent 仿真 API 验测；100% 走真实 JSON 严格校验、修复重试、非降级报错与缓存追踪路径。 |
| **`openai_compat`** | `false` | **真实 HTTP/SSE** | DeepSeek / OpenAI / Gemini 兼容层 / OpenRouter / 本地 Ollama 真实调用与长程 Dogfooding 验收。 |
| **`dsh_sdk`** | `false` | 本机 `dsh` 子进程 | `@deepseek-ai/dsh-sdk-client` 适配通道（需宿主机安装 `@deepseek-ai/dsh` 与鉴权，默认本机未装时测连会报错）。 |

---

## 三、五大核心业务 Workflow 全链路时序

### Workflow 1：Give Anything → 高级共情采风 → 直翻第 1 章（已彻底废除三版试片）
```text
用户在 LobbyView 输入灵感（书名/作者/角色/画面）或点击 3 张推荐海报之一
  │
  ├─► POST /api/intake/start { query }
  │     └─► EmpathyIntakeService.startIntake()
  │           调 empathy_intake (jsonMode: true，失败最多修复重试2次，禁降级)
  │           返回 1~2 步投射轻问题（每步 2~3 段 40~120 字原味切片，零 AI 评语 + 跳过按钮）
  │
  ├─► 用户在 EmpathyIntakeView 轻选切片 / 留一句话 / 或直接点「随缘，直接翻开第一页」
  │
  ├─► POST /api/intake/commit { sessionId, choices, skipAll }
  │     └─► EmpathyIntakeService.commitIntake()
  │           克制转译为：{ bookTitle, epigraph, worldStage, soulMd (<400字), initialCodex (2~4条) }
  │     └─► CanonStore.createProject()（harnessVersion: 3, schemaVersion: 3, workspace 初始化）
  │     └─► 返回 reader-clean ProjectDetailResponse（不含 workspace）
  │
  └─► 前端展示极简扉页（书名 + 引语）→ 点击「翻开第一章」→ 直接进入 ReaderView 自动触发 Workflow 2 流式吐字
```

### Workflow 2：热冷分离章节生成与后台无感预拍（`webnovel-flow` 默认 Profile）
```text
ReaderView 点击「下一章 →」或首次进入自动流式
  │
  ▼ POST /api/projects/:id/chapters/stream?mode=reader|root
  │
  ├─ [守卫 1] await waitForColdPath(projectId, branchId)
  │           若上一章后台冷路径笔记秘书尚未写完，自动短暂等待，防止装配过期 Codex/摘要
  │
  ├─ [守卫 2] LookAheadQueue.claimReadyChapter(projectId, branchId, parentChapterId)
  │           ├─ 命中（revision 匹配）：直接瞬时推送 event: token + event: done，落库并触发下下章预拍
  │           └─ 未命中：进入热路径单次流式直出 ▼
  │
  ├─【热路径 · 读者眼前，零循环删改】
  │   1. ContextAssemblerService.assemble()
  │      · 扫描：最近原文尾段(1600字) + whisperMd + active pendingReaderNotes
  │      · 按需唤醒 02_codex：Tier1(alwaysActive主角) → Tier2(标题/别名命中) → Tier3(近1章活跃≤3条)
  │      · 总预算严控 ≤950 字，未提及词条 0 注入！
  │   2. DirectStreamWriterService.writeChapterStream()
  │      · 单次调用 ModelRouter.invokeStream()（role: prose_renderer, jsonMode: false）
  │      · 实时通过 SSE 向前端推送 event: token { chunk }（支持 AbortSignal 随时暂停中止）
  │   3. parseChapterMarkdown() 解析 `# 第X章 标题` + 纯净正文（真实模式下 <300 字直接抛错禁降级）
  │   4. CanonStore.appendChapter() 立即原子落盘（此时 secretDiaries: []，绝不自动调用角色心声！）
  │   5. SSE 推送 event: done { chapter, detail }（按 mode 执行 Presentation Boundary 裁剪）
  │
  └─【冷路径 · 后台异步脱离请求，零阻塞阅读】（注：CLI/测试传 awaitColdPath: true 时串行等待）
      1. AsyncScribeService.processChapter()（role: async_scribe, jsonMode: true, temp 0.2）
         · 通读全章正文 + 已有 Codex 索引 → 自由新增 NPC/世界养成/线索，按 id/标题/别名智能去重合并
         · 标记已自然落地的 pendingReaderNotes 为 status: 'woven'
         · 追加 2~3 句平实摘要至 recentSummaries
         · 若 recentSummaries.length >= 6：自动触发 compactVolume()
           └─ 折叠最早 4 章为 100~150 字不可逆里程碑写入 volumeMilestonesMd，保留最新 2 章，归档已结/陈旧词条
      2. AdaptiveDispatcherService.maybeUpdateWhisper()（确定性门禁先行！）
         · 仅在 [A: 有 active 轻纸条] OR [B: 刚触发卷志折叠] OR [C: 连续4章摘要平缓无波澜] 时调用模型
         · 否则 0 次 LLM 调用，并清空已过期的 whisperMd
         · 触发时写入 2~4 行自然语言轻耳语至 04_whisper.md
      3. CanonStore.updateChapter() 将更新后的 workspace 与遥测写回当前章（记录 VOLUME_COMPACTED 事件）
      4. LookAheadQueue.schedule() 后台静默预拍第 N+1 章（内含热+冷路径，受 branch.revision + AbortSignal 保护）
```

### Workflow 3：读者轻纸条引力队列（章末递纸条 / 划词递纸条）
```text
读者在正文划选 6~160 字浮出「针对此处递句纸条」，或点章末「递纸条」提交自然语言
  │
  ▼ POST /api/projects/:id/notes { branchId, note, selectedExcerpt? }
  ├─ 1. await waitForColdPath()
  ├─ 2. CanonStore.addReaderNote()：写入当前分支 pending_overlay_json.workspaceOverride，
  │     bumpBranchRevision() 并清空 preproduced_chapters，写入 READER_NOTE_ADDED 事件
  ├─ 3. LookAheadQueue.invalidate()：立即 AbortController.abort() 中止在途旧预拍
  ├─ 4. AdaptiveDispatcherService.maybeUpdateWhisper()：刷新 04_whisper.md（强调柔性融入 1~3 章，绝不硬拐）
  ├─ 5. CanonStore.saveWorkspaceOverride() 落盘更新后的 workspaceOverride
  └─ 6. 若已有章节，立即携带新轻耳语重新 schedule LookAhead 预拍下一章
```

### Workflow 4：平行宇宙分叉（“如果当初”）
```text
读者在任意已读第 K 章点击「如果当初」，输入走向假设
  │
  ▼ POST /api/projects/:id/fork { fromChapterId, branchName?, hypothesis, autoProduceFirstChapter? }
  ├─ 1. await waitForColdPath()
  ├─ 2. CanonStore.forkBranch()：
  │     · 深拷贝第 K 章不可变 worldSnapshot（含该章当时完整的 StoryWorkspaceSnapshot）
  │     · 清空父分支未消费的瞬时 pendingReaderNotes
  │     · 在新分支 base_snapshot_json 的 workspace.whisperMd 与 pendingReaderNotes 中写入分叉起点提示
  │     · 写入 BRANCH_FORKED 事件，原分支章节、head_chapter_id、overlay、手记 100% 纹丝不动！
  ├─ 3. 切换 project.activeBranchId 至新分支
  └─ 4. 前端收到返回后立即对新分支触发 POST /chapters/stream 流式续写分叉后的第 K+1 章
```

### Workflow 5：双模式呈现隔离与 Root 专属操作
* **默认阅读模式（`rootMode === false`，本地存储 `sc_root_mode` 默认 `false`）**：
  * 前端请求全部带 `?mode=reader`（或省略），服务端强制裁剪掉 `workspace`、`storyBible`、`dnaCard`、`secretDiaries`、`telemetry.steps`、`recentEvents`；
  * UI 上**绝对不可见**「手记」「引擎」「角色心声」入口与任何模型/Token/缓存指标。
* **Root 高级模式（位于设置暗格 `•••` 内，手动开启后）**：
  * **作者手记**（`AuthorNotebookDrawer`）：`GET /api/projects/:id/workspace` 读取 4 份手稿 → 用户轻改 `01_soul.md` / `02_codex` / `03_timeline` / `04_whisper` → `PUT /api/projects/:id/workspace` 仅写入当前分支 `workspaceOverride` + 作废并重排预拍；
  * **按需角色心声**（`ext-offstage-actor`）：点击章末「角色心声」→ `POST /api/projects/:id/chapters/:chId/actor-whisper` → 若 `chapter.secretDiaries` 已有缓存则 0 消耗秒返；否则选取本章登场的 1~2 位非主角配角做物理隔离视图生成，写回章节缓存并记 `ACTOR_WHISPER_GENERATED` 事件；
  * **引擎控制台**（`StudioConsoleModal`）：配置模型端点、测连、切换 `webnovel-flow` / `legacy-v2` Profile、热改分级路由、观测当前书累计费用与 Prefix-Cache 命中率及 Cordis 插件状态。

---

## 四、关键代码地图与全量 API 契约清单

### 1. 关键文件索引
```text
packages/contracts/src/index.ts               # 全局唯一 TS 契约（v3 Workspace / Intake / Slice / PresentationMode）
packages/kernel/src/
  ├─ config.ts                                # 默认 Provider、v3 角色路由与默认 Profile (webnovel-flow)
  ├─ providers.ts                             # invokeOpenAICompat / invokeOpenAICompatStream (SSE) / agent_bridge / dsh_sdk
  ├─ router.ts                                # ModelRouterService (invoke + invokeStream + 热切换 + 禁静默降级)
  ├─ lookahead.ts                             # LookAheadQueueService (revision + AbortController 守卫)
  └─ registry.ts                              # Cordis 插件注册表与扩展插槽
packages/canon/src/
  ├─ store.ts                                 # SQLite 事件溯源、DAG 血缘、forkBranch、saveWorkspaceOverride、addReaderNote
  └─ isolation.ts                             # 物理代码级信息隔离与泄漏审计
packages/crew/src/
  ├─ orchestrator.ts                          # StoryCrewOrchestrator（统一调度 v3 热冷流、采风、分叉、Presentation Boundary）
  ├─ plugins/empathyIntake.ts                 # 前段高级共情采风（startIntake / commitIntake）
  ├─ harness/contextAssembler.ts              # dsh 切片注册表 + selectActiveCodexEntries 按需唤醒算法
  ├─ harness/directStreamWriter.ts            # 热路径单次流式直出主笔
  ├─ harness/asyncScribe.ts                   # 冷路径自由记账 + mergeCodexUpserts 防重名 + 满6章卷志折叠
  ├─ harness/adaptiveDispatcher.ts            # 确定性门禁 + 按需贴底轻耳语
  ├─ harness/offstageActor.ts                 # 默认休眠 ext-offstage-actor（Root 按需点击生成并缓存）
  └─ utils/llmJson.ts                         # invokeStructuredJson 严格校验 + 最多2次修复重试 + StructuredOutputError
apps/server/src/index.ts                      # HTTP/SSE 网关 + 静态 SPA 托管 + 内存 dispatch()
apps/web/src/
  ├─ App.tsx / api.ts / styles.css            # 双色板主题、Root 模式状态、SSE 客户端
  └─ components/                              # LobbyView / EmpathyIntakeView / ReaderView / AuthorNotebookDrawer / StudioConsoleModal
tests/
  ├─ l1-unit.test.ts                          # L1 基础内核、隔离、黑名单、状态校验（4 用例）
  ├─ l1-v2-upgrade.test.ts                    # L1 v2 非降级修复重试、三维账本、前缀缓存（3 用例）
  ├─ l1-v3-minimal-harness.test.ts            # L1 v3 五大核心规格专项单测（3 组涵盖 5 规格）
  ├─ l2-continuity-fork.test.ts               # L2 历史分叉、预拍作废与旧 API 兼容回归（3 用例）
  ├─ l2-v3-server-api.test.ts                 # L2 v3 服务端采风、SSE、隔离边界、手记与按需心声闭环（1 综合用例）
  └─ eval/longrun-v3-verify.ts                # 12~15 章长程连载验证脚本（npm run verify:longrun）
```

### 2. 服务端核心 REST & SSE 接口清单（默认端口 `127.0.0.1:3480`）
| 方法与路径 | 权限/模式 | 核心职责与关键测试断言 |
| :--- | :---: | :--- |
| `GET /api/health` | 公开 | 引擎探活、返回当前 `activeMode` 与插件数 |
| `GET /api/catalog` | 公开 | 返回脱敏 `runtimeConfig`、`roleLabels`、`plugins` |
| `POST /api/intake/start` | 默认 | Give Anything 启动 1~2 步共情采风，返回 `session`（断言无 AI 懂哥评语、含跳过文案） |
| `POST /api/intake/commit` | 默认 | 提交轻选或 `skipAll: true` 建书，返回 `201 { project, detail }`（断言 `detail.activeSnapshot.workspace === undefined`） |
| `GET /api/projects[?mode=root]` | 双模式 | 书架列表；默认剥离 `dnaCard` / `storyBible` |
| `GET /api/projects/:id[?mode=root]` | 双模式 | 默认 `reader` 剥离全部后台电路板；`?mode=root` 返回完整 `workspace` / `telemetry` / `recentEvents` |
| `DELETE /api/projects/:id` | 默认 | 级联删除项目、预拍缓存与事件 |
| `POST /api/projects/:id/chapters/stream` | 双模式 SSE | **核心流式接口**：`Content-Type: text/event-stream`，推送 `event: token` → `event: done`（或 `event: error`），支持断开中止 |
| `POST /api/projects/:id/notes` | 默认 | 递轻纸条进入引力队列，立即作废旧预拍并刷新 `04_whisper.md` |
| `POST /api/projects/:id/fork` | 默认 | 平行宇宙分叉，克隆锚点章不可变工作区快照，原分支零污染 |
| `POST /api/projects/:id/branches/:bid/switch` | 默认 | 切换激活分支，遵循 `mode` 裁剪 |
| `GET /api/projects/:id/lookahead` | 默认 | 查询当前分支后台预拍状态（`idle | queued | producing | ready | invalidated | error`） |
| `GET /api/projects/:id/workspace` | Root | 读取当前分支 4 份手稿（自动等待冷路径落盘完毕） |
| `PUT /api/projects/:id/workspace` | Root | 仅覆写当前分支 `workspaceOverride`，升级 revision 并作废旧预拍 |
| `POST /api/projects/:id/chapters/:chId/actor-whisper` | Root | 按需触发 `ext-offstage-actor`，首次生成入库，二次调用 `fromCache: true` |
| `GET/PUT /api/runtime/config`、`POST /api/runtime/switch-provider`、`POST /api/runtime/test-provider` | Root | 模型热切换、持久化与探活测连 |

*(注：旧版 `/api/dna/decode`、`/api/projects/from-hook`、`/api/projects/from-dna`、`/api/projects/:id/pilots*`、`/api/projects/:id/chapters/next` 等接口仍保留向后兼容。)*

---

## 五、给测试 Agent 的分层测试计划与必测攻防矩阵

### 阶段 1：基线构建与自动化测试回归（必跑，约 10 秒）
```bash
export PATH="/Users/yp/Desktop/tools/Novel Harness/.runtime/node/bin:$PATH"
cd "/Users/yp/Desktop/tools/Novel Harness"

npm run build          # 验证 6 个工作区零 TS/Vite 报错
npm test               # 验证全部 5 个测试文件 14/14 全绿
npm run eval           # 验证 L3 13 章底座回归压测
npm run verify:longrun -- --provider=standin --chapters=12 --query="逆天邪神 火星引力"
```
**验收门槛**：全部命令退出码为 `0`；检查 `data/v3-longrun/report_*.md` 确认第 6 章与第 10 章触发卷志折叠、第 5 章轻纸条入队、第 8 章分叉原主线零污染、默认自动角色心声为 `0`。

### 阶段 2：核心高风险点专项白盒/接口测试（重点排查！）
请重点针对以下 **6 类高风险边界** 编写或执行专项测试，切忌只测 Happy Path：

1. **API 稳定性与多厂商协议兼容性（最高优先级！对应 `docs/v3试用报告.txt` 第 1 点）**
   * **多厂商参数差异**：验证 `openai_compat` 接入 **DeepSeek**（`deepseek-chat` / `deepseek-reasoner`）、**OpenAI**（含 `max_completion_tokens` / `temperature` 限制 / `prompt_tokens_details.cached_tokens`）、**Google Gemini OpenAI 兼容层**（可能拒收 `stream_options` 或返回不同错误格式）时的非流式与 SSE 流式行为。
   * **错误透出与严禁静默降级**：模拟 HTTP 400/401/429/500、网络超时、空响应、非法 JSON 响应，验证：① `invokeStructuredJson` 自动触发最多 2 次结构化修复重试，彻底失败时抛 `StructuredOutputError`；② SSE 接口遇到上游异常时正确发出 `event: error` 且绝不回退硬编码假模板！
   * **SSE 粘包/断包与中止取消**：模拟跨 chunk 截断的 `data: {...}` 行、客户端中途断开 `AbortSignal`，验证无内存泄漏、无未捕获异常、不污染数据库。
2. **Presentation Boundary（前后台电路板物理隔离）审计**
   * 用默认模式调用 `GET /api/projects`、`GET /api/projects/:id`、`POST /api/intake/commit`、`POST /api/projects/:id/chapters/stream`、`POST /api/projects/:id/notes`、`POST /api/projects/:id/fork`，逐字段检查 JSON 响应：确保 **`workspace`、`soulMd`、`codex`、`whisperMd`、`storyBible`、`dnaCard`、`secretDiaries`、`telemetry.steps`、`recentEvents` 全部为空或未定义**。
   * 仅在显式携带 `?mode=root` 时返回上述字段。
3. **热冷路径并发与 LookAhead 竞态压测**
   * **快速连翻页竞态**：第 1 章 SSE 流 `event: done` 返回瞬间（后台 `AsyncScribe` 尚未完成），立刻发起第 2 章 `POST /chapters/stream`；验证 `waitForColdPath()` 正确等待第 1 章冷路径落盘后再装配第 2 章上下文，绝不丢失第 1 章新增的 NPC 与摘要。
   * **预拍作废竞态**：后台 LookAhead 正在生成第 2 章（`producing`）途中，并发触发：① 递轻纸条 `/notes`；② Root 改手记 `PUT /workspace`；③ 平行分叉 `/fork`；验证旧预拍任务被 `AbortSignal` 中止、`revision` 递增、绝不会把作废的旧章节塞给用户！
4. **Codex 按需唤醒、自由 NPC 去重与长程内存上限**
   * 构造 30+ 词条（含多别名、已故、已结、归档词条），验证每章唤醒总字符数严格受控在预算内（~950 字），且未提及旧道具 0 注入。
   * 验证同一 NPC 先以真名出场、后以别名更新时自动合并而非重复建条；验证连续 15 章（跨 2 次以上卷志折叠）后 `recentSummaries.length` 始终 ≤ 5，且已死亡角色、核心境界与重大恩怨保留在 `volumeMilestonesMd` 中。
5. **浏览器端双模式 E2E 交互测试**（可用 `NOVEL_HARNESS_DB=/tmp/nh-e2e.db PORT=3489 node apps/server/dist/index.js` 启动隔离实例，配合浏览器实测）
   * **默认模式视觉与功能审查**：
     * 首屏无“懂哥 DNA 卡”、无“三版试片”、无捏脸表单、无模型参数条；
     * 宣纸 `#FAF8F4` / 深炭 `#111113` 切换与小/中/大字号切换生效且刷新保留；
     * 共情采风页支持选切片继续，也支持直接点「随缘，直接翻开第一页」跳过；扉页无评判性文案，直接流式翻入第 1 章；
     * 阅读器中默认 **100% 隐藏**「手记」「引擎」「角色心声」；测试流式吐字与「暂停」按钮、测试正文划选文本浮出「针对此处递句纸条」、测试章末「递纸条」与「如果当初」分叉及分支切换。
   * **Root 模式功能审查**：
     * 在 `•••` 暗格开启「Root 高级模式」→ 顶部浮现「手记」「引擎」，章末浮现「角色心声」；
     * 在「手记」抽屉编辑 `01_soul.md` / 新增修改 `02_codex` / 编辑 `04_whisper.md` 保存并刷新确认持久化；
     * 点击某章「角色心声」确认生成并展示，收起再点确认走缓存无重复调用；
     * 切回关闭 Root 模式确认全部后台按钮瞬间消失。
   * **一键启动脚本检查**：验证 `启动私享剧场.command` 具备可执行权限、能正常拉起服务并托管构建好的前端静态资源。
6. **真实 DeepSeek API 长程 Dogfooding 验证（待用户提供 Key 或由用户授权后执行）**
   * 使用 `npm run verify:longrun -- --provider=deepseek --chapters=12` 分别跑 **通俗快节奏题材**（如 `"逆天邪神 火星引力"`）与 **细腻克制慢热题材**（如 `"隐杀 愤怒的香蕉"`），重点审计：
     * 不改框架代码能否自然长出两种截然不同的阅读语域；
     * 真实 `prompt_cache_hit_tokens` 命中率、单章首字延迟与耗时、单章真实花费是否落在 `¥0.03~¥0.08/章` 目标区间；
     * 12 章后新出场 NPC 命名是否自然且不重名、跨卷志折叠后无吃书/战力崩坏、无道具每章打卡感。

---

## 六、缺陷分级与测试报告回传标准

测试 Agent 发现任何问题时，请按以下严重级别归类并附带最小复现信息（不要直接修改业务代码，除非被明确授权修复）：

* **P0（阻断上线）**：真实 API 静默降级为假模板、SSE 流死锁或数据损坏、默认阅读模式泄露后台电路板/API Key、平行分叉污染主分支、存量 DB 无法打开。
* **P1（核心功能缺陷）**：DeepSeek/OpenAI/Gemini 常见参数报错未兼容、冷热路径竞态导致丢手记、Codex 预算失控或重复建 NPC、卷志折叠未按阈值触发、前端流式中断无法恢复。
* **P2（体验与打磨）**：UI 排版/色板对比度瑕疵、提示文案偏工程化或不够克制、LookAhead 状态提示延迟。

每条缺陷请按如下格式记录：
```markdown
- **[P0/P1/P2] 标题**：一句话现象
  - **所属层级**：kernel / canon / crew / server / web
  - **复现步骤**：精确命令、接口 payload 或 UI 操作路径
  - **预期结果 vs 实际结果**：贴出关键 HTTP 状态码、SSE 帧、控制台日志或截图路径
  - **定位线索**：相关文件名与行号范围（如有）
```
