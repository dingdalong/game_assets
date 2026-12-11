# 像素后处理与前端导出

记录 `pixelCore` 算法、Canvas/视频抽帧、Godot/Atlas/GIF 导出以及 Vite + Express 前后端联调中的隐蔽踩坑。

<a id="l-004"></a>

### L-004 `package.json` 必须显式保留 `browserslist` 防止 Vite 开发态 500 白屏

根目录 `package.json` 缺少 `browserslist` 时，`@vitejs/plugin-react` 内的 Babel 编译目标解析会向上级父目录逐层查找配置，在受限或沙盒环境下读取用户主目录触发 `EPERM`，导致首页返回 200 但 `/src/main.tsx` 返回 500 白屏；保留显式 `browserslist` 字段，并在调整依赖或打包配置后用浏览器访问本地开发页回归验证。 [package.json](../../package.json)

Verified · Seen: 1× (2026-12-08)

<a id="l-005"></a>

### L-005 非正方形精灵总表 `<canvas>` 预览禁止混用固定 `width` 与 `max-h`

给 8×4 / 8×6 / 8×8 精灵总表 `<canvas>` 同时设置行内固定 `width` 与 Tailwind `max-h-*`（配 `height: auto`）时，浏览器只压低高度不按比例缩宽，导致人物被横向压扁；应先按统一缩放因子 `Math.min(maxH / h, maxW / w, maxScale)` 同时计算宽高，并在第 ③ 步动作生成 / 右侧导出页核对总表渲染宽高比与原始像素比一致。 [CharacterExportTab.tsx](../../src/workshops/character/inspector/CharacterExportTab.tsx)

Verified · Seen: 1× (2026-12-08)

<a id="l-007"></a>

### L-007 去背必须做多轮前沿紫边剥离，且内嵌孔清理需设高色差门槛保护内部宝石

暗色描边与 `#FF00FF` 洋红背景抗锯齿混合会产生深紫边缘块（如 `#6F257E`/`#870E95`），单纯靠 RGB 距离泛洪去不掉；但若直接放宽内部色偏阈值又会误挖角色胸甲内受保护的紫/粉色宝石（如 `#CC44AA`）。去背应结合带 `|R-B|` 绯红保护的多轮前沿剥离，以及仅针对高色键纯度微孔的内嵌清理门槛（`d <= tol * 0.95 || (d <= max(95, tol * 1.5) && excess >= 145)`），修改后必须同时通过受保护内嵌宝石测试与实图 48 色紫边零残留校验。 [pixelCore.ts](../../shared/pixelCore.ts) · [pixelCore.test.ts](../../shared/__tests__/pixelCore.test.ts)

Verified · Seen: 1× (2026-12-08)

<a id="l-008"></a>

### L-008 跨方向身高对齐须按方向组归一化「头顶到脚底」核心身高，避开长武器干扰

全方向共用同一缩放系数且按全图总包围盒测高时，高举的长枪/法杖会把人物拉矮，且各方向 AI 原生 ±10% 的比例漂移会被原样保留；应使用 `measureCoreBodySpan` 按水平行宽阈值跳过细长武器尖端（顶部 `>= 25%`、底部 `>= 7%` 兼顾高抬膝单脚落地与约 3% 细枪尾），并在 `processSpriteBatch(..., groupIds)` 中按方向组中位核心身高独立缩放，同时预留武器顶部余量防止裁切，改动后需校验 5 方向核心身高差在 ±2px 内。 [pixelCore.ts](../../shared/pixelCore.ts) · [pixelEngine.ts](../../src/lib/pixelEngine.ts)

Verified · Seen: 1× (2026-12-08)

<a id="l-010"></a>

### L-010 转向锚点色键浅色漂移（`#FF00FF` → 浅粉 / `#00FF00` → 浅薄荷绿）须先归一化底色并支持均匀边界泛洪

