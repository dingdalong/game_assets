import { useDeferredValue, useEffect, useMemo, useState } from 'react'
import { AlertCircle, X } from 'lucide-react'
import {
  CANONICAL_5,
  DEFAULT_STUDIO_ACTIONS,
  DIRECTIONS_8,
  MIRROR_SOURCE,
  type ActionType,
  type CharacterBible,
  type CharacterConfig,
  type ChromaKeyColor,
  type CostMetrics,
  type Direction8,
  type FrameOffset,
  type ModelSettings,
  type MotionClipMeta,
  type PixelProcessConfig,
  type QAFrameReport,
  type StudioStatusResponse,
} from '@shared/types'
import {
  apiEditMaster,
  apiEvaluateQA,
  apiGenerateMaster,
  apiGenerateSingleAnchor,
  apiGenerateTurnaround,
  apiGenerateWalkStrip,
  fetchMotionLibrary,
  fetchStudioStatus,
} from '@/lib/api'
import type { ExportActionPayload } from '@/lib/exporters'
import { DEMO_PRESETS, generateDemoPack, type DemoPreset } from '@/lib/demoSprites'
import { loadRealAiDemoSuite, REAL_AI_DEMO_IDS } from '@/lib/demoAssetLoader'
import {
  composeSpriteSheet,
  createPixelBuffer,
  mirrorHorizontal,
  processSpriteBatch,
  type PixelBuffer,
} from '@/lib/pixelCore'
import {
  buildProcessed8DirWalk,
  dataUrlToPixelBuffer,
  pixelBufferToDataUrl,
  sliceDataUrlToBuffers,
} from '@/lib/pixelEngine'
import { HeaderBar, type StudioStep } from '@/components/HeaderBar'
import { SettingsModal } from '@/components/SettingsModal'
import { ConceptStage } from '@/components/ConceptStage'
import { TurnaroundStage } from '@/components/TurnaroundStage'
import {
  AnimationStudioStage,
  type CachedDirVideo,
  type DirProgressInfo,
} from '@/components/AnimationStudioStage'

const DEFAULT_CONFIG: CharacterConfig = {
  prompt: DEMO_PRESETS[0].prompt,
  style: DEMO_PRESETS[0].style,
  perspective: 'topdown_34',
  spriteSize: DEMO_PRESETS[0].recommendedSize,
  directionMode: 'mirror_5',
  walkFrameCount: DEMO_PRESETS[0].recommendedFrames,
  walkEngine: DEMO_PRESETS[0].recommendedFrames === 8 ? 'video_omni' : 'keyframe_image',
  videoResolution: '720p',
  sourceRenderMode: 'native_pixel',
  useMultiViewVideoRef: true,
  useMotionTemplate: true,
  referenceImageDataUrl: null,
}

const DEFAULT_PROCESS_CONFIG: PixelProcessConfig = {
  removeBackground: true,
  chromaHex: 'auto',
  chromaTolerance: 72,
  despillStrength: 65,
  quantizeToGrid: true,
  targetSize: DEMO_PRESETS[0].recommendedSize,
  sampleMethod: 'majority',
  lockGlobalPalette: true,
  maxColors: DEMO_PRESETS[0].recommendedMaxColors,
  alignFeetBaseline: true,
  footMarginPx: 2,
  addOutline: false,
  outlineColor: '#1A1528',
}

