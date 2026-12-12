import { useMemo, useRef } from 'react'
import {
  AlertTriangle,
  ImagePlus,
  Loader2,
  Lock,
  Palette,
  Ruler,
  Upload,
  X,
} from 'lucide-react'
import {
  estimateImageUnitUsd,
  estimateSvgLayeringUnitUsd,
  formatUsdApprox,
  GEMINI_IMAGE_SIZE_PIXELS,
  UI_ASSET_PRESETS,
  UI_CATEGORY_META,
  type GeminiImageSize,
  type StylePack,
  type UiAsset,
  type UiAssetCategory,
  type UiOutputMode,
  type WorldMetricsSpec,
} from '@shared/types'
import type { JobRecord } from '@shared/jobs'
import { GenerateButton } from '@/components/GenerateButton'
import { ResolutionPicker, type ResolutionOption } from '@/components/ResolutionPicker'
import { getUiModeCostSummary } from '../uiHelpers'

export interface UploadedRefPreview {
  uploadId: string
  versionId?: string | null
  filename: string
  previewUrl: string
}

export interface UiParamsTabProps {
  asset: UiAsset
  allAssets: readonly UiAsset[]
  activeStylePack: StylePack | null
  worldMetrics: WorldMetricsSpec
  allowUiSvgLayering: boolean
  imageSize: GeminiImageSize
  onImageSizeChange: (size: GeminiImageSize) => void
  suiteRefAssetId: string
  onSuiteRefAssetIdChange: (id: string) => void
  referenceUpload: UploadedRefPreview | null
  uploadingRef: boolean
  onUploadReference: (file: File) => void | Promise<void>
  onClearReference: () => void
  uploadingAsset: boolean
  onUploadCustomAsset: (file: File) => void | Promise<void>
  demoMode: boolean
  generateJob: JobRecord | null
  activeJobs: readonly JobRecord[]
  submitting: boolean
  onPatchDraft: (patch: Partial<UiAsset>) => void
  onGenerate: () => void | Promise<void>
  onCancelJob: (jobId: string) => Promise<void>
  onOpenStyleLab: () => void
}

const UI_CATEGORIES: readonly UiAssetCategory[] = [
  'panel',
  'button',
  'bar_frame',
  'slot_frame',
] as const

