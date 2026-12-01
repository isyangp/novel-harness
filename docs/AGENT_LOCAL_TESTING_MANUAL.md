# Novel Harness (StoryCrew) Agent 本机自主测试手册

> **读者**：后续接手开发、调试、回归或写作质量评测的 AI Agent（Antigravity / Codex 等）。  
> **目标**：让 Agent 在**不打扰用户手动打开浏览器、不触碰正式书库与端口、零额外 API 费用**的前提下，独立完成构建、单测、真机本机订阅引擎（Antigravity / Codex / 混搭）HTTP+SSE 端到端闭环、多章质量采样与前端 UI 验收。

---

## 0. 硬性红线（每次执行前必须核对）

1. **绝不触碰正式实例**：严禁占用、探杀或重启 `3480` 端口；严禁读写 `data/novel-harness.db`。
2. **强制隔离资源**：所有测试必须使用独立端口（建议 `3525`–`3599`）与 `:memory:` 内存库或 `/tmp/nh-test-*.db` 临时库；结束时必须优雅 `SIGTERM` 关闭测试服务并清理临时文件。
3. **禁止弹出用户浏览器**：测试中若需调用启动脚本，必须设置 `NOVEL_HARNESS_NO_OPEN=1`；日常 API/SSE 闭环直接用 `node apps/server/dist/index.js` 启动即可。
4. **安全与合规边界**：
   - 严禁读取/解密 OAuth Token（如 `~/.codex/auth.json` 仅可检查存在性）或探测未公开内部端口；一律走 Novel Harness 内置的官方 CLI / SDK 适配器；
   - 严禁在写手模型调用中放开仓库写权限或关闭沙箱隔离；
   - 严禁执行 `git push`；严禁改动或误提交 `AGENTS.md` 及用户未提交本地文档。

---

## 1. 本机运行时环境速查（避坑前置）

在非登录子 Shell 中，系统默认 `PATH` **不包含**仓库内置 Node 与 `~/.local/bin`，执行命令前先注入 PATH：

```bash
export REPO="/Users/yp/Desktop/tools/Novel Harness"
export PATH="${REPO}/.runtime/node/bin:${HOME}/.local/bin:${PATH}"
cd "${REPO}"
```

| 运行时 | 本机路径（自动探测，无需手填） | 协议形态 | 常用模型名 / 备注 |
| --- | --- | --- | --- |
| **Node / npm** | `${REPO}/.runtime/node/bin/node` | 内置 Node 24 | 必须放 `PATH` 最前，否则 `npm`/`node` 会报 `command not found` |
| **Google Antigravity** (`antigravity_local`) | `/Users/yp/.local/bin/agy` (`v1.5.21`) | `agy --input-format stream-json --output-format stream-json --disable-slash-commands --sandbox --settings '{"toolPermission":"strict","agentMode":""}'` | 无感复用钥匙串订阅；`agy models` 查实时清单。主力：`gemini-4-neon`（可配 `reasoningEffort`：`low`/`medium`/`high`/`xhigh`）、高速：`gemini-4-carbon` / `gemini-4-hydrogen`、Claude：`claude-opus-5-5` / `claude-sonnet-5-5`。<br>**避坑**：严禁填 `pro`/`flash`（`agy` 不识别）；带 `-high`/`-low` 后缀的模型名（如 `gemini-4-neon-high`）会自动省略 `--effort` 防止冲突。 |
| **OpenAI Codex** (`codex_cli`) | `/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex` | 默认 `app_server`（`codex app-server --stdio`，逐字真流式）；可选 `cli`（`codex exec --json`） | 复用 `~/.codex/auth.json`；`defaultModel: "codex-default"` 自动回传真实模型（如 `gpt-6.2-sol`）与 `cachedInputTokens`。 |
| **DeepSeek Harness** (`dsh_sdk`) | 查 `binaryPath` / `DSH_BIN` / `PATH` | `@deepseek-ai/dsh-sdk-client` stdio JSON-RPC | 本机未装全局 `dsh` 时毫秒级快失败（不再盲目 `npx -y` 卡死）。 |

---

## 2. 分层测试矩阵（按需选用）

### L0：构建 + 类型检查 + 全量离线回归（约 6 秒，零模型消耗）

每次改完代码必跑：

