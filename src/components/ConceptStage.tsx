import { useEffect, useRef, useState } from 'react'
import {
  ArrowRight,
  ChevronDown,
  ChevronUp,
  Download,
  ImagePlus,
  Layers,
  Loader2,
  Lock,
  MessageSquarePlus,
  Palette,
  RefreshCw,
  Ruler,
  ShieldCheck,
  Shirt,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Users,
  Wand2,
} from 'lucide-react'
import {
  CHARACTER_EXPRESSION_PRESETS,
  CHARACTER_PALETTE_SWAP_PRESETS,
  CHARACTER_SCALE_CLASS_OPTIONS,
  estimateDataUrlBytes,
  estimateImageUnitUsd,
  formatBytesApprox,
  formatUsdApprox,
  GEMINI_IMAGE_SIZE_PIXELS,
  getCharacterScaleClassMeta,
  getModularPartSlotMeta,
  getStyleMediumMeta,
  HD_2D_ART_STYLES,
  MODULAR_PART_SLOTS,
  normalizeHexColor,
  PERSPECTIVE_LABELS_ZH,
  PIXEL_ART_STYLES,
  SOURCE_RENDER_LABELS_ZH,
  type CharacterBible,
  type CharacterConfig,
  type CharacterScaleClass,
  type CharacterVariantAsset,
  type CharacterVariantKind,
  type ChromaKeyColor,
  type GeminiImageSize,
  type MasterEntryAuditReport,
  type PerspectiveMode,
  type PixelArtStyle,
  type PixelProcessConfig,
  type ProjectHistoryEntry,
  type SavedProjectSummary,
  type SpriteCalibrationAnchor,
  type SpriteSize,
  type StylePack,
  type StylePackSummary,
  type WorldMetricsSpec,
} from '@shared/types'
import type { PixelBuffer } from '@/lib/pixelCore'
import { DEMO_PRESETS, type DemoPreset } from '@/lib/demoSprites'
import { downloadEquipmentIconPng } from '@/lib/iconExport'
import { PixelCanvas } from './PixelCanvas'
import {
  CanvasMarkupMaskOverlay,
  type CanvasOverlayExport,
} from './CanvasMarkupMaskOverlay'
import { VersionPickerPopover } from './VersionPickerPopover'

interface ConceptStageProps {
  config: CharacterConfig
  onConfigChange: (next: CharacterConfig) => void
  onSelectPreset: (preset: DemoPreset) => void
  activePresetId: string
  bible: CharacterBible | null
  onOpenBibleModal?: () => void
  rawMasterDataUrl: string | null
  rawMasterSize?: { width: number; height: number } | null
  rawMasterHasAlpha?: boolean
  processedMaster: PixelBuffer | null
  processConfig: PixelProcessConfig
  onProcessConfigChange: (next: PixelProcessConfig) => void
  chromaHex: ChromaKeyColor
  imageSize?: GeminiImageSize
  onImageSizeChange?: (size: GeminiImageSize) => void
  smooth?: boolean
  demoMode: boolean
  busy: boolean
  busyLabel: string
  onGenerateMaster: (presetId?: string) => Promise<void>
  onEditMaster: (
    instruction: string,
    overlay?: { maskDataUrl?: string | null; markupDataUrl?: string | null }
  ) => Promise<void>
  onNextStage: () => void
  stylePacks?: StylePackSummary[]
  boundStylePack?: StylePack | null
  onBindStylePack?: (stylePackId: string | null) => void
  onExtractStyleFromCurrentMaster?: () => void
  onOpenStyleLab?: (stylePackId?: string | null) => void
  onOpenModularWorkshop?: (preferSwap?: boolean) => void
  savedProjects?: SavedProjectSummary[]
  activeProjectId?: string | null
  worldMetrics?: WorldMetricsSpec
  canonicalBodyPx?: number
  standardBodyPx?: number
  masterCalibration?: SpriteCalibrationAnchor | null
  onOpenMasterCalibrator?: () => void
  masterEntryAudit?: MasterEntryAuditReport | null
  masterAuditBusy?: boolean
  onAuditMasterEntry?: () => Promise<void>
  characterVariants?: CharacterVariantAsset[]
  onGenerateCharacterVariant?: (params: {
    kind: CharacterVariantKind
    label: string
    prompt: string
  }) => Promise<void>
  onDeleteCharacterVariant?: (variantId: string) => Promise<void>
  onForkCharacterVariant?: (variantId: string, newName?: string) => Promise<void>
  masterHistory?: ProjectHistoryEntry[]
  activeMasterVersionId?: string | null
  onCreateManualMasterSnapshot?: () => Promise<void>
  onRestoreHistoryVersion?: (snapshotId: string) => Promise<void>
  onToggleHistoryStar?: (snapshotId: string) => Promise<void>
  onDeleteHistoryVersion?: (snapshotId: string) => Promise<void>
}

const PIXEL_STYLE_OPTIONS: { id: PixelArtStyle; label: string; desc: string }[] = [
  { id: 'snes_16bit', label: '16-bit SNES', desc: '经典 RPG 质感' },
  { id: 'gba_modern', label: '现代 GBA', desc: '明快色相偏移' },
  { id: 'hd_2d', label: 'HD-2D 奇幻', desc: '精细光影层次' },
  { id: 'dark_fantasy', label: '暗黑奇幻', desc: '硬派高对比轮廓' },
  { id: 'cyberpunk_neon', label: '赛博霓虹', desc: '机能荧光线条' },
  { id: 'chibi_cute', label: 'Q版萌系', desc: '2.5头身星露谷风' },
  { id: 'gameboy_retro', label: '复古掌机', desc: '极简限色像素' },
]

const HD_2D_STYLE_OPTIONS: { id: PixelArtStyle; label: string; desc: string }[] = [
  { id: 'anime_cel', label: '日系赛璐璐', desc: '黑帝斯/空洞骑士风' },
  { id: 'hand_painted', label: '欧美手绘厚涂', desc: '笔触立体魔幻质感' },
  { id: 'chibi_vector', label: 'Q版扁平插画', desc: '圆润矢量手游风' },
  { id: 'ink_wuxia', label: '国风武侠水墨', desc: '流畅毛笔勾线设色' },
]

const ALL_STYLE_OPTIONS = [...HD_2D_STYLE_OPTIONS, ...PIXEL_STYLE_OPTIONS]

const PERSPECTIVE_OPTIONS: PerspectiveMode[] = ['topdown_34', 'isometric', 'rpg_classic']

