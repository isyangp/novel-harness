# StoryCrew（私享剧场）× Novel Harness

基于 **DeepSeek Harness (`@deepseek-ai/cordis` + `@deepseek-ai/dsh-sdk-client`)** 插件微内核构建的“横店影视城优先（Framework-First）”沉浸式定制小说软件。

* **架构路线**：方案 2 —— DeepSeek Harness 无头后台引擎 + 独立高颜值定制前端
* **文档目录**：
  * [产品需求说明书 PRD v2.0](docs/PRD.md)
  * [技术经理开发建议与注意事项](docs/GUIDANCE_FOR_TECH_LEAD.md)
  * [架构设计书 RFC-001](docs/RFC_ARCHITECTURE.md)

## 一键启动（Mac 用户无需敲代码）

直接双击项目根目录下的 **`启动私享剧场.command`**，系统会自动使用内置便携 Node.js v24 启动服务并在浏览器打开 `http://127.0.0.1:3480`。

> **零门槛体验**：首次打开内置 **「横店走位替身引擎」**，不填任何 API Key 即可体验全部核心功能（名作 DNA 解码、鱼钩盲盒墙、三版试片、纯净阅读器、后台无感预拍、片场对讲机、角色隐藏内心日记、平行宇宙倒带分叉、折叠总导演后台）。
> 想接入真实大模型或本机 DeepSeek Harness (`dsh`) 时，点击右上角 **「横店影城控制台」** 填入 DeepSeek / OpenAI 兼容 API Key 或切换 `dsh` SDK 即可一键热切换！

## 开发者常用命令

```bash
export PATH="$PWD/.runtime/node/bin:$PATH"
npm run build   # 构建全部 6 个工作区包
npm test        # 运行 L1 单元 + L2 状态分叉回归 + API 全链路测试
npm run eval    # 运行 L3 叙事与门禁评测基准
npm start       # 启动本地服务（默认 http://127.0.0.1:3480）
```
