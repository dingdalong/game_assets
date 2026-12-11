import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  CheckCircle2,
  Download,
  Eye,
  EyeOff,
  FolderSync,
  Grid,
  Image as ImageIcon,
  Layers,
  Loader2,
  Lock,
  Map as MapIcon,
  PackagePlus,
  Palette,
  Pause,
  Play,
  RefreshCw,
  Ruler,
  Scissors,
  ShieldCheck,
  Sparkles,
  Trash2,
} from 'lucide-react'
import {
  DEFAULT_HD_STYLE_CAPABILITIES,
  DEFAULT_PIXEL_STYLE_CAPABILITIES,
  estimateImageUnitUsd,
  formatUsdApprox,
  SCENE_BIOME_PRESETS,
  SCENE_LAYER_ROLE_LABELS_ZH,
  type GeminiImageSize,
  type RelightMoodId,
  type SavedProjectSummary,
  type SceneAspectRatio,
  type SceneAutoTileMode,
  type SceneLayerAsset,
  type SceneProject,
  type StyleCapabilities,
  type StylePack,
  type SyncExportFilePayload,
  type WorldMetricsSpec,
} from '@shared/types'
import type { SceneStep } from './HeaderBar'
import { downloadEquipmentIconPng } from '../lib/iconExport'
import {
  loadSavedCharacterRuntime,
  type PlayableCharacterRuntime,
} from '@/lib/characterRuntime'
import {
  buildGodot4Relight2DShader,
  buildUnityUrpRelight2DShader,
  RELIGHT_MOOD_ORDER,
  RELIGHT_MOOD_PRESETS,
} from '@/lib/relight2d'
import { encodeLayeredPsd, type PsdLayerInput } from '@/lib/psdEncoder'
import {
  PlayableCharacterCanvas,
  type PlayableSceneBackdrop,
} from './PlayableCharacterCanvas'
import {
  CanvasMarkupMaskOverlay,
  type CanvasOverlayExport,
} from './CanvasMarkupMaskOverlay'

interface SceneWorkshopStageProps {
  scene: SceneProject
  activeStep: SceneStep
  onStepChange: (step: SceneStep) => void
  onUpdateSceneLocal: (next: SceneProject) => void
  onPersistScene: (scene: SceneProject) => Promise<SceneProject | null>
  onDeleteScene: (id: string) => Promise<void>
  onGenerateMaster: (params: {
    prompt: string
    aspectRatio: SceneAspectRatio
    stylePackId: string | null
    imageSize: GeminiImageSize
  }) => Promise<void>
  onGenerateTile: (params: {
    prompt: string
    stylePackId: string | null
    imageSize: GeminiImageSize
    matchMasterScene: boolean
  }) => Promise<void>
  onMendTileSeam?: (params?: {
    axis?: 'both' | 'x' | 'y'
    imageSize?: GeminiImageSize
  }) => Promise<void>
  onGenerateAutoTile?: (params: {
    mode: SceneAutoTileMode
    prompt: string
    stylePackId: string | null
    imageSize: GeminiImageSize
    matchMasterScene: boolean
  }) => Promise<void>
  onDecomposeLayers: (params: {
    layerCount: number | 'auto'
    imageSize: GeminiImageSize
  }) => Promise<void>
  onRegenerateLayer?: (params: {
    layerId: string
    userInstruction?: string
    imageSize: GeminiImageSize
  }) => Promise<void>
  onRecomputeAudit?: (options?: {
    applyOpticalAnchoring?: boolean
    runVisionAudit?: boolean
  }) => Promise<void>
  onGenerateRelightMaps?: (params?: { imageSize?: GeminiImageSize }) => Promise<void>
  onExtractProp: (params: {
    propName?: string
    propHint?: string
    imageSize: GeminiImageSize
    markupDataUrl?: string | null
    placementMode?: 'centered' | 'placed'
    removeFromBackdrop?: boolean
    updateSceneMaster?: boolean
  }) => Promise<void>
  onExtractPropsBatch?: (params: {
    propNames?: string[]
    markupDataUrl?: string | null
    removeFromBackdrop?: boolean
    updateSceneMaster?: boolean
    imageSize?: GeminiImageSize
  }) => Promise<void>
  onDeleteProp: (propId: string) => Promise<void>
  onPromotePropToLibrary?: (propId: string) => Promise<unknown>
  onSyncExportScene?: (files: SyncExportFilePayload[], subfolderSlug: string) => Promise<void>
  activeStylePack: StylePack | null
  capabilities?: StyleCapabilities
  onOpenStyleLab?: () => void
  savedProjects: SavedProjectSummary[]
  activeCharacterRuntime: PlayableCharacterRuntime
  worldMetrics?: WorldMetricsSpec
  imageSize: GeminiImageSize
  onImageSizeChange: (size: GeminiImageSize) => void
  demoMode: boolean
  busy: boolean
  busyLabel: string
}

async function fetchImageBase64(url: string): Promise<string> {
  const res = await fetch(url)
  const blob = await res.blob()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const str = String(reader.result || '')
      const comma = str.indexOf(',')
      resolve(comma >= 0 ? str.slice(comma + 1) : str)
    }
    reader.onerror = () => reject(new Error('读取图片失败'))
    reader.readAsDataURL(blob)
  })
}

function triggerUrlDownload(url: string, filename: string) {
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
}

