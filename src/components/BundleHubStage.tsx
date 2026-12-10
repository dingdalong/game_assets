import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  Archive,
  ArrowUpRight,
  Check,
  CheckCircle2,
  Download,
  ExternalLink,
  FolderSync,
  GitBranch,
  History,
  Layers,
  Loader2,
  PackageCheck,
  Pencil,
  RefreshCw,
  RotateCcw,
  Ruler,
  ScanSearch,
  ShieldAlert,
  Shirt,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Undo2,
  Wand2,
} from 'lucide-react'
import {
  PlayableCharacterCanvas,
  type PlayableSceneBackdrop,
} from '@/components/PlayableCharacterCanvas'
import { NineSliceBox } from '@/components/UiWorkshopStage'
import {
  buildColorGradeCubeLutText,
  buildCssFilterFromGrade,
  buildGodot4ColorGradeShader,
  buildUnityUrpGradingJson,
  getColorGradePresetConfig,
} from '@/lib/colorGrading'
import {
  buildGodot4PaperDollTscn,
  buildSpineCompatibleRigJson,
  PAPER_DOLL_SLOT_META,
  PAPER_DOLL_SLOT_ORDER,
  type PaperDollExportPartRef,
} from '@/lib/paperDollRig'
import {
  buildFullGameBundleFiles,
  exportFullGameBundleZipBlob,
  type FullGameBundleSelection,
} from '@/lib/bundleExport'
import type { PlayableCharacterRuntime } from '@/lib/characterRuntime'
import type { BundleStep, StudioModule } from '@/components/HeaderBar'
import {
  COLOR_GRADE_PRESETS,
  computeCanonicalBodyPx,
  DEFAULT_COLOR_GRADE_CONFIG,
  DEFAULT_PAPER_DOLL_SOCKETS,
  estimateUpscaleUnitUsd,
  resolveWorldMetrics,
  type AssetLineageRef,
  type AssetManageAction,
  type AssetManageResult,
  type AssetUpscaleResult,
  type AssetUpscaleTargetSize,
  type BundleAssetInventoryItem,
  type BundleInventoryResponse,
  type ColorGradeConfig,
  type ColorGradePresetId,
  type CrossAssetStyleAudit,
  type ModularBaseBody,
  type ModularCompositeRecord,
  type ModularEquipmentPart,
  type PaperDollRigConfig,
  type PaperDollSlotId,
  type PropIconAsset,
  type SavedProjectSummary,
  type SceneProject,
  type SceneProjectSummary,
  type StylePack,
  type StylePackSummary,
  type SyncExportConfig,
  type SyncExportFilePayload,
  type UiAsset,
  type UpscalableAssetKind,
} from '@shared/types'

export interface BundleHubStageProps {
  activeStep: BundleStep
  onStepChange: (step: BundleStep) => void
  stylePacks: StylePackSummary[]
  activeStylePack: StylePack | null
  globalStylePackId: string
  inventory: BundleInventoryResponse | null
  inventoryLoading: boolean
  onRefreshInventory: () => Promise<unknown>
  bundleAudit: CrossAssetStyleAudit | null
  onRunBundleAudit: () => Promise<CrossAssetStyleAudit | null>
  upscalingKey: string | null
  onUpscaleAsset: (params: {
    assetKind: UpscalableAssetKind
    assetId: string
    parentId?: string
    assetName: string
    targetSize: AssetUpscaleTargetSize
  }) => Promise<AssetUpscaleResult | null>
  onManageAsset: (params: {
    action: AssetManageAction
    assetKind?: UpscalableAssetKind
    assetId?: string
    parentId?: string
    name?: string
    stylePackId?: string | null
    force?: boolean
  }) => Promise<AssetManageResult | null>
  colorGrade: ColorGradeConfig
  onColorGradeChange: (next: ColorGradeConfig) => void
  paperDollRig: PaperDollRigConfig
  onPaperDollRigChange: (next: PaperDollRigConfig) => void
  savedProjects: SavedProjectSummary[]
  modularBodies: ModularBaseBody[]
  modularParts: ModularEquipmentPart[]
  modularComposites: ModularCompositeRecord[]
  scenes: SceneProjectSummary[]
  activeScene: SceneProject
  onSelectScene: (id: string) => void
  propAssets: PropIconAsset[]
  uiAssets: UiAsset[]
  activeCharacterRuntime: PlayableCharacterRuntime
  activeCharacterPreviewUrl?: string | null
  syncExportConfig: SyncExportConfig
  onSyncExportFullBundle: (files: SyncExportFilePayload[], subfolderSlug: string) => Promise<void>
  onJumpToAsset: (module: StudioModule, assetId?: string) => void
  demoMode: boolean
  busy: boolean
  busyLabel: string
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function downloadText(text: string, filename: string, mime = 'text/plain;charset=utf-8') {
  downloadBlob(new Blob([text], { type: mime }), filename)
}

function formatResolutionBadge(w: number, h: number): string {
  if (!w || !h) return '未知尺寸'
  const maxDim = Math.max(w, h)
  const tier = maxDim >= 6000 ? '8K' : maxDim >= 3600 ? '4K' : maxDim >= 1800 ? '2K' : '1K'
  return `${w}×${h} · ${tier}`
}

export function BundleHubStage({
  activeStep,
  onStepChange,
  stylePacks,
  activeStylePack,
  globalStylePackId,
  inventory,
  inventoryLoading,
  onRefreshInventory,
  bundleAudit,
  onRunBundleAudit,
  upscalingKey,
  onUpscaleAsset,
  onManageAsset,
  colorGrade,
  onColorGradeChange,
  paperDollRig,
  onPaperDollRigChange,
  savedProjects,
  modularBodies,
  modularParts,
  modularComposites,
  scenes,
  activeScene,
  onSelectScene,
  propAssets,
  uiAssets,
  activeCharacterRuntime,
  activeCharacterPreviewUrl,
  syncExportConfig,
  onSyncExportFullBundle,
  onJumpToAsset,
  demoMode,
  busy,
  busyLabel,
}: BundleHubStageProps) {
  // Step 1: Inventory filter & Unified Asset Manager inline controls
  const [inventoryModuleFilter, setInventoryModuleFilter] = useState<
    'all' | 'character' | 'modular' | 'scene' | 'prop' | 'ui'
  >('all')
  const [editingAssetKey, setEditingAssetKey] = useState<string | null>(null)
  const [editingAssetName, setEditingAssetName] = useState('')
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null)
  const [blockedDeleteMap, setBlockedDeleteMap] = useState<
    Record<string, { message: string; refs: AssetLineageRef[] }>
  >({})
  const [managingKey, setManagingKey] = useState<string | null>(null)

  // Step 2: Sub-mode (`lut_stage` vs `paper_doll`)
  const [gradeSubMode, setGradeSubMode] = useState<'lut_stage' | 'paper_doll'>('lut_stage')
  const [splitPct, setSplitPct] = useState(50)
  const [enableSplitCompare, setEnableSplitCompare] = useState(true)
  const [showHudDialog, setShowHudDialog] = useState(true)
  const [heroHp, setHeroHp] = useState(82)
  const [heroHpTrail, setHeroHpTrail] = useState(82)

  // Step 2B: Paper-Doll rig local editor
  const [selectedSocket, setSelectedSocket] = useState<PaperDollSlotId>('weapon_main')
  const [breatheAnim, setBreatheAnim] = useState(true)
  const [breathePhase, setBreathePhase] = useState(0)

  // Step 3: Full-Game Bundle Export config
  const [selection, setSelection] = useState<FullGameBundleSelection>({
    includeCharacters: true,
    includeModularRig: true,
    includeScenes: true,
    includeProps: true,
    includeUi: true,
    includeColorGrading: true,
    bakeColorGradeIntoPngs: false,
    targetEngine: 'all',
  })
  const [exportBusy, setExportBusy] = useState(false)
  const [exportProgress, setExportProgress] = useState('')

  const hpTrailTimerRef = useRef<number | null>(null)
  const handleHitDamage = () => {
    setHeroHp((prev) => {
      const next = Math.max(12, prev - 22)
      if (hpTrailTimerRef.current) window.clearTimeout(hpTrailTimerRef.current)
      hpTrailTimerRef.current = window.setTimeout(() => setHeroHpTrail(next), 420)
      return next
    })
  }
  const handleHealFull = () => {
    if (hpTrailTimerRef.current) window.clearTimeout(hpTrailTimerRef.current)
    setHeroHp(100)
    setHeroHpTrail(100)
  }

  // Gentle 60fps idle breathing phase ONLY when Paper-Doll tab is visible & animated
  useEffect(() => {
    if (activeStep !== 'grade' || gradeSubMode !== 'paper_doll' || !breatheAnim) return
    let raf = 0
    const start = performance.now()
    const tick = (now: number) => {
      setBreathePhase(((now - start) / 1000) * 2.6)
      raf = window.requestAnimationFrame(tick)
    }
    raf = window.requestAnimationFrame(tick)
    return () => window.cancelAnimationFrame(raf)
  }, [activeStep, gradeSubMode, breatheAnim])

  // Filtered assets matching the active Global StylePack
  const matchedStylePackMeta = useMemo(
    () => (globalStylePackId ? stylePacks.find((s) => s.id === globalStylePackId) || null : null),
    [globalStylePackId, stylePacks]
  )

  const filteredCharacters = useMemo(
    () =>
      globalStylePackId
        ? savedProjects.filter((p) => p.stylePackId === globalStylePackId)
        : savedProjects,
    [savedProjects, globalStylePackId]
  )
  const filteredBodies = useMemo(
    () =>
      globalStylePackId
        ? modularBodies.filter((b) => b.stylePackId === globalStylePackId)
        : modularBodies,
    [modularBodies, globalStylePackId]
  )
  const filteredParts = useMemo(
    () =>
      globalStylePackId
        ? modularParts.filter((p) => p.stylePackId === globalStylePackId)
        : modularParts,
    [modularParts, globalStylePackId]
  )
  const filteredComposites = useMemo(
    () =>
      globalStylePackId
        ? modularComposites.filter((c) => c.stylePackId === globalStylePackId)
        : modularComposites,
    [modularComposites, globalStylePackId]
  )
  const filteredProps = useMemo(
    () =>
      globalStylePackId
        ? propAssets.filter((p) => p.stylePackId === globalStylePackId)
        : propAssets,
    [propAssets, globalStylePackId]
  )
  const filteredUi = useMemo(
    () =>
      globalStylePackId ? uiAssets.filter((u) => u.stylePackId === globalStylePackId) : uiAssets,
    [uiAssets, globalStylePackId]
  )

  const visibleInventoryItems = useMemo(() => {
    const list = inventory?.items || []
    if (inventoryModuleFilter === 'all') return list
    return list.filter((i) => i.module === inventoryModuleFilter)
  }, [inventory, inventoryModuleFilter])

  // Primary UI HUD pieces for Step 2 Live Vertical Slice
  const hudPanel = useMemo(
    () => filteredUi.find((u) => u.category === 'panel') || uiAssets.find((u) => u.category === 'panel') || null,
    [filteredUi, uiAssets]
  )
  const hudButton = useMemo(
    () => filteredUi.find((u) => u.category === 'button') || uiAssets.find((u) => u.category === 'button') || null,
    [filteredUi, uiAssets]
  )
  const hudBar = useMemo(
    () => filteredUi.find((u) => u.category === 'bar_frame') || uiAssets.find((u) => u.category === 'bar_frame') || null,
    [filteredUi, uiAssets]
  )
  const hudSlot = useMemo(
    () => filteredUi.find((u) => u.category === 'slot_frame') || uiAssets.find((u) => u.category === 'slot_frame') || null,
    [filteredUi, uiAssets]
  )

