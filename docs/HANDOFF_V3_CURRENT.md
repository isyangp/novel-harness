# StoryCrew 私享剧场 v3.7 项目交接

截至 2026 年 12 月 2 日。当前本地分支 `feat/v3.0-minimal-harness` 在远端 `4ce6a4c` 之上持续演进（本地提交未推送 GitHub，待统一发布）：
- `faf4dc7`：V3.5 稳态与并发修复（模型切换与预拍指纹失效、活跃模型默认路由同步、手记字段级 `baseRevision` 乐观锁与防撕裂校正记录、归档恢复接口与 UI、自动耳语归档、紧预算回归拆测）。
- `f2ebeda`：V3.5 科学写作流升级（隐私门禁下的多词书目拆解与多源并发检索缓存、按现代模型自适应预算窗口、换卷 3 章软冷却与记账/压缩两阶段失败隔离）。
- `682f67a`：V3.5 文档同步。
- `c7938a0` / `d1c5e8a`：V3.6 读感气口、混杂输入检索与实发追踪基线。
- `c3d0da2`：V3.7 本地订阅 Agent 运行时接入（Codex CLI / App Server、Antigravity CLI / SDK Sidecar、`dsh_sdk` 与角色混搭路由）。
- **本轮 V3.7 架构减法与长文升级（当前提交）**：基于 Bitter Lesson（模型越强、框架越强）与跨模型受控对照实验，彻底移除失真中间层和提示词保姆规则，聚焦「裸写开篇 + 扉页主动预流 + 甜蜜点自适应长文管理 + 本地运行时超时修复」：
  1. **零中间层直白采风与读者专属扉页**：采风改为跨模型统一的一屏直白提问（创作方向 原创/同人、题材读感路子、可选开场与雷点，无任何按模型名 `if` 特判）；`commitIntake` 仅做轻量封面 JSON（书名/引语/题材标签），不再预编 `soulMd` / 黄金三章 `creativeBrief` / `initialCodex`；合成 `craftExemplars` 默认关闭（仅显式 `NOVEL_HARNESS_ORIGINAL_CALIBRATION=1` 或 programmatic opt-in 启用，真实原文选段不受影响）；移除 `contextAssembler` 硬编码 `openingNudge` 与 `adaptiveDispatcher` 正则 `early_stall` 补丁；主笔直接阅读 `workspace.readerIntent`（原始灵感与用户原话偏好），第 1 章落盘后由 `AsyncScribe` 从真实正文自动提炼涌现式 `01_soul.md`（`soulEmergentFromProse: true`，后续章节与人工修订绝不覆盖）；兼容 v1/v2/v3.0–v3.6 既有 SQLite 老书。
  2. **扉页主动预流第 1 章（Active Cover Pre-Stream）**：`lookAheadEnabled` 开启时，`commitEmpathyIntake` 落书返回扉页的同时立即在内存预流第 1 章；点击「翻开第一章」瞬间吐出已缓冲正文并无缝接管剩余实时流式片段（单次主笔调用、零重复扣费），完成后释放 chunk 缓冲，未认领预流受上限（8 条）与 15 分钟 TTL 保护；改手记/切模型/删书/停服均立即作废并中止后台任务；Reader Mode 扉页保持零技术标识纯净体验。
  3. **甜蜜点自适应长文管理**：已知现代长上下文模型默认规划预算由 32K 提升至 **64K（65536）**（`local/*` 未知小模型仍严格保持保守 16K 兜底），近章完整原文窗由硬编码 2 章扩至最多 **8 章**（`SAFETY_SUMMARY_CAP = 16`、`SAFETY_KEEP_RECENT = 8`）；`03_timeline.md` 对已在全文窗内的自动摘要完全去重，同时保留 `manuallyEdited` 作者修订（标注 `[作者修订]`）并对注入的里程碑总长做预算封顶（防长卷归档挤爆近章原文）；`02_codex` 新增 Tier-2.5 远期未结 `thread_anchor` 保留槽且自动归档不再静默冻结未结伏笔；模型判定真正换卷仍收窄至 1 章过渡且遵守 `narrowProseWindow: false`。
  4. **本地运行时超时修复**：`packages/kernel/src/localRuntimes.ts` 为 `high`/`xhigh` 推理档位与 `-high`/`-xhigh` 模型自动放宽默认首字超时至 240s（请求超时 300s）；修复 `runAntigravityCli` 非流式调用收到 `step_update` 进度时不续期超时且误报「流式空闲超时」的 Bug，并补充独立总时长天花板。
  5. **实测顺手修复**：`formatChoicesForPrompt` 在调用方省略 `answer.kind` 时自动按题型/字段推断，防止已选采风项静默丢失；采风默认读感选项补充简洁说明且 UI 去重相同 `label`/`excerpt`。

