# StoryCrew · 私享剧场

在本机开一本原创连载。从一段灵感出发，回答几道关于人物、节奏或氛围的采风题，再翻开第一章。阅读时可以递纸条影响后续走向，也可以从已有章节分出一条新线。

## 功能演示

在独立空书库中使用离线替身引擎实录。从「雨夜旧药铺」开书，选择采风答案，阅读两章，再回到书架。替身引擎可用于试操作流程，接入真实模型后可创作自己的连载。

![私享剧场 V3 功能演示，从书房、采风和扉页进入阅读器，最后回到书架](docs/demo/v3-walkthrough.gif)

<details>
<summary>查看采风与阅读器静态截图</summary>

![创作采风，选中「山雨前的灯火」](docs/demo/intake.jpg)

![阅读器展示第二章「夜雨微灯」](docs/demo/reader.jpg)

</details>

## 快速开始

准备 Node.js 24 和 npm，在终端运行下面的命令，然后打开 [私享书房 · 3480](http://127.0.0.1:3480/)。

```bash
git clone https://github.com/isyangp/novel-harness.git
cd novel-harness
npm ci
npm run build
npm start
```

macOS 用户也可以在安装依赖后双击 [启动私享剧场.command](启动私享剧场.command)。启动器会检查构建是否过期，并按需重建。默认书库是项目目录下的 `data/novel-harness.db`。

### 用空书库复现演示

构建完成后，在项目根目录用另一个端口启动。打开 [演示书房 · 3510](http://127.0.0.1:3510/)，输入「雨夜旧药铺」，选择一张采风卡片，点击「够了，带着已选直接开书」，然后依次翻开第一章和下一章。回到书架可查看两章的记录并导出 TXT。

```bash
PORT=3510 NOVEL_HARNESS_DB=:memory: NOVEL_HARNESS_REFERENCE_ONLINE=0 npm start
```

这条命令使用内存书库，进程退出后演示数据会清空。默认替身引擎无需 API Key。要接入真实模型，可从书房左上角进入「模型接入」，点击标题旁的圆形问号查看 DeepSeek、OpenAI、Gemini 和兼容端点的填写示例。

## V3 功能

- **读感适配与动态采风。** 支持六类读感定调（热血破局、调皮机锋、宿命强拉扯、冷峻悬疑、烟火暗涌、文艺留白），书名、扉页引语（快节奏/调皮向可留空）与开篇戏剧势能均随题材读感自然适配；按回答继续追问，也可以带着已填答案随时开书。
- **合规语料检索与写法试音。** 支持附参考片段并查看出处；对无真实正文语料的现代原创/网文题材，在采风确认读感后零延迟匹配 8 段精选写法动作原创试音（明确标注非原著，亦可选开动态生成），并在高级模式手记中全程追踪每章实际注入的语料与字数。
- **章节流式生成和后台预拍。** 阅读器逐段显示生成进度，后台提前准备同一分支的下一章；模型切换或手记修订时按指纹自动作废旧预拍。
- **读者反馈和分支。** 纸条会进入后续创作的上下文。「如果当初」从选定章节开启另一条故事线。
- **本地书架和导出。** SQLite 保存章节、分支和阅读项目，书架支持 TXT 导出。开启高级模式后可以查看创作手记、参考注入追踪、引擎路由和插件遥测。

## 开发与状态

项目采用 TypeScript npm workspaces。`apps/web` 是 React/Vite 前端，`apps/server` 提供 HTTP 和 SSE。`packages/crew` 编排采风和续写，`packages/kernel` 处理模型路由和预拍，`packages/canon` 管理 SQLite 状态，`packages/contracts` 提供共享类型。

```bash
npm run build
NOVEL_HARNESS_REFERENCE_ONLINE=0 npm test
```

全量回归通过 **180/180**（18 套测试全绿）。

开始迭代前请阅读 [版本迭代注意事项](AGENTS.md)。设计和未完成项见 [V3 蓝图](docs/NOVEL_HARNESS_V3_BLUEPRINT.md)、[交接文档](docs/HANDOFF_V3_CURRENT.md)和[架构设计](docs/RFC_ARCHITECTURE.md)。

<details>
<summary>历史版本与本地书库恢复</summary>

| Git 提交 | 内容 |
| --- | --- |
| `7745612` | 本轮 V3 改动前的对照版 |
| `8ec18f5` | 当前 V3 的 UI 修复前基线 |
| `fabee19` | 已验收的三处 UI 修复 |
| `faf4dc7` | V3.5 稳态修复（预拍指纹失效、手记并发锁与防撕裂、自动耳语归档、紧预算拆测） |
| `f2ebeda` | V3.5 科学写作流升级（多源书目消歧检索、动态脱敏试音样带、按模型上下文预算、两阶段记账与软冷却） |
| `c7938a0` | V3.6 读感气口与戏剧势能升级（六类读感预设、去强制雅致过滤、书名/扉页适配、黄金三章推进提示、早停滞检测） |
| `d1c5e8a` | V3.6 语感上下文与可观测升级（混杂输入隐私检索修复、8 段精选写法动作试音库与采风后匹配、可选 45s 动态试音、实发语料追踪与读者物理隔离） |

旧版可以从 Git 导出到独立目录，构建后用 `3502` 端口和独立书库对照，当前测试版可用 `3503`。以下命令从仓库根目录执行，并要求 `3502` 空闲。

```bash
mkdir '../novel-harness-7745612' &&
  git archive 7745612 | tar -xf - -C '../novel-harness-7745612' &&
  cd '../novel-harness-7745612' &&
  npm ci && npm run build &&
  PORT=3502 NOVEL_HARNESS_DB="$PWD/data/novel-harness.db" npm start
```

[.gitignore](.gitignore) 将本地书库、运行时和构建产物排除在 Git 之外。要保留正文可导出 TXT，要保留分支和模型配置可用 SQLite `.backup` 另存书库。

</details>