  const hotbarIcons = useMemo(() => {
    const icons: Array<{ id: string; name: string; imageUrl: string }> = []
    for (const p of filteredProps) {
      if (p.category !== 'world_prop' && p.imageUrl) {
        icons.push({ id: p.id, name: p.name, imageUrl: p.imageUrl })
      }
    }
    for (const part of filteredParts) {
      if (part.imageUrl) {
        icons.push({ id: part.id, name: part.name, imageUrl: part.imageUrl })
      }
    }
    return icons.slice(0, 6)
  }, [filteredProps, filteredParts])

  // LUT CSS Filters & Playable Scene Backdrop
  const lutCssFilter = useMemo(() => buildCssFilterFromGrade(colorGrade), [colorGrade])
  const hudBackdrop: PlayableSceneBackdrop = useMemo(() => {
    if (activeScene.layers.length > 0) {
      return {
        kind: 'scene_layers',
        layers: activeScene.layers,
        isPixelStyle: activeStylePack?.fusion.artRoute === 'pixel',
      }
    }
    if (activeScene.masterUrl) {
      return {
        kind: 'master_image',
        imageUrl: activeScene.masterUrl,
        isPixelStyle: activeStylePack?.fusion.artRoute === 'pixel',
      }
    }
    if (activeScene.tileUrl) {
      return {
        kind: 'tile',
        tileUrl: activeScene.tileUrl,
        isPixelStyle: activeStylePack?.fusion.artRoute === 'pixel',
      }
    }
    return { kind: 'scene_layers', layers: [], isPixelStyle: false }
  }, [activeScene.layers, activeScene.masterUrl, activeScene.tileUrl, activeStylePack?.fusion.artRoute])

  const applyPreset = (presetId: Exclude<ColorGradePresetId, 'custom'>) => {
    onColorGradeChange(getColorGradePresetConfig(presetId))
  }

  const updateGradeField = <K extends keyof ColorGradeConfig>(
    key: K,
    val: ColorGradeConfig[K]
  ) => {
    onColorGradeChange({
      ...colorGrade,
      enabled: key === 'enabled' ? Boolean(val) : true,
      presetId: key === 'enabled' ? colorGrade.presetId : 'custom',
      [key]: val,
    })
  }

  // Paper-Doll active body & sorted equipment layers
  const activePaperBody = useMemo(
    () =>
      modularBodies.find((b) => b.id === paperDollRig.baseBodyId) ||
      filteredBodies[0] ||
      modularBodies[0] ||
      null,
    [modularBodies, filteredBodies, paperDollRig.baseBodyId]
  )

  const paperDollLayers = useMemo(() => {
    const layers: Array<{
      slotId: PaperDollSlotId
      part: ModularEquipmentPart
      transform: PaperDollRigConfig['sockets'][PaperDollSlotId]
    }> = []
    for (const slotId of PAPER_DOLL_SLOT_ORDER) {
      const partId = paperDollRig.equippedPartIds[slotId]
      if (!partId) continue
      const part = modularParts.find((p) => p.id === partId)
      if (!part || !part.imageUrl) continue
      layers.push({
        slotId,
        part,
        transform: paperDollRig.sockets[slotId] || DEFAULT_PAPER_DOLL_SOCKETS[slotId],
      })
    }
    return layers.sort((a, b) => a.transform.zIndex - b.transform.zIndex)
  }, [paperDollRig, modularParts])

  const updateSocketTransform = (
    slotId: PaperDollSlotId,
    patch: Partial<PaperDollRigConfig['sockets'][PaperDollSlotId]>
  ) => {
    onPaperDollRigChange({
      ...paperDollRig,
      sockets: {
        ...paperDollRig.sockets,
        [slotId]: {
          ...(paperDollRig.sockets[slotId] || DEFAULT_PAPER_DOLL_SOCKETS[slotId]),
          ...patch,
        },
      },
    })
  }

  const handleEquipPaperPart = (slotId: PaperDollSlotId, partId: string | null) => {
    const nextEquipped = { ...paperDollRig.equippedPartIds }
    if (!partId) delete nextEquipped[slotId]
    else nextEquipped[slotId] = partId
    onPaperDollRigChange({
      ...paperDollRig,
      equippedPartIds: nextEquipped,
    })
  }

  // Full-Game Bundle Export Runner
  const prepareBundlePayload = useCallback(async () => {
    const scenesToExport: SceneProject[] = activeScene.id ? [activeScene] : []
    return buildFullGameBundleFiles({
      selection,
      stylePack: activeStylePack,
      colorGrade,
      characters: filteredCharacters,
      modularBodies: filteredBodies,
      modularParts: filteredParts,
      modularComposites: filteredComposites,
      paperDollRig,
      scenes: scenesToExport,
      props: filteredProps,
      uiAssets: filteredUi,
      onProgress: setExportProgress,
    })
  }, [
    selection,
    activeStylePack,
    colorGrade,
    filteredCharacters,
    filteredBodies,
    filteredParts,
    filteredComposites,
    paperDollRig,
    activeScene,
    filteredProps,
    filteredUi,
  ])