Gemini 生成锚点图（尤其 `hd_cel` 或单向重绘）偶发底色漂浅（如 `#FF00FF` 飘成 `#FF8AF7`/`#FF9BF8`，或 `#00FF00` 飘成 `#D0FAD9` 浅薄荷绿）；若直接把漂浅锚点贴进纯色 16:9 画布喂给 Omni，视频全程会保留一块双色内框导致标准容差去背残留大片底色。应在 `generateSingleDirectionAnchor`、`padSquareAnchorTo16x9PngBuffer` 与 `composeIdentityRefSheetPngBuffer` 拼接前先执行 `normalizeOuterChromaToSolid`（结合外框均匀度 `>= 72%` 与同色系色差 `>= 18`）统一归回纯色键，并在 `removeChromaBackground` 中同步支持均匀同色系浅漂移边界泛洪，改动后需通过浅粉/浅绿漂移归一化与双色框去背单测。 [videoActionPipeline.ts](../../server/services/videoActionPipeline.ts) · [pixelCore.ts](../../shared/pixelCore.ts) · [pixelCore.test.ts](../../shared/__tests__/pixelCore.test.ts)

Verified · Seen: 1× (2026-12-08)

<a id="l-012"></a>

### L-012 Express `res.sendFile` 读取 `.cache/` 隐藏目录须显式传 `dotfiles: 'allow'` 且勿在之前预写 `Cache-Control`

Express `res.sendFile()` 默认 `dotfiles: 'ignore'`，任何位于 `.cache/` 等点号开头的本地缓存目录内的静态文件（如 3D 木偶参考 MP4）都会被 `send` 模块直接拒绝并返回 `404 Not Found`；更隐蔽的是，若在调用 `res.sendFile()` 之前先 `res.setHeader('Cache-Control', 'public, max-age=3600')`，浏览器还会把这次 404 响应按 1 小时写进磁盘缓存，导致后端修好后前端继续命中 404。应将缓存头和类型一并放进 `res.sendFile(filePath, { dotfiles: 'allow', maxAge: '1h', headers: { 'Content-Type': ... } })` 选项中（仅在成功响应时下发），并在浏览器实测验证冷门未缓存动作也能返回 `200`/`206` 正常起播。 [motionAssetRoutes.ts](../../server/routes/motionAssetRoutes.ts) · [assetRoutes.ts](../../server/assets/assetRoutes.ts)

Verified · Seen: 1× (2026-12-08)

<a id="l-013"></a>

### L-013 高分屏（Retina）所有 `<canvas>` 与本地缩图 `<img>` 必须满足 `物理像素 >= CSS × dpr`（或按 `px / dpr` 显示 `1:1` 实寸），禁止小图直接被 CSS 拉大发糊

在 macOS Retina（`devicePixelRatio = 2`）屏幕上，CSS `128px` 实际占 `256×256` 物理像素：只要 `<canvas>` 未乘 `dpr` 建底图（例如 3D 素模画布 `Puppet3DCanvas`），或直接把本地 Canvas 产出的 `32/64/128px` PNG Data URL 塞进同等 CSS 宽高的 `<img>`（例如「体模与装扮」背包图标体检、「道具与图标」实寸预览与聚焦卡片），或把 UI 9-Slice 缓存裁切上限压死在 `512px` 后拉宽到 `1120px` 物理宽，浏览器就会暗中双线性放大导致画面与矢量边框一起发虚；同时 `1024px` 缩至小图标必须由原图渐进折半降采样并配透明安全微锐化，避免二次有损缩放发闷。强制铁律：
1. 所有 `<canvas>` 一律按 `Math.round(logicalSize * dpr)` 建物理画布；
2. 所有展示固定导出分辨率位图（如 `128/64/32px` 图标）的 `<img>` 默认按 `getRetinaPhysicalCssSize(px, dpr)` 显示真实 `1:1` 物理像素，放大检视必须切 `pixel-crisp` 整数倍；
3. 模拟固定 CSS 槽位（如 `64px` RPG 背包格/聚焦体检框）的高清 `<img>` 必须按 `slotCss * dpr`（如 `128px`）出图，严禁拿 `32px/64px` 缩略图拉伸填充更大预览框。
[PixelCanvas.tsx](../../src/components/PixelCanvas.tsx) · [Puppet3DCanvas.tsx](../../src/components/Puppet3DCanvas.tsx) · [iconExport.ts](../../src/lib/iconExport.ts) · [uiExport.ts](../../src/lib/uiExport.ts) · [EquipmentIconInspector.tsx](../../src/workshops/modular/components/EquipmentIconInspector.tsx) · [RetinaIconReadout.tsx](../../src/workshops/prop/components/RetinaIconReadout.tsx) · [BackpackGridInspector.tsx](../../src/workshops/prop/components/BackpackGridInspector.tsx) · [NineSliceBox.tsx](../../src/workshops/ui/components/NineSliceBox.tsx) · [UiWorkshop.tsx](../../src/workshops/ui/UiWorkshop.tsx)

