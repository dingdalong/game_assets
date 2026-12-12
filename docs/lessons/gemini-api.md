# Gemini API 与生成链路

记录 `@google/genai` Interactions API、角色设定/蓝图生成、多轮微调及限流重试中的隐蔽踩坑。

<a id="l-001"></a>

### L-001 生图请求保持 `v1beta`，不要误升级回 `v1` 导致 `image/png` 报错

`@google/genai` 默认 `v1` 的 `response_format.mime_type` 仅支持有损 `image/jpeg`，传入 `image/png` 会直接报 400（而 JPEG 压缩噪点会破坏像素纯色色度键去背边缘）；必须保持 `apiVersion: 'v1beta'` 才能无损直出 PNG，变更客户端版本时需用真实生图接口验证。 [geminiClient.ts](../../server/services/geminiClient.ts)

Verified · Seen: 1× (2026-12-08)

<a id="l-002"></a>

### L-002 单方向 1:1 旋转重刷必须随原图一并传入姿态朝向蓝图

仅把正面定妆图和方向文字传给图像模型（Nano Banana 系列）时，模型会强锚定原图正面姿态而拒绝转向；单方向重刷必须同时传入 `renderAnchorGuideBase64([direction])`（或 3D 素模朝向图）生成的单格朝向蓝图，并在提示词中要求以蓝图朝向为准、禁止绘制蓝图辅助线，修改后用真实 `E`/`SE` 方向出图核验。 [spriteGenerator.ts](../../server/services/spriteGenerator.ts) · [templateRenderer.ts](../../server/services/templateRenderer.ts)

Verified · Seen: 1× (2026-12-08)

<a id="l-003"></a>

### L-003 多图参考发往 Gemini 前先把大尺寸 PNG 压小到 512px

2K 无损 PNG 单张体积达 3–5MB，多张参考图以 inline base64 拼进同一 JSON 请求体后会突破 10MB，在普通网络下容易触发 `fetch failed` 超时；发送多图参考前必须先经 `compactReferencePngBase64(..., 512)` 做最近邻轻量化（压至约 250KB 且不影响 96px 逻辑像素还原），并观察真实并发生成耗时与成功率。 [templateRenderer.ts](../../server/services/templateRenderer.ts) · [spriteGenerator.ts](../../server/services/spriteGenerator.ts)

Verified · Seen: 1× (2026-12-08)

<a id="l-006"></a>

### L-006 4 帧行走动画应改用 `1:1` 反相关键帧拼接，且侧面迈步 B 不应传入迈步 A 图

整张 `4:1` `2K` 一次生成行走条时，自注意力会直接把第 1 帧迈腿复制到第 3 帧（导致单脚跳），超宽画幅还会产生局部糊块与浮空断肢；改用逐帧 `1:1` 合成 `[Step A, Anchor, Step B, Anchor]` 后，正/背面（S/N）传入 Step A 图可精准镜像换脚，但侧面/斜向（E/SE/NE）传入 Step A 图会因剪刀步外轮廓相同而触发像素照抄。4 帧行走应走 `1:1` 关键帧拼接：S/N 传入 Step A 强制反相，E/SE/NE 直接以锚点 + 前橙后蓝景深蓝图驱动 Step B 并用 `measureLowerHalfDiffRatio` 兜底重试，变更后需逐方向目检 5 张行走条。 [spriteGenerator.ts](../../server/services/spriteGenerator.ts) · [templateRenderer.ts](../../server/services/templateRenderer.ts)

Verified · Seen: 1× (2026-12-08)

<a id="l-009"></a>

### L-009 Gemini Omni 1.2 Flash 视频走步必须先将 `1:1` 锚点扩边至 `16:9`，并用速度感知 SSM 窗口抽单周期

直接将 `1:1` 锚点传给 `16:9` 视频模型会导致角色横向拉伸或裁切长武器，而仅靠单帧距离 `D[i][i+P]` 找循环周期会命中正弦对称点（`sin(π-x)===sin(x)`，位置相同但运动方向相反）或半步周期导致回弹卡顿；输入视频前必须先用纯色背景将锚点居中留边扩至 `1280×720`（`padSquareAnchorTo16x9PngBuffer`），抽帧时使用 5 帧速度感知接缝误差并限制完整步态周期下限（`minPeriod >= 34%`），修改后需用合成双腿周期单测与实跑 5 方向 8 帧条验证。 [videoActionPipeline.ts](../../server/services/videoActionPipeline.ts) · [videoFrameExtractor.ts](../../src/lib/videoFrameExtractor.ts)