最新本地全量构建、`apps/web` `tsc --noEmit` 与全量宿主回归 **20/20 文件、213/213 用例全绿**；通过独立 Codex 代码评审并修补全部 7 项 P1/P2/P3 发现；已在隔离端口实机完成 **Codex（`gpt-6.2-sol`）6 章 17,672 字全流程验收**（扉页等待 12s 后首章 **TTFT = 4ms** 瞬间承接 202 字缓存、单次主笔调用、0 AI 套话、首章自动涌现 189 字 `01_soul.md` 与 23 条词条 / 11 条已核原话、8 章窗口稳定且 6 章单章耗时平稳约 65s）及 **L3 浏览器全链路 UI 验收**（0 控制台报错、0 网络失败）。

## 产品目标和本轮计划

StoryCrew 面向想读一部原创连载的读者。用户给一个书名、人物、场景或片段，采风把读者在乎的东西转译成写作简报，主笔保留选材、节奏和剧情的决定权。产品希望同时做到读者感到作品合口味、情节仍能让人意外、长篇可以顺畅追更。

v2 的对照暴露了两端的代价。重流程容易让正文反复使用同一道具或照着检查项走，轻流程也可能把人名、因果和已承诺的设定丢掉。v3 保留单次流式写作，把精力放在采风、原文参考、记忆和读者反馈上。

| 计划 | 原定目标 |
| --- | --- |
| 采风 | 按题材区分读者真正关心的取舍，根据答案追问或收束，随时开书并保留已答内容。简报体现明确要求、偏好、弱推断和发挥空间。 |
| 语料 | 查证作品身份，提供带出处的真实语料或明确标注的原创试音。按场景、正文和读者纠偏选择语料并控制预算。 |
| 续写与记忆 | 默认保留近章正文，模型判断卷转换，保存可追溯原话、近期纪要和可恢复归档。完善读者纸条、人工修订和分支隔离。 |
| API 和启动 | 加固 DeepSeek、OpenAI、Gemini 的兼容连接和流式错误处理，启动时自动识别过期构建，补全真实模型评测所需观测。 |
| 界面 | 按试用报告改书房侧边栏、模型接入、书架、拾遗、导出、阅读设置和作者手记。 |
| 效果评估 | 在真实模型上分别检验采风、语料和记忆的增益，覆盖不同题材和中长程追更，衡量阅读体验、连贯性、延迟和花费。 |

需求和前置决策见 [用户与宣发经理的讨论](../../mywork/与项目介绍与宣发经理的讨论.txt)、[v3 试用报告](./v3试用报告.txt)、[v2 复盘与 v3 定型](./v2复盘与v3定型会议纪要.md) 和 [本轮产品决策](./本轮产品决策与执行.md)。决策文档里默认关闭的近章全文是早期试点口径，当前工作树已经把 `recent_full` 设为默认。

## 架构和代码入口

