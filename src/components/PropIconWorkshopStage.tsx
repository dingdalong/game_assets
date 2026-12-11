import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Archive,
  ArrowRight,
  Check,
  CheckCircle2,
  Contrast,
  Download,
  Eye,
  FolderSync,
  Gem,
  Grid,
  Layers,
  Loader2,
  Package,
  Pause,
  Pencil,
  Play,
  Ruler,
  ShieldCheck,
  Sparkles,
  Swords,
  Trash2,
  Wand2,
} from 'lucide-react'
import {
  estimateImageUnitUsd,
  formatUsdApprox,
  PROP_ICON_CATEGORY_META,
  PROP_ICON_PRESETS,
  WORLD_PROP_HEIGHT_PRESETS,
  type GeminiImageSize,
  type ModularEquipmentPart,
  type PropIconAsset,
  type PropIconCategory,
  type PropRarityTier,
  type SceneProject,
  type SceneProjectSummary,
  type SkillIconFraming,
  type StylePackSummary,
  type SyncExportFilePayload,
  type WorldMetricsSpec,
} from '@shared/types'
import type { PropStep } from './HeaderBar'
import {
  buildIconPackExportFiles,
  computeIconAtlasLayout,
  downloadEquipmentIconPng,
  exportIconPackZipBlob,
  getRetinaPhysicalCssSize,
  ICON_RARITY_FRAMES,
  renderEquipmentIconDataUrl,
  type IconExportSize,
  type IconPackExportItem,
  type IconRarityFrame,
} from '../lib/iconExport'
import {
  compileRuntimeCanvases,
  drawCharacterFrameOnCanvas,
  type PlayableCharacterRuntime,
} from '../lib/characterRuntime'

interface PropIconWorkshopStageProps {
  activeStep: PropStep
  onStepChange: (step: PropStep) => void
  stylePacks: StylePackSummary[]
  filterStylePackId: string
  propsList: PropIconAsset[]
  modularParts: ModularEquipmentPart[]
  scenes: SceneProjectSummary[]
  activeScene: SceneProject
  activeCharacterRuntime: PlayableCharacterRuntime
  worldMetrics?: WorldMetricsSpec
  imageSize: GeminiImageSize
  onImageSizeChange: (size: GeminiImageSize) => void
  demoMode: boolean
  busy: boolean
  busyLabel: string
  onGenerateProp: (params: {
    name?: string
    category: PropIconCategory
    framing?: SkillIconFraming
    rarityHint?: PropRarityTier
    worldHeightRatio?: number
    frameCount?: number
    prompt: string
    paletteNote?: string
    stylePackId?: string | null
    seriesRefPropId?: string | null
    seriesRefPartId?: string | null
    imageSize: GeminiImageSize
  }) => Promise<PropIconAsset | null>
  onGenerateVariant: (
    id: string,
    params: { label?: string; variantPrompt: string; imageSize: GeminiImageSize }
  ) => Promise<PropIconAsset | null>
  onAuditProp: (id: string) => Promise<PropIconAsset | null>
  onUpdateProp: (
    id: string,
    patch: Partial<Pick<PropIconAsset, 'name' | 'rarityHint' | 'worldHeightRatio'>>
  ) => Promise<PropIconAsset | null>
  onDeleteProp: (id: string) => Promise<void>
  onDeleteVariant: (id: string, variantId: string) => Promise<PropIconAsset | null>
  onSyncExportProps?: (files: SyncExportFilePayload[], subfolderSlug: string) => Promise<void>
}

interface UnifiedIconEntry {
  uid: string
  exportId: string
  name: string
  source: 'prop_workshop' | 'prop_variant' | 'modular_part' | 'scene_prop'
  sourceLabel: string
  category: PropIconCategory
  imageUrl: string
  rarity: IconRarityFrame
  fullBleed: boolean
  pixelCrisp: boolean
  stylePackId: string | null
}

const RARITY_LABELS_ZH: Record<PropRarityTier, string> = {
  none: '透明底',
  common: '普通灰',
  rare: '精良蓝',
  epic: '史诗紫',
  legendary: '传说金',
}

const SCALE_STAGE_W = 854
const SCALE_STAGE_H = 480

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