Verified · Seen: 1× (2026-12-08)

<a id="l-011"></a>

### L-011 8 向锚点应并行独立 `1:1` 生成，且深蓝/赛博系角色优先选 `#00FF00` 绿幕防紫雾串色

用单张 `4:1` `2K` 宽图一次生成 `SE/E/NE/N` 多向拼图时，中间格（`E`/`NE`）极易出现半透明重影、局部模糊与肩部染色雾块；且深靛蓝/赛博霓虹题材配 `#FF00FF` 洋红底会诱发模型把背景当霓虹灯反光涂进深蓝肩甲。8 向锚点应逐方向并行调用 `generateSingleDirectionAnchor` 生成独立 `1:1` 单人方图，在 `buildTransparentBackgroundRules` 与 `promptBlocks.ts` 规则中强禁背景反光与雾晕染色，且 `buildCharacterBible` 对蓝紫/赛博系默认选 `#00FF00` 绿幕，改动后需目视验收多向锚点无重影、无雾块。 [spriteGenerator.ts](../../server/services/spriteGenerator.ts) · [promptBlocks.ts](../../server/services/promptBlocks.ts) · [characterDirector.ts](../../server/services/characterDirector.ts)

Verified · Seen: 1× (2026-12-08)

<a id="l-014"></a>

### L-014 Node 后端直连 Gemini 会忽略 macOS 系统代理并因 SDK 5 次建连重试卡死约 59 秒

Node.js 内置 `fetch`（Undici）与 `@google/genai` 默认不读取 macOS 系统代理（`scutil --proxy`）及未启用 `NODE_USE_ENV_PROXY` 的环境变量，未开 TUN 模式时会直接走物理网卡裸连 Google；且 SDK 的 `attempt-count-backoff` 默认对连接错误重试 4 次（共 5 次 × 10 秒 Undici 建连超时 + 退避 ≈ 59 秒，且不检查 `maxElapsedTime`）。后端应通过 `GoogleGenAI({ httpOptions: { fetch } })` 注入纯 Node 标准库 HTTP `CONNECT` 代理转发（`https.request({ socket, servername, agent: false })`，切勿在外层重复 `tls.connect` 导致 `EPROTO`），按「手动配置 → 环境变量 → macOS `scutil --proxy` → 直连」自动解析出口，仅对建连/TLS 握手设 8 秒超时（建连后不截断长视频/出图响应）并将默认 `retries.maxRetries` 降至 1（连通测试禁用重试）；改动后需实测代理连通、强制直连 8 秒快失败与真实 `character.master` 定妆图生成。 [proxyFetch.ts](../../server/services/proxyFetch.ts) · [geminiClient.ts](../../server/services/geminiClient.ts)

Verified · Seen: 1× (2026-12-10)

<a id="l-015"></a>

### L-015 Nano Banana 3 `svg_layering` 无法传透明底，需服务端外边缘泛洪剥离白底与 SVG 内嵌 PNG

`gemini-nano-banana-3` 的 `generation_config.image_config.task = 'svg_layering'` 不支持 `response_format.background = 'transparent'`，其返回的扁平 PNG 预览图以及 `vector.svg` 内嵌的 `<image href="data:image/png;base64,...">` 都会带一层不透明纯白底（`#FFFFFF`），直接叠到深色游戏 HUD 上会出现明显白框。服务端必须在落盘前对 `svg_layering` 产物同步执行 `peelOpaqueOuterBackdropPng`（四角已透明时零改动直通；四角为均一纯色不透明底时执行四邻域边缘 BFS 泛洪剥离 + 2 轮边缘抗锯齿去白边，避免击穿框内高光）与 `peelSvgEmbeddedBackdropPngs`，改动后需用单测及实景深色 HUD 叠加验证。 [uiDirector.ts](../../server/services/uiDirector.ts)

Verified · Seen: 1× (2026-12-10)

<a id="l-017"></a>

### L-017 Nano Banana 3 场景拆层须先做互斥清单再逐层专抽，且重叠体检须排除 `ground_base` 地板并按同色像素判重