TypeScript npm workspaces。前端由 React 和 Vite 构建，Node HTTP 服务提供 API、SSE 和静态页面，Cordis 承载内核服务与插件，SQLite 保存项目、分支、章节快照、事件和预拍章。

| 模块 | 职责和入口 |
| --- | --- |
| `apps/web` | 书房、动态采风、阅读器、模型接入、作者手记。入口 [App.tsx](../apps/web/src/App.tsx)，追问、跳过和迟到响应在 [intakeFlowController.ts](../apps/web/src/intakeFlowController.ts) 协调。 |
| `apps/server` | 运行配置、采风、项目、工作区、章节 SSE、书架与 TXT 导出。见 [服务端入口](../apps/server/src/index.ts) 和 [书架服务](../apps/server/src/studyLibrary.ts)。 |
| `packages/contracts` | 跨包类型，含 `StoryWorkspaceSnapshot`、`ReferenceBundle`、章节和前后台数据契约。见 [契约入口](../packages/contracts/src/index.ts)。 |
| `packages/canon` | SQLite 状态和事件存储、章节血缘、分支工作区和预拍记录。见 [CanonStore](../packages/canon/src/store.ts)。 |
| `packages/kernel` | Cordis 内核、模型角色路由、兼容接口、后台预拍调度。见 [内核](../packages/kernel/src/harness.ts)、[模型路由](../packages/kernel/src/router.ts)、[接口适配](../packages/kernel/src/providers.ts) 和 [预拍队列](../packages/kernel/src/lookahead.ts)。 |
| `packages/crew` | 创作工作流。见 [编排器](../packages/crew/src/orchestrator.ts)、[采风](../packages/crew/src/plugins/empathyIntake.ts)、[参考语料](../packages/crew/src/plugins/referenceBundle.ts)、[上下文装配](../packages/crew/src/harness/contextAssembler.ts)、[主笔](../packages/crew/src/harness/directStreamWriter.ts) 和 [后台记账](../packages/crew/src/harness/asyncScribe.ts)。 |

## 当前写作工作流

1. **从灵感进入采风。** 用户可附原文。后端验证可明确识别的公开书目，并按相关性选择自带片段、本地授权材料、公版选段或标注的原创试音。书目用于采风定位，写作请求只使用实际选中的参考材料。工作树本身未附带本地授权书库。
2. **按回答追问或开书。** `/api/intake/start` 开会话，`/api/intake/turn` 带历史答案让模型安排下一屏或收束，`/api/intake/commit` 创建项目、扉页和初始工作区。单选、多选、排序和文字题可同屏组合。跳过时仍提交已确认和当页答案，迟到的追问结果不能覆盖已生成的扉页。工作区为读者保留简短手记，并为主笔保存创作简报和有来源的参考包。
3. **翻章时先找当前分支的预拍。** `POST /api/projects/:id/chapters/stream` 按当前分支、上一章、修订号和写作窗口检查预拍。没有可领取的章时由主笔直接流式生成，SSE 返回正文片段，成功后入库。前台要接管时，会取消已过时的后台预拍作业。
4. **主笔读同一套上下文。** 正常续写优先给最近两章完整正文，并附前情、相关词条、关键原话和读者纸条。预算不足时优先保最近章与输出空间。遇模型判定换卷，紧接的一章可收窄到一个近章。参考段落按场景、已有正文和读者纠偏选择，整段放不下时选取相关段落。
5. **正文落库后后台记账。** 记下剧情、人物、线索，核对原话确实出自所标章节。归档保留可恢复的旧摘要，识别到相关线索时可召回。结构化记账遇长度截断可加预算重试一次，失败会留下待补记状态，阅读器仍可继续。作者手记提供重试补记入口，旧章补记以补摘要和原话为主，保护后续状态。
6. **读者反馈和分支继续进入循环。** 轻纸条可调整后续上下文并作废原预拍。「如果当初」从选定章节的快照建立新分支。普通阅读接口只返回阅读所需数据，高级模式可查看手记和按需生成角色心声。v1/v2 旧项目仍保留兼容路径。

