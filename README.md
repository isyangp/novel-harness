# StoryCrew（私享剧场）× Novel Harness

私享剧场是一款在本机运行的原创连载小说工具。v3 从灵感和采风开书，支持流式阅读、后台预拍、读者纸条和章节分支。前端使用 React 和 Vite，服务端通过 Node HTTP 提供 API 和 SSE，创作流程由 Cordis 插件内核编排，书库保存在 SQLite 中。

## 日常使用

在主项目 `Novel Harness` 中双击 [启动私享剧场.command](启动私享剧场.command)，打开 [正式书房 · 3480](http://127.0.0.1:3480/)。启动器优先使用项目里的便携 Node.js，检查构建是否过期，并在需要时重新构建。正式书库位于 `data/novel-harness.db`。

首次使用可以直接用离线替身引擎试开一本书，无需 API Key。在左上角打开书房侧边栏，进入「模型接入」可配置 DeepSeek、OpenAI、Gemini 或兼容端点。标题旁的圆形问号可查看填写示例。打开侧边栏中的「高级模式」后，可进入「引擎高级设置」。

## 对比与验收

这两个实例曾用于 V3 并排验收，验收后服务和目录已清理。需要再次对照时，可按下文从 Git 重建。

| 实例 | 本机目录 | 代码版本 |
| --- | --- | --- |
| [旧版对照 · 3502](http://127.0.0.1:3502/) | `../Novel Harness V3 7745612` | 本轮改动前的 `7745612` |
| [当前测试 · 3503](http://127.0.0.1:3503/) | `../Novel Harness V3 Current Test` | 当前 V3 基线 `8ec18f5`，加上已验收的 UI 修复 `fabee19` |

并排运行时，两个实例各自使用目录下的 `data/novel-harness.db`。`3502` 用于旧版对照，`3503` 用于当前版本验收。验收结束后，可先保存想保留的测试数据，停止对应实例，再清理它的目录。

## 版本与书库恢复

- 每笔 Git 提交都记录一次文件快照。主项目的 `.git` 保存这些版本，因此从 `7745612` 或 `fabee19` 可重新导出对应源码并构建。两个对比目录是从代码派生的运行副本。需要防止磁盘或主项目目录丢失时，可把含 `.git` 的仓库备份到另一处。
- 正式书库和测试书库都由 SQLite 单独保存。[.gitignore](.gitignore) 将书库、运行时和构建产物排除在版本管理之外。如果只想保留正文，可在书架或阅读器导出 TXT。要保留章节分支及模型设置，可用 SQLite 的 `.backup` 将书库保存到对应实例目录之外。
- 需要重建对比实例时，在主项目用 `git archive` 将选定提交导出到新目录。准备 Node.js 24 和 npm 后，在新目录运行 `npm ci`、`npm run build`，再用独立端口和书库启动。下面是旧版的示例，适用于 `3502` 空闲时。

```bash
mkdir '../Novel Harness V3 Old Rebuild' &&
  git archive 7745612 | tar -xf - -C '../Novel Harness V3 Old Rebuild' &&
  cd '../Novel Harness V3 Old Rebuild' &&
  npm ci && npm run build &&
  PORT=3502 NOVEL_HARNESS_DB="$PWD/data/novel-harness.db" npm start
```

## 开发与交接

开始迭代前请阅读 [版本迭代注意事项](AGENTS.md)，里面记录了基线、隔离试用、书库备份和回退流程。

了解当前实现和未完成项可读 [V3 交接](docs/HANDOFF_V3_CURRENT.md)，设计背景见 [V3 蓝图](docs/NOVEL_HARNESS_V3_BLUEPRINT.md)、[产品需求](docs/PRD.md)和[架构设计](docs/RFC_ARCHITECTURE.md)。

```bash
export PATH="$PWD/.runtime/node/bin:$PATH"
npm run build
NOVEL_HARNESS_REFERENCE_ONLINE=0 npm test
npm run eval
```
