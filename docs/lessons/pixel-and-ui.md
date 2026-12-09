# 像素后处理与前端导出

记录 `pixelCore` 算法、Canvas/视频抽帧、Godot/Atlas/GIF 导出以及 Vite + Express 前后端联调中的隐蔽踩坑。

<a id="l-004"></a>

### L-004 `package.json` 必须显式保留 `browserslist` 防止 Vite 开发态 500 白屏

根目录 `package.json` 缺少 `browserslist` 时，`@vitejs/plugin-react` 内的 Babel 编译目标解析会向上级父目录逐层查找配置，在受限或沙盒环境下读取用户主目录触发 `EPERM`，导致首页返回 200 但 `/src/main.tsx` 返回 500 白屏；保留显式 `browserslist` 字段，并在调整依赖或打包配置后用浏览器访问本地开发页回归验证。 [package.json](../../package.json)

Verified · Seen: 1× (2026-12-08)

<a id="l-005"></a>

### L-005 非正方形精灵总表 `<canvas>` 预览禁止混用固定 `width` 与 `max-h`

给 8×4 / 8×6 / 8×8 精灵总表 `<canvas>` 同时设置行内固定 `width` 与 Tailwind `max-h-*`（配 `height: auto`）时，浏览器只压低高度不按比例缩宽，导致人物被横向压扁；应先按统一缩放因子 `Math.min(maxH / h, maxW / w, maxScale)` 同时计算宽高，并在第 3 步动画工坊核对总表渲染宽高比与原始像素比一致。 [AnimationStudioStage.tsx](../../src/components/AnimationStudioStage.tsx)

Verified · Seen: 1× (2026-12-08)

<a id="l-007"></a>

### L-007 去背必须做多轮前沿紫边剥离，且内嵌孔清理需设高色差门槛保护内部宝石

暗色描边与 `#FF00FF` 洋红背景抗锯齿混合会产生深紫边缘块（如 `#6F257E`/`#870E95`），单纯靠 RGB 距离泛洪去不掉；但若直接放宽内部色偏阈值又会误挖角色胸甲内受保护的紫/粉色宝石（如 `#CC44AA`）。去背应结合带 `|R-B|` 绯红保护的多轮前沿剥离，以及仅针对高色键纯度微孔的内嵌清理门槛（`d <= tol * 0.95 || (d <= max(95, tol * 1.5) && excess >= 145)`），修改后必须同时通过受保护内嵌宝石测试与实图 48 色紫边零残留校验。 [pixelCore.ts](../../src/lib/pixelCore.ts) · [pixelCore.test.ts](../../src/lib/__tests__/pixelCore.test.ts)

Verified · Seen: 1× (2026-12-08)

<a id="l-008"></a>

### L-008 跨方向身高对齐须按方向组归一化「头顶到脚底」核心身高，避开长武器干扰

全方向共用同一缩放系数且按全图总包围盒测高时，高举的长枪/法杖会把人物拉矮，且各方向 AI 原生 ±10% 的比例漂移会被原样保留；应使用 `measureCoreBodySpan` 按水平行宽阈值跳过细长武器尖端（顶部 `>= 25%`、底部 `>= 7%` 兼顾高抬膝单脚落地与约 3% 细枪尾），并在 `processSpriteBatch(..., groupIds)` 中按方向组中位核心身高独立缩放，同时预留武器顶部余量防止裁切，改动后需校验 5 方向核心身高差在 ±2px 内。 [pixelCore.ts](../../src/lib/pixelCore.ts) · [pixelEngine.ts](../../src/lib/pixelEngine.ts)

Verified · Seen: 1× (2026-12-08)

<a id="l-010"></a>

### L-010 转向锚点色键浅色漂移（`#FF00FF` → 浅粉 / `#00FF00` → 浅薄荷绿）须先归一化底色并支持均匀边界泛洪

