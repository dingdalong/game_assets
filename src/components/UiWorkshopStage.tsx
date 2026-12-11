import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  Archive,
  ArrowRight,
  Check,
  CheckCircle2,
  Code2,
  Download,
  Eye,
  FolderSync,
  Frame,
  Heart,
  Layers,
  Loader2,
  Lock,
  Palette,
  Pencil,
  Ruler,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trash2,
} from 'lucide-react'
import {
  DEFAULT_HD_STYLE_CAPABILITIES,
  DEFAULT_PIXEL_STYLE_CAPABILITIES,
  estimateImageUnitUsd,
  estimateSvgLayeringUnitUsd,
  formatUsdApprox,
  UI_ASSET_PRESETS,
  UI_CATEGORY_META,
  type GeminiImageSize,
  type ModularEquipmentPart,
  type NineSliceMargins,
  type PropIconAsset,
  type SceneProject,
  type StyleCapabilities,
  type StylePack,
  type SyncExportFilePayload,
  type UiAsset,
  type UiAssetCategory,
  type UiHudThemeBinding,
  type UiOutputMode,
  type WorldMetricsSpec,
} from '@shared/types'
import type { UiStep } from './HeaderBar'
import {
  buildGodot4StyleBoxTextureTres,
  buildUiPackExportFiles,
  drawNineSliceOnCanvas,
  exportUiPackZipBlob,
  getCroppedUiCanvas,
  renderButtonStateCanvas,
  resolvePixelNineSliceMargins,
  type UiButtonState,
} from '../lib/uiExport'
import type { PlayableCharacterRuntime } from '../lib/characterRuntime'
import { PlayableCharacterCanvas, type PlayableSceneBackdrop } from './PlayableCharacterCanvas'

interface UiWorkshopStageProps {
  activeStep: UiStep
  onStepChange: (step: UiStep) => void
  activeStylePack: StylePack | null
  capabilities?: StyleCapabilities
  onOpenStyleLab?: () => void
  uiAssets: UiAsset[]
  propAssets: PropIconAsset[]
  modularParts: ModularEquipmentPart[]
  activeScene: SceneProject
  activeCharacterRuntime: PlayableCharacterRuntime
  activeCharacterPreviewUrl?: string | null
  worldMetrics?: WorldMetricsSpec
  imageSize: GeminiImageSize
  onImageSizeChange: (size: GeminiImageSize) => void
  demoMode: boolean
  busy: boolean
  busyLabel: string
  onGenerateUi: (params: {
    name?: string
    category: UiAssetCategory
    outputMode: UiOutputMode
    prompt: string
    paletteNote?: string
    stylePackId?: string | null
    suiteRefAssetId?: string | null
    imageSize: GeminiImageSize
  }) => Promise<UiAsset | null>
  onAuditUi: (id: string) => Promise<UiAsset | null>
  onUpdateUi: (
    id: string,
    patch: Partial<Pick<UiAsset, 'name'>> & { sliceMargins?: Partial<NineSliceMargins> }
  ) => Promise<UiAsset | null>
  onDeleteUi: (id: string) => Promise<void>
  onSyncExportUi?: (files: SyncExportFilePayload[], subfolderSlug: string) => Promise<void>
  hudBinding?: UiHudThemeBinding
  onHudBindingChange?: (next: UiHudThemeBinding) => void
}

function triggerBlobDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1500)
}

/**
 * Reusable live 9-Slice Canvas box that draws a cropped UI asset at arbitrary `(width, height)`
 * without distorting its 4 corners, optionally applying one of the 4 engine button states.
 */
export function NineSliceBox({
  imageUrl,
  margins,
  width,
  height,
  pixelCrisp = false,
  buttonState = 'normal',
  cornerScale = 0.45,
  className = '',
  children,
}: {
  imageUrl?: string | null
  margins: NineSliceMargins
  width: number
  height: number
  pixelCrisp?: boolean
  buttonState?: UiButtonState
  cornerScale?: number
  className?: string
  children?: ReactNode
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !imageUrl) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    let cancelled = false
    void getCroppedUiCanvas(imageUrl, 1024, pixelCrisp)
      .then((cropped) => {
        if (cancelled) return
        const dpr = Math.min(2, Math.max(1, Math.round(window.devicePixelRatio || 1)))
        const bw = Math.max(4, Math.round(width * dpr))
        const bh = Math.max(4, Math.round(height * dpr))
        if (canvas.width !== bw) canvas.width = bw
        if (canvas.height !== bh) canvas.height = bh
        ctx.clearRect(0, 0, bw, bh)
        const src =
          buttonState === 'normal'
            ? cropped.canvas
            : renderButtonStateCanvas(cropped.canvas, buttonState)
        drawNineSliceOnCanvas(ctx, src, bw, bh, margins, {
          pixelCrisp,
          cornerScale: cornerScale * dpr,
        })
      })
      .catch(() => {})

    return () => {
      cancelled = true
    }
  }, [imageUrl, margins, width, height, pixelCrisp, buttonState, cornerScale])

  return (
    <div
      className={`relative select-none ${className}`}
      style={{ width, height }}
    >
      {imageUrl ? (
        <canvas
          ref={canvasRef}
          className={`${pixelCrisp ? 'pixel-crisp ' : ''}pointer-events-none absolute inset-0 h-full w-full`}
        />
      ) : (
        <div className="pointer-events-none absolute inset-0 rounded-lg border border-sky-400/35 bg-slate-950/80" />
      )}
      <div className="relative z-10 flex h-full w-full items-center justify-center">{children}</div>
    </div>
  )
}