  const handleDownloadFullBundleZip = async () => {
    setExportBusy(true)
    setExportProgress('正在收集跨工坊全品类资产…')
    try {
      const { files } = await prepareBundlePayload()
      setExportProgress(`正在压缩 ${files.length} 个文件为完整工程 ZIP…`)
      const blob = await exportFullGameBundleZipBlob(files)
      const slug = (matchedStylePackMeta?.name || 'pixelforge_game')
        .replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]+/g, '_')
        .slice(0, 32)
      downloadBlob(blob, `${slug}_full_game_bundle.zip`)
    } finally {
      setExportBusy(false)
      setExportProgress('')
    }
  }

  const handleSyncBundleToLocalEngine = async () => {
    setExportBusy(true)
    setExportProgress('正在组装全品类资产包准备写入本地工程…')
    try {
      const { files } = await prepareBundlePayload()
      const slug = (matchedStylePackMeta?.name || 'pixelforge_game_bundle')
        .replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]+/g, '_')
        .slice(0, 32)
      await onSyncExportFullBundle(files, slug)
    } finally {
      setExportBusy(false)
      setExportProgress('')
    }
  }

  const renderPlayableLutStage = () => {
    const showGradedOverlay = colorGrade.enabled
    const overlayLeftPct = enableSplitCompare ? splitPct : 0
    return (
      <div className="relative w-full overflow-hidden rounded-xl border border-slate-800 bg-slate-950 select-none">
        {/* Live 60fps Shared Playable Character + Scene Parallax Canvas */}
        <PlayableCharacterCanvas
          runtime={activeCharacterRuntime}
          backdrop={hudBackdrop}
          active={activeStep === 'grade' && gradeSubMode === 'lut_stage'}
        />

        {/* Real Generated HUD Overlay anchored tightly over the 16:9 canvas below PlayableCharacterCanvas toolbar */}
        <div className="pointer-events-none absolute inset-x-0 top-[46px] bottom-0 z-10 flex flex-col justify-between p-3">
          {/* Top-Left Hero Status HUD */}
          <div className="flex items-start justify-between">
            <div className="flex items-center gap-2.5 rounded-xl bg-slate-950/60 px-2.5 py-1.5 backdrop-blur-[2px]">
              <div className="relative h-12 w-12 shrink-0">
                {hudSlot?.imageUrl ? (
                  <NineSliceBox
                    imageUrl={hudSlot.imageUrl}
                    margins={hudSlot.sliceMargins}
                    width={48}
                    height={48}
                  />
                ) : (
                  <div className="h-full w-full rounded-lg border border-slate-600/80 bg-slate-900" />
                )}
                {activeCharacterPreviewUrl && (
                  <img
                    src={activeCharacterPreviewUrl}
                    alt={activeCharacterRuntime.name}
                    className="absolute inset-1.5 h-[calc(100%-12px)] w-[calc(100%-12px)] object-contain"
                  />
                )}
              </div>
              <div className="flex flex-col gap-1">
                <div className="text-[11px] font-bold tracking-wide text-slate-100 drop-shadow">
                  {activeCharacterRuntime.name} · Lv.24
                </div>
                <div className="relative h-5 w-48">
                  <div className="absolute inset-x-3 inset-y-1.5 overflow-hidden rounded-sm bg-slate-950/90">
                    <div
                      className="absolute inset-y-0 left-0 bg-amber-100/85 transition-[width] duration-500"
                      style={{ width: `${heroHpTrail}%` }}
                    />
                    <div
                      className="absolute inset-y-0 left-0 bg-gradient-to-r from-rose-600 to-rose-400 transition-[width] duration-150"
                      style={{ width: `${heroHp}%` }}
                    />
                  </div>
                  {hudBar?.imageUrl && (
                    <NineSliceBox
                      imageUrl={hudBar.imageUrl}
                      margins={hudBar.sliceMargins}
                      width={192}
                      height={20}
                      className="absolute inset-0"
                    />
                  )}
                  <span className="absolute inset-0 flex items-center justify-center font-mono text-[9px] font-bold text-white drop-shadow">
                    HP {heroHp}%
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Bottom HUD Stack: Optional NPC Dialog + 6-Slot Action Bar */}
          <div className="flex flex-col items-center gap-2">
            {showHudDialog && (
              <div className="relative h-[82px] w-full max-w-[540px]">
                {hudPanel?.imageUrl ? (
                  <NineSliceBox
                    imageUrl={hudPanel.imageUrl}
                    margins={hudPanel.sliceMargins}
                    width={540}
                    height={82}
                    className="h-full w-full"
                  />
                ) : (
                  <div className="h-full w-full rounded-xl border border-slate-600/80 bg-slate-950/85" />
                )}
                <div className="absolute inset-0 flex items-center justify-between gap-3 px-6 py-2.5">
                  <div className="min-w-0">
                    <div className="text-[11px] font-bold text-amber-200">
                      {activeCharacterRuntime.name}
                    </div>
                    <p className="truncate text-[11px] text-slate-100/95">
                      「全品类美术已通过 LUT 统一调色合体，可一键导出 Godot 4 / Unity 整包！」
                    </p>
                  </div>
                  <div className="relative h-9 w-28 shrink-0">
                    {hudButton?.imageUrl ? (
                      <NineSliceBox
                        imageUrl={hudButton.imageUrl}
                        margins={hudButton.sliceMargins}
                        width={112}
                        height={36}
                      />
                    ) : (
                      <div className="h-full w-full rounded border border-cyan-400/50 bg-cyan-900/80" />
                    )}
                    <span className="absolute inset-0 flex items-center justify-center text-[11px] font-bold text-white drop-shadow">
                      继续探索
                    </span>
                  </div>
                </div>
              </div>
            )}

            <div className="flex items-center gap-1.5 rounded-xl bg-slate-950/60 px-2.5 py-1.5 backdrop-blur-[2px]">
              {Array.from({ length: 6 }, (_, idx) => {
                const icon = hotbarIcons[idx]
                return (
                  <div key={idx} className="relative h-10 w-10">
                    {hudSlot?.imageUrl ? (
                      <NineSliceBox
                        imageUrl={hudSlot.imageUrl}
                        margins={hudSlot.sliceMargins}
                        width={40}
                        height={40}
                      />
                    ) : (
                      <div className="h-full w-full rounded border border-slate-700 bg-slate-900/90" />
                    )}
                    {icon && (
                      <img
                        src={icon.imageUrl}
                        alt={icon.name}
                        className="absolute inset-1.5 h-[calc(100%-12px)] w-[calc(100%-12px)] object-contain"
                      />
                    )}
                    <span className="absolute left-1 top-0.5 font-mono text-[8px] font-bold text-slate-300/90 drop-shadow">
                      {idx + 1}
                    </span>
                  </div>
                )
              })}
            </div>
          </div>
        </div>

        {/* Live GPU-Accelerated LUT Grading Overlay (Full Stage OR Right Split-Wipe Half!) */}
        {showGradedOverlay && (
          <div
            className="pointer-events-none absolute top-[46px] right-0 bottom-0 z-20 overflow-hidden"
            style={{
              left: `${overlayLeftPct}%`,
              backdropFilter: lutCssFilter !== 'none' ? lutCssFilter : undefined,
              WebkitBackdropFilter: lutCssFilter !== 'none' ? lutCssFilter : undefined,
            }}
          >
            {colorGrade.shadowTintStrength > 0 && (
              <div
                className="absolute inset-0 mix-blend-soft-light"
                style={{
                  background: `linear-gradient(to top, ${colorGrade.shadowTintHex}, transparent 68%)`,
                  opacity: Math.min(0.42, (colorGrade.shadowTintStrength / 100) * 0.45),
                }}
              />
            )}
            {colorGrade.highlightTintStrength > 0 && (
              <div
                className="absolute inset-0 mix-blend-screen"
                style={{
                  background: `radial-gradient(circle at 50% 22%, ${colorGrade.highlightTintHex}, transparent 72%)`,
                  opacity: Math.min(0.24, (colorGrade.highlightTintStrength / 100) * 0.25),
                }}
              />
            )}
            {colorGrade.vignette > 0 && (
              <div
                className="absolute inset-0"
                style={{
                  background: `radial-gradient(circle at 50% 50%, transparent 48%, rgba(4, 7, 14, ${(
                    (colorGrade.vignette / 100) *
                    0.72
                  ).toFixed(2)}) 100%)`,
                }}
              />
            )}
          </div>
        )}

        {/* Split-Wipe Divider Bar */}
        {showGradedOverlay && enableSplitCompare && (
          <div
            className="pointer-events-none absolute top-[46px] bottom-0 z-30 w-0.5 bg-amber-300 shadow-[0_0_10px_rgba(251,191,36,0.9)]"
            style={{ left: `${splitPct}%` }}
          >
            <span className="absolute -left-14 top-2.5 rounded bg-slate-950/90 px-1.5 py-0.5 text-[10px] font-bold text-slate-200">
              原片
            </span>
            <span className="absolute left-2 top-2.5 whitespace-nowrap rounded bg-amber-400 px-1.5 py-0.5 text-[10px] font-bold text-slate-950">
              LUT 调色后
            </span>
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="space-y-5">
      {/* =====================================================================
          STEP 1: Cross-Asset Holistic Audit & Nano Banana 3 Native 2K/4K Upscaler
         ===================================================================== */}
      {activeStep === 'audit' && (
        <>
          {/* Production Readiness Radar across all 5 creative categories */}
          <section className="rounded-2xl border border-slate-800/90 bg-[#0F141F] p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="flex items-center gap-2 text-base font-bold text-white">
                  <PackageCheck className="h-4 w-4 text-teal-300" aria-hidden="true" />
                  <span>
                    全项目资产全景总控
                    {matchedStylePackMeta ? ` · ${matchedStylePackMeta.name}` : ' · 全部本地资产'}
                  </span>
                  <span className="rounded-full border border-teal-500/35 bg-teal-500/12 px-2 py-0.5 text-[10px] font-medium text-teal-200">
                    {matchedStylePackMeta ? '按画风包独立保存配置' : '全局混合配置'}
                  </span>
                </h2>
                <p className="mt-0.5 text-xs text-slate-400">
                  全局盘点 5 大工坊全部 10 类真实资产（含体模融合留档、场景物件、道具变体），支持跨模块血缘追踪、版本撤回、改名、换画风包、安全删除与原生 2K/4K 无损超分。
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void onRefreshInventory()}
                  disabled={inventoryLoading}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:border-slate-600 hover:bg-slate-800 disabled:opacity-50"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${inventoryLoading ? 'animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                  <span>刷新资产盘点</span>
                </button>
                <button
                  type="button"
                  onClick={() => onStepChange('grade')}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-teal-500/40 bg-teal-500/15 px-3 py-1.5 text-xs font-semibold text-teal-200 transition-colors hover:bg-teal-500/25"
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>下一步：调色 LUT 与换装试玩 →</span>
                </button>
              </div>
            </div>

            {/* Orphan Empty Character Drafts Cleanup Banner */}
            {(inventory?.orphanProjects?.length ?? 0) > 0 && (
              <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/35 bg-amber-500/10 px-4 py-2.5 text-xs">
                <div className="flex items-start gap-2">
                  <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" aria-hidden="true" />
                  <div>
                    <div className="font-semibold text-amber-100">
                      发现 {inventory!.orphanProjects.length} 个未生成定妆图的空壳角色草稿
                    </div>
                    <div className="mt-0.5 text-[11px] text-amber-200/80">
                      {inventory!.orphanProjects.map((o) => `${o.name} (${o.id})`).join('、')}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={managingKey === 'cleanup_orphans'}
                  onClick={async () => {
                    setManagingKey('cleanup_orphans')
                    try {
                      await onManageAsset({ action: 'cleanup_orphans' })
                    } finally {
                      setManagingKey(null)
                    }
                  }}
                  className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg bg-amber-400 px-3 py-1.5 text-xs font-bold text-slate-950 transition-colors hover:bg-amber-300 disabled:opacity-50"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>一键清理空壳草稿</span>
                </button>
              </div>
            )}

            <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
              {(
                [
                  {
                    mod: 'character' as const,
                    label: '角色工坊',
                    count: inventory?.counts.character ?? filteredCharacters.length,
                    accent: 'text-cyan-300 border-cyan-500/30 bg-cyan-500/8',
                  },
                  {
                    mod: 'modular' as const,
                    label: '体模与装备',
                    count: inventory?.counts.modular ?? filteredBodies.length + filteredParts.length,
                    accent: 'text-violet-300 border-violet-500/30 bg-violet-500/8',
                  },
                  {
                    mod: 'scene' as const,
                    label: '场景工坊',
                    count: inventory?.counts.scene ?? scenes.length,
                    accent: 'text-emerald-300 border-emerald-500/30 bg-emerald-500/8',
                  },
                  {
                    mod: 'prop' as const,
                    label: '道具与图标',
                    count: inventory?.counts.prop ?? filteredProps.length,
                    accent: 'text-rose-300 border-rose-500/30 bg-rose-500/8',
                  },
                  {
                    mod: 'ui' as const,
                    label: 'UI 组件',
                    count: inventory?.counts.ui ?? filteredUi.length,
                    accent: 'text-sky-300 border-sky-500/30 bg-sky-500/8',
                  },
                ] as const
              ).map((card) => (
                <button
                  key={card.mod}
                  type="button"
                  onClick={() => onJumpToAsset(card.mod)}
                  className={`group flex cursor-pointer items-center justify-between rounded-xl border px-3.5 py-3 text-left transition-colors hover:brightness-110 ${card.accent}`}
                >
                  <div>
                    <div className="text-[11px] font-medium text-slate-300">{card.label}</div>
                    <div className="mt-0.5 font-mono text-xl font-bold tabular-nums">
                      {card.count}
                    </div>
                  </div>
                  <ArrowUpRight className="h-4 w-4 opacity-60 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:opacity-100" />
                </button>
              ))}
            </div>
          </section>

          {/* Gemini 4 Cross-Asset Holistic Art-Director Audit */}
          <section className="rounded-2xl border border-slate-800/90 bg-[#0F141F] p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="flex items-center gap-2 text-sm font-bold text-white">
                  <ScanSearch className="h-4 w-4 text-amber-300" aria-hidden="true" />
                  <span>Gemini 4 跨品类画风与对比度全景巡检</span>
                </h3>
                <p className="mt-0.5 text-xs text-slate-400">
                  服务端将 5 大品类真实产物拼合为同屏巡检样板，由 Gemini 4 Vision 统一检查「角色与装备是否同频、场景是否退让不抢主体、道具/UI 是否同世界观」并推荐最佳引擎 LUT。
                </p>
              </div>
              <button
                type="button"
                disabled={busy || demoMode || (inventory?.counts.total ?? 0) === 0}
                onClick={() => void onRunBundleAudit()}
                className="inline-flex cursor-pointer items-center gap-2 rounded-xl bg-gradient-to-r from-amber-500 to-teal-500 px-4 py-2 text-xs font-bold text-slate-950 shadow-lg shadow-teal-500/15 transition-opacity hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-45"
              >
                {busy && busyLabel.includes('巡检') ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>启动全品类画风巡检 (~$0.002)</span>
              </button>
            </div>

            {bundleAudit ? (
              <div className="mt-4 grid gap-4 lg:grid-cols-12">
                {/* Left: Scores + Summary + Recommended LUT */}
                <div className="space-y-3 lg:col-span-7">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-bold ${
                        bundleAudit.verdict === 'pass'
                          ? 'bg-emerald-500/20 text-emerald-200 ring-1 ring-emerald-400/40'
                          : bundleAudit.verdict === 'warn'
                            ? 'bg-amber-500/20 text-amber-200 ring-1 ring-amber-400/40'
                            : 'bg-rose-500/20 text-rose-200 ring-1 ring-rose-400/40'
                      }`}
                    >
                      {bundleAudit.verdict === 'pass' ? (
                        <CheckCircle2 className="h-3.5 w-3.5" />
                      ) : (
                        <AlertTriangle className="h-3.5 w-3.5" />
                      )}
                      综合统一分 {bundleAudit.overallScore} / 100
                    </span>
                    <span className="text-[11px] text-slate-400">
                      已巡检 {bundleAudit.assetCount} 件资产 ·{' '}
                      {new Date(bundleAudit.auditedAt).toLocaleTimeString('zh-CN', {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </span>
                  </div>

                  <p className="rounded-xl border border-slate-800 bg-slate-950/65 px-3.5 py-2.5 text-xs leading-relaxed text-slate-200">
                    {bundleAudit.summary}
                  </p>

                  {/* 5 Dimension Bars */}
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                    {[
                      { label: '角色统一', val: bundleAudit.characterCohesion },
                      { label: '场景退让', val: bundleAudit.sceneRecession },
                      { label: '道具谐调', val: bundleAudit.propHarmony },
                      { label: 'UI 融入', val: bundleAudit.uiIntegration },
                      { label: '色盘统一', val: bundleAudit.paletteUnity },
                    ].map((metric) => (
                      <div
                        key={metric.label}
                        className="rounded-lg border border-slate-800 bg-slate-950/60 px-2.5 py-2"
                      >
                        <div className="text-[10px] text-slate-400">{metric.label}</div>
                        <div className="mt-0.5 font-mono text-sm font-bold text-teal-200 tabular-nums">
                          {metric.val}
                        </div>
                        <div className="mt-1 h-1 overflow-hidden rounded-full bg-slate-800">
                          <div
                            className={`h-full rounded-full ${
                              metric.val >= 85
                                ? 'bg-emerald-400'
                                : metric.val >= 72
                                  ? 'bg-amber-400'
                                  : 'bg-rose-400'
                            }`}
                            style={{ width: `${metric.val}%` }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* AI Recommended LUT Action Card */}
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-teal-500/35 bg-teal-500/8 px-3.5 py-2.5">
                    <div className="min-w-0">
                      <div className="text-[11px] font-bold text-teal-200">
                        AI 推荐统一调色 LUT：
                        {COLOR_GRADE_PRESETS.find((p) => p.id === bundleAudit.recommendedPresetId)
                          ?.label || bundleAudit.recommendedPresetId}
                      </div>
                      <div className="mt-0.5 text-[11px] text-slate-300">
                        {bundleAudit.recommendedReason}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        applyPreset(bundleAudit.recommendedPresetId)
                        onStepChange('grade')
                      }}
                      className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg bg-teal-400 px-3 py-1.5 text-xs font-bold text-slate-950 transition-colors hover:bg-teal-300"
                    >
                      <Wand2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>一键应用并预览 LUT →</span>
                    </button>
                  </div>

                  {/* Flagged Issues with Direct Workshop Jumps */}
                  {bundleAudit.issues.length > 0 && (
                    <div className="space-y-2">
                      <div className="text-[11px] font-semibold text-slate-300">
                        巡检建议定位（点击直达对应工坊修复）：
                      </div>
                      {bundleAudit.issues.map((issue, idx) => (
                        <div
                          key={`${issue.assetId}-${idx}`}
                          className="flex items-start justify-between gap-3 rounded-xl border border-slate-800 bg-slate-950/75 px-3 py-2.5"
                        >
                          <div className="min-w-0 text-xs">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                                  issue.severity === 'high'
                                    ? 'bg-rose-500/20 text-rose-200'
                                    : issue.severity === 'medium'
                                      ? 'bg-amber-500/20 text-amber-200'
                                      : 'bg-slate-700 text-slate-200'
                                }`}
                              >
                                {issue.severity === 'high'
                                  ? '优先修复'
                                  : issue.severity === 'medium'
                                    ? '建议调整'
                                    : '微调抛光'}
                              </span>
                              <span className="font-semibold text-slate-100">
                                {issue.assetName}
                              </span>
                            </div>
                            <p className="mt-1 text-[11px] text-slate-300">{issue.problem}</p>
                            <p className="mt-0.5 text-[11px] text-teal-300/90">
                              建议：{issue.fixAction}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => onJumpToAsset(issue.module, issue.assetId)}
                            className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:border-teal-400/50 hover:text-teal-200"
                          >
                            <span>直达工坊</span>
                            <ExternalLink className="h-3 w-3" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Right: Contact Sheet Visual Proof */}
                <div className="lg:col-span-5">
                  <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-3">
                    <div className="mb-2 flex items-center justify-between text-[11px] text-slate-400">
                      <span>跨品类同屏巡检拼板（中立灰底）</span>
                      <span className="font-mono">{bundleAudit.assetCount} 项样本</span>
                    </div>
                    {bundleAudit.contactSheetDataUrl || bundleAudit.contactSheetUrl ? (
                      <img
                        src={bundleAudit.contactSheetDataUrl || bundleAudit.contactSheetUrl}
                        alt="全品类跨资产巡检拼板"
                        className="w-full rounded-lg border border-slate-800 object-contain"
                      />
                    ) : (
                      <div className="flex h-48 items-center justify-center rounded-lg border border-dashed border-slate-800 text-xs text-slate-500">
                        本次巡检报告已从本地存档恢复；重新点击「启动全品类画风巡检」可刷新最新拼板预览。
                      </div>
                    )}
                  </div>
                </div>
              </div>
            ) : (
              <div className="mt-4 rounded-xl border border-dashed border-slate-800 bg-slate-950/40 px-4 py-6 text-center text-xs text-slate-400">
                点击右上角「启动全品类画风巡检」，AI 将自动把当前项目下的角色、装备、场景、道具图标与 UI 组件拼到同一张中立灰底板上进行美术总监级统一体检。
              </div>
            )}
          </section>

          {/* Cross-Category Asset Matrix + Nano Banana 3 Native 2K/4K Direct Upscaler */}
          <section className="rounded-2xl border border-slate-800/90 bg-[#0F141F] p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="flex items-center gap-2 text-sm font-bold text-white">
                  <Sparkles className="h-4 w-4 text-cyan-300" aria-hidden="true" />
                  <span>全工坊统一资产管理器 · 血缘追踪 · 版本撤回 & 超分（2K / 4K / 8K / 像素整数倍）</span>
                </h3>
                <p className="mt-0.5 text-xs text-slate-400">
                  所有资产改名、切换画风包、版本撤回、安全删除与超分统一收敛于此；高清 2D 支持 Nano Banana 3 原生 2K/4K/8K 超分，像素画资产自动锁为本地 2×/4× 无损最近邻放大（$0）防止糊化。
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1 rounded-lg border border-slate-800 bg-slate-950 p-1">
                {(
                  [
                    { id: 'all', label: '全部' },
                    { id: 'character', label: '角色' },
                    { id: 'modular', label: '体模装备' },
                    { id: 'scene', label: '场景' },
                    { id: 'prop', label: '道具图标' },
                    { id: 'ui', label: 'UI' },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setInventoryModuleFilter(tab.id)}
                    className={`cursor-pointer rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                      inventoryModuleFilter === tab.id
                        ? 'bg-teal-500/20 text-teal-200 ring-1 ring-teal-400/40'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>

            {visibleInventoryItems.length === 0 ? (
              <div className="mt-4 rounded-xl border border-dashed border-slate-800 py-8 text-center text-xs text-slate-500">
                当前筛选分类下暂无本地持久化 PNG 资产。
              </div>
            ) : (
              <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                {visibleInventoryItems.map((item: BundleAssetInventoryItem) => {
                  const key = item.parentId
                    ? `${item.kind}:${item.parentId}:${item.id}`
                    : `${item.kind}:${item.id}`
                  const isUpscalingThis = upscalingKey === key
                  const isManagingThis = managingKey === key
                  const maxDim = Math.max(item.width, item.height)
                  const already2K = maxDim >= 1800
                  const already4K = maxDim >= 3600
                  const already8K = maxDim >= 6000
                  const canPixel2x = maxDim > 0 && maxDim * 2 <= 8192
                  const canPixel4x = maxDim > 0 && maxDim * 4 <= 8192
                  const nonStyleParents = (item.lineage?.parents || []).filter(
                    (p) => p.kind !== 'style_pack'
                  )
                  const childRefs = item.lineage?.children || []
                  const blockedState = blockedDeleteMap[key]
                  const canRename = item.kind !== 'prop_variant'
                  const canRebindStyle =
                    item.kind !== 'scene_prop' && item.kind !== 'prop_variant'

                  const handleAttemptDelete = async (force = false) => {
                    setManagingKey(key)
                    try {
                      const res = await onManageAsset({
                        action: 'delete',
                        assetKind: item.kind,
                        assetId: item.id,
                        parentId: item.parentId,
                        force,
                      })
                      if (res && !res.ok && res.blockedByReferences) {
                        setBlockedDeleteMap((prev) => ({
                          ...prev,
                          [key]: { message: res.message, refs: res.blockedByReferences! },
                        }))
                        setConfirmDeleteKey(null)
                      } else {
                        setBlockedDeleteMap((prev) => {
                          const next = { ...prev }
                          delete next[key]
                          return next
                        })
                        setConfirmDeleteKey(null)
                      }
                    } finally {
                      setManagingKey(null)
                    }
                  }

                  return (
                    <div
                      key={key}
                      className="flex flex-col justify-between rounded-xl border border-slate-800 bg-slate-950/75 p-3 transition-colors hover:border-slate-700"
                    >
                      <div>
                        <div className="relative flex h-36 items-center justify-center overflow-hidden rounded-lg border border-slate-800/90 bg-[repeating-conic-gradient(#1a2030_0%_25%,#121723_0%_50%)] bg-[length:16px_16px]">
                          <img
                            src={item.imageUrl}
                            alt={item.name}
                            loading="lazy"
                            className="max-h-full max-w-full object-contain p-1.5"
                          />
                          <span className="absolute left-1.5 top-1.5 rounded bg-slate-950/85 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-cyan-200">
                            {formatResolutionBadge(item.width, item.height)}
                          </span>
                          <div className="absolute right-1.5 top-1.5 flex items-center gap-1">
                            {(item.historyCount ?? 0) > 0 && (
                              <span
                                title={`可撤回 ${item.historyCount} 个历史快照版本`}
                                className="inline-flex items-center gap-0.5 rounded bg-amber-500/25 px-1.5 py-0.5 font-mono text-[9px] font-bold text-amber-200"
                              >
                                <History className="h-2.5 w-2.5" aria-hidden="true" />
                                {item.historyCount}
                              </span>
                            )}
                            {item.hasSvg && (
                              <span className="rounded bg-sky-500/25 px-1.5 py-0.5 text-[10px] font-bold text-sky-200">
                                SVG
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="mt-2.5 flex items-start justify-between gap-1.5">
                          <div className="min-w-0 flex-1">
                            {editingAssetKey === key ? (
                              <div className="flex items-center gap-1">
                                <input
                                  type="text"
                                  autoFocus
                                  value={editingAssetName}
                                  onChange={(e) => setEditingAssetName(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter' && editingAssetName.trim()) {
                                      const nextName = editingAssetName.trim()
                                      setEditingAssetKey(null)
                                      setManagingKey(key)
                                      void onManageAsset({
                                        action: 'rename',
                                        assetKind: item.kind,
                                        assetId: item.id,
                                        parentId: item.parentId,
                                        name: nextName,
                                      }).finally(() => setManagingKey(null))
                                    }
                                    if (e.key === 'Escape') setEditingAssetKey(null)
                                  }}
                                  className="w-full rounded border border-teal-400/70 bg-slate-950 px-1.5 py-0.5 text-xs text-white outline-none"
                                />
                                <button
                                  type="button"
                                  aria-label="保存资产名称"
                                  onClick={() => {
                                    const nextName = editingAssetName.trim()
                                    setEditingAssetKey(null)
                                    if (!nextName) return
                                    setManagingKey(key)
                                    void onManageAsset({
                                      action: 'rename',
                                      assetKind: item.kind,
                                      assetId: item.id,
                                      parentId: item.parentId,
                                      name: nextName,
                                    }).finally(() => setManagingKey(null))
                                  }}
                                  className="cursor-pointer rounded bg-teal-500 p-1 text-slate-950 hover:bg-teal-400"
                                >
                                  <Check className="h-3 w-3" aria-hidden="true" />
                                </button>
                              </div>
                            ) : (
                              <div className="truncate text-xs font-semibold text-slate-100">
                                {item.name}
                              </div>
                            )}
                            <div className="mt-0.5 flex flex-wrap items-center gap-1 text-[10px] text-slate-400">
                              <span>{item.categoryLabel}</span>
                              <span>·</span>
                              <span>{item.hasAlphaBorder ? '透明 RGBA' : '不透明画面'}</span>
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-0.5">
                            {canRename && (
                              <button
                                type="button"
                                aria-label={`重命名资产 ${item.name}`}
                                title="重命名"
                                onClick={() => {
                                  setEditingAssetKey(key)
                                  setEditingAssetName(
                                    item.kind === 'scene_master' || item.kind === 'scene_tile'
                                      ? item.name.replace(/\s*·\s*(主场景|无缝地砖)$/, '')
                                      : item.name
                                  )
                                }}
                                className="cursor-pointer rounded p-1 text-slate-500 hover:bg-slate-800 hover:text-slate-100"
                              >
                                <Pencil className="h-3 w-3" aria-hidden="true" />
                              </button>
                            )}
                            <button
                              type="button"
                              aria-label={`直达工坊 ${item.name}`}
                              title="直达该资产所在工坊"
                              onClick={() => onJumpToAsset(item.module, item.parentId || item.id)}
                              className="cursor-pointer rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-teal-200"
                            >
                              <ExternalLink className="h-3 w-3" aria-hidden="true" />
                            </button>
                          </div>
                        </div>

                        {/* Cross-Module Lineage Badges */}
                        {(nonStyleParents.length > 0 || childRefs.length > 0) && (
                          <div className="mt-2 space-y-1 rounded-lg border border-slate-800/80 bg-[#0B0F18] px-2 py-1.5 text-[10px]">
                            {nonStyleParents.length > 0 && (
                              <div className="flex items-start gap-1 text-slate-400">
                                <GitBranch className="mt-0.5 h-3 w-3 shrink-0 text-cyan-400/80" aria-hidden="true" />
                                <span className="leading-snug">
                                  源自：
                                  {nonStyleParents
                                    .map((p) => `${p.name}`)
                                    .slice(0, 3)
                                    .join(' / ')}
                                  {nonStyleParents.length > 3 ? ` 等 ${nonStyleParents.length} 项` : ''}
                                </span>
                              </div>
                            )}
                            {childRefs.length > 0 && (
                              <div className="flex items-start gap-1 text-amber-200/90">
                                <ShieldAlert className="mt-0.5 h-3 w-3 shrink-0 text-amber-300" aria-hidden="true" />
                                <span className="leading-snug">
                                  被 {childRefs.length} 项引用：
                                  {childRefs
                                    .map((c) => c.name)
                                    .slice(0, 2)
                                    .join('、')}
                                  {childRefs.length > 2 ? '…' : ''}
                                </span>
                              </div>
                            )}
                          </div>
                        )}

                        {/* Safe-Delete Reference Guard Warning Panel */}
                        {blockedState && (
                          <div className="mt-2 space-y-1.5 rounded-lg border border-rose-500/45 bg-rose-500/12 p-2 text-[10px]">
                            <div className="font-semibold text-rose-200">
                              安全拦截：正被以下 {blockedState.refs.length} 项下游产物引用
                            </div>
                            <ul className="space-y-0.5 text-rose-100/90">
                              {blockedState.refs.slice(0, 4).map((r) => (
                                <li key={`${r.kind}:${r.id}`} className="truncate">
                                  • [{r.relationLabel}] {r.name}
                                </li>
                              ))}
                            </ul>
                            <div className="flex items-center gap-1.5 pt-1">
                              <button
                                type="button"
                                onClick={() =>
                                  setBlockedDeleteMap((prev) => {
                                    const next = { ...prev }
                                    delete next[key]
                                    return next
                                  })
                                }
                                className="flex-1 cursor-pointer rounded border border-slate-700 bg-slate-900 py-1 font-medium text-slate-200 hover:bg-slate-800"
                              >
                                取消保护
                              </button>
                              <button
                                type="button"
                                disabled={isManagingThis}
                                onClick={() => void handleAttemptDelete(true)}
                                className="flex-1 cursor-pointer rounded bg-rose-500 py-1 font-bold text-white hover:bg-rose-400"
                              >
                                仍然强制删除
                              </button>
                            </div>
                          </div>
                        )}
                      </div>

                      <div className="mt-2.5 space-y-1.5 border-t border-slate-800/80 pt-2">
                        {/* Unified Management Row: Rebind Style + Rollback Snapshot + Safe Delete */}
                        <div className="flex items-center gap-1.5">
                          {canRebindStyle && (
                            <select
                              aria-label={`修改 ${item.name} 归属画风包`}
                              value={item.stylePackId || ''}
                              disabled={isManagingThis || busy}
                              onChange={(e) => {
                                const nextPackId = e.target.value || null
                                setManagingKey(key)
                                void onManageAsset({
                                  action: 'rebind_style',
                                  assetKind: item.kind,
                                  assetId: item.id,
                                  parentId: item.parentId,
                                  stylePackId: nextPackId,
                                }).finally(() => setManagingKey(null))
                              }}
                              className="min-w-0 flex-1 cursor-pointer truncate rounded border border-slate-800 bg-slate-900 px-1.5 py-1 text-[10px] text-slate-300 outline-none focus-visible:border-teal-400"
                            >
                              <option value="">未绑定画风</option>
                              {stylePacks.map((sp) => (
                                <option key={sp.id} value={sp.id}>
                                  {sp.name}
                                </option>
                              ))}
                            </select>
                          )}

                          {(item.historyCount ?? 0) > 0 && (
                            <button
                              type="button"
                              aria-label={`撤回上一版 ${item.name}`}
                              title={`一键撤回到上一版历史快照（共 ${item.historyCount} 版）`}
                              disabled={isManagingThis || busy}
                              onClick={() => {
                                setManagingKey(key)
                                void onManageAsset({
                                  action: 'restore_latest_snapshot',
                                  assetKind: item.kind,
                                  assetId: item.id,
                                  parentId: item.parentId,
                                }).finally(() => setManagingKey(null))
                              }}
                              className="inline-flex shrink-0 cursor-pointer items-center gap-0.5 rounded border border-amber-500/40 bg-amber-500/12 px-1.5 py-1 text-[10px] font-semibold text-amber-200 hover:bg-amber-500/22 disabled:opacity-45"
                            >
                              <Undo2 className="h-3 w-3" aria-hidden="true" />
                              <span>撤回</span>
                            </button>
                          )}

                          {confirmDeleteKey === key ? (
                            <button
                              type="button"
                              aria-label={`确认删除资产 ${item.name}`}
                              disabled={isManagingThis}
                              onClick={() => void handleAttemptDelete(false)}
                              onBlur={() => setConfirmDeleteKey(null)}
                              className="shrink-0 cursor-pointer rounded bg-rose-500 px-2 py-1 text-[10px] font-bold text-white hover:bg-rose-400"
                            >
                              确认删?
                            </button>
                          ) : (
                            <button
                              type="button"
                              aria-label={`删除资产 ${item.name}`}
                              title={
                                childRefs.length > 0
                                  ? `安全删除（正被 ${childRefs.length} 项下游资产引用，点击触发安全检查）`
                                  : '删除该资产（点击一次确认）'
                              }
                              disabled={isManagingThis || busy}
                              onClick={() => {
                                if (childRefs.length > 0) {
                                  void handleAttemptDelete(false)
                                } else {
                                  setConfirmDeleteKey(key)
                                }
                              }}
                              className="shrink-0 cursor-pointer rounded border border-slate-800 bg-slate-900 p-1 text-slate-400 hover:border-rose-500/45 hover:bg-rose-500/15 hover:text-rose-300 disabled:opacity-45"
                            >
                              <Trash2 className="h-3 w-3" aria-hidden="true" />
                            </button>
                          )}
                        </div>

                        {/* Upscale Row: Pixel Nearest-Neighbor ($0) vs HD-2D Native 2K / 4K / 8K */}
                        {item.isPixelStyle ? (
                          <div className="space-y-1">
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={busy || !canPixel2x}
                                title="像素画保护：本地最近邻整数倍放大，100% 保留硬边缘像素格 ($0)"
                                onClick={() =>
                                  void onUpscaleAsset({
                                    assetKind: item.kind,
                                    assetId: item.id,
                                    parentId: item.parentId,
                                    assetName: item.name,
                                    targetSize: 'pixel_2x',
                                  })
                                }
                                className="flex flex-1 cursor-pointer items-center justify-center gap-1 rounded-lg border border-emerald-500/35 bg-emerald-500/12 px-2 py-1.5 text-[11px] font-semibold text-emerald-200 transition-colors hover:bg-emerald-500/22 disabled:cursor-not-allowed disabled:opacity-40"
                              >
                                {isUpscalingThis ? (
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                ) : (
                                  <Sparkles className="h-3 w-3" />
                                )}
                                <span>{canPixel2x ? '像素 2× 无损 ($0)' : '已超 8K 上限'}</span>
                              </button>
                              <button
                                type="button"
                                disabled={busy || !canPixel4x}
                                title="像素画保护：本地最近邻 4× 整数倍放大，零 AI 糊化 ($0)"
                                onClick={() =>
                                  void onUpscaleAsset({
                                    assetKind: item.kind,
                                    assetId: item.id,
                                    parentId: item.parentId,
                                    assetName: item.name,
                                    targetSize: 'pixel_4x',
                                  })
                                }
                                className="flex flex-1 cursor-pointer items-center justify-center gap-1 rounded-lg border border-teal-500/35 bg-teal-500/12 px-2 py-1.5 text-[11px] font-semibold text-teal-200 transition-colors hover:bg-teal-500/22 disabled:cursor-not-allowed disabled:opacity-40"
                              >
                                <span>{canPixel4x ? '像素 4× 无损 ($0)' : '4× 超限'}</span>
                              </button>
                            </div>
                          </div>
                        ) : (
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              disabled={busy || demoMode || already2K}
                              onClick={() =>
                                void onUpscaleAsset({
                                  assetKind: item.kind,
                                  assetId: item.id,
                                  parentId: item.parentId,
                                  assetName: item.name,
                                  targetSize: '2K',
                                })
                              }
                              className="flex flex-1 cursor-pointer items-center justify-center gap-1 rounded-lg border border-cyan-500/35 bg-cyan-500/12 px-1.5 py-1.5 text-[10px] font-semibold text-cyan-200 transition-colors hover:bg-cyan-500/22 disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              {isUpscalingThis ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <Sparkles className="h-3 w-3" />
                              )}
                              <span>
                                {already2K
                                  ? '2K+'
                                  : `2K (~$${estimateUpscaleUnitUsd('2K').toFixed(2)})`}
                              </span>
                            </button>
                            <button
                              type="button"
                              disabled={busy || demoMode || already4K}
                              onClick={() =>
                                void onUpscaleAsset({
                                  assetKind: item.kind,
                                  assetId: item.id,
                                  parentId: item.parentId,
                                  assetName: item.name,
                                  targetSize: '4K',
                                })
                              }
                              className="flex flex-1 cursor-pointer items-center justify-center gap-1 rounded-lg border border-violet-500/35 bg-violet-500/12 px-1.5 py-1.5 text-[10px] font-semibold text-violet-200 transition-colors hover:bg-violet-500/22 disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              <span>
                                {already4K
                                  ? '4K+'
                                  : `4K (~$${estimateUpscaleUnitUsd('4K').toFixed(2)})`}
                              </span>
                            </button>
                            <button
                              type="button"
                              disabled={busy || demoMode || already8K || maxDim < 1200}
                              title={
                                maxDim < 1200
                                  ? '8K 原生超分单次最大 4×，请先超分至 2K 或 4K（长边 ≥ 1200px）后再升级 8K'
                                  : 'Nano Banana 3 原生 8K 印刷/宣传级超分（后台轮询，约 30-120 秒）'
                              }
                              onClick={() =>
                                void onUpscaleAsset({
                                  assetKind: item.kind,
                                  assetId: item.id,
                                  parentId: item.parentId,
                                  assetName: item.name,
                                  targetSize: '8K',
                                })
                              }
                              className="flex flex-1 cursor-pointer items-center justify-center gap-1 rounded-lg border border-amber-500/35 bg-amber-500/12 px-1.5 py-1.5 text-[10px] font-semibold text-amber-200 transition-colors hover:bg-amber-500/22 disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              <span>
                                {already8K
                                  ? '已 8K'
                                  : maxDim < 1200
                                    ? '8K (需≥2K)'
                                    : `8K (~$${estimateUpscaleUnitUsd('8K').toFixed(2)})`}
                              </span>
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </section>
        </>
      )}

      {/* =====================================================================
          STEP 2: Unified Color Grading LUT Studio + 2D Modular Paper-Doll Rig
         ===================================================================== */}
      {activeStep === 'grade' && (
        <section className="space-y-4">
          {/* Sub-mode switcher */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800/90 bg-[#0F141F] px-5 py-3.5">
            <div className="flex items-center gap-1.5 rounded-xl border border-slate-800 bg-slate-950 p-1">
              <button
                type="button"
                onClick={() => setGradeSubMode('lut_stage')}
                className={`flex cursor-pointer items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition-colors ${
                  gradeSubMode === 'lut_stage'
                    ? 'bg-teal-500/20 text-teal-100 ring-1 ring-teal-400/45'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                <span>引擎级统一调色 LUT & 全工坊实景合体</span>
              </button>
              <button
                type="button"
                onClick={() => setGradeSubMode('paper_doll')}
                className={`flex cursor-pointer items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition-colors ${
                  gradeSubMode === 'paper_doll'
                    ? 'bg-violet-500/20 text-violet-100 ring-1 ring-violet-400/45'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Shirt className="h-3.5 w-3.5" aria-hidden="true" />
                <span>2D 模块化换装挂点骨架（实时换装 · $0）</span>
              </button>
            </div>
            <button
              type="button"
              onClick={() => onStepChange('export')}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-teal-500/40 bg-teal-500/15 px-3.5 py-1.5 text-xs font-semibold text-teal-200 hover:bg-teal-500/25"
            >
              <PackageCheck className="h-3.5 w-3.5" aria-hidden="true" />
              <span>下一步：全品类整包交付 →</span>
            </button>
          </div>

          {gradeSubMode === 'lut_stage' && (
            <div className="grid gap-4 lg:grid-cols-12">
              {/* Left: Full-Game Live Vertical Slice with Before/After Split-Screen Wipe */}
              <div className="space-y-3 lg:col-span-8">
                <div className="rounded-2xl border border-slate-800/90 bg-[#0F141F] p-4">
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      {scenes.length > 0 && (
                        <select
                          aria-label="切换预览场景"
                          value={activeScene.id}
                          onChange={(e) => onSelectScene(e.target.value)}
                          className="cursor-pointer rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-200 outline-none focus-visible:border-teal-400"
                        >
                          {scenes.map((s) => (
                            <option key={s.id} value={s.id}>
                              场景：{s.name}
                            </option>
                          ))}
                        </select>
                      )}
                      <button
                        type="button"
                        onClick={handleHitDamage}
                        className="cursor-pointer rounded-lg border border-rose-500/35 bg-rose-500/12 px-2.5 py-1 text-[11px] font-semibold text-rose-200 hover:bg-rose-500/20"
                      >
                        受击掉血 (-22%)
                      </button>
                      <button
                        type="button"
                        onClick={handleHealFull}
                        className="cursor-pointer rounded-lg border border-emerald-500/35 bg-emerald-500/12 px-2.5 py-1 text-[11px] font-semibold text-emerald-200 hover:bg-emerald-500/20"
                      >
                        喝药回满
                      </button>
                      <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-300">
                        <input
                          type="checkbox"
                          checked={showHudDialog}
                          onChange={(e) => setShowHudDialog(e.target.checked)}
                          className="accent-teal-400"
                        />
                        <span>NPC 对话框</span>
                      </label>
                    </div>
                    <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] font-medium text-amber-200">
                      <input
                        type="checkbox"
                        checked={enableSplitCompare}
                        onChange={(e) => setEnableSplitCompare(e.target.checked)}
                        className="accent-amber-400"
                      />
                      <span>原片 / 调色分屏对比</span>
                    </label>
                  </div>

                  {/* Interactive 16:9 Stage with Live Split-Screen LUT Wipe */}
                  {renderPlayableLutStage()}

                  {enableSplitCompare && colorGrade.enabled && (
                    <div className="mt-3 flex items-center gap-3">
                      <span className="text-[11px] text-slate-400">分屏滑块</span>
                      <input
                        type="range"
                        aria-label="原片与调色分屏对比位置"
                        min={5}
                        max={95}
                        value={splitPct}
                        onChange={(e) => setSplitPct(Number(e.target.value))}
                        className="flex-1 accent-amber-400"
                      />
                      <span className="w-10 text-right font-mono text-[11px] text-amber-200 tabular-nums">
                        {splitPct}%
                      </span>
                    </div>
                  )}
                  <p className="mt-2 text-[11px] text-slate-400">
                    提示：点击画布可用 <kbd className="rounded bg-slate-800 px-1 font-mono">WASD</kbd> / 方向键自由 8 向跑动、<kbd className="rounded bg-slate-800 px-1 font-mono">J</kbd> 挥击，实时感受调色后角色、场景与 UI 的层次分离度。
                  </p>
                </div>
              </div>

              {/* Right: Color Grading LUT Controls & Engine Exports */}
              <div className="space-y-3 lg:col-span-4">
                <div className="rounded-2xl border border-slate-800/90 bg-[#0F141F] p-4">
                  <div className="flex items-center justify-between">
                    <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-bold text-white">
                      <input
                        type="checkbox"
                        checked={colorGrade.enabled}
                        onChange={(e) => updateGradeField('enabled', e.target.checked)}
                        className="h-4 w-4 accent-teal-400"
                      />
                      <span>启用全局引擎 LUT 调色</span>
                    </label>
                    <button
                      type="button"
                      onClick={() => onColorGradeChange({ ...DEFAULT_COLOR_GRADE_CONFIG })}
                      className="inline-flex cursor-pointer items-center gap-1 text-[11px] text-slate-400 hover:text-slate-200"
                    >
                      <RotateCcw className="h-3 w-3" />
                      <span>复位</span>
                    </button>
                  </div>

                  {/* 6 Commercial Game LUT Presets */}
                  <div className="mt-3 grid grid-cols-2 gap-1.5">
                    {COLOR_GRADE_PRESETS.map((preset) => {
                      const active = colorGrade.presetId === preset.id
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() => applyPreset(preset.id)}
                          className={`cursor-pointer rounded-lg border px-2.5 py-2 text-left transition-colors ${
                            active
                              ? 'border-teal-400/70 bg-teal-500/15 text-teal-100'
                              : 'border-slate-800 bg-slate-950/70 text-slate-300 hover:border-slate-700'
                          }`}
                        >
                          <div className="text-[11px] font-bold">{preset.label}</div>
                          <div className="mt-0.5 line-clamp-2 text-[10px] leading-snug text-slate-400">
                            {preset.desc}
                          </div>
                        </button>
                      )
                    })}
                  </div>

                  {/* Precision Sliders */}
                  <div className="mt-4 space-y-2.5 border-t border-slate-800/80 pt-3">
                    {(
                      [
                        { key: 'temperature', label: '色温（冷蓝 ↔ 暖阳）', min: -100, max: 100 },
                        { key: 'tint', label: '色调（青绿 ↔ 品红）', min: -100, max: 100 },
                        { key: 'saturation', label: '饱和度', min: -100, max: 100 },
                        { key: 'contrast', label: '对比度', min: -100, max: 100 },
                        { key: 'exposure', label: '曝光增益', min: -50, max: 50 },
                        { key: 'sceneRecession', label: '场景退让柔化（突出角色/UI）', min: 0, max: 100 },
                        { key: 'vignette', label: '边缘影院暗角', min: 0, max: 100 },
                      ] as const
                    ).map((s) => (
                      <div key={s.key} className="space-y-0.5">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="text-slate-300">{s.label}</span>
                          <span className="font-mono text-teal-200 tabular-nums">
                            {colorGrade[s.key]}
                          </span>
                        </div>
                        <input
                          type="range"
                          min={s.min}
                          max={s.max}
                          value={colorGrade[s.key]}
                          onChange={(e) => updateGradeField(s.key, Number(e.target.value))}
                          className="w-full accent-teal-400"
                        />
                      </div>
                    ))}

                    {/* Split-Toning Shadow & Highlight */}
                    <div className="grid grid-cols-2 gap-2 pt-1">
                      <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-2">
                        <div className="flex items-center justify-between text-[10px] text-slate-400">
                          <span>暗部染色</span>
                          <input
                            type="color"
                            aria-label="暗部染色颜色"
                            value={colorGrade.shadowTintHex}
                            onChange={(e) => updateGradeField('shadowTintHex', e.target.value)}
                            className="h-4 w-6 cursor-pointer rounded border-0 bg-transparent"
                          />
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={100}
                          value={colorGrade.shadowTintStrength}
                          onChange={(e) =>
                            updateGradeField('shadowTintStrength', Number(e.target.value))
                          }
                          className="mt-1 w-full accent-cyan-400"
                        />
                      </div>
                      <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-2">
                        <div className="flex items-center justify-between text-[10px] text-slate-400">
                          <span>亮部染色</span>
                          <input
                            type="color"
                            aria-label="亮部染色颜色"
                            value={colorGrade.highlightTintHex}
                            onChange={(e) => updateGradeField('highlightTintHex', e.target.value)}
                            className="h-4 w-6 cursor-pointer rounded border-0 bg-transparent"
                          />
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={100}
                          value={colorGrade.highlightTintStrength}
                          onChange={(e) =>
                            updateGradeField('highlightTintStrength', Number(e.target.value))
                          }
                          className="mt-1 w-full accent-amber-400"
                        />
                      </div>
                    </div>
                  </div>

                  {/* Quick Standalone LUT & Engine Shader Downloads */}
                  <div className="mt-4 grid grid-cols-3 gap-1.5 border-t border-slate-800/80 pt-3">
                    <button
                      type="button"
                      onClick={() =>
                        downloadText(
                          buildColorGradeCubeLutText(
                            colorGrade,
                            17,
                            matchedStylePackMeta?.name || 'PixelForge_LUT'
                          ),
                          'pixelforge_lut17.cube'
                        )
                      }
                      className="cursor-pointer rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-[10px] font-semibold text-slate-200 hover:border-teal-400/50 hover:text-teal-200"
                    >
                      下载 .cube LUT
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        downloadText(
                          buildGodot4ColorGradeShader(colorGrade),
                          'godot_color_grade.gdshader'
                        )
                      }
                      className="cursor-pointer rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-[10px] font-semibold text-slate-200 hover:border-teal-400/50 hover:text-teal-200"
                    >
                      Godot .gdshader
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        downloadText(
                          `${JSON.stringify(
                            buildUnityUrpGradingJson(colorGrade, 'pixelforge_lut17.cube'),
                            null,
                            2
                          )}\n`,
                          'unity_urp_grading.json',
                          'application/json'
                        )
                      }
                      className="cursor-pointer rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-[10px] font-semibold text-slate-200 hover:border-teal-400/50 hover:text-teal-200"
                    >
                      Unity URP JSON
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Mode B: 2D Modular Paper-Doll / Socket Rig Runtime Dress-Up */}
          {gradeSubMode === 'paper_doll' && (
            <div className="grid gap-4 lg:grid-cols-12">
              {/* Left: Live Paper-Doll Socket Stage */}
              <div className="rounded-2xl border border-slate-800/90 bg-[#0F141F] p-5 lg:col-span-6">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-bold text-white">
                      2D 换装挂点骨架实时试穿（零 AI 费用 · 运行时换装）
                    </h3>
                    <p className="text-[11px] text-slate-400">
                      复用阶段 2 素体与独立装备件，在引擎中直接替换 Sprite2D / Spine 挂点贴图实现无限换装。
                    </p>
                  </div>
                  <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-violet-200">
                    <input
                      type="checkbox"
                      checked={breatheAnim}
                      onChange={(e) => setBreatheAnim(e.target.checked)}
                      className="accent-violet-400"
                    />
                    <span>待机呼吸动画</span>
                  </label>
                </div>

                {activePaperBody?.imageUrl ? (
                  <div className="relative mx-auto flex aspect-square max-h-[460px] w-full items-center justify-center overflow-hidden rounded-xl border border-slate-800 bg-[radial-gradient(circle_at_50%_40%,#1d2538,#0b0f18_75%)]">
                    {/* Ground shadow disc */}
                    <div className="pointer-events-none absolute bottom-10 h-6 w-40 rounded-full bg-black/45 blur-md" />
                    <div
                      className="relative h-[82%] w-[82%]"
                      style={{
                        transform: breatheAnim
                          ? `translateY(${(Math.sin(breathePhase) * 3).toFixed(2)}px) scaleY(${(
                              1 -
                              Math.sin(breathePhase) * 0.012
                            ).toFixed(4)})`
                          : undefined,
                        filter: colorGrade.enabled ? lutCssFilter : undefined,
                      }}
                    >
                      {/* Behind-body layers (zIndex < 0) */}
                      {paperDollLayers
                        .filter((l) => l.transform.zIndex < 0)
                        .map(({ slotId, part, transform }) => (
                          <img
                            key={slotId}
                            src={part.imageUrl}
                            alt={part.name}
                            className="pointer-events-none absolute left-1/2 top-1/2 h-full w-full -translate-x-1/2 -translate-y-1/2 object-contain"
                            style={{
                              transform: `translate(${(transform.x * 100).toFixed(1)}%, ${(
                                transform.y * 100
                              ).toFixed(1)}%) scale(${
                                transform.flipX ? -transform.scale : transform.scale
                              }, ${transform.scale}) rotate(${transform.rotationDeg}deg)`,
                            }}
                          />
                        ))}

                      {/* Base Body at zIndex 0 */}
                      <img
                        src={activePaperBody.imageUrl}
                        alt={activePaperBody.name}
                        className="pointer-events-none absolute inset-0 h-full w-full object-contain"
                      />

                      {/* Foreground equipment layers (zIndex >= 0) */}
                      {paperDollLayers
                        .filter((l) => l.transform.zIndex >= 0)
                        .map(({ slotId, part, transform }) => (
                          <img
                            key={slotId}
                            src={part.imageUrl}
                            alt={part.name}
                            className={`pointer-events-none absolute left-1/2 top-1/2 h-full w-full -translate-x-1/2 -translate-y-1/2 object-contain ${
                              selectedSocket === slotId
                                ? 'drop-shadow-[0_0_8px_rgba(167,139,250,0.65)]'
                                : ''
                            }`}
                            style={{
                              transform: `translate(${(transform.x * 100).toFixed(1)}%, ${(
                                transform.y * 100
                              ).toFixed(1)}%) scale(${
                                transform.flipX ? -transform.scale : transform.scale
                              }, ${transform.scale}) rotate(${
                                transform.rotationDeg +
                                (breatheAnim && slotId === 'weapon_main'
                                  ? Math.sin(breathePhase) * 2.2
                                  : 0)
                              }deg)`,
                            }}
                          />
                        ))}
                    </div>
                  </div>
                ) : (
                  <div className="flex h-72 flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-slate-800 text-xs text-slate-400">
                    <span>尚未在「体模与装扮」工坊创建标准体模。</span>
                    <button
                      type="button"
                      onClick={() => onJumpToAsset('modular')}
                      className="cursor-pointer rounded-lg border border-violet-500/40 bg-violet-500/15 px-3 py-1.5 text-violet-200 hover:bg-violet-500/25"
                    >
                      前往体模与装扮工坊 →
                    </button>
                  </div>
                )}

                {/* Standalone Rig Exports */}
                {activePaperBody && (
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        const refs: PaperDollExportPartRef[] = paperDollLayers.map((l) => ({
                          slotId: l.slotId,
                          partId: l.part.id,
                          partName: l.part.name,
                          textureRelPath: `modular/parts/${l.part.slot}_${l.part.id}.png`,
                          transform: l.transform,
                        }))
                        const json = buildSpineCompatibleRigJson({
                          rigName: activePaperBody.name,
                          bodyTextureRelPath: `modular/bodies/${activePaperBody.id}.png`,
                          equippedParts: refs,
                        })
                        downloadText(
                          `${JSON.stringify(json, null, 2)}\n`,
                          `${activePaperBody.id}_spine_rig.json`,
                          'application/json'
                        )
                      }}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-violet-500/40 bg-violet-500/15 px-3 py-1.5 text-xs font-semibold text-violet-200 hover:bg-violet-500/25"
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>导出 Spine 4.x 骨架 JSON</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const refs: PaperDollExportPartRef[] = paperDollLayers.map((l) => ({
                          slotId: l.slotId,
                          partId: l.part.id,
                          partName: l.part.name,
                          textureRelPath: `modular/parts/${l.part.slot}_${l.part.id}.png`,
                          transform: l.transform,
                        }))
                        const tscn = buildGodot4PaperDollTscn({
                          nodeName: 'ModularHeroRig',
                          bodyResPath: `modular/bodies/${activePaperBody.id}.png`,
                          equippedParts: refs,
                        })
                        downloadText(tscn, `${activePaperBody.id}_paper_doll.tscn`)
                      }}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-3 py-1.5 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/25"
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>导出 Godot 4 Node2D .tscn</span>
                    </button>
                  </div>
                )}
              </div>

              {/* Right: Body Picker, Socket Selector, Instant Equipment Swapper & Transform Sliders */}
              <div className="space-y-3 rounded-2xl border border-slate-800/90 bg-[#0F141F] p-5 lg:col-span-6">
                <div>
                  <label className="text-xs font-bold text-slate-200">1. 选择标准体模底图</label>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {modularBodies.map((b) => (
                      <button
                        key={b.id}
                        type="button"
                        onClick={() => onPaperDollRigChange({ ...paperDollRig, baseBodyId: b.id })}
                        className={`flex cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs ${
                          activePaperBody?.id === b.id
                            ? 'border-violet-400 bg-violet-500/18 text-violet-100'
                            : 'border-slate-800 bg-slate-950 text-slate-300 hover:border-slate-700'
                        }`}
                      >
                        {b.imageUrl && (
                          <img src={b.imageUrl} alt="" className="h-6 w-6 rounded object-contain" />
                        )}
                        <span>{b.name}</span>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="border-t border-slate-800/80 pt-3">
                  <div className="text-xs font-bold text-slate-200">
                    2. 选择挂点槽位并热切换装备件
                  </div>
                  <div className="mt-2 grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                    {PAPER_DOLL_SLOT_ORDER.map((slotId) => {
                      const meta = PAPER_DOLL_SLOT_META[slotId]
                      const equippedId = paperDollRig.equippedPartIds[slotId]
                      const isSel = selectedSocket === slotId
                      return (
                        <button
                          key={slotId}
                          type="button"
                          onClick={() => setSelectedSocket(slotId)}
                          className={`cursor-pointer rounded-lg border px-2.5 py-2 text-left text-[11px] transition-colors ${
                            isSel
                              ? 'border-violet-400 bg-violet-500/20 text-violet-100'
                              : 'border-slate-800 bg-slate-950/70 text-slate-300 hover:border-slate-700'
                          }`}
                        >
                          <div className="font-semibold">{meta.label}</div>
                          <div className="mt-0.5 truncate text-[10px] text-slate-400">
                            {equippedId
                              ? modularParts.find((p) => p.id === equippedId)?.name || '已穿戴'
                              : '未穿戴'}
                          </div>
                        </button>
                      )
                    })}
                  </div>

                  {/* Equipment Picker for Active Socket */}
                  <div className="mt-2.5 flex flex-wrap gap-2 rounded-xl border border-slate-800 bg-slate-950/70 p-2.5">
                    <button
                      type="button"
                      onClick={() => handleEquipPaperPart(selectedSocket, null)}
                      className={`cursor-pointer rounded-lg border px-2.5 py-1 text-[11px] ${
                        !paperDollRig.equippedPartIds[selectedSocket]
                          ? 'border-amber-400 bg-amber-500/15 text-amber-200'
                          : 'border-slate-800 bg-slate-900 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      卸下此槽位
                    </button>
                    {modularParts.map((part) => {
                      const active = paperDollRig.equippedPartIds[selectedSocket] === part.id
                      return (
                        <button
                          key={part.id}
                          type="button"
                          onClick={() => handleEquipPaperPart(selectedSocket, part.id)}
                          className={`flex cursor-pointer items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] ${
                            active
                              ? 'border-violet-400 bg-violet-500/20 text-violet-100'
                              : 'border-slate-800 bg-slate-900 text-slate-300 hover:border-slate-700'
                          }`}
                        >
                          {part.imageUrl && (
                            <img
                              src={part.imageUrl}
                              alt=""
                              className="h-5 w-5 rounded object-contain"
                            />
                          )}
                          <span>{part.name}</span>
                        </button>
                      )
                    })}
                  </div>
                </div>

                {/* Transform Controls for Active Socket */}
                {(() => {
                  const tr =
                    paperDollRig.sockets[selectedSocket] || DEFAULT_PAPER_DOLL_SOCKETS[selectedSocket]
                  return (
                    <div className="space-y-2 border-t border-slate-800/80 pt-3">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold text-slate-200">
                          3. 挂点校准（{PAPER_DOLL_SLOT_META[selectedSocket].label}）
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            updateSocketTransform(
                              selectedSocket,
                              DEFAULT_PAPER_DOLL_SOCKETS[selectedSocket]
                            )
                          }
                          className="cursor-pointer text-[11px] text-slate-400 hover:text-slate-200"
                        >
                          重置默认位置
                        </button>
                      </div>
                      <div className="grid grid-cols-2 gap-3 text-[11px]">
                        <label className="space-y-0.5">
                          <div className="flex justify-between text-slate-300">
                            <span>X 水平偏移</span>
                            <span className="font-mono text-violet-200">{Math.round(tr.x * 100)}%</span>
                          </div>
                          <input
                            type="range"
                            min={-60}
                            max={60}
                            value={Math.round(tr.x * 100)}
                            onChange={(e) =>
                              updateSocketTransform(selectedSocket, {
                                x: Number(e.target.value) / 100,
                              })
                            }
                            className="w-full accent-violet-400"
                          />
                        </label>
                        <label className="space-y-0.5">
                          <div className="flex justify-between text-slate-300">
                            <span>Y 垂直偏移</span>
                            <span className="font-mono text-violet-200">{Math.round(tr.y * 100)}%</span>
                          </div>
                          <input
                            type="range"
                            min={-60}
                            max={60}
                            value={Math.round(tr.y * 100)}
                            onChange={(e) =>
                              updateSocketTransform(selectedSocket, {
                                y: Number(e.target.value) / 100,
                              })
                            }
                            className="w-full accent-violet-400"
                          />
                        </label>
                        <label className="space-y-0.5">
                          <div className="flex justify-between text-slate-300">
                            <span>缩放比例</span>
                            <span className="font-mono text-violet-200">
                              {Math.round(tr.scale * 100)}%
                            </span>
                          </div>
                          <input
                            type="range"
                            min={20}
                            max={140}
                            value={Math.round(tr.scale * 100)}
                            onChange={(e) =>
                              updateSocketTransform(selectedSocket, {
                                scale: Number(e.target.value) / 100,
                              })
                            }
                            className="w-full accent-violet-400"
                          />
                        </label>
                        <label className="space-y-0.5">
                          <div className="flex justify-between text-slate-300">
                            <span>旋转角度</span>
                            <span className="font-mono text-violet-200">{tr.rotationDeg}°</span>
                          </div>
                          <input
                            type="range"
                            min={-180}
                            max={180}
                            value={tr.rotationDeg}
                            onChange={(e) =>
                              updateSocketTransform(selectedSocket, {
                                rotationDeg: Number(e.target.value),
                              })
                            }
                            className="w-full accent-violet-400"
                          />
                        </label>
                      </div>
                      <div className="flex items-center justify-between pt-1 text-[11px]">
                        <label className="inline-flex cursor-pointer items-center gap-1.5 text-slate-300">
                          <input
                            type="checkbox"
                            checked={Boolean(tr.flipX)}
                            onChange={(e) =>
                              updateSocketTransform(selectedSocket, { flipX: e.target.checked })
                            }
                            className="accent-violet-400"
                          />
                          <span>水平镜像翻转</span>
                        </label>
                        <div className="flex items-center gap-2 text-slate-300">
                          <span>Z-Index 层级（素体=0）：</span>
                          <input
                            type="number"
                            value={tr.zIndex}
                            onChange={(e) =>
                              updateSocketTransform(selectedSocket, {
                                zIndex: Number(e.target.value) || 0,
                              })
                            }
                            className="w-16 rounded border border-slate-700 bg-slate-950 px-2 py-0.5 font-mono text-xs text-slate-100"
                          />
                        </div>
                      </div>
                    </div>
                  )
                })()}
              </div>
            </div>
          )}
        </section>
      )}

      {/* =====================================================================
          STEP 3: Unified Full-Game Engine Bundle Packager & Direct Local Sync
         ===================================================================== */}
      {activeStep === 'export' && (
        <section className="grid gap-5 lg:grid-cols-12">
          {/* Left: Category Selection & Engine Options */}
          <div className="space-y-4 rounded-2xl border border-slate-800/90 bg-[#0F141F] p-5 lg:col-span-7">
            <div>
              <h2 className="flex items-center gap-2 text-base font-bold text-white">
                <Archive className="h-4 w-4 text-teal-300" aria-hidden="true" />
                <span>全品类商业游戏资产整包交付</span>
              </h2>
              <p className="mt-0.5 text-xs text-slate-400">
                一次性按标准引擎目录结构整合 5 大品类资产、统一世界标尺 `worldRuler`、Godot 4 `.tscn/.tres/.gdshader`、Unity URP 调色配置、Spine 换装骨架与 `17³ .cube` 3D LUT。
              </p>
            </div>

            {(() => {
              const isPix = activeStylePack?.fusion.artRoute === 'pixel'
              const wm = resolveWorldMetrics(activeStylePack, isPix)
              const sprSz = activeStylePack?.techSpecs.defaultSpriteSize ?? (isPix ? 96 : 256)
              const bodyPx = computeCanonicalBodyPx(sprSz, wm, 1.0)
              return (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/25 bg-amber-950/15 px-3.5 py-2 text-[11px]">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-amber-200">
                    <Ruler className="h-3.5 w-3.5 text-amber-300" aria-hidden="true" />
                    <span>写入整包 worldRuler</span>
                  </span>
                  <span className="font-mono text-[10px] text-slate-300 tabular-nums">
                    PPU={wm.tileUnitPx}px/格 · 1.0H={bodyPx}px/{sprSz}px · 场景={wm.sceneHeightHeroes}H · UI=
                    {wm.uiRefWidth}×{wm.uiRefHeight}
                  </span>
                </div>
              )
            })()}

            {/* Target Engine */}
            <div>
              <div className="mb-1.5 text-xs font-semibold text-slate-300">目标引擎预设</div>
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    { id: 'all', label: 'Godot 4 + Unity 全兼容' },
                    { id: 'godot4', label: 'Godot 4 专精包' },
                    { id: 'unity_phaser', label: 'Unity / Web 专精包' },
                  ] as const
                ).map((eng) => (
                  <button
                    key={eng.id}
                    type="button"
                    onClick={() => setSelection((s) => ({ ...s, targetEngine: eng.id }))}
                    className={`cursor-pointer rounded-xl border px-3 py-2 text-xs font-semibold transition-colors ${
                      selection.targetEngine === eng.id
                        ? 'border-teal-400 bg-teal-500/18 text-teal-100'
                        : 'border-slate-800 bg-slate-950/70 text-slate-300 hover:border-slate-700'
                    }`}
                  >
                    {eng.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Category Checkboxes */}
            <div className="space-y-2">
              <div className="text-xs font-semibold text-slate-300">整包包含的资产模块</div>
              {(
                [
                  {
                    key: 'includeCharacters',
                    title: `完整角色全套资产（${filteredCharacters.length} 个角色 · 含 8 向与全动作序列）`,
                    sub: 'characters/<角色>/master.png + anchors/*.png + actions/*/*_strip.png + *_spriteframes.tres',
                  },
                  {
                    key: 'includeModularRig',
                    title: `2D 模块化换装素体、散件、融合留档与挂点骨架（${filteredBodies.length} 体模 · ${filteredParts.length} 装备 · ${filteredComposites.length} 融合）`,
                    sub: 'modular/bodies/ + parts/ + composites/ + paper_doll_rig.tscn + paper_doll_spine_rig.json',
                  },
                  {
                    key: 'includeScenes',
                    title: `当前关卡场景、无缝地砖、拆分层与视差场景（${activeScene.id ? activeScene.name : '未选场景'}）`,
                    sub: 'scenes/<场景>/master.png + tile_seamless.png + layers/ + parallax_stage.tscn',
                  },
                  {
                    key: 'includeProps',
                    title: `道具、技能图标与交互状态变体（${filteredProps.length} 件）`,
                    sub: 'props/world/ + props/icons/',
                  },
                  {
                    key: 'includeUi',
                    title: `UI 九宫格组件、按钮四态、分层 SVG 与引擎主题（${filteredUi.length} 件）`,
                    sub: 'ui/textures/ + ui/svg/ + ui/godot/*.tres + ui/unity_nine_slice_manifest.json',
                  },
                  {
                    key: 'includeColorGrading',
                    title: `统一调色 17³ .cube 3D LUT + Godot .gdshader + Unity URP JSON`,
                    sub: `grading/*.cube + godot_color_grade.gdshader + unity_urp_grading.json`,
                  },
                ] as const
              ).map((row) => (
                <label
                  key={row.key}
                  className="flex cursor-pointer items-start gap-3 rounded-xl border border-slate-800 bg-slate-950/65 px-3.5 py-2.5 transition-colors hover:border-slate-700"
                >
                  <input
                    type="checkbox"
                    checked={selection[row.key]}
                    onChange={(e) =>
                      setSelection((s) => ({ ...s, [row.key]: e.target.checked }))
                    }
                    className="mt-0.5 h-4 w-4 accent-teal-400"
                  />
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-100">{row.title}</div>
                    <div className="mt-0.5 font-mono text-[10px] text-slate-400">{row.sub}</div>
                  </div>
                </label>
              ))}
            </div>

            {/* Optional Bake Color Grade into PNGs */}
            <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-amber-500/30 bg-amber-500/8 px-3.5 py-2.5">
              <input
                type="checkbox"
                checked={selection.bakeColorGradeIntoPngs}
                disabled={!colorGrade.enabled}
                onChange={(e) =>
                  setSelection((s) => ({ ...s, bakeColorGradeIntoPngs: e.target.checked }))
                }
                className="mt-0.5 h-4 w-4 accent-amber-400"
              />
              <div className="min-w-0 text-xs">
                <div className="font-semibold text-amber-100">
                  将当前 LUT 调色直接烘焙进导出的 PNG 贴图（可选）
                </div>
                <p className="mt-0.5 text-[11px] text-slate-300">
                  默认推荐关闭（保持原始无损贴图 + 在引擎挂 `grading/` LUT 着色器实时调色）；若目标轻引擎不支持后期 Shader，勾选即可一键出所见即所得调色贴图。
                </p>
              </div>
            </label>

            {/* Primary Export Action Buttons */}
            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                type="button"
                disabled={exportBusy || busy}
                onClick={() => void handleDownloadFullBundleZip()}
                className="inline-flex flex-1 cursor-pointer items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-teal-400 to-cyan-400 px-4 py-2.5 text-xs font-bold text-slate-950 shadow-lg shadow-teal-500/20 transition-opacity hover:opacity-95 disabled:opacity-50"
              >
                {exportBusy ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Download className="h-4 w-4" />
                )}
                <span>一键打包下载全品类工程 ZIP</span>
              </button>
              <button
                type="button"
                disabled={exportBusy || busy}
                onClick={() => void handleSyncBundleToLocalEngine()}
                className="inline-flex flex-1 cursor-pointer items-center justify-center gap-2 rounded-xl border border-teal-400/50 bg-teal-500/15 px-4 py-2.5 text-xs font-bold text-teal-100 transition-colors hover:bg-teal-500/25 disabled:opacity-50"
              >
                <FolderSync className="h-4 w-4" />
                <span>一键直同步到本地工程目录</span>
              </button>
            </div>

            {exportProgress && (
              <div className="flex items-center gap-2 rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-3 py-2 text-xs text-cyan-200">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>{exportProgress}</span>
              </div>
            )}

            <div className="text-[11px] text-slate-400">
              当前同步目标目录：
              <span className="ml-1 font-mono text-slate-200">
                {syncExportConfig.targetDir || '未配置（点击直同步时自动打开设置引导配置）'}
              </span>
            </div>
          </div>

          {/* Right: Standard Engine Output Directory Tree Preview */}
          <div className="rounded-2xl border border-slate-800/90 bg-[#0F141F] p-5 lg:col-span-5">
            <h3 className="flex items-center gap-2 text-sm font-bold text-white">
              <Layers className="h-4 w-4 text-cyan-300" aria-hidden="true" />
              <span>标准游戏工程交付目录结构</span>
            </h3>
            <p className="mt-1 text-xs text-slate-400">
              解包或直同步到 Godot `res://` / Unity `Assets/` 后零路径改动即可直接引用。
            </p>
            <pre className="mt-3 overflow-x-auto rounded-xl border border-slate-800 bg-[#080B12] p-3.5 font-mono text-[11px] leading-relaxed text-teal-200/95">
              {[
                `${(matchedStylePackMeta?.name || 'game_bundle').replace(/\s+/g, '_')}/`,
                `├── game_bundle_manifest.json`,
                selection.includeColorGrading
                  ? `├── grading/\n│   ├── *_lut17.cube\n│   ├── godot_color_grade.gdshader\n│   └── unity_urp_grading.json`
                  : null,
                selection.includeCharacters
                  ? `├── characters/ (${filteredCharacters.length})\n│   └── <hero>/\n│       ├── master.png & anchors/*.png\n│       ├── actions/<act>/*_strip.png\n│       ├── <hero>_spriteframes.tres\n│       └── character_export.json`
                  : null,
                selection.includeModularRig
                  ? `├── modular/\n│   ├── bodies/ (${filteredBodies.length})\n│   ├── parts/ (${filteredParts.length})\n│   ├── composites/ (${filteredComposites.length}) + lookbook.json\n│   ├── paper_doll_rig.tscn\n│   └── paper_doll_spine_rig.json`
                  : null,
                selection.includeScenes
                  ? `├── scenes/\n│   └── <scene>/\n│       ├── master.png & tile_seamless.png\n│       ├── layers/ (${activeScene.layers.length})\n│       └── parallax_stage.tscn`
                  : null,
                selection.includeProps
                  ? `├── props/ (${filteredProps.length})\n│   ├── world/\n│   └── icons/`
                  : null,
                selection.includeUi
                  ? `└── ui/ (${filteredUi.length})\n    ├── textures/ (+ 按钮 4 态)\n    ├── svg/ (可编辑矢量)\n    ├── godot/*.tres (StyleBoxTexture)\n    └── unity_nine_slice_manifest.json`
                  : null,
              ]
                .filter(Boolean)
                .join('\n')}
            </pre>
          </div>
        </section>
      )}
    </div>
  )
}