```bash
export PATH="/Users/yp/Desktop/tools/Novel Harness/.runtime/node/bin:$PATH"
cd "/Users/yp/Desktop/tools/Novel Harness"

npm run build
npm --workspace apps/web exec tsc -- --noEmit
NOVEL_HARNESS_REFERENCE_ONLINE=0 npm test
```

- **单跑本机引擎专项套件**：
  ```bash
  NOVEL_HARNESS_REFERENCE_ONLINE=0 npx vitest run tests/l1-v37-local-agent-runtimes.test.ts
  ```
- **若运行在禁环回端口的沙箱中**（如 Codex 只读网络沙箱）：排除 3 套监听本机端口的 L2 套件，结束后再由宿主机补跑全量：
  ```bash
  NOVEL_HARNESS_REFERENCE_ONLINE=0 npx vitest run \
    --exclude tests/l1-v3-api-hardening.test.ts \
    --exclude tests/l2-v3-server-api.test.ts \
    --exclude tests/l2-v3-launcher.test.ts
  ```

---

### L1：隔离真机 HTTP + SSE 全链路自测（无需用户点界面）

直接启动内存库隔离服务端（端口 `3525`），用 Node 脚本走完 **探测 → 配置路由 → 测连 → 采风 → 建书 → 第 1 章真流式 SSE → 后台 `AsyncScribe` 落库 → 优雅关闭**。

#### 2.1 三套常用路由配置模板（用于 `PUT /api/runtime/config`）

> **关键开关**：单章功能验证务必设 `"lookAheadEnabled": false`，避免第 1 章刚写完后台就静默起第 2 章预拍、拉长测试时间或抢占配额。

- **模板 A：纯 Antigravity (`gemini-4-neon`)**
  ```json
  {
    "lookAheadEnabled": false,
    "activeMode": "antigravity_local",
    "providers": [
      {
        "id": "antigravity_local",
        "name": "Google Antigravity 本机订阅引擎",
        "type": "antigravity_local",
        "defaultModel": "gemini-4-neon",
        "reasoningEffort": "medium",
        "runtimeMode": "cli",
        "enabled": true
      }
    ]
  }
  ```
  *(配合 `POST /api/runtime/switch-provider` `{ "providerId": "antigravity_local", "model": "gemini-4-neon" }` 切齐全部岗位)*

- **模板 B：纯 OpenAI Codex (`app_server` 真流式)**
  ```json
  {
    "lookAheadEnabled": false,
    "activeMode": "codex_cli",
    "providers": [
      {
        "id": "codex_cli",
        "name": "OpenAI Codex 本机订阅引擎",
        "type": "codex_cli",
        "defaultModel": "codex-default",
        "reasoningEffort": "low",
        "runtimeMode": "app_server",
        "enabled": true
      }
    ]
  }
  ```
  *(配合 `POST /api/runtime/switch-provider` `{ "providerId": "codex_cli" }`)*

- **模板 C：推荐跨后端混搭（主笔 Antigravity 文笔 + 采风/记账高速分流）**
  ```json
  {
    "lookAheadEnabled": false,
    "activeMode": "antigravity_local",
    "providers": [
      {
        "id": "antigravity_local",
        "name": "Google Antigravity 本机订阅引擎",
        "type": "antigravity_local",
        "defaultModel": "gemini-4-neon",
        "reasoningEffort": "medium",
        "runtimeMode": "cli",
        "enabled": true
      },
      {
        "id": "codex_cli",
        "name": "OpenAI Codex 本机订阅引擎",
        "type": "codex_cli",
        "defaultModel": "codex-default",
        "reasoningEffort": "low",
        "runtimeMode": "app_server",
        "enabled": true
      }
    ],
    "roleRoutes": {
      "prose_renderer": { "role": "prose_renderer", "providerId": "antigravity_local", "model": "gemini-4-neon", "temperature": 0.9, "enablePrefixCache": true },
      "empathy_intake": { "role": "empathy_intake", "providerId": "antigravity_local", "model": "gemini-4-carbon", "temperature": 0.75, "enablePrefixCache": true },
      "async_scribe": { "role": "async_scribe", "providerId": "codex_cli", "model": "codex-default", "temperature": 0.2, "enablePrefixCache": true },
      "adaptive_dispatcher": { "role": "adaptive_dispatcher", "providerId": "codex_cli", "model": "codex-default", "temperature": 0.4, "enablePrefixCache": true },
      "actor_sandbox": { "role": "actor_sandbox", "providerId": "antigravity_local", "model": "gemini-4-carbon", "temperature": 0.85, "enablePrefixCache": true }
    }
  }
  ```