Verified · Seen: 1× (2026-12-10)

<a id="l-016"></a>

### L-016 同组固定机位视频序列严禁逐帧按各自 `totalBBox` 居中对齐，须锁定组级连续相机坐标 `(anchorSrcX, anchorSrcY, scale)`

即使 AI 原视频（Gemini Omni 1.2 Flash）中角色双脚和躯干在画面里纹丝不动（`footX` 偏移 `0.0px`），只要后期 `quantizeAndAlignFrame` / `resizeAndAlignSmoothFrame` 对每一帧单独执行 `dstStartX = (targetSize - dstW) / 2` 并按各自 `bbox` 重算 `scaleX/scaleY`，就会在披风飘动、手臂/长枪挥出或 3/4 视角抬脚时反向推着整个人物身体和站立双脚左右滑步、上下微抖（待机整身浮动、走路晃动、攻击挥刀时人物反冲后退）。正确架构是在 `processSpriteBatch` 中对同方向固定机位帧组计算统一的躯干-双脚主轴 `measureCoreAnchorX`（中位数并按组联合包围盒一次钳位防裁边）与共享地面基线（组内 `groundMaxY` / `sharedAnchorY`，仅在用户显式选 `lock_feet` 或漂移超阈值时退回逐帧），在重采样时直接以连续相机坐标 `sx = anchorSrcX + (tx + 0.5 - targetCenterX) / scale - 0.5` 映射输出像素，实现静止部位逐帧 0px 像素级锁稳。 [pixelCore.ts](../../shared/pixelCore.ts) · [pixelCore.test.ts](../../shared/__tests__/pixelCore.test.ts)

Verified · Seen: 1× (2026-12-10)

<a id="l-018"></a>

### L-018 16:9 视频抽帧严禁硬切中央 1:1 正方形裁掉宽武器/刀光，且 `measureCoreBodySpan` 须用 P55 行宽防水平挥砍误放大人物

Omni 1.2 Flash 返回的 `16:9` 视频（`1280×720`）中，长枪突刺或宽幅弯月刀光常伸出中央 `720×720` 方框外（左右各有近 `200px` 完整绿幕余量）；若后端 `decodeVideoToSquareFrames` 或前端 `videoFrameExtractor.ts` 硬做 `crop=ih:ih:(iw-ih)/2:0`，会直接一刀切掉枪尖与刀光（且后端 `stitchPngFramesHorizontal` 若未跟进 `768px` 会二次邻近缩糊）。同时，在水平宽武器/刀光帧上，单个峰值行的 `maxRowWidth` 会暴涨至躯干宽的 3 倍以上，导致 `measureCoreBodySpan` 的 `headThr = maxRowWidth * 0.25` 高于角色头宽、跳过整个头部并把人物高度误放大 +33%。正确做法：前后端视频抽帧均先快探全片前景水平跨度，超出中央方框时自动扩宽对称方框至全宽并用首帧四角实采绿幕色上下补齐成 `768×768` 正方形（`stitchPngFramesHorizontal` 同步保持 `768px`），`measureCoreBodySpan` 改用非零行宽第 55 百分位（P55）作为稳健躯干参考宽，宽幅动作提供 `1× / 1.5× / 2×` 画布（攻击默认 `1.5×`，导出元数据 Godot `.tres` / Atlas JSON 按单动作真实 `frameSize` 写入），改动后需通过宽武器 16:9 自适应抽帧与 `2×` 锁高单测并在真机 `$0` 重抽现有 MP4 验证无裁切。 [videoActionPipeline.ts](../../server/services/videoActionPipeline.ts) · [videoFrameExtractor.ts](../../src/lib/videoFrameExtractor.ts) · [pixelCore.ts](../../shared/pixelCore.ts) · [exporters.ts](../../src/lib/exporters.ts) · [pixelCore.test.ts](../../shared/__tests__/pixelCore.test.ts)

Verified · Seen: 1× (2026-12-10)

<a id="l-019"></a>