Gemini 生成锚点图（尤其 `hd_cel` 或单向重绘）偶发底色漂浅（如 `#FF00FF` 飘成 `#FF8AF7`/`#FF9BF8`，或 `#00FF00` 飘成 `#D0FAD9` 浅薄荷绿）；若直接把漂浅锚点贴进纯色 16:9 画布喂给 Omni，视频全程会保留一块双色内框导致标准容差去背残留大片底色。应在 `generateSingleDirectionAnchor`、`padSquareAnchorTo16x9PngBuffer` 与 `composeIdentityRefSheetPngBuffer` 拼接前先执行 `normalizeOuterChromaToSolid`（结合外框均匀度 `>= 72%` 与同色系色差 `>= 18`）统一归回纯色键，并在 `removeChromaBackground` 中同步支持均匀同色系浅漂移边界泛洪，改动后需通过浅粉/浅绿漂移归一化与双色框去背单测。 [videoWalkPipeline.ts](../../server/services/videoWalkPipeline.ts) · [pixelCore.ts](../../src/lib/pixelCore.ts) · [pixelCore.test.ts](../../src/lib/__tests__/pixelCore.test.ts)

Verified · Seen: 1× (2026-12-08)

<a id="l-012"></a>

### L-012 Express `res.sendFile` 读取 `.cache/` 隐藏目录须显式传 `dotfiles: 'allow'` 且勿在之前预写 `Cache-Control`

Express `res.sendFile()` 默认 `dotfiles: 'ignore'`，任何位于 `.cache/` 等点号开头的本地缓存目录内的静态文件（如 3D 木偶参考 MP4）都会被 `send` 模块直接拒绝并返回 `404 Not Found`；更隐蔽的是，若在调用 `res.sendFile()` 之前先 `res.setHeader('Cache-Control', 'public, max-age=3600')`，浏览器还会把这次 404 响应按 1 小时写进磁盘缓存，导致后端修好后前端继续命中 404。应将缓存头和类型一并放进 `res.sendFile(filePath, { dotfiles: 'allow', maxAge: '1h', headers: { 'Content-Type': ... } })` 选项中（仅在成功响应时下发），并在浏览器实测验证冷门未缓存动作也能返回 `200`/`206` 正常起播。 [server/index.ts](../../server/index.ts)

Verified · Seen: 1× (2026-12-08)

<a id="l-013"></a>

### L-013 高分屏（Retina）`<canvas>` 预览必须按 `devicePixelRatio` 同时换算画布物理分辨率与 `1:1` CSS 尺寸，像素风放大须吸附物理整数倍

在 macOS Retina（`devicePixelRatio = 2`）屏幕上，CSS `128px` 实际占 `256×256` 物理像素：若 `<canvas>` 未乘 `dpr` 建底图，高清 2D 图（甚至 `512px`）会先被压扁再放大发糊；反之若只给画布乘了 `dpr` 却仍用 CSS `targetSize` 当「1:1 实寸」，实际仍在暗中放大 `2×` 发虚；而像素风按小数倍缩放（如 `288/64=4.5`、`136/96=1.42`）会产生大小像素不均（mixels）。所有精灵预览 `<canvas>`（第 1 步定妆、第 2 步罗盘、第 3 步舞台与缩略图/总表）统一用 `Math.round(displayCss * dpr)` 建物理画布，高清 2D 默认按 `targetSize / dpr` 显示真实 1:1 物理像素（不超 1:1 拉伸），像素风放大时按 `Math.floor(rawScale)` 吸附物理整数倍并支持切 1:1，改动后需在 2× Retina 浏览器实测 `canvas.width === targetSize` 且 CSS 宽高为 `targetSize / dpr`。 [PixelCanvas.tsx](../../src/components/PixelCanvas.tsx) · [ConceptStage.tsx](../../src/components/ConceptStage.tsx) · [TurnaroundStage.tsx](../../src/components/TurnaroundStage.tsx) · [AnimationStudioStage.tsx](../../src/components/AnimationStudioStage.tsx)

Verified · Seen: 1× (2026-12-10)
