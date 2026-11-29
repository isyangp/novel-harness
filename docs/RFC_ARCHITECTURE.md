# Novel Harness（StoryCrew 私享剧场）架构设计书（RFC-001）

> **作者**：技术经理 Agent（Tech Lead Agent）
> **状态**：已定稿，进入实施阶段
> **技术路线**：方案 2 —— `@deepseek-ai/cordis` + `dsh` 无头后台引擎 + 独立定制 React 剧场前端

---

## 1. 顶层分层架构

整套系统严格遵循 **“铁打的横店（引擎 + 影院外壳），流水的演员（模型 + 配方）”** 分层设计，所有层之间只通过 `packages/contracts` 通信：

```text
┌─────────────────────────────────────────────────────────────────────────┐
│  独立定制前端：apps/web（StoryCrew 私享剧场 · React + Vite + TypeScript） │
│  [选品大厅] [三版试片] [纯净阅读器 + 对讲机 + 花絮] [折叠导演后台/影城控制]  │
└──────────────────────────────────┬──────────────────────────────────────┘
                                   │ HTTP REST + SSE Streaming
┌──────────────────────────────────▼──────────────────────────────────────┐
│  无头服务网关：apps/server（Node.js 原生 HTTP/SSE 轻网关，零多余耦合）      │
└──────────────────────────────────┬──────────────────────────────────────┘
                                   │ 内部方法调用（仅依赖 contracts）
┌──────────────────────────────────▼──────────────────────────────────────┐
│  Novel Harness 核心引擎（基于 DeepSeek Harness / @deepseek-ai/cordis）   │
│                                                                         │
│  ┌───────────────────────── packages/kernel ─────────────────────────┐  │
│  │ • Cordis Plugin Container（一切皆插件、生命周期与可逆副作用管理）     │  │
│  │ • ModelRouter（多模型分级热路由 + Prefix-Cache 稳定前缀编排）        │  │
│  │   ├─ StandInProvider（走位替身引擎：零 Key 离线全链路验城）          │  │
│  │   ├─ OpenAICompatProvider（DeepSeek / OpenAI / OpenRouter / Ollama）│ │
│  │   └─ DshSdkProvider（DeepSeek Harness `dsh` 无头 SDK 适配层）       │  │
│  │ • LookAheadQueue（静默预拍第 N+1 章 + 版本号竞态作废控制）          │  │
│  │ • TelemetryLedger（耗时 / Token / 缓存命中 / NG 重拍黑匣子）        │  │
│  └───────────────────────────────────────────────────────────────────┘  │
│                                                                         │
│  ┌───────────────────────── packages/canon ──────────────────────────┐  │
│  │ • SQLite Event-Sourced Store（Node 内置 node:sqlite，零编译依赖）   │  │
│  │ • WorldStateEngine（角色卡/衣着/伤势/道具/认知边界/伏笔/空投节拍）    │  │
│  │ • CharacterViewFilter（物理代码级角色信息隔离视图生成器）            │  │
│  │ • ContinuityLinter（生死/道具/认知泄露一致性校验器）                │  │
│  │ • BranchForkEngine（任意章节精确快照倒带与零污染平行宇宙分叉）       │  │
│  └───────────────────────────────────────────────────────────────────┘  │
│                                                                         │
│  ┌───────────────────────── packages/crew ───────────────────────────┐  │
│  │ 6 大标准 Cordis 剧组插件（热插拔，全部面向统一接口）                  │  │
│  │ [dna-decoder] [director] [screenwriter] [actor-sandbox]            │  │
│  │ [prose-renderer] [critic-linter] + 扩展位(illustrator/tts/comic)   │  │
│  │ + presets/（3 套剧组配方：玄幻深情 / 古言拉扯 / 都市悬疑）           │  │
│  └───────────────────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────────────────┘
```

---

## 2. DeepSeek Harness (`dsh` / Cordis) 集成策略

1. **直接复用其官方插件内核 `@deepseek-ai/cordis`**：
   * Novel Harness 的根容器就是真正的 Cordis `Context`。
   * `ModelRouterService`、`CanonStoreService`、`LookAheadService`、`TelemetryService` 以及 6 大剧组角色全部作为标准的 Cordis `Service` / `Plugin` 挂载与依赖注入（`inject`），天然具备热插拔、作用域隔离与卸载无泄漏能力。
2. **薄适配层对接 `dsh` 无头运行时（`DshSdkProvider`）**：
   * 当用户本机已配置 DeepSeek Harness (`@deepseek-ai/dsh`) 或想复用 `dsh` 的 `sdk-minimal` / `headless` Profile 执行能力时，可在“横店控制台”一键将任意剧组岗位切换至 `dsh-sdk` 驱动模式；
   * 适配层统一屏蔽上游预览版 API 差异，同时原生并列支持直连 DeepSeek / OpenAI 兼容 API（更低延迟、更易控 Prefix-Cache）和内置走位替身模式。

---

## 3. 核心数据契约与状态机设计要点

* **事件溯源 + 快照双轨**：
  * `canon_events`（只追加事件流）：记录每次创世初始化、章节完结提交（`CHAPTER_CANONIZED`）、导演加戏指令（`DIRECTOR_NOTE_ADDED`）、空投名场面（`FUTURE_BEAT_PINNED`）、状态微调（`MANUAL_STATE_PATCH`）、平行宇宙分叉（`BRANCH_FORKED`）。
  * `chapter_nodes`（DAG 有向无环章节树）：每个章节节点保存 `parentChapterId`、`branchId`、`worldSnapshotJson`、`rehearsalLogJson`、`secretDiariesJson`、`telemetryJson`。
  * **平行宇宙分叉原理**：在任意章节节点 $C_k$ 点击分叉时，创建新 `branch`，其 `baseChapterId = C_k.id`，新分支的第一章直接继承 $C_k$ 的不可变 `worldSnapshotJson`，对原分支零写操作、零污染。
* **信息隔离（防上帝视角穿帮）**：
  * `CharacterState` 显式区分 `publicFacts`（全剧公开事实）、`knownSecrets`（仅该角色掌握的秘密 ID）、`privateAgenda`（角色隐秘动机）与 `heldItems`（持有道具）。
  * 演员沙箱调用前，强制经由 `buildCharacterPrivateView(snapshot, actorId)` 生成裁剪后的视图：其他角色的 `privateAgenda`、未共享的 `secrets` 全部物理剥离，并记录隔离审计摘要供 L1/L2 测试校验。

---

## 4. 目录结构规划

```text
Novel Harness/
├── docs/                           # 产品需求、技术经理指南、架构 RFC
├── packages/
│   ├── contracts/                  # 全局唯一 TypeScript 类型与接口契约
│   ├── kernel/                     # 基于 @deepseek-ai/cordis 的微内核、多模型路由、预拍队列
│   ├── canon/                      # SQLite 事件溯源世界状态机、信息隔离、分叉引擎
│   └── crew/                       # 6 大剧组插件 + AI 套话门禁 + 3 套预设配方
├── apps/
│   ├── server/                     # 无头后台 HTTP + SSE 服务
│   └── web/                        # 独立定制「私享剧场」React 前端
├── tests/                          # L1 单元 / L2 状态分叉回归 / L3 评测脚本
├── .runtime/                       # 自包含便携 Node 24 运行时（不污染系统环境）
├── 启动私享剧场.command             # macOS 双击一键启动脚本
└── package.json                    # pnpm / npm workspaces 根配置
```