### L-019 测高须用「身高上限封顶 + 躯干中轴走廊 + 持续头块防膨胀回溯」同时抗住宽枪头与宽披风；锚点校色须在同输出分辨率下执行

仅按 `torsoW * 42%` 判头块时，正前/正背（`S/N` 行走）宽大飘扬披风会把 `torsoW` 撑胖到超过头宽的 2.5 倍，导致跳过真头顶把人物误放大 +18%；仅按 `rowCounts >= 25%` 判头顶时，侧身（`W`）高举的宽菱形枪头或背斜角（`NW`）宽十字护手又会抢先触发把人压矮 7%~10%。正确做法是在 `measureCoreBodySpan` 中把头部门槛、走廊半宽与脚底门槛同时用角色总高 `h` 封顶（`headMassThr = min(torsoW*0.42, h*0.105)`、`corrHalf = min(torsoW*0.72, max(torsoW*0.45, h*0.22))`、`footThr = min(refRowWidth, h*0.45)*0.07`），再在走廊内找持续 `>= 5.5%·h` 的真头块并向上做防膨胀回溯；改动测高逻辑后必须一次性审计全部 8 向锚点 × 行走 × 待机 × 攻击共 25 组素材高度，严禁只验单方向。同时，用 NB3 8 向锚点为 Omni MP4 视频帧做 Reinhard + 饱和度校色（`matchGroupFramesToAnchorColor`）时，必须在重采样到同输出像素尺度后（`quantized` 与 256px 锚点同口径）再拟合，并按方向组取面积最平静的 1~2 帧拟合、对暗墨描边（`lum < 14`）做位移保护。 [pixelCore.ts](../../shared/pixelCore.ts) · [pixelEngine.ts](../../src/lib/pixelEngine.ts) · [pixelCore.test.ts](../../shared/__tests__/pixelCore.test.ts)

Verified · Seen: 1× (2026-12-10)

<a id="l-020"></a>

### L-020 `useDeferredValue(processConfig)` 严禁延迟加载存档、切换尺寸或输出模式，避免首帧白算旧尺寸并闪缩微图

角色工作台初始 `processConfig` 为默认尺寸，若整包套用 `useDeferredValue(processConfig)`，在加载 `256px` 高清存档或点击切尺寸按钮的首帧，`processConfig.targetSize` 已变为 `256` 而 `deferredProcessConfig` 仍滞留在旧值，会导致系统先白跑一整遍旧尺寸像素 K-means 量化并把缩微人物闪画上舞台，紧接着再丢弃重算一整遍 `256px`（同时异步加载的 `stylePack` 与 `motionCatalog` 若直接进入核心动作 `useMemo` 依赖还会引发第三次全量重算）。正确做法是在 `useProcessedCharacter` 中通过 `resolveImmediateProcessConfig` 只对连续滑块（`chromaTolerance` / `despillStrength` / `footMarginPx` / `maxColors`）启用延迟，一切离散状态变更（加载存档、`outputMode`、`targetSize`、开关复选框）首帧直出；并在非动作/试玩步骤跳过冗余动作派生，把 `walk/idle/attack` 的画布倍率与 `motionCatalog` 数组引用解耦。 [shared/types.ts](../../shared/types.ts) · [useProcessedCharacter.ts](../../src/workshops/character/hooks/useProcessedCharacter.ts) · [CharacterWorkshop.tsx](../../src/workshops/character/CharacterWorkshop.tsx) · [pixelCore.test.ts](../../shared/__tests__/pixelCore.test.ts)

Verified · Seen: 1× (2026-12-10)

<a id="l-026"></a>

### L-026 `<StrictMode>` 开发态无 `cancelled` / 序号取消守卫的启动异步水合与重型 `useMemo` 会触发双倍 40MB 拉取与双倍帧处理卡死