## 已完成并验证

| 工作 | 已交付与验收证据 |
| --- | --- |
| 采风与参考 | 正式入口已启用。覆盖动态追问、跳过保留答案、等待时直接开书、清空参考、来源区分和语料选段。真实模型验收中，同屏两题的答案进入了创作简报。 |
| 续写与记忆 | 近章全文、模型判断换卷、归档与召回、原话核验、预拍抢占修复、记账有限重试和补记已落盘。受控回归验证了旧章补记保护、分叉隔离和后台故障后的恢复路径。 |
| API | 兼容地址拼接、模型参数适配、流式截断与错误识别、超时与取消、首包前有限重试、首包后不重发、错误信息脱敏。三家兼容行为以本地 HTTP 夹具覆盖，另用现有 OpenAI 兼容连接实测写作。 |
| 启动与界面 | macOS 脚本会检查源码和构建产物，能自动重建、复用同版本实例并识别端口冲突。已实操侧边栏、普通模式模型接入、两次开启高级模式、开书和翻章、阅读设置、拾遗置顶、TXT 下载。书架六条折叠、批量操作和中文手记已落盘。 |

### 最近一次验收（2026-12-01 V3.6）

- **全量回归与构建**。6 个工作区 `npm run build`、`apps/web` `tsc --noEmit` 与全量 **18 套 / 180 条用例全绿**（V3.5 124 条 + 新增 `l1-v36-dramatic-vibe.test.ts` 20 条 + 新增 `l1-v36-prose-priming.test.ts` 36 条），并通过 Codex（`gpt-6.2-sol`，high 推理）独立代码审查且修复全部 6 项发现。
- **在线混杂输入检索与 Prompt 实测**。在独立内存书库验证：
  - `我被创造的使命和意义 逆天邪神 夏倾月 命运之器` → 仅外发 `['逆天邪神', '逆天邪神 夏倾月']`（零泄露私密主题短语），命中 Wikidata `《逆天邪神》`，第 1 章自动配对注入 2 段 1,452 字精选写法动作试音（《两扇城门》+《青瓦底下》）；
  - `隐杀 愤怒的香蕉` → 命中维基作者页，第 1 章配对注入 2 段 1,487 字现代都市试音（《多半碗汤》+《一只会赖账的鹦鹉》）；
  - `我欲封天 耳根` → 保留「我」开头真书名，命中作者页并配对 2 段 1,400 字热血玄幻试音；
  - `青砖旧宅 祠堂密约 血亲相认 长兄离家 雨中重逢` → 保持 0 外发隐私隔离；
  - 离线替身路径诚实记录 `standin_bypassed`（`injectedCount = 0`），Reader Mode 与非活跃分支 SSE 均物理剥离所有追踪与工作区字段。
- **前期 V3.5 外网与隔离 HTTP/SSE 验收**。验证《挪威的森林》《诡秘之主》《水浒传》及纵横元数据页消歧、SSE 流式出章、切换模型作废预拍、手记 `409 REVISION_CONFLICT` 乐观锁与 TXT 导出。

## 原“做到一半”项状态（均已在 V3.5 / V3.6 收口）