export function UiWorkshopStage({
  activeStep,
  onStepChange,
  activeStylePack,
  capabilities,
  onOpenStyleLab,
  uiAssets,
  propAssets,
  modularParts,
  activeScene,
  activeCharacterRuntime,
  activeCharacterPreviewUrl,
  worldMetrics,
  imageSize,
  onImageSizeChange,
  demoMode,
  busy,
  busyLabel,
  onGenerateUi,
  onAuditUi,
  onUpdateUi,
  onDeleteUi,
  onSyncExportUi,
  hudBinding,
  onHudBindingChange,
}: UiWorkshopStageProps) {
  const activeStyleId = activeStylePack?.id || null
  const isPixelStyle = activeStylePack?.fusion.artRoute === 'pixel'
  const effectiveCapabilities =
    capabilities ??
    (isPixelStyle ? DEFAULT_PIXEL_STYLE_CAPABILITIES : DEFAULT_HD_STYLE_CAPABILITIES)
  const allowUiSvgLayering = effectiveCapabilities.allowUiSvgLayering
  const [category, setCategory] = useState<UiAssetCategory>('panel')
  const [outputMode, setOutputMode] = useState<UiOutputMode>('png_rgba')
  const unitCostLabel = formatUsdApprox(
    outputMode === 'svg_layering'
      ? estimateSvgLayeringUnitUsd(imageSize)
      : estimateImageUnitUsd(imageSize)
  )

  // Strictly enforce StyleCapabilities.allowUiSvgLayering
  useEffect(() => {
    if (!allowUiSvgLayering && outputMode === 'svg_layering') {
      setOutputMode('png_rgba')
    }
  }, [allowUiSvgLayering, outputMode])

  const visibleUiAssets = uiAssets

  // --- Step 1: Creation & 9-Slice Margin Calibrator ---
  const [uiName, setUiName] = useState('')
  const [uiPrompt, setUiPrompt] = useState('')
  const [paletteNote, setPaletteNote] = useState('')
  const [suiteRefAssetId, setSuiteRefAssetId] = useState<string>('')
  const [libraryFilter, setLibraryFilter] = useState<UiAssetCategory | 'all'>('all')
  const [selectedAssetId, setSelectedAssetId] = useState<string | null>(null)
  const [previewKind, setPreviewKind] = useState<'png' | 'svg'>('png')
  const [showSliceGuides, setShowSliceGuides] = useState(true)
  const [draftMargins, setDraftMargins] = useState<NineSliceMargins>(
    UI_CATEGORY_META.panel.defaultMargins
  )
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)

  // --- Step 2: 9-Slice Stretch Lab & Full-Game Live HUD Overlay ---
  const [previewSubTab, setPreviewSubTab] = useState<'nine_slice' | 'live_hud'>('nine_slice')
  const [stretchW, setStretchW] = useState(440)
  const [stretchH, setStretchH] = useState(148)
  const [interactiveBtnState, setInteractiveBtnState] = useState<UiButtonState>('normal')
  const [hpPct, setHpPct] = useState(82)
  const [hpTrailPct, setHpTrailPct] = useState(82)
  const [mpPct, setMpPct] = useState(66)
  const [showHudDialog, setShowHudDialog] = useState(true)
  const [editingUiName, setEditingUiName] = useState(false)
  const [draftUiName, setDraftUiName] = useState('')
  const [hudPanelId, setHudPanelId] = useState<string>(hudBinding?.panelId || '')
  const [hudButtonId, setHudButtonId] = useState<string>(hudBinding?.buttonId || '')
  const [hudBarId, setHudBarId] = useState<string>(hudBinding?.barFrameId || '')
  const [hudSlotId, setHudSlotId] = useState<string>(hudBinding?.slotFrameId || '')

  // Sync HUD bindings whenever active StylePack profile switches
  useEffect(() => {
    setHudPanelId(hudBinding?.panelId || '')
    setHudButtonId(hudBinding?.buttonId || '')
    setHudBarId(hudBinding?.barFrameId || '')
    setHudSlotId(hudBinding?.slotFrameId || '')
  }, [hudBinding?.panelId, hudBinding?.buttonId, hudBinding?.barFrameId, hudBinding?.slotFrameId])

  const updateHudBindingSlot = (slot: keyof UiHudThemeBinding, value: string) => {
    const next: UiHudThemeBinding = {
      panelId: hudPanelId || null,
      buttonId: hudButtonId || null,
      barFrameId: hudBarId || null,
      slotFrameId: hudSlotId || null,
      [slot]: value || null,
    }
    if (slot === 'panelId') setHudPanelId(value)
    else if (slot === 'buttonId') setHudButtonId(value)
    else if (slot === 'barFrameId') setHudBarId(value)
    else setHudSlotId(value)
    onHudBindingChange?.(next)
  }

  // --- Step 3: Godot / Unity Engine Export ---
  const [selectedExportIds, setSelectedExportIds] = useState<Record<string, boolean>>({})
  const [exportMaxDim, setExportMaxDim] = useState<256 | 512 | 1024>(512)
  const [includeButtonStates, setIncludeButtonStates] = useState(true)
  const [exporting, setExporting] = useState<'zip' | 'sync' | null>(null)

  // Smooth delayed HP damage-trail animation (commercial RPG juice!)
  useEffect(() => {
    if (hpTrailPct <= hpPct) {
      setHpTrailPct(hpPct)
      return
    }
    const timer = window.setTimeout(() => setHpTrailPct(hpPct), 380)
    return () => window.clearTimeout(timer)
  }, [hpPct, hpTrailPct])

  // Auto-select first UI asset
  useEffect(() => {
    if (selectedAssetId && uiAssets.some((a) => a.id === selectedAssetId)) return
    if (visibleUiAssets.length > 0) setSelectedAssetId(visibleUiAssets[0].id)
    else if (uiAssets.length > 0) setSelectedAssetId(uiAssets[0].id)
    else setSelectedAssetId(null)
  }, [uiAssets, visibleUiAssets, selectedAssetId])

  const selectedAsset = useMemo(
    () => uiAssets.find((a) => a.id === selectedAssetId) || null,
    [uiAssets, selectedAssetId]
  )

  useEffect(() => {
    if (!selectedAsset) return
    setDraftMargins(selectedAsset.sliceMargins)
    setEditingUiName(false)
    setDraftUiName(selectedAsset.name)
    setPreviewKind('png')
    // Set sensible initial stretch dimensions per category
    if (selectedAsset.category === 'panel') {
      setStretchW(460)
      setStretchH(168)
    } else if (selectedAsset.category === 'button') {
      setStretchW(240)
      setStretchH(64)
    } else if (selectedAsset.category === 'bar_frame') {
      setStretchW(320)
      setStretchH(46)
    } else {
      setStretchW(84)
      setStretchH(84)
    }
  }, [selectedAsset?.id])

  // Auto-populate HUD slots with best matching assets per category
  const panels = useMemo(() => uiAssets.filter((a) => a.category === 'panel'), [uiAssets])
  const buttons = useMemo(() => uiAssets.filter((a) => a.category === 'button'), [uiAssets])
  const bars = useMemo(() => uiAssets.filter((a) => a.category === 'bar_frame'), [uiAssets])
  const slots = useMemo(() => uiAssets.filter((a) => a.category === 'slot_frame'), [uiAssets])

  useEffect(() => {
    if (!hudPanelId && panels[0]) setHudPanelId(panels[0].id)
    if (!hudButtonId && buttons[0]) setHudButtonId(buttons[0].id)
    if (!hudBarId && bars[0]) setHudBarId(bars[0].id)
    if (!hudSlotId && slots[0]) setHudSlotId(slots[0].id)
  }, [panels, buttons, bars, slots, hudPanelId, hudButtonId, hudBarId, hudSlotId])

  const hudPanel = panels.find((a) => a.id === hudPanelId) || panels[0] || null
  const hudButton = buttons.find((a) => a.id === hudButtonId) || buttons[0] || null
  const hudBar = bars.find((a) => a.id === hudBarId) || bars[0] || null
  const hudSlot = slots.find((a) => a.id === hudSlotId) || slots[0] || null

  // Collect real skill/potion/equipment icons from Phase 4 & Phase 2 for the Live HUD 1-6 action bar!
  const hudHotbarIcons = useMemo(() => {
    const out: { id: string; name: string; imageUrl: string; fullBleed: boolean }[] = []
    for (const p of propAssets) {
      if (p.category === 'skill_icon' && p.imageUrl) {
        out.push({
          id: p.id,
          name: p.name,
          imageUrl: p.imageUrl,
          fullBleed: p.framing === 'full_bleed',
        })
      }
    }
    for (const p of propAssets) {
      if (p.category === 'inventory_icon' && p.imageUrl) {
        out.push({ id: p.id, name: p.name, imageUrl: p.imageUrl, fullBleed: false })
      }
    }
    for (const part of modularParts) {
      if (part.imageUrl) {
        out.push({ id: part.id, name: part.name, imageUrl: part.imageUrl, fullBleed: false })
      }
    }
    return out.slice(0, 6)
  }, [propAssets, modularParts])

  // Playable scene backdrop for Step 2B Full-Game HUD Preview (reuses Phase 3 scene layers/tile/master!)
  const hudBackdrop: PlayableSceneBackdrop = useMemo(() => {
    if (activeScene.layers.length > 0) {
      return { kind: 'scene_layers', layers: activeScene.layers, isPixelStyle }
    }
    if (activeScene.masterUrl) {
      return { kind: 'master_image', imageUrl: activeScene.masterUrl, isPixelStyle }
    }
    return { kind: 'tile', tileUrl: activeScene.tileUrl || '', isPixelStyle }
  }, [activeScene.layers, activeScene.masterUrl, activeScene.tileUrl, isPixelStyle])

  // Step 3: Default select all UI assets
  useEffect(() => {
    if (activeStep !== 'export') return
    setSelectedExportIds((prev) => {
      if (Object.keys(prev).length > 0) return prev
      const next: Record<string, boolean> = {}
      for (const a of uiAssets) next[a.id] = true
      return next
    })
  }, [activeStep, uiAssets])

  const selectedExportAssets = useMemo(
    () => uiAssets.filter((a) => selectedExportIds[a.id]),
    [uiAssets, selectedExportIds]
  )

  const sampleGodotTres = useMemo(() => {
    const sample = selectedExportAssets[0] || selectedAsset
    if (!sample) return ''
    const pm = resolvePixelNineSliceMargins(exportMaxDim, Math.round(exportMaxDim * 0.75), sample.sliceMargins)
    return buildGodot4StyleBoxTextureTres({
      textureFilename: `ui/${sample.id}.png`,
      pixelMargins: pm,
      contentPaddingPx: sample.category === 'panel' ? 16 : 8,
    })
  }, [selectedExportAssets, selectedAsset, exportMaxDim])

  const categoryPresets = useMemo(
    () => UI_ASSET_PRESETS.filter((p) => p.category === category),
    [category]
  )

  const filteredLibrary = useMemo(
    () =>
      libraryFilter === 'all'
        ? visibleUiAssets
        : visibleUiAssets.filter((a) => a.category === libraryFilter),
    [visibleUiAssets, libraryFilter]
  )

  const applyPreset = (preset: (typeof UI_ASSET_PRESETS)[number]) => {
    setUiName(preset.label)
    setUiPrompt(preset.prompt)
    setPaletteNote(preset.paletteNote)
  }

  const handleGenerateClick = async () => {
    if (!uiPrompt.trim()) return
    const created = await onGenerateUi({
      name: uiName.trim() || uiPrompt.trim().slice(0, 14),
      category,
      outputMode,
      prompt: uiPrompt.trim(),
      paletteNote: paletteNote.trim() || undefined,
      stylePackId: activeStyleId,
      suiteRefAssetId: suiteRefAssetId || null,
      imageSize,
    })
    if (created) {
      setSelectedAssetId(created.id)
      setPreviewKind(created.svgUrl ? 'svg' : 'png')
    }
  }

  const handleSaveMargins = async () => {
    if (!selectedAsset) return
    await onUpdateUi(selectedAsset.id, { sliceMargins: draftMargins })
  }

  const handleDownloadUiZip = async () => {
    if (selectedExportAssets.length === 0) return
    setExporting('zip')
    try {
      const blob = await exportUiPackZipBlob({
        assets: selectedExportAssets,
        maxDim: exportMaxDim,
        includeButtonStates,
      })
      triggerBlobDownload(blob, `pixelforge_ui_theme_${selectedExportAssets.length}items.zip`)
    } finally {
      setExporting(null)
    }
  }

  const handleSyncExportUiPack = async () => {
    if (!onSyncExportUi || selectedExportAssets.length === 0) return
    setExporting('sync')
    try {
      const files = await buildUiPackExportFiles({
        assets: selectedExportAssets,
        maxDim: exportMaxDim,
        includeButtonStates,
      })
      await onSyncExportUi(files, 'ui_theme_pack')
    } finally {
      setExporting(null)
    }
  }

  return (
    <div className="space-y-5">
      {demoMode && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200">
          <span>
            当前为「演示模式」，可免费测试九宫格拉伸、全工坊实景 HUD 叠层与 Godot/Unity
            导出；如需调用 Nano Banana 3 生成新 UI 组件或矢量 SVG，请在左下角切换「AI 实时」。
          </span>
        </div>
      )}

      {/* ==================== STEP 1: CREATE UI ASSETS & CALIBRATE 9-SLICE ==================== */}
      {activeStep === 'create' && (
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
          {/* Left: 4-Category UI Generator */}
          <section className="space-y-4 rounded-xl border border-slate-800/90 bg-[#111622] p-4 xl:col-span-5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Frame className="h-4 w-4 text-sky-300" aria-hidden="true" />
                <h1 className="text-sm font-semibold text-white">创作 9-Slice 游戏 UI 组件</h1>
              </div>
              <span className="rounded bg-sky-500/15 px-2 py-0.5 text-[10px] font-semibold text-sky-200">
                步骤 1 / 3
              </span>
            </div>

            {worldMetrics && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-sky-500/25 bg-sky-950/20 px-3 py-1.5 text-[11px] text-sky-200">
                <span className="inline-flex items-center gap-1.5 font-medium">
                  <Ruler className="h-3.5 w-3.5 text-sky-300" aria-hidden="true" />
                  <span>
                    L3 屏幕空间标尺：{worldMetrics.uiRefWidth}×{worldMetrics.uiRefHeight}
                  </span>
                </span>
                <span className="font-mono text-[10px] text-slate-300 tabular-nums">
                  图标安全区 {Math.round(worldMetrics.iconFillRatio * 100)}% · 与世界 PPU 独立解耦
                </span>
              </div>
            )}

            {/* 4-Category Selector */}
            <div
              role="tablist"
              aria-label="UI 组件品类"
              className="grid grid-cols-2 gap-1 rounded-lg border border-slate-800 bg-[#0D111A] p-1 sm:grid-cols-4"
            >
              {(['panel', 'button', 'bar_frame', 'slot_frame'] as UiAssetCategory[]).map((cat) => {
                const meta = UI_CATEGORY_META[cat]
                const active = category === cat
                return (
                  <button
                    key={cat}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setCategory(cat)}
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

            <p className="rounded-lg border border-slate-800/80 bg-[#0D111A] px-3 py-2 text-[11px] leading-relaxed text-slate-300">
              {UI_CATEGORY_META[category].desc}
            </p>

            {/* Dual Output Engine Switch: PNG RGBA vs Nano Banana 3 Native SVG Layering (Capability-Gated) */}
            <div className="space-y-1.5 rounded-lg border border-slate-800 bg-[#0D111A] p-2.5">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-medium text-slate-200">输出格式管线</span>
                {allowUiSvgLayering ? (
                  <div className="inline-flex gap-1 rounded-md border border-slate-800 bg-[#111622] p-0.5 text-[11px]">
                    <button
                      type="button"
                      aria-pressed={outputMode === 'png_rgba'}
                      onClick={() => setOutputMode('png_rgba')}
                      className={`cursor-pointer rounded px-2 py-0.5 font-medium ${
                        outputMode === 'png_rgba'
                          ? 'bg-sky-500/20 text-sky-100'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      透明光栅 PNG
                    </button>
                    <button
                      type="button"
                      aria-pressed={outputMode === 'svg_layering'}
                      title="生成带命名 <g> 图层的可编辑矢量 SVG（约 3–5 分钟）"
                      onClick={() => setOutputMode('svg_layering')}
                      className={`cursor-pointer rounded px-2 py-0.5 font-medium ${
                        outputMode === 'svg_layering'
                          ? 'bg-indigo-500/25 text-indigo-100'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      矢量分层 SVG
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center gap-2">
                    <span className="inline-flex items-center gap-1 rounded bg-sky-500/15 px-2 py-0.5 text-[11px] font-medium text-sky-200">
                      <Lock className="h-2.5 w-2.5" aria-hidden="true" />
                      <span>透明光栅 PNG</span>
                    </span>
                    {onOpenStyleLab && (
                      <button
                        type="button"
                        onClick={onOpenStyleLab}
                        className="inline-flex cursor-pointer items-center gap-0.5 text-[10px] font-medium text-amber-300 hover:text-amber-200"
                      >
                        <Palette className="h-2.5 w-2.5" aria-hidden="true" />
                        <span>开启 SVG →</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
              <p className="text-[10px] text-slate-400">
                {outputMode === 'svg_layering'
                  ? '调用 Nano Banana 3 后台任务原生 svg_layering，同时输出带语义命名 <g> 的可编辑矢量 .svg 与预览图（约 3–5 分钟 · 思考消耗较高）'
                  : !allowUiSvgLayering
                    ? isPixelStyle
                      ? '像素路线已自动锁定为透明光栅 PNG，100% 保留硬边缘像素格，直接切 9-Slice 进 Godot/Unity'
                      : '当前风格包未开放「UI 矢量分层 SVG」能力，默认输出透明光栅 PNG（可随时去风格实验室开启）'
                    : '输出原生透明底 RGBA PNG，最还原手绘/赛璐璐/像素材质质感，直接切 9-Slice 进 Godot/Unity'}
              </p>
            </div>

            {/* Commercial Presets */}
            <div className="space-y-1.5">
              <div className="text-xs font-medium text-slate-300">商用 UI 预设模板（点击填入）</div>
              <div className="flex flex-wrap gap-1.5">
                {categoryPresets.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => applyPreset(preset)}
                    title={preset.desc}
                    className="cursor-pointer rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1 text-[11px] font-medium text-slate-200 transition-colors hover:border-sky-400/55 hover:text-sky-100"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Name & Suite Co-Reference */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label htmlFor="ui-name-input" className="text-xs font-medium text-slate-300">
                  组件名称
                </label>
                <input
                  id="ui-name-input"
                  type="text"
                  value={uiName}
                  onChange={(e) => setUiName(e.target.value)}
                  placeholder="例如：圣殿秘银对话框"
                  className="w-full rounded-lg border border-slate-800 bg-[#0D111A] px-3 py-1.5 text-xs text-slate-100 outline-none focus:border-sky-400"
                />
              </div>

              <div className="space-y-1">
                <label htmlFor="ui-suite-ref" className="text-xs font-medium text-slate-300">
                  同套 UI 锚定参考（锁边框材质）
                </label>
                <select
                  id="ui-suite-ref"
                  value={suiteRefAssetId}
                  onChange={(e) => setSuiteRefAssetId(e.target.value)}
                  className="w-full cursor-pointer rounded-lg border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus:border-sky-400"
                >
                  <option value="">不叠加（仅跟随顶部画风包）</option>
                  {uiAssets.map((a) => (
                    <option key={a.id} value={a.id}>
                      [{UI_CATEGORY_META[a.category].shortLabel}] {a.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Design Prompt */}
            <div className="space-y-1">
              <label htmlFor="ui-prompt-textarea" className="text-xs font-medium text-slate-300">
                边框纹饰、材质与承字底面描述
              </label>
              <textarea
                id="ui-prompt-textarea"
                rows={3}
                value={uiPrompt}
                onChange={(e) => setUiPrompt(e.target.value)}
                placeholder="描述四角纹饰与边框材质（系统会自动锁定 0° 纯平面、无内部文字与 9-Slice 拉伸安全边）"
                className="w-full resize-none rounded-lg border border-slate-800 bg-[#0D111A] px-3 py-2 text-xs leading-relaxed text-slate-100 outline-none focus:border-sky-400"
              />
            </div>

            {/* Palette */}
            <div className="space-y-1">
              <label htmlFor="ui-palette-input" className="text-xs font-medium text-slate-300">
                配色方案（可选 · 60-30-10）
              </label>
              <input
                id="ui-palette-input"
                type="text"
                value={paletteNote}
                onChange={(e) => setPaletteNote(e.target.value)}
                placeholder="例如：深靛夜蓝承字底、冷银边框、淡金角饰"
                className="w-full rounded-lg border border-slate-800 bg-[#0D111A] px-3 py-1.5 text-xs text-slate-100 outline-none focus:border-sky-400"
              />
            </div>

            {/* Resolution + Generate Action */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/80 pt-3">
              <div className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-[#0D111A] p-0.5 text-[11px]">
                {(['1K', '2K'] as GeminiImageSize[]).map((sz) => (
                  <button
                    key={sz}
                    type="button"
                    aria-pressed={imageSize === sz}
                    onClick={() => onImageSizeChange(sz)}
                    className={`cursor-pointer rounded px-2.5 py-1 font-mono font-semibold ${
                      imageSize === sz
                        ? 'bg-sky-500/20 text-sky-100'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {sz}
                  </button>
                ))}
              </div>

              <button
                type="button"
                disabled={busy || demoMode || !uiPrompt.trim()}
                onClick={() => void handleGenerateClick()}
                className="inline-flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-sky-500 px-4 py-2 text-xs font-semibold text-slate-950 transition-colors hover:bg-sky-400 disabled:cursor-not-allowed disabled:opacity-45"
              >
                {busy ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    <span>{busyLabel || '正在生成…'}</span>
                  </>
                ) : (
                  <>
                    <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>
                      生成{UI_CATEGORY_META[category].shortLabel}
                      {outputMode === 'svg_layering' ? ' (SVG)' : ''} ({unitCostLabel})
                    </span>
                  </>
                )}
              </button>
            </div>
          </section>

          {/* Right: 9-Slice Margin Calibrator + Vision Audit + Library */}
          <section className="space-y-4 rounded-xl border border-slate-800/90 bg-[#111622] p-4 xl:col-span-7">
            {selectedAsset ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    {editingUiName ? (
                      <div className="flex items-center gap-1">
                        <input
                          type="text"
                          autoFocus
                          value={draftUiName}
                          onChange={(e) => setDraftUiName(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && draftUiName.trim()) {
                              setEditingUiName(false)
                              void onUpdateUi(selectedAsset.id, { name: draftUiName.trim() })
                            }
                            if (e.key === 'Escape') setEditingUiName(false)
                          }}
                          className="rounded border border-sky-400/70 bg-[#0D111A] px-2 py-0.5 text-sm text-white outline-none"
                        />
                        <button
                          type="button"
                          aria-label="保存 UI 组件名称"
                          onClick={() => {
                            if (!draftUiName.trim()) return
                            setEditingUiName(false)
                            void onUpdateUi(selectedAsset.id, { name: draftUiName.trim() })
                          }}
                          className="cursor-pointer rounded bg-sky-500 p-1 text-slate-950 hover:bg-sky-400"
                        >
                          <Check className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    ) : (
                      <div className="flex items-center gap-1.5">
                        <h2 className="text-sm font-semibold text-white">{selectedAsset.name}</h2>
                        <button
                          type="button"
                          aria-label={`重命名 UI 组件 ${selectedAsset.name}`}
                          title="重命名组件"
                          onClick={() => {
                            setDraftUiName(selectedAsset.name)
                            setEditingUiName(true)
                          }}
                          className="cursor-pointer rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
                        >
                          <Pencil className="h-3 w-3" aria-hidden="true" />
                        </button>
                      </div>
                    )}
                    <span className="rounded border border-sky-500/35 bg-sky-500/12 px-2 py-0.5 text-[10px] font-semibold text-sky-200">
                      {UI_CATEGORY_META[selectedAsset.category].shortLabel}
                    </span>
                    {selectedAsset.svgUrl && (
                      <span className="rounded border border-indigo-500/40 bg-indigo-500/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-indigo-200">
                        SVG 分层{selectedAsset.svgGroupCount ? ` · ${selectedAsset.svgGroupCount} 组` : ''}
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      disabled={busy || demoMode}
                      onClick={() => void onAuditUi(selectedAsset.id)}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-700 bg-[#0D111A] px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:border-cyan-400/50 hover:text-cyan-100 disabled:opacity-45"
                    >
                      <ShieldCheck className="h-3 w-3 text-cyan-300" aria-hidden="true" />
                      <span>AI 9-Slice 体检 (~$0.001)</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onStepChange('preview')}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-sky-400/50 bg-sky-500/15 px-2.5 py-1 text-[11px] font-semibold text-sky-100 hover:bg-sky-500/25"
                    >
                      <span>去拉伸与实景 HUD 验收</span>
                      <ArrowRight className="h-3 w-3" aria-hidden="true" />
                    </button>
                  </div>
                </div>

                {/* Vision Audit Banner */}
                {selectedAsset.lastAudit && (
                  <div
                    className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border p-2.5 text-xs ${
                      selectedAsset.lastAudit.passed
                        ? 'border-emerald-500/35 bg-emerald-500/8'
                        : 'border-amber-500/35 bg-amber-500/8'
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2 text-slate-100">
                      <CheckCircle2
                        className={`h-4 w-4 shrink-0 ${
                          selectedAsset.lastAudit.passed ? 'text-emerald-300' : 'text-amber-300'
                        }`}
                        aria-hidden="true"
                      />
                      <span className="truncate">{selectedAsset.lastAudit.summary}</span>
                    </div>
                    <div className="flex shrink-0 flex-wrap items-center gap-1.5 font-mono text-[10px] tabular-nums">
                      <span className="rounded bg-slate-950/75 px-1.5 py-0.5 text-sky-200">
                        正视 {selectedAsset.lastAudit.orthographicFlatnessScore}
                      </span>
                      <span className="rounded bg-slate-950/75 px-1.5 py-0.5 text-emerald-200">
                        承字 {selectedAsset.lastAudit.textContrastScore}
                      </span>
                      <span className="rounded bg-slate-950/75 px-1.5 py-0.5 text-cyan-200">
                        九宫格 {selectedAsset.lastAudit.nineSliceReadinessScore}
                      </span>
                      <span className="rounded bg-slate-950/75 px-1.5 py-0.5 text-indigo-200">
                        画风 {selectedAsset.lastAudit.styleCohesionScore}
                      </span>
                    </div>
                  </div>
                )}

                {/* Preview with Live Interactive 9-Slice Guide Lines */}
                <div className="grid grid-cols-1 gap-4 md:grid-cols-12">
                  <div className="space-y-2 md:col-span-7">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                      <div className="flex items-center gap-1.5">
                        <label className="flex cursor-pointer items-center gap-1 text-slate-300">
                          <input
                            type="checkbox"
                            checked={showSliceGuides}
                            onChange={(e) => setShowSliceGuides(e.target.checked)}
                            className="accent-sky-400"
                          />
                          <span>显示 9-Slice 切线</span>
                        </label>
                      </div>
                      {selectedAsset.svgUrl && (
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            aria-pressed={previewKind === 'png'}
                            onClick={() => setPreviewKind('png')}
                            className={`cursor-pointer rounded border px-2 py-0.5 ${
                              previewKind === 'png'
                                ? 'border-sky-400/70 bg-sky-500/20 text-sky-100'
                                : 'border-slate-800 bg-[#0D111A] text-slate-400'
                            }`}
                          >
                            PNG 预览
                          </button>
                          <button
                            type="button"
                            aria-pressed={previewKind === 'svg'}
                            onClick={() => setPreviewKind('svg')}
                            className={`cursor-pointer rounded border px-2 py-0.5 ${
                              previewKind === 'svg'
                                ? 'border-indigo-400/70 bg-indigo-500/20 text-indigo-100'
                                : 'border-slate-800 bg-[#0D111A] text-slate-400'
                            }`}
                          >
                            SVG 矢量
                          </button>
                          <a
                            href={selectedAsset.svgUrl}
                            download={`${selectedAsset.id}.svg`}
                            className="inline-flex items-center gap-1 rounded border border-indigo-400/50 bg-indigo-500/15 px-2 py-0.5 text-indigo-100 hover:bg-indigo-500/25"
                          >
                            <Download className="h-2.5 w-2.5" aria-hidden="true" />
                            <span>.SVG</span>
                          </a>
                        </div>
                      )}
                    </div>

                    <div className="relative flex aspect-4/3 items-center justify-center overflow-hidden rounded-lg border border-slate-800 pixel-checker p-4">
                      <div className="relative inline-flex max-h-full max-w-full items-center justify-center">
                        <img
                          src={
                            previewKind === 'svg' && selectedAsset.svgUrl
                              ? selectedAsset.svgUrl
                              : selectedAsset.imageUrl
                          }
                          alt={selectedAsset.name}
                          className={`max-h-[260px] max-w-full object-contain ${
                            selectedAsset.isPixelStyle ? 'pixel-crisp' : ''
                          }`}
                        />
                        {showSliceGuides && (
                          <div className="pointer-events-none absolute inset-0">
                            <div
                              className="absolute inset-y-0 border-l border-dashed border-cyan-400/90"
                              style={{ left: `${draftMargins.left * 100}%` }}
                            />
                            <div
                              className="absolute inset-y-0 border-l border-dashed border-cyan-400/90"
                              style={{ right: `${draftMargins.right * 100}%` }}
                            />
                            <div
                              className="absolute inset-x-0 border-t border-dashed border-amber-400/90"
                              style={{ top: `${draftMargins.top * 100}%` }}
                            />
                            <div
                              className="absolute inset-x-0 border-t border-dashed border-amber-400/90"
                              style={{ bottom: `${draftMargins.bottom * 100}%` }}
                            />
                          </div>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* 9-Slice Margin Calibrator Controls */}
                  <div className="space-y-3 rounded-lg border border-slate-800 bg-[#0D111A] p-3 md:col-span-5">
                    <div className="flex items-center justify-between">
                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-white">
                        <SlidersHorizontal className="h-3.5 w-3.5 text-sky-300" aria-hidden="true" />
                        <span>9-Slice 切线标定</span>
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setDraftMargins(UI_CATEGORY_META[selectedAsset.category].defaultMargins)
                        }
                        className="cursor-pointer text-[10px] text-slate-400 hover:text-sky-300"
                      >
                        重置推荐
                      </button>
                    </div>

                    <div className="space-y-2 text-[11px]">
                      {(
                        [
                          { key: 'left', label: '左角宽 (L)' },
                          { key: 'right', label: '右角宽 (R)' },
                          { key: 'top', label: '上边高 (T)' },
                          { key: 'bottom', label: '下边高 (B)' },
                        ] as const
                      ).map((item) => (
                        <label key={item.key} className="block space-y-0.5">
                          <div className="flex justify-between text-slate-300">
                            <span>{item.label}</span>
                            <span className="font-mono text-sky-300 tabular-nums">
                              {Math.round(draftMargins[item.key] * 100)}%
                            </span>
                          </div>
                          <input
                            type="range"
                            min={0.05}
                            max={0.42}
                            step={0.01}
                            value={draftMargins[item.key]}
                            onChange={(e) =>
                              setDraftMargins((prev) => ({
                                ...prev,
                                [item.key]: Number(e.target.value),
                              }))
                            }
                          />
                        </label>
                      ))}
                    </div>

                    <button
                      type="button"
                      onClick={() => void handleSaveMargins()}
                      className="w-full cursor-pointer rounded-md border border-sky-400/50 bg-sky-500/18 py-1.5 text-xs font-semibold text-sky-100 hover:bg-sky-500/28"
                    >
                      保存切线到资产清单
                    </button>
                    <p className="text-[10px] leading-relaxed text-slate-400">
                      调整切线避开四角纹饰，确保第 2 步拉伸与导出 Godot `.tres` / Unity Border
                      像素精确对齐。
                    </p>
                  </div>
                </div>
              </>
            ) : (
              <div className="flex min-h-[260px] flex-col items-center justify-center rounded-lg border border-dashed border-slate-800 bg-[#0D111A] p-6 text-center">
                <Frame className="h-10 w-10 text-slate-600" aria-hidden="true" />
                <p className="mt-2 text-xs font-semibold text-slate-200">UI 组件库暂为空</p>
                <p className="mt-1 max-w-md text-[11px] text-slate-400">
                  先在左侧生成「九宫格弹窗面板」「游戏按钮」「血条外框」和「技能方槽」，然后进入第
                  2 步即可直接叠进女武神与古林遗迹的实景画面做全套 HUD 试玩验收！
                </p>
              </div>
            )}

            {/* Saved UI Library Grid */}
            <div className="space-y-2 border-t border-slate-800/80 pt-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-200">
                  已保存 UI 组件（{filteredLibrary.length}）
                </span>
                <div className="flex flex-wrap gap-1 text-[11px]">
                  {(
                    [
                      { id: 'all', label: '全部' },
                      { id: 'panel', label: '面板' },
                      { id: 'button', label: '按钮' },
                      { id: 'bar_frame', label: '血条' },
                      { id: 'slot_frame', label: '方槽' },
                    ] as const
                  ).map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      aria-pressed={libraryFilter === f.id}
                      onClick={() => setLibraryFilter(f.id)}
                      className={`cursor-pointer rounded border px-2 py-0.5 ${
                        libraryFilter === f.id
                          ? 'border-sky-400/60 bg-sky-500/18 text-sky-100'
                          : 'border-slate-800 bg-[#0D111A] text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
              </div>

              {filteredLibrary.length > 0 && (
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {filteredLibrary.map((asset) => {
                    const selected = selectedAssetId === asset.id
                    return (
                      <div
                        key={asset.id}
                        className={`group relative rounded-lg border p-2 transition-colors ${
                          selected
                            ? 'border-sky-400/75 bg-sky-500/12'
                            : 'border-slate-800 bg-[#0D111A] hover:border-slate-700'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => setSelectedAssetId(asset.id)}
                          className="flex w-full cursor-pointer flex-col items-center gap-1.5 text-left"
                        >
                          <div className="flex h-14 w-full items-center justify-center overflow-hidden rounded border border-slate-800 pixel-checker-sm p-1">
                            {asset.imageUrl && (
                              <img
                                src={asset.imageUrl}
                                alt={asset.name}
                                loading="lazy"
                                className={`max-h-full max-w-full object-contain ${
                                  asset.isPixelStyle ? 'pixel-crisp' : ''
                                }`}
                              />
                            )}
                          </div>
                          <div className="w-full truncate text-center text-[11px] font-semibold text-slate-100">
                            {asset.name}
                          </div>
                          <div className="flex items-center gap-1 text-[9px] text-slate-400">
                            <span>{UI_CATEGORY_META[asset.category].shortLabel}</span>
                            {asset.svgUrl && (
                              <span className="rounded bg-indigo-500/20 px-1 text-indigo-200">
                                SVG
                              </span>
                            )}
                          </div>
                        </button>

                        {confirmDeleteId === asset.id ? (
                          <div className="mt-1 flex items-center justify-center gap-1">
                            <button
                              type="button"
                              onClick={() => {
                                setConfirmDeleteId(null)
                                void onDeleteUi(asset.id)
                              }}
                              className="cursor-pointer rounded bg-rose-500 px-1.5 py-0.5 text-[10px] font-semibold text-white"
                            >
                              删
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="cursor-pointer rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300"
                            >
                              否
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            aria-label={`删除 ${asset.name}`}
                            onClick={() => setConfirmDeleteId(asset.id)}
                            className="absolute top-1.5 right-1.5 cursor-pointer rounded p-1 text-slate-500 opacity-0 transition-opacity group-hover:opacity-100 hover:bg-slate-800 hover:text-rose-300"
                          >
                            <Trash2 className="h-3 w-3" aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          </section>
        </div>
      )}

      {/* ==================== STEP 2: 9-SLICE STRETCH LAB & FULL-GAME LIVE HUD ==================== */}
      {activeStep === 'preview' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800/90 bg-[#111622] p-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <Eye className="h-4 w-4 text-sky-300" aria-hidden="true" />
                <h1 className="text-sm font-semibold text-white">
                  九宫格真实拉伸压力测试 & 全工坊实景 HUD 合体验收（本地 $0）
                </h1>
              </div>
              <p className="text-xs text-slate-400">
                实时验证九宫格四角不变形与按钮四态反馈，并将你的场景多层视差 + 角色 8 向跑动 + 道具技能图标
                + UI 血条/技能栏/对话框合体到一个真实可玩画面中验收！
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div
                role="tablist"
                aria-label="UI 验收模式切换"
                className="inline-flex rounded-lg border border-slate-800 bg-[#0D111A] p-1 text-xs"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={previewSubTab === 'nine_slice'}
                  onClick={() => setPreviewSubTab('nine_slice')}
                  className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1 font-semibold ${
                    previewSubTab === 'nine_slice'
                      ? 'bg-sky-500/20 text-sky-100 ring-1 ring-sky-400/45'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Frame className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>九宫格与 4 态压测</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={previewSubTab === 'live_hud'}
                  onClick={() => setPreviewSubTab('live_hud')}
                  className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1 font-semibold ${
                    previewSubTab === 'live_hud'
                      ? 'bg-sky-500/20 text-sky-100 ring-1 ring-sky-400/45'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Layers className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>全工坊实景 HUD 试玩</span>
                </button>
              </div>

              <button
                type="button"
                onClick={() => onStepChange('export')}
                className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-cyan-500/45 bg-cyan-500/15 px-3 py-2 text-xs font-semibold text-cyan-100 hover:bg-cyan-500/25"
              >
                <span>下一步：引擎主题导出</span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>

          {previewSubTab === 'nine_slice' ? (
            <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
              <section className="space-y-4 rounded-xl border border-slate-800/90 bg-[#111622] p-4 xl:col-span-8">
                {selectedAsset ? (
                  <>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-white">
                        实时 9-Slice 拉伸画布：{selectedAsset.name}（{stretchW}×{stretchH}px）
                      </span>
                      <div className="flex flex-wrap gap-1.5 text-[11px]">
                        <button
                          type="button"
                          onClick={() => {
                            setStretchW(260)
                            setStretchH(80)
                          }}
                          className="cursor-pointer rounded border border-slate-800 bg-[#0D111A] px-2 py-0.5 text-slate-300 hover:border-sky-400/50"
                        >
                          紧凑尺寸
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setStretchW(540)
                            setStretchH(160)
                          }}
                          className="cursor-pointer rounded border border-slate-800 bg-[#0D111A] px-2 py-0.5 text-slate-300 hover:border-sky-400/50"
                        >
                          宽对话框
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setStretchW(280)
                            setStretchH(260)
                          }}
                          className="cursor-pointer rounded border border-slate-800 bg-[#0D111A] px-2 py-0.5 text-slate-300 hover:border-sky-400/50"
                        >
                          竖长列表
                        </button>
                      </div>
                    </div>

                    <div className="pf-contain-widget flex min-h-[300px] items-center justify-center overflow-auto rounded-xl border border-slate-800 pixel-checker p-6">
                      {selectedAsset.category === 'panel' && (
                        <NineSliceBox
                          imageUrl={selectedAsset.imageUrl}
                          margins={draftMargins}
                          width={stretchW}
                          height={stretchH}
                          pixelCrisp={selectedAsset.isPixelStyle}
                        >
                          <div className="w-full space-y-1.5 px-7 py-5 text-left">
                            <div className="text-xs font-bold tracking-wide text-amber-200 drop-shadow">
                              {activeCharacterRuntime.name}
                            </div>
                            <p className="text-xs leading-relaxed text-slate-100 drop-shadow">
                              「晨雾古林深处的秘银宝箱已感应到圣光符文——拖动右侧宽高滑块，观察四角纹饰是否始终保持锐利不变形。」
                            </p>
                          </div>
                        </NineSliceBox>
                      )}

                      {selectedAsset.category === 'button' && (
                        <div className="space-y-5">
                          <div className="flex flex-col items-center gap-2">
                            <span className="text-[11px] text-slate-400">
                              实时交互测试（悬停 / 按下体验反馈）
                            </span>
                            <button
                              type="button"
                              onPointerEnter={() => setInteractiveBtnState('hover')}
                              onPointerLeave={() => setInteractiveBtnState('normal')}
                              onPointerDown={() => setInteractiveBtnState('pressed')}
                              onPointerUp={() => setInteractiveBtnState('hover')}
                              className="cursor-pointer border-0 bg-transparent p-0"
                            >
                              <NineSliceBox
                                imageUrl={selectedAsset.imageUrl}
                                margins={draftMargins}
                                width={stretchW}
                                height={stretchH}
                                pixelCrisp={selectedAsset.isPixelStyle}
                                buttonState={interactiveBtnState}
                              >
                                <span className="text-sm font-bold tracking-wider text-white drop-shadow">
                                  开启圣殿冒险
                                </span>
                              </NineSliceBox>
                            </button>
                          </div>

                          {/* 4 Standard Engine States Side-by-Side */}
                          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                            {(
                              [
                                { st: 'normal', label: 'Normal 常态' },
                                { st: 'hover', label: 'Hover 悬停' },
                                { st: 'pressed', label: 'Pressed 按下' },
                                { st: 'disabled', label: 'Disabled 禁用' },
                              ] as const
                            ).map((item) => (
                              <div key={item.st} className="flex flex-col items-center gap-1.5">
                                <NineSliceBox
                                  imageUrl={selectedAsset.imageUrl}
                                  margins={draftMargins}
                                  width={142}
                                  height={46}
                                  pixelCrisp={selectedAsset.isPixelStyle}
                                  buttonState={item.st}
                                >
                                  <span
                                    className={`text-[11px] font-bold drop-shadow ${
                                      item.st === 'disabled' ? 'text-slate-400' : 'text-white'
                                    }`}
                                  >
                                    确认
                                  </span>
                                </NineSliceBox>
                                <span className="font-mono text-[10px] text-slate-400">
                                  {item.label}
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {selectedAsset.category === 'bar_frame' && (
                        <div className="space-y-4">
                          <div className="relative" style={{ width: stretchW, height: stretchH }}>
                            {/* Dynamic HP Fill + Delayed White Damage Trail inside recessed track */}
                            <div
                              className="absolute overflow-hidden rounded-sm bg-slate-950/85"
                              style={{
                                left: `${Math.max(5, draftMargins.left * 42)}%`,
                                right: `${Math.max(5, draftMargins.right * 42)}%`,
                                top: `${Math.max(16, draftMargins.top * 75)}%`,
                                bottom: `${Math.max(16, draftMargins.bottom * 75)}%`,
                              }}
                            >
                              <div
                                className="absolute inset-y-0 left-0 bg-amber-200/90 transition-[width] duration-300"
                                style={{ width: `${hpTrailPct}%` }}
                              />
                              <div
                                className="absolute inset-y-0 left-0 bg-gradient-to-b from-rose-400 via-rose-500 to-rose-700 transition-[width] duration-150"
                                style={{ width: `${hpPct}%` }}
                              />
                            </div>
                            <NineSliceBox
                              imageUrl={selectedAsset.imageUrl}
                              margins={draftMargins}
                              width={stretchW}
                              height={stretchH}
                              pixelCrisp={selectedAsset.isPixelStyle}
                              className="pointer-events-none"
                            >
                              <span className="font-mono text-xs font-bold text-white drop-shadow tabular-nums">
                                HP {hpPct * 12} / 1200
                              </span>
                            </NineSliceBox>
                          </div>

                          <div className="flex flex-wrap items-center justify-center gap-2">
                            <button
                              type="button"
                              onClick={() => setHpPct((v) => Math.max(0, v - 25))}
                              className="cursor-pointer rounded-md border border-rose-500/45 bg-rose-500/18 px-3 py-1 text-xs font-semibold text-rose-100 hover:bg-rose-500/28"
                            >
                              模拟受击 (-25%)
                            </button>
                            <button
                              type="button"
                              onClick={() => setHpPct(100)}
                              className="cursor-pointer rounded-md border border-emerald-500/45 bg-emerald-500/18 px-3 py-1 text-xs font-semibold text-emerald-100 hover:bg-emerald-500/28"
                            >
                              回满生命
                            </button>
                          </div>
                        </div>
                      )}

                      {selectedAsset.category === 'slot_frame' && (
                        <div className="flex flex-wrap items-center justify-center gap-4">
                          {(hudHotbarIcons.length > 0
                            ? hudHotbarIcons.slice(0, 4)
                            : [{ id: 'empty', name: '空槽位', imageUrl: '', fullBleed: false }]
                          ).map((icon, idx) => (
                            <NineSliceBox
                              key={icon.id}
                              imageUrl={selectedAsset.imageUrl}
                              margins={draftMargins}
                              width={stretchW}
                              height={stretchH}
                              pixelCrisp={selectedAsset.isPixelStyle}
                            >
                              {icon.imageUrl && (
                                <img
                                  src={icon.imageUrl}
                                  alt={icon.name}
                                  style={{
                                    width: Math.round(stretchW * 0.72),
                                    height: Math.round(stretchH * 0.72),
                                  }}
                                  className="rounded object-contain"
                                />
                              )}
                              <span className="pointer-events-none absolute top-1.5 left-2 font-mono text-[10px] font-bold text-slate-200 drop-shadow">
                                {idx + 1}
                              </span>
                            </NineSliceBox>
                          ))}
                        </div>
                      )}
                    </div>
                  </>
                ) : (
                  <div className="flex min-h-[260px] items-center justify-center text-xs text-slate-500">
                    请先在第 1 步生成至少 1 个 UI 组件。
                  </div>
                )}
              </section>

              {/* Right: Live Stretch Dimension & Asset Switcher */}
              <section className="space-y-4 rounded-xl border border-slate-800/90 bg-[#111622] p-4 xl:col-span-4">
                <h2 className="text-xs font-semibold text-white">压测参数与组件切换</h2>
                <div className="space-y-1">
                  <label htmlFor="stretch-asset-select" className="text-xs text-slate-300">
                    测试组件
                  </label>
                  <select
                    id="stretch-asset-select"
                    value={selectedAssetId || ''}
                    onChange={(e) => setSelectedAssetId(e.target.value)}
                    className="w-full cursor-pointer rounded-lg border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-slate-100"
                  >
                    {uiAssets.map((a) => (
                      <option key={a.id} value={a.id}>
                        [{UI_CATEGORY_META[a.category].shortLabel}] {a.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-2.5 text-xs">
                  <label className="block space-y-1">
                    <div className="flex justify-between">
                      <span className="text-slate-300">拉伸宽度 (W)</span>
                      <span className="font-mono text-sky-300 tabular-nums">{stretchW}px</span>
                    </div>
                    <input
                      type="range"
                      min={64}
                      max={640}
                      step={4}
                      value={stretchW}
                      onChange={(e) => setStretchW(Number(e.target.value))}
                    />
                  </label>
                  <label className="block space-y-1">
                    <div className="flex justify-between">
                      <span className="text-slate-300">拉伸高度 (H)</span>
                      <span className="font-mono text-sky-300 tabular-nums">{stretchH}px</span>
                    </div>
                    <input
                      type="range"
                      min={36}
                      max={300}
                      step={4}
                      value={stretchH}
                      onChange={(e) => setStretchH(Number(e.target.value))}
                    />
                  </label>
                </div>
              </section>
            </div>
          ) : (
            /* Step 2B: ALL-5-PHASES COMBINED LIVE PLAYABLE GAME HUD OVERLAY */
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800/90 bg-[#111622] px-4 py-3 text-xs">
                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={() => setHpPct((v) => Math.max(8, v - 22))}
                    className="inline-flex cursor-pointer items-center gap-1 rounded border border-rose-500/45 bg-rose-500/18 px-2.5 py-1 font-semibold text-rose-100 hover:bg-rose-500/28"
                  >
                    <Heart className="h-3 w-3" aria-hidden="true" />
                    <span>受击掉血 (-22%)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setHpPct(100)
                      setMpPct(100)
                    }}
                    className="cursor-pointer rounded border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 font-semibold text-emerald-100 hover:bg-emerald-500/25"
                  >
                    喝药回满
                  </button>
                  <label className="flex cursor-pointer items-center gap-1.5 text-slate-200">
                    <input
                      type="checkbox"
                      checked={showHudDialog}
                      onChange={(e) => setShowHudDialog(e.target.checked)}
                      className="accent-sky-400"
                    />
                    <span>叠放底部 NPC 对话面板与按钮</span>
                  </label>
                </div>

                <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
                  <span>画布支持 WASD / 方向键自由跑动 + J 攻击</span>
                </div>
              </div>

              {/* Per-StylePack Persistent HUD Suite Binding Selector */}
              <div className="grid grid-cols-2 gap-2 rounded-xl border border-slate-800/90 bg-[#111622] px-4 py-2.5 text-[11px] sm:grid-cols-4">
                <label className="space-y-1">
                  <span className="text-slate-400">对话面板（自动保存）</span>
                  <select
                    value={hudPanel?.id || ''}
                    onChange={(e) => updateHudBindingSlot('panelId', e.target.value)}
                    className="w-full cursor-pointer rounded border border-slate-800 bg-[#0D111A] px-2 py-1 text-slate-100"
                  >
                    {panels.length === 0 && <option value="">未生成面板</option>}
                    {panels.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="space-y-1">
                  <span className="text-slate-400">主确认按钮</span>
                  <select
                    value={hudButton?.id || ''}
                    onChange={(e) => updateHudBindingSlot('buttonId', e.target.value)}
                    className="w-full cursor-pointer rounded border border-slate-800 bg-[#0D111A] px-2 py-1 text-slate-100"
                  >
                    {buttons.length === 0 && <option value="">未生成按钮</option>}
                    {buttons.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="space-y-1">
                  <span className="text-slate-400">HP/MP 条框</span>
                  <select
                    value={hudBar?.id || ''}
                    onChange={(e) => updateHudBindingSlot('barFrameId', e.target.value)}
                    className="w-full cursor-pointer rounded border border-slate-800 bg-[#0D111A] px-2 py-1 text-slate-100"
                  >
                    {bars.length === 0 && <option value="">未生成条框</option>}
                    {bars.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="space-y-1">
                  <span className="text-slate-400">头像 / 技能方槽</span>
                  <select
                    value={hudSlot?.id || ''}
                    onChange={(e) => updateHudBindingSlot('slotFrameId', e.target.value)}
                    className="w-full cursor-pointer rounded border border-slate-800 bg-[#0D111A] px-2 py-1 text-slate-100"
                  >
                    {slots.length === 0 && <option value="">未生成方槽</option>}
                    {slots.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              {/* Combined Live Playable Canvas + Real Generated HUD Layers */}
              <div className="relative mx-auto max-w-[854px]">
                <PlayableCharacterCanvas
                  runtime={activeCharacterRuntime}
                  backdrop={hudBackdrop}
                  active={activeStep === 'preview' && previewSubTab === 'live_hud'}
                />

                {/* LIVE GAME HUD OVERLAY (anchored tightly over the 16:9 canvas area) */}
                <div className="pointer-events-none absolute inset-x-0 top-[46px] bottom-0 z-20 flex flex-col justify-between p-3.5">
                  {/* Top-Left: Hero Portrait + Real Generated HP/MP Bar Frame */}
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5 rounded-xl bg-slate-950/45 p-1.5 backdrop-blur-[2px]">
                      <NineSliceBox
                        imageUrl={hudSlot?.imageUrl}
                        margins={hudSlot?.sliceMargins || UI_CATEGORY_META.slot_frame.defaultMargins}
                        width={54}
                        height={54}
                        pixelCrisp={hudSlot?.isPixelStyle}
                      >
                        {activeCharacterPreviewUrl && (
                          <img
                            src={activeCharacterPreviewUrl}
                            alt={activeCharacterRuntime.name}
                            className="h-10 w-10 rounded object-contain"
                          />
                        )}
                      </NineSliceBox>

                      <div className="space-y-1">
                        <div className="text-[11px] font-bold text-white drop-shadow">
                          {activeCharacterRuntime.name} · Lv.24
                        </div>
                        {/* HP Bar */}
                        <div className="relative h-6 w-48">
                          <div className="absolute inset-x-2.5 inset-y-1.5 overflow-hidden rounded-xs bg-slate-950/90">
                            <div
                              className="absolute inset-y-0 left-0 bg-amber-200/90 transition-[width] duration-300"
                              style={{ width: `${hpTrailPct}%` }}
                            />
                            <div
                              className="absolute inset-y-0 left-0 bg-gradient-to-b from-rose-400 to-rose-700 transition-[width] duration-150"
                              style={{ width: `${hpPct}%` }}
                            />
                          </div>
                          <NineSliceBox
                            imageUrl={hudBar?.imageUrl}
                            margins={hudBar?.sliceMargins || UI_CATEGORY_META.bar_frame.defaultMargins}
                            width={192}
                            height={24}
                            pixelCrisp={hudBar?.isPixelStyle}
                            cornerScale={0.28}
                          >
                            <span className="font-mono text-[9px] font-bold text-white drop-shadow tabular-nums">
                              HP {hpPct}%
                            </span>
                          </NineSliceBox>
                        </div>

                        {/* MP Bar */}
                        <div className="relative h-4 w-40">
                          <div className="absolute inset-x-2 inset-y-1 overflow-hidden rounded-xs bg-slate-950/90">
                            <div
                              className="absolute inset-y-0 left-0 bg-gradient-to-b from-sky-400 to-blue-700 transition-[width] duration-150"
                              style={{ width: `${mpPct}%` }}
                            />
                          </div>
                          <NineSliceBox
                            imageUrl={hudBar?.imageUrl}
                            margins={hudBar?.sliceMargins || UI_CATEGORY_META.bar_frame.defaultMargins}
                            width={160}
                            height={16}
                            pixelCrisp={hudBar?.isPixelStyle}
                            cornerScale={0.22}
                          />
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Bottom HUD: Optional 9-Slice RPG Dialog Panel + 1-6 Skill Hotbar */}
                  <div className="flex flex-col items-center gap-2 pb-5">
                    {showHudDialog && (
                      <div className="pointer-events-auto">
                        <NineSliceBox
                          imageUrl={hudPanel?.imageUrl}
                          margins={hudPanel?.sliceMargins || UI_CATEGORY_META.panel.defaultMargins}
                          width={540}
                          height={96}
                          pixelCrisp={hudPanel?.isPixelStyle}
                          cornerScale={0.35}
                        >
                          <div className="flex w-full items-center justify-between gap-4 px-7 py-3">
                            <div className="min-w-0 flex-1 space-y-0.5 text-left">
                              <div className="text-[11px] font-bold text-amber-200 drop-shadow">
                                {activeCharacterRuntime.name}
                              </div>
                              <p className="truncate text-xs text-slate-100 drop-shadow">
                                「遗迹入口的封印已经解开，前方发现一座秘银宝箱与未知魔力波动……」
                              </p>
                            </div>
                            <button
                              type="button"
                              onClick={() => setShowHudDialog(false)}
                              className="shrink-0 cursor-pointer border-0 bg-transparent p-0"
                            >
                              <NineSliceBox
                                imageUrl={hudButton?.imageUrl}
                                margins={
                                  hudButton?.sliceMargins || UI_CATEGORY_META.button.defaultMargins
                                }
                                width={108}
                                height={36}
                                pixelCrisp={hudButton?.isPixelStyle}
                                cornerScale={0.32}
                              >
                                <span className="text-[11px] font-bold text-white drop-shadow">
                                  继续探索
                                </span>
                              </NineSliceBox>
                            </button>
                          </div>
                        </NineSliceBox>
                      </div>
                    )}

                    {/* Bottom 1-6 Action Bar using Real Slot Frame + Phase 4/2 Icons */}
                    <div className="flex items-center gap-1.5 rounded-xl bg-slate-950/55 px-2.5 py-1.5 backdrop-blur-[2px]">
                      {Array.from({ length: 6 }).map((_, idx) => {
                        const icon = hudHotbarIcons[idx] || null
                        return (
                          <NineSliceBox
                            key={idx}
                            imageUrl={hudSlot?.imageUrl}
                            margins={
                              hudSlot?.sliceMargins || UI_CATEGORY_META.slot_frame.defaultMargins
                            }
                            width={46}
                            height={46}
                            pixelCrisp={hudSlot?.isPixelStyle}
                            cornerScale={0.32}
                          >
                            {icon && (
                              <img
                                src={icon.imageUrl}
                                alt={icon.name}
                                className="h-8 w-8 rounded-xs object-contain"
                              />
                            )}
                            <span className="pointer-events-none absolute top-0.5 left-1.5 font-mono text-[9px] font-bold text-slate-100 drop-shadow">
                              {idx + 1}
                            </span>
                          </NineSliceBox>
                        )
                      })}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ==================== STEP 3: GODOT 4 / UNITY 9-SLICE THEME EXPORT ==================== */}
      {activeStep === 'export' && (
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
          {/* Left: Select UI Assets */}
          <section className="space-y-3 rounded-xl border border-slate-800/90 bg-[#111622] p-4 xl:col-span-7">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Archive className="h-4 w-4 text-sky-300" aria-hidden="true" />
                <h1 className="text-sm font-semibold text-white">
                  选择要导出的 UI 组件（已选 {selectedExportAssets.length}/{uiAssets.length}）
                </h1>
              </div>

              <div className="flex gap-1.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => {
                    const next: Record<string, boolean> = {}
                    for (const a of uiAssets) next[a.id] = true
                    setSelectedExportIds(next)
                  }}
                  className="cursor-pointer rounded border border-slate-700 bg-[#0D111A] px-2 py-1 text-slate-200 hover:border-sky-400/50"
                >
                  全选
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedExportIds({})}
                  className="cursor-pointer rounded border border-slate-800 bg-[#0D111A] px-2 py-1 text-slate-400 hover:text-slate-200"
                >
                  清空
                </button>
              </div>
            </div>

            {uiAssets.length === 0 ? (
              <div className="rounded-lg border border-dashed border-slate-800 bg-[#0D111A] p-8 text-center text-xs text-slate-500">
                暂无可导出的 UI 组件，请先在第 1 步生成面板、按钮、血条或技能槽。
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {uiAssets.map((asset) => {
                  const checked = Boolean(selectedExportIds[asset.id])
                  return (
                    <label
                      key={asset.id}
                      className={`flex cursor-pointer items-center gap-3 rounded-lg border p-2.5 transition-colors ${
                        checked
                          ? 'border-sky-400/70 bg-sky-500/12'
                          : 'border-slate-800 bg-[#0D111A] hover:border-slate-700'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) =>
                          setSelectedExportIds((prev) => ({
                            ...prev,
                            [asset.id]: e.target.checked,
                          }))
                        }
                        className="shrink-0 accent-sky-400"
                      />
                      <img
                        src={asset.imageUrl}
                        alt={asset.name}
                        loading="lazy"
                        className="h-11 w-14 shrink-0 rounded border border-slate-800 object-contain pixel-checker-sm p-0.5"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-xs font-semibold text-slate-100">
                          {asset.name}
                        </div>
                        <div className="flex items-center gap-1.5 font-mono text-[10px] text-slate-400">
                          <span>{UI_CATEGORY_META[asset.category].shortLabel}</span>
                          <span>
                            L/R {Math.round(asset.sliceMargins.left * 100)}%/
                            {Math.round(asset.sliceMargins.right * 100)}%
                          </span>
                          {asset.svgUrl && <span className="text-indigo-300">+SVG</span>}
                        </div>
                      </div>
                    </label>
                  )
                })}
              </div>
            )}

            {/* Live Godot 4 StyleBoxTexture .tres Preview */}
            {sampleGodotTres && (
              <div className="space-y-1.5 border-t border-slate-800/80 pt-3">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
                  <Code2 className="h-3.5 w-3.5 text-sky-300" aria-hidden="true" />
                  <span>Godot 4 `StyleBoxTexture` `.tres` 预览（与标定切线实时同步）</span>
                </div>
                <pre className="studio-scroll max-h-44 overflow-auto rounded-lg border border-slate-800 bg-[#090C12] p-3 font-mono text-[10px] leading-relaxed text-sky-200">
                  {sampleGodotTres}
                </pre>
              </div>
            )}
          </section>

          {/* Right: Export Specs & Engine Sync */}
          <section className="space-y-4 rounded-xl border border-slate-800/90 bg-[#111622] p-4 xl:col-span-5">
            <h2 className="text-sm font-semibold text-white">引擎主题包规格（本地 $0）</h2>

            <div className="space-y-1.5">
              <div className="text-xs font-medium text-slate-300">紧裁切导出最大边长</div>
              <div className="flex gap-1.5">
                {([256, 512, 1024] as const).map((dim) => (
                  <button
                    key={dim}
                    type="button"
                    aria-pressed={exportMaxDim === dim}
                    onClick={() => setExportMaxDim(dim)}
                    className={`cursor-pointer rounded-md border px-3 py-1 font-mono text-xs font-semibold ${
                      exportMaxDim === dim
                        ? 'border-sky-400/70 bg-sky-500/20 text-sky-100'
                        : 'border-slate-800 bg-[#0D111A] text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {dim}px
                  </button>
                ))}
              </div>
            </div>

            <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-300">
              <input
                type="checkbox"
                checked={includeButtonStates}
                onChange={(e) => setIncludeButtonStates(e.target.checked)}
                className="accent-sky-400"
              />
              <span>为按钮组件自动派生 Hover / Pressed / Disabled 四态 PNG 与 `.tres`</span>
            </label>

            <div className="rounded-lg border border-slate-800 bg-[#0D111A] p-3 text-[11px] leading-relaxed text-slate-300">
              导出包内含：
              <ul className="mt-1 list-disc space-y-0.5 pl-4 text-slate-400">
                <li>自动裁去多余透明边的无损 PNG 切图（`ui/*.png`）</li>
                <li>矢量分层模式产出的可编辑 `.svg` 源文件（`ui/*.svg`）</li>
                <li>Godot 4 `StyleBoxTexture` `.tres` 九宫格主题资源</li>
                <li>Unity `Sprite Border (L, B, R, T)` 清单 `ui_nine_slice_manifest.json`</li>
              </ul>
            </div>

            <div className="space-y-2 pt-1">
              <button
                type="button"
                disabled={Boolean(exporting) || selectedExportAssets.length === 0}
                onClick={() => void handleDownloadUiZip()}
                className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-lg bg-sky-500 px-4 py-2.5 text-xs font-bold text-slate-950 transition-colors hover:bg-sky-400 disabled:cursor-not-allowed disabled:opacity-45"
              >
                {exporting === 'zip' ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Archive className="h-4 w-4" aria-hidden="true" />
                )}
                <span>
                  {exporting === 'zip'
                    ? '正在打包 UI 主题包…'
                    : `下载 Godot / Unity UI 主题包 (.ZIP · ${selectedExportAssets.length} 项)`}
                </span>
              </button>

              {onSyncExportUi && (
                <button
                  type="button"
                  disabled={Boolean(exporting) || selectedExportAssets.length === 0}
                  onClick={() => void handleSyncExportUiPack()}
                  className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-lg border border-emerald-500/45 bg-emerald-500/15 px-4 py-2 text-xs font-semibold text-emerald-100 transition-colors hover:bg-emerald-500/25 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {exporting === 'sync' ? (
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  ) : (
                    <FolderSync className="h-4 w-4" aria-hidden="true" />
                  )}
                  <span>一键同步 UI 九宫格主题到本机游戏工程目录</span>
                </button>
              )}
            </div>
          </section>
        </div>
      )}
    </div>
  )
}