单轮 `background: 'auto'` 让 `gemini-nano-banana-3` 一次连续吐出 4 张场景图时，模型容易把台阶、栏杆与碎石重复画进相邻层，并把同一棵树的树干与树冠拆散（实测重叠率高达 27–29%）；而若直接按纯 Alpha 交集判重，又会把「已干净补全在前景物件下方的 `ground_base` 可通行地面」误判为重影。场景拆层必须拆成两阶段：先由 Gemini 4 视觉输出互斥归属清单（整棵树锁同层、远景背景与基准地面解绑），再通过 `runGeminiBatch` 并发分发并由 `geminiScheduler.ts` 全进程分道调度统一承载图像通道 ≤3 路并发与 429/503 单道 60 秒熔断保本（内层关闭应用级重试防叠乘），分别按 `opaque` / `transparent` 逐层专抽；像素重叠体检须跳过 `ground_base` 连续地面层，仅对立面透明层按同色 RGB 相似度（`meanRgbDiff <= 28`）统计真实重影，改动后需用真实场景拆层与单层重拆核验重叠率与 0 偏移回叠图。 [sceneDirector.ts](../../server/services/sceneDirector.ts) · [sceneLayerMetrics.ts](../../server/services/sceneLayerMetrics.ts) · [geminiScheduler.ts](../../server/jobs/geminiScheduler.ts) · [geminiClient.ts](../../server/services/geminiClient.ts)

Verified · Seen: 1× (2026-12-10)

<a id="l-021"></a>

### L-021 Gemini Omni 动作引导须默认用无材质 OpenPose 防背面素模夺舍，且招式样板仅传单帧并配首帧自检

向 `gemini-omni-1.2-flash` 传入带体积光影的 3D 灰白素模（`clay_mannequin`）作为动作参考时，背面大披风/长袍角色在大幅度攻击转体瞬间暴露出首帧未画的躯干与腿部，模型会直接把灰白素模与关节球贴到角色身上；同时若在多图参考中并排传入 2 张多格横条图（三视图横条 + 多帧攻击横条），第 0 帧偶发会被三视图最左侧的 `S` 正面抢走。全动作参考模板默认统一使用无材质 `OpenPose` 骨架 + `512px` 三视图 + 遮挡显露一致性锁；战斗动作跨向统一特效时仅传 1 张 `512×512` 主方向峰值帧，并在解码后用本地 `evaluateFirstFrameAnchorDrift` 做 \$0 首帧朝向自检与至多 1 次自动纠偏重试，改动后须实机重刷背面 `NW / N / NE` 目检 0 素模与 0 首帧跑偏。 [videoActionPipeline.ts](../../server/services/videoActionPipeline.ts) · [motionTemplates.ts](../../server/services/motionTemplates.ts)

Verified · Seen: 1× (2026-12-11)

<a id="l-022"></a>

### L-022 `ffmpeg -f webp pipe:1` 管道输出会留下 `riffSize = 0`，须写可寻址临时文件并校验 RIFF 长度再送 Gemini API

使用内置 `ffmpeg-static` 执行 `-c:v libwebp -lossless 1 -f webp pipe:1` 把参考 PNG 无损转 WebP 时，由于标准输出管道不可 `lseek` 回写，RIFF 文件头第 `4..7` 字节长度会被留空为 `0x00000000`（并多出 4 字节尾缀）；该产物虽能骗过只检查 `RIFF....WEBP` 魔数的本地单测，但发往 Gemini `v1beta` Interactions API 时会被服务端解码器直接以 `HTTP 400 Unable to process input image` 拒收。转码 WebP 必须输出到 `os.tmpdir()` 下的唯一可寻址临时 `.webp` 文件并在 `finally` 中清理，同时在业务代码与单测中严格校验 `out.readUInt32LE(4) === out.length - 8`；改动后须用真实 `gemini-4-hydrogen` 与 `gemini-nano-banana-3` 实测 `image/webp` 参考图传参通过。 [templateRenderer.ts](../../server/services/templateRenderer.ts) · [geminiBatch.test.ts](../../server/services/__tests__/geminiBatch.test.ts)

Verified · Seen: 1× (2026-12-11)

<a id="l-023"></a>

### L-023 后台轮询不要在 `try/catch` 内抛出终态失败，且失败详情在 `interaction.errors[]`

