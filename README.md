# PixelForge Studio — Gemini AI 全品类 2D/HD-2D 游戏美术工坊

基于 **Google Gemini Interactions API**（`@google/genai`）打造的全栈 TypeScript 游戏美术工坊：一条命令启动，零 Docker / Redis / Python 外部服务依赖，内置 `ffmpeg-static`（无需另装 FFmpeg），在统一三栏工作台中覆盖 **风格实验室 → 体模装备 → 人物 → 动作 → 场景 → 道具 → UI → 整包** 全品类 2D/HD-2D 美术生产与引擎一键导出。

---

## 8 大工坊与统一三栏工作台

全站所有工坊共享同一套 **三栏工作台**（左侧资产列表或双层目录树、中间当前步骤画布/预览、右侧「参数 / 后期 / 版本 / 导出」检视器）、顶部带前置门控的步骤条（`StepRail`）与底部后台任务托盘（`TaskTray`，实时查看进度、取消、重试与成本汇总）：

| 工坊 | 流水线步骤 | 核心能力 |
| :--- | :--- | :--- |
| **风格实验室** | 起点 → 打磨（可选）→ 试样 → 锁定 → 立项样张（可选） | 有参考图（最多 10 张反推 8 维度开放标签与锁定增量反推）及无图一句话发散 4 个候选方向；还原打磨（分品类固定测试题 + CSD 离线打分 + 可配目标分/轮数/预算含无上限的全自动连跑）与微变体探索（👍/👎 调口味）；7 槽全品类样板图、父子差量继承与防抄体检；立项样张（全员剪影盲测、16:9 游戏效果图、主视觉 KV、多方向比稿与 Markdown 美术规范导出） |
| **体模装备** | 素体 → 装备件 → 合成 | 生成标准比例素体、拆件服饰与武器（同步产出透明装备图标）、多件融合穿戴后直达人物工坊 |
| **人物工坊** | 设定 → 立绘（可选）→ 定妆 | 角色设定与 AI 设定集扩写、全身/半身/表情立绘（像素风支持同步走高清立绘双路线）、定妆正视图与局部遮罩修改；立绘与定妆支持双向角色身份参考 |
| **动作工坊** | 8 向锚点 → 动作生成 → 精修校准（可选）→ 试玩导出 | 左侧「人物 ▸ 动作」双层目录树分角色管理动作；5 向镜像 / 完整 8 向锚点、帧序列与视频动捕、标尺定标 / 单帧像素修补 / 视频裁剪、WASD 试玩与全格式导出 |
| **场景工坊** | 定调 → 分层 → 试跑 | 场景定调图与无缝地砖 / 自动砖、多图层原生拆解与单层重光照、角色实景试跑与物件提取 |
| **道具工坊** | 创作与变体 → 剪影与实景 → 图集与导出 | 地图掉落物与背包 / 技能图标、交互状态变体、Retina 实寸与背包剪影盲测、多尺寸图集导出 |
| **UI 工坊** | 生成 → 预览 → 导出 | 透明光栅 PNG 与原生 `svg_layering` 矢量分层双输出、可视化 9-Slice 九宫格标定、实景 HUD 叠层预览 |
| **整包工坊** | 体检 → 调色 → 导出 | 跨品类画风巡检、2K/4K/8K AI 超分、全品类同屏实时 LUT 调色、整包 ZIP 与本地引擎工程目录直同步 |

---

## 核心技术与架构