export function SceneWorkshopStage({
  scene,
  activeStep,
  onStepChange,
  onUpdateSceneLocal,
  onPersistScene,
  onDeleteScene,
  onGenerateMaster,
  onGenerateTile,
  onMendTileSeam,
  onGenerateAutoTile,
  onDecomposeLayers,
  onRegenerateLayer,
  onRecomputeAudit,
  onGenerateRelightMaps,
  onExtractProp,
  onExtractPropsBatch,
  onDeleteProp,
  onPromotePropToLibrary,
  onSyncExportScene,
  activeStylePack,
  capabilities,
  onOpenStyleLab,
  savedProjects,
  activeCharacterRuntime,
  worldMetrics,
  imageSize,
  onImageSizeChange,
  demoMode,
  busy,
  busyLabel,
}: SceneWorkshopStageProps) {
  // Step 1 UI state
  const [step1PreviewTab, setStep1PreviewTab] = useState<'master' | 'tile' | 'auto_tile'>('master')
  const [showTileSeamGrid, setShowTileSeamGrid] = useState(true)
  const [matchMasterForTile, setMatchMasterForTile] = useState(true)
  const [autoTileMode, setAutoTileMode] = useState<SceneAutoTileMode>('island_3x3')
  const [autoTilePrompt, setAutoTilePrompt] = useState('')
  const [islandPreviewGrid, setIslandPreviewGrid] = useState<number[][]>([
    [0, 1, 1, 1, 0],
    [1, 1, 1, 1, 1],
    [1, 1, 1, 1, 1],
    [0, 1, 1, 1, 0],
  ])
  const [platformLength, setPlatformLength] = useState(5)
  const [confirmDeleteScene, setConfirmDeleteScene] = useState(false)

  // Step 2 UI state (camera pan driven directly via DOM refs — 0 React re-renders/sec during 60fps autoPan!)
  const [decomposeCount, setDecomposeCount] = useState<number | 'auto'>('auto')
  const [stageViewMode, setStageViewMode] = useState<
    'parallax' | 'recomposite' | 'heatmap' | 'partseg' | 'master'
  >('parallax')
  const parallaxCameraXRef = useRef<number>(0)
  const parallaxSliderRef = useRef<HTMLInputElement>(null)
  const parallaxStageRef = useRef<HTMLDivElement>(null)
  const parallaxLayerImgRefs = useRef<Record<string, HTMLImageElement | null>>({})
  const sceneLayersRef = useRef<SceneLayerAsset[]>(scene.layers)
  sceneLayersRef.current = scene.layers
  const [autoPan, setAutoPan] = useState(false)
  const [soloLayerId, setSoloLayerId] = useState<string | null>(null)
  const [regenLayerId, setRegenLayerId] = useState<string | null>(null)
  const [regenInstruction, setRegenInstruction] = useState('')
  const [propName, setPropName] = useState('')
  const [propHint, setPropHint] = useState('')
  const [propExtractMode, setPropExtractMode] = useState<'single' | 'batch'>('single')
  const [propPlacementMode, setPropPlacementMode] = useState<'centered' | 'placed'>('centered')
  const [propRemoveFromScene, setPropRemoveFromScene] = useState(false)
  const [propUpdateMaster, setPropUpdateMaster] = useState(false)
  const [propCircleOpen, setPropCircleOpen] = useState(false)
  const [propCirclePayload, setPropCirclePayload] = useState<CanvasOverlayExport | null>(null)
  const [batchNamesText, setBatchNamesText] = useState('')
  const [confirmDeletePropId, setConfirmDeletePropId] = useState<string | null>(null)

  // Step 3 Playtest UI state (powered by shared PlayableCharacterRuntime + PlayableCharacterCanvas!)
  const [playtestBgMode, setPlaytestBgMode] = useState<'layers' | 'tile' | 'master'>('layers')
  const [playtestCharId, setPlaytestCharId] = useState<string>('')
  const [charScale, setCharScale] = useState(1.0)
  const [showRulerOverlay, setShowRulerOverlay] = useState(false)
  const [relightMood, setRelightMood] = useState<RelightMoodId>('off')
  const [lanternOn, setLanternOn] = useState(false)
  const [exportingPsd, setExportingPsd] = useState(false)
  const [loadedOtherRuntime, setLoadedOtherRuntime] = useState<PlayableCharacterRuntime | null>(
    null
  )
  const [loadingCharRuntime, setLoadingCharRuntime] = useState(false)

  const playableProjects = useMemo(
    () => savedProjects.filter((p) => Boolean(p.masterUrl || p.previewUrl)),
    [savedProjects]
  )

  useEffect(() => {
    if (playtestCharId) return
    if (activeCharacterRuntime.projectId) {
      setPlaytestCharId(activeCharacterRuntime.projectId)
    } else if (playableProjects.length > 0) {
      setPlaytestCharId(playableProjects[0].id)
    }
  }, [playtestCharId, activeCharacterRuntime.projectId, playableProjects])

  // Load 8-dir animated runtime whenever user switches to a different saved character than the active one
  useEffect(() => {
    if (activeStep !== 'playtest') return
    if (!playtestCharId || playtestCharId === activeCharacterRuntime.projectId) {
      setLoadedOtherRuntime(null)
      setLoadingCharRuntime(false)
      return
    }
    const targetProj = playableProjects.find((p) => p.id === playtestCharId)
    let cancelled = false
    setLoadingCharRuntime(true)
    loadSavedCharacterRuntime(playtestCharId, targetProj?.updatedAt, worldMetrics)
      .then((rt) => {
        if (!cancelled) setLoadedOtherRuntime(rt)
      })
      .catch(() => {
        if (!cancelled) setLoadedOtherRuntime(null)
      })
      .finally(() => {
        if (!cancelled) setLoadingCharRuntime(false)
      })
    return () => {
      cancelled = true
    }
  }, [activeStep, playtestCharId, activeCharacterRuntime.projectId, playableProjects, worldMetrics])

  // Auto-select the best available preview tab when assets arrive
  useEffect(() => {
    if (scene.tileUrl && !scene.masterUrl) setStep1PreviewTab('tile')
  }, [scene.tileUrl, scene.masterUrl])

  useEffect(() => {
    if (
      (stageViewMode === 'heatmap' && !scene.diffHeatmapUrl) ||
      (stageViewMode === 'partseg' && !scene.partSegUrl)
    ) {
      setStageViewMode('parallax')
    }
  }, [stageViewMode, scene.diffHeatmapUrl, scene.partSegUrl])

  useEffect(() => {
    if (scene.layers.length > 0) setPlaytestBgMode('layers')
    else if (scene.tileUrl) setPlaytestBgMode('tile')
    else if (scene.masterUrl) setPlaytestBgMode('master')
  }, [scene.layers.length, scene.tileUrl, scene.masterUrl])

  const computeLayerTransform = useCallback(
    (
      layer: SceneLayerAsset,
      camX: number,
      allLayers: SceneLayerAsset[],
      dollyNorm = 0,
      camYPx = 0
    ): string => {
      const stageW = parallaxStageRef.current?.clientWidth || 640
      let maxSpeed = 1.2
      for (const l of allLayers) {
        if (l.visible && l.parallaxSpeed > maxSpeed) maxSpeed = l.parallaxSpeed
      }
      const normX = Math.max(-1, Math.min(1, camX / 100))
      // Restrained horizontal amplitude (~3.8% of width per 1.0x speed) + dynamic safe bleed scale (zero exposed borders!)
      const ampFrac = 0.038
      const baseScale = Math.max(1.12, 1 + 2 * ampFrac * maxSpeed + 0.03)
      const shiftX = (normX * stageW * ampFrac * layer.parallaxSpeed).toFixed(1)
      const shiftY = (camYPx * layer.parallaxSpeed).toFixed(1)
      const layerScale = (baseScale + dollyNorm * 0.022 * layer.parallaxSpeed).toFixed(4)
      return `translate3d(${shiftX}px, ${shiftY}px, 0) scale(${layerScale})`
    },
    []
  )

  const applyParallaxCamera = useCallback(
    (camX: number, syncSlider = true, dollyNorm = 0, camYPx = 0) => {
      parallaxCameraXRef.current = camX
      if (syncSlider && parallaxSliderRef.current) {
        parallaxSliderRef.current.value = String(Math.round(camX))
      }
      const layers = sceneLayersRef.current
      for (let i = 0; i < layers.length; i++) {
        const layer = layers[i]
        if (!layer.visible || !layer.imageUrl) continue
        const el = parallaxLayerImgRefs.current[layer.id]
        if (!el) continue
        el.style.transform = computeLayerTransform(layer, camX, layers, dollyNorm, camYPx)
      }
    },
    [computeLayerTransform]
  )

  // Keep layer transforms synced whenever layer speeds/visibility/solo/mode state change
  useEffect(() => {
    if (activeStep !== 'decompose' || soloLayerId || stageViewMode !== 'parallax') return
    applyParallaxCamera(parallaxCameraXRef.current, true)
  }, [activeStep, soloLayerId, stageViewMode, scene.layers, applyParallaxCamera])

  // Smooth zero-React-re-render 2.5D cruise (gentle horizontal sway + subtle dolly depth + vertical breath)
  // Automatically pauses when off-screen or tab is backgrounded.
  useEffect(() => {
    if (!autoPan || activeStep !== 'decompose' || soloLayerId || stageViewMode !== 'parallax') {
      return
    }
    let raf = 0
    let inViewport = true
    let pageVisible = typeof document === 'undefined' ? true : !document.hidden
    let elapsedSec = 0
    let lastTs = performance.now()

    const stop = () => {
      if (raf !== 0) {
        cancelAnimationFrame(raf)
        raf = 0
      }
    }

    const tick = (now: number) => {
      raf = 0
      if (!inViewport || !pageVisible) return
      elapsedSec += Math.min(0.05, Math.max(0, (now - lastTs) / 1000))
      lastTs = now
      const theta = elapsedSec * 0.8
      const camX = Math.sin(theta) * 78
      const dollyNorm = 0.5 * (1 - Math.cos(theta))
      const camYPx = Math.sin(theta * 2) * 3.5
      applyParallaxCamera(camX, true, dollyNorm, camYPx)
      raf = requestAnimationFrame(tick)
    }

    const start = () => {
      if (raf !== 0 || !inViewport || !pageVisible) return
      lastTs = performance.now()
      raf = requestAnimationFrame(tick)
    }

    const onVisibilityChange = () => {
      pageVisible = !document.hidden
      if (!pageVisible) stop()
      else start()
    }
    document.addEventListener('visibilitychange', onVisibilityChange)

    let io: IntersectionObserver | null = null
    const stageEl = parallaxStageRef.current
    if (stageEl && typeof IntersectionObserver !== 'undefined') {
      io = new IntersectionObserver(
        (entries) => {
          const visible = entries.some((e) => e.isIntersecting)
          inViewport = visible
          if (!visible) stop()
          else start()
        },
        { rootMargin: '120px' }
      )
      io.observe(stageEl)
    }

    start()
    return () => {
      stop()
      document.removeEventListener('visibilitychange', onVisibilityChange)
      io?.disconnect()
    }
  }, [autoPan, activeStep, soloLayerId, stageViewMode, applyParallaxCamera])

  const unitCost = estimateImageUnitUsd(imageSize)
  const unitCostLabel = formatUsdApprox(unitCost)
  const estimatedLayerCount = decomposeCount === 'auto' ? 4 : decomposeCount
  const decomposeCostLabel = `${decomposeCount === 'auto' ? '约 ' : ''}${formatUsdApprox(
    unitCost * estimatedLayerCount + 0.002
  )}`

  // Map each layer ID to its worst overlap warning & alpha issue from deterministic pixelMetrics
  const layerOverlapWarningMap = useMemo(() => {
    const map: Record<string, { ratio: number; peerLabel: string }> = {}
    const pairs = scene.lastAudit?.pixelMetrics?.overlapPairs || []
    for (const p of pairs) {
      const prevA = map[p.layerAId]
      if (!prevA || p.overlapRatio > prevA.ratio) {
        map[p.layerAId] = { ratio: p.overlapRatio, peerLabel: p.layerBLabel }
      }
      const prevB = map[p.layerBId]
      if (!prevB || p.overlapRatio > prevB.ratio) {
        map[p.layerBId] = { ratio: p.overlapRatio, peerLabel: p.layerALabel }
      }
    }
    return map
  }, [scene.lastAudit?.pixelMetrics?.overlapPairs])

  const nonTransparentSet = useMemo(
    () => new Set(scene.lastAudit?.pixelMetrics?.nonTransparentLayerIds || []),
    [scene.lastAudit?.pixelMetrics?.nonTransparentLayerIds]
  )

  // Planned layers that were skipped/failed during a 429/503 quota abort and can be resumed individually
  const missingPlannedLayers = useMemo(() => {
    const planned = scene.decompositionPlan?.layers || []
    if (planned.length === 0) return []
    const existingIds = new Set(scene.layers.map((l) => l.id))
    return planned.filter((p) => !existingIds.has(p.id))
  }, [scene.decompositionPlan, scene.layers])

  const isPixelStyle = activeStylePack?.fusion.artRoute === 'pixel'
  const effectiveCapabilities =
    capabilities ??
    (isPixelStyle ? DEFAULT_PIXEL_STYLE_CAPABILITIES : DEFAULT_HD_STYLE_CAPABILITIES)
  const allowSceneRelight = effectiveCapabilities.allowSceneRelight

  const effectivePlaytestRuntime: PlayableCharacterRuntime =
    playtestCharId &&
    playtestCharId !== activeCharacterRuntime.projectId &&
    loadedOtherRuntime?.projectId === playtestCharId
      ? loadedOtherRuntime
      : activeCharacterRuntime

  const playtestBackdrop: PlayableSceneBackdrop = useMemo(() => {
    if (playtestBgMode === 'tile' && scene.tileUrl) {
      return { kind: 'tile', tileUrl: scene.tileUrl, isPixelStyle }
    }
    if (playtestBgMode === 'master' && scene.masterUrl) {
      return { kind: 'master_image', imageUrl: scene.masterUrl, isPixelStyle }
    }
    if (scene.layers.length > 0) {
      return { kind: 'scene_layers', layers: scene.layers, isPixelStyle }
    }
    if (scene.tileUrl) {
      return { kind: 'tile', tileUrl: scene.tileUrl, isPixelStyle }
    }
    return { kind: 'master_image', imageUrl: scene.masterUrl || '', isPixelStyle }
  }, [playtestBgMode, scene.tileUrl, scene.masterUrl, scene.layers, isPixelStyle])

  const updateLayer = (layerId: string, patch: Partial<SceneLayerAsset>) => {
    const nextLayers = scene.layers.map((l) => (l.id === layerId ? { ...l, ...patch } : l))
    const nextScene = { ...scene, layers: nextLayers }
    onUpdateSceneLocal(nextScene)
    if (scene.id) {
      void onPersistScene(nextScene)
    }
  }

  const moveLayerOrder = (layerId: string, delta: -1 | 1) => {
    const idx = scene.layers.findIndex((l) => l.id === layerId)
    if (idx < 0) return
    const targetIdx = idx + delta
    if (targetIdx < 0 || targetIdx >= scene.layers.length) return
    // Keep opaque Layer 0 pinned at the back so transparent layers never drop behind the opaque plate
    if (scene.layers[idx].isOpaque || scene.layers[targetIdx].isOpaque) return
    const next = [...scene.layers]
    const [moved] = next.splice(idx, 1)
    next.splice(targetIdx, 0, moved)
    const reindexed = next.map((l, i) => ({ ...l, index: i }))
    const nextScene = { ...scene, layers: reindexed }
    onUpdateSceneLocal(nextScene)
    if (scene.id) {
      void onPersistScene(nextScene)
    }
  }

  const handleDownloadSceneManifest = () => {
    const manifest = {
      id: scene.id,
      name: scene.name,
      stylePackId: scene.stylePackId,
      aspectRatio: scene.aspectRatio,
      masterFile: scene.masterFile || null,
      tileFile: scene.tileFile || null,
      layers: scene.layers.map((l) => ({
        id: l.id,
        index: l.index,
        label: l.label,
        role: l.role,
        file: l.file,
        isOpaque: l.isOpaque,
        parallaxSpeed: l.parallaxSpeed,
        inFrontOfCharacter: l.inFrontOfCharacter,
      })),
      props: scene.props.map((p) => ({ id: p.id, name: p.name, file: p.file })),
    }
    const blob = new Blob([JSON.stringify(manifest, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    triggerUrlDownload(url, `${scene.id || 'scene'}_manifest.json`)
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  const handleSyncExportAll = async () => {
    if (!onSyncExportScene) return
    const files: SyncExportFilePayload[] = []
    if (scene.masterUrl) {
      files.push({
        relativePath: 'master_scene.png',
        encoding: 'base64',
        content: await fetchImageBase64(scene.masterUrl),
      })
    }
    if (scene.tileUrl) {
      files.push({
        relativePath: 'ground_tile.png',
        encoding: 'base64',
        content: await fetchImageBase64(scene.tileUrl),
      })
    }
    if (scene.autoTile?.imageUrl) {
      files.push({
        relativePath: 'auto_tile.png',
        encoding: 'base64',
        content: await fetchImageBase64(scene.autoTile.imageUrl),
      })
    }
    for (const l of scene.layers) {
      if (!l.imageUrl) continue
      files.push({
        relativePath: `layers/${l.id}.png`,
        encoding: 'base64',
        content: await fetchImageBase64(l.imageUrl),
      })
    }
    for (const p of scene.props) {
      if (!p.imageUrl) continue
      files.push({
        relativePath: `props/${p.id}.png`,
        encoding: 'base64',
        content: await fetchImageBase64(p.imageUrl),
      })
    }
    files.push({
      relativePath: 'scene_manifest.json',
      encoding: 'utf8',
      content: JSON.stringify(
        {
          id: scene.id,
          name: scene.name,
          aspectRatio: scene.aspectRatio,
          layers: scene.layers.map(({ imageUrl: _u, ...rest }) => rest),
          props: scene.props.map(({ imageUrl: _u, ...rest }) => rest),
        },
        null,
        2
      ),
    })
    await onSyncExportScene(files, `scene_${scene.id || 'custom'}`)
  }

  const handleDownloadLayeredPsd = async () => {
    const validLayers = scene.layers.filter((l) => Boolean(l.imageUrl))
    if (validLayers.length === 0) return
    setExportingPsd(true)
    try {
      const loadImg = (url: string) =>
        new Promise<HTMLImageElement>((resolve, reject) => {
          const im = new Image()
          im.crossOrigin = 'anonymous'
          im.onload = () => resolve(im)
          im.onerror = () => reject(new Error(`读取图层失败: ${url}`))
          im.src = url
        })

      const loaded = await Promise.all(
        validLayers.map(async (layer) => ({
          layer,
          img: await loadImg(layer.imageUrl!),
        }))
      )
      const w = loaded[0].img.naturalWidth || loaded[0].img.width
      const h = loaded[0].img.naturalHeight || loaded[0].img.height
      const canvas = document.createElement('canvas')
      canvas.width = w
      canvas.height = h
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error('浏览器不支持 2D Canvas')

      const psdLayers: PsdLayerInput[] = loaded.map(({ layer, img }) => {
        ctx.clearRect(0, 0, w, h)
        ctx.drawImage(img, 0, 0, w, h)
        const imgData = ctx.getImageData(0, 0, w, h)
        return {
          name: `L${layer.index}_${layer.label}`,
          visible: layer.visible,
          opacity: 255,
          rgba: new Uint8Array(imgData.data.buffer, imgData.data.byteOffset, imgData.data.byteLength),
        }
      })

      const psdBytes = encodeLayeredPsd(w, h, psdLayers)
      const blob = new Blob([new Uint8Array(psdBytes)], { type: 'image/vnd.adobe.photoshop' })
      const url = URL.createObjectURL(blob)
      triggerUrlDownload(url, `${scene.id || 'scene'}_layers.psd`)
      setTimeout(() => URL.revokeObjectURL(url), 1500)
    } finally {
      setExportingPsd(false)
    }
  }

  return (
    <div className="space-y-5">
      {demoMode && (
        <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200">
          当前为「演示模式」，可本地预览已有场景图层、3×3 地砖平铺与 WASD 角色入景试跑；若要调用 Gemini
          AI 生成新场景或一键拆图，请切回左侧导航栏「AI 实时」。
        </div>
      )}

      {/* ==================== STEP 1: MASTER SCENE & SEAMLESS GROUND TILE ==================== */}
      {activeStep === 'concept' && (
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
          {/* Left Column: Controls */}
          <section className="space-y-4 rounded-xl border border-slate-800/90 bg-[#111622] p-4 xl:col-span-5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <MapIcon className="h-4 w-4 text-emerald-300" aria-hidden="true" />
                <h1 className="text-sm font-semibold text-white">整图场景定调 & 无缝地砖</h1>
              </div>
              {scene.id &&
                (confirmDeleteScene ? (
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmDeleteScene(false)
                      void onDeleteScene(scene.id)
                    }}
                    onBlur={() => setConfirmDeleteScene(false)}
                    className="cursor-pointer rounded bg-rose-500 px-2 py-0.5 text-[11px] font-semibold text-white"
                  >
                    确认删除场景?
                  </button>
                ) : (
                  <button
                    type="button"
                    aria-label="删除当前场景"
                    onClick={() => setConfirmDeleteScene(true)}
                    className="cursor-pointer rounded p-1 text-slate-500 hover:bg-rose-500/15 hover:text-rose-300"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                ))}
            </div>

            {/* Name + StylePack Binding */}
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div className="space-y-1">
                <label htmlFor="scene-name-input" className="text-[11px] font-medium text-slate-300">
                  场景名称
                </label>
                <input
                  id="scene-name-input"
                  type="text"
                  value={scene.name}
                  onChange={(e) => onUpdateSceneLocal({ ...scene, name: e.target.value })}
                  onBlur={() => {
                    if (scene.id) void onPersistScene(scene)
                  }}
                  placeholder="例：晨雾翡翠古林"
                  className="w-full rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-white outline-none focus-visible:border-emerald-400"
                />
              </div>
              <div className="space-y-1">
                <span className="block text-[11px] font-medium text-slate-300">
                  项目锁定画风包
                </span>
                <div className="flex items-center justify-between gap-2 rounded-md border border-amber-500/30 bg-amber-950/15 px-2.5 py-1.5 text-xs">
                  <span className="inline-flex min-w-0 items-center gap-1.5 font-medium text-amber-200">
                    <Lock className="h-3 w-3 shrink-0 text-amber-300" aria-hidden="true" />
                    <span className="truncate">
                      {activeStylePack
                        ? `${activeStylePack.name} (${activeStylePack.fusion.artRoute === 'pixel' ? '像素' : '高清2D'})`
                        : '内置演示风格'}
                    </span>
                  </span>
                  {onOpenStyleLab && activeStylePack && (
                    <button
                      type="button"
                      onClick={onOpenStyleLab}
                      className="shrink-0 cursor-pointer text-[10px] font-medium text-amber-300 hover:text-amber-100"
                    >
                      去风格实验室 →
                    </button>
                  )}
                </div>
              </div>
            </div>

            {/* Quick Biome Presets */}
            <div className="space-y-1.5">
              <div className="text-[11px] font-medium text-slate-400">快捷主题模板（一键填入）</div>
              <div className="grid grid-cols-2 gap-1.5">
                {SCENE_BIOME_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() =>
                      onUpdateSceneLocal({
                        ...scene,
                        name: scene.id ? scene.name : preset.label,
                        masterPrompt: preset.masterPrompt,
                        tilePrompt: preset.tilePrompt,
                      })
                    }
                    className="cursor-pointer rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-left transition-colors hover:border-emerald-500/50 hover:bg-emerald-500/8"
                  >
                    <div className="text-[11px] font-semibold text-slate-200">{preset.label}</div>
                    <div className="truncate text-[10px] text-slate-500">{preset.desc}</div>
                  </button>
                ))}
              </div>
            </div>

            {/* Part A: Master Scene Generator */}
            <div className="space-y-2.5 rounded-lg border border-emerald-500/25 bg-[#0D111A] p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-emerald-200">
                  ① 整张场景定调图（供第 2 步一键拆图层）
                </span>
                <div className="flex items-center gap-1 text-[10px]">
                  {(['16:9', '1:1'] as SceneAspectRatio[]).map((ar) => (
                    <button
                      key={ar}
                      type="button"
                      aria-pressed={scene.aspectRatio === ar}
                      onClick={() => onUpdateSceneLocal({ ...scene, aspectRatio: ar })}
                      className={`cursor-pointer rounded border px-2 py-0.5 font-mono ${
                        scene.aspectRatio === ar
                          ? 'border-emerald-400/70 bg-emerald-500/18 text-emerald-100'
                          : 'border-slate-800 bg-[#111622] text-slate-400'
                      }`}
                    >
                      {ar}
                    </button>
                  ))}
                </div>
              </div>
              <textarea
                aria-label="整张场景画面描述"
                rows={3}
                value={scene.masterPrompt}
                onChange={(e) => onUpdateSceneLocal({ ...scene, masterPrompt: e.target.value })}
                placeholder="描述场景的前景可通行地面、中景柱子/古树/建筑、远景层次（系统已自动套用「背景降饱和退让 25%、不含角色」商业规则）"
                className="w-full rounded-md border border-slate-800 bg-[#111622] px-2.5 py-1.5 text-xs leading-relaxed text-slate-100 outline-none focus-visible:border-emerald-400"
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1">
                  {(['1K', '2K', '4K'] as GeminiImageSize[]).map((sz) => (
                    <button
                      key={sz}
                      type="button"
                      aria-pressed={imageSize === sz}
                      onClick={() => onImageSizeChange(sz)}
                      className={`cursor-pointer rounded border px-2 py-0.5 font-mono text-[10px] ${
                        imageSize === sz
                          ? 'border-emerald-400/70 bg-emerald-500/20 text-emerald-100'
                          : 'border-slate-800 bg-[#111622] text-slate-400'
                      }`}
                    >
                      {sz}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  disabled={busy || demoMode || !scene.masterPrompt.trim()}
                  onClick={() =>
                    void onGenerateMaster({
                      prompt: scene.masterPrompt,
                      aspectRatio: scene.aspectRatio,
                      stylePackId: scene.stylePackId,
                      imageSize,
                    })
                  }
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 transition-colors hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {busy ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      <span>{busyLabel || '生成中…'}</span>
                    </>
                  ) : (
                    <>
                      <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>生成整张场景定调图 ({unitCostLabel})</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            {/* Part B: Seamless Ground Tile Generator */}
            <div className="space-y-2.5 rounded-lg border border-cyan-500/25 bg-[#0D111A] p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-cyan-200">
                  ② 无缝拼接地砖（1:1 四边无缝 · 可直接当试玩地面）
                </span>
              </div>
              <textarea
                aria-label="无缝地面材质描述"
                rows={2}
                value={scene.tilePrompt}
                onChange={(e) => onUpdateSceneLocal({ ...scene, tilePrompt: e.target.value })}
                placeholder="例：风化青灰色古石板地面，石缝间点缀克制青苔与细土，低对比退让"
                className="w-full rounded-md border border-slate-800 bg-[#111622] px-2.5 py-1.5 text-xs leading-relaxed text-slate-100 outline-none focus-visible:border-cyan-400"
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-300">
                  <input
                    type="checkbox"
                    checked={matchMasterForTile}
                    onChange={(e) => setMatchMasterForTile(e.target.checked)}
                    className="cursor-pointer accent-cyan-400"
                  />
                  <span>自动对齐上方场景主色调</span>
                </label>
                <button
                  type="button"
                  disabled={busy || demoMode || !scene.tilePrompt.trim()}
                  onClick={() =>
                    void onGenerateTile({
                      prompt: scene.tilePrompt,
                      stylePackId: scene.stylePackId,
                      imageSize,
                      matchMasterScene: matchMasterForTile,
                    }).then(() => setStep1PreviewTab('tile'))
                  }
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-cyan-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 transition-colors hover:bg-cyan-400 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Grid className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>生成无缝地砖 ({unitCostLabel})</span>
                </button>
              </div>
            </div>

            {/* Part C: 3x3 Island Auto-Tile / 3-Tile Side Platform */}
            {onGenerateAutoTile && (
              <div className="space-y-2.5 rounded-lg border border-violet-500/25 bg-[#0D111A] p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-violet-200">
                    ③ 自动砖块套装（3×3 岛屿 / 3 格横版平台）
                  </span>
                  <div className="inline-flex items-center gap-1 rounded border border-slate-800 bg-[#111622] p-0.5 text-[10px]">
                    <button
                      type="button"
                      aria-pressed={autoTileMode === 'island_3x3'}
                      onClick={() => setAutoTileMode('island_3x3')}
                      className={`cursor-pointer rounded px-2 py-0.5 font-medium ${
                        autoTileMode === 'island_3x3'
                          ? 'bg-violet-500/25 text-violet-100'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      3×3 岛屿
                    </button>
                    <button
                      type="button"
                      aria-pressed={autoTileMode === 'platform_3tile'}
                      onClick={() => setAutoTileMode('platform_3tile')}
                      className={`cursor-pointer rounded px-2 py-0.5 font-medium ${
                        autoTileMode === 'platform_3tile'
                          ? 'bg-violet-500/25 text-violet-100'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      3 格横版平台
                    </button>
                  </div>
                </div>
                <input
                  type="text"
                  aria-label="自动砖块或平台材质描述"
                  value={autoTilePrompt}
                  onChange={(e) => setAutoTilePrompt(e.target.value)}
                  placeholder={
                    scene.tilePrompt.trim()
                      ? `留空默认沿用上方地砖描述（${scene.tilePrompt.trim().slice(0, 22)}…）`
                      : autoTileMode === 'platform_3tile'
                        ? '例：长满青苔的古遗迹石质浮空平台，边缘带垂藤与风化岩层'
                        : '例：青绿草皮覆盖的崖岸石台岛屿，外缘带自然泥石峭壁边'
                  }
                  className="w-full rounded-md border border-slate-800 bg-[#111622] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus-visible:border-violet-400"
                />
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[10px] text-slate-500">
                    {autoTileMode === 'platform_3tile'
                      ? '左端帽 | 无缝中段 | 右端帽（自动连通域切齐 3×1）'
                      : '原生透明外沿 9 宫格，支持右侧交互试拼与 Godot TileSet'}
                  </span>
                  <button
                    type="button"
                    disabled={
                      busy ||
                      demoMode ||
                      !(autoTilePrompt.trim() || scene.tilePrompt.trim() || scene.masterPrompt.trim())
                    }
                    onClick={() =>
                      void onGenerateAutoTile({
                        mode: autoTileMode,
                        prompt:
                          autoTilePrompt.trim() ||
                          scene.tilePrompt.trim() ||
                          scene.masterPrompt.trim(),
                        stylePackId: scene.stylePackId,
                        imageSize,
                        matchMasterScene: matchMasterForTile,
                      }).then(() => setStep1PreviewTab('auto_tile'))
                    }
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-violet-500 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-violet-400 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <Layers className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>
                      生成{autoTileMode === 'platform_3tile' ? '3 格平台' : '3×3 自动砖'} ({unitCostLabel})
                    </span>
                  </button>
                </div>
              </div>
            )}
          </section>

          {/* Right Column: Master Scene Preview & 3x3 Seamless Tile Seam Checker */}
          <section className="space-y-4 rounded-xl border border-slate-800/90 bg-[#111622] p-4 xl:col-span-7">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-[#0D111A] p-0.5 text-xs">
                <button
                  type="button"
                  aria-pressed={step1PreviewTab === 'master'}
                  onClick={() => setStep1PreviewTab('master')}
                  className={`cursor-pointer rounded-md px-3 py-1 font-medium transition-colors ${
                    step1PreviewTab === 'master'
                      ? 'bg-emerald-500/20 text-emerald-100'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  整张场景定调图 {scene.masterUrl ? '✓' : ''}
                </button>
                <button
                  type="button"
                  aria-pressed={step1PreviewTab === 'tile'}
                  onClick={() => setStep1PreviewTab('tile')}
                  className={`cursor-pointer rounded-md px-3 py-1 font-medium transition-colors ${
                    step1PreviewTab === 'tile'
                      ? 'bg-cyan-500/20 text-cyan-100'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  无缝地砖 3×3 ($0) {scene.tileUrl ? '✓' : ''}
                </button>
                <button
                  type="button"
                  aria-pressed={step1PreviewTab === 'auto_tile'}
                  onClick={() => setStep1PreviewTab('auto_tile')}
                  className={`cursor-pointer rounded-md px-3 py-1 font-medium transition-colors ${
                    step1PreviewTab === 'auto_tile'
                      ? 'bg-violet-500/20 text-violet-100'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  自动砖试拼 ($0) {scene.autoTile?.imageUrl ? '✓' : ''}
                </button>
              </div>

              <div className="flex items-center gap-2">
                {step1PreviewTab === 'tile' && scene.tileUrl && (
                  <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-300">
                    <input
                      type="checkbox"
                      checked={showTileSeamGrid}
                      onChange={(e) => setShowTileSeamGrid(e.target.checked)}
                      className="cursor-pointer accent-cyan-400"
                    />
                    <span>显示拼缝参考线</span>
                  </label>
                )}
                <button
                  type="button"
                  disabled={!scene.masterUrl}
                  onClick={() => onStepChange('decompose')}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-emerald-500/45 bg-emerald-500/15 px-3 py-1 text-xs font-semibold text-emerald-200 transition-colors hover:bg-emerald-500/25 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <span>下一步：一键多图层拆解</span>
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>

            {step1PreviewTab === 'master' ? (
              scene.masterUrl ? (
                <div className="space-y-3">
                  <div className="overflow-hidden rounded-lg border border-slate-800 bg-[#090C12]">
                    <img
                      src={scene.masterUrl}
                      alt={scene.name}
                      decoding="async"
                      className={`mx-auto max-h-[430px] w-full object-contain ${
                        isPixelStyle ? 'pixel-crisp' : ''
                      }`}
                    />
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
                    <span>
                      提示：先确认整体光影、构图和前景地面够不够宽敞，满意后去第 2 步「一键拆出透明多层」。
                    </span>
                    <button
                      type="button"
                      onClick={() => triggerUrlDownload(scene.masterUrl!, `${scene.id}_master.png`)}
                      className="inline-flex cursor-pointer items-center gap-1 rounded border border-slate-700 bg-[#0D111A] px-2.5 py-1 text-[11px] text-slate-200 hover:border-emerald-400/50"
                    >
                      <Download className="h-3 w-3" aria-hidden="true" />
                      <span>下载定调原图</span>
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex min-h-[380px] flex-col items-center justify-center rounded-lg border border-dashed border-slate-800 bg-[#0D111A] p-6 text-center">
                  <ImageIcon className="h-10 w-10 text-slate-600" aria-hidden="true" />
                  <p className="mt-2 text-xs font-medium text-slate-200">
                    先在左侧选一个主题模板或输入场景描述，生成「整张场景定调图」
                  </p>
                  <p className="mt-1 max-w-md text-[11px] text-slate-500">
                    一图定全关光影与透视，下一步可直接用 Nano Banana 3 原生多图层拆解出透明前景/建筑与干净底层。
                  </p>
                </div>
              )
            ) : step1PreviewTab === 'tile' ? (
              scene.tileUrl ? (
              <div className="space-y-3">
                <div className="relative mx-auto aspect-square max-h-[430px] w-full max-w-[430px] overflow-hidden rounded-lg border border-slate-800">
                  <div
                    className={`grid h-full w-full grid-cols-3 grid-rows-3 ${
                      isPixelStyle ? 'pixel-crisp' : ''
                    }`}
                  >
                    {Array.from({ length: 9 }).map((_, idx) => (
                      <div
                        key={idx}
                        className={`relative h-full w-full overflow-hidden ${
                          showTileSeamGrid ? 'border border-cyan-400/35' : ''
                        }`}
                      >
                        <img
                          src={scene.tileUrl}
                          alt={`无缝地砖预览 ${idx + 1}`}
                          decoding="async"
                          className="h-full w-full object-cover"
                        />
                      </div>
                    ))}
                  </div>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
                  <div className="flex flex-wrap items-center gap-2">
                    {scene.tileSeamMetrics ? (
                      <span
                        title={`左右接缝比 ${scene.tileSeamMetrics.scoreX.toFixed(2)} · 上下接缝比 ${scene.tileSeamMetrics.scoreY.toFixed(2)}（越接近 1.0 越无缝，≤ 1.6 为通过）`}
                        className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold ${
                          scene.tileSeamMetrics.verdict === 'seamless'
                            ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200'
                            : scene.tileSeamMetrics.verdict === 'minor_seam'
                              ? 'border-amber-500/40 bg-amber-500/15 text-amber-200'
                              : 'border-rose-500/45 bg-rose-500/15 text-rose-200'
                        }`}
                      >
                        <span>
                          接缝比 {scene.tileSeamMetrics.overallScore.toFixed(2)} (X:{scene.tileSeamMetrics.scoreX.toFixed(1)} / Y:{scene.tileSeamMetrics.scoreY.toFixed(1)})
                        </span>
                        <span>·</span>
                        <span>
                          {scene.tileSeamMetrics.verdict === 'seamless'
                            ? '无缝通过'
                            : scene.tileSeamMetrics.verdict === 'minor_seam'
                              ? '轻微拼缝'
                              : '明显拼缝'}
                        </span>
                      </span>
                    ) : (
                      <span>3×3 真实平铺验收：关闭拼缝参考线后应看不到明显格子接缝。</span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {onMendTileSeam && (
                      <button
                        type="button"
                        disabled={busy || demoMode}
                        title="半格偏移把外缘拼缝移到画面正中，仅修复中心十字缝并 100% 锁定外缘像素后移回"
                        onClick={() => void onMendTileSeam({ axis: 'both', imageSize })}
                        className="inline-flex cursor-pointer items-center gap-1 rounded border border-cyan-400/50 bg-cyan-500/15 px-2.5 py-1 text-[11px] font-semibold text-cyan-100 transition-colors hover:bg-cyan-500/25 disabled:cursor-not-allowed disabled:opacity-45"
                      >
                        <Sparkles className="h-3 w-3" aria-hidden="true" />
                        <span>一键半格修缝 ({unitCostLabel})</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => triggerUrlDownload(scene.tileUrl!, `${scene.id}_ground_tile.png`)}
                      className="inline-flex cursor-pointer items-center gap-1 rounded border border-slate-700 bg-[#0D111A] px-2.5 py-1 text-[11px] text-slate-200 hover:border-cyan-400/50"
                    >
                      <Download className="h-3 w-3" aria-hidden="true" />
                      <span>下载无缝地砖 PNG</span>
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <div className="flex min-h-[380px] flex-col items-center justify-center rounded-lg border border-dashed border-slate-800 bg-[#0D111A] p-6 text-center">
                <Grid className="h-10 w-10 text-slate-600" aria-hidden="true" />
                <p className="mt-2 text-xs font-medium text-slate-200">尚未生成无缝地砖</p>
                <p className="mt-1 text-[11px] text-slate-500">
                  点击左侧「生成无缝地砖」后，这里会自动展示 3×3 无缝拼接效果并直接接入角色试玩预览。
                </p>
              </div>
              )
            ) : scene.autoTile?.imageUrl ? (
              <div className="space-y-3">
                <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
                  {/* Raw Auto-Tile Sheet */}
                  <div className="space-y-1.5 md:col-span-5">
                    <div className="flex items-center justify-between text-[11px] text-slate-400">
                      <span>
                        原图切块 ({scene.autoTile.cols}×{scene.autoTile.rows})
                      </span>
                      <span className="font-mono text-[10px] text-violet-300">
                        {scene.autoTile.mode === 'platform_3tile' ? '3 格横版平台' : '3×3 岛屿九宫'}
                      </span>
                    </div>
                    <div className="relative flex aspect-square items-center justify-center overflow-hidden rounded-lg border border-slate-800 pixel-checker p-2">
                      <img
                        src={scene.autoTile.imageUrl}
                        alt={`${scene.name} 自动砖套装`}
                        className={`max-h-full max-w-full object-contain ${
                          isPixelStyle ? 'pixel-crisp' : ''
                        }`}
                      />
                    </div>
                  </div>

                  {/* Interactive $0 Auto-Tile Map Preview */}
                  <div className="space-y-2 md:col-span-7">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                      <span className="font-medium text-violet-200">
                        {scene.autoTile.mode === 'platform_3tile'
                          ? `实时平台拼接试玩（${platformLength} 格）`
                          : '点击任意格子绘制/擦除陆地，实时验 9 宫格自动拼合'}
                      </span>
                      {scene.autoTile.mode === 'platform_3tile' && (
                        <div className="inline-flex items-center gap-1.5 text-[10px] text-slate-300">
                          <span>长度</span>
                          <input
                            type="range"
                            min={3}
                            max={7}
                            value={platformLength}
                            onChange={(e) => setPlatformLength(Number(e.target.value))}
                            className="w-20 cursor-pointer accent-violet-400"
                          />
                          <span className="font-mono tabular-nums">{platformLength}</span>
                        </div>
                      )}
                    </div>

                    <div className="flex min-h-[260px] items-center justify-center rounded-lg border border-slate-800 bg-[#0B111C] p-3">
                      {scene.autoTile.mode === 'platform_3tile' ? (
                        <div className="flex items-center justify-center">
                          {Array.from({ length: platformLength }).map((_, idx) => {
                            const posX =
                              idx === 0 ? '0%' : idx === platformLength - 1 ? '100%' : '50%'
                            return (
                              <div
                                key={idx}
                                className={`h-16 w-16 shrink-0 ${isPixelStyle ? 'pixel-crisp' : ''}`}
                                style={{
                                  backgroundImage: `url("${scene.autoTile!.imageUrl}")`,
                                  backgroundSize: '300% 100%',
                                  backgroundPosition: `${posX} 0%`,
                                  backgroundRepeat: 'no-repeat',
                                }}
                              />
                            )
                          })}
                        </div>
                      ) : (
                        <div className="grid grid-cols-5 gap-0 rounded border border-slate-800/80 bg-[#071525] p-2">
                          {islandPreviewGrid.map((row, r) =>
                            row.map((cell, c) => {
                              const hasT = r > 0 && islandPreviewGrid[r - 1][c] === 1
                              const hasB =
                                r < islandPreviewGrid.length - 1 &&
                                islandPreviewGrid[r + 1][c] === 1
                              const hasL = c > 0 && islandPreviewGrid[r][c - 1] === 1
                              const hasR = c < row.length - 1 && islandPreviewGrid[r][c + 1] === 1
                              const srcCol = !hasL ? 0 : !hasR ? 2 : 1
                              const srcRow = !hasT ? 0 : !hasB ? 2 : 1
                              return (
                                <button
                                  key={`${r}-${c}`}
                                  type="button"
                                  aria-label={`地图格 ${r + 1}-${c + 1} (${cell ? '陆地' : '水面'})`}
                                  onClick={() =>
                                    setIslandPreviewGrid((prev) =>
                                      prev.map((gr, ri) =>
                                        ri === r
                                          ? gr.map((val, ci) => (ci === c ? (val ? 0 : 1) : val))
                                          : gr
                                      )
                                    )
                                  }
                                  className={`h-12 w-12 cursor-pointer transition-opacity hover:opacity-90 ${
                                    cell === 0 ? 'border border-cyan-500/10 bg-cyan-950/25' : ''
                                  } ${isPixelStyle ? 'pixel-crisp' : ''}`}
                                  style={
                                    cell === 1
                                      ? {
                                          backgroundImage: `url("${scene.autoTile!.imageUrl}")`,
                                          backgroundSize: '300% 300%',
                                          backgroundPosition: `${srcCol * 50}% ${srcRow * 50}%`,
                                          backgroundRepeat: 'no-repeat',
                                        }
                                      : undefined
                                  }
                                />
                              )
                            })
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
                  <span>
                    提示：导入 Godot 4 `TileSetAtlasSource` 或 Unity Tile Palette 时按{' '}
                    {scene.autoTile.cols}×{scene.autoTile.rows} 等分切格即可直接刷地图。
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        const cols = scene.autoTile!.cols
                        const rows = scene.autoTile!.rows
                        const tres = `[gd_resource type="TileSet" load_steps=3 format=3]\n\n[ext_resource type="Texture2D" path="res://${scene.id}_auto_tile.png" id="1"]\n\n[sub_resource type="TileSetAtlasSource" id="TileSetAtlasSource_1"]\ntexture = ExtResource("1")\ntexture_region_size = Vector2i(64, 64)\n; Grid: ${cols} columns x ${rows} rows (${scene.autoTile!.mode})\n\n[resource]\ntile_size = Vector2i(64, 64)\nsources/0 = SubResource("TileSetAtlasSource_1")\n`
                        const blob = new Blob([tres], { type: 'text/plain;charset=utf-8' })
                        const url = URL.createObjectURL(blob)
                        triggerUrlDownload(url, `${scene.id}_tileset.tres`)
                        setTimeout(() => URL.revokeObjectURL(url), 1000)
                      }}
                      className="inline-flex cursor-pointer items-center gap-1 rounded border border-violet-500/45 bg-violet-500/15 px-2.5 py-1 text-[11px] font-medium text-violet-100 hover:bg-violet-500/25"
                    >
                      <Download className="h-3 w-3" aria-hidden="true" />
                      <span>导出 Godot TileSet (.tres)</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        triggerUrlDownload(scene.autoTile!.imageUrl!, `${scene.id}_auto_tile.png`)
                      }
                      className="inline-flex cursor-pointer items-center gap-1 rounded border border-slate-700 bg-[#0D111A] px-2.5 py-1 text-[11px] text-slate-200 hover:border-violet-400/50"
                    >
                      <Download className="h-3 w-3" aria-hidden="true" />
                      <span>下载自动砖 PNG</span>
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <div className="flex min-h-[380px] flex-col items-center justify-center rounded-lg border border-dashed border-slate-800 bg-[#0D111A] p-6 text-center">
                <Layers className="h-10 w-10 text-slate-600" aria-hidden="true" />
                <p className="mt-2 text-xs font-medium text-slate-200">
                  尚未生成 3×3 岛屿自动砖或 3 格横版平台
                </p>
                <p className="mt-1 max-w-md text-[11px] text-slate-500">
                  在左侧「③ 自动砖块套装」一键生成后，可在这里免费点击拼装 5×4 岛屿或试拉横版平台长度，并导出 Godot TileSet。
                </p>
              </div>
            )}
          </section>
        </div>
      )}

      {/* ==================== STEP 2: NATIVE MULTI-LAYER DECOMPOSITION & PROP EXTRACTION ==================== */}
      {activeStep === 'decompose' && (
        <div className="space-y-4">
          {/* Top Decomposition Command Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800/90 bg-[#111622] p-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <Layers className="h-4 w-4 text-emerald-300" aria-hidden="true" />
                <h1 className="text-sm font-semibold text-white">
                  2.5D 互斥多图层拆解（先分清单 · 再逐层专抽）
                </h1>
              </div>
              <p className="text-xs text-slate-400">
                先由 Gemini 4 视觉规划互斥归属（整棵树不腰斩、远景与可走地面解绑），再分批（≤3路并发 + 限流保本）逐层专抽原生真透明 PNG，支持 0 偏移回叠验重影与单层重拆。
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-[#0D111A] p-0.5 text-xs">
                {(['auto', 3, 4, 5] as Array<number | 'auto'>).map((cnt) => (
                  <button
                    key={String(cnt)}
                    type="button"
                    aria-pressed={decomposeCount === cnt}
                    onClick={() => setDecomposeCount(cnt)}
                    className={`cursor-pointer rounded px-2.5 py-1 text-[11px] font-medium ${
                      decomposeCount === cnt
                        ? 'bg-emerald-500/20 text-emerald-100'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {cnt === 'auto' ? '智能 (3–5层)' : `拆 ${cnt} 层`}
                  </button>
                ))}
              </div>
              <button
                type="button"
                disabled={busy || demoMode || !scene.masterUrl}
                onClick={() =>
                  void onDecomposeLayers({ layerCount: decomposeCount, imageSize })
                }
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-slate-950 transition-colors hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {busy ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    <span>{busyLabel || '正在多图层拆解…'}</span>
                  </>
                ) : (
                  <>
                    <Layers className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>一键互斥拆图层 ({decomposeCostLabel})</span>
                  </>
                )}
              </button>
              <button
                type="button"
                disabled={!scene.masterUrl && !scene.tileUrl}
                onClick={() => onStepChange('playtest')}
                className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-cyan-500/45 bg-cyan-500/15 px-3 py-2 text-xs font-semibold text-cyan-100 hover:bg-cyan-500/25 disabled:opacity-45"
              >
                <span>下一步：角色入景试跑</span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>

          {/* Vision + Deterministic Pixel Audit Banner */}
          {(scene.lastAudit || scene.layers.length > 0) && (
            <div
              className={`space-y-2 rounded-lg border p-3 text-xs ${
                !scene.lastAudit
                  ? 'border-slate-800 bg-[#111622]'
                  : scene.lastAudit.passed
                    ? 'border-emerald-500/35 bg-emerald-500/8'
                    : 'border-amber-500/45 bg-amber-500/10'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-slate-100">
                  {scene.lastAudit?.passed ? (
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-300" aria-hidden="true" />
                  ) : scene.lastAudit ? (
                    <AlertTriangle className="h-4 w-4 shrink-0 text-amber-300" aria-hidden="true" />
                  ) : (
                    <ShieldCheck className="h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
                  )}
                  <span className="font-semibold">场景像素重叠与可读性体检：</span>
                  <span className="text-slate-200">
                    {scene.lastAudit?.summary || '点击右侧按钮可免费计算层间像素重叠率与 0 偏移回叠图。'}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] tabular-nums">
                  {scene.lastAudit && (
                    <>
                      <span className="rounded bg-slate-950/75 px-2 py-0.5 text-emerald-200">
                        画风一致 {scene.lastAudit.styleCohesionScore}
                      </span>
                      <span className="rounded bg-slate-950/75 px-2 py-0.5 text-cyan-200">
                        角色退让 {scene.lastAudit.figureGroundScore}
                      </span>
                      <span className="rounded bg-slate-950/75 px-2 py-0.5 text-violet-200">
                        拆层纯净 {scene.lastAudit.layerCleanlinessScore}
                      </span>
                      {scene.lastAudit.pixelMetrics && (
                        <>
                          <span
                            className={`rounded bg-slate-950/75 px-2 py-0.5 ${
                              scene.lastAudit.pixelMetrics.maxPairOverlapRatio > 0.14
                                ? 'text-rose-300'
                                : scene.lastAudit.pixelMetrics.maxPairOverlapRatio > 0.1
                                  ? 'text-amber-300'
                                  : 'text-emerald-300'
                            }`}
                          >
                            最高重叠 {Math.round(scene.lastAudit.pixelMetrics.maxPairOverlapRatio * 100)}%
                          </span>
                          {scene.lastAudit.pixelMetrics.recompositeDiffRatio !== null && (
                            <span className="rounded bg-slate-950/75 px-2 py-0.5 text-slate-300">
                              回叠偏差 {Math.round(scene.lastAudit.pixelMetrics.recompositeDiffRatio * 100)}%
                              {scene.lastAudit.pixelMetrics.opticalAnchoringApplied &&
                              typeof scene.lastAudit.pixelMetrics.rawRecompositeDiffRatio === 'number' &&
                              scene.lastAudit.pixelMetrics.rawRecompositeDiffRatio >
                                scene.lastAudit.pixelMetrics.recompositeDiffRatio + 0.004
                                ? ` (锚定前 ${Math.round(scene.lastAudit.pixelMetrics.rawRecompositeDiffRatio * 100)}%)`
                                : ''}
                            </span>
                          )}
                          {scene.lastAudit.pixelMetrics.opticalAnchoringApplied && (
                            <span className="rounded bg-emerald-500/15 px-2 py-0.5 text-emerald-200">
                              已光学锚定
                            </span>
                          )}
                          {scene.lastAudit.pixelMetrics.semanticGateApplied && (
                            <span className="rounded bg-indigo-500/18 px-2 py-0.5 text-indigo-200">
                              已语义门控
                            </span>
                          )}
                        </>
                      )}
                    </>
                  )}
                  {onRecomputeAudit && scene.layers.length > 0 && scene.id && (
                    <>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void onRecomputeAudit({ applyOpticalAnchoring: false })}
                        className="inline-flex cursor-pointer items-center gap-1 rounded border border-slate-700 bg-[#0D111A] px-2 py-0.5 font-sans text-[10px] text-slate-200 hover:border-cyan-400/60 hover:text-cyan-200 disabled:opacity-50"
                      >
                        <RefreshCw className="h-3 w-3" aria-hidden="true" />
                        <span>像素体检 ($0)</span>
                      </button>
                      <button
                        type="button"
                        disabled={busy || !scene.masterUrl}
                        title="免费在本地计算各层平滑光照/色偏场并贴回定调原图，不把缺失前景印到底图上 ($0)"
                        onClick={() => void onRecomputeAudit({ applyOpticalAnchoring: true })}
                        className="inline-flex cursor-pointer items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 font-sans text-[10px] text-emerald-200 hover:bg-emerald-500/20 disabled:opacity-45"
                      >
                        <Sparkles className="h-3 w-3" aria-hidden="true" />
                        <span>光学锚定 ($0)</span>
                      </button>
                    </>
                  )}
                </div>
              </div>
              {scene.lastAudit && scene.lastAudit.suggestions.length > 0 && (
                <ul className="space-y-0.5 pl-6 text-[11px] text-slate-300 list-disc">
                  {scene.lastAudit.suggestions.slice(0, 4).map((tip, i) => (
                    <li key={i}>{tip}</li>
                  ))}
                </ul>
              )}
              {scene.lastAudit?.autoActions &&
                scene.lastAudit.autoActions.length > 0 &&
                onRegenerateLayer && (
                  <div className="flex flex-wrap items-center gap-2 pt-1 pl-6">
                    <span className="text-[10px] font-medium text-amber-200/90">
                      定位修复建议：
                    </span>
                    {scene.lastAudit.autoActions.slice(0, 3).map((act, idx) => (
                      <button
                        key={`${act.layerId}-${idx}`}
                        type="button"
                        disabled={busy}
                        title={act.instruction}
                        onClick={() =>
                          void onRegenerateLayer({
                            layerId: act.layerId,
                            userInstruction: act.instruction,
                            imageSize,
                          })
                        }
                        className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-amber-400/45 bg-amber-500/12 px-2.5 py-1 text-[11px] font-medium text-amber-100 hover:bg-amber-500/22 disabled:opacity-45"
                      >
                        <RefreshCw className="h-3 w-3" aria-hidden="true" />
                        <span>
                          一键修复：{act.layerLabel}（{act.reason}）
                        </span>
                      </button>
                    ))}
                  </div>
                )}
            </div>
          )}

          {/* Main Split: Parallax Composite Stage (Left) + Layer Stack & Prop Extractor (Right) */}
          <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
            {/* Left: Interactive Parallax / 0-Offset Re-Composite / Master Stage */}
            <section className="space-y-3 rounded-xl border border-slate-800/90 bg-[#111622] p-4 xl:col-span-7">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-semibold text-white">
                    {soloLayerId
                      ? `单层透明体检：${scene.layers.find((l) => l.id === soloLayerId)?.label || soloLayerId}`
                      : stageViewMode === 'recomposite'
                        ? '0 偏移原位回叠体检（检错位与漏拆）'
                        : stageViewMode === 'heatmap'
                        ? '5× 差异热力图三联对比（左原图 · 中回叠 · 右 5× 差异）'
                        : stageViewMode === 'partseg'
                          ? 'Stage 0 语义分区图（硬锁每层像素归属边界）'
                          : stageViewMode === 'master'
                            ? '定调原图参照（快速 A/B 对比）'
                            : '实时 2.5D 视差叠层预览（防露边 · $0）'}
                  </span>
                  {soloLayerId ? (
                    <button
                      type="button"
                      onClick={() => setSoloLayerId(null)}
                      className="cursor-pointer rounded bg-cyan-500/20 px-2 py-0.5 text-[10px] font-semibold text-cyan-200"
                    >
                      返回全层合成
                    </button>
                  ) : (
                    scene.layers.length > 0 && (
                      <div className="inline-flex items-center gap-0.5 rounded-md border border-slate-800 bg-[#0D111A] p-0.5 text-[10px]">
                        {(
                          [
                            ['parallax', '2.5D 视差'],
                            ['recomposite', '0偏移回叠'],
                            ['heatmap', '5×热力图'],
                            ['partseg', '语义分区'],
                            ['master', '定调原图'],
                          ] as const
                        ).map(([modeId, modeLabel]) => (
                          <button
                            key={modeId}
                            type="button"
                            disabled={
                              (modeId === 'master' && !scene.masterUrl) ||
                              (modeId === 'heatmap' && !scene.diffHeatmapUrl) ||
                              (modeId === 'partseg' && !scene.partSegUrl)
                            }
                            aria-pressed={stageViewMode === modeId}
                            onClick={() => {
                              if (modeId !== 'parallax' && autoPan) setAutoPan(false)
                              setStageViewMode(modeId)
                            }}
                            className={`cursor-pointer rounded px-2 py-0.5 font-medium disabled:opacity-40 ${
                              stageViewMode === modeId
                                ? modeId === 'heatmap'
                                  ? 'bg-amber-500/20 text-amber-100'
                                  : modeId === 'partseg'
                                    ? 'bg-indigo-500/25 text-indigo-100'
                                    : 'bg-emerald-500/20 text-emerald-100'
                                : 'text-slate-400 hover:text-slate-200'
                            }`}
                          >
                            {modeLabel}
                          </button>
                        ))}
                      </div>
                    )
                  )}
                </div>

                {scene.layers.length > 0 && !soloLayerId && stageViewMode === 'parallax' && (
                  <div className="flex items-center gap-2.5 text-xs">
                    <button
                      type="button"
                      aria-pressed={autoPan}
                      onClick={() => setAutoPan((v) => !v)}
                      className={`inline-flex cursor-pointer items-center gap-1 rounded border px-2 py-1 text-[11px] font-medium ${
                        autoPan
                          ? 'border-emerald-400/70 bg-emerald-500/20 text-emerald-100'
                          : 'border-slate-700 bg-[#0D111A] text-slate-300 hover:text-white'
                      }`}
                    >
                      {autoPan ? (
                        <Pause className="h-3 w-3" aria-hidden="true" />
                      ) : (
                        <Play className="h-3 w-3" aria-hidden="true" />
                      )}
                      <span>{autoPan ? '暂停巡航' : '2.5D 微动巡航'}</span>
                    </button>
                    <label className="flex items-center gap-1.5 text-[11px] text-slate-400">
                      <span>镜头平移</span>
                      <input
                        ref={parallaxSliderRef}
                        type="range"
                        aria-label="视差镜头水平平移"
                        min={-100}
                        max={100}
                        defaultValue={0}
                        onChange={(e) => {
                          if (autoPan) setAutoPan(false)
                          applyParallaxCamera(Number(e.target.value), false)
                        }}
                        className="w-24"
                      />
                    </label>
                  </div>
                )}
              </div>

              <div
                ref={parallaxStageRef}
                className={`pf-contain-widget relative overflow-hidden rounded-lg border border-slate-800 pixel-checker-sm ${
                  scene.aspectRatio === '1:1' ? 'mx-auto aspect-square max-h-[430px]' : 'aspect-video'
                }`}
              >
                {scene.layers.length > 0 ? (
                  soloLayerId ? (
                    (() => {
                      const target = scene.layers.find((l) => l.id === soloLayerId)
                      return target?.imageUrl ? (
                        <img
                          src={target.imageUrl}
                          alt={target.label}
                          decoding="async"
                          className={`h-full w-full object-contain ${
                            isPixelStyle ? 'pixel-crisp' : ''
                          }`}
                        />
                      ) : null
                    })()
                  ) : stageViewMode === 'heatmap' && scene.diffHeatmapUrl ? (
                    <div className="relative flex h-full w-full items-center justify-center bg-[#090C12] p-2">
                      <img
                        src={scene.diffHeatmapUrl}
                        alt="5× 差异热力图三联对比"
                        decoding="async"
                        className="max-h-full max-w-full object-contain"
                      />
                      <div className="pointer-events-none absolute right-2 bottom-2 left-2 flex flex-wrap items-center justify-between gap-2 rounded bg-slate-950/80 px-2.5 py-1 text-[10px] text-slate-300">
                        <span>左：定调原图 ｜ 中：0 偏移回叠 ｜ 右：5× 差异热力图</span>
                        <span className="text-amber-300">黑 = 完美吻合 · 亮黄/白 = 错位或漏拆</span>
                      </div>
                    </div>
                  ) : stageViewMode === 'partseg' && scene.partSegUrl ? (
                    <div className="relative flex h-full w-full items-center justify-center bg-[#090C12]">
                      <img
                        src={scene.partSegUrl}
                        alt="Stage 0 语义分区图"
                        decoding="async"
                        className="h-full w-full object-cover"
                      />
                      <div className="pointer-events-none absolute right-2 bottom-2 left-2 flex flex-wrap items-center gap-2 rounded bg-slate-950/85 px-2.5 py-1.5 text-[10px] text-slate-200">
                        {scene.layers.map((l) => (
                          <span key={l.id} className="inline-flex items-center gap-1">
                            <span
                              className="inline-block h-2.5 w-2.5 rounded-sm border border-white/25"
                              style={{ backgroundColor: l.semanticColorHex || '#64748B' }}
                            />
                            <span>{l.label}</span>
                          </span>
                        ))}
                      </div>
                    </div>
                  ) : stageViewMode === 'master' && scene.masterUrl ? (
                    <img
                      src={scene.masterUrl}
                      alt={scene.name}
                      decoding="async"
                      className={`h-full w-full object-cover ${
                        isPixelStyle ? 'pixel-crisp' : ''
                      }`}
                    />
                  ) : stageViewMode === 'recomposite' ? (
                    scene.layers.map((layer) => {
                      if (!layer.visible || !layer.imageUrl) return null
                      return (
                        <img
                          key={layer.id}
                          src={layer.imageUrl}
                          alt={layer.label}
                          decoding="async"
                          className={`pointer-events-none absolute inset-0 h-full w-full object-cover ${
                            isPixelStyle ? 'pixel-crisp' : ''
                          }`}
                        />
                      )
                    })
                  ) : (
                    scene.layers.map((layer) => {
                      if (!layer.visible || !layer.imageUrl) return null
                      const initialTransform = computeLayerTransform(
                        layer,
                        parallaxCameraXRef.current,
                        scene.layers
                      )
                      return (
                        <img
                          key={layer.id}
                          ref={(node) => {
                            if (node) parallaxLayerImgRefs.current[layer.id] = node
                            else delete parallaxLayerImgRefs.current[layer.id]
                          }}
                          src={layer.imageUrl}
                          alt={layer.label}
                          decoding="async"
                          style={{
                            transform: initialTransform,
                            willChange: autoPan ? 'transform' : undefined,
                          }}
                          className={`pointer-events-none absolute inset-0 h-full w-full object-cover ${
                            isPixelStyle ? 'pixel-crisp' : ''
                          }`}
                        />
                      )
                    })
                  )
                ) : scene.masterUrl ? (
                  <div className="relative h-full w-full">
                    <img
                      src={scene.masterUrl}
                      alt={scene.name}
                      decoding="async"
                      className="h-full w-full object-cover opacity-55"
                    />
                    <div className="absolute inset-0 flex items-center justify-center bg-slate-950/45 p-4 text-center">
                      <span className="rounded-lg border border-emerald-500/40 bg-slate-950/90 px-4 py-2 text-xs text-emerald-100">
                        点击上方「一键互斥拆图层」先做景深规划，再分批拆出像素对齐的透明多层
                      </span>
                    </div>
                  </div>
                ) : (
                  <div className="flex h-full items-center justify-center p-6 text-xs text-slate-400">
                    请先在第 1 步生成「整张场景定调图」。
                  </div>
                )}
              </div>
            </section>

            {/* Right: Layer Stack Inspector + Targeted Single-Object Extraction */}
            <section className="space-y-4 rounded-xl border border-slate-800/90 bg-[#111622] p-4 xl:col-span-5">
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-xs font-semibold text-white">
                    拆解图层栈（{scene.layers.length} 层 · 点击缩略图单层查看）
                  </h2>
                  <div className="flex items-center gap-2">
                    {scene.layers.length > 0 && (
                      <button
                        type="button"
                        disabled={exportingPsd}
                        onClick={() => void handleDownloadLayeredPsd()}
                        title="本地零依赖打包所有拆解图层与合并缩略图为原生分层 .psd（支持 Photoshop / CSP / Krita / Photopea，$0）"
                        className="inline-flex cursor-pointer items-center gap-1 text-[10px] text-emerald-300 hover:text-emerald-200 disabled:opacity-50"
                      >
                        <Download className="h-3 w-3" aria-hidden="true" />
                        <span>{exportingPsd ? '打包 PSD…' : '分层 .psd'}</span>
                      </button>
                    )}
                    {scene.recompositedUrl && (
                      <button
                        type="button"
                        onClick={() =>
                          triggerUrlDownload(scene.recompositedUrl!, `${scene.id}_recomposited.png`)
                        }
                        className="inline-flex cursor-pointer items-center gap-1 text-[10px] text-slate-400 hover:text-cyan-200"
                      >
                        <Download className="h-3 w-3" aria-hidden="true" />
                        <span>回叠图</span>
                      </button>
                    )}
                  </div>
                </div>
                {scene.decompositionPlan?.rationale && (
                  <p className="rounded-md border border-slate-800/80 bg-[#0D111A] px-2.5 py-1.5 text-[11px] leading-relaxed text-slate-400">
                    <span className="font-medium text-emerald-300">分层策略：</span>
                    {scene.decompositionPlan.rationale}
                  </p>
                )}
                {scene.layers.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-slate-800 bg-[#0D111A] p-4 text-center text-xs text-slate-500">
                    尚未拆解图层
                  </div>
                ) : (
                  <div className="space-y-2">
                    {scene.layers.map((layer, layerPos) => {
                      const isSolo = soloLayerId === layer.id
                      const overlapWarn = layerOverlapWarningMap[layer.id]
                      const isBadAlpha = nonTransparentSet.has(layer.id)
                      const isRegenOpen = regenLayerId === layer.id
                      const canMoveUp = !layer.isOpaque && layerPos > 1
                      const canMoveDown = !layer.isOpaque && layerPos < scene.layers.length - 1
                      return (
                        <div
                          key={layer.id}
                          className={`space-y-2 rounded-lg border p-2 transition-colors ${
                            isSolo
                              ? 'border-cyan-400/70 bg-cyan-500/10'
                              : isBadAlpha || (overlapWarn && overlapWarn.ratio > 0.14)
                                ? 'border-amber-500/50 bg-amber-500/6'
                                : 'border-slate-800 bg-[#0D111A]'
                          }`}
                        >
                          <div className="flex items-center gap-2.5">
                            <button
                              type="button"
                              aria-label={`单层查看 ${layer.label}`}
                              onClick={() => setSoloLayerId(isSolo ? null : layer.id)}
                              className="h-12 w-16 shrink-0 cursor-pointer overflow-hidden rounded border border-slate-700 pixel-checker-sm"
                            >
                              {layer.imageUrl && (
                                <img
                                  src={layer.imageUrl}
                                  alt={layer.label}
                                  className="h-full w-full object-cover"
                                />
                              )}
                            </button>

                            <div className="min-w-0 flex-1 space-y-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                                  L{layer.index}
                                </span>
                                <span className="truncate text-xs font-semibold text-slate-100">
                                  {layer.label}
                                </span>
                                {isBadAlpha && (
                                  <span className="rounded bg-rose-500/20 px-1.5 py-0.5 text-[9px] font-semibold text-rose-200">
                                    非透明异常
                                  </span>
                                )}
                                {overlapWarn && (
                                  <span
                                    title={`与「${overlapWarn.peerLabel}」存在 ${Math.round(overlapWarn.ratio * 100)}% 非透明像素重叠`}
                                    className={`rounded px-1.5 py-0.5 font-mono text-[9px] font-semibold ${
                                      overlapWarn.ratio > 0.14
                                        ? 'bg-rose-500/20 text-rose-200'
                                        : 'bg-amber-500/20 text-amber-200'
                                    }`}
                                  >
                                    重叠 {Math.round(overlapWarn.ratio * 100)}%
                                  </span>
                                )}
                              </div>
                              {layer.keepObjects && layer.keepObjects.length > 0 && (
                                <div
                                  title={layer.keepObjects.join(' · ')}
                                  className="truncate text-[10px] text-slate-500"
                                >
                                  归属：{layer.keepObjects.join('、')}
                                </div>
                              )}
                              <div className="flex flex-wrap items-center gap-2 text-[10px] text-slate-400">
                                <span>{SCENE_LAYER_ROLE_LABELS_ZH[layer.role]}</span>
                                <span>
                                  {layer.isOpaque
                                    ? '不透明底图'
                                    : `透明 ${Math.round(layer.transparentRatio * 100)}%`}
                                </span>
                                <label className="flex items-center gap-1">
                                  <span>视差</span>
                                  <input
                                    type="range"
                                    aria-label={`${layer.label} 视差速度`}
                                    min={0.2}
                                    max={1.6}
                                    step={0.05}
                                    value={layer.parallaxSpeed}
                                    onChange={(e) =>
                                      updateLayer(layer.id, { parallaxSpeed: Number(e.target.value) })
                                    }
                                    className="w-14"
                                  />
                                  <span className="font-mono text-emerald-300 tabular-nums">
                                    {layer.parallaxSpeed.toFixed(2)}x
                                  </span>
                                </label>
                              </div>
                            </div>

                            <div className="flex shrink-0 items-center gap-0.5">
                              {!layer.isOpaque && (
                                <>
                                  <button
                                    type="button"
                                    disabled={!canMoveUp}
                                    aria-label={`将 ${layer.label} 向后移一层`}
                                    title="向后一层（放更后面，解决前景缺口遮挡）"
                                    onClick={() => moveLayerOrder(layer.id, -1)}
                                    className="cursor-pointer rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100 disabled:cursor-not-allowed disabled:opacity-25"
                                  >
                                    <ArrowUp className="h-3 w-3" aria-hidden="true" />
                                  </button>
                                  <button
                                    type="button"
                                    disabled={!canMoveDown}
                                    aria-label={`将 ${layer.label} 向前移一层`}
                                    title="向前一层（放更前面）"
                                    onClick={() => moveLayerOrder(layer.id, 1)}
                                    className="cursor-pointer rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100 disabled:cursor-not-allowed disabled:opacity-25"
                                  >
                                    <ArrowDown className="h-3 w-3" aria-hidden="true" />
                                  </button>
                                  <button
                                    type="button"
                                    aria-pressed={layer.inFrontOfCharacter}
                                    title="开启后在角色入景试跑时盖在角色身前（形成遮挡纵深感）"
                                    onClick={() =>
                                      updateLayer(layer.id, {
                                        inFrontOfCharacter: !layer.inFrontOfCharacter,
                                      })
                                    }
                                    className={`cursor-pointer rounded border px-1.5 py-0.5 text-[10px] ${
                                      layer.inFrontOfCharacter
                                        ? 'border-amber-400/60 bg-amber-500/18 text-amber-200'
                                        : 'border-slate-700 bg-[#111622] text-slate-400'
                                    }`}
                                  >
                                    前景遮挡
                                  </button>
                                </>
                              )}
                              {onRegenerateLayer && !demoMode && scene.masterUrl && (
                                <button
                                  type="button"
                                  aria-label={`单层重拆 ${layer.label}`}
                                  title="只重拆这一层（可附微调说明，旧图自动留档）"
                                  onClick={() => {
                                    setRegenLayerId(isRegenOpen ? null : layer.id)
                                    setRegenInstruction('')
                                  }}
                                  className={`cursor-pointer rounded p-1 ${
                                    isRegenOpen
                                      ? 'bg-emerald-500/20 text-emerald-200'
                                      : 'text-slate-300 hover:bg-slate-800 hover:text-emerald-200'
                                  }`}
                                >
                                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                                </button>
                              )}
                              <button
                                type="button"
                                aria-label={layer.visible ? `隐藏 ${layer.label}` : `显示 ${layer.label}`}
                                onClick={() => updateLayer(layer.id, { visible: !layer.visible })}
                                className="cursor-pointer rounded p-1 text-slate-300 hover:bg-slate-800"
                              >
                                {layer.visible ? (
                                  <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                                ) : (
                                  <EyeOff className="h-3.5 w-3.5 text-slate-600" aria-hidden="true" />
                                )}
                              </button>
                              {layer.imageUrl && (
                                <button
                                  type="button"
                                  aria-label={`下载 ${layer.label}`}
                                  onClick={() =>
                                    triggerUrlDownload(layer.imageUrl!, `${scene.id}_${layer.id}.png`)
                                  }
                                  className="cursor-pointer rounded p-1 text-slate-300 hover:bg-slate-800 hover:text-cyan-200"
                                >
                                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                                </button>
                              )}
                            </div>
                          </div>

                          {isRegenOpen && onRegenerateLayer && (
                            <div className="flex items-center gap-1.5 border-t border-slate-800/80 pt-2">
                              <input
                                type="text"
                                aria-label={`单层重拆 ${layer.label} 额外说明`}
                                value={regenInstruction}
                                onChange={(e) => setRegenInstruction(e.target.value)}
                                placeholder="选填微调（例：删掉重复台阶，只保留完整大树和石柱）"
                                className="min-w-0 flex-1 rounded border border-slate-700 bg-[#111622] px-2 py-1 text-[11px] text-white outline-none focus-visible:border-emerald-400"
                              />
                              <button
                                type="button"
                                disabled={busy || demoMode}
                                onClick={() => {
                                  const instruction = regenInstruction.trim() || undefined
                                  setRegenLayerId(null)
                                  setRegenInstruction('')
                                  void onRegenerateLayer({
                                    layerId: layer.id,
                                    userInstruction: instruction,
                                    imageSize,
                                  })
                                }}
                                className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded bg-emerald-500 px-2.5 py-1 text-[11px] font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
                              >
                                <RefreshCw className="h-3 w-3" aria-hidden="true" />
                                <span>重拆 ({unitCostLabel})</span>
                              </button>
                            </div>
                          )}
                        </div>
                      )
                    })}

                    {/* Missing planned layers (e.g. skipped after a 429/503 quota abort) */}
                    {missingPlannedLayers.length > 0 && onRegenerateLayer && (
                      <div className="space-y-1.5 rounded-lg border border-amber-500/40 bg-amber-500/8 p-2.5">
                        <div className="text-[11px] font-semibold text-amber-200">
                          待补齐的规划图层（已保本保留上方成功层，可逐张补抽）：
                        </div>
                        {missingPlannedLayers.map((mp) => (
                          <div
                            key={mp.id}
                            className="flex items-center justify-between gap-2 rounded border border-amber-500/25 bg-[#0D111A] px-2.5 py-1.5 text-[11px]"
                          >
                            <div className="min-w-0">
                              <span className="mr-1.5 font-mono text-[10px] text-amber-300">
                                L{mp.index}
                              </span>
                              <span className="font-medium text-slate-100">{mp.label}</span>
                            </div>
                            <button
                              type="button"
                              disabled={busy || demoMode}
                              onClick={() =>
                                void onRegenerateLayer({ layerId: mp.id, imageSize })
                              }
                              className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded bg-amber-400 px-2 py-0.5 text-[10px] font-semibold text-slate-950 hover:bg-amber-300 disabled:opacity-50"
                            >
                              <RefreshCw className="h-3 w-3" aria-hidden="true" />
                              <span>补抽 ({unitCostLabel})</span>
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Targeted Single (2-Out / Placed) & Batch Circle-Numbered Scene Prop Extractor */}
              <div className="space-y-2.5 border-t border-slate-800/80 pt-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-cyan-200">
                    <Scissors className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>圈选提取场景透明物件（支持双出清背景 & 批量同板拆件）</span>
                  </div>
                  <div className="inline-flex rounded-md border border-slate-800 bg-[#0D111A] p-0.5 text-[10px]">
                    <button
                      type="button"
                      aria-pressed={propExtractMode === 'single'}
                      onClick={() => setPropExtractMode('single')}
                      className={`cursor-pointer rounded px-2 py-0.5 font-semibold ${
                        propExtractMode === 'single'
                          ? 'bg-cyan-500/20 text-cyan-100'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      单件精准/双出
                    </button>
                    <button
                      type="button"
                      aria-pressed={propExtractMode === 'batch'}
                      onClick={() => setPropExtractMode('batch')}
                      className={`cursor-pointer rounded px-2 py-0.5 font-semibold ${
                        propExtractMode === 'batch'
                          ? 'bg-emerald-500/20 text-emerald-100'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      标号批量同板拆 (省8×)
                    </button>
                  </div>
                </div>

                {scene.masterUrl && (
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                      <span className="text-slate-400">
                        {propExtractMode === 'batch'
                          ? '在场景图上点击「标号 1,2,3」或红笔圈出多件物品，1 次调用自动切图全入库'
                          : '可直接红笔圈选场景中的任意物件，无需费力用文字描述位置'}
                      </span>
                      <button
                        type="button"
                        aria-pressed={propCircleOpen}
                        onClick={() => setPropCircleOpen((v) => !v)}
                        className={`cursor-pointer rounded border px-2 py-0.5 text-[10px] font-semibold transition-colors ${
                          propCircleOpen
                            ? 'border-rose-400/60 bg-rose-500/18 text-rose-100'
                            : 'border-slate-700 bg-[#0D111A] text-slate-300 hover:border-rose-400/50'
                        }`}
                      >
                        {propCircleOpen
                          ? propCirclePayload?.hasDrawing
                            ? `已圈选标注${propCirclePayload.badgeCount ? ` (${propCirclePayload.badgeCount}标号)` : ''} · 收起`
                            : '收起红笔圈选画板'
                          : '在主场景图上红笔圈选 / 标号'}
                      </button>
                    </div>
                    {propCircleOpen && (
                      <CanvasMarkupMaskOverlay
                        imageUrl={scene.masterUrl}
                        allowedModes={['markup']}
                        initialMode="markup"
                        pixelCrisp={isPixelStyle}
                        maxHeightClass="max-h-[260px]"
                        hintText={
                          propExtractMode === 'batch'
                            ? '用「标号」依次点击 2–12 个物件，或用红笔画圈；AI 将在 1 张透明合图里按顺序全部拆出并自动切割。'
                            : '用红笔画圈或拉框圈住想提取的单个物件；勾选下方「同步移除背景」可 1 次调用同时拿干净底图+透明件。'
                        }
                        onChange={setPropCirclePayload}
                      />
                    )}
                  </div>
                )}

                {propExtractMode === 'single' ? (
                  <>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <input
                        type="text"
                        aria-label="要提取的场景物件名称"
                        value={propName}
                        onChange={(e) => setPropName(e.target.value)}
                        placeholder={
                          propCirclePayload?.hasDrawing
                            ? '给圈选物件起个入库名（例：石灯笼）'
                            : '例：右侧古树 / 风化石柱'
                        }
                        className="rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-white outline-none focus-visible:border-cyan-400"
                      />
                      <input
                        type="text"
                        aria-label="提取细节说明"
                        value={propHint}
                        onChange={(e) => setPropHint(e.target.value)}
                        placeholder="选填说明（例：补全被遮挡的树根与底座）"
                        className="rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-white outline-none focus-visible:border-cyan-400"
                      />
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-300">
                      <div className="flex flex-wrap items-center gap-3">
                        <label className="inline-flex cursor-pointer items-center gap-1.5">
                          <input
                            type="checkbox"
                            checked={propRemoveFromScene}
                            onChange={(e) => {
                              setPropRemoveFromScene(e.target.checked)
                              if (!e.target.checked) setPropUpdateMaster(false)
                            }}
                            className="cursor-pointer accent-cyan-400"
                          />
                          <span>1 次调用双出：同时从场景移除并补全背后画面</span>
                        </label>
                        {propRemoveFromScene && (
                          <label className="inline-flex cursor-pointer items-center gap-1.5 text-emerald-200">
                            <input
                              type="checkbox"
                              checked={propUpdateMaster}
                              onChange={(e) => setPropUpdateMaster(e.target.checked)}
                              className="cursor-pointer accent-emerald-400"
                            />
                            <span>覆盖更新主场景（自动留档）</span>
                          </label>
                        )}
                      </div>
                      <div className="inline-flex rounded border border-slate-800 bg-[#0D111A] p-0.5 text-[10px]">
                        <button
                          type="button"
                          aria-pressed={propPlacementMode === 'centered'}
                          onClick={() => setPropPlacementMode('centered')}
                          className={`cursor-pointer rounded px-2 py-0.5 ${
                            propPlacementMode === 'centered'
                              ? 'bg-cyan-500/20 text-cyan-100'
                              : 'text-slate-400'
                          }`}
                        >
                          1:1 居中复用
                        </button>
                        <button
                          type="button"
                          aria-pressed={propPlacementMode === 'placed'}
                          onClick={() => setPropPlacementMode('placed')}
                          title="按原场景精确像素坐标与比例原位输出透明图，可直接叠回空场景做寻物/交互物件"
                          className={`cursor-pointer rounded px-2 py-0.5 ${
                            propPlacementMode === 'placed'
                              ? 'bg-amber-500/20 text-amber-100'
                              : 'text-slate-400'
                          }`}
                        >
                          原位坐标对齐
                        </button>
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={
                        busy ||
                        demoMode ||
                        !scene.masterUrl ||
                        (!propName.trim() && !propCirclePayload?.hasDrawing)
                      }
                      onClick={() => {
                        const markupDataUrl =
                          propCircleOpen && propCirclePayload?.hasDrawing
                            ? propCirclePayload.markupDataUrl
                            : null
                        void onExtractProp({
                          propName: propName.trim() || '圈选物件',
                          propHint,
                          imageSize,
                          markupDataUrl,
                          placementMode: propPlacementMode,
                          removeFromBackdrop: propRemoveFromScene,
                          updateSceneMaster: propRemoveFromScene && propUpdateMaster,
                        }).then(() => {
                          setPropName('')
                          setPropHint('')
                          setPropCircleOpen(false)
                          setPropCirclePayload(null)
                        })
                      }}
                      className="inline-flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-cyan-500/45 bg-cyan-500/15 py-1.5 text-xs font-semibold text-cyan-100 hover:bg-cyan-500/25 disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      <Scissors className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>
                        {propRemoveFromScene
                          ? `双出提取透明物件 + 补全背景 (${formatUsdApprox(estimateImageUnitUsd(imageSize) * 1.5)})`
                          : `从场景提取透明物件 (${unitCostLabel})`}
                      </span>
                    </button>
                  </>
                ) : (
                  <>
                    <input
                      type="text"
                      aria-label="批量拆件名称列表"
                      value={batchNamesText}
                      onChange={(e) => setBatchNamesText(e.target.value)}
                      placeholder="按标号顺序列出物件名（逗号分隔，如：古树, 石灯笼, 宝箱, 木桶；已红笔标号时可留空）"
                      className="w-full rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-white outline-none focus-visible:border-emerald-400"
                    />
                    <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-300">
                      <label className="inline-flex cursor-pointer items-center gap-1.5">
                        <input
                          type="checkbox"
                          checked={propRemoveFromScene}
                          onChange={(e) => {
                            setPropRemoveFromScene(e.target.checked)
                            if (!e.target.checked) setPropUpdateMaster(false)
                          }}
                          className="cursor-pointer accent-emerald-400"
                        />
                        <span>同时输出清空全部所选物件的干净场景底图</span>
                      </label>
                      {propRemoveFromScene && (
                        <label className="inline-flex cursor-pointer items-center gap-1.5 text-emerald-200">
                          <input
                            type="checkbox"
                            checked={propUpdateMaster}
                            onChange={(e) => setPropUpdateMaster(e.target.checked)}
                            className="cursor-pointer accent-emerald-400"
                          />
                          <span>覆盖更新主场景</span>
                        </label>
                      )}
                    </div>
                    <button
                      type="button"
                      disabled={
                        busy ||
                        demoMode ||
                        !scene.masterUrl ||
                        !onExtractPropsBatch ||
                        (!batchNamesText.trim() && !propCirclePayload?.hasDrawing)
                      }
                      onClick={() => {
                        if (!onExtractPropsBatch) return
                        const names = batchNamesText
                          .split(/[,，、;\n]+/)
                          .map((s) => s.trim())
                          .filter(Boolean)
                        const markupDataUrl =
                          propCircleOpen && propCirclePayload?.hasDrawing
                            ? propCirclePayload.markupDataUrl
                            : null
                        void onExtractPropsBatch({
                          propNames: names,
                          markupDataUrl,
                          removeFromBackdrop: propRemoveFromScene,
                          updateSceneMaster: propRemoveFromScene && propUpdateMaster,
                          imageSize: '2K',
                        }).then(() => {
                          setBatchNamesText('')
                          setPropCircleOpen(false)
                          setPropCirclePayload(null)
                        })
                      }}
                      className="inline-flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-emerald-500/45 bg-emerald-500/15 py-1.5 text-xs font-semibold text-emerald-100 hover:bg-emerald-500/25 disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      <Scissors className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>
                        1 次同板批量拆件并自动连通域切图入库 (2K · {formatUsdApprox(estimateImageUnitUsd('2K') * (propRemoveFromScene ? 1.5 : 1))})
                      </span>
                    </button>
                  </>
                )}

                {scene.props.length > 0 && (
                  <div className="grid grid-cols-3 gap-2 pt-1">
                    {scene.props.map((prop) => (
                      <div
                        key={prop.id}
                        className="flex flex-col rounded-md border border-slate-800 bg-[#0D111A] p-1.5"
                      >
                        <div className="aspect-square w-full overflow-hidden rounded pixel-checker-sm">
                          {prop.imageUrl && (
                            <img
                              src={prop.imageUrl}
                              alt={prop.name}
                              className="h-full w-full object-contain p-1"
                            />
                          )}
                        </div>
                        <div className="mt-1 flex items-center justify-between gap-1">
                          <span className="truncate text-[10px] font-medium text-slate-200">
                            {prop.name}
                          </span>
                          <div className="flex shrink-0 items-center gap-0.5">
                            {onPromotePropToLibrary && (
                              <button
                                type="button"
                                aria-label={`将 ${prop.name} 转入道具库`}
                                title="一键转入「道具与图标」独立库（$0，可做状态变体与打包导出）"
                                onClick={() => void onPromotePropToLibrary(prop.id)}
                                className="cursor-pointer rounded p-0.5 text-emerald-300/80 hover:bg-emerald-500/15 hover:text-emerald-200"
                              >
                                <PackagePlus className="h-3 w-3" aria-hidden="true" />
                              </button>
                            )}
                            {prop.imageUrl && (
                              <button
                                type="button"
                                aria-label={`下载物件 ${prop.name}`}
                                onClick={() =>
                                  void downloadEquipmentIconPng({
                                    imageUrl: prop.imageUrl!,
                                    filename: `${prop.id}.png`,
                                    size: 256,
                                    rarity: 'none',
                                    pixelCrisp: isPixelStyle,
                                  })
                                }
                                className="cursor-pointer rounded p-0.5 text-slate-400 hover:text-cyan-200"
                              >
                                <Download className="h-3 w-3" aria-hidden="true" />
                              </button>
                            )}
                            {confirmDeletePropId === prop.id ? (
                              <button
                                type="button"
                                onClick={() => {
                                  setConfirmDeletePropId(null)
                                  void onDeleteProp(prop.id)
                                }}
                                onBlur={() => setConfirmDeletePropId(null)}
                                className="cursor-pointer rounded bg-rose-500 px-1 text-[9px] text-white"
                              >
                                删?
                              </button>
                            ) : (
                              <button
                                type="button"
                                aria-label={`删除物件 ${prop.name}`}
                                onClick={() => setConfirmDeletePropId(prop.id)}
                                className="cursor-pointer rounded p-0.5 text-slate-500 hover:text-rose-300"
                              >
                                <Trash2 className="h-3 w-3" aria-hidden="true" />
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </section>
          </div>
        </div>
      )}

      {/* ==================== STEP 3: IN-SCENE CHARACTER PLAYTEST & EXPORT ==================== */}
      {activeStep === 'playtest' && (
        <div className="space-y-4">
          <div className="rounded-xl border border-slate-800/90 bg-[#111622] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-sm font-semibold text-white">
                  角色入景实景试跑（WASD / 方向键自由走动 · 本地 $0）
                </h1>
                <div className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-[#0D111A] p-0.5 text-[11px]">
                  <button
                    type="button"
                    disabled={scene.layers.length === 0}
                    aria-pressed={playtestBgMode === 'layers'}
                    onClick={() => setPlaytestBgMode('layers')}
                    className={`cursor-pointer rounded px-2.5 py-1 font-medium disabled:opacity-40 ${
                      playtestBgMode === 'layers'
                        ? 'bg-emerald-500/20 text-emerald-100'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    多图层视差 ({scene.layers.length})
                  </button>
                  <button
                    type="button"
                    disabled={!scene.tileUrl}
                    aria-pressed={playtestBgMode === 'tile'}
                    onClick={() => setPlaytestBgMode('tile')}
                    className={`cursor-pointer rounded px-2.5 py-1 font-medium disabled:opacity-40 ${
                      playtestBgMode === 'tile'
                        ? 'bg-cyan-500/20 text-cyan-100'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    无缝地砖无限平铺
                  </button>
                  <button
                    type="button"
                    disabled={!scene.masterUrl}
                    aria-pressed={playtestBgMode === 'master'}
                    onClick={() => setPlaytestBgMode('master')}
                    className={`cursor-pointer rounded px-2.5 py-1 font-medium disabled:opacity-40 ${
                      playtestBgMode === 'master'
                        ? 'bg-violet-500/20 text-violet-100'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    整张定调图
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-3 text-xs">
                <label className="flex items-center gap-1.5 text-[11px] text-slate-300">
                  <span>试跑角色</span>
                  <select
                    value={playtestCharId}
                    onChange={(e) => setPlaytestCharId(e.target.value)}
                    className="cursor-pointer rounded border border-slate-700 bg-[#0D111A] px-2 py-1 text-xs text-slate-100"
                  >
                    {playableProjects.length === 0 ? (
                      <option value="">（暂无角色）</option>
                    ) : (
                      playableProjects.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))
                    )}
                  </select>
                </label>

                <label className="flex items-center gap-1.5 text-[11px] text-slate-400">
                  <span>角色比例</span>
                  <input
                    type="range"
                    aria-label="角色比例缩放"
                    min={0.6}
                    max={1.6}
                    step={0.1}
                    value={charScale}
                    onChange={(e) => setCharScale(Number(e.target.value))}
                    className="w-20"
                  />
                  <span className="font-mono text-cyan-300 tabular-nums">
                    {charScale.toFixed(1)}x
                  </span>
                </label>

                <button
                  type="button"
                  aria-pressed={showRulerOverlay}
                  onClick={() => setShowRulerOverlay((v) => !v)}
                  title="在场景画布上叠加 1.0H 标准成人身高线与 PPU 世界地砖网格"
                  className={`inline-flex cursor-pointer items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors ${
                    showRulerOverlay
                      ? 'border-amber-400/65 bg-amber-500/18 text-amber-200'
                      : 'border-slate-700 bg-[#0D111A] text-slate-300 hover:text-white'
                  }`}
                >
                  <Ruler className="h-3 w-3" aria-hidden="true" />
                  <span>1.0H 标尺与网格</span>
                </button>
              </div>
            </div>

            {/* Shared Animated 8-Direction Playable Canvas (same runtime & state machine as Character Workshop!) */}
            {loadingCharRuntime && (
              <div className="flex items-center gap-2 rounded-md border border-cyan-500/30 bg-cyan-500/10 px-3 py-1.5 text-xs text-cyan-200">
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                <span>正在加载该角色的 8 方位锚点与行走/待机/攻击动画帧…</span>
              </div>
            )}
            <PlayableCharacterCanvas
              runtime={effectivePlaytestRuntime}
              backdrop={playtestBackdrop}
              charScale={charScale}
              worldMetrics={worldMetrics}
              sceneHeightHeroes={scene.sceneHeightHeroes}
              tileSpanUnits={scene.tileSpanUnits}
              showRulerOverlay={showRulerOverlay}
              relightMood={allowSceneRelight ? relightMood : 'off'}
              lanternOn={allowSceneRelight ? lanternOn : false}
              relightNormalUrl={allowSceneRelight ? (scene.relightMaps?.normalUrl ?? null) : null}
              relightDepthMetalUrl={
                allowSceneRelight ? (scene.relightMaps?.depthMetalUrl ?? null) : null
              }
              active={activeStep === 'playtest'}
            />

            {/* Zero-Slider HD-2D Real-Time PBR Relighting Mood Bar (Gated by StyleCapabilities.allowSceneRelight) */}
            {!allowSceneRelight ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-[#0D111A] px-3 py-2 text-[11px] text-slate-400">
                <span className="inline-flex items-center gap-1.5">
                  <Lock className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
                  <span>当前风格包未开放「场景 2.5D 法线与实时打光」能力。</span>
                </span>
                {onOpenStyleLab && (
                  <button
                    type="button"
                    onClick={onOpenStyleLab}
                    className="inline-flex cursor-pointer items-center gap-1 font-medium text-amber-300 hover:text-amber-200"
                  >
                    <Palette className="h-3 w-3" aria-hidden="true" />
                    <span>去风格实验室开启 →</span>
                  </button>
                )}
              </div>
            ) : (
            <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-lg border border-amber-500/25 bg-[#0D111A] px-3 py-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[11px] font-semibold text-amber-200">
                  HD-2D 实时打光
                </span>
                <div
                  role="group"
                  aria-label="实时光照氛围预设"
                  className="inline-flex items-center gap-0.5 rounded-full border border-slate-700/80 bg-[#111622] p-0.5 text-[11px]"
                >
                  {RELIGHT_MOOD_ORDER.map((mId) => {
                    const m = RELIGHT_MOOD_PRESETS[mId]
                    const activeMood = relightMood === mId
                    return (
                      <button
                        key={mId}
                        type="button"
                        aria-pressed={activeMood}
                        title={m.shortDesc}
                        onClick={() => setRelightMood(mId)}
                        className={`cursor-pointer rounded-full px-2.5 py-0.5 font-medium transition-colors ${
                          activeMood
                            ? 'bg-amber-500/25 text-amber-100 ring-1 ring-amber-400/60'
                            : 'text-slate-400 hover:text-slate-100'
                        }`}
                      >
                        {m.labelZh}
                      </button>
                    )
                  })}
                  <span aria-hidden="true" className="mx-1 h-3.5 w-px bg-slate-700" />
                  <button
                    type="button"
                    aria-pressed={lanternOn}
                    title="开启跟随鼠标的暖色提灯点光源（开启后自动切入打光模式）"
                    onClick={() => {
                      const next = !lanternOn
                      setLanternOn(next)
                      if (next && relightMood === 'off') setRelightMood('candle')
                    }}
                    className={`cursor-pointer rounded-full px-2.5 py-0.5 font-medium transition-colors ${
                      lanternOn
                        ? 'bg-orange-500/25 text-orange-100 ring-1 ring-orange-400/65'
                        : 'text-slate-300 hover:text-white'
                    }`}
                  >
                    🏮 提灯
                  </button>
                </div>
                <span className="text-[10px] text-slate-400">
                  {scene.relightMaps?.normalUrl && scene.relightMaps?.depthMetalUrl
                    ? '已挂载真实 PBR 法线 + 深度/金属贴图'
                    : '当前为 $0 程序化浮雕预览（可生成真实 PBR 贴图获得精确 3D 阴影）'}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {onGenerateRelightMaps && scene.id && (
                  <button
                    type="button"
                    disabled={busy || demoMode || !scene.masterUrl}
                    title={
                      demoMode
                        ? '演示模式已提供 $0 程序化浮雕预览；切至 AI 实时模式可生成 NB3 真实法线/深度/金属贴图'
                        : '并行生成法线 + 深度 + 金属度 3 通道并压缩为 2 张 PBR 贴图（约 $0.10）'
                    }
                    onClick={() => void onGenerateRelightMaps({ imageSize: '1K' })}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-amber-500/45 bg-amber-500/12 px-2.5 py-1 text-[11px] font-medium text-amber-200 hover:bg-amber-500/22 disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    <Sparkles className="h-3 w-3" aria-hidden="true" />
                    <span>
                      {scene.relightMaps?.normalUrl ? '重生成 PBR 贴图 (~$0.10)' : '生成 PBR 光照贴图 (~$0.10)'}
                    </span>
                  </button>
                )}
                {scene.relightMaps?.normalUrl && (
                  <button
                    type="button"
                    onClick={() =>
                      triggerUrlDownload(scene.relightMaps!.normalUrl!, `${scene.id}_normals.png`)
                    }
                    className="inline-flex cursor-pointer items-center gap-1 rounded border border-slate-700 bg-[#111622] px-2 py-1 text-[10px] text-slate-300 hover:border-cyan-400/50 hover:text-cyan-200"
                  >
                    <Download className="h-3 w-3" aria-hidden="true" />
                    <span>法线图</span>
                  </button>
                )}
                {scene.relightMaps?.depthMetalUrl && (
                  <button
                    type="button"
                    onClick={() =>
                      triggerUrlDownload(
                        scene.relightMaps!.depthMetalUrl!,
                        `${scene.id}_depth_metal.png`
                      )
                    }
                    className="inline-flex cursor-pointer items-center gap-1 rounded border border-slate-700 bg-[#111622] px-2 py-1 text-[10px] text-slate-300 hover:border-cyan-400/50 hover:text-cyan-200"
                  >
                    <Download className="h-3 w-3" aria-hidden="true" />
                    <span>深度/金属</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    const blob = new Blob([buildGodot4Relight2DShader()], { type: 'text/plain' })
                    const url = URL.createObjectURL(blob)
                    triggerUrlDownload(url, 'pixelforge_relight2d.gdshader')
                    setTimeout(() => URL.revokeObjectURL(url), 1000)
                  }}
                  className="inline-flex cursor-pointer items-center gap-1 rounded border border-slate-700 bg-[#111622] px-2 py-1 text-[10px] text-slate-300 hover:border-emerald-400/50 hover:text-emerald-200"
                >
                  <Download className="h-3 w-3" aria-hidden="true" />
                  <span>Godot 着色器</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const blob = new Blob([buildUnityUrpRelight2DShader()], { type: 'text/plain' })
                    const url = URL.createObjectURL(blob)
                    triggerUrlDownload(url, 'PixelForgeRelight2D.shader')
                    setTimeout(() => URL.revokeObjectURL(url), 1000)
                  }}
                  className="inline-flex cursor-pointer items-center gap-1 rounded border border-slate-700 bg-[#111622] px-2 py-1 text-[10px] text-slate-300 hover:border-violet-400/50 hover:text-violet-200"
                >
                  <Download className="h-3 w-3" aria-hidden="true" />
                  <span>Unity 着色器</span>
                </button>
              </div>
            </div>
            )}
          </div>

          {/* Export Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800/90 bg-[#111622] p-4">
            <div>
              <h2 className="text-xs font-semibold text-white">导出场景资产包（本地 $0）</h2>
              <p className="mt-0.5 text-[11px] text-slate-400">
                包含整张定调图、无缝地砖、像素对齐多层 PNG、透明物件及 Godot/Unity 视差配置{' '}
                <code className="rounded bg-slate-800 px-1 py-0.5 font-mono text-[10px] text-slate-200">
                  scene_manifest.json
                </code>
                ；生成的无缝地砖也已自动接入「角色工坊 → 动画试玩预览」地面列表。
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {scene.layers.length > 0 && (
                <button
                  type="button"
                  disabled={exportingPsd}
                  onClick={() => void handleDownloadLayeredPsd()}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-indigo-500/45 bg-indigo-500/12 px-3 py-1.5 text-xs font-medium text-indigo-100 hover:bg-indigo-500/22 disabled:opacity-50"
                >
                  <Layers className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{exportingPsd ? '正在编码分层 PSD…' : '导出分层 .psd ($0)'}</span>
                </button>
              )}
              <button
                type="button"
                onClick={handleDownloadSceneManifest}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-700 bg-[#0D111A] px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-emerald-400/50"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>下载视差清单 JSON</span>
              </button>
              {scene.tileUrl && (
                <button
                  type="button"
                  onClick={() => triggerUrlDownload(scene.tileUrl!, `${scene.id}_ground_tile.png`)}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-700 bg-[#0D111A] px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-cyan-400/50"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>下载无缝地砖</span>
                </button>
              )}
              {onSyncExportScene && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleSyncExportAll()}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
                >
                  <FolderSync className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>一键同步场景包到游戏工程</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