export default function App() {
  const [activeStep, setActiveStep] = useState<StudioStep>('concept')
  const [demoMode, setDemoMode] = useState(true)
  const [status, setStatus] = useState<StudioStatusResponse | null>(null)
  const [models, setModels] = useState<ModelSettings>({
    imageModel: 'gemini-nano-banana-2.1',
    textModel: 'gemini-4-hydrogen',
    videoModel: 'gemini-omni-1.2-flash',
    imageSize: '1K',
  })

  const [settingsOpen, setSettingsOpen] = useState(false)
  const [errorBanner, setErrorBanner] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [busyLabel, setBusyLabel] = useState('')
  const [regeneratingDir, setRegeneratingDir] = useState<Direction8 | null>(null)
  const [motionCatalog, setMotionCatalog] = useState<MotionClipMeta[]>([])
  const [pinnedActions, setPinnedActions] = useState<ActionType[]>([...DEFAULT_STUDIO_ACTIONS])
  const [activeAction, setActiveAction] = useState<ActionType>('walk')
  const [actionDirProgress, setActionDirProgress] = useState<
    Record<ActionType, Partial<Record<Direction8, DirProgressInfo>>>
  >({ walk: {}, run: {} })
  const [actionCachedVideos, setActionCachedVideos] = useState<
    Record<ActionType, Partial<Record<Direction8, CachedDirVideo>>>
  >({ walk: {}, run: {} })
  const [qaBusy, setQaBusy] = useState(false)
  const [qaReport, setQaReport] = useState<QAFrameReport | null>(null)

  const [config, setConfig] = useState<CharacterConfig>(DEFAULT_CONFIG)
  const [activePresetId, setActivePresetId] = useState<string>(DEMO_PRESETS[0].id)
  const [bible, setBible] = useState<CharacterBible | null>(null)
  const [chromaHex, setChromaHex] = useState<ChromaKeyColor>('#00FF00')
  const [masterInteractionId, setMasterInteractionId] = useState<string | undefined>(undefined)

  // Raw assets (kept untouched so real-time pixel post-processor sliders can re-run losslessly!)
  const [rawMasterBuf, setRawMasterBuf] = useState<PixelBuffer | null>(null)
  const [rawMasterDataUrl, setRawMasterDataUrl] = useState<string | null>(null)
  const [rawTurnaroundSheetUrl, setRawTurnaroundSheetUrl] = useState<string | null>(null)
  const [rawAnchors, setRawAnchors] = useState<Partial<Record<Direction8, PixelBuffer>>>({})
  const [rawAnchorsDataUrl, setRawAnchorsDataUrl] = useState<Partial<Record<Direction8, string>>>({})
  const [rawActionFrames, setRawActionFrames] = useState<
    Record<ActionType, Partial<Record<Direction8, PixelBuffer[]>>>
  >({ walk: {}, run: {} })

  // Real-time Pixel Post-Processing State
  const [processConfig, setProcessConfig] = useState<PixelProcessConfig>(DEFAULT_PROCESS_CONFIG)
  const [actionFps, setActionFps] = useState<Record<ActionType, number>>({
    walk: DEMO_PRESETS[0].recommendedFrames >= 8 ? 10 : 8,
    run: 14,
  })
  const [actionOffsets, setActionOffsets] = useState<
    Record<ActionType, Partial<Record<Direction8, FrameOffset[]>>>
  >({ walk: {}, run: {} })
  const [actionManualOverrides, setActionManualOverrides] = useState<
    Record<ActionType, Partial<Record<Direction8, Record<number, PixelBuffer>>>>
  >({ walk: {}, run: {} })

  const [cost, setCost] = useState<CostMetrics>({
    imageCalls: 0,
    textCalls: 0,
    videoCalls: 0,
    estimatedUsd: 0,
  })

  const refreshMotionLibrary = async () => {
    try {
      const list = await fetchMotionLibrary()
      setMotionCatalog(list)
      const validIds = new Set(list.map((m) => m.id))
      setPinnedActions((prev) => {
        const next = prev.filter((id) => id === 'walk' || id === 'run' || validIds.has(id))
        return next.length > 0 ? next : ['walk', 'run']
      })
      setActiveAction((prev) =>
        prev === 'walk' || prev === 'run' || validIds.has(prev) ? prev : 'walk'
      )
    } catch {
      // Offline / API server not started yet
    }
  }

  // Load initial backend status, 3D motion catalog & auto-hydrate Demo Knight
  useEffect(() => {
    void (async () => {
      try {
        const s = await fetchStudioStatus()
        setStatus(s)
        setModels(s.models)
        if (s.configured) {
          setDemoMode(false)
        }
      } catch {
        // Keep demo mode smoothly even if API server hasn't booted yet
      }
    })()

    void refreshMotionLibrary()

    void loadDemoCharacter(
      DEMO_PRESETS[0].id,
      DEFAULT_CONFIG.walkFrameCount,
      DEFAULT_CONFIG.spriteSize
    )
  }, [])

  // Keep targetSize & default playback FPS synced when config changes across steps
  const handleConfigChange = (next: CharacterConfig) => {
    setConfig(next)
    if (next.spriteSize !== processConfig.targetSize) {
      setProcessConfig((p) => ({
        ...p,
        targetSize: next.spriteSize,
        maxColors: next.spriteSize >= 64 ? Math.max(p.maxColors, 40) : Math.min(p.maxColors, 24),
      }))
    }
    if (next.walkFrameCount !== config.walkFrameCount) {
      setActionFps((prev) => ({ ...prev, walk: next.walkFrameCount >= 8 ? 10 : 8 }))
      // Procedural demos regenerate exact frame counts; real AI demo suites subsample evenly in-place
      if (demoMode && !REAL_AI_DEMO_IDS.has(activePresetId)) {
        void loadDemoCharacter(activePresetId, next.walkFrameCount, next.spriteSize)
      }
    }
  }

  const handleSelectPreset = (preset: DemoPreset) => {
    setActivePresetId(preset.id)
    setActiveAction('walk')
    setActionDirProgress({ walk: {}, run: {} })
    setActionCachedVideos({ walk: {}, run: {} })
    // Always load showcase assets on click (0 API cost) in one atomic state commit so we never
    // waste a synchronous intermediate render re-processing the OLD character at the new resolution!
    if (demoMode || preset.hasRealAiAssets) {
      void loadDemoCharacter(preset.id, preset.recommendedFrames, preset.recommendedSize)
      return
    }
    setConfig((prev) => ({
      ...prev,
      prompt: preset.prompt,
      style: preset.style,
      spriteSize: preset.recommendedSize,
      walkFrameCount: preset.recommendedFrames,
      walkEngine: preset.recommendedFrames === 8 ? 'video_omni' : 'keyframe_image',
    }))
    setProcessConfig((prev) => ({
      ...prev,
      targetSize: preset.recommendedSize,
      maxColors: preset.recommendedMaxColors,
    }))
    setActionFps((prev) => ({ ...prev, walk: preset.recommendedFrames >= 8 ? 10 : 8 }))
  }

  const loadDemoCharacter = async (
    presetId: string,
    frameCount = config.walkFrameCount,
    spriteSize = config.spriteSize
  ) => {
    // 1. Prefer real pre-generated Gemini Nano Banana 2.1 assets under /demo/<id>/
    try {
      const realSuite = await loadRealAiDemoSuite(presetId)
      if (realSuite) {
        const m = realSuite.manifest
        setBible(m.bible)
        setChromaHex(m.chromaHex)
        setMasterInteractionId(m.masterInteractionId)
        setRawMasterBuf(realSuite.rawMasterBuf)
        setRawMasterDataUrl(realSuite.rawMasterDataUrl)
        setRawTurnaroundSheetUrl(realSuite.rawTurnaroundSheetUrl)
        setRawAnchors(realSuite.rawAnchors)
        setRawAnchorsDataUrl(realSuite.rawAnchorsDataUrl)
        setRawActionFrames({ walk: realSuite.rawWalkFrames, run: {} })
        setConfig((prev) => ({
          ...prev,
          prompt: m.config.prompt,
          style: m.config.style,
          perspective: m.config.perspective,
          spriteSize: m.config.spriteSize,
          directionMode: m.config.directionMode,
          walkFrameCount: m.config.walkFrameCount,
          walkEngine: m.config.walkFrameCount === 8 ? 'video_omni' : m.config.walkEngine,
        }))
        setProcessConfig((prev) => ({
          ...prev,
          targetSize: m.config.spriteSize,
          maxColors: m.recommendedMaxColors,
        }))
        setActionFps((prev) => ({ ...prev, walk: m.config.walkFrameCount >= 8 ? 10 : 8 }))
        setActionOffsets({ walk: {}, run: {} })
        setActionManualOverrides({ walk: {}, run: {} })
        setQaReport(null)
        return
      }
    } catch {
      // Fall back to procedural sprite generator if static demo files unavailable
    }

    // 2. Fallback to procedural demo sprite pack
    const pack = generateDemoPack(presetId, frameCount, spriteSize)
    setBible(pack.preset.bible)
    setChromaHex(pack.preset.bible.recommendedChromaHex)
    setRawMasterBuf(pack.rawMaster)
    setRawMasterDataUrl(pixelBufferToDataUrl(pack.rawMaster))
    setRawTurnaroundSheetUrl(null)
    setRawAnchors(pack.rawAnchors)
    const anchorUrls: Partial<Record<Direction8, string>> = {}
    for (const d of DIRECTIONS_8) {
      anchorUrls[d] = pixelBufferToDataUrl(pack.rawAnchors[d])
    }
    setRawAnchorsDataUrl(anchorUrls)
    setRawActionFrames({ walk: pack.rawWalkFrames, run: {} })
    setConfig((prev) => ({
      ...prev,
      prompt: pack.preset.prompt,
      style: pack.preset.style,
      spriteSize: pack.preset.recommendedSize,
      walkFrameCount: pack.preset.recommendedFrames,
      walkEngine: pack.preset.recommendedFrames === 8 ? 'video_omni' : 'keyframe_image',
    }))
    setProcessConfig((prev) => ({
      ...prev,
      targetSize: pack.preset.recommendedSize,
      maxColors: pack.preset.recommendedMaxColors,
    }))
    setActionFps((prev) => ({ ...prev, walk: pack.preset.recommendedFrames >= 8 ? 10 : 8 }))
    setActionOffsets({ walk: {}, run: {} })
    setActionManualOverrides({ walk: {}, run: {} })
    setQaReport(null)
  }

  // Defer heavy pixel post-processing slightly so slider drags stay buttery 60fps
  const deferredProcessConfig = useDeferredValue(processConfig)

  const resolvedProcessConfig = useMemo(
    () => ({
      ...deferredProcessConfig,
      chromaHex:
        deferredProcessConfig.chromaHex === 'auto' ? chromaHex : deferredProcessConfig.chromaHex,
    }),
    [deferredProcessConfig, chromaHex]
  )

  // Real-time processed South Master preview (1 single image -> ~10ms, keeps Step 1 preset switching instant!)
  const processedMaster = useMemo(() => {
    if (!rawMasterBuf) return null
    const { frames } = processSpriteBatch([rawMasterBuf], resolvedProcessConfig)
    return frames[0] ?? null
  }, [rawMasterBuf, resolvedProcessConfig])

  // Defer heavy Step 2/3 batch computation while sitting on Step 1 so preset clicks paint in < 15ms!
  // Compare object identity (`settledWalkRef === rawActionFrames`) so Render #1 immediately skips heavy
  // Step 2/3 work on the click frame, then pre-warms ONCE 80ms after paint (debounced across rapid clicks).
  const [settledWalkRef, setSettledWalkRef] = useState(rawActionFrames)
  useEffect(() => {
    if (activeStep !== 'concept') {
      setSettledWalkRef(rawActionFrames)
      return
    }
    if (settledWalkRef === rawActionFrames) return
    const id = window.setTimeout(() => setSettledWalkRef(rawActionFrames), 80)
    return () => window.clearTimeout(id)
  }, [activeStep, rawActionFrames, settledWalkRef])

  const shouldComputeDownstream = activeStep !== 'concept' || settledWalkRef === rawActionFrames

  const hasActionFrames = (action: ActionType): boolean =>
    Object.values(rawActionFrames[action] || {}).some((arr) => arr && arr.length > 0)

  const hasRunFrames = useMemo(() => hasActionFrames('run'), [rawActionFrames])
  const activeActionHasFrames = useMemo(
    () => hasActionFrames(activeAction),
    [rawActionFrames, activeAction]
  )

  const resolveEffectiveDirMode = (
    rawMap: Partial<Record<Direction8, PixelBuffer[]>> | undefined
  ): 'mirror_5' | 'full_8' =>
    config.directionMode === 'full_8' &&
    Boolean(rawMap?.SW?.length || rawMap?.W?.length || rawMap?.NW?.length)
      ? 'full_8'
      : 'mirror_5'

  // Effective direction mode for processing: switching mirror_5 <-> full_8 when SW/W/NW have no independent
  // raw frames yet requires 0ms recomputation AND keeps SW/W/NW populated via mirror fallback!
  const anchorsEffectiveMode: 'mirror_5' | 'full_8' =
    config.directionMode === 'full_8' && Boolean(rawAnchors.SW || rawAnchors.W || rawAnchors.NW)
      ? 'full_8'
      : 'mirror_5'

  const walkEffectiveMode = resolveEffectiveDirMode(rawActionFrames.walk)
  const runEffectiveMode = resolveEffectiveDirMode(rawActionFrames.run)
  const activeEffectiveMode = resolveEffectiveDirMode(rawActionFrames[activeAction])

  const processedAnchors = useMemo(() => {
    if (!shouldComputeDownstream) return {} as Partial<Record<Direction8, PixelBuffer>>
    const canonicalDirs: Direction8[] =
      anchorsEffectiveMode === 'mirror_5' ? [...CANONICAL_5] : [...DIRECTIONS_8]
    const rawList: PixelBuffer[] = []
    const dirList: Direction8[] = []
    for (const dir of canonicalDirs) {
      const buf = rawAnchors[dir]
      if (buf) {
        rawList.push(buf)
        dirList.push(dir)
      }
    }
    if (rawList.length === 0) return {} as Partial<Record<Direction8, PixelBuffer>>

    const { frames } = processSpriteBatch(rawList, resolvedProcessConfig, dirList)
    const out: Partial<Record<Direction8, PixelBuffer>> = {}
    dirList.forEach((d, idx) => {
      out[d] = frames[idx]
    })
    for (const [targetDir, srcDir] of Object.entries(MIRROR_SOURCE) as [
      Direction8,
      Direction8,
    ][]) {
      if ((anchorsEffectiveMode === 'mirror_5' || !out[targetDir]) && out[srcDir]) {
        out[targetDir] = mirrorHorizontal(out[srcDir]!)
      }
    }
    return out
  }, [shouldComputeDownstream, rawAnchors, anchorsEffectiveMode, resolvedProcessConfig])

  // Real-time processed 8-Direction Matrices for Walk & Run actions (cached across step & mode switches!)
  const processedWalk = useMemo(() => {
    if (!shouldComputeDownstream) {
      const empty = createPixelBuffer(
        resolvedProcessConfig.targetSize,
        resolvedProcessConfig.targetSize
      )
      const framesByDir = {} as Record<Direction8, PixelBuffer[]>
      for (const d of DIRECTIONS_8) framesByDir[d] = []
      return { framesByDir, masterSheet: empty, palette: [] as string[] }
    }
    return buildProcessed8DirWalk({
      rawFramesByDir: rawActionFrames.walk,
      directionMode: walkEffectiveMode,
      frameCount: config.walkFrameCount,
      processConfig: resolvedProcessConfig,
      offsets: actionOffsets.walk,
      manualOverrides: actionManualOverrides.walk,
    })
  }, [
    shouldComputeDownstream,
    rawActionFrames.walk,
    walkEffectiveMode,
    config.walkFrameCount,
    resolvedProcessConfig,
    actionOffsets.walk,
    actionManualOverrides.walk,
  ])

  const processedRun = useMemo(() => {
    // Fast path (< 1ms!): when Run hasn't been generated yet, reuse the already-processed 96px standing anchors
    // instead of running processSpriteBatch on 40 duplicate copies of high-res raw anchor images!
    if (!hasRunFrames || !shouldComputeDownstream) {
      const framesByDir = {} as Record<Direction8, PixelBuffer[]>
      const blank = createPixelBuffer(
        resolvedProcessConfig.targetSize,
        resolvedProcessConfig.targetSize
      )
      for (const d of DIRECTIONS_8) {
        const anchor = processedAnchors[d] || processedWalk.framesByDir[d]?.[0] || blank
        framesByDir[d] = Array.from({ length: config.walkFrameCount }, () => anchor)
      }
      const masterSheet = composeSpriteSheet(DIRECTIONS_8.map((d) => framesByDir[d]))
      return { framesByDir, masterSheet, palette: processedWalk.palette }
    }

    return buildProcessed8DirWalk({
      rawFramesByDir: rawActionFrames.run || {},
      directionMode: runEffectiveMode,
      frameCount: config.walkFrameCount,
      processConfig: resolvedProcessConfig,
      offsets: actionOffsets.run,
      manualOverrides: actionManualOverrides.run,
    })
  }, [
    shouldComputeDownstream,
    hasRunFrames,
    processedAnchors,
    processedWalk.framesByDir,
    processedWalk.palette,
    rawActionFrames.run,
    runEffectiveMode,
    config.walkFrameCount,
    resolvedProcessConfig,
    actionOffsets.run,
    actionManualOverrides.run,
  ])

  // Compute any other selected action (idle / attack / cast / roll / hit / death / custom) on-demand
  const processedActiveCustom = useMemo(() => {
    if (activeAction === 'walk') return processedWalk
    if (activeAction === 'run') return processedRun
    const rawMap = rawActionFrames[activeAction]
    const hasData = Object.values(rawMap || {}).some((arr) => arr && arr.length > 0)
    if (!hasData || !shouldComputeDownstream) {
      const framesByDir = {} as Record<Direction8, PixelBuffer[]>
      const blank = createPixelBuffer(
        resolvedProcessConfig.targetSize,
        resolvedProcessConfig.targetSize
      )
      for (const d of DIRECTIONS_8) {
        const anchor = processedAnchors[d] || processedWalk.framesByDir[d]?.[0] || blank
        framesByDir[d] = Array.from({ length: config.walkFrameCount }, () => anchor)
      }
      const masterSheet = composeSpriteSheet(DIRECTIONS_8.map((d) => framesByDir[d]))
      return { framesByDir, masterSheet, palette: processedWalk.palette }
    }
    return buildProcessed8DirWalk({
      rawFramesByDir: rawMap || {},
      directionMode: activeEffectiveMode,
      frameCount: config.walkFrameCount,
      processConfig: resolvedProcessConfig,
      offsets: actionOffsets[activeAction],
      manualOverrides: actionManualOverrides[activeAction],
    })
  }, [
    activeAction,
    processedWalk,
    processedRun,
    rawActionFrames,
    shouldComputeDownstream,
    processedAnchors,
    activeEffectiveMode,
    config.walkFrameCount,
    resolvedProcessConfig,
    actionOffsets,
    actionManualOverrides,
  ])

  const activeProcessed = processedActiveCustom
  const canonicalDirsForCount = config.directionMode === 'mirror_5' ? CANONICAL_5 : DIRECTIONS_8
  const actionReadyCounts: Record<string, number> = useMemo(() => {
    const counts: Record<string, number> = {}
    const allIds = new Set<string>([...pinnedActions, ...Object.keys(rawActionFrames)])
    for (const act of allIds) {
      const map = rawActionFrames[act] || {}
      counts[act] = canonicalDirsForCount.filter((d) => (map[d]?.length || 0) > 0).length
    }
    return counts
  }, [pinnedActions, rawActionFrames, canonicalDirsForCount])

  // Build extra export actions for ALL other actions that actually have generated frames
  const extraExportActions: ExportActionPayload[] = useMemo(() => {
    if (!shouldComputeDownstream) return []
    const extras: ExportActionPayload[] = []
    for (const act of Object.keys(rawActionFrames)) {
      if (act === activeAction) continue
      const rawMap = rawActionFrames[act]
      if (!rawMap || !Object.values(rawMap).some((arr) => arr && arr.length > 0)) continue
      const meta = motionCatalog.find((m) => m.id === act)
      const loop = (meta?.loopMode ?? (act === 'death' ? 'oneshot_hold' : 'loop')) === 'loop'
      const built =
        act === 'walk'
          ? processedWalk
          : act === 'run'
            ? processedRun
            : buildProcessed8DirWalk({
                rawFramesByDir: rawMap,
                directionMode: resolveEffectiveDirMode(rawMap),
                frameCount: config.walkFrameCount,
                processConfig: resolvedProcessConfig,
                offsets: actionOffsets[act],
                manualOverrides: actionManualOverrides[act],
              })
      extras.push({
        actionType: act,
        masterSheet: built.masterSheet,
        framesByDir: built.framesByDir,
        frameCount: config.walkFrameCount,
        fps: actionFps[act] ?? meta?.recommendedFps ?? 10,
        loop,
      })
    }
    return extras
  }, [
    shouldComputeDownstream,
    rawActionFrames,
    activeAction,
    motionCatalog,
    processedWalk,
    processedRun,
    config.directionMode,
    config.walkFrameCount,
    resolvedProcessConfig,
    actionOffsets,
    actionManualOverrides,
    actionFps,
  ])

  const handlePinMotion = (motion: MotionClipMeta) => {
    setPinnedActions((prev) => (prev.includes(motion.id) ? prev : [...prev, motion.id]))
    setActionFps((prev) =>
      prev[motion.id] ? prev : { ...prev, [motion.id]: motion.recommendedFps }
    )
    setActiveAction(motion.id)
  }

  const handleUnpinAction = (action: ActionType) => {
    if (action === 'walk') return
    setPinnedActions((prev) => prev.filter((a) => a !== action))
    if (activeAction === action) setActiveAction('walk')
  }

  const addCost = (delta: Partial<CostMetrics>) => {
    setCost((prev) => ({
      imageCalls: prev.imageCalls + (delta.imageCalls || 0),
      textCalls: prev.textCalls + (delta.textCalls || 0),
      videoCalls: prev.videoCalls + (delta.videoCalls || 0),
      estimatedUsd: Number((prev.estimatedUsd + (delta.estimatedUsd || 0)).toFixed(5)),
    }))
  }

  // --- Step 1: Generate South Master ---
  const handleGenerateMaster = async (presetId?: string) => {
    setErrorBanner(null)
    if (demoMode) {
      await loadDemoCharacter(presetId || DEMO_PRESETS[0].id, config.walkFrameCount, config.spriteSize)
      return
    }
    if (!status?.configured) {
      setSettingsOpen(true)
      setErrorBanner('请先在设置中配置你的 GEMINI_API_KEY（可使用 Google AI Ultra 月度赠送额度）。')
      return
    }

    setBusy(true)
    setBusyLabel('Gemini 4 编排设定卡 → Nano Banana 2.1 生成正面定妆...')
    try {
      const res = await apiGenerateMaster({ config, models })
      const buf = await dataUrlToPixelBuffer(res.imageDataUrl)
      setBible(res.bible)
      setChromaHex(res.chromaHex)
      setMasterInteractionId(res.interactionId)
      setRawMasterBuf(buf)
      setRawMasterDataUrl(res.imageDataUrl)
      setRawAnchors({ S: buf })
      setRawAnchorsDataUrl({ S: res.imageDataUrl })
      setRawActionFrames({ walk: {}, run: {} })
      setActionOffsets({ walk: {}, run: {} })
      setActionManualOverrides({ walk: {}, run: {} })
      setActionDirProgress({ walk: {}, run: {} })
      setActionCachedVideos({ walk: {}, run: {} })
      setQaReport(null)
      addCost({ textCalls: 1, imageCalls: 1, estimatedUsd: res.estimatedCostUsd })
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
      setBusyLabel('')
    }
  }

  // --- Step 1B: Multi-turn Conversational Edit on South Master ---
  const handleEditMaster = async (instruction: string) => {
    if (!rawMasterDataUrl || !bible) return
    setErrorBanner(null)
    setBusy(true)
    setBusyLabel('Nano Banana 2.1 正在局部微调定妆图...')
    try {
      const res = await apiEditMaster({
        previousInteractionId: masterInteractionId,
        currentMasterDataUrl: rawMasterDataUrl,
        editInstruction: instruction,
        bible,
        chromaHex,
        models,
      })
      const buf = await dataUrlToPixelBuffer(res.imageDataUrl)
      setMasterInteractionId(res.interactionId)
      setRawMasterBuf(buf)
      setRawMasterDataUrl(res.imageDataUrl)
      setRawAnchors((prev) => ({ ...prev, S: buf }))
      setRawAnchorsDataUrl((prev) => ({ ...prev, S: res.imageDataUrl }))
      addCost({ imageCalls: 1, estimatedUsd: res.estimatedCostUsd })
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
      setBusyLabel('')
    }
  }

  // --- Step 2: Generate Turnaround Anchors ---
  const handleGenerateTurnaround = async () => {
    setErrorBanner(null)
    if (demoMode) {
      const currentPreset = DEMO_PRESETS.find((p) => p.bible.name === bible?.name) || DEMO_PRESETS[0]
      await loadDemoCharacter(currentPreset.id, config.walkFrameCount, config.spriteSize)
      return
    }
    if (!rawMasterDataUrl || !bible) {
      setErrorBanner('请先完成第 1 步正面定妆图生成。')
      return
    }
    setBusy(true)
    setBusyLabel(
      config.directionMode === 'mirror_5'
        ? 'Nano Banana 2.1 正在并行生成 4 张独立 1:1 高清方向锚点（SE/E/NE/N）...'
        : 'Nano Banana 2.1 正在并行生成 7 张独立 1:1 高清方向锚点...'
    )
    try {
      const res = await apiGenerateTurnaround({
        masterDataUrl: rawMasterDataUrl,
        config,
        bible,
        chromaHex,
        models,
      })
      setRawTurnaroundSheetUrl(res.sheetDataUrl)
      const tiles = await sliceDataUrlToBuffers(res.sheetDataUrl, res.columns, 1)
      const nextAnchors: Partial<Record<Direction8, PixelBuffer>> = rawMasterBuf
        ? { S: rawMasterBuf }
        : {}
      const nextAnchorUrls: Partial<Record<Direction8, string>> = rawMasterDataUrl
        ? { S: rawMasterDataUrl }
        : {}

      res.sheetDirections.forEach((dir, idx) => {
        if (tiles[idx]) {
          nextAnchors[dir] = tiles[idx]
          nextAnchorUrls[dir] = pixelBufferToDataUrl(tiles[idx])
        }
      })

      setRawAnchors(nextAnchors)
      setRawAnchorsDataUrl(nextAnchorUrls)
      addCost({ imageCalls: 1, estimatedUsd: res.estimatedCostUsd })
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
      setBusyLabel('')
    }
  }

  // --- Step 2B: Regenerate Single Direction Anchor (1:1) ---
  const handleRegenerateSingleDir = async (dir: Direction8) => {
    if (!rawMasterDataUrl || !bible) return
    setErrorBanner(null)
    setRegeneratingDir(dir)
    try {
      const res = await apiGenerateSingleAnchor({
        masterDataUrl: rawMasterDataUrl,
        direction: dir,
        config,
        bible,
        chromaHex,
        models,
      })
      const buf = await dataUrlToPixelBuffer(res.imageDataUrl)
      setRawAnchors((prev) => ({ ...prev, [dir]: buf }))
      setRawAnchorsDataUrl((prev) => ({ ...prev, [dir]: res.imageDataUrl }))
      if (dir === 'S') {
        setRawMasterBuf(buf)
        setRawMasterDataUrl(res.imageDataUrl)
      }
      addCost({ imageCalls: 1, estimatedUsd: res.estimatedCostUsd })
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err))
    } finally {
      setRegeneratingDir(null)
    }
  }

  // --- Step 2C: Import External Turnaround Sheet (Google Flow / Gemini App) ---
  const handleImportExternalTurnaround = async (file: File, cols: 4 | 8) => {
    setErrorBanner(null)
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result))
        reader.onerror = () => reject(new Error('读取图片失败'))
        reader.readAsDataURL(file)
      })
      setRawTurnaroundSheetUrl(dataUrl)
      const tiles = await sliceDataUrlToBuffers(dataUrl, cols, 1)
      const dirs: Direction8[] =
        cols === 4 ? ['SE', 'E', 'NE', 'N'] : ['S', 'SE', 'E', 'NE', 'N', 'NW', 'W', 'SW']
      const nextAnchors: Partial<Record<Direction8, PixelBuffer>> = { ...rawAnchors }
      const nextUrls: Partial<Record<Direction8, string>> = { ...rawAnchorsDataUrl }
      dirs.forEach((d, i) => {
        if (tiles[i]) {
          nextAnchors[d] = tiles[i]
          nextUrls[d] = pixelBufferToDataUrl(tiles[i])
        }
      })
      setRawAnchors(nextAnchors)
      setRawAnchorsDataUrl(nextUrls)
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err))
    }
  }

  // --- Step 3: Per-Direction Streaming Parallel Action Generator (All CC0 & Custom Actions) ---
  const handleGenerateDirections = async (targetDirs: Direction8[]) => {
    setErrorBanner(null)
    if (demoMode) {
      if (activeAction !== 'walk') {
        const meta = motionCatalog.find((m) => m.id === activeAction)
        setErrorBanner(
          `当前处于演示模式：切换到右上角「Gemini 实时」模式即可用 3D 骨骼模板生成「${meta?.labelZh || activeAction}」动作。`
        )
        return
      }
      const currentPreset = DEMO_PRESETS.find((p) => p.bible.name === bible?.name) || DEMO_PRESETS[0]
      await loadDemoCharacter(currentPreset.id, config.walkFrameCount, config.spriteSize)
      return
    }
    if (!rawMasterDataUrl || !bible) {
      setErrorBanner('请先完成第 1~2 步的角色定妆与 8 方位锚点。')
      return
    }
    if (targetDirs.length === 0) return

    const action = activeAction
    const activeMeta = motionCatalog.find((m) => m.id === action)
    const isOmni =
      config.walkFrameCount === 8 || config.walkEngine === 'video_omni' || action !== 'walk'
    setBusy(true)
    setActionDirProgress((prev) => {
      const nextAct = { ...(prev[action] || {}) }
      for (const d of targetDirs) {
        nextAct[d] = { status: 'queued' }
      }
      return { ...prev, [action]: nextAct }
    })

    const errors: { dir: Direction8; msg: string }[] = []
    let fallbackNotice: string | null = null
    const queue = [...targetDirs]
    const concurrency = Math.min(3, queue.length)

    const workers = Array.from({ length: concurrency }, async () => {
      while (queue.length > 0) {
        const dir = queue.shift()
        if (!dir) break

        setActionDirProgress((prev) => ({
          ...prev,
          [action]: {
            ...(prev[action] || {}),
            [dir]: {
              status: 'running',
              label: isOmni
                ? `Omni 生成${activeMeta?.labelZh || action}视频...`
                : '生成行走帧...',
            },
          },
        }))

        try {
          const referenceAnchors: Partial<Record<Direction8, string>> = {}
          if (rawAnchorsDataUrl.S || rawMasterDataUrl) {
            referenceAnchors.S = rawAnchorsDataUrl.S || rawMasterDataUrl
          }
          if (rawAnchorsDataUrl.E) referenceAnchors.E = rawAnchorsDataUrl.E
          if (rawAnchorsDataUrl.N) referenceAnchors.N = rawAnchorsDataUrl.N

          const res = await apiGenerateWalkStrip({
            masterDataUrl: rawMasterDataUrl,
            anchorDataUrl: rawAnchorsDataUrl[dir] || rawMasterDataUrl,
            referenceAnchors,
            direction: dir,
            actionType: action,
            config,
            bible,
            chromaHex,
            models,
          })

          if (res.motionTemplateFallbackNote) {
            fallbackNotice = res.motionTemplateFallbackNote
          }

          const tiles = await sliceDataUrlToBuffers(res.stripDataUrl, res.cols, res.rows)
          setRawActionFrames((prev) => ({
            ...prev,
            [action]: { ...(prev[action] || {}), [dir]: tiles.slice(0, res.frameCount) },
          }))
          setActionManualOverrides((prev) => {
            const nextAct = { ...(prev[action] || {}) }
            delete nextAct[dir]
            return { ...prev, [action]: nextAct }
          })

          if (res.videoDataUrl) {
            const cm = res.cycleMeta
            setActionCachedVideos((prev) => ({
              ...prev,
              [action]: {
                ...(prev[action] || {}),
                [dir]: {
                  videoUrl: res.videoDataUrl!,
                  startNorm: cm && cm.decodedFrames > 0 ? cm.startIdx / cm.decodedFrames : 0.12,
                  periodNorm: cm && cm.decodedFrames > 0 ? cm.period / cm.decodedFrames : 0.48,
                },
              },
            }))
          }

          setActionDirProgress((prev) => ({
            ...prev,
            [action]: { ...(prev[action] || {}), [dir]: { status: 'done' } },
          }))
          addCost(
            isOmni
              ? { videoCalls: 1, estimatedUsd: res.estimatedCostUsd }
              : { imageCalls: 1, estimatedUsd: res.estimatedCostUsd }
          )
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          errors.push({ dir, msg })
          setActionDirProgress((prev) => ({
            ...prev,
            [action]: { ...(prev[action] || {}), [dir]: { status: 'error', error: msg } },
          }))
        }
      }
    })

    try {
      await Promise.all(workers)
      if (errors.length > 0) {
        setErrorBanner(
          `部分方向生成失败：${errors.map((e) => `${e.dir}(${e.msg})`).join('；')}，可在顶部进度条或对应行一键重试。`
        )
      } else if (fallbackNotice) {
        setErrorBanner(fallbackNotice)
      }
    } finally {
      setBusy(false)
      setBusyLabel('')
    }
  }

  // --- Step 3C: Run Gemini 4 Vision QA on Active 8-Dir Sheet ---
  const handleRunQA = async () => {
    if (!bible || !activeProcessed.masterSheet) return
    setQaBusy(true)
    setErrorBanner(null)
    try {
      const sheetDataUrl = pixelBufferToDataUrl(activeProcessed.masterSheet)
      const report = await apiEvaluateQA({ sheetDataUrl, bible, models })
      setQaReport(report)
      addCost({ textCalls: 1, estimatedUsd: 0.002 })
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err))
    } finally {
      setQaBusy(false)
    }
  }

  // --- Frame Touch-Up Handlers ---
  const handleApplyFrameEdit = (
    dir: Direction8,
    frameIdx: number,
    buf: PixelBuffer,
    offset: FrameOffset
  ) => {
    setActionManualOverrides((prev) => ({
      ...prev,
      [activeAction]: {
        ...(prev[activeAction] || {}),
        [dir]: { ...((prev[activeAction] || {})[dir] || {}), [frameIdx]: buf },
      },
    }))
    setActionOffsets((prev) => {
      const actPrev = prev[activeAction] || {}
      const existing = actPrev[dir]
        ? [...actPrev[dir]!]
        : Array.from({ length: config.walkFrameCount }, () => ({ dx: 0, dy: 0 }))
      existing[frameIdx] = offset
      return { ...prev, [activeAction]: { ...actPrev, [dir]: existing } }
    })
  }

  const handleResetFrameEdit = (dir: Direction8, frameIdx: number) => {
    setActionManualOverrides((prev) => {
      const actPrev = prev[activeAction] || {}
      const copy = { ...(actPrev[dir] || {}) }
      delete copy[frameIdx]
      return { ...prev, [activeAction]: { ...actPrev, [dir]: copy } }
    })
    setActionOffsets((prev) => {
      const actPrev = prev[activeAction] || {}
      if (!actPrev[dir]) return prev
      const arr = [...actPrev[dir]!]
      arr[frameIdx] = { dx: 0, dy: 0 }
      return { ...prev, [activeAction]: { ...actPrev, [dir]: arr } }
    })
  }

  // --- Import Local MP4 (Veo / Kling / Seedance / Flow) & Zero-Cost Video Trimmer ---
  const handleImportVideoForDirection = (dir: Direction8, file: File) => {
    setErrorBanner(null)
    const objUrl = URL.createObjectURL(file)
    setActionCachedVideos((prev) => ({
      ...prev,
      [activeAction]: {
        ...(prev[activeAction] || {}),
        [dir]: { videoUrl: objUrl, startNorm: 0.1, periodNorm: 0.5 },
      },
    }))
  }

  const handleApplyVideoTrim = (
    dir: Direction8,
    rawFrames: PixelBuffer[],
    frameCount: 4 | 6 | 8,
    windowMeta: { startNorm: number; periodNorm: number }
  ) => {
    setRawActionFrames((prev) => ({
      ...prev,
      [activeAction]: { ...(prev[activeAction] || {}), [dir]: rawFrames },
    }))
    setActionManualOverrides((prev) => {
      const nextAct = { ...(prev[activeAction] || {}) }
      delete nextAct[dir]
      return { ...prev, [activeAction]: nextAct }
    })
    setActionCachedVideos((prev) => {
      const actPrev = prev[activeAction] || {}
      const existing = actPrev[dir]
      if (!existing) return prev
      return {
        ...prev,
        [activeAction]: {
          ...actPrev,
          [dir]: {
            ...existing,
            startNorm: windowMeta.startNorm,
            periodNorm: windowMeta.periodNorm,
          },
        },
      }
    })
    if (frameCount !== config.walkFrameCount) {
      setConfig((c) => ({ ...c, walkFrameCount: frameCount }))
      setActionFps((prev) => ({
        ...prev,
        [activeAction]: activeAction === 'run' ? 14 : frameCount >= 8 ? 10 : 8,
      }))
    }
    setActionDirProgress((prev) => ({
      ...prev,
      [activeAction]: { ...(prev[activeAction] || {}), [dir]: { status: 'done' } },
    }))
  }

  const completedSteps: Record<StudioStep, boolean> = {
    concept: Boolean(rawMasterBuf && bible),
    turnaround: Boolean(rawAnchors.S && rawAnchors.N && rawAnchors.E),
    studio: Object.values(rawActionFrames).some((actMap) =>
      Object.values(actMap || {}).some((frames) => frames && frames.length > 0)
    ),
  }

  return (
    <div className="min-h-dvh bg-[#0B0E14] text-slate-100">
      <HeaderBar
        activeStep={activeStep}
        onStepChange={setActiveStep}
        completedSteps={completedSteps}
        demoMode={demoMode}
        onToggleDemoMode={(isDemo) => {
          setDemoMode(isDemo)
          if (!isDemo && !status?.configured) {
            setSettingsOpen(true)
          }
        }}
        status={status}
        cost={cost}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      {/* Global Error Toast */}
      {errorBanner && (
        <div className="mx-auto max-w-[1600px] px-4 pt-4 lg:px-6">
          <div className="flex items-start justify-between gap-3 rounded-xl border border-rose-500/40 bg-rose-950/40 px-4 py-3 text-xs text-rose-200">
            <div className="flex items-start gap-2.5">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
              <span className="leading-relaxed">{errorBanner}</span>
            </div>
            <button
              type="button"
              onClick={() => setErrorBanner(null)}
              aria-label="关闭提示"
              className="cursor-pointer rounded p-0.5 text-rose-300 hover:bg-rose-900/50"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}

      {/* Main 3-Step Studio Stage */}
      <main className="mx-auto max-w-[1600px] px-4 py-6 lg:px-6">
        {activeStep === 'concept' && (
          <ConceptStage
            config={config}
            onConfigChange={handleConfigChange}
            onSelectPreset={handleSelectPreset}
            activePresetId={activePresetId}
            bible={bible}
            onBibleChange={setBible}
            rawMasterDataUrl={rawMasterDataUrl}
            processedMaster={processedMaster}
            chromaHex={chromaHex}
            demoMode={demoMode}
            busy={busy}
            busyLabel={busyLabel}
            onGenerateMaster={handleGenerateMaster}
            onEditMaster={handleEditMaster}
            onNextStage={() => setActiveStep('turnaround')}
          />
        )}

        {activeStep === 'turnaround' && (
          <TurnaroundStage
            directionMode={config.directionMode}
            onDirectionModeChange={(mode) => setConfig((c) => ({ ...c, directionMode: mode }))}
            perspective={config.perspective}
            sourceRenderMode={config.sourceRenderMode || 'native_pixel'}
            isAsymmetrical={Boolean(bible?.isAsymmetrical)}
            rawTurnaroundSheetUrl={rawTurnaroundSheetUrl}
            processedAnchors={processedAnchors}
            spriteSize={processConfig.targetSize}
            demoMode={demoMode}
            busy={busy}
            busyLabel={busyLabel}
            regeneratingDir={regeneratingDir}
            onGenerateTurnaround={handleGenerateTurnaround}
            onRegenerateSingleDir={handleRegenerateSingleDir}
            onImportExternalTurnaround={handleImportExternalTurnaround}
            onNextStage={() => setActiveStep('studio')}
          />
        )}

        {activeStep === 'studio' && (
          <AnimationStudioStage
            config={config}
            onConfigChange={handleConfigChange}
            onJumpToTurnaround={() => setActiveStep('turnaround')}
            motionCatalog={motionCatalog}
            pinnedActions={pinnedActions}
            onPinMotion={handlePinMotion}
            onUnpinAction={handleUnpinAction}
            onMotionsChanged={refreshMotionLibrary}
            activeAction={activeAction}
            activeActionHasFrames={activeActionHasFrames}
            onActionChange={setActiveAction}
            actionReadyCounts={actionReadyCounts}
            hasRunFrames={hasRunFrames}
            runFramesByDir={hasRunFrames ? processedRun.framesByDir : undefined}
            runFps={actionFps.run ?? 14}
            extraExportActions={extraExportActions}
            characterName={bible?.name || 'pixel_hero'}
            bible={bible}
            chromaHex={chromaHex}
            framesByDir={activeProcessed.framesByDir}
            masterSheet={activeProcessed.masterSheet}
            palette={activeProcessed.palette}
            processConfig={processConfig}
            onProcessConfigChange={setProcessConfig}
            offsets={actionOffsets[activeAction] || {}}
            fps={actionFps[activeAction] ?? 10}
            onFpsChange={(nextFps) =>
              setActionFps((prev) => ({ ...prev, [activeAction]: nextFps }))
            }
            demoMode={demoMode}
            busy={busy}
            dirProgress={actionDirProgress[activeAction] || {}}
            cachedVideos={actionCachedVideos[activeAction] || {}}
            qaReport={qaReport}
            qaBusy={qaBusy}
            onGenerateDirections={handleGenerateDirections}
            onRunQA={handleRunQA}
            onApplyFrameEdit={handleApplyFrameEdit}
            onResetFrameEdit={handleResetFrameEdit}
            onImportVideoForDirection={handleImportVideoForDirection}
            onApplyVideoTrim={handleApplyVideoTrim}
          />
        )}
      </main>

      {/* Settings Modal */}
      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        status={status}
        models={models}
        onStatusUpdated={(next) => {
          setStatus(next)
          setModels(next.models)
          if (next.configured) setDemoMode(false)
        }}
        onModelsChange={setModels}
      />
    </div>
  )
}
