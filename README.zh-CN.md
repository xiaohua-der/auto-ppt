# Auto PPT Studio

[English](./README.md) | [简体中文](./README.zh-CN.md)

Auto PPT Studio 是一个本地优先的 AI PPT 生成器，可以把长文本整理成带章节感的演示大纲，逐页生成视觉图，支持参考图输入，并导出可编辑的 `.pptx`。

当前界面文案仍然以中文为主，这份仓库已经整理成更适合公开发布和本地运行的版本。

## 功能亮点

- 支持粘贴或上传 `.txt`、`.md`、`.docx`、`.pdf`
- 先生成带章节结构的 PPT 大纲，而不是简单平均拆页
- 为每页保留 `narrativeRole`、`designIntent`、`layoutLogic`、`textPlacement`
- 支持逐页生成图片，并可上传参考图辅助生成
- 支持导出 `image_only`、`editable_overlay`、`experimental_editable_rebuild` 三种 PPTX
- 本地运行，且只会在最后一个页面关闭后自动释放端口

## 一键启动

如果你是 Windows 用户，推荐直接用这个流程。

1. 先安装 Node.js 20 或更高版本。
2. 双击 [启动网站.bat](./启动网站.bat) 或 [start-local.bat](./start-local.bat)。
3. 第一次启动时，脚本会自动：
   - 从 `.env.example` 创建 `.env`
   - 如果缺少依赖就自动执行 `npm install`
   - 启动本地服务
   - 自动打开浏览器
4. 在 `.env` 里填入 `TEXT_API_KEY` 和 `OPENAI_API_KEY`，或者直接在网页顶部运行时配置里临时填写。
5. 如果你改了 `.env`，重启一次服务即可让新配置生效。

如果你想手动关闭服务，可以双击 [停止网站.bat](./停止网站.bat) 或 [stop-local.bat](./stop-local.bat)。

## 手动启动

如果你更习惯命令行，也可以这样运行：

```bash
npm install
cp .env.example .env
npm start
```

PowerShell：

```powershell
Copy-Item .env.example .env
npm start
```

默认地址：

[http://localhost:3000](http://localhost:3000)

如果 `3000` 被占用，服务会自动尝试 `3001`、`3002` 等端口。

## 典型使用流程

1. 粘贴或上传原始文档内容。
2. 设置受众、目标页数和视觉方向。
3. 生成大纲。
4. 检查并微调页面结构。
5. 按页上传可选参考图。
6. 生成或重新生成图片。
7. 导出最终 PPTX。

## API 配置

你可以在两个地方修改 API：

- `.env`：适合长期固定配置
- 网页里的运行时配置：适合临时测试不同 key、模型或 base URL

最少需要填写：

```env
TEXT_API_KEY=你的文本模型 key
OPENAI_API_KEY=你的图片模型 key
```

常用配置项：

- `TEXT_API_BASE_URL`
- `TEXT_API_MODEL`
- `OPENAI_BASE_URL`
- `OPENAI_IMAGE_MODEL`
- `OPENAI_IMAGE_SIZE`
- `OPENAI_IMAGE_RESOLUTION`
- `OPENAI_IMAGE_QUALITY`
- `OPENAI_IMAGE_COUNT`
- `IDLE_SHUTDOWN_DELAY_MS`

同时仍兼容旧变量名：

- `QWEN_API_KEY`
- `QWEN_API_BASE_URL`
- `QWEN_MODEL`

## 常用脚本

```bash
npm run check
npm run verify:parser
npm run verify:planner
```

## 当前限制

- 大纲质量仍然依赖上游文本模型是否稳定返回结构化 JSON。
- 参考图生成目前按 EvoLink 兼容链路实现，会先上传图片，再通过 `image_urls` 调图像生成接口。
- `experimental_editable_rebuild` 依赖 `pdf2slides` 的 OCR 质量。
- 当前 UI 文案仍是中文优先。

## 项目结构

```text
public/   浏览器端界面
scripts/  本地辅助脚本与验证脚本
src/      HTTP 服务与核心逻辑
DESIGN.md 默认设计系统输入
```

## License

[MIT](./LICENSE)

## 发布前检查

公开前建议再看一遍 [PUBLISHING_CHECKLIST.md](./PUBLISHING_CHECKLIST.md)。
