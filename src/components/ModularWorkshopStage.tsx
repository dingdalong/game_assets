import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowRight,
  BookMarked,
  Check,
  CheckCircle2,
  Download,
  ImagePlus,
  Layers,
  Loader2,
  PackageCheck,
  Pencil,
  PersonStanding,
  RefreshCw,
  Scissors,
  ShieldCheck,
  Shirt,
  Sparkles,
  Trash2,
  Wand2,
  X,
} from 'lucide-react'
import {
  CHARACTER_SCALE_CLASS_OPTIONS,
  defaultScaleClassForBodyType,
  estimateImageUnitUsd,
  formatUsdApprox,
  getModularBodyTypeMeta,
  getModularPartSlotMeta,
  MODULAR_BODY_TYPE_OPTIONS,
  MODULAR_PART_SLOT_OPTIONS,
  MODULAR_PART_SLOTS,
  type CharacterScaleClass,
  type GeminiImageSize,
  type ModularBaseBody,
  type ModularBodyType,
  type ModularComposeMode,
  type ModularComposeResult,
  type ModularCompositeRecord,
  type ModularEquipmentPart,
  type ModularPartSlot,
  type ModularRecipe,
  type SavedProjectSummary,
  type StylePackSummary,
  type WorldMetricsSpec,
} from '@shared/types'
import type { ModularStep } from './HeaderBar'
import {
  CanvasMarkupMaskOverlay,
  type CanvasOverlayExport,
} from './CanvasMarkupMaskOverlay'
import {
  downloadEquipmentIconPng,
  getRetinaPhysicalCssSize,
  ICON_RARITY_FRAMES,
  renderEquipmentIconDataUrl,
  type IconExportSize,
  type IconRarityFrame,
} from '../lib/iconExport'

export interface ModularComposeSeed {
  recipe: ModularRecipe
  sourceProjectId?: string | null
  sourceProjectName?: string | null
  sourceMasterUrl?: string | null
  preferSwapMode?: boolean
}

interface ModularWorkshopStageProps {
  activeStep: ModularStep
  onStepChange: (step: ModularStep) => void
  stylePacks: StylePackSummary[]
  filterStylePackId: string
  bodies: ModularBaseBody[]
  parts: ModularEquipmentPart[]
  composites: ModularCompositeRecord[]
  savedProjects: SavedProjectSummary[]
  imageSize: GeminiImageSize
  onImageSizeChange: (size: GeminiImageSize) => void
  demoMode: boolean
  isBusy: boolean
  busyLabel: string
  composeSeed: ModularComposeSeed | null
  onConsumeComposeSeed: () => void
  onGenerateBody: (params: {
    name?: string
    bodyType: ModularBodyType
    scaleClass?: CharacterScaleClass
    heightScale?: number
    prompt?: string
    skinTone?: string
    hairStyle?: string
    stylePackId?: string | null
    imageSize: GeminiImageSize
  }) => Promise<ModularBaseBody | null>
  worldMetrics?: WorldMetricsSpec
  onPromoteStyleAnchorToBody: (params: {
    stylePackId: string
    name?: string
    bodyType: ModularBodyType
  }) => Promise<ModularBaseBody | null>
  onRenameBody: (id: string, name: string) => Promise<void>
  onDeleteBody: (id: string) => Promise<void>
  onGeneratePart: (params: {
    name?: string
    slot: ModularPartSlot
    prompt: string
    paletteNote?: string
    stylePackId?: string | null
    imageSize: GeminiImageSize
  }) => Promise<ModularEquipmentPart | null>
  onExtractPart: (params: {
    name?: string
    slot: ModularPartSlot
    projectId?: string
    sourceImageDataUrl?: string
    extraHint?: string
    stylePackId?: string | null
    imageSize: GeminiImageSize
  }) => Promise<ModularEquipmentPart | null>
  onRenamePart: (id: string, name: string) => Promise<void>
  onDeletePart: (id: string) => Promise<void>
  onRenameComposite: (id: string, name: string) => Promise<void>
  onDeleteComposite: (id: string) => Promise<void>
  onCompose: (params: {
    mode: ModularComposeMode
    baseBodyId: string
    equippedPartIds: Partial<Record<ModularPartSlot, string>>
    currentMasterDataUrl?: string | null
    currentProjectId?: string | null
    swapSlot?: ModularPartSlot | null
    maskDataUrl?: string | null
    faceHairNote?: string
    dressingNote?: string
    stylePackId?: string | null
    imageSize: GeminiImageSize
  }) => Promise<ModularComposeResult | null>
  onSendComposedToCharacter: (params: {
    mode: 'new' | 'update_existing'
    targetProjectId?: string | null
    characterName: string
    stylePackId: string | null
    result: ModularComposeResult
  }) => Promise<void>
}

async function ensureImageDataUrl(urlOrDataUrl: string): Promise<string> {
  if (urlOrDataUrl.startsWith('data:')) return urlOrDataUrl
  const resp = await fetch(urlOrDataUrl)
  if (!resp.ok) throw new Error('读取留档图片失败')
  const blob = await resp.blob()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('编码留档图片失败'))
    reader.readAsDataURL(blob)
  })
}