export function ConceptStage({
  config,
  onConfigChange,
  onSelectPreset,
  activePresetId,
  bible,
  onOpenBibleModal,
  rawMasterDataUrl,
  rawMasterSize = null,
  rawMasterHasAlpha = false,
  processedMaster,
  processConfig,
  onProcessConfigChange,
  chromaHex,
  imageSize = '1K',
  onImageSizeChange,
  smooth = false,
  demoMode,
  busy,
  busyLabel,
  onGenerateMaster,
  onEditMaster,
  onNextStage,
  stylePacks = [],
  boundStylePack = null,
  onBindStylePack,
  onExtractStyleFromCurrentMaster,
  onOpenStyleLab,
  onOpenModularWorkshop,
  savedProjects = [],
  activeProjectId = null,
  worldMetrics,
  canonicalBodyPx,
  standardBodyPx,
  masterCalibration,
  onOpenMasterCalibrator,
  masterEntryAudit = null,
  masterAuditBusy = false,
  onAuditMasterEntry,
  characterVariants = [],
  onGenerateCharacterVariant,
  onDeleteCharacterVariant,
  onForkCharacterVariant,
  masterHistory = [],
  activeMasterVersionId = null,
  onCreateManualMasterSnapshot,
  onRestoreHistoryVersion,
  onToggleHistoryStar,
  onDeleteHistoryVersion,
}: ConceptStageProps) {
  const [viewMode, setViewMode] = useState<'pixel' | 'raw'>('pixel')
  const [stageLayoutMode, setStageLayoutMode] = useState<'single' | 'lineup'>('single')
  const [previewZoom, setPreviewZoom] = useState<'actual' | 'fit'>(() =>
    smooth ? 'actual' : 'fit'
  )
  const [showRuler, setShowRuler] = useState(false)
  const [editPrompt, setEditPrompt] = useState('')
  const [overlayOpen, setOverlayOpen] = useState(false)
  const [overlayPayload, setOverlayPayload] = useState<CanvasOverlayExport | null>(null)
  const [variantsOpen, setVariantsOpen] = useState(false)
  const [variantTab, setVariantTab] = useState<CharacterVariantKind>('expression')
  const [variantLabelInput, setVariantLabelInput] = useState('')
  const [variantPromptInput, setVariantPromptInput] = useState('')
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const activeHeightScale =
    typeof config.heightScale === 'number' && Number.isFinite(config.heightScale)
      ? Math.max(0.35, Math.min(2.0, config.heightScale))
      : 1.0
  const activeScaleClass: CharacterScaleClass = config.scaleClass || 'standard'
  const activeScaleMeta = getCharacterScaleClassMeta(activeScaleClass)
  const effectiveStdBodyPx =
    standardBodyPx ??
    Math.round(
      processConfig.targetSize *
        (worldMetrics?.heroBodyFillRatio ?? (smooth ? 0.625 : 0.667))
    )
  const effectiveBodyPx = canonicalBodyPx ?? Math.round(effectiveStdBodyPx * activeHeightScale)

  useEffect(() => {
    setPreviewZoom(smooth ? 'actual' : 'fit')
  }, [smooth])

  const isHd2dArt = config.sourceRenderMode === 'hd_2d_art'
  const isPixelDensityHd = config.spriteSize >= 64
  const activeStyleOptions = isHd2dArt ? HD_2D_STYLE_OPTIONS : PIXEL_STYLE_OPTIONS
  const postIsHdSmooth = processConfig.outputMode === 'hd_smooth'
  const postSizeOptions: SpriteSize[] = postIsHdSmooth ? [128, 256, 512] : [32, 48, 64, 96, 128]
  const currentStyleLabel =
    ALL_STYLE_OPTIONS.find((s) => s.id === config.style)?.label || config.style
  const currentPerspLabel = PERSPECTIVE_LABELS_ZH[config.perspective].split(' ')[0]
  const currentPipelineLabel = isHd2dArt
    ? '原生透明底直出'
    : SOURCE_RENDER_LABELS_ZH[config.sourceRenderMode === 'hd_cel' ? 'hd_cel' : 'native_pixel']
  const hasMaster = Boolean(processedMaster || rawMasterDataUrl)
  const singleImageCostLabel = formatUsdApprox(estimateImageUnitUsd(imageSize))
  const rawMasterBytes = estimateDataUrlBytes(rawMasterDataUrl)
  const rawMasterSizeText = rawMasterSize ? `${rawMasterSize.width}×${rawMasterSize.height}px` : null
  const deviceDpr =
    typeof window !== 'undefined' ? Math.max(1, Math.min(3, window.devicePixelRatio || 1)) : 1
  // Bind 1:1 display size to the actual rendered buffer width so switching 256px -> 512px
  // while `useDeferredValue` computes never flashes a stretched old buffer + bogus "物理放大 2.0×"
  const renderedMasterSize = processedMaster?.width || processConfig.targetSize
  const previewDisplaySize =
    previewZoom === 'actual'
      ? Math.max(16, Math.min(360, renderedMasterSize / deviceDpr))
      : 288
  const previewPhysicalPx = Math.round(previewDisplaySize * deviceDpr)
  const previewScaleRatio =
    processedMaster && processedMaster.width > 0 ? previewPhysicalPx / processedMaster.width : 1

  // Sibling characters / style neutral anchor for instant $0 side-by-side Lineup Check
  const lineupPeers: { id: string; name: string; tag: string; imageUrl: string }[] = []
  if (boundStylePack?.benchmarks.neutral_char?.imageUrl) {
    lineupPeers.push({
      id: '__style_neutral__',
      name: '风格中立标杆',
      tag: boundStylePack.name,
      imageUrl: boundStylePack.benchmarks.neutral_char.imageUrl,
    })
  }
  const sameStyleProjects = boundStylePack
    ? savedProjects.filter((p) => p.id !== activeProjectId && p.stylePackId === boundStylePack.id)
    : savedProjects.filter((p) => p.id !== activeProjectId).slice(0, 3)
  for (const p of sameStyleProjects) {
    const url = p.masterUrl || p.previewUrl
    if (url) {
      lineupPeers.push({
        id: p.id,
        name: p.name,
        tag: boundStylePack ? '同风格角色' : '已有角色',
        imageUrl: url,
      })
    }
  }

  const handleUploadRef = (file: File | undefined) => {
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result !== 'string') return
      const rawUrl = reader.result
      // Downscale oversized uploaded reference images (PNG/JPEG/WebP > 1024px) client-side so
      // reference inputs stay fast and low-token regardless of original photo resolution.
      const img = new Image()
      img.onload = () => {
        const maxSide = 1024
        if (img.naturalWidth <= maxSide && img.naturalHeight <= maxSide) {
          onConfigChange({ ...config, referenceImageDataUrl: rawUrl })
          return
        }
        const scale = maxSide / Math.max(img.naturalWidth, img.naturalHeight)
        const w = Math.max(1, Math.round(img.naturalWidth * scale))
        const h = Math.max(1, Math.round(img.naturalHeight * scale))
        const canvas = document.createElement('canvas')
        canvas.width = w
        canvas.height = h
        const ctx = canvas.getContext('2d')
        if (!ctx) {
          onConfigChange({ ...config, referenceImageDataUrl: rawUrl })
          return
        }
        ctx.imageSmoothingEnabled = true
        ctx.imageSmoothingQuality = 'high'
        ctx.drawImage(img, 0, 0, w, h)
        const outMime = file.type === 'image/jpeg' ? 'image/jpeg' : 'image/png'
        onConfigChange({
          ...config,
          referenceImageDataUrl: canvas.toDataURL(outMime, outMime === 'image/jpeg' ? 0.92 : undefined),
        })
      }
      img.onerror = () => onConfigChange({ ...config, referenceImageDataUrl: rawUrl })
      img.src = rawUrl
    }
    reader.readAsDataURL(file)
  }

  const handleSubmitEdit = async () => {
    if (!editPrompt.trim() || busy || demoMode) return
    const cmd = editPrompt.trim()
    const payload = overlayOpen && overlayPayload?.hasDrawing ? overlayPayload : null
    setEditPrompt('')
    setOverlayOpen(false)
    setOverlayPayload(null)
    await onEditMaster(
      cmd,
      payload
        ? { maskDataUrl: payload.maskDataUrl, markupDataUrl: payload.markupDataUrl }
        : undefined
    )
  }

  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
      {/* Left Column: Streamlined Character Setup (Primary CTA visible above the fold) */}
      <section className="flex flex-col gap-4 rounded-xl border border-slate-800/90 bg-[#111622] p-5 lg:col-span-5">
        <div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h1 className="text-base font-semibold text-white">角色定妆</h1>
            <span className="rounded-md border border-cyan-500/30 bg-cyan-500/10 px-2 py-0.5 font-mono text-[10px] font-medium text-cyan-200 tabular-nums">
              AI 生图 · Nano Banana 3 ({imageSize})
            </span>
          </div>
          <p className="mt-1 text-xs text-slate-400">
            {demoMode
              ? '点选下方范例直接预览完整流程，或切到顶部「AI 实时」创作新角色。'
              : '左侧参数只控制 AI 生图底片，仅在点击生成/微调时计费；右侧可随时 $0 实时调后期尺寸。'}
          </p>
        </div>

        {/* Game-Wide Style Pack Binding Bar (Phase 1: Cross-Character Consistency) */}
        {onBindStylePack && (
          <div
            className={`space-y-2 rounded-lg border p-3 ${
              boundStylePack
                ? 'border-amber-500/35 bg-amber-950/15'
                : 'border-slate-800 bg-[#0D111A]'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold">
                <Palette
                  className={`h-3.5 w-3.5 ${boundStylePack ? 'text-amber-300' : 'text-slate-400'}`}
                  aria-hidden="true"
                />
                <label htmlFor="concept-style-pack" className={boundStylePack ? 'text-amber-200' : 'text-slate-300'}>
                  游戏风格包
                </label>
                {boundStylePack && (
                  <span className="inline-flex items-center gap-0.5 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
                    <Lock className="h-2.5 w-2.5" aria-hidden="true" />
                    画法已统一
                  </span>
                )}
              </div>

              {rawMasterDataUrl && onExtractStyleFromCurrentMaster && !demoMode && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={onExtractStyleFromCurrentMaster}
                  title="把当前正面定妆图送入风格实验室反推纯画法（自动剥离当前角色内容），设为全游戏标杆风格"
                  className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-amber-500/35 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-200 transition-colors hover:bg-amber-500/20 disabled:opacity-45"
                >
                  <Sparkles className="h-3 w-3" aria-hidden="true" />
                  <span>从当前角色反推新建风格包</span>
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                id="concept-style-pack"
                disabled={busy}
                value={config.stylePackId || ''}
                onChange={(e) => onBindStylePack(e.target.value || null)}
                className="min-w-[160px] flex-1 cursor-pointer rounded-md border border-slate-700/80 bg-[#111622] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus-visible:border-amber-400 disabled:opacity-50"
              >
                <option value="">自由风格模式（单角色独立画风）</option>
                {stylePacks.map((sp) => (
                  <option key={sp.id} value={sp.id}>
                    {sp.name} ({sp.status === 'locked' ? '已锁定' : '草稿'}
                    {sp.hasNeutralAnchor ? ' · 含中立锚点' : ''})
                  </option>
                ))}
              </select>

              {onOpenStyleLab && (
                <button
                  type="button"
                  onClick={() => onOpenStyleLab(config.stylePackId || null)}
                  className="shrink-0 cursor-pointer rounded-md border border-slate-700 bg-[#111622] px-2.5 py-1.5 text-[11px] font-medium text-slate-300 transition-colors hover:border-amber-400/50 hover:text-amber-200"
                >
                  {boundStylePack ? '查看规则 →' : '去风格实验室 →'}
                </button>
              )}
            </div>

            {boundStylePack && (
              <p className="font-mono text-[10px] leading-relaxed text-slate-300">
                继承：{getStyleMediumMeta(boundStylePack.fusion.primaryMedium).label} ·{' '}
                {PERSPECTIVE_LABELS_ZH[boundStylePack.techSpecs.perspective].split(' ')[0]} ·{' '}
                {boundStylePack.techSpecs.defaultSpriteSize}px
                {boundStylePack.benchmarks.neutral_char ? ' · 自动附带中立画风锚点图' : ' · 建议先在风格实验室生成中立锚点'}
              </p>
            )}
          </div>
        )}

        {/* Phase 2: Modular Dressing Recipe Banner (or subtle shortcut to Modular Workshop) */}
        {config.modularRecipe?.baseBodyId ? (
          <div className="space-y-2 rounded-lg border border-violet-500/35 bg-violet-950/20 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-violet-200">
                <Layers className="h-3.5 w-3.5 text-violet-300" aria-hidden="true" />
                <span>模块化穿戴配方</span>
              </div>
              <div className="flex items-center gap-1.5">
                {Object.values(config.modularRecipe.equippedPartSummaries || {}).some((s) =>
                  Boolean(s?.imageUrl)
                ) && (
                  <button
                    type="button"
                    onClick={() => {
                      const summaries = config.modularRecipe?.equippedPartSummaries || {}
                      for (const slot of MODULAR_PART_SLOTS) {
                        const s = summaries[slot]
                        if (s?.imageUrl) {
                          void downloadEquipmentIconPng({
                            imageUrl: s.imageUrl,
                            filename: `${s.id}_icon_128px.png`,
                            size: 128,
                            rarity: 'none',
                            pixelCrisp: !smooth,
                          })
                        }
                      }
                    }}
                    className="inline-flex cursor-pointer items-center gap-1 rounded border border-slate-700 bg-[#111622] px-2 py-0.5 text-[10px] text-slate-300 hover:border-cyan-400/50 hover:text-cyan-200"
                  >
                    <Download className="h-2.5 w-2.5" aria-hidden="true" />
                    <span>下载配套图标</span>
                  </button>
                )}
                {onOpenModularWorkshop && (
                  <button
                    type="button"
                    onClick={() => onOpenModularWorkshop(true)}
                    className="inline-flex cursor-pointer items-center gap-1 rounded border border-violet-400/50 bg-violet-500/15 px-2 py-0.5 text-[10px] font-semibold text-violet-100 hover:bg-violet-500/25"
                  >
                    <Shirt className="h-2.5 w-2.5" aria-hidden="true" />
                    <span>去换装 / 换武器 →</span>
                  </button>
                )}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
              <span className="inline-flex items-center gap-1 rounded border border-violet-500/30 bg-[#0D111A] px-2 py-0.5 text-violet-100">
                体模：{config.modularRecipe.baseBodyName || config.modularRecipe.baseBodyId}
              </span>
              {MODULAR_PART_SLOTS.map((slot) => {
                const summary = config.modularRecipe?.equippedPartSummaries?.[slot]
                if (!summary) return null
                return (
                  <span
                    key={slot}
                    className="inline-flex items-center gap-1 rounded border border-slate-700 bg-[#0D111A] px-2 py-0.5 text-slate-200"
                  >
                    <span className="text-slate-400">{getModularPartSlotMeta(slot).shortLabel}：</span>
                    <span>{summary.name}</span>
                  </span>
                )
              })}
            </div>
          </div>
        ) : (
          onOpenModularWorkshop && (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-800/80 bg-[#0D111A] px-3 py-2 text-[11px] text-slate-400">
              <span>想先定统一体模、拆分服饰/武器与背包图标后再融合？</span>
              <button
                type="button"
                onClick={() => onOpenModularWorkshop(false)}
                className="inline-flex shrink-0 cursor-pointer items-center gap-1 font-medium text-violet-300 hover:text-violet-200"
              >
                <Shirt className="h-3 w-3" aria-hidden="true" />
                <span>去体模与装扮 →</span>
              </button>
            </div>
          )
        )}

        {/* Compact 2x2 Showcase Presets (replaces double nested tier blocks) */}
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-slate-300">快速范例</span>
            <span className="text-[11px] text-slate-500">高清 96px 与复古像素对比</span>
          </div>
          <div className="grid grid-cols-2 gap-2">
            {DEMO_PRESETS.map((preset) => {
              const active = activePresetId === preset.id
              const isPresetHd = preset.tier === 'hd'
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => onSelectPreset(preset)}
                  className={`flex min-w-0 cursor-pointer flex-col gap-1.5 rounded-lg border px-3 py-2.5 text-left transition-colors duration-150 ${
                    active
                      ? 'border-cyan-400/70 bg-cyan-500/12 text-white'
                      : 'border-slate-800 bg-[#0D111A] text-slate-300 hover:border-slate-700 hover:bg-slate-900'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-xs font-semibold">{preset.title}</span>
                    <span
                      className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] leading-none tabular-nums ${
                        preset.hasRealAiAssets
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : 'bg-slate-800 text-slate-400'
                      }`}
                    >
                      {preset.recommendedSize}px
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1" aria-hidden="true">
                      {preset.bible.colorPalette.slice(0, 4).map((hex) => (
                        <span
                          key={hex}
                          className="h-2 w-2 rounded-xs border border-white/15"
                          style={{ backgroundColor: hex }}
                        />
                      ))}
                    </div>
                    <span className="truncate text-[10px] text-slate-400">
                      {isPresetHd ? '高清 HD-2D' : '经典复古'}
                      {preset.hasRealAiAssets ? ' · 实图' : ''}
                    </span>
                  </div>
                </button>
              )
            })}
          </div>
        </div>

        {/* Prompt Input + Inline Compact Reference Image Attachment */}
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="char-prompt" className="text-xs font-medium text-slate-200">
              角色描述
            </label>
            <span className="text-[11px] text-slate-500">支持中英文</span>
          </div>
          <textarea
            id="char-prompt"
            name="characterPrompt"
            rows={4}
            autoComplete="off"
            value={config.prompt}
            onChange={(e) => onConfigChange({ ...config, prompt: e.target.value })}
            placeholder="例如：深蓝风衣配金色护肩的像素炼金术士，银色短发，背着发蓝光的药水背包…"
            className="w-full resize-none rounded-lg border border-slate-700/80 bg-[#0D111A] px-3 py-2.5 text-xs leading-relaxed text-slate-100 placeholder-slate-500 transition-colors duration-150 focus:border-cyan-400"
          />

          {boundStylePack && (
            <div className="space-y-1">
              <label htmlFor="char-palette-pref" className="text-[11px] font-medium text-amber-200/90">
                本角色专属配色倾向（选填 · 60-30-10，区别于其他角色）
              </label>
              <input
                id="char-palette-pref"
                type="text"
                value={config.palettePreference || ''}
                onChange={(e) => onConfigChange({ ...config, palettePreference: e.target.value })}
                placeholder="例：墨黑长袍为主、深靛蓝护肩、亮翠绿法杖点缀（同画风下凸显本角色个性）"
                className="w-full rounded-lg border border-slate-800 bg-[#0D111A] px-3 py-1.5 text-xs text-slate-100 placeholder-slate-500 outline-none focus-visible:border-amber-400"
              />
            </div>
          )}

          {/* Compact Reference Image Row (only expands when an image is attached) */}
          <input
            ref={fileRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="hidden"
            onChange={(e) => handleUploadRef(e.target.files?.[0])}
          />
          {config.referenceImageDataUrl ? (
            <div className="flex items-center gap-3 rounded-lg border border-slate-700/80 bg-[#0D111A] p-2">
              <img
                src={config.referenceImageDataUrl}
                alt="已上传的角色参考图"
                width={44}
                height={44}
                className="h-11 w-11 shrink-0 rounded border border-slate-700 object-contain pixel-checker-sm"
              />
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-medium text-slate-100">已载入视觉参考图</p>
                <p className="truncate text-[11px] text-slate-400">
                  生成时将参照此图的配色与外观
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  onClick={() => fileRef.current?.click()}
                  className="cursor-pointer rounded-md border border-slate-700 px-2 py-1 text-[11px] text-slate-300 transition-colors duration-150 hover:bg-slate-800 hover:text-white"
                >
                  更换
                </button>
                <button
                  type="button"
                  onClick={() => onConfigChange({ ...config, referenceImageDataUrl: null })}
                  aria-label="移除参考图"
                  title="移除参考图"
                  className="cursor-pointer rounded-md p-1.5 text-slate-400 transition-colors duration-150 hover:bg-rose-500/15 hover:text-rose-300"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className="flex w-full cursor-pointer items-center justify-between rounded-lg border border-dashed border-slate-800 bg-[#0D111A]/60 px-3 py-2 text-xs text-slate-400 transition-colors duration-150 hover:border-slate-600 hover:text-slate-200"
            >
              <span className="inline-flex items-center gap-2">
                <ImagePlus className="h-3.5 w-3.5 shrink-0 text-slate-500" aria-hidden="true" />
                <span>附加参考原画或草图（可选）</span>
              </span>
              <span className="text-[11px] text-slate-500">PNG / JPG / WebP</span>
            </button>
          )}
        </div>

        {/* AI Generation Art Tier — Locked cleanly to StylePack when bound, or editable in Free Mode */}
        {boundStylePack ? (
          <div className="space-y-2 border-t border-slate-800/80 pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="inline-flex items-center gap-1.5 font-medium text-slate-300">
                <Lock className="h-3.5 w-3.5 text-amber-300" aria-hidden="true" />
                <span>画质 / 画风 / 视角由风格包统一锁定</span>
              </span>
              {onImageSizeChange && (
                <div
                  role="group"
                  aria-label="AI 出图分辨率"
                  className="inline-flex items-center rounded-md border border-slate-800 bg-[#0D111A] p-0.5 text-[11px]"
                >
                  {(['1K', '2K', '4K'] as const).map((sz) => (
                    <button
                      key={sz}
                      type="button"
                      disabled={busy}
                      aria-pressed={imageSize === sz}
                      onClick={() => onImageSizeChange(sz)}
                      className={`cursor-pointer rounded px-2 py-0.5 font-mono font-medium transition-colors ${
                        imageSize === sz
                          ? 'bg-cyan-500/20 text-cyan-200'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {sz}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : (
        <div className="space-y-2.5 border-t border-slate-800/80 pt-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-medium text-slate-300">美术画质</span>
              <span className="text-[10px] text-slate-500">影响 AI 生图</span>
            </div>
            <div
              role="group"
              aria-label="美术画质分类"
              className="inline-flex rounded-lg border border-slate-800 bg-[#0D111A] p-0.5 text-xs"
            >
              <button
                type="button"
                aria-pressed={isHd2dArt}
                onClick={() =>
                  onConfigChange({
                    ...config,
                    sourceRenderMode: 'hd_2d_art',
                    style: HD_2D_ART_STYLES.includes(config.style) ? config.style : 'anime_cel',
                    spriteSize: 256,
                    videoResolution: '720p',
                  })
                }
                className={`cursor-pointer rounded-md px-3.5 py-1 font-medium transition-colors duration-150 ${
                  isHd2dArt
                    ? 'bg-emerald-500/20 text-emerald-200 ring-1 ring-emerald-400/40'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                高清 2D
              </button>
              <button
                type="button"
                aria-pressed={!isHd2dArt}
                onClick={() =>
                  onConfigChange({
                    ...config,
                    sourceRenderMode: config.sourceRenderMode === 'hd_cel' ? 'hd_cel' : 'native_pixel',
                    style: PIXEL_ART_STYLES.includes(config.style) ? config.style : 'hd_2d',
                    spriteSize: config.spriteSize <= 128 ? config.spriteSize : 96,
                  })
                }
                className={`cursor-pointer rounded-md px-3.5 py-1 font-medium transition-colors duration-150 ${
                  !isHd2dArt
                    ? 'bg-cyan-500/18 text-cyan-200 ring-1 ring-cyan-400/35'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                像素风
              </button>
            </div>
          </div>

          {/* Progressive Disclosure: AI Generation Specs (Isolated per Art Tier, Decoupled from Post-Processing) */}
          <div className="rounded-lg border border-slate-800/90 bg-[#0D111A]">
            <button
              type="button"
              aria-expanded={advancedOpen}
              onClick={() => setAdvancedOpen((v) => !v)}
              className="flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-2 text-left text-xs transition-colors duration-150 hover:bg-slate-900/60"
            >
              <div className="flex min-w-0 items-center gap-2">
                <SlidersHorizontal
                  className="h-3.5 w-3.5 shrink-0 text-slate-400"
                  aria-hidden="true"
                />
                <span className="shrink-0 font-medium text-slate-300">生图规格</span>
                <span className="truncate font-mono text-[11px] text-slate-500">
                  {currentStyleLabel} · {currentPerspLabel} · {imageSize} · {currentPipelineLabel}
                </span>
              </div>
              {advancedOpen ? (
                <ChevronUp className="h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
              ) : (
                <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
              )}
            </button>

            {advancedOpen && (
              <div className="space-y-4 border-t border-slate-800/80 p-3.5">
                {/* Art Style (Strictly scoped to current tier) */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-medium text-slate-300">
                      {isHd2dArt ? '高清 2D 美术风格' : '像素美术风格'}
                    </span>
                    <span className="text-[10px] text-slate-500">仅影响 AI 生图</span>
                  </div>
                  <div
                    className={`grid gap-1.5 ${isHd2dArt ? 'grid-cols-2' : 'grid-cols-2 sm:grid-cols-3'}`}
                  >
                    {activeStyleOptions.map((opt) => {
                      const active = config.style === opt.id
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => onConfigChange({ ...config, style: opt.id })}
                          className={`cursor-pointer rounded-lg border px-2.5 py-1.5 text-left transition-colors duration-150 ${
                            active
                              ? isHd2dArt
                                ? 'border-emerald-400/60 bg-emerald-500/15 text-emerald-100'
                                : 'border-cyan-400/60 bg-cyan-500/15 text-cyan-100'
                              : 'border-slate-800 bg-[#111622] text-slate-300 hover:border-slate-700'
                          }`}
                        >
                          <div className="truncate text-[11px] font-semibold">{opt.label}</div>
                          <div className="truncate text-[10px] text-slate-400">{opt.desc}</div>
                        </button>
                      )
                    })}
                  </div>
                </div>

                {/* Camera Perspective */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-medium text-slate-300">镜头视角</span>
                    <span className="text-[10px] text-slate-500">需在定妆前确定</span>
                  </div>
                  <div className="grid grid-cols-3 gap-1.5">
                    {PERSPECTIVE_OPTIONS.map((persp) => (
                      <button
                        key={persp}
                        type="button"
                        onClick={() => onConfigChange({ ...config, perspective: persp })}
                        className={`cursor-pointer rounded-lg border px-2 py-1.5 text-[11px] font-medium transition-colors duration-150 ${
                          config.perspective === persp
                            ? 'border-cyan-400/60 bg-cyan-500/15 text-cyan-200'
                            : 'border-slate-800 bg-[#111622] text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {PERSPECTIVE_LABELS_ZH[persp]}
                      </button>
                    ))}
                  </div>
                </div>

                {/* AI Raw Output Resolution (Nano Banana 3 native tiers) */}
                {onImageSizeChange && (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-medium text-slate-300">AI 出图分辨率</span>
                      <span className="text-[10px] text-slate-500">
                        仅影响本步定妆，不带高第 2/3 步费用
                      </span>
                    </div>
                    <div
                      role="group"
                      aria-label="AI 出图分辨率"
                      className="grid grid-cols-3 gap-1.5"
                    >
                      {(
                        [
                          {
                            id: '1K' as GeminiImageSize,
                            title: '1K 推荐',
                            sub: `1024px · ${formatUsdApprox(estimateImageUnitUsd('1K'))}`,
                          },
                          {
                            id: '2K' as GeminiImageSize,
                            title: '2K 高清',
                            sub: `2048px · ${formatUsdApprox(estimateImageUnitUsd('2K'))}`,
                          },
                          {
                            id: '4K' as GeminiImageSize,
                            title: '4K 超清',
                            sub: `4096px · ${formatUsdApprox(estimateImageUnitUsd('4K'))}`,
                          },
                        ] as const
                      ).map((opt) => {
                        const active = imageSize === opt.id
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            disabled={busy}
                            aria-pressed={active}
                            onClick={() => onImageSizeChange(opt.id)}
                            className={`cursor-pointer rounded-lg border px-2 py-1.5 text-left transition-colors duration-150 disabled:opacity-50 ${
                              active
                                ? isHd2dArt
                                  ? 'border-emerald-400/60 bg-emerald-500/15 text-emerald-100'
                                  : 'border-cyan-400/60 bg-cyan-500/15 text-cyan-100'
                                : 'border-slate-800 bg-[#111622] text-slate-300 hover:border-slate-700'
                            }`}
                          >
                            <div className="text-[11px] font-semibold">{opt.title}</div>
                            <div className="mt-0.5 font-mono text-[10px] text-slate-400 tabular-nums">
                              {opt.sub}
                            </div>
                          </button>
                        )
                      })}
                    </div>
                  </div>
                )}

                {/* Tier-Isolated Generation Pipeline & Composition Density (NEVER crosses HD <-> Pixel!) */}
                {isHd2dArt ? (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-medium text-slate-300">高清 2D 生图管线</span>
                      <span className="text-[10px] text-emerald-300">Nano Banana 3 专属</span>
                    </div>
                    <div className="rounded-lg border border-emerald-400/40 bg-emerald-500/10 p-2.5 text-left">
                      <div className="text-[11px] font-semibold text-emerald-100">
                        原生透明底直出（RGBA · 不像素化）
                      </div>
                      <div className="mt-0.5 text-[10px] leading-relaxed text-slate-300">
                        定妆与 8 方位由 Nano Banana 3 直接生成 {GEMINI_IMAGE_SIZE_PIXELS[imageSize]}px ({imageSize}) 透明 PNG，第 3 步动作默认走 Omni 720p + 柔边抠图；最终导出尺寸（128/256/512px）可在右侧随时免费调节。
                      </div>
                    </div>
                  </div>
                ) : (
                  <>
                    {/* Pixel-Only AI Composition Density (only guides AI head-to-body ratio & detail density) */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-medium text-slate-300">AI 原图构图密度</span>
                        <span className="text-[10px] text-slate-500">仅影响 AI 比例，不改后期尺寸</span>
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        {(
                          [
                            {
                              size: 96 as SpriteSize,
                              active: isPixelDensityHd,
                              title: '高清像素构图（推荐）',
                              sub: '3.5~4 头身精细装备，适合 64~128px 后期输出',
                            },
                            {
                              size: 48 as SpriteSize,
                              active: !isPixelDensityHd,
                              title: '复古紧凑构图',
                              sub: '2.5 头身大块剪影，适合 32~48px 复古输出',
                            },
                          ] as const
                        ).map((opt) => (
                          <button
                            key={opt.size}
                            type="button"
                            onClick={() => onConfigChange({ ...config, spriteSize: opt.size })}
                            className={`cursor-pointer rounded-lg border p-2 text-left transition-colors duration-150 ${
                              opt.active
                                ? 'border-cyan-400/60 bg-cyan-500/15 text-cyan-100'
                                : 'border-slate-800 bg-[#111622] text-slate-300 hover:border-slate-700'
                            }`}
                          >
                            <div className="text-[11px] font-semibold">{opt.title}</div>
                            <div className="mt-0.5 text-[10px] leading-snug text-slate-400">
                              {opt.sub}
                            </div>
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Pixel-Only Generation Pipeline (Strictly stays inside Pixel mode) */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-medium text-slate-300">像素生图管线</span>
                        {config.sourceRenderMode === 'hd_cel' && !isPixelDensityHd && (
                          <span className="text-[10px] text-amber-300">建议搭配高清像素构图</span>
                        )}
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        {(
                          [
                            {
                              id: 'native_pixel',
                              title: SOURCE_RENDER_LABELS_ZH.native_pixel,
                              sub: 'AI 直接按硬边像素块绘制，32~96px 五官最清晰',
                            },
                            {
                              id: 'hd_cel',
                              title: SOURCE_RENDER_LABELS_ZH.hd_cel,
                              sub: 'AI 先出粗描边平涂底片，后期再压像素（适 96px+）',
                            },
                          ] as const
                        ).map((opt) => {
                          const active =
                            (config.sourceRenderMode === 'hd_cel' ? 'hd_cel' : 'native_pixel') ===
                            opt.id
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              onClick={() => onConfigChange({ ...config, sourceRenderMode: opt.id })}
                              className={`cursor-pointer rounded-lg border p-2.5 text-left transition-colors duration-150 ${
                                active
                                  ? 'border-cyan-400/60 bg-cyan-500/15 text-cyan-100'
                                  : 'border-slate-800 bg-[#111622] text-slate-300 hover:border-slate-700'
                              }`}
                            >
                              <div className="text-[11px] font-semibold">{opt.title}</div>
                              <div className="mt-0.5 text-[10px] leading-snug text-slate-400">
                                {opt.sub}
                              </div>
                            </button>
                          )
                        })}
                      </div>
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
        )}

        {/* Unified World Metric Height Class & Scale (Strictly local $0, locks Master + 8-Dir + ALL Actions!) */}
        <div className="space-y-2 border-t border-slate-800/80 pt-3">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-300">
              <Ruler className="h-3.5 w-3.5 text-amber-300" aria-hidden="true" />
              <span>体型身高标尺</span>
              <span className="text-[10px] font-normal text-slate-500">(锁全动作 · 本地 $0)</span>
            </span>
            <span className="font-mono text-[11px] text-emerald-300 tabular-nums">
              {activeHeightScale.toFixed(2)}H · 净高 {effectiveBodyPx}px
            </span>
          </div>
          <div className="grid grid-cols-5 gap-1">
            {CHARACTER_SCALE_CLASS_OPTIONS.map((cls) => {
              const active = activeScaleClass === cls.id
              return (
                <button
                  key={cls.id}
                  type="button"
                  title={`${cls.label}：${cls.desc}`}
                  aria-pressed={active}
                  onClick={() =>
                    onConfigChange({
                      ...config,
                      scaleClass: cls.id,
                      heightScale: cls.heightScale,
                    })
                  }
                  className={`cursor-pointer rounded-md border px-1.5 py-1 text-center text-[10px] font-medium transition-colors ${
                    active
                      ? 'border-amber-400/70 bg-amber-500/18 text-amber-200'
                      : 'border-slate-800 bg-[#0D111A] text-slate-400 hover:border-slate-700 hover:text-slate-200'
                  }`}
                >
                  <div>{cls.label.split(' ')[0]}</div>
                  <div className="font-mono text-[9px] opacity-80 tabular-nums">
                    {cls.heightScale.toFixed(2)}×
                  </div>
                </button>
              )
            })}
          </div>
          <div className="flex items-center gap-2.5">
            <input
              type="range"
              min={0.35}
              max={1.8}
              step={0.05}
              aria-label="精细调节角色身高倍率"
              value={activeHeightScale}
              onChange={(e) => {
                const v = Number(e.target.value)
                const nearest = CHARACTER_SCALE_CLASS_OPTIONS.reduce((best, cur) =>
                  Math.abs(cur.heightScale - v) < Math.abs(best.heightScale - v) ? cur : best
                )
                onConfigChange({
                  ...config,
                  scaleClass: nearest.id,
                  heightScale: v,
                })
              }}
              className="flex-1 accent-amber-400"
            />
            <span className="shrink-0 text-[10px] text-slate-400">{activeScaleMeta.desc.split('（')[0]}</span>
          </div>
        </div>

        {/* Primary Generation CTA — always above the fold */}
        <button
          type="button"
          disabled={busy || !config.prompt.trim()}
          onClick={() => void onGenerateMaster(demoMode ? activePresetId : undefined)}
          className="mt-auto flex w-full cursor-pointer items-center justify-center gap-2 rounded-lg bg-cyan-400 py-2.5 text-sm font-semibold text-slate-950 transition-colors duration-150 hover:bg-cyan-300 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-50"
        >
          {busy ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              <span>{busyLabel || '正在生成正面定妆图…'}</span>
            </>
          ) : (
            <>
              <Wand2 className="h-4 w-4" aria-hidden="true" />
              <span className="tabular-nums">
                {demoMode
                  ? '刷新当前范例定妆'
                  : rawMasterDataUrl
                    ? `重新生成正面定妆 (南向 S · ${singleImageCostLabel})`
                    : `生成正面定妆 (南向 S · ${singleImageCostLabel})`}
              </span>
            </>
          )}
        </button>
      </section>

      {/* Right Column: Master Concept Stage + Collapsible Character Sheet */}
      <section className="flex flex-col gap-4 lg:col-span-7">
        {/* Preview Stage Card */}
        <div className="flex flex-col rounded-xl border border-slate-800/90 bg-[#111622] p-5">
          {/* Header with View Toggle AND Direct Next-Step CTA */}
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 items-center gap-2">
                <h2
                  title={bible?.name ? `正面定妆预览 · ${bible.name}` : '正面定妆预览'}
                  className="truncate text-sm font-semibold text-white"
                >
                  正面定妆预览{bible?.name ? ` · ${bible.name}` : ''}
                </h2>
                <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-300 tabular-nums">
                  {viewMode === 'raw'
                    ? `AI 原图${rawMasterSizeText ? ` · ${rawMasterSizeText}` : ''}`
                    : `后期 ${processConfig.targetSize}×${processConfig.targetSize}px`}
                </span>
              </div>
              <p className="mt-0.5 text-xs text-slate-400">
                所有 8 方位转向与动画都将以此正面形象为准
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {hasMaster && lineupPeers.length > 0 && (
                <div
                  role="group"
                  aria-label="定妆预览视图"
                  className="inline-flex items-center rounded-lg border border-slate-800 bg-[#0D111A] p-0.5 text-[11px]"
                >
                  <button
                    type="button"
                    aria-pressed={stageLayoutMode === 'single'}
                    onClick={() => setStageLayoutMode('single')}
                    className={`cursor-pointer rounded-md px-2 py-1 font-medium transition-colors ${
                      stageLayoutMode === 'single'
                        ? 'bg-cyan-500/18 text-cyan-200'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    单人
                  </button>
                  <button
                    type="button"
                    aria-pressed={stageLayoutMode === 'lineup'}
                    onClick={() => setStageLayoutMode('lineup')}
                    title="把本角色与同风格其他角色/中立标杆并排摆在同一脚底基线上验收身高与画风 ($0)"
                    className={`inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 font-medium transition-colors ${
                      stageLayoutMode === 'lineup'
                        ? 'bg-amber-500/20 text-amber-200'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <Users className="h-3 w-3" aria-hidden="true" />
                    <span>合影 ({lineupPeers.length + 1})</span>
                  </button>
                </div>
              )}

              {!demoMode && masterHistory.length > 0 && onRestoreHistoryVersion && (
                <VersionPickerPopover
                  entries={masterHistory}
                  activeVersionId={activeMasterVersionId}
                  triggerLabel="定妆版本"
                  panelTitle="正面定妆版本库"
                  showQuickCompare
                  quickCompareLabel="切上一版"
                  onCreateManualSnapshot={onCreateManualMasterSnapshot}
                  disabled={busy}
                  onSelectVersion={onRestoreHistoryVersion}
                  onToggleStar={onToggleHistoryStar}
                  onDeleteVersion={onDeleteHistoryVersion}
                />
              )}

              {onOpenBibleModal && (
                <button
                  type="button"
                  onClick={onOpenBibleModal}
                  title="查看、手改或让 AI 看图重写角色一致性描述（用于锁定第 2、3 步的服装/装备/左右手与配色一致性）"
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-700/80 bg-[#0D111A] px-2.5 py-1.5 text-xs font-medium text-slate-200 transition-colors duration-150 hover:border-amber-400/50 hover:text-amber-100"
                >
                  <Palette className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
                  <span>一致性描述</span>
                  {bible && bible.colorPalette.length > 0 && (
                    <span className="hidden items-center gap-0.5 sm:inline-flex" aria-hidden="true">
                      {bible.colorPalette.slice(0, 3).map((hex, idx) => (
                        <span
                          key={`${hex}-${idx}`}
                          className="h-2 w-2 rounded-xs border border-white/20"
                          style={{ backgroundColor: normalizeHexColor(hex) }}
                        />
                      ))}
                    </span>
                  )}
                  {bible?.isAsymmetrical && (
                    <span
                      className="h-1.5 w-1.5 rounded-full bg-amber-400"
                      title="含非对称装备"
                      aria-hidden="true"
                    />
                  )}
                </button>
              )}

              <button
                type="button"
                disabled={!hasMaster || busy}
                onClick={onNextStage}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 transition-colors duration-150 hover:bg-emerald-400 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-45"
              >
                <span>下一步：8向锚点</span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>

          {/* Canvas Preview Stage */}
          <div className="relative flex min-h-[320px] items-center justify-center rounded-lg border border-slate-800 pixel-checker p-6">
            {hasMaster && stageLayoutMode === 'lineup' && lineupPeers.length > 0 ? (
              <div className="relative flex w-full flex-col items-center gap-3">
                <div className="relative flex w-full items-end justify-center gap-5 overflow-x-auto px-4 pt-6 pb-6">
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-x-0 bottom-6 border-b border-dashed border-cyan-400/50"
                  />
                  {/* Current Character Highlighted */}
                  <div className="relative flex shrink-0 flex-col items-center">
                    {rawMasterDataUrl && (
                      <img
                        src={rawMasterDataUrl}
                        alt={bible?.name || '当前角色'}
                        className={`h-44 w-44 object-contain drop-shadow-[0_6px_8px_rgba(0,0,0,0.45)] ${
                          !smooth ? 'pixel-crisp' : ''
                        }`}
                      />
                    )}
                    <span className="mt-1.5 rounded border border-cyan-400/50 bg-cyan-950/85 px-2 py-0.5 text-[11px] font-semibold text-cyan-200">
                      {bible?.name || '当前角色'}（本次）
                    </span>
                  </div>

                  {lineupPeers.map((peer) => (
                    <div key={peer.id} className="relative flex shrink-0 flex-col items-center">
                      <img
                        src={peer.imageUrl}
                        alt={peer.name}
                        className={`h-44 w-44 object-contain drop-shadow-[0_6px_8px_rgba(0,0,0,0.45)] ${
                          !smooth ? 'pixel-crisp' : ''
                        }`}
                      />
                      <span className="mt-1.5 max-w-[120px] truncate rounded border border-slate-700 bg-slate-950/85 px-2 py-0.5 text-[11px] text-slate-300">
                        {peer.name}
                      </span>
                    </div>
                  ))}
                </div>
                <p className="text-[11px] text-slate-400">
                  同屏排队合影（本地 $0）：对比头身比例、外描边粗细、光影方向与对比度是否像同一款游戏
                </p>
              </div>
            ) : hasMaster ? (
              <div className="flex flex-col items-center gap-3">
                {viewMode === 'pixel' && processedMaster ? (
                  <>
                    <PixelCanvas
                      buffer={processedMaster}
                      displaySize={previewDisplaySize}
                      showGrid={!smooth && processedMaster.width <= 48}
                      showBaseline
                      footMarginPx={smooth && processedMaster.width >= 256 ? 4 : 2}
                      smooth={smooth}
                      rulerOverlay={
                        showRuler
                          ? {
                              targetBodyPx: effectiveBodyPx,
                              standardBodyPx: effectiveStdBodyPx,
                              label: `${activeHeightScale.toFixed(2)}H`,
                            }
                          : null
                      }
                      className="rounded-lg border border-white/10 shadow-xl"
                    />
                    <div className="flex flex-wrap items-center justify-center gap-2 font-mono text-[11px] text-slate-400 tabular-nums">
                      <span>
                        后期输出 {processedMaster.width}×{processedMaster.height}px RGBA
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="text-emerald-300">
                        锁身高 {effectiveBodyPx}px ({activeHeightScale.toFixed(2)}H)
                      </span>
                      {smooth && previewScaleRatio > 1.15 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span
                            className="rounded bg-amber-500/12 px-1.5 py-0.5 font-sans text-[10px] text-amber-200"
                            title={`当前预览框在你的屏幕上占 ${previewPhysicalPx}×${previewPhysicalPx} 物理像素（把 ${processedMaster.width}px 图放大了 ${previewScaleRatio.toFixed(1)}×）；点下方「1:1 实寸」可按 1 图片像素 = 1 屏幕物理像素查看`}
                          >
                            物理放大 {previewScaleRatio.toFixed(1)}×
                          </span>
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                      <span className="inline-flex items-center gap-1.5">
                        {rawMasterHasAlpha ? (
                          <span className="text-emerald-300">
                            AI 原图 {rawMasterSizeText || ''} 原生透明底
                          </span>
                        ) : (
                          <>
                            AI 原图 {rawMasterSizeText || ''} 纯色幕
                            <span
                              className="inline-block h-2.5 w-2.5 rounded-xs border border-white/25"
                              style={{ backgroundColor: chromaHex }}
                              aria-hidden="true"
                            />
                            {chromaHex}
                          </>
                        )}
                      </span>
                      {demoMode && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-sans text-[11px] text-emerald-300">
                            实图范例预览
                          </span>
                        </>
                      )}
                    </div>
                  </>
                ) : (
                  rawMasterDataUrl && (
                    <>
                      <img
                        src={rawMasterDataUrl}
                        alt="AI 原始定妆图"
                        width={288}
                        height={288}
                        className={`max-h-[288px] w-auto rounded-lg border border-white/10 object-contain shadow-xl ${smooth ? '' : 'pixel-crisp'}`}
                      />
                      <div className="flex flex-wrap items-center justify-center gap-2 font-mono text-[11px] text-slate-300 tabular-nums">
                        <span className="text-cyan-300">
                          AI 原图分辨率 {rawMasterSizeText || '未知'}
                        </span>
                        <span aria-hidden="true" className="text-slate-600">
                          ·
                        </span>
                        <span>PNG</span>
                        {rawMasterBytes !== null && (
                          <>
                            <span aria-hidden="true" className="text-slate-600">
                              ·
                            </span>
                            <span>约 {formatBytesApprox(rawMasterBytes)}</span>
                          </>
                        )}
                        <span aria-hidden="true" className="text-slate-600">
                          ·
                        </span>
                        {rawMasterHasAlpha ? (
                          <span className="text-emerald-300">Nano Banana 3 原生透明底 (RGBA)</span>
                        ) : (
                          <span className="text-slate-400">
                            旧纯色幕 ({chromaHex})，点重新生成可出透明底
                          </span>
                        )}
                      </div>
                    </>
                  )
                )}

                {/* Unified Post-Processing Output Size & Raw Master Preview Bar (Strictly local $0) */}
                <div className="mt-1 flex flex-wrap items-center justify-center gap-2 rounded-lg border border-slate-800/90 bg-[#0D111A]/90 px-3 py-1.5">
                  <span className="text-[11px] text-slate-400">
                    后期输出尺寸 <span className="text-slate-500">(本地实时·$0)</span>
                  </span>
                  <div className="flex items-center gap-1">
                    {postSizeOptions.map((sz) => {
                      const active = viewMode === 'pixel' && processConfig.targetSize === sz
                      return (
                        <button
                          key={sz}
                          type="button"
                          aria-pressed={active}
                          onClick={() => {
                            setViewMode('pixel')
                            onProcessConfigChange({
                              ...processConfig,
                              targetSize: sz,
                              footMarginPx: postIsHdSmooth && sz >= 256 ? 4 : 2,
                              maxColors:
                                sz >= 64
                                  ? Math.max(processConfig.maxColors, 40)
                                  : Math.min(processConfig.maxColors, 24),
                            })
                          }}
                          className={`cursor-pointer rounded border px-2 py-0.5 font-mono text-[11px] tabular-nums transition-colors duration-150 ${
                            active
                              ? postIsHdSmooth
                                ? 'border-emerald-400/70 bg-emerald-500/18 text-emerald-200'
                                : 'border-cyan-400/70 bg-cyan-500/18 text-cyan-200'
                              : 'border-slate-800 bg-[#111622] text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          {sz}px
                        </button>
                      )
                    })}
                    {rawMasterDataUrl && (
                      <button
                        type="button"
                        aria-pressed={viewMode === 'raw'}
                        onClick={() => setViewMode('raw')}
                        title={`查看未缩放的 AI 原始定妆底片${rawMasterSizeText ? `（${rawMasterSizeText}）` : ''}，不修改后期输出尺寸设置`}
                        className={`cursor-pointer rounded border px-2 py-0.5 text-[11px] font-medium transition-colors duration-150 ${
                          viewMode === 'raw'
                            ? 'border-cyan-400/70 bg-cyan-500/18 text-cyan-200'
                            : 'border-slate-800 bg-[#111622] text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        原图
                      </button>
                    )}
                  </div>
                  {viewMode === 'pixel' && (
                    <div
                      role="group"
                      aria-label="预览比例"
                      className="ml-1 inline-flex items-center rounded border border-slate-800 bg-[#111622] p-0.5 text-[10px]"
                    >
                      <button
                        type="button"
                        aria-pressed={previewZoom === 'actual'}
                        onClick={() => setPreviewZoom('actual')}
                        title={`按真实物理像素 1:1 预览（你的屏幕倍率 ${deviceDpr}×，${processConfig.targetSize}px 图片对应屏幕物理 ${processConfig.targetSize}×${processConfig.targetSize} 像素点，零插值拉伸）`}
                        className={`cursor-pointer rounded px-1.5 py-0.5 transition-colors duration-150 ${
                          previewZoom === 'actual'
                            ? smooth
                              ? 'bg-emerald-500/20 text-emerald-200'
                              : 'bg-cyan-500/20 text-cyan-200'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        1:1 实寸
                      </button>
                      <button
                        type="button"
                        aria-pressed={previewZoom === 'fit'}
                        onClick={() => setPreviewZoom('fit')}
                        title={
                          smooth
                            ? '拉大到统一预览框方便检查构图（小尺寸会平滑放大）'
                            : '按物理整数倍放大方便逐像素检查（无大小像素不均）'
                        }
                        className={`cursor-pointer rounded px-1.5 py-0.5 transition-colors duration-150 ${
                          previewZoom === 'fit'
                            ? smooth
                              ? 'bg-emerald-500/20 text-emerald-200'
                              : 'bg-cyan-500/20 text-cyan-200'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {smooth ? '适应框' : '整数放大'}
                      </button>
                    </div>
                  )}
                  {viewMode === 'pixel' && (
                    <button
                      type="button"
                      aria-pressed={showRuler}
                      onClick={() => setShowRuler((v) => !v)}
                      title="叠加世界标尺线（0.0H 脚底基线 / 1.0H 标准成人身高线），核对全角色与全动作净高是否一致"
                      className={`inline-flex cursor-pointer items-center gap-1 rounded border px-2 py-0.5 text-[10px] font-medium transition-colors ${
                        showRuler
                          ? 'border-amber-400/60 bg-amber-500/18 text-amber-200'
                          : 'border-slate-800 bg-[#111622] text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      <Ruler className="h-3 w-3" aria-hidden="true" />
                      <span>标尺线</span>
                    </button>
                  )}
                  {onOpenMasterCalibrator && rawMasterDataUrl && (
                    <button
                      type="button"
                      onClick={onOpenMasterCalibrator}
                      title="打开正视图标尺微调弹窗（$0 手拖头顶/脚底/重心线，或一键重跑 AI 视觉定标）"
                      className={`inline-flex cursor-pointer items-center gap-1 rounded border px-2 py-0.5 text-[10px] font-medium transition-colors ${
                        masterCalibration
                          ? masterCalibration.source === 'manual'
                            ? 'border-amber-400/50 bg-amber-500/12 text-amber-200 hover:bg-amber-500/20'
                            : 'border-emerald-400/45 bg-emerald-500/12 text-emerald-200 hover:bg-emerald-500/20'
                          : 'border-slate-800 bg-[#111622] text-slate-300 hover:border-amber-400/50 hover:text-amber-200'
                      }`}
                    >
                      <Ruler className="h-3 w-3" aria-hidden="true" />
                      <span>
                        {masterCalibration
                          ? masterCalibration.source === 'manual'
                            ? '标尺·手动'
                            : '标尺·AI'
                          : '调标尺 ($0)'}
                      </span>
                    </button>
                  )}
                  {onAuditMasterEntry && rawMasterDataUrl && (
                    <button
                      type="button"
                      disabled={busy || masterAuditBusy}
                      onClick={() => void onAuditMasterEntry()}
                      title={
                        demoMode
                          ? '在演示模式下免费检查透明边缘白边/裁切与脚底留白（$0）'
                          : '把正视图铺在暗底 #1A1F27 上做单源入口体检：查白边、脚底裁切、画风与下游可行性（约 $0.001）'
                      }
                      className={`inline-flex cursor-pointer items-center gap-1 rounded border px-2 py-0.5 text-[10px] font-medium transition-colors disabled:opacity-50 ${
                        masterEntryAudit
                          ? masterEntryAudit.strictPass
                            ? 'border-emerald-400/50 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25'
                            : 'border-amber-400/55 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25'
                          : 'border-slate-800 bg-[#111622] text-slate-300 hover:border-cyan-400/55 hover:text-cyan-200'
                      }`}
                    >
                      {masterAuditBusy ? (
                        <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                      ) : (
                        <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                      )}
                      <span>
                        {masterAuditBusy
                          ? '体检中…'
                          : masterEntryAudit
                            ? masterEntryAudit.strictPass
                              ? `入口通过 · ${masterEntryAudit.artQualityScore}`
                              : `入口待修 · ${masterEntryAudit.artQualityScore}`
                            : demoMode
                              ? '入口体检 ($0)'
                              : '入口体检'}
                      </span>
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div className="flex flex-col items-center gap-2.5 text-center">
                <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-slate-800 bg-[#0D111A]">
                  <Sparkles className="h-5 w-5 text-cyan-400/75" aria-hidden="true" />
                </div>
                <p className="text-sm font-medium text-slate-200">尚未生成正面定妆图</p>
                <p className="max-w-xs text-xs text-slate-400">
                  在左侧选一个范例，或填好角色描述后点击「生成正面定妆」。
                </p>
              </div>
            )}
          </div>

          {/* Transparent Pipeline I/O Summary Strip */}
          <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-slate-800/80 bg-[#0D111A]/85 px-3 py-1.5 font-mono text-[11px] text-slate-400 tabular-nums">
            <span className="font-sans font-medium text-slate-500">本步链路</span>
            <span>
              输入 文字描述{config.referenceImageDataUrl ? '+参考图' : ''}
            </span>
            <span aria-hidden="true" className="text-slate-600">
              →
            </span>
            <span className="text-cyan-300">
              AI 输出 1:1 透明 PNG ({imageSize} · {GEMINI_IMAGE_SIZE_PIXELS[imageSize]}px)
            </span>
            <span aria-hidden="true" className="text-slate-600">
              →
            </span>
            <span className="text-emerald-300">
              本地后期 {processConfig.targetSize}px ($0)
            </span>
          </div>

          {/* Master Entry Gate Audit Report Strip */}
          {masterEntryAudit && rawMasterDataUrl && (
            <div
              className={`mt-3 space-y-2 rounded-lg border p-3 text-xs ${
                masterEntryAudit.strictPass
                  ? 'border-emerald-500/35 bg-emerald-500/8 text-emerald-100'
                  : 'border-amber-500/40 bg-amber-500/10 text-amber-100'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 font-semibold">
                  <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>
                    {masterEntryAudit.strictPass
                      ? '正面定妆入口体检通过'
                      : '入口体检发现需修复项（建议先微调再进入 8 方向/动作）'}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px] tabular-nums">
                  <span className="rounded bg-slate-950/75 px-2 py-0.5 text-emerald-200">
                    画质 {masterEntryAudit.artQualityScore}
                  </span>
                  <span className="rounded bg-slate-950/75 px-2 py-0.5 text-cyan-200">
                    转向就绪 {masterEntryAudit.turnaroundReadinessScore}
                  </span>
                  <span className="rounded bg-slate-950/75 px-2 py-0.5 text-violet-200">
                    构图安全 {masterEntryAudit.framingScore}
                  </span>
                  {masterEntryAudit.pixelStats && (
                    <span className="rounded bg-slate-950/75 px-2 py-0.5 text-slate-300">
                      主体占比 {Math.round(masterEntryAudit.pixelStats.opaqueFillRatio * 100)}%
                    </span>
                  )}
                </div>
              </div>
              <p className="text-[11px] leading-relaxed text-slate-200">
                {masterEntryAudit.summary}
              </p>
              {masterEntryAudit.issues.length > 0 && (
                <ul className="space-y-1 pl-4 text-[11px] list-disc">
                  {masterEntryAudit.issues.slice(0, 4).map((iss, idx) => (
                    <li
                      key={`${iss.category}-${idx}`}
                      className={
                        iss.severity === 'blocker' ? 'text-rose-200' : 'text-amber-100/90'
                      }
                    >
                      <span className="font-semibold">
                        [{iss.severity === 'blocker' ? '硬阻断' : iss.severity === 'major' ? '需修复' : '建议'}]
                      </span>{' '}
                      {iss.description}
                    </li>
                  ))}
                </ul>
              )}
              {masterEntryAudit.suggestedEditPrompt && !demoMode && (
                <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                  <span className="text-[11px] text-slate-300">
                    推荐微调：{masterEntryAudit.suggestedEditPrompt}
                  </span>
                  <button
                    type="button"
                    onClick={() => setEditPrompt(masterEntryAudit.suggestedEditPrompt || '')}
                    className="cursor-pointer rounded border border-cyan-400/50 bg-cyan-500/15 px-2.5 py-1 text-[10px] font-semibold text-cyan-200 hover:bg-cyan-500/25"
                  >
                    填入下方微调框
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Conversational Local Refinement (clean inline bar) */}
          {rawMasterDataUrl && (
            <div className="mt-3">
              {demoMode ? (
                <p className="text-xs text-slate-400">
                  提示：切到顶部「AI 实时」模式后，可直接在这里输入指令微调发型、配饰或颜色（例如“把披风改成墨绿色”）。
                </p>
              ) : (
                <div className="space-y-2.5">
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <div className="relative flex-1">
                      <MessageSquarePlus
                        className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-slate-500"
                        aria-hidden="true"
                      />
                      <input
                        type="text"
                        name="masterEditPrompt"
                        autoComplete="off"
                        aria-label="局部微调指令"
                        value={editPrompt}
                        onChange={(e) => setEditPrompt(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault()
                            if (e.nativeEvent.isComposing || e.keyCode === 229) return
                            void handleSubmitEdit()
                          }
                        }}
                        placeholder="不满意细节？输入局部微调指令，如“把披风改成墨绿色、加金色头饰”…"
                        disabled={busy}
                        className="w-full rounded-lg border border-slate-700/80 bg-[#0D111A] py-2 pr-3 pl-9 text-xs text-slate-100 placeholder-slate-500 transition-colors duration-150 focus:border-cyan-400 disabled:opacity-60"
                      />
                    </div>
                    {rawMasterDataUrl && (
                      <button
                        type="button"
                        aria-pressed={overlayOpen}
                        onClick={() => setOverlayOpen((v) => !v)}
                        title="在定妆原图上用红笔圈选或涂抹硬遮罩（遮罩外像素 100% 锁定不变暗）"
                        className={`inline-flex shrink-0 cursor-pointer items-center justify-center gap-1 rounded-lg border px-3 py-2 text-xs font-medium transition-colors ${
                          overlayOpen
                            ? 'border-rose-400/60 bg-rose-500/18 text-rose-100'
                            : 'border-slate-700 bg-[#0D111A] text-slate-300 hover:border-cyan-400/50 hover:text-cyan-100'
                        }`}
                      >
                        <Wand2 className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>
                          {overlayOpen
                            ? overlayPayload?.hasDrawing
                              ? overlayPayload.mode === 'mask'
                                ? '已涂硬遮罩'
                                : '已红笔圈选'
                              : '收起画板'
                            : '涂鸦/硬遮罩'}
                        </span>
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={busy || !editPrompt.trim()}
                      onClick={() => void handleSubmitEdit()}
                      title={`调用 Nano Banana 3 (${imageSize}) 局部修改 AI 原图底片，预估费用 ${singleImageCostLabel}`}
                      className="inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/12 px-4 py-2 text-xs font-semibold text-cyan-200 transition-colors duration-150 hover:bg-cyan-500/20 disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                      <span className="tabular-nums">局部微调 ({singleImageCostLabel})</span>
                    </button>
                  </div>

                  {overlayOpen && rawMasterDataUrl && (
                    <CanvasMarkupMaskOverlay
                      imageUrl={rawMasterDataUrl}
                      allowedModes={['mask', 'markup']}
                      initialMode="mask"
                      pixelCrisp={!smooth}
                      maxHeightClass="max-h-[280px]"
                      onChange={setOverlayPayload}
                    />
                  )}
                </div>
              )}
            </div>
          )}

          {/* Stage 5: Collapsible VN Facial Expressions (head-locked 0-drift) & Faction Palette Swaps */}
          {rawMasterDataUrl && onGenerateCharacterVariant && (
            <div className="mt-3 rounded-lg border border-slate-800/90 bg-[#0D111A]">
              <button
                type="button"
                aria-expanded={variantsOpen}
                onClick={() => setVariantsOpen((v) => !v)}
                className="flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-2 text-left text-xs font-medium text-slate-200 transition-colors hover:bg-slate-900/70"
              >
                <span className="inline-flex items-center gap-2">
                  <Palette className="h-3.5 w-3.5 text-amber-300" aria-hidden="true" />
                  <span>立绘表情差分 & 阵营换色换皮</span>
                  {characterVariants.length > 0 && (
                    <span className="rounded bg-amber-500/18 px-1.5 py-0.5 font-mono text-[10px] text-amber-200">
                      {characterVariants.length}
                    </span>
                  )}
                </span>
                <span className="inline-flex items-center gap-1 text-[10px] text-slate-400">
                  <span>锁身体 0 漂移 · 一键派生 NPC 皮肤</span>
                  {variantsOpen ? (
                    <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : (
                    <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                </span>
              </button>

              {variantsOpen && (
                <div className="space-y-3 border-t border-slate-800/80 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="inline-flex items-center gap-1 rounded-md border border-slate-800 bg-[#111622] p-0.5 text-[11px]">
                      <button
                        type="button"
                        aria-pressed={variantTab === 'expression'}
                        onClick={() => setVariantTab('expression')}
                        className={`cursor-pointer rounded px-2.5 py-1 font-medium ${
                          variantTab === 'expression'
                            ? 'bg-amber-500/20 text-amber-100'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        表情差分（锁身体）
                      </button>
                      <button
                        type="button"
                        aria-pressed={variantTab === 'palette_swap'}
                        onClick={() => setVariantTab('palette_swap')}
                        className={`cursor-pointer rounded px-2.5 py-1 font-medium ${
                          variantTab === 'palette_swap'
                            ? 'bg-violet-500/20 text-violet-100'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        阵营换色换皮
                      </button>
                    </div>
                    <span className="text-[10px] text-slate-500">
                      {variantTab === 'expression'
                        ? '自动上半部头脸硬遮罩，服装/武器像素 100% 锁定不变暗'
                        : '保持 100% 相同剪影与姿势，仅换全套阵营配色'}
                    </span>
                  </div>

                  {/* Quick Preset Pills */}
                  <div className="flex flex-wrap gap-1.5">
                    {(variantTab === 'expression'
                      ? CHARACTER_EXPRESSION_PRESETS
                      : CHARACTER_PALETTE_SWAP_PRESETS
                    ).map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        disabled={busy || demoMode}
                        onClick={() => {
                          setVariantLabelInput(preset.label)
                          setVariantPromptInput(preset.prompt)
                          void onGenerateCharacterVariant({
                            kind: preset.kind,
                            label: preset.label,
                            prompt: preset.prompt,
                          })
                        }}
                        title={`一键生成「${preset.label}」(${singleImageCostLabel})`}
                        className={`cursor-pointer rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
                          variantTab === 'expression'
                            ? 'border-amber-500/35 bg-amber-500/10 text-amber-100 hover:bg-amber-500/22'
                            : 'border-violet-500/35 bg-violet-500/10 text-violet-100 hover:bg-violet-500/22'
                        }`}
                      >
                        + {preset.label}
                      </button>
                    ))}
                  </div>

                  {/* Custom Variant Input Row */}
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <input
                      type="text"
                      aria-label="自定义变体名称"
                      value={variantLabelInput}
                      onChange={(e) => setVariantLabelInput(e.target.value)}
                      placeholder={variantTab === 'expression' ? '名称（如：冷笑）' : '名称（如：沙漠金）'}
                      disabled={busy || demoMode}
                      className="w-full rounded-md border border-slate-800 bg-[#111622] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus:border-amber-400 sm:w-32"
                    />
                    <input
                      type="text"
                      aria-label="自定义变体描述"
                      value={variantPromptInput}
                      onChange={(e) => setVariantPromptInput(e.target.value)}
                      placeholder={
                        variantTab === 'expression'
                          ? '自定义表情细节（如：嘴角微微上扬、眼神坚毅带泪光）'
                          : '自定义阵营配色（如：圣洁白金铠甲配猩红披风与宝石蓝点缀）'
                      }
                      disabled={busy || demoMode}
                      className="flex-1 rounded-md border border-slate-800 bg-[#111622] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus:border-amber-400"
                    />
                    <button
                      type="button"
                      disabled={busy || demoMode || !variantPromptInput.trim()}
                      onClick={() =>
                        void onGenerateCharacterVariant({
                          kind: variantTab,
                          label:
                            variantLabelInput.trim() ||
                            (variantTab === 'expression' ? '自定义表情' : '自定义换皮'),
                          prompt: variantPromptInput.trim(),
                        })
                      }
                      className="inline-flex shrink-0 cursor-pointer items-center justify-center gap-1 rounded-md bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950 transition-colors hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>生成 ({singleImageCostLabel})</span>
                    </button>
                  </div>

                  {/* Saved Variants Gallery */}
                  {characterVariants.length > 0 && (
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4">
                      {characterVariants.map((v) => (
                        <div
                          key={v.id}
                          className="group flex flex-col gap-1.5 rounded-lg border border-slate-800 bg-[#111622] p-2"
                        >
                          <div className="relative flex aspect-square items-center justify-center overflow-hidden rounded border border-slate-800/80 pixel-checker p-1">
                            {v.imageUrl && (
                              <img
                                src={v.imageUrl}
                                alt={v.label}
                                className={`max-h-full max-w-full object-contain ${
                                  !smooth ? 'pixel-crisp' : ''
                                }`}
                              />
                            )}
                            <span
                              className={`absolute top-1 left-1 rounded px-1 py-0.5 text-[9px] font-semibold ${
                                v.kind === 'palette_swap'
                                  ? 'bg-violet-500/85 text-white'
                                  : 'bg-amber-500/85 text-slate-950'
                              }`}
                            >
                              {v.kind === 'palette_swap' ? '换皮' : '表情'}
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-1">
                            <span className="truncate text-[11px] font-medium text-slate-200">
                              {v.label}
                            </span>
                            <div className="flex shrink-0 items-center gap-1">
                              {v.imageUrl && (
                                <a
                                  href={v.imageUrl}
                                  download={`${activeProjectId || 'hero'}_${v.id}.png`}
                                  title="下载此差分 PNG"
                                  className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-cyan-200"
                                >
                                  <Download className="h-3 w-3" aria-hidden="true" />
                                </a>
                              )}
                              {onDeleteCharacterVariant && (
                                <button
                                  type="button"
                                  aria-label={`删除变体 ${v.label}`}
                                  onClick={() => void onDeleteCharacterVariant(v.id)}
                                  className="cursor-pointer rounded p-1 text-slate-500 hover:bg-rose-500/15 hover:text-rose-300"
                                >
                                  <Trash2 className="h-3 w-3" aria-hidden="true" />
                                </button>
                              )}
                            </div>
                          </div>
                          {v.kind === 'palette_swap' && onForkCharacterVariant && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void onForkCharacterVariant(v.id)}
                              className="w-full cursor-pointer rounded border border-violet-500/40 bg-violet-500/12 px-2 py-1 text-[10px] font-medium text-violet-100 transition-colors hover:bg-violet-500/25 disabled:opacity-45"
                            >
                              一键派生为独立新角色 →
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </section>
    </div>
  )
}