export function PropIconWorkshopStage({
  activeStep,
  onStepChange,
  stylePacks,
  filterStylePackId,
  propsList,
  modularParts,
  scenes,
  activeScene,
  activeCharacterRuntime,
  worldMetrics,
  imageSize,
  onImageSizeChange,
  demoMode,
  busy,
  busyLabel,
  onGenerateProp,
  onGenerateVariant,
  onAuditProp,
  onUpdateProp,
  onDeleteProp,
  onDeleteVariant,
  onSyncExportProps,
}: PropIconWorkshopStageProps) {
  const activeStyleSummary = useMemo(
    () => stylePacks.find((s) => s.id === filterStylePackId) || null,
    [stylePacks, filterStylePackId]
  )
  const isPixelStyle = activeStyleSummary?.artRoute === 'pixel'
  const unitCostLabel = formatUsdApprox(estimateImageUnitUsd(imageSize))

  const visibleProps = useMemo(
    () => (filterStylePackId ? propsList.filter((p) => p.stylePackId === filterStylePackId) : propsList),
    [propsList, filterStylePackId]
  )
  const visibleParts = useMemo(
    () =>
      filterStylePackId
        ? modularParts.filter((p) => p.stylePackId === filterStylePackId)
        : modularParts,
    [modularParts, filterStylePackId]
  )

  // --- Step 1: Creation & State Variant Form State ---
  const [category, setCategory] = useState<PropIconCategory>('inventory_icon')
  const [framing, setFraming] = useState<SkillIconFraming>('full_bleed')
  const [rarityHint, setRarityHint] = useState<PropRarityTier>('rare')
  const [worldHeightRatio, setWorldHeightRatio] = useState<number>(0.55)
  const [vfxFrameCount, setVfxFrameCount] = useState<6 | 8>(6)
  const [vfxPlaying, setVfxPlaying] = useState(true)
  const [vfxFps, setVfxFps] = useState(10)
  const [vfxBackdrop, setVfxBackdrop] = useState<'checker' | 'dark'>('dark')
  const vfxCanvasRef = useRef<HTMLCanvasElement>(null)
  const [propName, setPropName] = useState('')
  const [propPrompt, setPropPrompt] = useState('')
  const [paletteNote, setPaletteNote] = useState('')
  const [seriesRefKey, setSeriesRefKey] = useState<string>('') // '' | 'prop:<id>' | 'part:<id>'
  const [libraryFilter, setLibraryFilter] = useState<PropIconCategory | 'all'>('all')
  const [selectedPropId, setSelectedPropId] = useState<string | null>(null)
  const [activeVariantId, setActiveVariantId] = useState<string | null>(null)
  const [variantLabel, setVariantLabel] = useState('')
  const [variantPrompt, setVariantPrompt] = useState('')
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [editingPropName, setEditingPropName] = useState(false)
  const [draftPropName, setDraftPropName] = useState('')

  // Step 1 live 128/64/32px preview cache (runs ONLY on Step 1 when an asset is selected)
  const [step1PreviewRarity, setStep1PreviewRarity] = useState<IconRarityFrame>('rare')
  const [step1Previews, setStep1Previews] = useState<{
    s128: string | null
    s64: string | null
    s32: string | null
    sil64: string | null
  }>({ s128: null, s64: null, s32: null, sil64: null })

  // --- Step 2: Unified Backpack Grid / Silhouette Blind Test / World Scale Inspector ---
  const [inspectSubTab, setInspectSubTab] = useState<'grid' | 'world_scale'>('grid')
  const [gridSlotPx, setGridSlotPx] = useState<32 | 48 | 64>(64)
  const [silhouetteTest, setSilhouetteTest] = useState(false)
  const [gridRarityMode, setGridRarityMode] = useState<IconRarityFrame | 'per_item'>('per_item')
  const [simulateCooldown, setSimulateCooldown] = useState(false)
  const [selectedInspectUid, setSelectedInspectUid] = useState<string | null>(null)
  const [renderedGridUrls, setRenderedGridUrls] = useState<Record<string, string>>({})
  const [inspectedPreviewUrl, setInspectedPreviewUrl] = useState<string | null>(null)

  // Step 2B: World Prop In-Scene Scale Checker
  const [scaleBackdropUrl, setScaleBackdropUrl] = useState<string>('')
  const [scalePropId, setScalePropId] = useState<string>('')
  const [scaleUseVariantId, setScaleUseVariantId] = useState<string | null>(null)
  const [propScaleMult, setPropScaleMult] = useState<number>(0.55)
  const [charScaleMult, setCharScaleMult] = useState<number>(1.0)
  const [propOffsetX, setPropOffsetX] = useState<number>(115)
  const [showGroundShadows, setShowGroundShadows] = useState<boolean>(true)
  const scaleCanvasRef = useRef<HTMLCanvasElement>(null)

  // --- Step 3: Batch Atlas & Engine Export ---
  const [selectedExportUids, setSelectedExportUids] = useState<Record<string, boolean>>({})
  const [exportSizes, setExportSizes] = useState<IconExportSize[]>([32, 64, 128])
  const [exportRarityMode, setExportRarityMode] = useState<IconRarityFrame | 'per_item'>('per_item')
  const [includeAtlas, setIncludeAtlas] = useState(true)
  const [exporting, setExporting] = useState<'zip' | 'sync' | null>(null)

  // Unified cross-workshop icon pool: Phase 4 Props + Variants + Phase 2 Equipment Parts + Phase 3 Scene Props
  // (Excludes `vfx_sheet` wide horizontal sprite strips which have their own Step 1 animated player & export)
  const unifiedIcons: UnifiedIconEntry[] = useMemo(() => {
    const out: UnifiedIconEntry[] = []
    for (const p of visibleProps) {
      if (p.category === 'vfx_sheet') continue
      if (p.imageUrl) {
        out.push({
          uid: `prop:${p.id}`,
          exportId: p.id,
          name: p.name,
          source: 'prop_workshop',
          sourceLabel: PROP_ICON_CATEGORY_META[p.category].shortLabel,
          category: p.category,
          imageUrl: p.imageUrl,
          rarity: p.rarityHint,
          fullBleed: p.category === 'skill_icon' && p.framing === 'full_bleed',
          pixelCrisp: p.isPixelStyle,
          stylePackId: p.stylePackId,
        })
      }
      for (const v of p.variants || []) {
        if (!v.imageUrl) continue
        out.push({
          uid: `propvar:${p.id}:${v.id}`,
          exportId: `${p.id}_${v.id}`,
          name: `${p.name} · ${v.label}`,
          source: 'prop_variant',
          sourceLabel: '状态变体',
          category: p.category,
          imageUrl: v.imageUrl,
          rarity: p.rarityHint,
          fullBleed: p.category === 'skill_icon' && p.framing === 'full_bleed',
          pixelCrisp: p.isPixelStyle,
          stylePackId: p.stylePackId,
        })
      }
    }
    for (const part of visibleParts) {
      if (!part.imageUrl) continue
      out.push({
        uid: `part:${part.id}`,
        exportId: part.id,
        name: part.name,
        source: 'modular_part',
        sourceLabel: '装备拆件',
        category: 'inventory_icon',
        imageUrl: part.imageUrl,
        rarity: 'rare',
        fullBleed: false,
        pixelCrisp: isPixelStyle,
        stylePackId: part.stylePackId,
      })
    }
    for (const sp of activeScene.props || []) {
      if (!sp.imageUrl) continue
      out.push({
        uid: `sceneprop:${sp.id}`,
        exportId: sp.id,
        name: sp.name,
        source: 'scene_prop',
        sourceLabel: '场景物件',
        category: 'world_prop',
        imageUrl: sp.imageUrl,
        rarity: 'none',
        fullBleed: false,
        pixelCrisp: isPixelStyle,
        stylePackId: activeScene.stylePackId,
      })
    }
    return out
  }, [visibleProps, visibleParts, activeScene.props, activeScene.stylePackId, isPixelStyle])

  // Auto-select first saved prop on Step 1
  useEffect(() => {
    if (selectedPropId && propsList.some((p) => p.id === selectedPropId)) return
    if (visibleProps.length > 0) setSelectedPropId(visibleProps[0].id)
    else if (propsList.length > 0) setSelectedPropId(propsList[0].id)
    else setSelectedPropId(null)
  }, [propsList, visibleProps, selectedPropId])

  const selectedProp = useMemo(
    () => propsList.find((p) => p.id === selectedPropId) || null,
    [propsList, selectedPropId]
  )

  useEffect(() => {
    setActiveVariantId(null)
    if (selectedProp) {
      setStep1PreviewRarity(selectedProp.rarityHint)
      if (selectedProp.category === 'vfx_sheet' && selectedProp.fps) {
        setVfxFps(selectedProp.fps)
      }
    }
  }, [selectedProp?.id])

  const activeStep1ImageUrl = useMemo(() => {
    if (!selectedProp) return null
    if (activeVariantId) {
      const found = selectedProp.variants.find((v) => v.id === activeVariantId)
      if (found?.imageUrl) return found.imageUrl
    }
    return selectedProp.imageUrl || null
  }, [selectedProp, activeVariantId])

  // Step 1 Retina-DPR animated VFX Sprite Sheet playback loop
  useEffect(() => {
    if (
      activeStep !== 'create' ||
      !selectedProp ||
      selectedProp.category !== 'vfx_sheet' ||
      !activeStep1ImageUrl
    ) {
      return
    }
    const canvas = vfxCanvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    let cancelled = false
    let raf = 0
    const cols = Math.max(2, selectedProp.sheetCols || selectedProp.frameCount || 6)
    const rows = Math.max(1, selectedProp.sheetRows || 1)
    const totalFrames = Math.max(2, selectedProp.frameCount || cols * rows)
    const displaySize = 184
    const dpr = Math.min(2, Math.max(1, Math.round(window.devicePixelRatio || 1)))
    canvas.width = displaySize * dpr
    canvas.height = displaySize * dpr

    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => {
      if (cancelled) return
      const fw = img.naturalWidth / cols
      const fh = img.naturalHeight / rows
      let frameIdx = 0
      let lastStep = performance.now()

      const drawFrame = (idx: number) => {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
        ctx.clearRect(0, 0, displaySize, displaySize)
        ctx.imageSmoothingEnabled = !selectedProp.isPixelStyle
        if (!selectedProp.isPixelStyle) ctx.imageSmoothingQuality = 'high'
        const c = idx % cols
        const r = Math.floor(idx / cols)
        const scale = Math.min((displaySize - 16) / Math.max(1, fw), (displaySize - 16) / Math.max(1, fh))
        const dw = fw * scale
        const dh = fh * scale
        ctx.drawImage(
          img,
          c * fw,
          r * fh,
          fw,
          fh,
          (displaySize - dw) / 2,
          (displaySize - dh) / 2,
          dw,
          dh
        )
      }

      drawFrame(0)
      if (!vfxPlaying) return

      const stepMs = 1000 / Math.max(4, Math.min(24, vfxFps))
      const loop = (now: number) => {
        if (cancelled) return
        if (now - lastStep >= stepMs) {
          frameIdx = (frameIdx + 1) % totalFrames
          lastStep = now
          drawFrame(frameIdx)
        }
        raf = requestAnimationFrame(loop)
      }
      raf = requestAnimationFrame(loop)
    }
    img.src = activeStep1ImageUrl

    return () => {
      cancelled = true
      if (raf) cancelAnimationFrame(raf)
    }
  }, [activeStep, selectedProp, activeStep1ImageUrl, vfxPlaying, vfxFps])

  // Step 1 live multi-size & silhouette previews (strictly guarded to activeStep === 'create')
  useEffect(() => {
    if (
      activeStep !== 'create' ||
      !activeStep1ImageUrl ||
      !selectedProp ||
      selectedProp.category === 'vfx_sheet'
    ) {
      return
    }
    let cancelled = false
    const fullBleed = selectedProp.category === 'skill_icon' && selectedProp.framing === 'full_bleed'
    const pixelCrisp = selectedProp.isPixelStyle
    Promise.all([
      renderEquipmentIconDataUrl({
        imageUrl: activeStep1ImageUrl,
        size: 128,
        rarity: step1PreviewRarity,
        pixelCrisp,
        fullBleed,
      }),
      renderEquipmentIconDataUrl({
        imageUrl: activeStep1ImageUrl,
        size: 64,
        rarity: step1PreviewRarity,
        pixelCrisp,
        fullBleed,
      }),
      renderEquipmentIconDataUrl({
        imageUrl: activeStep1ImageUrl,
        size: 32,
        rarity: step1PreviewRarity,
        pixelCrisp,
        fullBleed,
      }),
      renderEquipmentIconDataUrl({
        imageUrl: activeStep1ImageUrl,
        size: 64,
        pixelCrisp,
        fullBleed,
        silhouetteMode: true,
      }),
    ])
      .then(([s128, s64, s32, sil64]) => {
        if (!cancelled) setStep1Previews({ s128, s64, s32, sil64 })
      })
      .catch(() => {
        if (!cancelled) setStep1Previews({ s128: null, s64: null, s32: null, sil64: null })
      })
    return () => {
      cancelled = true
    }
  }, [activeStep, activeStep1ImageUrl, selectedProp, step1PreviewRarity])

  // Step 2A: Render cached icons for RPG Backpack Grid & Skill Bar (ONLY when Step 2 grid tab is active!)
  useEffect(() => {
    if (activeStep !== 'inspect' || inspectSubTab !== 'grid') return
    if (unifiedIcons.length === 0) {
      setRenderedGridUrls({})
      return
    }
    let cancelled = false
    const dpr = typeof window !== 'undefined' ? Math.max(1, window.devicePixelRatio || 1) : 1
    const hdHiDpiSize: IconExportSize = gridSlotPx <= 32 ? 64 : 128
    const baseRenderSize: IconExportSize = gridSlotPx <= 32 ? 32 : 64
    void Promise.all(
      unifiedIcons.slice(0, 30).map(async (item) => {
        try {
          const rarity: IconRarityFrame =
            gridRarityMode === 'per_item' ? item.rarity : gridRarityMode
          const renderSize: IconExportSize =
            !item.pixelCrisp && dpr > 1 ? hdHiDpiSize : baseRenderSize
          const url = await renderEquipmentIconDataUrl({
            imageUrl: item.imageUrl,
            size: renderSize,
            rarity,
            pixelCrisp: item.pixelCrisp,
            fullBleed: item.fullBleed,
            silhouetteMode: silhouetteTest,
          })
          return [item.uid, url] as const
        } catch {
          return null
        }
      })
    ).then((pairs) => {
      if (cancelled) return
      const next: Record<string, string> = {}
      for (const pair of pairs) {
        if (pair) next[pair[0]] = pair[1]
      }
      setRenderedGridUrls(next)
    })
    return () => {
      cancelled = true
    }
  }, [activeStep, inspectSubTab, unifiedIcons, gridSlotPx, gridRarityMode, silhouetteTest])

  // Auto-pick defaults for Step 2B World Scale Checker
  const worldBackdropChoices = useMemo(() => {
    const out: { label: string; url: string; kind: 'master' | 'tile' }[] = []
    if (activeScene.masterUrl) {
      out.push({ label: `${activeScene.name} · 整图`, url: activeScene.masterUrl, kind: 'master' })
    }
    if (activeScene.tileUrl) {
      out.push({ label: `${activeScene.name} · 地砖`, url: activeScene.tileUrl, kind: 'tile' })
    }
    for (const sc of scenes) {
      if (sc.id === activeScene.id) continue
      if (sc.masterUrl) out.push({ label: `${sc.name} · 整图`, url: sc.masterUrl, kind: 'master' })
      if (sc.tileUrl) out.push({ label: `${sc.name} · 地砖`, url: sc.tileUrl, kind: 'tile' })
    }
    return out
  }, [activeScene, scenes])

  useEffect(() => {
    if (!scaleBackdropUrl && worldBackdropChoices.length > 0) {
      setScaleBackdropUrl(worldBackdropChoices[0].url)
    }
  }, [scaleBackdropUrl, worldBackdropChoices])

  const worldPropCandidates = useMemo(() => {
    const list: {
      id: string
      name: string
      imageUrl: string
      variants: PropIconAsset['variants']
      worldHeightRatio?: number
      isLibraryProp: boolean
    }[] = []
    for (const p of propsList) {
      if (p.category === 'world_prop' && p.imageUrl) {
        list.push({
          id: p.id,
          name: p.name,
          imageUrl: p.imageUrl,
          variants: p.variants,
          worldHeightRatio: p.worldHeightRatio ?? 0.55,
          isLibraryProp: true,
        })
      }
    }
    for (const p of propsList) {
      if (p.category !== 'world_prop' && p.imageUrl) {
        list.push({
          id: p.id,
          name: `${p.name}（${PROP_ICON_CATEGORY_META[p.category].shortLabel}）`,
          imageUrl: p.imageUrl,
          variants: p.variants,
          worldHeightRatio: p.worldHeightRatio,
          isLibraryProp: true,
        })
      }
    }
    for (const sp of activeScene.props || []) {
      if (sp.imageUrl) {
        list.push({
          id: `scene:${sp.id}`,
          name: `${sp.name}（场景物件）`,
          imageUrl: sp.imageUrl,
          variants: [],
          isLibraryProp: false,
        })
      }
    }
    return list
  }, [propsList, activeScene.props])

  useEffect(() => {
    if (!scalePropId && worldPropCandidates.length > 0) {
      setScalePropId(worldPropCandidates[0].id)
      setScaleUseVariantId(null)
      if (typeof worldPropCandidates[0].worldHeightRatio === 'number') {
        setPropScaleMult(worldPropCandidates[0].worldHeightRatio)
      }
    }
  }, [scalePropId, worldPropCandidates])

  const selectedScaleProp = useMemo(
    () => worldPropCandidates.find((p) => p.id === scalePropId) || null,
    [worldPropCandidates, scalePropId]
  )

  const selectedScalePropUrl = useMemo(() => {
    if (!selectedScaleProp) return null
    if (scaleUseVariantId) {
      const v = selectedScaleProp.variants.find((item) => item.id === scaleUseVariantId)
      if (v?.imageUrl) return v.imageUrl
    }
    return selectedScaleProp.imageUrl
  }, [selectedScaleProp, scaleUseVariantId])

  const compiledChar = useMemo(
    () =>
      activeStep === 'inspect' && inspectSubTab === 'world_scale'
        ? compileRuntimeCanvases(activeCharacterRuntime.pools, activeCharacterRuntime.footMarginPx)
        : null,
    [activeStep, inspectSubTab, activeCharacterRuntime.pools, activeCharacterRuntime.footMarginPx]
  )

  // Step 2B: Draw Character + World Prop side-by-side on Scene backdrop (`$0` instant scale check)
  useEffect(() => {
    if (activeStep !== 'inspect' || inspectSubTab !== 'world_scale') return
    const canvas = scaleCanvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    let cancelled = false
    const loadImg = (src: string | null): Promise<HTMLImageElement | null> =>
      src
        ? new Promise((resolve) => {
            const img = new Image()
            img.crossOrigin = 'anonymous'
            img.onload = () => resolve(img)
            img.onerror = () => resolve(null)
            img.src = src
          })
        : Promise.resolve(null)

    const backdropMeta = worldBackdropChoices.find((b) => b.url === scaleBackdropUrl)

    void Promise.all([loadImg(scaleBackdropUrl || null), loadImg(selectedScalePropUrl)]).then(
      ([bgImg, propImg]) => {
        if (cancelled) return
        const dpr = Math.min(2, Math.max(1, Math.round(window.devicePixelRatio || 1)))
        canvas.width = SCALE_STAGE_W * dpr
        canvas.height = SCALE_STAGE_H * dpr
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
        ctx.fillStyle = '#0D121C'
        ctx.fillRect(0, 0, SCALE_STAGE_W, SCALE_STAGE_H)

        // 1. Scene backdrop or seamless ground tile
        if (bgImg) {
          ctx.imageSmoothingEnabled = !isPixelStyle
          if (!isPixelStyle) ctx.imageSmoothingQuality = 'high'
          if (backdropMeta?.kind === 'tile') {
            const tileSz = 192
            for (let ty = 0; ty < SCALE_STAGE_H; ty += tileSz) {
              for (let tx = 0; tx < SCALE_STAGE_W; tx += tileSz) {
                ctx.drawImage(bgImg, tx, ty, tileSz, tileSz)
              }
            }
          } else {
            const scale = Math.max(
              SCALE_STAGE_W / Math.max(1, bgImg.naturalWidth),
              SCALE_STAGE_H / Math.max(1, bgImg.naturalHeight)
            )
            const dw = bgImg.naturalWidth * scale
            const dh = bgImg.naturalHeight * scale
            ctx.drawImage(bgImg, (SCALE_STAGE_W - dw) / 2, (SCALE_STAGE_H - dh) / 2, dw, dh)
          }
        } else {
          // Neutral studio floor grid fallback when no scene exists yet
          const step = 32
          ctx.strokeStyle = 'rgba(148,163,184,0.12)'
          ctx.lineWidth = 1
          for (let x = 0; x <= SCALE_STAGE_W; x += step) {
            ctx.beginPath()
            ctx.moveTo(x + 0.5, 0)
            ctx.lineTo(x + 0.5, SCALE_STAGE_H)
            ctx.stroke()
          }
          for (let y = 0; y <= SCALE_STAGE_H; y += step) {
            ctx.beginPath()
            ctx.moveTo(0, y + 0.5)
            ctx.lineTo(SCALE_STAGE_W, y + 0.5)
            ctx.stroke()
          }
        }

        const groundY = Math.round(SCALE_STAGE_H * 0.78)

        // 2. Reference Character standing on the left-center of ground baseline
        const charSprite =
          compiledChar?.canvases.idle.S?.[0] || compiledChar?.canvases.walk.S?.[0]
        const charDrawPx = Math.round(168 * charScaleMult)
        drawCharacterFrameOnCanvas(ctx, {
          sprite: charSprite,
          x: Math.round(SCALE_STAGE_W * 0.44),
          y: groundY,
          drawW: charDrawPx,
          drawH: charDrawPx,
          frameSize: activeCharacterRuntime.frameSize,
          dpr,
          isHdSmooth: activeCharacterRuntime.isHdSmooth,
          showShadow: showGroundShadows,
          showHitbox: false,
        })

        // 3. World Prop standing on the exact same ground baseline beside the character
        const propDrawPx = Math.round(168 * propScaleMult)
        const propX = Math.round(SCALE_STAGE_W * 0.44 + propOffsetX)
        if (showGroundShadows) {
          ctx.fillStyle = 'rgba(0, 0, 0, 0.34)'
          ctx.beginPath()
          ctx.ellipse(propX, groundY - 2, propDrawPx * 0.34, propDrawPx * 0.1, 0, 0, Math.PI * 2)
          ctx.fill()
        }
        if (propImg) {
          ctx.imageSmoothingEnabled = !isPixelStyle
          if (!isPixelStyle) ctx.imageSmoothingQuality = 'high'
          ctx.drawImage(
            propImg,
            Math.round(propX - propDrawPx / 2),
            Math.round(groundY - propDrawPx * 0.92),
            propDrawPx,
            propDrawPx
          )
        }

        // Subtle baseline & scale ratio readout
        ctx.fillStyle = 'rgba(11, 14, 20, 0.82)'
        ctx.fillRect(12, 12, 316, 28)
        ctx.fillStyle = '#FDA4AF'
        ctx.font = '600 11px "JetBrains Mono", monospace'
        ctx.fillText(
          `角色 ${charScaleMult.toFixed(2)}x (${charDrawPx}px)  ·  物件 ${propScaleMult.toFixed(2)}x (${propDrawPx}px)`,
          20,
          30
        )
      }
    )

    return () => {
      cancelled = true
    }
  }, [
    activeStep,
    inspectSubTab,
    scaleBackdropUrl,
    worldBackdropChoices,
    selectedScalePropUrl,
    compiledChar,
    activeCharacterRuntime.frameSize,
    activeCharacterRuntime.isHdSmooth,
    charScaleMult,
    propScaleMult,
    propOffsetX,
    showGroundShadows,
    isPixelStyle,
  ])

  // Step 3: Default select all unified icons when entering Export step for the first time
  useEffect(() => {
    if (activeStep !== 'export') return
    setSelectedExportUids((prev) => {
      if (Object.keys(prev).length > 0) return prev
      const next: Record<string, boolean> = {}
      for (const item of unifiedIcons) next[item.uid] = true
      return next
    })
  }, [activeStep, unifiedIcons])

  const selectedExportItems: IconPackExportItem[] = useMemo(
    () =>
      unifiedIcons
        .filter((item) => selectedExportUids[item.uid])
        .map((item) => ({
          id: item.exportId,
          name: item.name,
          category: item.category,
          imageUrl: item.imageUrl,
          rarity: item.rarity,
          fullBleed: item.fullBleed,
          pixelCrisp: item.pixelCrisp,
        })),
    [unifiedIcons, selectedExportUids]
  )

  const previewAtlasLayout = useMemo(() => {
    const primarySz = exportSizes.includes(64)
      ? 64
      : exportSizes[exportSizes.length - 1] || 64
    return computeIconAtlasLayout(
      selectedExportItems.map((i) => i.id),
      Math.min(256, primarySz),
      2
    )
  }, [selectedExportItems, exportSizes])

  const categoryPresets = useMemo(
    () => PROP_ICON_PRESETS.filter((p) => p.category === category),
    [category]
  )

  const filteredLibraryProps = useMemo(
    () =>
      libraryFilter === 'all'
        ? visibleProps
        : visibleProps.filter((p) => p.category === libraryFilter),
    [visibleProps, libraryFilter]
  )

  const applyPreset = (preset: (typeof PROP_ICON_PRESETS)[number]) => {
    setPropName(preset.label)
    setPropPrompt(preset.prompt)
    setPaletteNote(preset.paletteNote)
    setRarityHint(preset.rarityHint)
    if (preset.framing) setFraming(preset.framing)
    if (preset.suggestedVariant) setVariantPrompt(preset.suggestedVariant)
  }

  const handleGenerateClick = async () => {
    if (!propPrompt.trim()) return
    const seriesRefPropId = seriesRefKey.startsWith('prop:') ? seriesRefKey.slice(5) : null
    const seriesRefPartId = seriesRefKey.startsWith('part:') ? seriesRefKey.slice(5) : null
    const created = await onGenerateProp({
      name: propName.trim() || propPrompt.trim().slice(0, 14),
      category,
      framing: category === 'skill_icon' ? framing : 'transparent_emblem',
      rarityHint,
      worldHeightRatio: category === 'world_prop' ? worldHeightRatio : undefined,
      frameCount: category === 'vfx_sheet' ? vfxFrameCount : undefined,
      prompt: propPrompt.trim(),
      paletteNote: paletteNote.trim() || undefined,
      stylePackId: filterStylePackId || null,
      seriesRefPropId,
      seriesRefPartId,
      imageSize,
    })
    if (created) {
      setSelectedPropId(created.id)
      setActiveVariantId(null)
    }
  }

  const handleGenerateVariantClick = async () => {
    if (!selectedProp || !variantPrompt.trim()) return
    const updated = await onGenerateVariant(selectedProp.id, {
      label: variantLabel.trim() || '状态变体',
      variantPrompt: variantPrompt.trim(),
      imageSize,
    })
    if (updated && updated.variants.length > 0) {
      setActiveVariantId(updated.variants[updated.variants.length - 1].id)
      setVariantLabel('')
    }
  }

  const toggleExportSize = (sz: IconExportSize) => {
    setExportSizes((prev) =>
      prev.includes(sz)
        ? prev.length > 1
          ? prev.filter((s) => s !== sz)
          : prev
        : [...prev, sz].sort((a, b) => a - b)
    )
  }

  const handleDownloadZipPack = async () => {
    if (selectedExportItems.length === 0 || exportSizes.length === 0) return
    setExporting('zip')
    try {
      const blob = await exportIconPackZipBlob({
        items: selectedExportItems,
        sizes: exportSizes,
        overrideRarity: exportRarityMode,
        includeAtlas,
      })
      triggerBlobDownload(blob, `pixelforge_icons_pack_${selectedExportItems.length}items.zip`)
    } finally {
      setExporting(null)
    }
  }

  const handleSyncExportPack = async () => {
    if (!onSyncExportProps || selectedExportItems.length === 0 || exportSizes.length === 0) return
    setExporting('sync')
    try {
      const files = await buildIconPackExportFiles({
        items: selectedExportItems,
        sizes: exportSizes,
        overrideRarity: exportRarityMode,
        includeAtlas,
      })
      await onSyncExportProps(files, 'props_icons_pack')
    } finally {
      setExporting(null)
    }
  }

  const inspectedItem = useMemo(
    () => unifiedIcons.find((i) => i.uid === selectedInspectUid) || unifiedIcons[0] || null,
    [unifiedIcons, selectedInspectUid]
  )

  // Step 2A right-panel focused preview: always render a Retina-sharp 128px (or 64px on 1x) icon
  // so inspecting an item while the grid is set to 32px never stretches a 32/64px thumbnail 2-4x blurry!
  useEffect(() => {
    if (activeStep !== 'inspect' || inspectSubTab !== 'grid' || !inspectedItem?.imageUrl) {
      setInspectedPreviewUrl(null)
      return
    }
    let cancelled = false
    const dpr = typeof window !== 'undefined' ? Math.max(1, window.devicePixelRatio || 1) : 1
    const rarity: IconRarityFrame =
      gridRarityMode === 'per_item' ? inspectedItem.rarity : gridRarityMode
    const size: IconExportSize = !inspectedItem.pixelCrisp && dpr > 1 ? 128 : 64
    void renderEquipmentIconDataUrl({
      imageUrl: inspectedItem.imageUrl,
      size,
      rarity,
      pixelCrisp: inspectedItem.pixelCrisp,
      fullBleed: inspectedItem.fullBleed,
      silhouetteMode: silhouetteTest,
    })
      .then((url) => {
        if (!cancelled) setInspectedPreviewUrl(url)
      })
      .catch(() => {
        if (!cancelled) setInspectedPreviewUrl(null)
      })
    return () => {
      cancelled = true
    }
  }, [activeStep, inspectSubTab, inspectedItem, gridRarityMode, silhouetteTest])

  const skillHotbarEntries = useMemo(() => {
    const skills = unifiedIcons.filter((i) => i.category === 'skill_icon')
    const consumables = unifiedIcons.filter((i) => i.category === 'inventory_icon')
    return [...skills, ...consumables].slice(0, 6)
  }, [unifiedIcons])

  return (
    <div className="space-y-5">
      {demoMode && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200">
          <span>
            当前为「演示模式」，可免费使用剪影盲测、RPG 背包模拟、实景比例尺检验与图集导出；如需调用
            Nano Banana 3 生成新道具/图标，请在左下角切换「AI 实时」。
          </span>
        </div>
      )}

      {/* ==================== STEP 1: CREATE & STATE VARIANTS ==================== */}
      {activeStep === 'create' && (
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
          {/* Left: 3-Category Commercial Prop & Icon Generator */}
          <section className="space-y-4 rounded-xl border border-slate-800/90 bg-[#111622] p-4 xl:col-span-5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Gem className="h-4 w-4 text-rose-300" aria-hidden="true" />
                <h1 className="text-sm font-semibold text-white">创作游戏道具、背包与技能图标</h1>
              </div>
              <span className="rounded bg-rose-500/15 px-2 py-0.5 text-[10px] font-semibold text-rose-200">
                步骤 1 / 3
              </span>
            </div>

            {/* Category Selector */}
            <div
              role="tablist"
              aria-label="道具与图标品类"
              className="grid grid-cols-2 gap-1 rounded-lg border border-slate-800 bg-[#0D111A] p-1 sm:grid-cols-4"
            >
              {(
                ['world_prop', 'inventory_icon', 'skill_icon', 'vfx_sheet'] as PropIconCategory[]
              ).map((cat) => {
                const meta = PROP_ICON_CATEGORY_META[cat]
                const active = category === cat
                return (
                  <button
                    key={cat}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setCategory(cat)}
                    className={`cursor-pointer rounded-md px-2 py-1.5 text-xs font-semibold transition-colors ${
                      active
                        ? 'bg-rose-500/20 text-rose-100 ring-1 ring-rose-400/45'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {meta.shortLabel}
                  </button>
                )
              })}
            </div>

            <p className="rounded-lg border border-slate-800/80 bg-[#0D111A] px-3 py-2 text-[11px] leading-relaxed text-slate-300">
              {PROP_ICON_CATEGORY_META[category].desc}
            </p>

            {/* VFX Sheet Frame Count Selector */}
            {category === 'vfx_sheet' && (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-cyan-500/25 bg-[#0D111A] px-3 py-2 text-xs">
                <span className="text-slate-300">特效序列帧数（21:9 原生软透明）</span>
                <div className="inline-flex gap-1 rounded-md border border-slate-800 bg-[#111622] p-0.5 text-[11px]">
                  {([6, 8] as const).map((cnt) => (
                    <button
                      key={cnt}
                      type="button"
                      aria-pressed={vfxFrameCount === cnt}
                      onClick={() => setVfxFrameCount(cnt)}
                      className={`cursor-pointer rounded px-2.5 py-0.5 font-mono font-medium ${
                        vfxFrameCount === cnt
                          ? 'bg-cyan-500/20 text-cyan-100'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {cnt} 帧
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Skill Framing Toggle (Skill Icons only) */}
            {category === 'skill_icon' && (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-[#0D111A] px-3 py-2 text-xs">
                <span className="text-slate-300">技能构图模式</span>
                <div className="inline-flex gap-1 rounded-md border border-slate-800 bg-[#111622] p-0.5 text-[11px]">
                  <button
                    type="button"
                    aria-pressed={framing === 'full_bleed'}
                    onClick={() => setFraming('full_bleed')}
                    className={`cursor-pointer rounded px-2 py-0.5 font-medium ${
                      framing === 'full_bleed'
                        ? 'bg-rose-500/20 text-rose-100'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    方框满绘技能图
                  </button>
                  <button
                    type="button"
                    aria-pressed={framing === 'transparent_emblem'}
                    onClick={() => setFraming('transparent_emblem')}
                    className={`cursor-pointer rounded px-2 py-0.5 font-medium ${
                      framing === 'transparent_emblem'
                        ? 'bg-rose-500/20 text-rose-100'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    透明纹章/Buff
                  </button>
                </div>
              </div>
            )}

            {/* Quick Commercial Presets */}
            <div className="space-y-1.5">
              <div className="text-xs font-medium text-slate-300">商用预设模板（点击填入）</div>
              <div className="flex flex-wrap gap-1.5">
                {categoryPresets.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => applyPreset(preset)}
                    title={preset.desc}
                    className="cursor-pointer rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1 text-[11px] font-medium text-slate-200 transition-colors hover:border-rose-400/55 hover:text-rose-100"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Name & Rarity Hint */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label htmlFor="prop-name-input" className="text-xs font-medium text-slate-300">
                  名称
                </label>
                <input
                  id="prop-name-input"
                  type="text"
                  value={propName}
                  onChange={(e) => setPropName(e.target.value)}
                  placeholder="例如：绯红生命药剂"
                  className="w-full rounded-lg border border-slate-800 bg-[#0D111A] px-3 py-1.5 text-xs text-slate-100 outline-none focus:border-rose-400"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="prop-rarity-select" className="text-xs font-medium text-slate-300">
                  默认稀有度边框（本地 $0 可改）
                </label>
                <select
                  id="prop-rarity-select"
                  value={rarityHint}
                  onChange={(e) => setRarityHint(e.target.value as PropRarityTier)}
                  className="w-full cursor-pointer rounded-lg border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus:border-rose-400"
                >
                  {ICON_RARITY_FRAMES.map((rf) => (
                    <option key={rf.id} value={rf.id}>
                      {rf.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Subject Description */}
            <div className="space-y-1">
              <label htmlFor="prop-prompt-textarea" className="text-xs font-medium text-slate-300">
                造型与单焦点特征描述
              </label>
              <textarea
                id="prop-prompt-textarea"
                rows={3}
                value={propPrompt}
                onChange={(e) => setPropPrompt(e.target.value)}
                placeholder="强调最醒目的轮廓与核心特征（避免琐碎小花纹，确保 32px 也清晰可辨）"
                className="w-full resize-none rounded-lg border border-slate-800 bg-[#0D111A] px-3 py-2 text-xs leading-relaxed text-slate-100 outline-none focus:border-rose-400"
              />
            </div>

            {/* World Prop Target Physical Height Ratio (persisted to prop.json & bundle manifest!) */}
            {category === 'world_prop' && (
              <div className="space-y-1.5 rounded-lg border border-amber-500/25 bg-amber-950/12 p-2.5">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="inline-flex items-center gap-1 font-medium text-amber-200">
                    <Ruler className="h-3 w-3" aria-hidden="true" />
                    <span>物件实景目标身高（相对 1.0H 成人）</span>
                  </span>
                  <span className="font-mono text-emerald-300 tabular-nums">
                    {worldHeightRatio.toFixed(2)}H
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-1 sm:grid-cols-4">
                  {WORLD_PROP_HEIGHT_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      aria-pressed={Math.abs(worldHeightRatio - preset.ratio) < 0.03}
                      onClick={() => setWorldHeightRatio(preset.ratio)}
                      className={`cursor-pointer rounded border px-2 py-1 text-left text-[10px] transition-colors ${
                        Math.abs(worldHeightRatio - preset.ratio) < 0.03
                          ? 'border-amber-400/70 bg-amber-500/18 text-amber-100'
                          : 'border-slate-800 bg-[#0D111A] text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      <div className="font-semibold">{preset.label}</div>
                      <div className="font-mono text-[9px] opacity-80 tabular-nums">
                        {preset.ratio.toFixed(2)}H
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Palette + Series Co-Reference */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label htmlFor="prop-palette-input" className="text-xs font-medium text-slate-300">
                  主色调（可选 · 60-30-10）
                </label>
                <input
                  id="prop-palette-input"
                  type="text"
                  value={paletteNote}
                  onChange={(e) => setPaletteNote(e.target.value)}
                  placeholder="例如：宝石红主色、暖金点缀"
                  className="w-full rounded-lg border border-slate-800 bg-[#0D111A] px-3 py-1.5 text-xs text-slate-100 outline-none focus:border-rose-400"
                />
              </div>

              <div className="space-y-1">
                <label htmlFor="prop-series-ref" className="text-xs font-medium text-slate-300">
                  同系列参考图标（锁套图手感）
                </label>
                <select
                  id="prop-series-ref"
                  value={seriesRefKey}
                  onChange={(e) => setSeriesRefKey(e.target.value)}
                  className="w-full cursor-pointer rounded-lg border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus:border-rose-400"
                >
                  <option value="">不叠加（仅跟随顶部画风包）</option>
                  {propsList.map((p) => (
                    <option key={p.id} value={`prop:${p.id}`}>
                      [道具] {p.name}
                    </option>
                  ))}
                  {modularParts.map((part) => (
                    <option key={part.id} value={`part:${part.id}`}>
                      [装备] {part.name}
                    </option>
                  ))}
                </select>
              </div>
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
                        ? 'bg-rose-500/20 text-rose-100'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {sz}
                  </button>
                ))}
              </div>

              <button
                type="button"
                disabled={busy || demoMode || !propPrompt.trim()}
                onClick={() => void handleGenerateClick()}
                className="inline-flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-rose-500 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-rose-400 disabled:cursor-not-allowed disabled:opacity-45"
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
                      生成{PROP_ICON_CATEGORY_META[category].shortLabel} ({unitCostLabel})
                    </span>
                  </>
                )}
              </button>
            </div>
          </section>

          {/* Right: Selected Asset Inspector + State Variants + Library Grid */}
          <section className="space-y-4 rounded-xl border border-slate-800/90 bg-[#111622] p-4 xl:col-span-7">
            {selectedProp ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    {editingPropName ? (
                      <div className="flex items-center gap-1">
                        <input
                          type="text"
                          autoFocus
                          value={draftPropName}
                          onChange={(e) => setDraftPropName(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && draftPropName.trim()) {
                              setEditingPropName(false)
                              void onUpdateProp(selectedProp.id, { name: draftPropName.trim() })
                            }
                            if (e.key === 'Escape') setEditingPropName(false)
                          }}
                          className="rounded border border-rose-400/70 bg-[#0D111A] px-2 py-0.5 text-sm text-white outline-none"
                        />
                        <button
                          type="button"
                          aria-label="保存道具名称"
                          onClick={() => {
                            if (!draftPropName.trim()) return
                            setEditingPropName(false)
                            void onUpdateProp(selectedProp.id, { name: draftPropName.trim() })
                          }}
                          className="cursor-pointer rounded bg-rose-500 p-1 text-white hover:bg-rose-400"
                        >
                          <Check className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    ) : (
                      <div className="flex items-center gap-1.5">
                        <h2 className="text-sm font-semibold text-white">{selectedProp.name}</h2>
                        <button
                          type="button"
                          aria-label={`重命名道具 ${selectedProp.name}`}
                          title="重命名道具"
                          onClick={() => {
                            setDraftPropName(selectedProp.name)
                            setEditingPropName(true)
                          }}
                          className="cursor-pointer rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
                        >
                          <Pencil className="h-3 w-3" aria-hidden="true" />
                        </button>
                      </div>
                    )}
                    <span className="rounded border border-rose-500/35 bg-rose-500/12 px-2 py-0.5 text-[10px] font-semibold text-rose-200">
                      {PROP_ICON_CATEGORY_META[selectedProp.category].shortLabel}
                    </span>
                    <span className="rounded border border-slate-700 bg-[#0D111A] px-2 py-0.5 text-[10px] text-slate-300">
                      {selectedProp.category === 'skill_icon' && selectedProp.framing === 'full_bleed'
                        ? '满绘方框'
                        : '透明底 RGBA'}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      disabled={busy || demoMode}
                      onClick={() => void onAuditProp(selectedProp.id)}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-700 bg-[#0D111A] px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:border-cyan-400/50 hover:text-cyan-100 disabled:opacity-45"
                    >
                      <ShieldCheck className="h-3 w-3 text-cyan-300" aria-hidden="true" />
                      <span>AI 可读性体检 (~$0.001)</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onStepChange('inspect')}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-rose-400/50 bg-rose-500/15 px-2.5 py-1 text-[11px] font-semibold text-rose-100 hover:bg-rose-500/25"
                    >
                      <span>去剪影与实景检验</span>
                      <ArrowRight className="h-3 w-3" aria-hidden="true" />
                    </button>
                  </div>
                </div>

                {/* Vision Audit Banner */}
                {selectedProp.lastAudit && (
                  <div
                    className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border p-2.5 text-xs ${
                      selectedProp.lastAudit.passed
                        ? 'border-emerald-500/35 bg-emerald-500/8'
                        : 'border-amber-500/35 bg-amber-500/8'
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2 text-slate-100">
                      <CheckCircle2
                        className={`h-4 w-4 shrink-0 ${
                          selectedProp.lastAudit.passed ? 'text-emerald-300' : 'text-amber-300'
                        }`}
                        aria-hidden="true"
                      />
                      <span className="truncate">{selectedProp.lastAudit.summary}</span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5 font-mono text-[10px] tabular-nums">
                      <span className="rounded bg-slate-950/75 px-1.5 py-0.5 text-emerald-200">
                        剪影 {selectedProp.lastAudit.silhouetteScore}
                      </span>
                      <span className="rounded bg-slate-950/75 px-1.5 py-0.5 text-cyan-200">
                        小图 {selectedProp.lastAudit.smallSizeReadabilityScore}
                      </span>
                      <span className="rounded bg-slate-950/75 px-1.5 py-0.5 text-rose-200">
                        画风 {selectedProp.lastAudit.styleCohesionScore}
                      </span>
                    </div>
                  </div>
                )}

                {/* Main Split: Hero Raw Preview + Local $0 128/64/32px & Silhouette Strip */}
                <div className="grid grid-cols-1 gap-4 md:grid-cols-12">
                  <div className="space-y-2 md:col-span-5">
                    <div className="relative flex aspect-square items-center justify-center overflow-hidden rounded-lg border border-slate-800 pixel-checker p-3">
                      {activeStep1ImageUrl && (
                        <img
                          src={activeStep1ImageUrl}
                          alt={selectedProp.name}
                          className={`max-h-full max-w-full object-contain ${
                            selectedProp.isPixelStyle ? 'pixel-crisp' : ''
                          }`}
                        />
                      )}
                      {activeVariantId && (
                        <span className="absolute top-2 left-2 rounded bg-rose-500/90 px-2 py-0.5 text-[10px] font-semibold text-white">
                          变体态
                        </span>
                      )}
                    </div>

                    {/* Base <-> State Variant Toggle Strip */}
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        aria-pressed={activeVariantId === null}
                        onClick={() => setActiveVariantId(null)}
                        className={`cursor-pointer rounded border px-2 py-0.5 text-[11px] font-medium ${
                          activeVariantId === null
                            ? 'border-rose-400/70 bg-rose-500/20 text-rose-100'
                            : 'border-slate-800 bg-[#0D111A] text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        默认态
                      </button>
                      {selectedProp.variants.map((v) => (
                        <div key={v.id} className="inline-flex items-center">
                          <button
                            type="button"
                            aria-pressed={activeVariantId === v.id}
                            onClick={() => setActiveVariantId(v.id)}
                            className={`cursor-pointer rounded-l border px-2 py-0.5 text-[11px] font-medium ${
                              activeVariantId === v.id
                                ? 'border-rose-400/70 bg-rose-500/20 text-rose-100'
                                : 'border-slate-800 bg-[#0D111A] text-slate-400 hover:text-slate-200'
                            }`}
                          >
                            {v.label}
                          </button>
                          <button
                            type="button"
                            aria-label={`删除变体 ${v.label}`}
                            onClick={() => {
                              void onDeleteVariant(selectedProp.id, v.id).then(() => {
                                if (activeVariantId === v.id) setActiveVariantId(null)
                              })
                            }}
                            className="cursor-pointer rounded-r border border-l-0 border-slate-800 bg-[#0D111A] px-1 py-0.5 text-[10px] text-slate-500 hover:text-rose-300"
                          >
                            ×
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Multi-Size 1:1 Readability & Silhouette Preview ($0) OR Animated VFX Player */}
                  <div className="space-y-3 md:col-span-7">
                    {selectedProp.category === 'vfx_sheet' ? (
                      <div className="space-y-2.5 rounded-lg border border-cyan-500/30 bg-[#0D111A] p-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-cyan-200">
                            软透明特效序列帧播放（{selectedProp.frameCount || 6} 帧 · {vfxFps} FPS）
                          </span>
                          <div className="flex items-center gap-1.5 text-[10px]">
                            <button
                              type="button"
                              onClick={() => setVfxPlaying((v) => !v)}
                              className="inline-flex cursor-pointer items-center gap-1 rounded border border-cyan-500/40 bg-cyan-500/15 px-2 py-0.5 text-cyan-100 hover:bg-cyan-500/25"
                            >
                              {vfxPlaying ? (
                                <Pause className="h-3 w-3" aria-hidden="true" />
                              ) : (
                                <Play className="h-3 w-3" aria-hidden="true" />
                              )}
                              <span>{vfxPlaying ? '暂停' : '播放'}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setVfxBackdrop((b) => (b === 'dark' ? 'checker' : 'dark'))
                              }
                              className="cursor-pointer rounded border border-slate-700 bg-[#111622] px-2 py-0.5 text-slate-300 hover:border-cyan-400/50"
                            >
                              {vfxBackdrop === 'dark' ? '暗底查辉光' : '棋盘查透明'}
                            </button>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-4">
                          <div
                            className={`flex h-[184px] w-[184px] shrink-0 items-center justify-center overflow-hidden rounded-lg border border-slate-800 ${
                              vfxBackdrop === 'dark' ? 'bg-[#070A10]' : 'pixel-checker'
                            }`}
                          >
                            <canvas
                              ref={vfxCanvasRef}
                              style={{ width: 184, height: 184 }}
                              className={selectedProp.isPixelStyle ? 'pixel-crisp' : ''}
                            />
                          </div>
                          <div className="min-w-[160px] flex-1 space-y-2.5">
                            <label className="block space-y-1 text-[11px] text-slate-300">
                              <div className="flex justify-between">
                                <span>播放速率 (FPS)</span>
                                <span className="font-mono text-cyan-300 tabular-nums">{vfxFps}</span>
                              </div>
                              <input
                                type="range"
                                min={4}
                                max={24}
                                value={vfxFps}
                                onChange={(e) => setVfxFps(Number(e.target.value))}
                                className="w-full cursor-pointer accent-cyan-400"
                              />
                            </label>
                            <div className="flex flex-wrap gap-1.5">
                              {activeStep1ImageUrl && (
                                <a
                                  href={activeStep1ImageUrl}
                                  download={`${selectedProp.id}_vfx_${selectedProp.frameCount || 6}f.png`}
                                  className="inline-flex items-center gap-1 rounded border border-slate-700 bg-[#111622] px-2.5 py-1 text-[11px] text-slate-200 hover:border-cyan-400/50"
                                >
                                  <Download className="h-3 w-3" aria-hidden="true" />
                                  <span>下载序列帧 PNG</span>
                                </a>
                              )}
                              <button
                                type="button"
                                onClick={() => {
                                  const cols = selectedProp.sheetCols || selectedProp.frameCount || 6
                                  const tres = `[gd_resource type="SpriteFrames" format=3]\n\n[ext_resource type="Texture2D" path="res://${selectedProp.id}_vfx_${cols}f.png" id="1"]\n; Horizontal ${cols}x1 soft-alpha VFX strip, recommended ${vfxFps} FPS\n`
                                  triggerBlobDownload(
                                    new Blob([tres], { type: 'text/plain;charset=utf-8' }),
                                    `${selectedProp.id}_vfx.tres`
                                  )
                                }}
                                className="inline-flex cursor-pointer items-center gap-1 rounded border border-cyan-500/40 bg-cyan-500/12 px-2.5 py-1 text-[11px] text-cyan-100 hover:bg-cyan-500/22"
                              >
                                <Download className="h-3 w-3" aria-hidden="true" />
                                <span>Godot (.tres)</span>
                              </button>
                            </div>
                          </div>
                        </div>
                      </div>
                    ) : (
                      <>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-slate-200">
                        多尺寸实寸 & 剪影速检（本地 $0）
                      </span>
                      <div className="flex flex-wrap gap-1">
                        {ICON_RARITY_FRAMES.map((rf) => (
                          <button
                            key={rf.id}
                            type="button"
                            aria-pressed={step1PreviewRarity === rf.id}
                            onClick={() => {
                              setStep1PreviewRarity(rf.id)
                              void onUpdateProp(selectedProp.id, { rarityHint: rf.id })
                            }}
                            className={`cursor-pointer rounded border px-1.5 py-0.5 text-[10px] font-medium ${
                              step1PreviewRarity === rf.id
                                ? 'border-rose-400/70 bg-rose-500/20 text-rose-100'
                                : 'border-slate-800 bg-[#0D111A] text-slate-400 hover:text-slate-200'
                            }`}
                          >
                            {rf.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {(() => {
                      const dpr =
                        typeof window !== 'undefined'
                          ? Math.max(1, window.devicePixelRatio || 1)
                          : 1
                      const css128 = getRetinaPhysicalCssSize(128, dpr)
                      const css64 = getRetinaPhysicalCssSize(64, dpr)
                      const css32 = getRetinaPhysicalCssSize(32, dpr)
                      const crispCls = selectedProp.isPixelStyle ? 'pixel-crisp' : ''
                      return (
                        <div className="space-y-2 rounded-lg border border-slate-800 bg-[#0D111A] p-3">
                          <div className="flex flex-wrap items-end gap-4">
                            <div className="flex flex-col items-center gap-1">
                              {step1Previews.s128 && (
                                <img
                                  src={step1Previews.s128}
                                  alt="128px 实寸图标"
                                  width={css128}
                                  height={css128}
                                  style={{ width: css128, height: css128 }}
                                  className={`rounded border border-slate-800 ${crispCls}`}
                                />
                              )}
                              <span className="font-mono text-[10px] text-slate-400">128px</span>
                            </div>
                            <div className="flex flex-col items-center gap-1">
                              {step1Previews.s64 && (
                                <img
                                  src={step1Previews.s64}
                                  alt="64px 实寸图标"
                                  width={css64}
                                  height={css64}
                                  style={{ width: css64, height: css64 }}
                                  className={`rounded border border-slate-800 ${crispCls}`}
                                />
                              )}
                              <span className="font-mono text-[10px] text-slate-400">64px</span>
                            </div>
                            <div className="flex flex-col items-center gap-1">
                              {step1Previews.s32 && (
                                <img
                                  src={step1Previews.s32}
                                  alt="32px 实寸图标"
                                  width={css32}
                                  height={css32}
                                  style={{ width: css32, height: css32 }}
                                  className={`rounded border border-slate-800 ${crispCls}`}
                                />
                              )}
                              <span className="font-mono text-[10px] text-slate-400">32px</span>
                            </div>
                            <div className="flex flex-col items-center gap-1 border-l border-slate-800 pl-3">
                              {step1Previews.sil64 && (
                                <img
                                  src={step1Previews.sil64}
                                  alt="64px 纯黑剪影测试"
                                  width={css64}
                                  height={css64}
                                  style={{ width: css64, height: css64 }}
                                  className={`rounded border border-slate-700 ${crispCls}`}
                                />
                              )}
                              <span className="font-mono text-[10px] text-amber-300">纯黑剪影</span>
                            </div>
                          </div>
                          {dpr > 1 && (
                            <div className="text-[10px] text-slate-500">
                              已按 {dpr}× 高分屏换算 1:1 真实物理像素（128/64/32px 零拉伸发糊）
                            </div>
                          )}
                        </div>
                      )
                    })()}

                    {/* Quick Download Strip */}
                    {activeStep1ImageUrl && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {([32, 64, 128, 256] as IconExportSize[]).map((sz) => (
                          <button
                            key={sz}
                            type="button"
                            onClick={() =>
                              void downloadEquipmentIconPng({
                                imageUrl: activeStep1ImageUrl,
                                filename: `${selectedProp.id}_${sz}px.png`,
                                size: sz,
                                rarity: step1PreviewRarity,
                                pixelCrisp: selectedProp.isPixelStyle,
                                fullBleed:
                                  selectedProp.category === 'skill_icon' &&
                                  selectedProp.framing === 'full_bleed',
                              })
                            }
                            className="inline-flex cursor-pointer items-center gap-1 rounded border border-slate-800 bg-[#0D111A] px-2 py-1 font-mono text-[10px] text-slate-200 hover:border-rose-400/50"
                          >
                            <Download className="h-2.5 w-2.5" aria-hidden="true" />
                            <span>{sz}px</span>
                          </button>
                        ))}
                      </div>
                    )}
                      </>
                    )}

                    {/* Pixel-Aligned State Variant Generator */}
                    <div className="space-y-2 rounded-lg border border-slate-800 bg-[#0D111A] p-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-white">
                          <Wand2 className="h-3.5 w-3.5 text-rose-300" aria-hidden="true" />
                          <span>Nano Banana 3 像素对齐状态变体</span>
                        </span>
                        <span className="text-[10px] text-slate-400">同视角锁底座，零跳变</span>
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {PROP_ICON_CATEGORY_META[selectedProp.category].variantExamples.map(
                          (ex, idx) => (
                            <button
                              key={idx}
                              type="button"
                              onClick={() => {
                                setVariantPrompt(ex)
                                setVariantLabel(ex.slice(0, 6))
                              }}
                              className="cursor-pointer rounded border border-slate-800 bg-[#111622] px-2 py-0.5 text-[10px] text-slate-300 hover:border-rose-400/50 hover:text-rose-100"
                            >
                              {ex.slice(0, 12)}…
                            </button>
                          )
                        )}
                      </div>
                      <div className="flex flex-col gap-2 sm:flex-row">
                        <input
                          type="text"
                          aria-label="状态变体简称"
                          value={variantLabel}
                          onChange={(e) => setVariantLabel(e.target.value)}
                          placeholder="状态名（如：打开态）"
                          className="w-full rounded border border-slate-800 bg-[#111622] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus:border-rose-400 sm:w-32"
                        />
                        <input
                          type="text"
                          aria-label="状态变体描述"
                          value={variantPrompt}
                          onChange={(e) => setVariantPrompt(e.target.value)}
                          placeholder={PROP_ICON_CATEGORY_META[selectedProp.category].defaultVariantHint}
                          className="min-w-0 flex-1 rounded border border-slate-800 bg-[#111622] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus:border-rose-400"
                        />
                        <button
                          type="button"
                          disabled={busy || demoMode || !variantPrompt.trim()}
                          onClick={() => void handleGenerateVariantClick()}
                          className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded border border-rose-400/55 bg-rose-500/20 px-3 py-1.5 text-xs font-semibold text-rose-100 hover:bg-rose-500/30 disabled:opacity-45"
                        >
                          <Sparkles className="h-3 w-3" aria-hidden="true" />
                          <span>生成变体 ({unitCostLabel})</span>
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </>
            ) : (
              <div className="flex min-h-[260px] flex-col items-center justify-center rounded-lg border border-dashed border-slate-800 bg-[#0D111A] p-6 text-center">
                <Package className="h-10 w-10 text-slate-600" aria-hidden="true" />
                <p className="mt-2 text-xs font-semibold text-slate-200">道具与图标库暂无自建资产</p>
                <p className="mt-1 max-w-md text-[11px] text-slate-400">
                  点击左侧预设模板（如「符文秘银宝箱」「绯红生命药剂」「炽焰弧光斩」）即可生成；即使尚未新建，也可以直接进入「步骤
                  2」检验阶段 2 已生成的装备图标！
                </p>
                {unifiedIcons.length > 0 && (
                  <button
                    type="button"
                    onClick={() => onStepChange('inspect')}
                    className="mt-3 inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-rose-400/50 bg-rose-500/15 px-3 py-1.5 text-xs font-semibold text-rose-100 hover:bg-rose-500/25"
                  >
                    <span>直接用现有 {unifiedIcons.length} 件资产做剪影与背包检验 ($0)</span>
                    <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                )}
              </div>
            )}

            {/* Saved Prop & Icon Library Strip */}
            <div className="space-y-2 border-t border-slate-800/80 pt-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-200">
                  已保存道具与图标（{filteredLibraryProps.length}）
                </span>
                <div className="flex flex-wrap gap-1 text-[11px]">
                  {(
                    [
                      { id: 'all', label: '全部' },
                      { id: 'world_prop', label: '地图物件' },
                      { id: 'inventory_icon', label: '背包图标' },
                      { id: 'skill_icon', label: '技能图标' },
                      { id: 'vfx_sheet', label: '特效序列帧' },
                    ] as const
                  ).map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      aria-pressed={libraryFilter === f.id}
                      onClick={() => setLibraryFilter(f.id)}
                      className={`cursor-pointer rounded border px-2 py-0.5 ${
                        libraryFilter === f.id
                          ? 'border-rose-400/60 bg-rose-500/18 text-rose-100'
                          : 'border-slate-800 bg-[#0D111A] text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
              </div>

              {filteredLibraryProps.length > 0 && (
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 md:grid-cols-5">
                  {filteredLibraryProps.map((item) => {
                    const selected = selectedPropId === item.id
                    return (
                      <div
                        key={item.id}
                        className={`group relative rounded-lg border p-2 transition-colors ${
                          selected
                            ? 'border-rose-400/75 bg-rose-500/12'
                            : 'border-slate-800 bg-[#0D111A] hover:border-slate-700'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => setSelectedPropId(item.id)}
                          className="flex w-full cursor-pointer flex-col items-center gap-1.5 text-left"
                        >
                          <div className="flex h-16 w-16 items-center justify-center overflow-hidden rounded border border-slate-800 pixel-checker-sm">
                            {item.imageUrl && (
                              <img
                                src={item.imageUrl}
                                alt={item.name}
                                loading="lazy"
                                className={`h-full w-full object-contain ${
                                  item.isPixelStyle ? 'pixel-crisp' : ''
                                }`}
                              />
                            )}
                          </div>
                          <div className="w-full truncate text-center text-[11px] font-semibold text-slate-100">
                            {item.name}
                          </div>
                          <div className="flex items-center gap-1 text-[9px] text-slate-400">
                            <span>{PROP_ICON_CATEGORY_META[item.category].shortLabel}</span>
                            {item.variants.length > 0 && (
                              <span className="rounded bg-rose-500/20 px-1 text-rose-200">
                                +{item.variants.length}态
                              </span>
                            )}
                          </div>
                        </button>

                        {confirmDeleteId === item.id ? (
                          <div className="mt-1.5 flex items-center justify-center gap-1">
                            <button
                              type="button"
                              onClick={() => {
                                setConfirmDeleteId(null)
                                void onDeleteProp(item.id)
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
                            aria-label={`删除 ${item.name}`}
                            onClick={() => setConfirmDeleteId(item.id)}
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

      {/* ==================== STEP 2: SILHOUETTE BLIND TEST, RPG GRID & WORLD SCALE ==================== */}
      {activeStep === 'inspect' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800/90 bg-[#111622] p-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <Contrast className="h-4 w-4 text-rose-300" aria-hidden="true" />
                <h1 className="text-sm font-semibold text-white">
                  RPG 背包剪影体检 & 地图物件比例尺实景检验（本地 $0）
                </h1>
              </div>
              <p className="text-xs text-slate-400">
                自动汇集「道具与图标」+「体模与装扮」装备图标 +「场景工坊」提取物件，一键做 AAA
                纯黑剪影防撞型盲测，或把宝箱/掉落物直接放进实景里与角色比身高。
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div
                role="tablist"
                aria-label="检验模式切换"
                className="inline-flex rounded-lg border border-slate-800 bg-[#0D111A] p-1 text-xs"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={inspectSubTab === 'grid'}
                  onClick={() => setInspectSubTab('grid')}
                  className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1 font-semibold ${
                    inspectSubTab === 'grid'
                      ? 'bg-rose-500/20 text-rose-100 ring-1 ring-rose-400/45'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Grid className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>背包网格与剪影盲测</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={inspectSubTab === 'world_scale'}
                  onClick={() => setInspectSubTab('world_scale')}
                  className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1 font-semibold ${
                    inspectSubTab === 'world_scale'
                      ? 'bg-rose-500/20 text-rose-100 ring-1 ring-rose-400/45'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>地图物件入景比例尺</span>
                </button>
              </div>

              <button
                type="button"
                onClick={() => onStepChange('export')}
                className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-cyan-500/45 bg-cyan-500/15 px-3 py-2 text-xs font-semibold text-cyan-100 hover:bg-cyan-500/25"
              >
                <span>下一步：图集与引擎导出</span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>

          {inspectSubTab === 'grid' ? (
            <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
              {/* Left: RPG Inventory Grid + 1-6 Skill Hotbar Simulator */}
              <section className="space-y-4 rounded-xl border border-slate-800/90 bg-[#111622] p-4 xl:col-span-8">
                {/* QA Control Bar */}
                <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-slate-800/80 pb-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      aria-pressed={silhouetteTest}
                      onClick={() => setSilhouetteTest((v) => !v)}
                      className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors ${
                        silhouetteTest
                          ? 'border-amber-400 bg-amber-400 text-slate-950'
                          : 'border-slate-700 bg-[#0D111A] text-slate-200 hover:border-amber-400/60'
                      }`}
                    >
                      <Contrast className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{silhouetteTest ? '纯黑剪影盲测：开启中' : '开启纯黑剪影盲测'}</span>
                    </button>

                    <div className="inline-flex items-center gap-0.5 rounded-lg border border-slate-800 bg-[#0D111A] p-0.5 font-mono text-[11px]">
                      {([32, 48, 64] as const).map((sz) => (
                        <button
                          key={sz}
                          type="button"
                          aria-pressed={gridSlotPx === sz}
                          onClick={() => setGridSlotPx(sz)}
                          className={`cursor-pointer rounded px-2 py-1 ${
                            gridSlotPx === sz
                              ? 'bg-rose-500/20 text-rose-100'
                              : 'text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          {sz}px
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <select
                      aria-label="统一稀有度边框测试"
                      value={gridRarityMode}
                      onChange={(e) =>
                        setGridRarityMode(e.target.value as IconRarityFrame | 'per_item')
                      }
                      className="cursor-pointer rounded-md border border-slate-800 bg-[#0D111A] px-2 py-1 text-[11px] text-slate-200"
                    >
                      <option value="per_item">按各自稀有度框</option>
                      {ICON_RARITY_FRAMES.map((rf) => (
                        <option key={rf.id} value={rf.id}>
                          统一：{rf.label}
                        </option>
                      ))}
                    </select>
                    <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-300">
                      <input
                        type="checkbox"
                        checked={simulateCooldown}
                        onChange={(e) => setSimulateCooldown(e.target.checked)}
                        className="accent-rose-400"
                      />
                      <span>技能冷却暗罩</span>
                    </label>
                  </div>
                </div>

                {/* RPG Backpack Grid Simulation */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-white">
                      RPG 背包格实寸模拟（共汇集 {unifiedIcons.length} 件跨工坊资产）
                    </span>
                    <span className="text-[11px] text-slate-400">
                      {silhouetteTest
                        ? '标准：遮住颜色后仍能一秒叫出每个物品名字，且无两个物品剪影撞车'
                        : '点击任意格子查看右侧细节与跨工坊来源'}
                    </span>
                  </div>

                  <div className="pf-contain-widget rounded-xl border border-slate-800 bg-[#090C12] p-4">
                    <div className="flex flex-wrap gap-2">
                      {Array.from({ length: Math.max(15, unifiedIcons.length) }).map((_, idx) => {
                        const item = unifiedIcons[idx] || null
                        const rendered = item ? renderedGridUrls[item.uid] : null
                        const selected = item && inspectedItem?.uid === item.uid
                        return (
                          <button
                            key={item ? item.uid : `empty-${idx}`}
                            type="button"
                            disabled={!item}
                            onClick={() => item && setSelectedInspectUid(item.uid)}
                            title={item ? `${item.name}（${item.sourceLabel}）` : '空背包格'}
                            style={{ width: gridSlotPx + 10, height: gridSlotPx + 10 }}
                            className={`relative flex shrink-0 items-center justify-center rounded-lg border transition-colors ${
                              item
                                ? selected
                                  ? 'cursor-pointer border-rose-400 bg-slate-900 ring-1 ring-rose-400/45'
                                  : 'cursor-pointer border-slate-800 bg-[#111622] hover:border-slate-600'
                                : 'cursor-default border-slate-800/60 bg-[#0D111A]/60'
                            }`}
                          >
                            {item && (
                              <img
                                src={rendered || item.imageUrl}
                                alt={item.name}
                                width={gridSlotPx}
                                height={gridSlotPx}
                                style={{ width: gridSlotPx, height: gridSlotPx }}
                                className={item.pixelCrisp ? 'pixel-crisp' : ''}
                              />
                            )}
                            {item && item.category === 'inventory_icon' && !silhouetteTest && (
                              <span className="pointer-events-none absolute right-1 bottom-0.5 rounded bg-slate-950/80 px-1 font-mono text-[9px] font-bold text-slate-100 tabular-nums">
                                {idx === 0 ? 'x12' : idx === 1 ? 'x3' : '1'}
                              </span>
                            )}
                          </button>
                        )
                      })}
                    </div>
                  </div>
                </div>

                {/* Combat Skill & Quick-Item Action Bar (1-6) */}
                <div className="space-y-2 border-t border-slate-800/80 pt-3">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
                    <Swords className="h-3.5 w-3.5 text-amber-300" aria-hidden="true" />
                    <span>战斗技能栏 1–6 实战辨识模拟</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-800 bg-[#090C12] p-3">
                    {Array.from({ length: 6 }).map((_, slotIdx) => {
                      const entry = skillHotbarEntries[slotIdx] || null
                      const rendered = entry ? renderedGridUrls[entry.uid] : null
                      const isOnCd = simulateCooldown && slotIdx % 2 === 1 && Boolean(entry)
                      return (
                        <div
                          key={slotIdx}
                          style={{ width: gridSlotPx + 12, height: gridSlotPx + 12 }}
                          className="relative flex items-center justify-center overflow-hidden rounded-lg border border-slate-700/80 bg-[#111622]"
                        >
                          {entry && (
                            <img
                              src={rendered || entry.imageUrl}
                              alt={entry.name}
                              style={{ width: gridSlotPx, height: gridSlotPx }}
                              className={`${entry.pixelCrisp ? 'pixel-crisp' : ''} ${
                                isOnCd ? 'brightness-45 saturate-50' : ''
                              }`}
                            />
                          )}
                          <span className="pointer-events-none absolute top-0.5 left-1 font-mono text-[9px] font-bold text-slate-200 drop-shadow">
                            {slotIdx + 1}
                          </span>
                          {isOnCd && (
                            <span className="pointer-events-none absolute inset-0 flex items-center justify-center font-mono text-xs font-bold text-white drop-shadow">
                              3.2
                            </span>
                          )}
                        </div>
                      )
                    })}
                  </div>
                </div>
              </section>

              {/* Right: Selected Item Detail & Anti-Collision Checklist */}
              <section className="space-y-4 rounded-xl border border-slate-800/90 bg-[#111622] p-4 xl:col-span-4">
                <h2 className="text-xs font-semibold text-white">当前聚焦图标体检</h2>
                {inspectedItem ? (
                  <div className="space-y-3">
                    <div className="flex items-center gap-3 rounded-lg border border-slate-800 bg-[#0D111A] p-3">
                      <img
                        src={inspectedPreviewUrl || inspectedItem.imageUrl}
                        alt={inspectedItem.name}
                        width={64}
                        height={64}
                        className={`h-16 w-16 shrink-0 rounded border border-slate-700 ${
                          inspectedItem.pixelCrisp ? 'pixel-crisp' : ''
                        }`}
                      />
                      <div className="min-w-0 space-y-1">
                        <div className="truncate text-xs font-semibold text-white">
                          {inspectedItem.name}
                        </div>
                        <div className="flex flex-wrap gap-1 text-[10px]">
                          <span className="rounded bg-rose-500/15 px-1.5 py-0.5 text-rose-200">
                            {inspectedItem.sourceLabel}
                          </span>
                          <span className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-300">
                            {RARITY_LABELS_ZH[inspectedItem.rarity]}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="space-y-1.5 rounded-lg border border-slate-800 bg-[#0D111A] p-3 text-[11px] leading-relaxed text-slate-300">
                      <div className="font-semibold text-slate-100">AAA 小图验收 3 条铁律：</div>
                      <p>1. 切到「纯黑剪影盲测 + 32px」，依然能凭外形一眼叫出名字且不与其他格子撞型。</p>
                      <p>2. 开启「技能冷却暗罩」后，核心亮部图形仍保持清晰明暗层次。</p>
                      <p>3. 阶段 2 的装备图标与阶段 4 的药水/技能摆在一起时，左上主光与轮廓粗细统一。</p>
                    </div>
                  </div>
                ) : (
                  <div className="rounded-lg border border-dashed border-slate-800 bg-[#0D111A] p-4 text-xs text-slate-500">
                    暂无可检验的图标资产。
                  </div>
                )}
              </section>
            </div>
          ) : (
            /* Step 2B: World Prop In-Scene Scale Checker */
            <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
              <section className="space-y-3 rounded-xl border border-slate-800/90 bg-[#111622] p-4 xl:col-span-8">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-white">
                    角色 × 地图物件 实景同屏比例尺预览
                  </span>
                  {selectedScaleProp && selectedScaleProp.variants.length > 0 && (
                    <div className="flex items-center gap-1 text-[11px]">
                      <span className="text-slate-400">切换状态：</span>
                      <button
                        type="button"
                        aria-pressed={scaleUseVariantId === null}
                        onClick={() => setScaleUseVariantId(null)}
                        className={`cursor-pointer rounded border px-2 py-0.5 ${
                          scaleUseVariantId === null
                            ? 'border-rose-400/70 bg-rose-500/20 text-rose-100'
                            : 'border-slate-800 bg-[#0D111A] text-slate-400'
                        }`}
                      >
                        默认态
                      </button>
                      {selectedScaleProp.variants.map((v) => (
                        <button
                          key={v.id}
                          type="button"
                          aria-pressed={scaleUseVariantId === v.id}
                          onClick={() => setScaleUseVariantId(v.id)}
                          className={`cursor-pointer rounded border px-2 py-0.5 ${
                            scaleUseVariantId === v.id
                              ? 'border-rose-400/70 bg-rose-500/20 text-rose-100'
                              : 'border-slate-800 bg-[#0D111A] text-slate-400'
                          }`}
                        >
                          {v.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <div className="pf-contain-widget overflow-hidden rounded-lg border border-slate-800 bg-[#090C12]">
                  <canvas
                    ref={scaleCanvasRef}
                    className="block aspect-video w-full object-contain"
                  />
                </div>
              </section>

              <section className="space-y-4 rounded-xl border border-slate-800/90 bg-[#111622] p-4 xl:col-span-4">
                <h2 className="text-xs font-semibold text-white">比例尺与实景参数</h2>

                <div className="space-y-1">
                  <label htmlFor="scale-prop-select" className="text-xs text-slate-300">
                    检验物件
                  </label>
                    <select
                      id="scale-prop-select"
                      value={scalePropId}
                      onChange={(e) => {
                        const nextId = e.target.value
                        setScalePropId(nextId)
                        setScaleUseVariantId(null)
                        const found = worldPropCandidates.find((p) => p.id === nextId)
                        if (found && typeof found.worldHeightRatio === 'number') {
                          setPropScaleMult(found.worldHeightRatio)
                        }
                      }}
                      className="w-full cursor-pointer rounded-lg border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-slate-100"
                    >
                    {worldPropCandidates.length === 0 ? (
                      <option value="">（请先在第 1 步生成地图物件）</option>
                    ) : (
                      worldPropCandidates.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))
                    )}
                  </select>
                </div>

                <div className="space-y-1">
                  <label htmlFor="scale-scene-select" className="text-xs text-slate-300">
                    实景背景（复用场景工坊）
                  </label>
                  <select
                    id="scale-scene-select"
                    value={scaleBackdropUrl}
                    onChange={(e) => setScaleBackdropUrl(e.target.value)}
                    className="w-full cursor-pointer rounded-lg border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-slate-100"
                  >
                    <option value="">纯色网格参考地</option>
                    {worldBackdropChoices.map((b) => (
                      <option key={b.url} value={b.url}>
                        {b.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-2.5 text-xs">
                  <label className="block space-y-1">
                    <div className="flex justify-between">
                      <span className="text-slate-300">物件相对成人身高 (1.0H)</span>
                      <span className="font-mono text-rose-300 tabular-nums">
                        {propScaleMult.toFixed(2)}H · 约{' '}
                        {Math.round(
                          (activeCharacterRuntime.canonicalBodyPx || 160) * propScaleMult
                        )}
                        px
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0.2}
                      max={2.2}
                      step={0.05}
                      value={propScaleMult}
                      onChange={(e) => setPropScaleMult(Number(e.target.value))}
                    />
                  </label>
                  <div className="flex flex-wrap items-center gap-1">
                    {WORLD_PROP_HEIGHT_PRESETS.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => setPropScaleMult(preset.ratio)}
                        className="cursor-pointer rounded border border-slate-800 bg-[#0D111A] px-1.5 py-0.5 font-mono text-[10px] text-slate-300 hover:border-amber-400/50 hover:text-amber-200"
                      >
                        {preset.label.split(' ')[0]} {preset.ratio}H
                      </button>
                    ))}
                  </div>
                  {selectedScaleProp?.isLibraryProp && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void onUpdateProp(selectedScaleProp.id, {
                          worldHeightRatio: Number(propScaleMult.toFixed(2)),
                        })
                      }
                      className="inline-flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-amber-400/50 bg-amber-500/15 py-1.5 text-[11px] font-semibold text-amber-200 transition hover:bg-amber-500/25 disabled:opacity-50"
                    >
                      <Check className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>
                        保存 {propScaleMult.toFixed(2)}H 为该物件标准比例（写入整包清单）
                      </span>
                    </button>
                  )}

                  <label className="block space-y-1">
                    <div className="flex justify-between">
                      <span className="text-slate-300">参照角色比例（{activeCharacterRuntime.name}）</span>
                      <span className="font-mono text-cyan-300 tabular-nums">
                        {charScaleMult.toFixed(2)}x
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0.6}
                      max={1.5}
                      step={0.05}
                      value={charScaleMult}
                      onChange={(e) => setCharScaleMult(Number(e.target.value))}
                    />
                  </label>

                  <label className="block space-y-1">
                    <div className="flex justify-between">
                      <span className="text-slate-300">物件水平间距</span>
                      <span className="font-mono text-slate-300 tabular-nums">{propOffsetX}px</span>
                    </div>
                    <input
                      type="range"
                      min={-180}
                      max={260}
                      step={5}
                      value={propOffsetX}
                      onChange={(e) => setPropOffsetX(Number(e.target.value))}
                    />
                  </label>

                  <label className="flex cursor-pointer items-center gap-2 pt-1 text-slate-300">
                    <input
                      type="checkbox"
                      checked={showGroundShadows}
                      onChange={(e) => setShowGroundShadows(e.target.checked)}
                      className="accent-rose-400"
                    />
                    <span>显示引擎动态脚底接触阴影</span>
                  </label>
                </div>
              </section>
            </div>
          )}
        </div>
      )}

      {/* ==================== STEP 3: BATCH MULTI-SIZE ATLAS & ENGINE EXPORT ==================== */}
      {activeStep === 'export' && (
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
          {/* Left: Asset Selection Matrix */}
          <section className="space-y-3 rounded-xl border border-slate-800/90 bg-[#111622] p-4 xl:col-span-7">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Layers className="h-4 w-4 text-rose-300" aria-hidden="true" />
                <h1 className="text-sm font-semibold text-white">
                  选择要打包导出的道具、装备与技能图标（已选 {selectedExportItems.length}/
                  {unifiedIcons.length}）
                </h1>
              </div>

              <div className="flex flex-wrap gap-1.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => {
                    const next: Record<string, boolean> = {}
                    for (const item of unifiedIcons) next[item.uid] = true
                    setSelectedExportUids(next)
                  }}
                  className="cursor-pointer rounded border border-slate-700 bg-[#0D111A] px-2 py-1 text-slate-200 hover:border-rose-400/50"
                >
                  全选
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const next: Record<string, boolean> = {}
                    for (const item of unifiedIcons) {
                      next[item.uid] =
                        item.source === 'prop_workshop' || item.source === 'prop_variant'
                    }
                    setSelectedExportUids(next)
                  }}
                  className="cursor-pointer rounded border border-slate-700 bg-[#0D111A] px-2 py-1 text-slate-300 hover:border-rose-400/50"
                >
                  仅道具工坊
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedExportUids({})}
                  className="cursor-pointer rounded border border-slate-800 bg-[#0D111A] px-2 py-1 text-slate-400 hover:text-slate-200"
                >
                  清空
                </button>
              </div>
            </div>

            {unifiedIcons.length === 0 ? (
              <div className="rounded-lg border border-dashed border-slate-800 bg-[#0D111A] p-8 text-center text-xs text-slate-500">
                暂无可导出的图标资产，请先在第 1 步生成道具/图标或在「体模与装扮」制作装备。
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4">
                {unifiedIcons.map((item) => {
                  const checked = Boolean(selectedExportUids[item.uid])
                  return (
                    <label
                      key={item.uid}
                      className={`flex cursor-pointer items-center gap-2 rounded-lg border p-2 transition-colors ${
                        checked
                          ? 'border-rose-400/70 bg-rose-500/12'
                          : 'border-slate-800 bg-[#0D111A] hover:border-slate-700'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) =>
                          setSelectedExportUids((prev) => ({
                            ...prev,
                            [item.uid]: e.target.checked,
                          }))
                        }
                        className="shrink-0 accent-rose-400"
                      />
                      <img
                        src={item.imageUrl}
                        alt={item.name}
                        loading="lazy"
                        className={`h-9 w-9 shrink-0 rounded border border-slate-800 object-contain pixel-checker-sm ${
                          item.pixelCrisp ? 'pixel-crisp' : ''
                        }`}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[11px] font-semibold text-slate-100">
                          {item.name}
                        </div>
                        <div className="text-[9px] text-slate-400">{item.sourceLabel}</div>
                      </div>
                    </label>
                  )
                })}
              </div>
            )}
          </section>

          {/* Right: Export Specs & Actions */}
          <section className="space-y-4 rounded-xl border border-slate-800/90 bg-[#111622] p-4 xl:col-span-5">
            <h2 className="text-sm font-semibold text-white">批量导出规格（本地 $0）</h2>

            <div className="space-y-1.5">
              <div className="text-xs font-medium text-slate-300">输出尺寸（可多选分目录打包）</div>
              <div className="flex flex-wrap gap-1.5">
                {([32, 64, 128, 256, 1024] as IconExportSize[]).map((sz) => {
                  const active = exportSizes.includes(sz)
                  return (
                    <button
                      key={sz}
                      type="button"
                      aria-pressed={active}
                      onClick={() => toggleExportSize(sz)}
                      className={`cursor-pointer rounded-md border px-2.5 py-1 font-mono text-xs font-semibold ${
                        active
                          ? 'border-rose-400/70 bg-rose-500/20 text-rose-100'
                          : 'border-slate-800 bg-[#0D111A] text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {sz}px
                    </button>
                  )
                })}
              </div>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="export-rarity-mode" className="text-xs font-medium text-slate-300">
                导出边框策略
              </label>
              <select
                id="export-rarity-mode"
                value={exportRarityMode}
                onChange={(e) =>
                  setExportRarityMode(e.target.value as IconRarityFrame | 'per_item')
                }
                className="w-full cursor-pointer rounded-lg border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-slate-100"
              >
                <option value="per_item">按各图标设定稀有度框（1024px 始终保留透明原图）</option>
                <option value="none">全部纯透明底（供引擎动态叠框 · 推荐）</option>
                {ICON_RARITY_FRAMES.filter((f) => f.id !== 'none').map((rf) => (
                  <option key={rf.id} value={rf.id}>
                    统一烘焙：{rf.label}
                  </option>
                ))}
              </select>
            </div>

            <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-300">
              <input
                type="checkbox"
                checked={includeAtlas}
                onChange={(e) => setIncludeAtlas(e.target.checked)}
                className="accent-rose-400"
              />
              <span>
                同时合并引擎精灵图集（`icons_atlas_*.png` + TexturePacker/Godot/Unity JSON）
              </span>
            </label>

            {includeAtlas && selectedExportItems.length > 0 && (
              <div className="rounded-lg border border-slate-800 bg-[#0D111A] p-3 font-mono text-[11px] text-slate-300 tabular-nums">
                图集排布预估：{previewAtlasLayout.cols}×{previewAtlasLayout.rows} 格 ·{' '}
                {previewAtlasLayout.sheetWidth}×{previewAtlasLayout.sheetHeight}px（2px 防渗色间距）
              </div>
            )}

            <div className="space-y-2 pt-1">
              <button
                type="button"
                disabled={Boolean(exporting) || selectedExportItems.length === 0}
                onClick={() => void handleDownloadZipPack()}
                className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-lg bg-rose-500 px-4 py-2.5 text-xs font-bold text-white transition-colors hover:bg-rose-400 disabled:cursor-not-allowed disabled:opacity-45"
              >
                {exporting === 'zip' ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Archive className="h-4 w-4" aria-hidden="true" />
                )}
                <span>
                  {exporting === 'zip'
                    ? '正在打包多尺寸图集…'
                    : `下载多尺寸图标与图集包 (.ZIP · ${selectedExportItems.length} 项)`}
                </span>
              </button>

              {onSyncExportProps && (
                <button
                  type="button"
                  disabled={Boolean(exporting) || selectedExportItems.length === 0}
                  onClick={() => void handleSyncExportPack()}
                  className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-lg border border-emerald-500/45 bg-emerald-500/15 px-4 py-2 text-xs font-semibold text-emerald-100 transition-colors hover:bg-emerald-500/25 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {exporting === 'sync' ? (
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  ) : (
                    <FolderSync className="h-4 w-4" aria-hidden="true" />
                  )}
                  <span>一键同步图标图集到本机游戏工程目录</span>
                </button>
              )}
            </div>
          </section>
        </div>
      )}
    </div>
  )
}