#### 2.2 一键自主 E2E 脚本模板（支持切换 `antigravity_local` / `codex_cli`）

将 `TARGET_PROVIDER` 设为 `antigravity_local` 或 `codex_cli` 即可直接执行（需先完成 `npm run build`）：

```bash
export PATH="/Users/yp/Desktop/tools/Novel Harness/.runtime/node/bin:$PATH"
cd "/Users/yp/Desktop/tools/Novel Harness"

TARGET_PROVIDER=antigravity_local TARGET_MODEL=gemini-4-neon TEST_PORT=3525 \
node --input-type=module -e '
import { spawn } from "node:child_process";

const PORT = Number(process.env.TEST_PORT || 3525);
const PROVIDER = process.env.TARGET_PROVIDER || "antigravity_local";
const MODEL = process.env.TARGET_MODEL || (PROVIDER === "codex_cli" ? "codex-default" : "gemini-4-neon");
const BASE = `http://127.0.0.1:${PORT}`;

const srv = spawn(process.execPath, ["apps/server/dist/index.js"], {
  cwd: process.cwd(),
  env: {
    ...process.env,
    PORT: String(PORT),
    NOVEL_HARNESS_DB: ":memory:",
    NOVEL_HARNESS_REFERENCE_ONLINE: process.env.ONLINE_REF || "0",
  },
  stdio: ["ignore", "pipe", "pipe"],
});
srv.stderr.on("data", (d) => process.stderr.write("[srv:err] " + d.toString()));