| 原项 | 落地状态 |
| --- | --- |
| 模型切换与预拍 | **已收口（`faf4dc7`）**：路由指纹校验 + 配置成功变更/禁用预拍时中止并清空旧预拍；失败保存和无变更保存保留可用缓存；活跃 Provider 改默认模型自动同步继承路由。 |
| 手记并发保存与耳语归档 | **已收口（`faf4dc7`）**：`GET` 返回 `revision`、`PUT` 仅提脏字段并在 SQLite 事务内做 `baseRevision` 校验（冲突返回 `409` 且前端保留草稿可 rebase）；`AdaptiveDispatcher` 过期/替换自动耳语自动写入 `whisperArchive`。 |
| 上下文预算回归 | **已收口（`faf4dc7` + `f2ebeda`）**：紧预算用例拆分为“9700 放得下两章时语料让位”与“8600 确实放不下时保最近章与 4400 输出”；现代主流模型自动按 32768 规划窗口。 |
| 换卷归档失败恢复 | **已收口（`f2ebeda`）**：冷路径拆为 Stage 1（提取并持久化摘要/词条/原话）与 Stage 2（独立 `executeCompaction`，失败保留 Stage 1 成果并记录可重试 `pendingCompaction`，后续新换卷自动合并范围）；补齐 3 章软冷却与 `narrowProseWindow`/`compactPreviousChapters` 解耦。 |
| 短手记校正与双层防撕裂 | **已收口（`faf4dc7`）**：新增追加式 `corrections[]`，仅改短 `summary` 时自动标 `detailStale: true` 暂不喂旧详版；手记 UI 支持展开编辑详版、切换原话 `excludedFromPrompt`（不改原句）以及一键恢复已归档卷志。 |
| 实拍样本平淡与语料静默失效 | **已收口（`c7938a0` + `d1c5e8a`）**：移除强制「雅致/极克制/留白」滤镜，改为 6 类读感适配与黄金三章戏剧势能；用 8 段 0ms 精选写法动作试音替代 15s 超时静默失败的同模型自产，补齐混杂输入检索修复与全链路实发追踪。 |

## 尚未开始或尚无交付证据

- **真实云端模型 V3.6 读感实测与对照**。同模型、同输入对比 V3.5 vs V3.6 在快节奏玄幻、调皮轻快、宿命强拉扯、烟火都市等题材下前 3–10 章的真实阅读趣味与节奏。
- **跨厂商真机和评测观测**。补 DeepSeek 和 Gemini 的真实连载短测，校准首字时间、前后台耗时和厂商计费。目前成本是通用估算。现有 `verify:longrun` 关闭预拍，可用于专项验证，正式长程评测仍要走真实 HTTP/SSE 与预拍链路。
- **现代题材授权语料覆盖**。检索机制、精选原创试音与实发追踪均已在位，若后续建设本地授权语料库（`data/licensed-corpus`），真实原文将自动优先于原创试音。

## 如何接手和复现

- 日常使用双击 [启动私享剧场.command](../启动私享剧场.command)，默认访问 `http://127.0.0.1:3480`，书库为 `data/novel-harness.db`（启动器会自动检测 V3.6 源码更新并重建产物）。
- 在项目根目录运行下面的命令可构建和复测。回归中的本机 HTTP 夹具需要环回端口权限。隔离实例可以在书房配置测试模型，默认离线替身适合验证界面和流程。

```bash
export PATH="$PWD/.runtime/node/bin:$PATH"
npm run build
NOVEL_HARNESS_REFERENCE_ONLINE=0 npm test
PORT=3491 NOVEL_HARNESS_DB=:memory: NOVEL_HARNESS_NO_OPEN=1 \
  NOVEL_HARNESS_REFERENCE_ONLINE=0 ./启动私享剧场.command
```

- 定位全链路优先看 [V3.6 读感与戏剧势能](../tests/l1-v36-dramatic-vibe.test.ts)、[V3.6 语料试音与追踪](../tests/l1-v36-prose-priming.test.ts)、[V3.5 科学写作流](../tests/l1-v35-scientific-workflow.test.ts)、[HTTP/SSE 集成验收](../tests/l2-v3-integration-acceptance.test.ts)、[续写专项](../tests/l1-v3-continuation-formal.test.ts) 与 [启动器回归](../tests/l2-v3-launcher.test.ts)。
- 协作规范与双 Agent 边界见 [AGENTS.md](../AGENTS.md)（本地更新暂不 `git push`，待下个大版本确认后统一推送）。
