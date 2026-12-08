# PixelForge Studio — Gemini AI 像素角色与 8 方位行走动画工坊

基于最新 **Google Gemini Interactions API**（`@google/genai` ≥ 3.5.0）打造的全栈 TypeScript 像素美术工坊：一条命令启动，零 Redis / Docker / FFmpeg / U2Net 依赖，端到端完成 **角色设定 → 正面定妆 → 8 方位转向 → 8 方位行走动画 → 真像素后处理 → WASD 沙盒试玩 → 游戏引擎一键导出**。

---

## 核心技术整合（2026 最新模型栈）

| 模块 | 使用模型 / 技术 | 作用 |
| :--- | :--- | :--- |
| **设定导演 & 视觉质检** | `gemini-4-hydrogen`（可切换 `gemini-4-neon` / `gemini-4-argon`） | 将中文描述/参考图扩写为结构化 `Character Bible`（锁定配色、正侧背装扮、自动挑选高对比色度键背景），并支持对 8 方位总表自动视觉质检打分 |
| **角色定妆 & 序列帧生成** | `gemini-nano-banana-2.1`（可切换 `gemini-3-pro-image` / `gemini-3.1-flash-lite-image`） | 利用多图参考一致性和原生 `4:1` / `8:1` / `3:2` 宽幅比例，结合服务端渲染的**方位姿态蓝图 & 步态骨架模板**生成 8 方位转向与并行行走条带；支持 `previous_interaction_id` 多轮对话局部微调 |
| **视频动作实验室** | `gemini-omni-1.2-flash` | 首尾同帧无缝循环动作视频生成（3s–10s，360p/720p/1080p），并在浏览器端免 FFmpeg 直接抽帧送入像素引擎；同时支持拖入 **Google Flow** 外部视频 |
| **真像素后处理引擎** | 纯 TypeScript 确定性算法（`src/lib/pixelCore.ts`） | 外围 BFS Flood-Fill 去背（不伤内部同色像素）→ 溢色净化（Despill）→ 逻辑像素网格重采样（32/48/64px）→ 跨帧统一身高与脚底中点对齐 → 全 8 方向统一调色板锁定 → 可选 1px 描边 |

---

## 快速启动

```bash
# 1. 安装依赖
npm install

# 2. 启动全栈开发服务（前端 Vite :5173 + 后端 Express :3001）
npm run dev
```

打开浏览器访问 **http://localhost:5173** ：
- **免 Key 演示模式**：默认已预载 3 套 8 方向像素演示角色（苍穹游侠骑士 / 霓虹赛博浪人 / 星辉秘术师），无需配置 API Key 即可立刻体验全套像素后处理滑块、单帧像素画笔修补、WASD 8 方位试玩沙盒及 Godot/Unity/GIF/ZIP 导出。
- **Gemini 实时模式**：点击右上角 **「配置 API Key」**，粘贴你的 `GEMINI_API_KEY`（保存至本地 `.env.local`，不会提交到 Git）并切换为「Gemini 实时」。

---

## Google AI Ultra 会员额度接入指南

1. 用开通 **Google AI Ultra** 的同一 Google 账号登录 [Google AI Studio](https://aistudio.google.com/)。
2. 在左侧菜单领取每月赠送的 **Google Cloud / Gemini API 额度**（Ultra 5x 为 \$40/月，Ultra 20x 为 \$100/月，优先抵扣付费 API 账单）。
3. 点击 **Get API key** 生成密钥填入本工坊设置面板即可。
4. **单角色参考成本**（`gemini-nano-banana-2.1` 5 方向 + 镜像模式）：
   - 正面定妆 `1K` ≈ \$0.034
   - 转向锚点表 `4:1 (2K)` ≈ \$0.050
   - 5 个主方向行走条带 `4:1 (1K)` × 5 ≈ \$0.168
   - **合计约 \$0.25 / 完整 8 方向动画角色**（\$40 月度额度可制作约 150+ 套角色）。

---

## 导出格式支持

- **完整资产包 `.zip`**：一键打包下列全部文件 + 8 个方向独立 PNG 帧 + 8 个方向透明 GIF
- **透明精灵总表 `.png`**：无损 RGBA 8 行（`S / SW / W / NW / N / NE / E / SE`）× N 帧
- **Godot 4 `.tres`**：标准 `SpriteFrames` 资源，内置 `walk_s`..`walk_se` 与 `idle_s`..`idle_se` 动画，拖入 Godot 即可直接挂给 `AnimatedSprite2D`
- **Unity / Phaser / PixiJS `.json`**：标准 TexturePacker Atlas 坐标与动画索引

---

## 常用脚本

```bash
npm run dev      # 同时启动前端与后端热更新服务
npm run build    # 全量前后端 TypeScript 类型检查 + 生产构建
npm test         # 运行核心像素引擎、模板生成与导出器单元测试
```