| 模块 | 使用模型 / 技术 | 作用 |
| :--- | :--- | :--- |
| **文本导演与视觉质检** | 支持 `gemini-4-hydrogen` / `gemini-4-neon` / `gemini-4-argon` / `gemini-3.5-flash-lite` | 扩写结构化角色设定、反推风格包、规划场景互斥拆层清单、自动标尺定标与跨品类画风体检 |
| **全品类生图与超分** | `gemini-nano-banana-3`（支持 `1K / 2K / 4K` 生成与 `2K / 4K / 8K` 超分；思考深度 `minimal / medium / high`） | 支持原生透明底、无缝不透明地砖、多图角色锚定、多图层拆解、矢量分层（`svg_layering`）与高倍率无损超分 |
| **视频动作实验室** | `gemini-omni-1.2-flash`（支持 `360p / 720p / 1080p`） | 结合无材质 3D 骨架参考模板生成首尾循环动作视频，同时支持拖入外部视频本地抽帧 |
| **真像素与高清后处理** | 零 DOM 共享核心算法（[shared/pixelCore.ts](shared/pixelCore.ts)）+ 内置 `ffmpeg-static` | 外围去背、溢色净化、像素网格量化与高清平滑缩放、跨方向核心身高与脚底锁稳、统一调色板与描边；内置 `ffmpeg-static` 异步完成参考视频编码、无损 WebP 压缩与视频抽帧，无需另装 FFmpeg |
| **本地画风相似度打分（可选）** | `onnxruntime-node` + CSD ViT-L/14 ONNX 模型（[yuxi-liu-wired/CSD](https://huggingface.co/yuxi-liu-wired/CSD)，约 582 MB，首次使用懒下载至 `.cache/models/`） | 离线 \$0 计算生成图与同品类参考图的视觉画风相似度（0–100 分与轮次趋势），辅助风格实验室打磨与试样验收；可在设置面板随时开关 |

### 工程架构要点

- **React Router v7 URL 路由**：游戏项目、工坊、资产与步骤均直接映射到 URL（例如 `/g/<gameId>/motion/<assetId>/actions`），支持深链接直达与浏览器前进后退；锁定步骤自动跳转到首个可用步骤。
- **控制面与数据面分离**：轻量 JSON 读写与任务编排走 **tRPC v11 + React Query**；大文件上传走 Express 二进制端点（`/api/uploads`），版本产物读取走不可变静态资源 URL（`/api/assets/...`），后台任务状态经浏览器原生 **SSE**（`/api/jobs/stream`）实时推送。
- **服务端后台任务引擎与全进程调度**：所有 AI 生成任务持久化在作用域目录内，刷新页面不丢失；具备层级路径互斥锁、后台交互远程取消、按 `interactionId` 的 \$0 断点续传与失败子项精准重试。全进程分道调度器统一限制图像（3 路）、视频（3 路）、文本（6 路）并发，遇 429 限流自动单道熔断 60 秒。
- **统一版本库与资产血缘**：全品类资产统一采用指针式版本库（`versionStore`），切换或恢复历史版本无损不丢文件；每个版本独立保存真实底色 `chromaSource` 供后期精确去背，并通过通用 `lineage` 血缘保护防止误删被下游引用的资产。
- **纯浏览器免 Key 演示模式**：独立挂载在 `/demo/character/*` 与 `/demo/motion/*` 路由，与服务端模式共用同一套人物/动作工作台与后处理/导出管线，不依赖后端写盘或 API Key。

---

## 快速启动

```bash
# 1. 安装依赖（自动包含内置 ffmpeg-static，无需另装 FFmpeg）
npm install

# 2. 启动全栈开发服务（前端 Vite :5173 + 后端 Express :3001）
npm run dev
```

打开浏览器访问 **http://localhost:5173**：

- **免 Key 演示模式（`/demo/character/*`、`/demo/motion/*`）**：未配置 API Key 时自动进入，内置多套 8 方向像素与高清演示角色，可离线体验人物定妆与动作工坊（8 向、动作、精修校准：标尺定标 / 单帧像素画笔 / 视频裁剪、WASD 8 方位试玩及 Godot / Unity / GIF / ZIP 导出）。
- **Gemini 实时模式**：在左下角设置面板填入 `GEMINI_API_KEY`（仅保存至本地 `.env.local`，不提交到 Git），如需代理可自动检测 macOS 系统代理或手动配置出口；创建或选定风格包并新建游戏项目后，即可启用全部 8 大工坊。

---

## Google AI Ultra 会员额度与参考单价

1. 用开通 **Google AI Ultra** 的同一 Google 账号登录 [Google AI Studio](https://aistudio.google.com/)。
2. 在控制台领取每月赠送的 **Google Cloud / Gemini API 额度**（优先抵扣付费 API 账单）。
3. 点击 **Get API key** 生成密钥，填入本工坊设置面板即可。
4. **常用调用参考单价**（任务托盘实时按调用统计）：
   - `gemini-nano-banana-3` 图像：`1K` ≈ \$0.034 / 张、`2K` ≈ \$0.050 / 张、`4K` ≈ \$0.113 / 张、`8K` 超分 ≈ \$0.269 / 张
   - `gemini-omni-1.2-flash` 视频（3 秒）：`360p` ≈ \$0.07 / 段、`720p` ≈ \$0.21 / 段、`1080p` ≈ \$0.31 / 段
   - 文本导演与视觉质检：≈ \$0.001 / 次

---

## 导出格式与引擎对接

- **角色资产**：8 行透明精灵总表 `.png`（固定行序 `S / SW / W / NW / N / NE / E / SE`）、逐方向独立 PNG 帧与透明 GIF、Godot 4 `SpriteFrames` `.tres`、Unity / Phaser / PixiJS TexturePacker Atlas `.json`、完整角色 `.zip`。
- **场景 / 道具 / UI / 体模**：透明分层 PNG、无缝地砖与自动砖、多尺寸道具图标图集、9-Slice 九宫格边框与矢量 `.svg`、Spine JSON / Godot `Node2D` `.tscn` 换装挂点骨架。
- **整包联动导出**：一键导出全品类游戏资源 `.zip`（附 `17³ .cube` 3D LUT、Godot `.gdshader` / Unity URP 调色配置与引擎清单），并支持直接同步到本地游戏工程目录。

---

## 常用脚本

```bash
npm run dev        # 同时启动前端（:5173）与后端（:3001）热更新服务
npm run build      # 全量前后端 TypeScript 类型检查 + 生产构建
npm run start      # 启动后端服务（存在 dist/ 时同时托管生产前端）
npm test           # 运行核心像素引擎、流水线、任务引擎与版本库单元测试
npm run qa:visual  # 运行浏览器端零报错视觉巡检脚本
```

---

## 致谢与第三方模型许可

- **CSD（Contrastive Style Descriptor）画风相似度模型**：风格实验室可选的本地画风相似度评分采用 [Somepalli 等人提出的 CSD](https://arxiv.org/abs/2404.01292)（ViT-L/14，[CC-BY-4.0](https://creativecommons.org/licenses/by/4.0/)）及其 ONNX 导出权重 [yuxi-liu-wired/CSD](https://huggingface.co/yuxi-liu-wired/CSD)（MIT 许可），权重按需下载至本地 `.cache/models/csd_clip_model.onnx`（不纳入本仓库）。