export function ModularWorkshopStage({
  activeStep,
  onStepChange,
  stylePacks,
  filterStylePackId,
  bodies,
  parts,
  composites,
  savedProjects,
  imageSize,
  onImageSizeChange,
  demoMode,
  isBusy,
  busyLabel,
  composeSeed,
  onConsumeComposeSeed,
  onGenerateBody,
  worldMetrics,
  onPromoteStyleAnchorToBody,
  onRenameBody,
  onDeleteBody,
  onGeneratePart,
  onExtractPart,
  onRenamePart,
  onDeletePart,
  onRenameComposite,
  onDeleteComposite,
  onCompose,
  onSendComposedToCharacter,
}: ModularWorkshopStageProps) {
  const activeStyleSummary = useMemo(
    () => stylePacks.find((s) => s.id === filterStylePackId) || null,
    [stylePacks, filterStylePackId]
  )
  const isPixelStyle = activeStyleSummary?.artRoute === 'pixel'

  // Filter visible bodies/parts by selected StylePack (empty = show all)
  const visibleBodies = useMemo(
    () => (filterStylePackId ? bodies.filter((b) => b.stylePackId === filterStylePackId) : bodies),
    [bodies, filterStylePackId]
  )
  const visibleParts = useMemo(
    () => (filterStylePackId ? parts.filter((p) => p.stylePackId === filterStylePackId) : parts),
    [parts, filterStylePackId]
  )
  const visibleComposites = useMemo(
    () =>
      filterStylePackId
        ? composites.filter((c) => c.stylePackId === filterStylePackId || !c.stylePackId)
        : composites,
    [composites, filterStylePackId]
  )

  const [editingKey, setEditingKey] = useState<string | null>(null)
  const [editingName, setEditingName] = useState('')
  const [activeCompositeId, setActiveCompositeId] = useState<string | null>(null)

  const stylePackNameById = useMemo(() => {
    const map = new Map<string, string>()
    for (const sp of stylePacks) map.set(sp.id, sp.name)
    return map
  }, [stylePacks])

  // --- Step 1: Base Body Creation State ---
  const [bodyType, setBodyType] = useState<ModularBodyType>('female_standard')
  const [bodyScaleClass, setBodyScaleClass] = useState<CharacterScaleClass>('standard')
  const [bodyHeightScale, setBodyHeightScale] = useState<number>(1.0)
  const [bodyName, setBodyName] = useState('')
  const [skinTone, setSkinTone] = useState('')
  const [hairStyle, setHairStyle] = useState('')
  const [bodyPrompt, setBodyPrompt] = useState('')
  const [showBodyLineup, setShowBodyLineup] = useState(false)
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)

  // --- Step 2: Equipment Part Creation & Icon Inspector State ---
  const [partSourceMode, setPartSourceMode] = useState<'create' | 'extract'>('create')
  const [partSlot, setPartSlot] = useState<ModularPartSlot>('outfit')
  const [partName, setPartName] = useState('')
  const [partPrompt, setPartPrompt] = useState('')
  const [partPaletteNote, setPartPaletteNote] = useState('')
  const [extractProjectId, setExtractProjectId] = useState('')
  const [extractUploadDataUrl, setExtractUploadDataUrl] = useState<string | null>(null)
  const [extractHint, setExtractHint] = useState('')
  const [gallerySlotFilter, setGallerySlotFilter] = useState<ModularPartSlot | 'all'>('all')
  const [selectedPartId, setSelectedPartId] = useState<string | null>(null)
  const [iconRarity, setIconRarity] = useState<IconRarityFrame>('rare')
  const [iconZoomMode, setIconZoomMode] = useState<'physical_1x' | 'zoom_2x'>('physical_1x')
  const [iconPreviews, setIconPreviews] = useState<{
    s128: string | null
    s64: string | null
    s32: string | null
  }>({ s128: null, s64: null, s32: null })
  const extractFileInputRef = useRef<HTMLInputElement>(null)

  // --- Step 3: Modular Composer State ---
  const [composeMode, setComposeMode] = useState<ModularComposeMode>('full_dress')
  const [selectedBodyId, setSelectedBodyId] = useState<string>('')
  const [equippedPartIds, setEquippedPartIds] = useState<Partial<Record<ModularPartSlot, string>>>(
    {}
  )
  const [swapSlot, setSwapSlot] = useState<ModularPartSlot>('weapon_main')
  const [swapMaskOpen, setSwapMaskOpen] = useState(false)
  const [swapMaskPayload, setSwapMaskPayload] = useState<CanvasOverlayExport | null>(null)
  const [faceHairNote, setFaceHairNote] = useState('')
  const [dressingNote, setDressingNote] = useState('')
  const [composedCharName, setComposedCharName] = useState('')
  const [composeResult, setComposeResult] = useState<ModularComposeResult | null>(null)
  const [compareWithBody, setCompareWithBody] = useState(false)
  const [linkedProject, setLinkedProject] = useState<{
    id: string
    name: string
    masterUrl?: string | null
  } | null>(null)

  const projectsWithMaster = useMemo(
    () => savedProjects.filter((p) => Boolean(p.masterUrl || p.previewUrl)),
    [savedProjects]
  )

  useEffect(() => {
    if (!extractProjectId && projectsWithMaster.length > 0) {
      setExtractProjectId(projectsWithMaster[0].id)
    }
  }, [extractProjectId, projectsWithMaster])

  // Auto-select first available body for Composer when none chosen
  useEffect(() => {
    if (selectedBodyId && bodies.some((b) => b.id === selectedBodyId)) return
    if (visibleBodies.length > 0) setSelectedBodyId(visibleBodies[0].id)
    else if (bodies.length > 0) setSelectedBodyId(bodies[0].id)
  }, [bodies, visibleBodies, selectedBodyId])

  // Auto-select first part for Icon Inspector
  useEffect(() => {
    if (selectedPartId && parts.some((p) => p.id === selectedPartId)) return
    if (visibleParts.length > 0) setSelectedPartId(visibleParts[0].id)
    else if (parts.length > 0) setSelectedPartId(parts[0].id)
  }, [parts, visibleParts, selectedPartId])

  // Consume external handoff seed (e.g. clicking "去换装/换武器" from ConceptStage)
  useEffect(() => {
    if (!composeSeed) return
    setSelectedBodyId(composeSeed.recipe.baseBodyId || '')
    setEquippedPartIds({ ...(composeSeed.recipe.equippedPartIds || {}) })
    setFaceHairNote(composeSeed.recipe.faceHairNote || '')
    setDressingNote(composeSeed.recipe.dressingNote || '')
    if (composeSeed.sourceProjectId) {
      setLinkedProject({
        id: composeSeed.sourceProjectId,
        name: composeSeed.sourceProjectName || composeSeed.sourceProjectId,
        masterUrl: composeSeed.sourceMasterUrl || null,
      })
      setComposedCharName(composeSeed.sourceProjectName || '')
      if (composeSeed.preferSwapMode) setComposeMode('swap_slot')
    }
    onConsumeComposeSeed()
  }, [composeSeed, onConsumeComposeSeed])

  const selectedPart = useMemo(
    () => parts.find((p) => p.id === selectedPartId) || null,
    [parts, selectedPartId]
  )

  // Live zero-cost icon sizing preview (`128px / 64px / 32px` cropped square icons)
  // Only run on Step 2 (`parts`) where the Icon Inspector is actually mounted.
  useEffect(() => {
    let cancelled = false
    if (activeStep !== 'parts' || !selectedPart?.imageUrl) {
      if (!selectedPart?.imageUrl) {
        setIconPreviews({ s128: null, s64: null, s32: null })
      }
      return
    }
    const url = selectedPart.imageUrl
    const iconFill = worldMetrics?.iconFillRatio ?? 0.78
    Promise.all([
      renderEquipmentIconDataUrl({
        imageUrl: url,
        size: 128,
        rarity: iconRarity,
        pixelCrisp: isPixelStyle,
        fillRatio: iconFill,
      }),
      renderEquipmentIconDataUrl({
        imageUrl: url,
        size: 64,
        rarity: iconRarity,
        pixelCrisp: isPixelStyle,
        fillRatio: iconFill,
      }),
      renderEquipmentIconDataUrl({
        imageUrl: url,
        size: 32,
        rarity: iconRarity,
        pixelCrisp: isPixelStyle,
        fillRatio: iconFill,
      }),
    ])
      .then(([s128, s64, s32]) => {
        if (!cancelled) setIconPreviews({ s128, s64, s32 })
      })
      .catch(() => {
        if (!cancelled) setIconPreviews({ s128: null, s64: null, s32: null })
      })
    return () => {
      cancelled = true
    }
  }, [activeStep, selectedPart?.imageUrl, iconRarity, isPixelStyle, worldMetrics?.iconFillRatio])

  const filteredGalleryParts = useMemo(
    () =>
      gallerySlotFilter === 'all'
        ? visibleParts
        : visibleParts.filter((p) => p.slot === gallerySlotFilter),
    [visibleParts, gallerySlotFilter]
  )

  const selectedBody = useMemo(
    () => bodies.find((b) => b.id === selectedBodyId) || null,
    [bodies, selectedBodyId]
  )

  const equippedPartsList = useMemo(() => {
    const out: ModularEquipmentPart[] = []
    for (const slot of MODULAR_PART_SLOTS) {
      const pid = equippedPartIds[slot]
      if (!pid) continue
      const found = parts.find((p) => p.id === pid)
      if (found) out.push(found)
    }
    return out
  }, [equippedPartIds, parts])

  const unitCostLabel = formatUsdApprox(estimateImageUnitUsd(imageSize))

  const handleExtractFileChange = (file: File | null) => {
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') setExtractUploadDataUrl(reader.result)
    }
    reader.readAsDataURL(file)
  }

  const handleTriggerGenerateBody = async () => {
    const meta = getModularBodyTypeMeta(bodyType)
    const created = await onGenerateBody({
      name: bodyName.trim() || meta.label,
      bodyType,
      scaleClass: bodyScaleClass,
      heightScale: bodyHeightScale,
      prompt: bodyPrompt.trim(),
      skinTone: skinTone.trim() || undefined,
      hairStyle: hairStyle.trim() || undefined,
      stylePackId: filterStylePackId || null,
      imageSize,
    })
    if (created) {
      setSelectedBodyId(created.id)
      setBodyName('')
    }
  }

  const handleTriggerGeneratePart = async () => {
    if (!partPrompt.trim()) return
    const created = await onGeneratePart({
      name: partName.trim() || partPrompt.trim().slice(0, 14),
      slot: partSlot,
      prompt: partPrompt.trim(),
      paletteNote: partPaletteNote.trim() || undefined,
      stylePackId: filterStylePackId || null,
      imageSize,
    })
    if (created) {
      setSelectedPartId(created.id)
      setEquippedPartIds((prev) => ({ ...prev, [created.slot]: created.id }))
      setPartName('')
    }
  }

  const handleTriggerExtractPart = async () => {
    const slotMeta = getModularPartSlotMeta(partSlot)
    const srcProj = savedProjects.find((p) => p.id === extractProjectId)
    const created = await onExtractPart({
      name: partName.trim() || `${srcProj ? `${srcProj.name.slice(0, 8)}·` : ''}${slotMeta.shortLabel}`,
      slot: partSlot,
      projectId: extractUploadDataUrl ? undefined : extractProjectId || undefined,
      sourceImageDataUrl: extractUploadDataUrl || undefined,
      extraHint: extractHint.trim() || undefined,
      stylePackId: filterStylePackId || srcProj?.stylePackId || null,
      imageSize,
    })
    if (created) {
      setSelectedPartId(created.id)
      setEquippedPartIds((prev) => ({ ...prev, [created.slot]: created.id }))
      setPartName('')
    }
  }

  const canSwapSlot = Boolean(composeResult?.imageDataUrl || linkedProject?.masterUrl)

  const compositeRecordToResult = (comp: ModularCompositeRecord): ModularComposeResult => ({
    imageDataUrl: comp.imageUrl || '',
    interactionId: comp.interactionId,
    bible: comp.bible,
    chromaHex: comp.chromaHex,
    recipe: comp.recipe,
    audit: comp.audit,
    estimatedCostUsd: 0,
    composite: comp,
  })

  const handleInspectComposite = (comp: ModularCompositeRecord, opts?: { loadRecipe?: boolean; swapMode?: boolean }) => {
    setActiveCompositeId(comp.id)
    setComposeResult(compositeRecordToResult(comp))
    setComposedCharName(comp.name || comp.bible.name || '')
    setCompareWithBody(false)
    if (opts?.loadRecipe !== false) {
      if (comp.recipe.baseBodyId) setSelectedBodyId(comp.recipe.baseBodyId)
      setEquippedPartIds({ ...(comp.recipe.equippedPartIds || {}) })
      setFaceHairNote(comp.recipe.faceHairNote || '')
      setDressingNote(comp.recipe.dressingNote || '')
    }
    if (opts?.swapMode) {
      setComposeMode('swap_slot')
    }
  }

  // Auto-display latest persisted fusion composite when opening Step 3 so work never looks "lost"
  useEffect(() => {
    if (activeStep !== 'compose') return
    if (composeResult || linkedProject?.masterUrl) return
    if (visibleComposites.length > 0) {
      const latest = visibleComposites[0]
      setActiveCompositeId(latest.id)
      setComposeResult(compositeRecordToResult(latest))
      setComposedCharName(latest.name || latest.bible.name || '')
    }
  }, [activeStep, composeResult, linkedProject?.masterUrl, visibleComposites])

  const handleCommitInlineRename = async (kind: 'body' | 'part' | 'composite', id: string) => {
    const trimmed = editingName.trim()
    setEditingKey(null)
    if (!trimmed) return
    if (kind === 'body') await onRenameBody(id, trimmed)
    else if (kind === 'part') await onRenamePart(id, trimmed)
    else {
      await onRenameComposite(id, trimmed)
      if (activeCompositeId === id) {
        setComposedCharName(trimmed)
      }
    }
  }

  const handleHandoffToCharacter = async (mode: 'new' | 'update_existing') => {
    if (!composeResult) return
    const resolvedDataUrl = await ensureImageDataUrl(composeResult.imageDataUrl)
    await onSendComposedToCharacter({
      mode,
      targetProjectId: mode === 'update_existing' ? linkedProject?.id || null : null,
      characterName:
        composedCharName.trim() ||
        (mode === 'update_existing' && linkedProject ? linkedProject.name : '') ||
        composeResult.bible.name ||
        '模块化穿戴角色',
      stylePackId: filterStylePackId || selectedBody?.stylePackId || null,
      result: { ...composeResult, imageDataUrl: resolvedDataUrl },
    })
  }

  const handleTriggerCompose = async () => {
    if (!selectedBody) return
    const effectiveMode: ModularComposeMode =
      composeMode === 'swap_slot' && canSwapSlot ? 'swap_slot' : 'full_dress'
    const currentMasterForSwap =
      effectiveMode === 'swap_slot' && composeResult?.imageDataUrl
        ? await ensureImageDataUrl(composeResult.imageDataUrl).catch(() => null)
        : null
    const res = await onCompose({
      mode: effectiveMode,
      baseBodyId: selectedBody.id,
      equippedPartIds,
      currentMasterDataUrl: currentMasterForSwap,
      currentProjectId:
        effectiveMode === 'swap_slot' && !currentMasterForSwap
          ? linkedProject?.id || null
          : null,
      swapSlot: effectiveMode === 'swap_slot' ? swapSlot : null,
      maskDataUrl:
        effectiveMode === 'swap_slot' && swapMaskOpen && swapMaskPayload?.hasDrawing
          ? swapMaskPayload.maskDataUrl
          : null,
      faceHairNote: faceHairNote.trim() || undefined,
      dressingNote: dressingNote.trim() || undefined,
      stylePackId: filterStylePackId || selectedBody.stylePackId || null,
      imageSize,
    })
    if (res) {
      setComposeResult(res)
      if (res.composite?.id) setActiveCompositeId(res.composite.id)
      setCompareWithBody(false)
      if (!composedCharName.trim()) {
        setComposedCharName(res.composite?.name || res.bible.name || `${selectedBody.name}·穿戴角色`)
      }
    }
  }

  const handleDownloadIcon = async (part: ModularEquipmentPart, size: IconExportSize) => {
    if (!part.imageUrl) return
    await downloadEquipmentIconPng({
      imageUrl: part.imageUrl,
      filename: `${part.id}_icon_${size}px.png`,
      size,
      rarity: size === 1024 ? 'none' : iconRarity,
      pixelCrisp: isPixelStyle,
    })
  }

  const handleBatchDownloadEquippedIcons = async () => {
    for (const part of equippedPartsList) {
      if (!part.imageUrl) continue
      await downloadEquipmentIconPng({
        imageUrl: part.imageUrl,
        filename: `${part.id}_icon_128px.png`,
        size: 128,
        rarity: 'none',
        pixelCrisp: isPixelStyle,
      })
    }
  }

  return (
    <div className="space-y-5">
      {/* Demo Mode Soft Notice */}
      {demoMode && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200">
          <span>
            当前为「演示模式」，可自由浏览已有体模、检验装备背包图标与下载 PNG；若要调用 Gemini AI
            生成新体模、拆件或融合穿戴，请切回右上角「AI 实时」。
          </span>
        </div>
      )}

      {/* ==================== STEP 1: STANDARD BASE BODIES ==================== */}
      {activeStep === 'bodies' && (
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
          {/* Left: Base Body Creator */}
          <section className="space-y-4 rounded-xl border border-slate-800/90 bg-[#111622] p-4 xl:col-span-5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <PersonStanding className="h-4 w-4 text-violet-300" aria-hidden="true" />
                <h1 className="text-sm font-semibold text-white">制作标准可复用体模（Base Body）</h1>
              </div>
              <span className="rounded bg-violet-500/15 px-2 py-0.5 text-[10px] font-semibold text-violet-200">
                步骤 1 / 3
              </span>
            </div>

            <p className="text-xs leading-relaxed text-slate-400">
              先生成穿素色打底衣、空手正面站姿的统一素体（自动贴合 3D 正面标准比例与当前风格包画风）。同一个体模可反复套上不同服饰与武器，确保全游戏角色身高与站姿整齐划一。
            </p>

            {/* Quick $0 Reuse from StylePack Neutral Anchor */}
            {activeStyleSummary?.hasNeutralAnchor && activeStyleSummary.previewUrl && (
              <div className="flex items-center justify-between gap-3 rounded-lg border border-emerald-500/30 bg-emerald-500/8 p-3">
                <div className="flex min-w-0 items-center gap-2.5">
                  <img
                    src={activeStyleSummary.previewUrl}
                    alt={activeStyleSummary.name}
                    className="h-11 w-11 shrink-0 rounded border border-emerald-500/30 object-contain pixel-checker-sm"
                  />
                  <div className="min-w-0">
                    <div className="truncate text-xs font-semibold text-emerald-200">
                      快捷复用「{activeStyleSummary.name}」中立标杆
                    </div>
                    <div className="text-[11px] text-slate-400">
                      无需重新生图，直接存为可穿戴基础体模
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() =>
                    void onPromoteStyleAnchorToBody({
                      stylePackId: activeStyleSummary.id,
                      name: `${activeStyleSummary.name}·标准素体`,
                      bodyType: 'male_standard',
                    }).then((b) => {
                      if (b) setSelectedBodyId(b.id)
                    })
                  }
                  className="shrink-0 cursor-pointer rounded-md border border-emerald-400/50 bg-emerald-500/15 px-2.5 py-1.5 text-xs font-semibold text-emerald-100 transition-colors hover:bg-emerald-500/25 disabled:opacity-50"
                >
                  直接入库 ($0)
                </button>
              </div>
            )}

            {/* Body Type Archetype Cards */}
            <div className="space-y-1.5">
              <div className="text-xs font-medium text-slate-300">选择基础体型</div>
              <div className="grid grid-cols-2 gap-2">
                {MODULAR_BODY_TYPE_OPTIONS.map((opt) => {
                  const selected = bodyType === opt.id
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => {
                        setBodyType(opt.id)
                        const def = defaultScaleClassForBodyType(opt.id)
                        setBodyScaleClass(def.scaleClass)
                        setBodyHeightScale(def.heightScale)
                      }}
                      className={`cursor-pointer rounded-lg border p-2.5 text-left transition-colors ${
                        selected
                          ? 'border-violet-400/70 bg-violet-500/15 text-white'
                          : 'border-slate-800 bg-[#0D111A] text-slate-300 hover:border-slate-700'
                      }`}
                    >
                      <div className="text-xs font-semibold">{opt.label}</div>
                      <div className="mt-0.5 text-[11px] leading-snug text-slate-400">
                        {opt.desc}
                      </div>
                    </button>
                  )
                })}
              </div>
            </div>

            {/* Body Height Scale Class (synced to WorldMetrics 1.0H ruler & inherited by fused characters!) */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-medium text-slate-300">体模身高档位 (相对 1.0H 成人)</span>
                <span className="font-mono text-amber-300 tabular-nums">
                  {bodyHeightScale.toFixed(2)}H
                </span>
              </div>
              <div className="grid grid-cols-5 gap-1">
                {CHARACTER_SCALE_CLASS_OPTIONS.map((cls) => (
                  <button
                    key={cls.id}
                    type="button"
                    aria-pressed={bodyScaleClass === cls.id}
                    onClick={() => {
                      setBodyScaleClass(cls.id)
                      setBodyHeightScale(cls.heightScale)
                    }}
                    className={`cursor-pointer rounded border px-1 py-1 text-center text-[10px] font-medium transition-colors ${
                      bodyScaleClass === cls.id
                        ? 'border-amber-400/70 bg-amber-500/18 text-amber-200'
                        : 'border-slate-800 bg-[#0D111A] text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <div>{cls.label.split(' ')[0]}</div>
                    <div className="font-mono text-[9px] opacity-80 tabular-nums">
                      {cls.heightScale.toFixed(2)}×
                    </div>
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div className="space-y-1">
                <label htmlFor="mod-body-name" className="text-[11px] font-medium text-slate-300">
                  体模名称（选填）
                </label>
                <input
                  id="mod-body-name"
                  type="text"
                  value={bodyName}
                  onChange={(e) => setBodyName(e.target.value)}
                  placeholder="例：圣殿女骑士素体"
                  className="w-full rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus-visible:border-violet-400"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="mod-body-skin" className="text-[11px] font-medium text-slate-300">
                  肤色 / 气质（选填）
                </label>
                <input
                  id="mod-body-skin"
                  type="text"
                  value={skinTone}
                  onChange={(e) => setSkinTone(e.target.value)}
                  placeholder="例：白皙自然肤色 / 健康小麦肤色"
                  className="w-full rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus-visible:border-violet-400"
                />
              </div>
            </div>

            <div className="space-y-1">
              <label htmlFor="mod-body-hair" className="text-[11px] font-medium text-slate-300">
                基础发型与五官（选填）
              </label>
              <input
                id="mod-body-hair"
                type="text"
                value={hairStyle}
                onChange={(e) => setHairStyle(e.target.value)}
                placeholder="例：齐肩浅栗色直发，沉稳清澈眼神（留空则生成百搭利落短发）"
                className="w-full rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus-visible:border-violet-400"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="mod-body-prompt" className="text-[11px] font-medium text-slate-300">
                额外素体说明（选填）
              </label>
              <textarea
                id="mod-body-prompt"
                rows={2}
                value={bodyPrompt}
                onChange={(e) => setBodyPrompt(e.target.value)}
                placeholder="例：精灵尖耳、修长身姿（系统已自动强制素色亚麻打底与空手 0° 正面站姿）"
                className="w-full rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus-visible:border-violet-400"
              />
            </div>

            {/* Resolution + Generate Action */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/80 pt-3">
              <div className="flex items-center gap-1.5 text-xs">
                <span className="text-[11px] text-slate-400">出图精度</span>
                {(['1K', '2K', '4K'] as GeminiImageSize[]).map((sz) => (
                  <button
                    key={sz}
                    type="button"
                    aria-pressed={imageSize === sz}
                    onClick={() => onImageSizeChange(sz)}
                    className={`cursor-pointer rounded border px-2 py-0.5 font-mono text-[11px] transition-colors ${
                      imageSize === sz
                        ? 'border-violet-400/70 bg-violet-500/20 text-violet-100'
                        : 'border-slate-800 bg-[#0D111A] text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {sz}
                  </button>
                ))}
              </div>
              <button
                type="button"
                disabled={isBusy || demoMode}
                onClick={() => void handleTriggerGenerateBody()}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-violet-500 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-violet-400 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {isBusy ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    <span>{busyLabel || '生成中…'}</span>
                  </>
                ) : (
                  <>
                    <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>生成标准体模 ({unitCostLabel})</span>
                  </>
                )}
              </button>
            </div>
          </section>

          {/* Right: Base Body Library & Height Comparison */}
          <section className="space-y-4 rounded-xl border border-slate-800/90 bg-[#111622] p-4 xl:col-span-7">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold text-white">
                  已保存标准体模库（{visibleBodies.length}）
                </h2>
                {activeStyleSummary && (
                  <span className="rounded border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] text-amber-200">
                    画风：{activeStyleSummary.name}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2">
                {visibleBodies.length >= 2 && (
                  <button
                    type="button"
                    aria-pressed={showBodyLineup}
                    onClick={() => setShowBodyLineup((v) => !v)}
                    className={`cursor-pointer rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                      showBodyLineup
                        ? 'border-cyan-400/60 bg-cyan-500/15 text-cyan-200'
                        : 'border-slate-800 bg-[#0D111A] text-slate-300 hover:border-slate-700'
                    }`}
                  >
                    {showBodyLineup ? '切回卡片视图' : '并排身高比对 ($0)'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onStepChange('parts')}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-violet-500/40 bg-violet-500/12 px-3 py-1 text-xs font-semibold text-violet-200 transition-colors hover:bg-violet-500/20"
                >
                  <span>下一步：服饰与武器</span>
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>

            {visibleBodies.length === 0 ? (
              <div className="flex min-h-[340px] flex-col items-center justify-center rounded-lg border border-dashed border-slate-800 bg-[#0D111A] p-6 text-center">
                <PersonStanding className="h-9 w-9 text-slate-600" aria-hidden="true" />
                <p className="mt-2 text-xs font-medium text-slate-300">当前画风下还没有标准体模</p>
                <p className="mt-1 max-w-md text-[11px] text-slate-500">
                  在左侧选一种体型点击「生成标准体模」，或直接把风格实验室的「中立标杆角色」\$0
                  一键入库为素体。
                </p>
              </div>
            ) : showBodyLineup ? (
              <div className="relative flex min-h-[340px] items-end justify-center gap-6 overflow-x-auto rounded-lg border border-slate-800 bg-[#1B2130] px-6 pt-10 pb-6">
                {/* 0.0H Ground baseline */}
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-0 border-b border-dashed border-cyan-400/70"
                  style={{ bottom: '68px' }}
                >
                  <span className="ml-2 inline-block -translate-y-4 rounded bg-slate-950/85 px-1.5 py-0.5 font-mono text-[9px] text-cyan-300">
                    0.0H 地面基线
                  </span>
                </div>
                {/* 1.0H Standard Adult Reference Line (192px) */}
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-0 border-b border-dashed border-amber-400/65"
                  style={{ bottom: `${68 + 192}px` }}
                >
                  <span className="ml-2 inline-block -translate-y-4 rounded bg-slate-950/85 px-1.5 py-0.5 font-mono text-[9px] text-amber-300">
                    1.0H 标准成人身高
                  </span>
                </div>
                {visibleBodies.map((b) => {
                  const hs =
                    typeof b.heightScale === 'number' && Number.isFinite(b.heightScale)
                      ? Math.max(0.35, Math.min(2.0, b.heightScale))
                      : defaultScaleClassForBodyType(b.bodyType).heightScale
                  const pxH = Math.max(72, Math.min(280, Math.round(192 * hs)))
                  return (
                    <div key={b.id} className="relative flex shrink-0 flex-col items-center">
                      <img
                        src={b.imageUrl}
                        alt={b.name}
                        style={{ height: `${pxH}px`, width: `${pxH}px` }}
                        className={`object-contain object-bottom drop-shadow-[0_6px_8px_rgba(0,0,0,0.45)] ${
                          isPixelStyle ? 'pixel-crisp' : ''
                        }`}
                      />
                      <div className="mt-2 flex h-11 flex-col items-center justify-center rounded-md border border-slate-800 bg-slate-950/85 px-2.5 text-center">
                        <span className="max-w-[130px] truncate text-[11px] font-semibold text-white">
                          {b.name}
                        </span>
                        <span className="font-mono text-[10px] text-amber-300 tabular-nums">
                          {getModularBodyTypeMeta(b.bodyType).label} · {hs.toFixed(2)}H
                        </span>
                      </div>
                    </div>
                  )
                })}
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {visibleBodies.map((b) => {
                  const isSelected = selectedBodyId === b.id
                  const spName = b.stylePackId ? stylePackNameById.get(b.stylePackId) : null
                  return (
                    <div
                      key={b.id}
                      className={`group flex flex-col rounded-lg border bg-[#0D111A] p-2.5 transition-colors ${
                        isSelected
                          ? 'border-violet-400/75 ring-1 ring-violet-400/30'
                          : 'border-slate-800 hover:border-slate-700'
                      }`}
                    >
                      <button
                        type="button"
                        aria-label={`选择体模 ${b.name}`}
                        onClick={() => {
                          setSelectedBodyId(b.id)
                          setConfirmDeleteId(null)
                        }}
                        className="relative flex aspect-square w-full cursor-pointer items-center justify-center overflow-hidden rounded-md border border-slate-800/80 pixel-checker-sm"
                      >
                        {b.imageUrl && (
                          <img
                            src={b.imageUrl}
                            alt={b.name}
                            className={`h-full w-full object-contain p-1 ${
                              isPixelStyle ? 'pixel-crisp' : ''
                            }`}
                          />
                        )}
                        {isSelected && (
                          <span className="absolute top-1.5 left-1.5 rounded bg-violet-500/90 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                            已选试穿
                          </span>
                        )}
                      </button>

                      <div className="mt-2 flex items-start justify-between gap-1.5">
                        <div className="min-w-0 flex-1">
                          {editingKey === `body:${b.id}` ? (
                            <div className="flex items-center gap-1">
                              <input
                                type="text"
                                autoFocus
                                value={editingName}
                                onChange={(e) => setEditingName(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') void handleCommitInlineRename('body', b.id)
                                  if (e.key === 'Escape') setEditingKey(null)
                                }}
                                className="w-full rounded border border-violet-400/70 bg-slate-950 px-1.5 py-0.5 text-xs text-white outline-none"
                              />
                              <button
                                type="button"
                                aria-label="保存体模名称"
                                onClick={() => void handleCommitInlineRename('body', b.id)}
                                className="cursor-pointer rounded bg-violet-500 p-0.5 text-white hover:bg-violet-400"
                              >
                                <Check className="h-3 w-3" aria-hidden="true" />
                              </button>
                            </div>
                          ) : (
                            <div className="truncate text-xs font-semibold text-slate-100">
                              {b.name}
                            </div>
                          )}
                          <div className="mt-0.5 flex flex-wrap items-center gap-1 text-[10px] text-slate-400">
                            <span>{getModularBodyTypeMeta(b.bodyType).label}</span>
                            {spName && (
                              <span className="rounded bg-slate-800 px-1 text-amber-200/90">
                                {spName}
                              </span>
                            )}
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-0.5">
                          <button
                            type="button"
                            aria-label={`重命名体模 ${b.name}`}
                            title="重命名体模"
                            onClick={() => {
                              setEditingKey(`body:${b.id}`)
                              setEditingName(b.name)
                            }}
                            className="cursor-pointer rounded p-1 text-slate-500 transition-colors hover:bg-slate-800 hover:text-slate-200"
                          >
                            <Pencil className="h-3 w-3" aria-hidden="true" />
                          </button>
                          {confirmDeleteId === `body:${b.id}` ? (
                            <button
                              type="button"
                              aria-label={`确认删除体模 ${b.name}`}
                              onClick={() => {
                                setConfirmDeleteId(null)
                                void onDeleteBody(b.id)
                              }}
                              onBlur={() => setConfirmDeleteId(null)}
                              className="shrink-0 cursor-pointer rounded bg-rose-500 px-1.5 py-0.5 text-[10px] font-semibold text-white hover:bg-rose-400"
                            >
                              确认删?
                            </button>
                          ) : (
                            <button
                              type="button"
                              aria-label={`删除体模 ${b.name}`}
                              title="删除体模（点击一次确认）"
                              onClick={() => setConfirmDeleteId(`body:${b.id}`)}
                              className="cursor-pointer rounded p-1 text-slate-500 transition-colors hover:bg-rose-500/15 hover:text-rose-300"
                            >
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          )}
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => {
                          setSelectedBodyId(b.id)
                          onStepChange('compose')
                        }}
                        className="mt-2 w-full cursor-pointer rounded border border-slate-800 bg-[#111622] py-1 text-[11px] font-medium text-slate-300 transition-colors hover:border-violet-400/50 hover:text-violet-200"
                      >
                        用此体模去试穿 →
                      </button>
                    </div>
                  )
                })}
              </div>
            )}
          </section>
        </div>
      )}

      {/* ==================== STEP 2: EQUIPMENT PARTS & INVENTORY ICONS ==================== */}
      {activeStep === 'parts' && (
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
          {/* Left: Equipment Part Creator / Extractor */}
          <section className="space-y-4 rounded-xl border border-slate-800/90 bg-[#111622] p-4 xl:col-span-5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Shirt className="h-4 w-4 text-violet-300" aria-hidden="true" />
                <h1 className="text-sm font-semibold text-white">制作独立服饰 / 武器与背包图标</h1>
              </div>
              <span className="rounded bg-violet-500/15 px-2 py-0.5 text-[10px] font-semibold text-violet-200">
                步骤 2 / 3
              </span>
            </div>

            {/* Dual Mode Switch: Create vs Extract from Existing Character */}
            <div
              role="group"
              aria-label="装备入库方式"
              className="grid grid-cols-2 gap-1 rounded-lg border border-slate-800 bg-[#0D111A] p-1 text-xs"
            >
              <button
                type="button"
                aria-pressed={partSourceMode === 'create'}
                onClick={() => setPartSourceMode('create')}
                className={`inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-md py-1.5 font-semibold transition-colors ${
                  partSourceMode === 'create'
                    ? 'bg-violet-500/20 text-violet-100 ring-1 ring-violet-400/45'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                <span>AI 原创生成</span>
              </button>
              <button
                type="button"
                aria-pressed={partSourceMode === 'extract'}
                onClick={() => setPartSourceMode('extract')}
                className={`inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-md py-1.5 font-semibold transition-colors ${
                  partSourceMode === 'extract'
                    ? 'bg-cyan-500/20 text-cyan-100 ring-1 ring-cyan-400/45'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Scissors className="h-3.5 w-3.5" aria-hidden="true" />
                <span>从已有角色一键拆件</span>
              </button>
            </div>

            {/* 4 Core Equipment Slot Cards */}
            <div className="space-y-1.5">
              <div className="text-xs font-medium text-slate-300">选择装备槽位（4 大高频核心槽）</div>
              <div className="grid grid-cols-2 gap-2">
                {MODULAR_PART_SLOT_OPTIONS.map((opt) => {
                  const selected = partSlot === opt.id
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => setPartSlot(opt.id)}
                      className={`cursor-pointer rounded-lg border p-2 text-left transition-colors ${
                        selected
                          ? 'border-violet-400/70 bg-violet-500/15 text-white'
                          : 'border-slate-800 bg-[#0D111A] text-slate-300 hover:border-slate-700'
                      }`}
                    >
                      <div className="text-xs font-semibold">{opt.label}</div>
                      <div className="mt-0.5 text-[10px] leading-snug text-slate-400">
                        {opt.desc}
                      </div>
                    </button>
                  )
                })}
              </div>
            </div>

            {partSourceMode === 'create' ? (
              <div className="space-y-2.5">
                <div className="space-y-1">
                  <label htmlFor="mod-part-name" className="text-[11px] font-medium text-slate-300">
                    装备名称（选填）
                  </label>
                  <input
                    id="mod-part-name"
                    type="text"
                    value={partName}
                    onChange={(e) => setPartName(e.target.value)}
                    placeholder="例：翡翠符文游侠轻甲 / 星耀长剑"
                    className="w-full rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus-visible:border-violet-400"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="mod-part-prompt" className="text-[11px] font-medium text-slate-300">
                    外观与材质描述 *
                  </label>
                  <textarea
                    id="mod-part-prompt"
                    rows={3}
                    value={partPrompt}
                    onChange={(e) => setPartPrompt(e.target.value)}
                    placeholder={getModularPartSlotMeta(partSlot).placeholder}
                    className="w-full rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs leading-relaxed text-slate-100 outline-none focus-visible:border-violet-400"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="mod-part-palette" className="text-[11px] font-medium text-slate-300">
                    装备专属配色倾向（选填 · 60-30-10）
                  </label>
                  <input
                    id="mod-part-palette"
                    type="text"
                    value={partPaletteNote}
                    onChange={(e) => setPartPaletteNote(e.target.value)}
                    placeholder="例：60% 森林墨绿皮革，30% 深棕护带，10% 古铜搭扣点缀"
                    className="w-full rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus-visible:border-violet-400"
                  />
                </div>
              </div>
            ) : (
              <div className="space-y-2.5 rounded-lg border border-cyan-500/25 bg-cyan-500/5 p-3">
                <p className="text-[11px] leading-relaxed text-cyan-100/90">
                  利用 Nano Banana 3 原生物体提取：直接把已有角色身上的
                  <strong>{getModularPartSlotMeta(partSlot).extractHint}</strong>
                  干净抠出并补全被手或身体遮挡的部分，自动居中成独立透明装备件与背包图标。
                </p>
                <div className="space-y-1">
                  <label htmlFor="mod-extract-proj" className="text-[11px] font-medium text-slate-300">
                    选择已有角色定妆图
                  </label>
                  <select
                    id="mod-extract-proj"
                    value={extractProjectId}
                    onChange={(e) => {
                      setExtractProjectId(e.target.value)
                      setExtractUploadDataUrl(null)
                    }}
                    className="w-full cursor-pointer rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus-visible:border-cyan-400"
                  >
                    {projectsWithMaster.length === 0 ? (
                      <option value="">（暂无已保存定妆角色，可下方上传图片）</option>
                    ) : (
                      projectsWithMaster.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))
                    )}
                  </select>
                </div>

                <div className="flex items-center gap-2">
                  <input
                    ref={extractFileInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    className="hidden"
                    onChange={(e) => handleExtractFileChange(e.target.files?.[0] || null)}
                  />
                  <button
                    type="button"
                    onClick={() => extractFileInputRef.current?.click()}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-700 bg-[#0D111A] px-2.5 py-1 text-[11px] text-slate-300 hover:border-cyan-400/50 hover:text-cyan-200"
                  >
                    <ImagePlus className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{extractUploadDataUrl ? '已选自定义角色图（点此更换）' : '或上传本地角色图'}</span>
                  </button>
                  {extractUploadDataUrl && (
                    <button
                      type="button"
                      onClick={() => setExtractUploadDataUrl(null)}
                      className="cursor-pointer text-[11px] text-slate-400 hover:text-rose-300"
                    >
                      清除
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <div className="space-y-1">
                    <label htmlFor="mod-extract-name" className="text-[11px] font-medium text-slate-300">
                      入库名称（选填）
                    </label>
                    <input
                      id="mod-extract-name"
                      type="text"
                      value={partName}
                      onChange={(e) => setPartName(e.target.value)}
                      placeholder="例：圣殿蓝晶长枪"
                      className="w-full rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus-visible:border-cyan-400"
                    />
                  </div>
                  <div className="space-y-1">
                    <label htmlFor="mod-extract-hint" className="text-[11px] font-medium text-slate-300">
                      提取定向说明（选填）
                    </label>
                    <input
                      id="mod-extract-hint"
                      type="text"
                      value={extractHint}
                      onChange={(e) => setExtractHint(e.target.value)}
                      placeholder="例：仅提取右手蓝晶长枪，去掉手部"
                      className="w-full rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus-visible:border-cyan-400"
                    />
                  </div>
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/80 pt-3">
              <div className="flex items-center gap-1.5 text-xs">
                <span className="text-[11px] text-slate-400">精度</span>
                {(['1K', '2K', '4K'] as GeminiImageSize[]).map((sz) => (
                  <button
                    key={sz}
                    type="button"
                    aria-pressed={imageSize === sz}
                    onClick={() => onImageSizeChange(sz)}
                    className={`cursor-pointer rounded border px-2 py-0.5 font-mono text-[11px] transition-colors ${
                      imageSize === sz
                        ? 'border-violet-400/70 bg-violet-500/20 text-violet-100'
                        : 'border-slate-800 bg-[#0D111A] text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {sz}
                  </button>
                ))}
              </div>
              {partSourceMode === 'create' ? (
                <button
                  type="button"
                  disabled={isBusy || demoMode || !partPrompt.trim()}
                  onClick={() => void handleTriggerGeneratePart()}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-violet-500 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-violet-400 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {isBusy ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      <span>{busyLabel || '生成中…'}</span>
                    </>
                  ) : (
                    <>
                      <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>生成独立装备与图标 ({unitCostLabel})</span>
                    </>
                  )}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={isBusy || demoMode || (!extractProjectId && !extractUploadDataUrl)}
                  onClick={() => void handleTriggerExtractPart()}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-cyan-500 px-4 py-2 text-xs font-semibold text-slate-950 transition-colors hover:bg-cyan-400 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {isBusy ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      <span>{busyLabel || '拆件提取中…'}</span>
                    </>
                  ) : (
                    <>
                      <Scissors className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>一键拆件入库 ({unitCostLabel})</span>
                    </>
                  )}
                </button>
              )}
            </div>
          </section>

          {/* Right: Equipment Gallery + Live 128/64/32px Inventory Icon Inspector */}
          <section className="space-y-4 rounded-xl border border-slate-800/90 bg-[#111622] p-4 xl:col-span-7">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  aria-pressed={gallerySlotFilter === 'all'}
                  onClick={() => setGallerySlotFilter('all')}
                  className={`cursor-pointer rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                    gallerySlotFilter === 'all'
                      ? 'bg-violet-500/20 text-violet-100 ring-1 ring-violet-400/40'
                      : 'bg-[#0D111A] text-slate-400 hover:text-slate-200'
                  }`}
                >
                  全部 ({visibleParts.length})
                </button>
                {MODULAR_PART_SLOT_OPTIONS.map((opt) => {
                  const count = visibleParts.filter((p) => p.slot === opt.id).length
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      aria-pressed={gallerySlotFilter === opt.id}
                      onClick={() => setGallerySlotFilter(opt.id)}
                      className={`cursor-pointer rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                        gallerySlotFilter === opt.id
                          ? 'bg-violet-500/20 text-violet-100 ring-1 ring-violet-400/40'
                          : 'bg-[#0D111A] text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {opt.shortLabel} ({count})
                    </button>
                  )
                })}
              </div>

              <button
                type="button"
                onClick={() => onStepChange('compose')}
                className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-violet-500/40 bg-violet-500/12 px-3 py-1 text-xs font-semibold text-violet-200 transition-colors hover:bg-violet-500/20"
              >
                <span>下一步：二次组合试穿</span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>

            {filteredGalleryParts.length === 0 ? (
              <div className="flex min-h-[210px] flex-col items-center justify-center rounded-lg border border-dashed border-slate-800 bg-[#0D111A] p-6 text-center">
                <Shirt className="h-8 w-8 text-slate-600" aria-hidden="true" />
                <p className="mt-2 text-xs font-medium text-slate-300">暂无该槽位装备部件</p>
                <p className="mt-1 text-[11px] text-slate-500">
                  在左侧原创生成，或直接从已有角色一键拆解武器/护甲/披风入库。
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4">
                {filteredGalleryParts.map((part) => {
                  const isSelected = selectedPartId === part.id
                  const isEquipped = equippedPartIds[part.slot] === part.id
                  return (
                    <div
                      key={part.id}
                      className={`flex flex-col rounded-lg border bg-[#0D111A] p-2 transition-colors ${
                        isSelected
                          ? 'border-cyan-400/75 ring-1 ring-cyan-400/30'
                          : 'border-slate-800 hover:border-slate-700'
                      }`}
                    >
                      <button
                        type="button"
                        aria-label={`查看装备与图标 ${part.name}`}
                        onClick={() => {
                          setSelectedPartId(part.id)
                          setConfirmDeleteId(null)
                        }}
                        className="relative flex aspect-square w-full cursor-pointer items-center justify-center overflow-hidden rounded border border-slate-800/80 pixel-checker-sm"
                      >
                        {part.imageUrl && (
                          <img
                            src={part.imageUrl}
                            alt={part.name}
                            className={`h-full w-full object-contain p-1.5 ${
                              isPixelStyle ? 'pixel-crisp' : ''
                            }`}
                          />
                        )}
                        <span className="absolute top-1 left-1 rounded bg-slate-950/85 px-1.5 py-0.5 text-[9px] font-semibold text-slate-200">
                          {getModularPartSlotMeta(part.slot).shortLabel}
                        </span>
                        {isEquipped && (
                          <span className="absolute right-1 bottom-1 rounded bg-emerald-500/90 px-1 py-0.5 text-[9px] font-bold text-slate-950">
                            试穿中
                          </span>
                        )}
                      </button>

                      <div className="mt-1.5 flex items-center justify-between gap-1">
                        {editingKey === `part:${part.id}` ? (
                          <div className="flex min-w-0 flex-1 items-center gap-1">
                            <input
                              type="text"
                              autoFocus
                              value={editingName}
                              onChange={(e) => setEditingName(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') void handleCommitInlineRename('part', part.id)
                                if (e.key === 'Escape') setEditingKey(null)
                              }}
                              className="w-full rounded border border-cyan-400/70 bg-slate-950 px-1 py-0.5 text-[10px] text-white outline-none"
                            />
                            <button
                              type="button"
                              aria-label="保存装备名称"
                              onClick={() => void handleCommitInlineRename('part', part.id)}
                              className="cursor-pointer rounded bg-cyan-500 p-0.5 text-slate-950"
                            >
                              <Check className="h-2.5 w-2.5" aria-hidden="true" />
                            </button>
                          </div>
                        ) : (
                          <span className="truncate text-[11px] font-semibold text-slate-100">
                            {part.name}
                          </span>
                        )}
                        <div className="flex shrink-0 items-center gap-0.5">
                          <button
                            type="button"
                            aria-label={`重命名装备 ${part.name}`}
                            title="重命名装备"
                            onClick={() => {
                              setEditingKey(`part:${part.id}`)
                              setEditingName(part.name)
                            }}
                            className="cursor-pointer rounded p-0.5 text-slate-500 hover:bg-slate-800 hover:text-slate-200"
                          >
                            <Pencil className="h-2.5 w-2.5" aria-hidden="true" />
                          </button>
                          {confirmDeleteId === `part:${part.id}` ? (
                            <button
                              type="button"
                              aria-label={`确认删除装备 ${part.name}`}
                              onClick={() => {
                                setConfirmDeleteId(null)
                                void onDeletePart(part.id)
                              }}
                              onBlur={() => setConfirmDeleteId(null)}
                              className="shrink-0 cursor-pointer rounded bg-rose-500 px-1.5 py-0.5 text-[9px] font-semibold text-white hover:bg-rose-400"
                            >
                              确认删?
                            </button>
                          ) : (
                            <button
                              type="button"
                              aria-label={`删除装备 ${part.name}`}
                              title="删除装备（点击一次确认）"
                              onClick={() => setConfirmDeleteId(`part:${part.id}`)}
                              className="shrink-0 cursor-pointer rounded p-0.5 text-slate-500 hover:bg-rose-500/15 hover:text-rose-300"
                            >
                              <Trash2 className="h-3 w-3" aria-hidden="true" />
                            </button>
                          )}
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() =>
                          setEquippedPartIds((prev) => ({
                            ...prev,
                            [part.slot]: prev[part.slot] === part.id ? undefined : part.id,
                          }))
                        }
                        className={`mt-1.5 w-full cursor-pointer rounded border py-1 text-[10px] font-medium transition-colors ${
                          isEquipped
                            ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-200'
                            : 'border-slate-800 bg-[#111622] text-slate-300 hover:border-violet-400/50 hover:text-violet-200'
                        }`}
                      >
                        {isEquipped ? '已加入试穿清单 ✓' : '+ 加入试穿清单'}
                      </button>
                    </div>
                  )
                })}
              </div>
            )}

            {/* Real-Time Multi-Size RPG Inventory Icon Inspector ($0) */}
            {selectedPart && (() => {
              const dpr = typeof window !== 'undefined' ? Math.max(1, window.devicePixelRatio || 1) : 1
              const zoomMul = iconZoomMode === 'zoom_2x' ? 2 : 1
              return (
              <div className="space-y-3 rounded-lg border border-cyan-500/25 bg-[#0D111A] p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <PackageCheck className="h-4 w-4 text-cyan-300" aria-hidden="true" />
                      <h3 className="text-xs font-semibold text-white">
                        背包图标实寸体检 & 导出（本地 $0）— {selectedPart.name}
                      </h3>
                    </div>
                    {dpr > 1 && (
                      <p className="mt-0.5 text-[10px] text-slate-400">
                        {iconZoomMode === 'physical_1x'
                          ? `已按 ${dpr}× 高分屏换算 1:1 真实物理像素（零浏览器拉伸发糊），并启用渐进降采样锐化`
                          : `当前为 2× 整数像素放大检视（近邻硬边无模糊），实际导出为标准 128/64/32 像素`}
                      </p>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <div className="flex items-center rounded border border-slate-800 bg-[#111622] p-0.5">
                      <button
                        type="button"
                        aria-pressed={iconZoomMode === 'physical_1x'}
                        onClick={() => setIconZoomMode('physical_1x')}
                        className={`cursor-pointer rounded px-2 py-0.5 text-[10px] font-medium transition-colors ${
                          iconZoomMode === 'physical_1x'
                            ? 'bg-emerald-500/20 text-emerald-200'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        1:1 物理实寸
                      </button>
                      <button
                        type="button"
                        aria-pressed={iconZoomMode === 'zoom_2x'}
                        onClick={() => setIconZoomMode('zoom_2x')}
                        className={`cursor-pointer rounded px-2 py-0.5 text-[10px] font-medium transition-colors ${
                          iconZoomMode === 'zoom_2x'
                            ? 'bg-cyan-500/20 text-cyan-200'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        2× 像素检视
                      </button>
                    </div>
                    {ICON_RARITY_FRAMES.map((fr) => (
                      <button
                        key={fr.id}
                        type="button"
                        aria-pressed={iconRarity === fr.id}
                        onClick={() => setIconRarity(fr.id)}
                        className={`cursor-pointer rounded border px-2 py-0.5 text-[10px] font-medium transition-colors ${
                          iconRarity === fr.id
                            ? 'border-cyan-400/70 bg-cyan-500/18 text-cyan-100'
                            : 'border-slate-800 bg-[#111622] text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {fr.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex flex-wrap items-end justify-between gap-4">
                  <div className="flex flex-wrap items-end gap-5">
                    {(
                      [
                        { key: 's128', px: 128, label: '128×128 详情框' },
                        { key: 's64', px: 64, label: '64×64 背包格' },
                        { key: 's32', px: 32, label: '32×32 快捷栏' },
                      ] as const
                    ).map((item) => {
                      const cssPx = getRetinaPhysicalCssSize(item.px, dpr) * zoomMul
                      const crispClass =
                        isPixelStyle || iconZoomMode === 'zoom_2x' ? 'pixel-crisp' : ''
                      return (
                        <div key={item.key} className="flex flex-col items-center gap-1.5">
                          <div
                            className="flex items-center justify-center rounded-md border border-slate-800 p-1.5 pixel-checker-sm"
                            title={`导出位图 ${item.px}×${item.px} 像素 · 屏幕渲染 ${cssPx}×${cssPx} CSS px（${
                              iconZoomMode === 'physical_1x' ? '1:1 真实物理像素' : '2× 整数像素放大'
                            }）`}
                          >
                            {iconPreviews[item.key] ? (
                              <img
                                src={iconPreviews[item.key]!}
                                alt={`${selectedPart.name} ${item.px}px 图标`}
                                width={cssPx}
                                height={cssPx}
                                style={{ width: cssPx, height: cssPx }}
                                className={crispClass}
                              />
                            ) : (
                              <div
                                style={{ width: cssPx, height: cssPx }}
                                className="bg-slate-900/50"
                              />
                            )}
                          </div>
                          <span className="font-mono text-[10px] text-slate-400">{item.label}</span>
                        </div>
                      )
                    })}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {([64, 128, 256, 1024] as IconExportSize[]).map((sz) => (
                      <button
                        key={sz}
                        type="button"
                        onClick={() => void handleDownloadIcon(selectedPart, sz)}
                        className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-700 bg-[#111622] px-2.5 py-1.5 text-[11px] font-medium text-slate-200 transition-colors hover:border-cyan-400/60 hover:text-cyan-200"
                      >
                        <Download className="h-3 w-3" aria-hidden="true" />
                        <span>{sz === 1024 ? '原图 1024px' : `${sz}px 图标`}</span>
                      </button>
                    ))}
                  </div>
                </div>
              </div>
              )
            })()}
          </section>
        </div>
      )}

      {/* ==================== STEP 3: SECONDARY FUSION COMPOSER ==================== */}
      {activeStep === 'compose' && (
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
          {/* Left: Modular Dressing Deck */}
          <section className="space-y-4 rounded-xl border border-slate-800/90 bg-[#111622] p-4 xl:col-span-5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Layers className="h-4 w-4 text-violet-300" aria-hidden="true" />
                <h1 className="text-sm font-semibold text-white">二次组合试穿与无缝融合</h1>
              </div>
              <span className="rounded bg-violet-500/15 px-2 py-0.5 text-[10px] font-semibold text-violet-200">
                步骤 3 / 3
              </span>
            </div>

            {/* Full Dress vs Localized Single-Slot Swap */}
            <div
              role="group"
              aria-label="融合模式"
              className="grid grid-cols-2 gap-1 rounded-lg border border-slate-800 bg-[#0D111A] p-1 text-xs"
            >
              <button
                type="button"
                aria-pressed={composeMode === 'full_dress'}
                onClick={() => setComposeMode('full_dress')}
                className={`cursor-pointer rounded-md py-1.5 font-semibold transition-colors ${
                  composeMode === 'full_dress'
                    ? 'bg-violet-500/20 text-violet-100 ring-1 ring-violet-400/45'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                全新全身穿戴融合
              </button>
              <button
                type="button"
                disabled={!canSwapSlot}
                aria-pressed={composeMode === 'swap_slot'}
                onClick={() => setComposeMode('swap_slot')}
                title={
                  canSwapSlot
                    ? '保留当前穿戴成品的脸型/身体与其他装备，仅替换 1 个指定槽位'
                    : '先完成一次全身融合（或从已有角色点「去换装」进入）即可开启局部换件'
                }
                className={`cursor-pointer rounded-md py-1.5 font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
                  composeMode === 'swap_slot'
                    ? 'bg-cyan-500/20 text-cyan-100 ring-1 ring-cyan-400/45'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                局部单件替换（锁体）
              </button>
            </div>

            {/* 1. Pick Base Body */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-slate-300">① 选择标准体模 *</span>
                <button
                  type="button"
                  onClick={() => onStepChange('bodies')}
                  className="cursor-pointer text-[11px] text-violet-300 hover:underline"
                >
                  + 去制作新体模
                </button>
              </div>
              {bodies.length === 0 ? (
                <div className="rounded-lg border border-dashed border-slate-800 bg-[#0D111A] p-3 text-center text-xs text-slate-400">
                  暂无体模，请先在第 1 步生成或复用一个标准体模。
                </div>
              ) : (
                <div className="flex gap-2 overflow-x-auto pb-1">
                  {bodies.map((b) => {
                    const active = selectedBodyId === b.id
                    return (
                      <button
                        key={b.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setSelectedBodyId(b.id)}
                        className={`flex w-24 shrink-0 cursor-pointer flex-col items-center rounded-lg border p-1.5 transition-colors ${
                          active
                            ? 'border-violet-400 bg-violet-500/18 text-white'
                            : 'border-slate-800 bg-[#0D111A] text-slate-400 hover:border-slate-700'
                        }`}
                      >
                        <img
                          src={b.imageUrl}
                          alt={b.name}
                          className="h-16 w-16 rounded object-contain pixel-checker-sm"
                        />
                        <span className="mt-1 w-full truncate text-center text-[10px] font-medium">
                          {b.name}
                        </span>
                      </button>
                    )
                  })}
                </div>
              )}
            </div>

            {/* 2. Pick 4 Equipment Slots */}
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-slate-300">
                  {composeMode === 'swap_slot'
                    ? '② 选择要替换的 1 个目标槽位及新装备'
                    : '② 勾选要穿戴的装备部件（至少 1 件）'}
                </span>
                <button
                  type="button"
                  onClick={() => onStepChange('parts')}
                  className="cursor-pointer text-[11px] text-violet-300 hover:underline"
                >
                  + 去补充装备
                </button>
              </div>

              <div className="space-y-2">
                {MODULAR_PART_SLOT_OPTIONS.map((slotMeta) => {
                  const slotParts = parts.filter((p) => p.slot === slotMeta.id)
                  const chosenId = equippedPartIds[slotMeta.id] || ''
                  const chosenPart = slotParts.find((p) => p.id === chosenId) || null
                  const isSwapTarget = composeMode === 'swap_slot' && swapSlot === slotMeta.id
                  return (
                    <div
                      key={slotMeta.id}
                      className={`flex items-center gap-2.5 rounded-lg border p-2 transition-colors ${
                        isSwapTarget
                          ? 'border-cyan-400/70 bg-cyan-500/10'
                          : chosenPart
                            ? 'border-violet-500/35 bg-[#0D111A]'
                            : 'border-slate-800/80 bg-[#0D111A]'
                      }`}
                    >
                      {composeMode === 'swap_slot' && (
                        <input
                          type="radio"
                          name="swap-target-slot"
                          aria-label={`替换 ${slotMeta.label}`}
                          checked={swapSlot === slotMeta.id}
                          onChange={() => setSwapSlot(slotMeta.id)}
                          className="cursor-pointer accent-cyan-400"
                        />
                      )}
                      <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded border border-slate-800 pixel-checker-sm">
                        {chosenPart?.imageUrl ? (
                          <img
                            src={chosenPart.imageUrl}
                            alt={chosenPart.name}
                            className="h-full w-full object-contain p-0.5"
                          />
                        ) : (
                          <span className="text-[9px] text-slate-600">空</span>
                        )}
                      </div>
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-center justify-between gap-1">
                          <label
                            htmlFor={`slot-select-${slotMeta.id}`}
                            className="text-[11px] font-semibold text-slate-200"
                          >
                            {slotMeta.label}
                          </label>
                          {chosenId && (
                            <button
                              type="button"
                              aria-label={`清空 ${slotMeta.label}`}
                              onClick={() =>
                                setEquippedPartIds((prev) => {
                                  const next = { ...prev }
                                  delete next[slotMeta.id]
                                  return next
                                })
                              }
                              className="cursor-pointer text-slate-500 hover:text-rose-300"
                            >
                              <X className="h-3 w-3" aria-hidden="true" />
                            </button>
                          )}
                        </div>
                        <select
                          id={`slot-select-${slotMeta.id}`}
                          value={chosenId}
                          onChange={(e) => {
                            const val = e.target.value
                            setEquippedPartIds((prev) => {
                              const next = { ...prev }
                              if (val) next[slotMeta.id] = val
                              else delete next[slotMeta.id]
                              return next
                            })
                            if (composeMode === 'swap_slot' && val) setSwapSlot(slotMeta.id)
                          }}
                          className="w-full cursor-pointer rounded border border-slate-800 bg-[#111622] px-2 py-1 text-[11px] text-slate-200 outline-none focus-visible:border-violet-400"
                        >
                          <option value="">不穿戴（留空）</option>
                          {slotParts.map((sp) => (
                            <option key={sp.id} value={sp.id}>
                              {sp.name}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>

            {/* 3. Optional Face / Dressing Notes */}
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div className="space-y-1">
                <label htmlFor="mod-face-note" className="text-[11px] font-medium text-slate-300">
                  发型 / 表情微调（选填）
                </label>
                <input
                  id="mod-face-note"
                  type="text"
                  value={faceHairNote}
                  onChange={(e) => setFaceHairNote(e.target.value)}
                  placeholder="例：银白短发、沉着眼神"
                  className="w-full rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus-visible:border-violet-400"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="mod-dress-note" className="text-[11px] font-medium text-slate-300">
                  穿戴融合细节（选填）
                </label>
                <input
                  id="mod-dress-note"
                  type="text"
                  value={dressingNote}
                  onChange={(e) => setDressingNote(e.target.value)}
                  placeholder="例：披风扣在肩甲下方，长袍利落不过踝"
                  className="w-full rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus-visible:border-violet-400"
                />
              </div>
            </div>

            {/* Optional Hard Mask for Localized Slot Swap */}
            {composeMode === 'swap_slot' && (composeResult?.imageDataUrl || linkedProject?.masterUrl) && (
              <div className="space-y-2 rounded-lg border border-cyan-500/25 bg-[#0D111A] p-2.5">
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="font-medium text-cyan-200">
                    硬遮罩锁体换件（可选 · 未涂区域 100% 锁定原图）
                  </span>
                  <button
                    type="button"
                    aria-pressed={swapMaskOpen}
                    onClick={() => setSwapMaskOpen((v) => !v)}
                    className="cursor-pointer rounded border border-cyan-500/40 bg-cyan-500/12 px-2 py-0.5 text-[10px] font-semibold text-cyan-100 hover:bg-cyan-500/20"
                  >
                    {swapMaskOpen
                      ? swapMaskPayload?.hasDrawing
                        ? '已涂换件硬遮罩（点此收起）'
                        : '收起硬遮罩画板'
                      : '绘制换件硬遮罩'}
                  </button>
                </div>
                {swapMaskOpen && (
                  <CanvasMarkupMaskOverlay
                    imageUrl={composeResult?.imageDataUrl || linkedProject?.masterUrl || ''}
                    allowedModes={['mask']}
                    initialMode="mask"
                    pixelCrisp={isPixelStyle}
                    maxHeightClass="max-h-[240px]"
                    hintText="涂蓝要替换的部位（如手部武器或头盔），其余未涂区域将在服务端 100% 锁定原像素不变。"
                    onChange={setSwapMaskPayload}
                  />
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/80 pt-3">
              <div className="flex items-center gap-1.5 text-xs">
                <span className="text-[11px] text-slate-400">精度</span>
                {(['1K', '2K', '4K'] as GeminiImageSize[]).map((sz) => (
                  <button
                    key={sz}
                    type="button"
                    aria-pressed={imageSize === sz}
                    onClick={() => onImageSizeChange(sz)}
                    className={`cursor-pointer rounded border px-2 py-0.5 font-mono text-[11px] transition-colors ${
                      imageSize === sz
                        ? 'border-violet-400/70 bg-violet-500/20 text-violet-100'
                        : 'border-slate-800 bg-[#0D111A] text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {sz}
                  </button>
                ))}
              </div>
              <button
                type="button"
                disabled={
                  isBusy ||
                  demoMode ||
                  !selectedBody ||
                  equippedPartsList.length === 0 ||
                  (composeMode === 'swap_slot' && !equippedPartIds[swapSlot])
                }
                onClick={() => void handleTriggerCompose()}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-violet-500 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-violet-400 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {isBusy ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    <span>{busyLabel || 'AI 融合穿戴中…'}</span>
                  </>
                ) : (
                  <>
                    <Wand2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>
                      {composeMode === 'swap_slot'
                        ? `AI 局部替换「${getModularPartSlotMeta(swapSlot).shortLabel}」 (${unitCostLabel})`
                        : `AI 二次融合定妆 (${unitCostLabel})`}
                    </span>
                  </>
                )}
              </button>
            </div>
          </section>

          {/* Right: Live Recipe Strip, Fusion Preview, QA Report & Send to Character Workshop */}
          <section className="space-y-4 rounded-xl border border-slate-800/90 bg-[#111622] p-4 xl:col-span-7">
            {/* Recipe Visual Strip */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-[#0D111A] p-2.5">
              <div className="flex flex-wrap items-center gap-2">
                {selectedBody ? (
                  <div className="flex items-center gap-1.5 rounded border border-violet-500/35 bg-violet-500/10 px-2 py-1">
                    <img
                      src={selectedBody.imageUrl}
                      alt={selectedBody.name}
                      className="h-7 w-7 rounded object-contain pixel-checker-sm"
                    />
                    <span className="text-[11px] font-semibold text-violet-100">
                      {selectedBody.name}
                    </span>
                  </div>
                ) : (
                  <span className="text-xs text-slate-500">请先选择体模</span>
                )}
                {equippedPartsList.map((p) => (
                  <div
                    key={p.id}
                    className="flex items-center gap-1.5 rounded border border-slate-700/90 bg-[#111622] px-2 py-1"
                  >
                    <span className="text-[10px] text-slate-500">+</span>
                    <img
                      src={p.imageUrl}
                      alt={p.name}
                      className="h-7 w-7 rounded object-contain pixel-checker-sm"
                    />
                    <span className="text-[11px] font-medium text-slate-200">{p.name}</span>
                  </div>
                ))}
              </div>
              {equippedPartsList.length > 0 && (
                <button
                  type="button"
                  onClick={() => void handleBatchDownloadEquippedIcons()}
                  className="inline-flex cursor-pointer items-center gap-1 rounded border border-slate-700 bg-[#111622] px-2 py-1 text-[11px] text-slate-300 hover:border-cyan-400/50 hover:text-cyan-200"
                >
                  <Download className="h-3 w-3" aria-hidden="true" />
                  <span>下载全套装备图标 (128px)</span>
                </button>
              )}
            </div>

            {/* Fusion Result Preview Stage */}
            <div className="relative flex min-h-[340px] flex-col items-center justify-center rounded-lg border border-slate-800 p-4 pixel-checker-sm">
              {composeResult?.imageDataUrl ? (
                <>
                  <div className="absolute top-3 left-3 flex items-center gap-1.5">
                    {composeResult.composite && (
                      <span className="inline-flex items-center gap-1 rounded-md border border-emerald-400/40 bg-emerald-500/20 px-2 py-0.5 text-[10px] font-semibold text-emerald-100 backdrop-blur-xs">
                        <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                        <span>已自动落盘留档</span>
                      </span>
                    )}
                  </div>
                  <div className="absolute top-3 right-3 flex items-center gap-1.5">
                    <button
                      type="button"
                      aria-pressed={!compareWithBody}
                      onClick={() => setCompareWithBody(false)}
                      className={`cursor-pointer rounded-md px-2.5 py-1 text-[11px] font-semibold ${
                        !compareWithBody
                          ? 'bg-violet-500 text-white'
                          : 'bg-slate-950/85 text-slate-300 hover:text-white'
                      }`}
                    >
                      融合定妆成品
                    </button>
                    <button
                      type="button"
                      aria-pressed={compareWithBody}
                      onClick={() => setCompareWithBody(true)}
                      className={`cursor-pointer rounded-md px-2.5 py-1 text-[11px] font-semibold ${
                        compareWithBody
                          ? 'bg-cyan-500 text-slate-950'
                          : 'bg-slate-950/85 text-slate-300 hover:text-white'
                      }`}
                    >
                      并排对比原体模
                    </button>
                  </div>

                  {compareWithBody && selectedBody?.imageUrl ? (
                    <div className="flex items-end justify-center gap-8 pt-6">
                      <div className="flex flex-col items-center">
                        <img
                          src={selectedBody.imageUrl}
                          alt="原体模"
                          className="h-64 w-64 object-contain drop-shadow-[0_6px_10px_rgba(0,0,0,0.45)]"
                        />
                        <span className="mt-2 rounded bg-slate-950/85 px-2.5 py-0.5 text-[11px] text-slate-300">
                          原标准体模
                        </span>
                      </div>
                      <div className="flex flex-col items-center">
                        <img
                          src={composeResult.imageDataUrl}
                          alt="融合定妆成品"
                          className="h-64 w-64 object-contain drop-shadow-[0_6px_10px_rgba(0,0,0,0.45)]"
                        />
                        <span className="mt-2 rounded bg-violet-500/90 px-2.5 py-0.5 text-[11px] font-semibold text-white">
                          AI 二次融合定妆
                        </span>
                      </div>
                    </div>
                  ) : (
                    <img
                      src={composeResult.imageDataUrl}
                      alt="AI 二次融合定妆成品"
                      className="h-80 w-80 object-contain drop-shadow-[0_8px_14px_rgba(0,0,0,0.5)]"
                    />
                  )}
                </>
              ) : linkedProject?.masterUrl ? (
                <div className="flex flex-col items-center gap-2 text-center">
                  <img
                    src={linkedProject.masterUrl}
                    alt={linkedProject.name}
                    className="h-64 w-64 object-contain opacity-90"
                  />
                  <span className="rounded bg-slate-950/85 px-2.5 py-1 text-[11px] text-cyan-200">
                    已载入「{linkedProject.name}」当前定妆图 · 换选装备后点左侧融合即可更新
                  </span>
                </div>
              ) : (
                <div className="flex max-w-md flex-col items-center text-center">
                  <Layers className="h-10 w-10 text-slate-600" aria-hidden="true" />
                  <p className="mt-2 text-xs font-medium text-slate-200">
                    左侧选好体模 + 服饰/武器后，点击「AI 二次融合定妆」
                  </p>
                  <p className="mt-1 text-[11px] leading-relaxed text-slate-400">
                    Nano Banana 3 会自动完成衣物包裹、披风垂落、右手真实握持武器与接触阴影，生成可直接进入
                    8 向与动画管线的原生透明定妆图。
                  </p>
                </div>
              )}
            </div>

            {/* AI Fusion Vision Audit Banner */}
            {composeResult?.audit && (
              <div
                className={`space-y-2 rounded-lg border p-3 text-xs ${
                  composeResult.audit.passed
                    ? 'border-emerald-500/35 bg-emerald-500/8'
                    : 'border-amber-500/35 bg-amber-500/8'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 font-semibold text-white">
                    {composeResult.audit.passed ? (
                      <CheckCircle2 className="h-4 w-4 text-emerald-300" aria-hidden="true" />
                    ) : (
                      <ShieldCheck className="h-4 w-4 text-amber-300" aria-hidden="true" />
                    )}
                    <span>
                      AI 穿戴融合自动体检：{composeResult.audit.passed ? '通过' : '建议微调后重试'}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] tabular-nums">
                    <span className="rounded bg-slate-950/70 px-2 py-0.5 text-cyan-200">
                      比例锁定 {composeResult.audit.proportionLockScore}/100
                    </span>
                    <span className="rounded bg-slate-950/70 px-2 py-0.5 text-emerald-200">
                      融合自然 {composeResult.audit.fusionNaturalnessScore}/100
                    </span>
                    <span className="rounded bg-slate-950/70 px-2 py-0.5 text-violet-200">
                      部件还原 {composeResult.audit.partFidelityScore}/100
                    </span>
                  </div>
                </div>
                <p className="text-[11px] leading-relaxed text-slate-200">
                  {composeResult.audit.summary}
                </p>
                {composeResult.audit.missingParts.length > 0 && (
                  <p className="text-[11px] text-rose-300">
                    疑似漏画部件：{composeResult.audit.missingParts.join('、')}
                  </p>
                )}
              </div>
            )}

            {/* Seamless Handoff to Character Workshop (8-Dir & Animations) */}
            {composeResult && (
              <div className="flex flex-wrap items-end justify-between gap-3 rounded-lg border border-cyan-500/30 bg-cyan-500/8 p-3.5">
                <div className="min-w-[200px] flex-1 space-y-1">
                  <label htmlFor="mod-char-name" className="text-[11px] font-semibold text-cyan-100">
                    送入「角色」工坊的角色名称
                  </label>
                  <input
                    id="mod-char-name"
                    type="text"
                    value={composedCharName}
                    onChange={(e) => setComposedCharName(e.target.value)}
                    placeholder="例：翡翠游侠（女素体组合）"
                    className="w-full rounded-md border border-slate-700 bg-[#0D111A] px-2.5 py-1.5 text-xs text-white outline-none focus-visible:border-cyan-400"
                  />
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {linkedProject && (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleHandoffToCharacter('update_existing')}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-cyan-400/60 bg-[#0D111A] px-3 py-2 text-xs font-semibold text-cyan-100 transition-colors hover:bg-cyan-500/15"
                    >
                      <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>更新「{linkedProject.name}」定妆图</span>
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => void handleHandoffToCharacter('new')}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-cyan-400 px-4 py-2 text-xs font-bold text-slate-950 transition-colors hover:bg-cyan-300"
                  >
                    <span>保存为角色并进入 8 向与动画</span>
                    <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>
            )}

            {/* Persistent Fusion Lookbook Gallery (Auto-Saved on Disk) */}
            <div className="space-y-2.5 rounded-lg border border-slate-800/90 bg-[#0D111A] p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <BookMarked className="h-4 w-4 text-violet-300" aria-hidden="true" />
                  <h3 className="text-xs font-semibold text-white">
                    融合定妆留档画廊（自动落盘 · {visibleComposites.length}）
                  </h3>
                </div>
                <span className="text-[10px] text-slate-400">
                  每次 AI 融合均自动保存至本地 <code className="text-slate-300">modular/composites/</code>，切页或刷新永不丢失
                </span>
              </div>

              {visibleComposites.length === 0 ? (
                <div className="rounded-md border border-dashed border-slate-800 px-3 py-4 text-center text-[11px] text-slate-500">
                  暂无历史融合留档。完成一次「AI 二次融合定妆」后会自动出现在这里，随时可回看、对比、下载或继续局部换件。
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                  {visibleComposites.map((comp) => {
                    const isViewing = activeCompositeId === comp.id
                    const linkedProj = comp.linkedProjectId
                      ? savedProjects.find((p) => p.id === comp.linkedProjectId)
                      : null
                    return (
                      <div
                        key={comp.id}
                        className={`flex flex-col rounded-lg border bg-[#111622] p-2 transition-colors ${
                          isViewing
                            ? 'border-violet-400/75 ring-1 ring-violet-400/30'
                            : 'border-slate-800 hover:border-slate-700'
                        }`}
                      >
                        <button
                          type="button"
                          aria-label={`查看融合留档 ${comp.name}`}
                          onClick={() => handleInspectComposite(comp)}
                          className="relative flex aspect-square w-full cursor-pointer items-center justify-center overflow-hidden rounded border border-slate-800/80 pixel-checker-sm"
                        >
                          {comp.imageUrl && (
                            <img
                              src={comp.imageUrl}
                              alt={comp.name}
                              className={`h-full w-full object-contain p-1 ${
                                isPixelStyle ? 'pixel-crisp' : ''
                              }`}
                            />
                          )}
                          {comp.audit && (
                            <span
                              className={`absolute top-1 left-1 rounded px-1.5 py-0.5 font-mono text-[9px] font-bold ${
                                comp.audit.passed
                                  ? 'bg-emerald-500/85 text-slate-950'
                                  : 'bg-amber-500/85 text-slate-950'
                              }`}
                            >
                              {comp.audit.fusionNaturalnessScore}分
                            </span>
                          )}
                          {linkedProj && (
                            <span className="absolute right-1 bottom-1 rounded bg-cyan-500/90 px-1.5 py-0.5 text-[9px] font-bold text-slate-950">
                              已入角色库
                            </span>
                          )}
                        </button>

                        <div className="mt-1.5 flex items-center justify-between gap-1">
                          {editingKey === `composite:${comp.id}` ? (
                            <div className="flex min-w-0 flex-1 items-center gap-1">
                              <input
                                type="text"
                                autoFocus
                                value={editingName}
                                onChange={(e) => setEditingName(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter')
                                    void handleCommitInlineRename('composite', comp.id)
                                  if (e.key === 'Escape') setEditingKey(null)
                                }}
                                className="w-full rounded border border-violet-400/70 bg-slate-950 px-1 py-0.5 text-[10px] text-white outline-none"
                              />
                              <button
                                type="button"
                                aria-label="保存融合名称"
                                onClick={() => void handleCommitInlineRename('composite', comp.id)}
                                className="cursor-pointer rounded bg-violet-500 p-0.5 text-white"
                              >
                                <Check className="h-2.5 w-2.5" aria-hidden="true" />
                              </button>
                            </div>
                          ) : (
                            <span className="truncate text-[11px] font-semibold text-slate-100">
                              {comp.name}
                            </span>
                          )}
                          <div className="flex shrink-0 items-center gap-0.5">
                            <button
                              type="button"
                              aria-label={`重命名融合留档 ${comp.name}`}
                              title="重命名"
                              onClick={() => {
                                setEditingKey(`composite:${comp.id}`)
                                setEditingName(comp.name)
                              }}
                              className="cursor-pointer rounded p-0.5 text-slate-500 hover:bg-slate-800 hover:text-slate-200"
                            >
                              <Pencil className="h-2.5 w-2.5" aria-hidden="true" />
                            </button>
                            {confirmDeleteId === `composite:${comp.id}` ? (
                              <button
                                type="button"
                                aria-label={`确认删除融合留档 ${comp.name}`}
                                onClick={() => {
                                  setConfirmDeleteId(null)
                                  if (activeCompositeId === comp.id) {
                                    setActiveCompositeId(null)
                                    setComposeResult(null)
                                  }
                                  void onDeleteComposite(comp.id)
                                }}
                                onBlur={() => setConfirmDeleteId(null)}
                                className="cursor-pointer rounded bg-rose-500 px-1 py-0.5 text-[9px] font-semibold text-white"
                              >
                                删?
                              </button>
                            ) : (
                              <button
                                type="button"
                                aria-label={`删除融合留档 ${comp.name}`}
                                title="删除留档（点击一次确认）"
                                onClick={() => setConfirmDeleteId(`composite:${comp.id}`)}
                                className="cursor-pointer rounded p-0.5 text-slate-500 hover:text-rose-300"
                              >
                                <Trash2 className="h-3 w-3" aria-hidden="true" />
                              </button>
                            )}
                          </div>
                        </div>

                        <div className="mt-1.5 flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => handleInspectComposite(comp, { loadRecipe: true, swapMode: true })}
                            className="flex-1 cursor-pointer rounded border border-slate-700 bg-[#0D111A] py-0.5 text-[10px] font-medium text-slate-300 hover:border-cyan-400/50 hover:text-cyan-200"
                          >
                            载入局部换件
                          </button>
                          {comp.imageUrl && (
                            <button
                              type="button"
                              aria-label={`下载融合定妆 ${comp.name}`}
                              title="下载透明原图"
                              onClick={() =>
                                void downloadEquipmentIconPng({
                                  imageUrl: comp.imageUrl!,
                                  filename: `${comp.id}.png`,
                                  size: 1024,
                                  rarity: 'none',
                                  pixelCrisp: isPixelStyle,
                                })
                              }
                              className="cursor-pointer rounded border border-slate-700 bg-[#0D111A] px-1.5 py-0.5 text-slate-400 hover:border-cyan-400/50 hover:text-cyan-200"
                            >
                              <Download className="h-3 w-3" aria-hidden="true" />
                            </button>
                          )}
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          </section>
        </div>
      )}
    </div>
  )
}