const reqJson = async (method, p, body) => {
  const r = await fetch(`${BASE}${p}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await r.json();
  if (!r.ok) throw new Error(`${method} ${p} -> ${r.status}: ${JSON.stringify(data)}`);
  return data;
};

try {
  // 1. Wait for isolated server health
  for (let i = 0; i < 50; i++) {
    try { const h = await reqJson("GET", "/api/health"); if (h.ok) break; } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }

  // 2. Detect local runtimes
  const { runtimes } = await reqJson("GET", "/api/runtime/local-runtimes");
  const target = runtimes.find((r) => r.providerId === PROVIDER);
  console.log("DETECTED:", target);
  if (!target?.ready) throw new Error(`Runtime ${PROVIDER} is not ready: ${target?.summary}`);

  // 3. Configure & switch provider
  await reqJson("PUT", "/api/runtime/config", {
    lookAheadEnabled: false,
    providers: [{
      id: PROVIDER,
      name: PROVIDER,
      type: PROVIDER,
      defaultModel: MODEL,
      reasoningEffort: PROVIDER === "codex_cli" ? "low" : "medium",
      runtimeMode: PROVIDER === "codex_cli" ? "app_server" : "cli",
      enabled: true,
    }],
  });
  await reqJson("POST", "/api/runtime/switch-provider", { providerId: PROVIDER, model: MODEL });

  // 4. Connectivity probe
  const probe = await reqJson("POST", "/api/runtime/test-provider", { providerId: PROVIDER });
  console.log("PROBE:", probe);
  if (!probe.ok) throw new Error("Probe failed: " + probe.message);

  // 5. Formal Empathy Intake -> Commit
  const started = await reqJson("POST", "/api/intake/start", {
    query: "青崖剑阁 断剑重铸 师姐嘴硬护短",
    flowMode: "formal",
  });
  const committed = await reqJson("POST", "/api/intake/commit", {
    sessionId: started.session.id,
    skipAll: true,
  });
  const projectId = committed.project.id;
  const ws0 = await reqJson("GET", `/api/projects/${projectId}/workspace`);
  console.log("BOOK:", { projectId, title: committed.project.title, vibe: ws0.workspace?.vibeProfile?.preset });

  // 6. Chapter 1 True SSE Streaming
  const sseRes = await fetch(`${BASE}/api/projects/${projectId}/chapters/stream?mode=root`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
    body: JSON.stringify({ mode: "root" }),
  });
  if (!sseRes.ok || !sseRes.body) throw new Error(`SSE failed: ${sseRes.status}`);

  const reader = sseRes.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buf = "", tokenEvents = 0, donePayload = null;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const frames = buf.split("\n\n");
    buf = frames.pop() ?? "";
    for (const frame of frames) {
      let ev = "message", dataLine = "";
      for (const line of frame.split("\n")) {
        if (line.startsWith("event:")) ev = line.slice(6).trim();
        else if (line.startsWith("data:")) dataLine += line.slice(5).trim();
      }
      if (!dataLine) continue;
      const obj = JSON.parse(dataLine);
      if (ev === "token" && typeof obj.chunk === "string") tokenEvents++;
      else if (ev === "done") donePayload = obj;
      else if (ev === "error") throw new Error("SSE error: " + JSON.stringify(obj));
    }
  }
  console.log("CH1:", {
    title: donePayload?.chapter?.title,
    words: donePayload?.chapter?.wordCount,
    tokenEvents,
    telemetry: donePayload?.chapter?.telemetry?.steps?.[0],
  });

  // 7. Poll until background AsyncScribe completes
  let detail = null;
  for (let i = 0; i < 90; i++) {
    detail = await reqJson("GET", `/api/projects/${projectId}?mode=root`);
    const st = detail.chapters?.[0]?.scribeState?.status;
    if (st === "completed" && (detail.activeSnapshot?.workspace?.recentSummaries?.length ?? 0) >= 1) break;
    if (st === "failed_retryable") throw new Error("Scribe failed: " + JSON.stringify(detail.chapters[0].scribeState));
    await new Promise((r) => setTimeout(r, 1000));
  }
  console.log("SCRIBE:", {
    state: detail.chapters[0].scribeState,
    summaries: detail.activeSnapshot.workspace.recentSummaries.length,
    codex: detail.activeSnapshot.workspace.codex.length,
  });
  console.log("PASS");
} finally {
  srv.kill("SIGTERM");
  await new Promise((r) => setTimeout(r, 400));
  if (srv.exitCode === null) srv.kill("SIGKILL");
}
'
```

---

### L2：多章连跑 & 跨模型质量采样（A/B 盲测）

需要跑 3 章正文对比 Antigravity (`gemini-4-neon`) vs Codex (`gpt-6.2-sol`) 或验证 V3.7 写作质量调优时：

1. 将 `NOVEL_HARNESS_DB` 设为临时路径（如 `/tmp/nh-ab-antigravity.db`），启动隔离端口 `3526`；
2. 若要测试真实 Wikipedia/Wikidata 书目采风，设 `NOVEL_HARNESS_REFERENCE_ONLINE=1`（离线回归则设 `0`）；
3. 循环调用 `POST /api/projects/${projectId}/chapters/stream?mode=root` 3 次，**每章 `done` 后务必等该章 `scribeState.status === "completed"` 再生成下一章**（确保 `recentSummaries`、`codex`、`lastReferenceTrace` 与早停滞纠偏链完整生效）；
4. 跑完后导出全文与完整手稿诊断，写入 `/tmp` 或对话 `scratch/` 目录审阅：
   - 全文导出：`GET /api/projects/${projectId}/export.txt`
   - 手稿与参考追踪：`GET /api/projects/${projectId}/workspace`（重点检查 `vibeProfile`、`creativeBrief`、`lastReferenceTrace`、`recentSummaries[].keyQuotes`、`codex`）
   - 完整章节遥测：`GET /api/projects/${projectId}?mode=root`

---

### L3：前端 UI 自动化视觉与交互验收（免用户手动打开）

当改动涉及前端页面、弹窗布局、SSE 打字机体验或控制台交互时：

1. 先按隔离方式后台启动服务端（严禁打开宿主浏览器）：
   ```bash
   export PATH="/Users/yp/Desktop/tools/Novel Harness/.runtime/node/bin:$PATH"
   cd "/Users/yp/Desktop/tools/Novel Harness"
   PORT=3525 NOVEL_HARNESS_DB=:memory: NOVEL_HARNESS_NO_OPEN=1 node apps/server/dist/index.js
   ```
2. 委派内置 `browser` subagent 访问 `http://127.0.0.1:3525`，按具体验收清单操作（例如：打开侧边栏 → 点「模型接入」→ 验证 Antigravity / Codex 状态徽章为「已就绪」→ 点「测连」→ 验证高级模式「Profile 与路由」混搭保存与刷新持久化 → 截图留证）。
3. 验收完毕后立即用 `manage_task`（`kill`）停止隔离服务端进程，确认无残留后台进程。

---

## 3. 核心 API 速查表

| 端点 | 方法 | 用途与注意点 |
| --- | --- | --- |
| `/api/health` | `GET` | 探活；返回 `dbPath`、`buildFingerprint`、`activeMode` |
| `/api/runtime/local-runtimes` | `GET` | 探测所有本机订阅引擎（可选 `?providerId=antigravity_local`） |
| `/api/runtime/config` | `GET` / `PUT` | 读取/更新配置（变更路由或本机引擎参数会自动作废 LookAhead 预拍） |
| `/api/runtime/switch-provider` | `POST` | 一键将全部岗位切到指定 `{ providerId, model? }` |
| `/api/runtime/test-provider` | `POST` | 对指定 `{ providerId }` 跑 20s 超时的轻量 `OK` 探活 |
| `/api/intake/start` | `POST` | 开始共情采风 `{ query, userExcerpt?, flowMode: "formal" }` |
| `/api/intake/turn` | `POST` | 提交采风单轮回答 `{ sessionId, choice }` |
| `/api/intake/commit` | `POST` | 定稿建书 `{ sessionId, skipAll? }`（**默认返回 `reader` 视图，不含 `workspace`**） |
| `/api/projects/:id?mode=root` | `GET` | 获取项目完整详情、章节、遥测与 `activeSnapshot.workspace` |
| `/api/projects/:id/workspace` | `GET` / `PUT` | 读写作者手记（`PUT` 支持 `baseRevision` 乐观锁，冲突返回 `409 REVISION_CONFLICT`） |
| `/api/projects/:id/chapters/stream?mode=root` | `POST` | SSE 真流式生成下一章（事件：`token` / `done` / `error`；冷路径异步执行） |
| `/api/projects/:id/chapters/:chapterId/retry-scribe` | `POST` | 手动补跑失败的后台 `AsyncScribe` |
| `/api/projects/:id/export.txt` | `GET` | 导出当前分支全本 `.txt` |

---

## 4. 常见坑与排查速查

| 现象 | 原因 | 正确处理方式 |
| --- | --- | --- |
| `node` / `npm` 报 `command not found` | 子 Shell 未加载仓库 `.runtime/node/bin` | 命令开头加 `export PATH="/Users/yp/Desktop/tools/Novel Harness/.runtime/node/bin:$PATH"` |
| SSE `done` 返回后 `recentSummaries` 为空 | `/chapters/stream` 默认 `awaitColdPath: false`，`AsyncScribe` 在 `done` 后异步执行（15–60s） | 轮询 `GET /api/projects/:id?mode=root` 直到 `chapters[i].scribeState.status === "completed"` |
| `commit` 返回的 `detail.activeSnapshot.workspace` 为 `undefined` | Reader Mode 物理剥离设计 | 改调 `GET /api/projects/:id/workspace` 或 `GET /api/projects/:id?mode=root` |
| 测试第 1 章结束后服务端迟迟不退出或又起一轮模型调用 | 默认开启了 `lookAheadEnabled: true` 后台预拍第 2 章 | 测试初始化配置时显式设 `"lookAheadEnabled": false` |
| `agy` 报 `model pro is not recognized` | `agy` CLI 要求真实模型 slug | 跑 `~/.local/bin/agy models` 查看清单，使用 `antigravity-default`、`gemini-4-neon`、`gemini-4-carbon` 等 |
| 修改后端代码后隔离服务行为没变 | 直接运行了未重建的 `apps/server/dist/index.js` | 先执行 `npm run build` 再启动隔离服务（可核对 `/api/health` 的 `buildFingerprint`） |
| 端口 `3525` 被上次中断的测试占用 | 上轮异常未触发 `finally` 清理 | 先 `lsof -i :3525` 仅清理自己拉起的测试 PID（绝不动 `3480`），或换 `3526` |