`main.tsx` 开启 `<StrictMode>` 后，React 在开发态会立即「挂载 → 卸载 → 重挂载」并双次调用每个 `useMemo`；若角色水合缺少中止取消守卫，会并发跑两遍完整解码拉取（单角色 `158MB` 存档直接拉取 99 次 / 43MB、JS 堆冲到 `1.22GB`、主线程连续两次 7.1 秒假死），且未做精确输入去重的 `buildProcessed8DirAction` 会在单次渲染内把 64 帧去背 + Lanczos3 算两遍。应在 `useVersionFrames` 中将 React Query 的 `signal` 直接透传给 `createImageBitmap` 按格 `getImageData` 切帧解码（设短 `gcTime: 10_000` 与 `structuralSharing: false` 自动作废过期加载并及时释放内存），首屏仅拉取当前激活主动作，重型次要动作（如 `512px` 攻击）改为点击/按 `J`/导出时按需载入，并在 `buildProcessed8DirAction` 中保留 4 槽精确输入去重缓存；改动后用 Chrome Long Task 探针核对冷刷新阻塞与堆内存。 [useVersionFrames.ts](../../src/workshops/character/hooks/useVersionFrames.ts) · [useProcessedCharacter.ts](../../src/workshops/character/hooks/useProcessedCharacter.ts) · [CharacterWorkshop.tsx](../../src/workshops/character/CharacterWorkshop.tsx) · [pixelEngine.ts](../../src/lib/pixelEngine.ts)

Verified · Seen: 1× (2026-12-11)

<a id="l-027"></a>

### L-027 `hd_smooth` 全彩图禁止逐像素 `rgbToHex` 哈希统计调色板，且切工坊挂载期严禁预拼 67MB 导出总表

`hd_smooth` 抗锯齿高清角色每帧有数万种 24-bit 过渡色，`processSpriteBatch` 若直接走 `extractUniquePalette` 对全部 64 帧逐像素做 `rgbToHex` 字符串拼接并塞进 `Map<string, number>`，单批就会白耗 `550ms+` 与海量短命字符串；同时若在角色工作台或导出页挂载时同步调用 `composeSpriteSheet` 预拼其他动作总表（如 `512px × 8×8 = 4096×4096` 占 `67MB`），会导致每次从其他工坊切回角色工坊固定卡顿 `240–300ms`。正确做法是 `extractUniquePalette` 改用 24-bit 整型键 `Map<number, number>`（仅对前 32 胜出色转 hex）且 `hd_smooth` 模式仅抽样前 4 帧步长 4；`useProcessedCharacter` 传入 `skipMasterSheet: true`，`CharacterExportTab` 通过懒解析 `onResolveExtraExportActions` 推迟到用户点击导出 ZIP / 同步目录时再在 `exporters.ts` 现拼总表；`compileRuntimeCanvases` 用 `WeakMap<PixelBuffer, number | null>` 缓存脚底 `maxY`。 [pixelCore.ts](../../shared/pixelCore.ts) · [exporters.ts](../../src/lib/exporters.ts) · [characterRuntime.ts](../../src/lib/characterRuntime.ts) · [useProcessedCharacter.ts](../../src/workshops/character/hooks/useProcessedCharacter.ts) · [CharacterExportTab.tsx](../../src/workshops/character/inspector/CharacterExportTab.tsx)

Verified · Seen: 1× (2026-12-11)

<a id="l-031"></a>

### L-031 `.gitignore` 未锚定根路径的数据目录（如 `modular/`）会同时导致 Git 漏追踪且 Tailwind v4 静默跳过 `src/` 同名子目录

Tailwind CSS v4 的 Oxide 扫描器默认遵循 `.gitignore` 规则：当根目录 `.gitignore` 写了不带前导 `/` 的运行时数据目录（如 `modular/`、`styles/`、`scenes/`、`props/`、`ui_assets/`），不仅 `git status` 会把 `src/workshops/modular/**` 整体静默忽略导致漏提交，Tailwind v4 也会完全跳过该目录下的源码扫描——任何仅在该目录使用的原子类（如 `xl:col-span-6`、`size-60`、`h-80`）都会在开发态与生产包中零报错丢失，致使 `xl:grid-cols-12` 栅格面板在 1440px 屏塌缩成 1/12 窄条。根目录运行数据与产物目录在 `.gitignore` 中必须统一加前导 `/` 锚定根路径（如 `/modular/`、`/styles/`、`/scenes/`、`/props/`、`/ui_assets/`、`/games/`、`/projects/`），新增 `src/workshops/*` 后须用 `git check-ignore` 确认源码目录未被忽略并目检浏览器渲染。 [.gitignore](../../.gitignore) · [PaperDollRigEditor.tsx](../../src/workshops/modular/components/PaperDollRigEditor.tsx)

Verified · Seen: 1× (2026-12-11)
