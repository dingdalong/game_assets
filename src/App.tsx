import { useEffect, useMemo, useState } from 'react'
import { AlertCircle, X } from 'lucide-react'
import {
  CANONICAL_5,
  DIRECTIONS_8,
  MIRROR_SOURCE,
  type CharacterBible,
  type CharacterConfig,
  type ChromaKeyColor,
  type CostMetrics,
  type Direction8,
  type FrameOffset,
  type ModelSettings,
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
  fetchStudioStatus,
} from '@/lib/api'
import { DEMO_PRESETS, generateDemoPack, type DemoPreset } from '@/lib/demoSprites'
import { loadRealAiDemoSuite } from '@/lib/demoAssetLoader'
import {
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
  const [dirProgress, setDirProgress] = useState<Partial<Record<Direction8, DirProgressInfo>>>({})
  const [cachedVideos, setCachedVideos] = useState<Partial<Record<Direction8, CachedDirVideo>>>({})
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
  const [rawWalkFrames, setRawWalkFrames] = useState<Partial<Record<Direction8, PixelBuffer[]>>>({})

  // Real-time Pixel Post-Processing State
  const [processConfig, setProcessConfig] = useState<PixelProcessConfig>(DEFAULT_PROCESS_CONFIG)
  const [fps, setFps] = useState<number>(DEMO_PRESETS[0].recommendedFrames >= 8 ? 10 : 8)
  const [offsets, setOffsets] = useState<Partial<Record<Direction8, FrameOffset[]>>>({})
  const [manualOverrides, setManualOverrides] = useState<
    Partial<Record<Direction8, Record<number, PixelBuffer>>>
  >({})

  const [cost, setCost] = useState<CostMetrics>({
    imageCalls: 0,
    textCalls: 0,
    videoCalls: 0,
    estimatedUsd: 0,
  })

  // Load initial backend status & auto-hydrate Demo Knight so studio is immediately interactive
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

    void loadDemoCharacter(
      DEMO_PRESETS[0].id,
      DEFAULT_CONFIG.walkFrameCount,
      DEFAULT_CONFIG.spriteSize
    )
  }, [])

  // Keep targetSize synced when user changes spriteSize in Step 1
  const handleConfigChange = (next: CharacterConfig) => {
    setConfig(next)
    if (next.spriteSize !== processConfig.targetSize) {
      setProcessConfig((p) => ({
        ...p,
        targetSize: next.spriteSize,
        maxColors: next.spriteSize >= 64 ? Math.max(p.maxColors, 40) : Math.min(p.maxColors, 24),
      }))
    }
    if (demoMode && next.walkFrameCount !== config.walkFrameCount) {
      void loadDemoCharacter(activePresetId, next.walkFrameCount, next.spriteSize)
    }
  }

  const handleSelectPreset = (preset: DemoPreset) => {
    setActivePresetId(preset.id)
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
    setFps(preset.recommendedFrames >= 8 ? 10 : 8)
    setDirProgress({})
    setCachedVideos({})
    // Always load showcase assets on click (0 API cost) so users can compare both suites anytime!
    if (demoMode || preset.hasRealAiAssets) {
      void loadDemoCharacter(preset.id, preset.recommendedFrames, preset.recommendedSize)
    }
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
        setRawWalkFrames(realSuite.rawWalkFrames)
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
        setFps(m.config.walkFrameCount >= 8 ? 10 : 8)
        setOffsets({})
        setManualOverrides({})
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
    setRawWalkFrames(pack.rawWalkFrames)
    setOffsets({})
    setManualOverrides({})
    setQaReport(null)
  }

  // Real-time processed South Master preview
  const processedMaster = useMemo(() => {
    if (!rawMasterBuf) return null
    const { frames } = processSpriteBatch([rawMasterBuf], {
      ...processConfig,
      chromaHex: processConfig.chromaHex === 'auto' ? chromaHex : processConfig.chromaHex,
    })
    return frames[0] ?? null
  }, [rawMasterBuf, processConfig, chromaHex])

  // Real-time processed 8-Direction Anchors
  const processedAnchors = useMemo(() => {
    const canonicalDirs: Direction8[] =
      config.directionMode === 'mirror_5' ? [...CANONICAL_5] : [...DIRECTIONS_8]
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

    const { frames } = processSpriteBatch(
      rawList,
      {
        ...processConfig,
        chromaHex: processConfig.chromaHex === 'auto' ? chromaHex : processConfig.chromaHex,
      },
      dirList
    )
    const out: Partial<Record<Direction8, PixelBuffer>> = {}
    dirList.forEach((d, idx) => {
      out[d] = frames[idx]
    })
    if (config.directionMode === 'mirror_5') {
      for (const [targetDir, srcDir] of Object.entries(MIRROR_SOURCE) as [
        Direction8,
        Direction8,
      ][]) {
        if (out[srcDir]) out[targetDir] = mirrorHorizontal(out[srcDir]!)
      }
    }
    return out
  }, [rawAnchors, config.directionMode, processConfig, chromaHex])

  // Real-time processed 8-Direction Walk Matrix + Master Sprite Sheet
  const processedWalk = useMemo(() => {
    return buildProcessed8DirWalk({
      rawFramesByDir: rawWalkFrames,
      directionMode: config.directionMode,
      frameCount: config.walkFrameCount,
      processConfig: {
        ...processConfig,
        chromaHex: processConfig.chromaHex === 'auto' ? chromaHex : processConfig.chromaHex,
      },
      offsets,
      manualOverrides,
    })
  }, [
    rawWalkFrames,
    config.directionMode,
    config.walkFrameCount,
    processConfig,
    chromaHex,
    offsets,
    manualOverrides,
  ])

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
      setRawWalkFrames({})
      setOffsets({})
      setManualOverrides({})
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

  // --- Step 3: Per-Direction Streaming Parallel Walk Generator (Try 1 First or Fill Remaining) ---
  const handleGenerateDirections = async (targetDirs: Direction8[]) => {
    setErrorBanner(null)
    if (demoMode) {
      const currentPreset = DEMO_PRESETS.find((p) => p.bible.name === bible?.name) || DEMO_PRESETS[0]
      await loadDemoCharacter(currentPreset.id, config.walkFrameCount, config.spriteSize)
      return
    }
    if (!rawMasterDataUrl || !bible) {
      setErrorBanner('请先完成第 1~2 步的角色定妆与 8 方位锚点。')
      return
    }
    if (targetDirs.length === 0) return

    const isOmni = config.walkFrameCount === 8 || config.walkEngine === 'video_omni'
    setBusy(true)
    setDirProgress((prev) => {
      const next = { ...prev }
      for (const d of targetDirs) {
        next[d] = { status: 'queued' }
      }
      return next
    })

    const errors: { dir: Direction8; msg: string }[] = []
    const queue = [...targetDirs]
    const concurrency = Math.min(3, queue.length)

    const workers = Array.from({ length: concurrency }, async () => {
      while (queue.length > 0) {
        const dir = queue.shift()
        if (!dir) break

        setDirProgress((prev) => ({
          ...prev,
          [dir]: {
            status: 'running',
            label: isOmni ? 'Omni 生成视频中...' : '生成行走帧...',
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
            config,
            bible,
            chromaHex,
            models,
          })

          const tiles = await sliceDataUrlToBuffers(res.stripDataUrl, res.cols, res.rows)
          setRawWalkFrames((prev) => ({ ...prev, [dir]: tiles.slice(0, res.frameCount) }))
          setManualOverrides((prev) => {
            const next = { ...prev }
            delete next[dir]
            return next
          })

          if (res.videoDataUrl) {
            const cm = res.cycleMeta
            setCachedVideos((prev) => ({
              ...prev,
              [dir]: {
                videoUrl: res.videoDataUrl!,
                startNorm: cm && cm.decodedFrames > 0 ? cm.startIdx / cm.decodedFrames : 0.12,
                periodNorm: cm && cm.decodedFrames > 0 ? cm.period / cm.decodedFrames : 0.48,
              },
            }))
          }

          setDirProgress((prev) => ({ ...prev, [dir]: { status: 'done' } }))
          addCost(
            isOmni
              ? { videoCalls: 1, estimatedUsd: res.estimatedCostUsd }
              : { imageCalls: 1, estimatedUsd: res.estimatedCostUsd }
          )
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          errors.push({ dir, msg })
          setDirProgress((prev) => ({ ...prev, [dir]: { status: 'error', error: msg } }))
        }
      }
    })

    try {
      await Promise.all(workers)
      if (errors.length > 0) {
        setErrorBanner(
          `部分方向生成失败：${errors.map((e) => `${e.dir}(${e.msg})`).join('；')}，可在顶部进度条或对应行一键重试。`
        )
      }
    } finally {
      setBusy(false)
      setBusyLabel('')
    }
  }

  // --- Step 3C: Run Gemini 4 Vision QA on Final 8-Dir Sheet ---
  const handleRunQA = async () => {
    if (!bible || !processedWalk.masterSheet) return
    setQaBusy(true)
    setErrorBanner(null)
    try {
      const sheetDataUrl = pixelBufferToDataUrl(processedWalk.masterSheet)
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
    setManualOverrides((prev) => ({
      ...prev,
      [dir]: { ...(prev[dir] || {}), [frameIdx]: buf },
    }))
    setOffsets((prev) => {
      const existing = prev[dir]
        ? [...prev[dir]!]
        : Array.from({ length: config.walkFrameCount }, () => ({ dx: 0, dy: 0 }))
      existing[frameIdx] = offset
      return { ...prev, [dir]: existing }
    })
  }

  const handleResetFrameEdit = (dir: Direction8, frameIdx: number) => {
    setManualOverrides((prev) => {
      const copy = { ...(prev[dir] || {}) }
      delete copy[frameIdx]
      return { ...prev, [dir]: copy }
    })
    setOffsets((prev) => {
      if (!prev[dir]) return prev
      const arr = [...prev[dir]!]
      arr[frameIdx] = { dx: 0, dy: 0 }
      return { ...prev, [dir]: arr }
    })
  }

  // --- Import Local MP4 (Veo / Kling / Seedance / Flow) & Zero-Cost Video Trimmer ---
  const handleImportVideoForDirection = (dir: Direction8, file: File) => {
    setErrorBanner(null)
    const objUrl = URL.createObjectURL(file)
    setCachedVideos((prev) => ({
      ...prev,
      [dir]: { videoUrl: objUrl, startNorm: 0.1, periodNorm: 0.5 },
    }))
  }

  const handleApplyVideoTrim = (
    dir: Direction8,
    rawFrames: PixelBuffer[],
    frameCount: 4 | 6 | 8,
    windowMeta: { startNorm: number; periodNorm: number }
  ) => {
    setRawWalkFrames((prev) => ({ ...prev, [dir]: rawFrames }))
    setManualOverrides((prev) => {
      const next = { ...prev }
      delete next[dir]
      return next
    })
    setCachedVideos((prev) =>
      prev[dir]
        ? {
            ...prev,
            [dir]: {
              ...prev[dir]!,
              startNorm: windowMeta.startNorm,
              periodNorm: windowMeta.periodNorm,
            },
          }
        : prev
    )
    if (frameCount !== config.walkFrameCount) {
      setConfig((c) => ({ ...c, walkFrameCount: frameCount }))
      setFps(frameCount >= 8 ? 10 : 8)
    }
    setDirProgress((prev) => ({ ...prev, [dir]: { status: 'done' } }))
  }

  const completedSteps: Record<StudioStep, boolean> = {
    concept: Boolean(rawMasterBuf && bible),
    turnaround: Boolean(rawAnchors.S && rawAnchors.N && rawAnchors.E),
    studio: Boolean(rawWalkFrames.S && rawWalkFrames.S.length > 0),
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
            onNextStage={() => {
              setActiveStep('turnaround')
              if (!demoMode && !rawAnchors.N) {
                void handleGenerateTurnaround()
              }
            }}
          />
        )}

        {activeStep === 'turnaround' && (
          <TurnaroundStage
            directionMode={config.directionMode}
            onDirectionModeChange={(mode) => setConfig((c) => ({ ...c, directionMode: mode }))}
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
            characterName={bible?.name || 'pixel_hero'}
            bible={bible}
            chromaHex={chromaHex}
            framesByDir={processedWalk.framesByDir}
            masterSheet={processedWalk.masterSheet}
            palette={processedWalk.palette}
            processConfig={processConfig}
            onProcessConfigChange={setProcessConfig}
            offsets={offsets}
            fps={fps}
            onFpsChange={setFps}
            demoMode={demoMode}
            busy={busy}
            dirProgress={dirProgress}
            cachedVideos={cachedVideos}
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