`runBackgroundInteraction` 轮询 `interactions.get()` 时，若把 `isTerminalFailureStatus(status)` 的 `throw` 放在同一个 `try` 块中，且前面先重置了 `consecutivePollErrors = 0`，外层 `catch` 会拦截自己抛出的终态失败并把计数永远锁死在 `1`，导致 `status: "failed"` 任务盲等满 10 分钟；同时 `v1beta` Interactions API 把后台失败原因放在复数字段 `interaction.errors[]` 而非单数 `error`。轮询必须仅用 `try/catch` 包裹 `ai.interactions.get()` 本身，在 `try` 外部检查终态失败并读取 `errors[0]`，改动后须用 `geminiBatch.test.ts` 的瞬时失败单测验证。 [geminiClient.ts](../../server/services/geminiClient.ts) · [geminiBatch.test.ts](../../server/services/__tests__/geminiBatch.test.ts)

Verified · Seen: 1× (2026-12-11)

<a id="l-024"></a>

### L-024 Nano Banana 3 `task: 'upscale'` 单次有 ≤4× 倍率上限，`1K → 8K` 会以 `INVALID_ARGUMENT` 失败

`gemini-nano-banana-3` 的 `v1beta` `image_config.task = 'upscale'` 虽原生支持 `image_size: '8K'`（实测 `2048×2048 → 8192×8192` 透明 PNG 约 120s 成功），但单次放大倍率硬限制在 4× 以内——直接把 `1024×1024`（`1K`）送入 `8K`（8×）会在服务端约 2s 后返回 `status: "failed"`、`errors: [{ code: "INVALID_ARGUMENT" }]`。前后端必须在发起 `8K` 超分前校验源图长边 ≥ `1200px`（`1K` 图须先超分至 `2K`/`4K` 再升 `8K`），并用单测与真实 `2K → 8K` 超分验证。 [bundleDirector.ts](../../server/services/bundleDirector.ts) · [bundleHelpers.ts](../../src/workshops/bundle/bundleHelpers.ts) · [AssetUpscaleCard.tsx](../../src/workshops/bundle/components/AssetUpscaleCard.tsx) · [BundleVersionsActionsTab.tsx](../../src/workshops/bundle/inspector/BundleVersionsActionsTab.tsx)

Verified · Seen: 1× (2026-12-11)

<a id="l-025"></a>

### L-025 `v1beta` Interactions API 拒收 `thinking_level: 'low'`、`WxH` 与 `reference_type` 掩码字段

部分非官方评测文档写出的 `thinking_level: 'low'`、`image_size: '1024x512'`/`width`/`height` 以及原生 `reference_type` / `image_metadata` 硬遮罩字段，在当前 `v1beta` Interactions API 实测均直接返回 HTTP 400。`gemini-nano-banana-3` 的思考深度仅允许 `'minimal' | 'medium' | 'high'`（通过 `resolveNb3ThinkingLevel` 统一映射），宽高只接受枚举档位 + `aspect_ratio`（含 `'4:1'`/`'21:9'`），硬遮罩须改为「图 2 传黑白掩码 + 服务端 `applyLocalizedEditPatch` 强制锁定掩码外原图像素（0 漂移）」，改动后须实机核验 400 零触发与掩码外 `diff === 0`。 [types.ts](../../shared/types.ts) · [localizedPatchComposite.ts](../../server/services/localizedPatchComposite.ts)

Verified · Seen: 1× (2026-12-11)

<a id="l-028"></a>

### L-028 图像与视频交互须以 `background: true` + `store: true` 提交才能经 `interactions.cancel(id)` 真中止

`v1beta` Interactions API 中 `ai.interactions.cancel(id)` 仅对仍在运行的后台交互生效（前台直连或 `store: false` 断流后服务端仍可能继续计费），且 `background: true` 不可与 `automatic_continuation: false` 同传（SDK 会在发包前抛错）。实测 `gemini-nano-banana-3`（`512`）与 `gemini-omni-1.2-flash`（`360p`/`3s`）以 `background: true, store: true` 提交均在 ~2s 返回 `status: "in_progress"`，立即调用 `ai.interactions.cancel(id)` 均返回 HTTP 200、`status: "cancelled"`（双 `l`）与 `usage: null`，后续复查 `interactions.get(id)` 均保持 `cancelled` 且无媒体产出。需支持远程取消的任务必须走 `runBackgroundInteraction` 并在拿到 `id` 后才标记可取消，变更后用最小参数实测图像与视频的取消态与零产出。 [geminiClient.ts](../../server/services/geminiClient.ts)

Verified · Seen: 1× (2026-12-11)

<a id="l-029"></a>

### L-029 `@google/genai` 的 `interactions` 默认重试 `429` 且 `maxRetries` 会覆盖 `retries`，须显式传 `retries` 与 `retry_codes: ['5XX']`