export function UiParamsTab({
  asset,
  allAssets,
  activeStylePack,
  worldMetrics,
  allowUiSvgLayering,
  imageSize,
  onImageSizeChange,
  suiteRefAssetId,
  onSuiteRefAssetIdChange,
  referenceUpload,
  uploadingRef,
  onUploadReference,
  onClearReference,
  uploadingAsset,
  onUploadCustomAsset,
  demoMode,
  generateJob,
  activeJobs,
  submitting,
  onPatchDraft,
  onGenerate,
  onCancelJob,
  onOpenStyleLab,
}: UiParamsTabProps) {
  const refInputRef = useRef<HTMLInputElement>(null)
  const customUploadRef = useRef<HTMLInputElement>(null)

  const isPixelStyle = activeStylePack?.techSpecs.artRoute === 'pixel'
  const effectiveOutputMode: UiOutputMode =
    !allowUiSvgLayering && asset.outputMode === 'svg_layering' ? 'png_rgba' : asset.outputMode

  const costSummary = useMemo(
    () => getUiModeCostSummary(effectiveOutputMode, imageSize),
    [effectiveOutputMode, imageSize]
  )

  const resolutionOptions = useMemo<readonly ResolutionOption<GeminiImageSize>[]>(() => {
    const unitFn =
      effectiveOutputMode === 'svg_layering'
        ? estimateSvgLayeringUnitUsd
        : estimateImageUnitUsd
    return [
      {
        value: '1K',
        label: '1K',
        dimensionHint: `${GEMINI_IMAGE_SIZE_PIXELS['1K']}px`,
        description:
          effectiveOutputMode === 'svg_layering'
            ? '矢量分层 1K 底图（含高思考深度分层）'
            : '快速打样与常规 HUD 切图',
        badge: '推荐',
        unitCostUsd: unitFn('1K'),
      },
      {
        value: '2K',
        label: '2K',
        dimensionHint: `${GEMINI_IMAGE_SIZE_PIXELS['2K']}px`,
        description:
          effectiveOutputMode === 'svg_layering'
            ? '超清矢量分层（费用较高）'
            : '精细边框雕花与高分屏 Retina 母版',
        unitCostUsd: unitFn('2K'),
      },
    ]
  }, [effectiveOutputMode])

  const categoryPresets = useMemo(
    () => UI_ASSET_PRESETS.filter((p) => p.category === asset.category),
    [asset.category]
  )

  const suiteRefCandidates = useMemo(
    () => allAssets.filter((a) => a.id !== asset.id && Boolean(a.imageUrl)),
    [allAssets, asset.id]
  )

  const handleCategoryChange = (nextCategory: UiAssetCategory) => {
    const meta = UI_CATEGORY_META[nextCategory]
    onPatchDraft({
      category: nextCategory,
      aspectRatio: meta.aspectRatio,
      ...(!asset.imageUrl ? { sliceMargins: meta.defaultMargins } : {}),
    })
  }

  return (
    <div className="@container min-w-0 space-y-4">
      {/* L3 Screen-Space World Ruler */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 rounded-lg border border-sky-500/25 bg-sky-950/20 px-2.5 py-1.5 text-[10px] text-sky-200">
        <span className="inline-flex items-center gap-1 font-medium">
          <Ruler className="size-3 shrink-0 text-sky-300" aria-hidden="true" />
          <span>
            L3 标尺 {worldMetrics.uiRefWidth}×{worldMetrics.uiRefHeight}
          </span>
        </span>
        <span className="font-mono text-slate-300 tabular-nums">
          安全区 {Math.round(worldMetrics.iconFillRatio * 100)}%
        </span>
      </div>

      {/* Category Selector */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-xs">
          <span className="font-medium text-slate-200">UI 元件类别</span>
          <span className="font-mono text-[10px] text-slate-400">
            画幅 {UI_CATEGORY_META[asset.category].aspectRatio}
          </span>
        </div>
        <div
          role="radiogroup"
          aria-label="UI 元件类别"
          className="grid grid-cols-2 gap-1 rounded-lg border border-slate-800 bg-[#0D111A] p-1"
        >
          {UI_CATEGORIES.map((cat) => {
            const meta = UI_CATEGORY_META[cat]
            const active = asset.category === cat
            return (
              <button
                key={cat}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => handleCategoryChange(cat)}
                className={`cursor-pointer rounded-md px-2 py-1.5 text-[11px] font-semibold transition-colors ${
                  active
                    ? 'bg-sky-500/20 text-sky-100 ring-1 ring-sky-400/45'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {meta.shortLabel}
              </button>
            )
          })}
        </div>
        <p className="text-[10px] leading-relaxed text-slate-400">
          {UI_CATEGORY_META[asset.category].desc}
        </p>
      </div>

      {/* Output Pipeline Switch: Raster PNG vs Native SVG Layering (with Explicit Cost Diff) */}
      <div className="space-y-2 rounded-lg border border-slate-800 bg-[#0D111A] p-2.5">
        <div className="flex flex-wrap items-center justify-between gap-1.5 text-xs">
          <span className="font-medium text-slate-200">生成管线</span>
          {!allowUiSvgLayering && (
            <button
              type="button"
              onClick={onOpenStyleLab}
              className="inline-flex cursor-pointer items-center gap-0.5 text-[10px] font-medium text-amber-300 hover:text-amber-200"
            >
              <Palette className="size-2.5" aria-hidden="true" />
              <span>去风格实验室开启 SVG →</span>
            </button>
          )}
        </div>

        <div
          role="radiogroup"
          aria-label="UI 输出格式管线"
          className="grid grid-cols-2 gap-1.5"
        >
          <button
            type="button"
            role="radio"
            aria-checked={effectiveOutputMode === 'png_rgba'}
            onClick={() => onPatchDraft({ outputMode: 'png_rgba' })}
            className={`flex cursor-pointer flex-col items-start gap-0.5 rounded-md border p-2 text-left transition-colors ${
              effectiveOutputMode === 'png_rgba'
                ? 'border-sky-400/60 bg-sky-500/15 text-sky-100'
                : 'border-slate-800 bg-[#111622] text-slate-400 hover:border-slate-700 hover:text-slate-200'
            }`}
          >
            <span className="text-[11px] font-semibold">透明光栅 PNG</span>
            <span className="font-mono text-[10px] text-emerald-300 tabular-nums">
              {formatUsdApprox(costSummary.rasterUsd)} / 次
            </span>
          </button>

          <button
            type="button"
            role="radio"
            aria-checked={effectiveOutputMode === 'svg_layering'}
            disabled={!allowUiSvgLayering}
            onClick={() => {
              if (allowUiSvgLayering) onPatchDraft({ outputMode: 'svg_layering' })
            }}
            className={`flex flex-col items-start gap-0.5 rounded-md border p-2 text-left transition-colors ${
              !allowUiSvgLayering
                ? 'cursor-not-allowed border-slate-800/70 bg-[#0A0E17] text-slate-500 opacity-60'
                : effectiveOutputMode === 'svg_layering'
                  ? 'cursor-pointer border-indigo-400/65 bg-indigo-500/18 text-indigo-100'
                  : 'cursor-pointer border-slate-800 bg-[#111622] text-slate-400 hover:border-slate-700 hover:text-slate-200'
            }`}
          >
            <span className="inline-flex items-center gap-1 text-[11px] font-semibold">
              {!allowUiSvgLayering && <Lock className="size-2.5" aria-hidden="true" />}
              <span>矢量分层 SVG</span>
            </span>
            <span className="font-mono text-[10px] text-amber-300 tabular-nums">
              {formatUsdApprox(costSummary.svgUsd)}（约 {costSummary.ratio}×）
            </span>
          </button>
        </div>

        {effectiveOutputMode === 'svg_layering' ? (
          <div className="flex items-start gap-1.5 rounded border border-amber-500/35 bg-amber-500/10 px-2 py-1.5 text-[10px] leading-relaxed text-amber-100">
            <AlertTriangle className="mt-0.5 size-3 shrink-0 text-amber-300" aria-hidden="true" />
            <span>
              <strong>高思考消耗提示</strong>：`svg_layering` 后台任务输出带语义 `&lt;g&gt;`
              图层的可编辑 `.svg`（自动执行 L-015 外缘去白底），耗时约 3–5 分钟、参考费用约{' '}
              <strong>{formatUsdApprox(costSummary.svgUsd)}</strong>（约为光栅 PNG 的{' '}
              {costSummary.ratio} 倍）。
            </span>
          </div>
        ) : (
          <p className="text-[10px] leading-relaxed text-slate-400">
            {!allowUiSvgLayering && isPixelStyle
              ? '像素画风已自动锁定透明光栅 PNG，保留 100% 硬边缘像素格。'
              : '输出原生透明 RGBA PNG，速度更快且参考费用低，可直接切 9-Slice 进 Godot/Unity。'}
          </p>
        )}
      </div>

      {/* Commercial Presets */}
      <div className="space-y-1.5">
        <div className="text-[11px] font-medium text-slate-300">商用预设模板（点击填入）</div>
        <div className="flex flex-wrap gap-1.5">
          {categoryPresets.map((preset) => (
            <button
              key={preset.id}
              type="button"
              title={preset.desc}
              onClick={() =>
                onPatchDraft({
                  name: preset.label,
                  prompt: preset.prompt,
                  paletteNote: preset.paletteNote,
                })
              }
              className="cursor-pointer rounded-md border border-slate-800 bg-[#0D111A] px-2 py-1 text-[10px] font-medium text-slate-200 transition-colors hover:border-sky-400/55 hover:text-sky-100"
            >
              {preset.label}
            </button>
          ))}
        </div>
      </div>

      {/* Name */}
      <div className="space-y-1">
        <label htmlFor="ui-inspector-name" className="text-xs font-medium text-slate-300">
          组件名称
        </label>
        <input
          id="ui-inspector-name"
          type="text"
          value={asset.name}
          onChange={(e) => onPatchDraft({ name: e.target.value })}
          placeholder="例如：圣殿秘银对话框"
          className="w-full rounded-lg border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus:border-sky-400"
        />
      </div>

      {/* Prompt */}
      <div className="space-y-1">
        <label htmlFor="ui-inspector-prompt" className="text-xs font-medium text-slate-300">
          边框纹饰、材质与承字底面描述
        </label>
        <textarea
          id="ui-inspector-prompt"
          rows={4}
          value={asset.prompt}
          onChange={(e) => onPatchDraft({ prompt: e.target.value })}
          placeholder="描述四角纹饰与边框材质（系统自动锁定 0° 纯平面、零文字、9-Slice 拉伸安全边）"
          className="w-full resize-y rounded-lg border border-slate-800 bg-[#0D111A] px-2.5 py-2 text-xs leading-relaxed text-slate-100 outline-none focus:border-sky-400"
        />
      </div>

      {/* Palette Note */}
      <div className="space-y-1">
        <label htmlFor="ui-inspector-palette" className="text-xs font-medium text-slate-300">
          配色方案（可选 · 60-30-10）
        </label>
        <input
          id="ui-inspector-palette"
          type="text"
          value={asset.paletteNote ?? ''}
          onChange={(e) => onPatchDraft({ paletteNote: e.target.value })}
          placeholder="例如：深靛夜蓝承字底、冷银边框、淡金角饰"
          className="w-full rounded-lg border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus:border-sky-400"
        />
      </div>

      {/* Same-Suite Anchor Reference */}
      <div className="space-y-1">
        <label htmlFor="ui-inspector-suite-ref" className="text-xs font-medium text-slate-300">
          同套 UI 锚定参考（锁边框材质）
        </label>
        <select
          id="ui-inspector-suite-ref"
          value={suiteRefAssetId}
          onChange={(e) => onSuiteRefAssetIdChange(e.target.value)}
          className="w-full cursor-pointer rounded-lg border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus:border-sky-400"
        >
          <option value="">不叠加（仅跟随游戏锁定风格包）</option>
          {suiteRefCandidates.map((a) => (
            <option key={a.id} value={a.id}>
              [{UI_CATEGORY_META[a.category].shortLabel}] {a.name}
            </option>
          ))}
        </select>
      </div>

      {/* Reference Image Upload (`uploadFile` -> `referenceUploadId`) */}
      <div className="space-y-1.5 rounded-lg border border-slate-800 bg-[#0D111A] p-2.5">
        <div className="flex items-center justify-between gap-2 text-xs">
          <span className="font-medium text-slate-300">参考图上传（可选）</span>
          <input
            ref={refInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0]
              e.currentTarget.value = ''
              if (file) void onUploadReference(file)
            }}
          />
          <button
            type="button"
            disabled={demoMode || uploadingRef}
            onClick={() => refInputRef.current?.click()}
            className="inline-flex cursor-pointer items-center gap-1 rounded border border-slate-700 bg-[#111622] px-2 py-0.5 text-[11px] font-medium text-slate-200 hover:border-sky-400/50 disabled:cursor-not-allowed disabled:opacity-45"
          >
            {uploadingRef ? (
              <Loader2 className="size-3 animate-spin" aria-hidden="true" />
            ) : (
              <ImagePlus className="size-3 text-sky-300" aria-hidden="true" />
            )}
            <span>{referenceUpload ? '更换参考图' : '上传参考图'}</span>
          </button>
        </div>

        {referenceUpload ? (
          <div className="flex items-center gap-2 rounded-md border border-sky-500/35 bg-sky-500/10 p-1.5">
            <img
              src={referenceUpload.previewUrl}
              alt={referenceUpload.filename}
              className="size-10 shrink-0 rounded border border-slate-700 object-contain pixel-checker-sm"
            />
            <div className="min-w-0 flex-1">
              <div className="truncate text-[11px] font-medium text-sky-100">
                {referenceUpload.filename}
              </div>
              <div className="text-[10px] text-slate-400">生成时将随提示词一起送入参考</div>
            </div>
            <button
              type="button"
              aria-label="移除参考图"
              onClick={onClearReference}
              className="cursor-pointer rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          </div>
        ) : (
          <p className="text-[10px] text-slate-500">
            可上传草图或竞品边框结构参考，系统将保持其排版语言并转译为当前游戏画风。
          </p>
        )}
      </div>

      {/* Resolution Picker */}
      <ResolutionPicker
        value={imageSize}
        onChange={onImageSizeChange}
        options={resolutionOptions}
        label="出图分辨率"
        recommendedValue="1K"
      />

      {/* Primary GenerateButton */}
      <GenerateButton
        label={
          asset.imageUrl
            ? `重新生成${UI_CATEGORY_META[asset.category].shortLabel}${effectiveOutputMode === 'svg_layering' ? ' (SVG)' : ''}`
            : `生成${UI_CATEGORY_META[asset.category].shortLabel}${effectiveOutputMode === 'svg_layering' ? ' (SVG)' : ''}`
        }
        estimatedCostUsd={costSummary.activeUsd}
        demoMode={demoMode}
        job={generateJob}
        requestedLocks={asset.id ? [`ui:${asset.id}`] : undefined}
        activeJobs={activeJobs}
        submitting={submitting}
        disabled={!asset.prompt.trim()}
        disabledReason={!asset.prompt.trim() ? '请先填写 UI 边框与材质描述或点击上方预设' : null}
        onClick={onGenerate}
        onCancel={generateJob ? () => onCancelJob(generateJob.id) : undefined}
        fullWidth
      />

      {/* Local Upload ($0) */}
      <div className="border-t border-slate-800/80 pt-3">
        <input
          ref={customUploadRef}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/svg+xml"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0]
            e.currentTarget.value = ''
            if (file) void onUploadCustomAsset(file)
          }}
        />
        <button
          type="button"
          disabled={demoMode || uploadingAsset || !asset.id}
          onClick={() => customUploadRef.current?.click()}
          className="flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-slate-700/80 bg-[#0D111A] px-3 py-2 text-xs font-medium text-slate-200 transition-colors hover:border-sky-400/50 hover:text-white disabled:cursor-not-allowed disabled:opacity-45"
        >
          {uploadingAsset ? (
            <Loader2 className="size-3.5 animate-spin text-sky-300" aria-hidden="true" />
          ) : (
            <Upload className="size-3.5 text-sky-300" aria-hidden="true" />
          )}
          <span>{uploadingAsset ? '正在上传…' : '上传本地自绘 UI 图 ($0 · 存为新版本)'}</span>
        </button>
      </div>
    </div>
  )
}