`@google/genai@3.7.0` 中 `interactions.create/get/cancel` 默认按 `retry_codes: ['408', '409', '429', '5XX']` 退避重试 4 次；且 `toGoogleGenAIRequestOptions` 一旦收到兼容字段 `maxRetries`，就会直接覆盖显式传入的 `retries` 且保留含 `429` 的默认 `retry_codes`，导致 SDK 在底层反复重试 429 并绕过本地熔断器。封装 `interactions.create/get/cancel` 时必须显式传入 `retries`（如 `{ strategy: 'attempt-count-backoff', maxRetries: 1, retryConnectionErrors: true }`，禁用时用 `{ strategy: 'none' }`）和 `retry_codes: ['5XX']`，不要透传 `maxRetries`，改动后用单测核验 429 零自动重试。 [geminiClient.ts](../../server/services/geminiClient.ts)

Verified · Seen: 1× (2026-12-11)

<a id="l-030"></a>

### L-030 Node 26 `Request.clone()` 经 `WeakRef` 跨 GC 静默丢弃 `AbortSignal`，须用 `AsyncLocalStorage` 透传活信号给 `proxyFetch`

`@google/genai@3.7.0` 在 `sdk._do()` 每次发包前会调用 `request.clone()`；而在 Node v26（Undici）中，`Request.prototype.clone()` 为克隆请求的 `signal` 创建的内部 `AbortController` 仅以 `WeakRef` 保存在 `dependentControllerMap` 且缺少强引用保活，跨事件循环后只要发生任意 V8 GC 就会导致 `cloned.signal` 永远收不到 `abort`，使 `proxyFetch` 仅依赖 `input.signal` 时在响应头前或长连接中途取消卡死。`createGeminiClient` 必须通过模块级 `activeFetchSignalStorage`（`AsyncLocalStorage`）分别包裹 `interactions.create/get/cancel`（其中 `cancel()` 严禁继承已中止的 job signal），并在自定义 `fetch` 包装中合并原始活信号传给 `createProxyAwareFetch`；同时 `isAbortError` 须兼容 SDK 包装的 `APIUserAbortError` / `RequestAbortedError` 及 `cause` 链，改动后用 `NODE_OPTIONS=--expose-gc` 下的本地挂起服务预响应头取消单测核验。 [geminiClient.ts](../../server/services/geminiClient.ts) · [jobContext.ts](../../server/jobs/jobContext.ts) · [geminiBatch.test.ts](../../server/services/__tests__/geminiBatch.test.ts)

Verified · Seen: 1× (2026-12-11)

<a id="l-032"></a>

### L-032 Node 26 下 `onnxruntime-node` N-API v6 拒收原生 `Float16Array` 且 `proxyFetch` 须处理 302 跳转

在 Node v26 中，V8 已原生暴露 `globalThis.Float16Array`，`onnxruntime-common` 执行 `new ort.Tensor('float16', u16, dims)` 时会自动将 `Uint16Array` 包装成 `Float16Array`；但 `onnxruntime-node@1.31.1` 的原生绑定基于 N-API v6 编译，无法识别 `Float16Array` 字节视图，推理时会直接报错 `Error: not enough space: expected 301056, got 0`。同时，HuggingFace 等模型分发站通过 302 跳转到签名 CDN 地址，自定义 `proxyFetch` 若未跟随 301/302/303/307/308（并在跨源跳转时剥离 `Authorization`/`Cookie` 等敏感头）会直接失败。构造 ONNX `float16` 输入张量时，须用 IEEE-754 半精度 `Uint16Array` 编码后通过 `Object.defineProperty(tensor, 'data', { value: u16, enumerable: true, configurable: true })` 恢复 `Uint16Array` 视图（且 CPU provider 较 CoreML 更稳、无 `Slice_2` 形状警告），改动后须用真实 ONNX 模型推理单测（`cos(A,A) = 100`）和 `proxyFetch` 重定向单测双核验。 [styleSimilarity.ts](../../server/services/styleSimilarity.ts) · [proxyFetch.ts](../../server/services/proxyFetch.ts) · [styleV2AndCsd.test.ts](../../server/services/__tests__/styleV2AndCsd.test.ts) · [proxyFetch.test.ts](../../server/services/__tests__/proxyFetch.test.ts)

Verified · Seen: 1× (2026-12-12)
