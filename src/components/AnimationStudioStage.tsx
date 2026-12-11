import {
  lazy,
  memo,
  startTransition,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react'
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Compass,
  Download,
  Film,
  FlipHorizontal2,
  Footprints,
  Keyboard,
  Loader2,
  Palette,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Ruler,
  Scissors,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Swords,
  Upload,
  User,
  X,
  Zap,
} from 'lucide-react'
import {
  ACTION_LABELS_ZH,
  CANONICAL_5,
  DIRECTIONS_8,
  DIRECTION_LABELS_ZH,
  DIRECTION_MODE_LABELS_ZH,
  estimateDataUrlBytes,
  estimateImageUnitUsd,
  estimateVideoUnitUsd,
  formatBytesApprox,
  formatUsdApprox,
  GEMINI_IMAGE_SIZE_PIXELS,
  isCombatVfxAction,
  isCoreStudioAction,
  MIRROR_SOURCE,
  MOTION_LOOP_LABELS_ZH,
  MOTION_RENDER_STYLE_LABELS_ZH,
  resolveActionCanvasScale,
  SOURCE_RENDER_LABELS_ZH,
  type ActionChoreographySpec,
  type ActionType,
  type ActionVfxMode,
  type CharacterBible,
  type CharacterConfig,
  type ChromaKeyColor,
  type Direction8,
  type FrameOffset,
  type GeminiImageSize,
  type IdleMotionPreset,
  type MotionAmplitudeTier,
  type MotionClipMeta,
  type MotionRenderStyle,
  type PixelProcessConfig,
  type ProjectHistoryEntry,
  type QAFrameReport,
  type SpriteCalibrationAnchor,
  type StyleCapabilities,
  type SyncExportConfig,
  type SyncExportResult,
  type WalkFrameCount,
} from '@shared/types'
import type { SkeletonClip } from '@shared/skeletonCore'
import { getOpaqueBBox, pickActionPeakFrameIndexFromBuffers, type PixelBuffer } from '@shared/pixelCore'
import { pixelBufferToCanvas } from '@/lib/pixelEngine'
import {
  compileRuntimeCanvases,
  DIR_TO_VEC,
  drawCharacterFrameOnCanvas,
  type PlayableActionPool,
} from '@/lib/characterRuntime'
import {
  createInitialPreviewState,
  PREVIEW_STATE_LABELS_ZH,
  stepPreviewController,
  type PreviewActionState,
  type PreviewControllerState,
} from '@/lib/previewState'
import { slugifyName, type ExportActionPayload } from '@/lib/exporters'
import { PixelCanvas } from './PixelCanvas'
import { VersionPickerPopover } from './VersionPickerPopover'
import { StudioInspectorPanel } from './StudioInspectorPanel'

const PixelFrameEditorModal = lazy(() =>
  import('./PixelFrameEditorModal').then((m) => ({ default: m.PixelFrameEditorModal }))
)
const VideoCycleTrimmerModal = lazy(() =>
  import('./VideoCycleTrimmerModal').then((m) => ({ default: m.VideoCycleTrimmerModal }))
)
const MotionLibraryModal = lazy(() =>
  import('./MotionLibraryModal').then((m) => ({ default: m.MotionLibraryModal }))
)
const Puppet3DCanvas = lazy(() =>
  import('./Puppet3DCanvas').then((m) => ({ default: m.Puppet3DCanvas }))
)

export type DirTaskStatus = 'idle' | 'queued' | 'running' | 'done' | 'error'

export interface DirProgressInfo {
  status: DirTaskStatus
  label?: string
  error?: string
}

export interface CachedDirVideo {
  videoUrl: string
  startNorm?: number
  periodNorm?: number
}

export type PreviewActionPool = PlayableActionPool

interface AnimationStudioStageProps {
  config: CharacterConfig
  onConfigChange: (next: CharacterConfig) => void
  imageSize?: GeminiImageSize
  onImageSizeChange?: (size: GeminiImageSize) => void
  onOpenBibleModal?: () => void
  onJumpToTurnaround: () => void
  motionCatalog: MotionClipMeta[]
  pinnedActions: ActionType[]
  onPinMotion: (motion: MotionClipMeta) => void
  onUnpinAction: (action: ActionType) => void
  onMotionsChanged: () => Promise<void>
  activeAction: ActionType
  activeActionHasFrames: boolean
  /** Directions that already have persisted/generated raw frames for `activeAction` (survives reload!) */
  readyActionDirs?: Direction8[]
  onActionChange: (action: ActionType) => void
  /** Trigger on-demand background hydration of a secondary action (e.g. pressing J for attack) */
  onRequestAction?: (action: ActionType) => void
  actionReadyCounts: Record<string, number>
  /** Pre-processed pools for the 3 interactive preview states (`walk` / `idle` / `attack`) with static 8-dir fallback */
  previewPools: Record<PreviewActionState, PreviewActionPool>
  /** Directions with real animation (including mirror_5 mirrors) for `activeAction` */
  activeAnimatedDirs: Direction8[]
  extraExportActions?: ExportActionPayload[]
  onResolveExtraExportActions?: () => Promise<ExportActionPayload[]>
  customSceneTiles?: { id: string; name: string; tileUrl: string }[]
  characterName: string
  bible: CharacterBible | null
  chromaHex: ChromaKeyColor
  framesByDir: Record<Direction8, PixelBuffer[]>
  rawActionFrameSize?: { width: number; height: number } | null
  masterSheet: PixelBuffer
  palette: string[]
  processConfig: PixelProcessConfig
  onProcessConfigChange: (next: PixelProcessConfig) => void
  capabilities?: StyleCapabilities
  onOpenStyleLab?: () => void
  offsets: Partial<Record<Direction8, FrameOffset[]>>
  fps: number
  onFpsChange: (fps: number) => void
  demoMode: boolean
  busy: boolean
  dirProgress: Partial<Record<Direction8, DirProgressInfo>>
  cachedVideos: Partial<Record<Direction8, CachedDirVideo>>
  qaReport: QAFrameReport | null
  qaBusy: boolean
  onGenerateDirections: (dirs: Direction8[]) => Promise<void>
  actionHistorySnapshots?: ProjectHistoryEntry[]
  actionBatchHistory?: ProjectHistoryEntry[]
  activeActionBatchVersionId?: string | null
  actionDirHistoryByDir?: Partial<Record<Direction8, ProjectHistoryEntry[]>>
  activeActionDirVersionIds?: Partial<Record<Direction8, string>>
  onCreateManualActionBatchSnapshot?: () => Promise<void>
  onRestoreActionHistoryBatch?: (snapshotIds: string[]) => Promise<void>
  onRestoreHistoryVersion?: (snapshotId: string) => Promise<void>
  onToggleHistoryStar?: (snapshotId: string) => Promise<void>
  onDeleteHistoryVersion?: (snapshotId: string) => Promise<void>
  onRunQA: () => Promise<void>
  onApplyFrameEdit: (
    dir: Direction8,
    frameIdx: number,
    buf: PixelBuffer,
    offset: FrameOffset
  ) => void
  onResetFrameEdit: (dir: Direction8, frameIdx: number) => void
  onImportVideoForDirection: (dir: Direction8, file: File) => void
  onApplyVideoTrim: (
    dir: Direction8,
    rawFrames: PixelBuffer[],
    frameCount: number,
    windowMeta: { startNorm: number; periodNorm: number }
  ) => void
  /** Locked cross-action character body height in output pixels */
  canonicalBodyPx?: number
  /** Standard 1.0H adult hero height in output pixels (for ruler reference) */
  standardBodyPx?: number
  /** Whether current action's wide weapons/limbs touched canvas edge and triggered clamping */
  activeScaleClamped?: boolean
  /** Latest measured maxSilhouetteDrift per direction for active action (micro-motion stability readout) */
  activeDriftMap?: Partial<Record<Direction8, number>>
  /** Persisted calibrations for active action's directions (AI vision or manual) */
  activeActionCalibrations?: Partial<Record<Direction8, SpriteCalibrationAnchor>>
  /** Persisted calibrations for static 8-dir anchors (used when clicking calibrate on an ungenerated fallback dir) */
  anchorCalibrations?: Partial<Record<Direction8, SpriteCalibrationAnchor>>
  calibratingAction?: boolean
  onCalibrateActiveAction?: () => Promise<void>
  onOpenDirCalibrator?: (dir: Direction8, scope: 'action' | 'anchors') => void
  syncExportConfig: SyncExportConfig
  onSaveSyncExportConfig: (next: SyncExportConfig) => Promise<void>
  onSyncExportToDisk: (override?: SyncExportConfig) => Promise<SyncExportResult | null>
  lastSyncResult?: SyncExportResult | null
}

type ArenaTheme = 'meadow' | 'dungeon' | 'checker' | 'darkgrid'
type SandboxMode = 'free' | 'treadmill' | 'live3d' | 'video'
type VideoViewMode = 'ai' | 'template' | 'compare'

const STAGE_MODE_ORDER: readonly SandboxMode[] = ['free', 'treadmill', 'live3d', 'video'] as const

const PAD_LAYOUT: (Direction8 | 'STOP')[] = ['NW', 'N', 'NE', 'W', 'STOP', 'E', 'SW', 'S', 'SE']

/** Fast early-exit visibility test (avoids full-frame getOpaqueBBox scan when only checking presence) */
function hasAnyOpaquePixel(buf: PixelBuffer, alphaThreshold = 128): boolean {
  const data = buf.data
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] >= alphaThreshold) return true
  }
  return false
}

/**
 * Lightweight zero-React-re-render animated thumbnail canvas for each row in the 8-direction matrix.
 * Subscribes to ONE shared visibility-aware matrix clock instead of spawning 8 independent setIntervals.
 */
const AnimatedRowThumb = memo(function AnimatedRowThumb({
  canvases,
  playing,
  subscribeTick,
  size = 48,
  smooth = false,
}: {
  canvases: HTMLCanvasElement[]
  playing: boolean
  subscribeTick: (listener: (tick: number) => void) => () => void
  size?: number
  smooth?: boolean
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  const dpr =
    typeof window !== 'undefined' ? Math.max(1, Math.min(3, window.devicePixelRatio || 1)) : 1
  const backingSize = Math.max(1, Math.round(size * dpr))

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ctx = el.getContext('2d')
    if (!ctx) return

    const draw = (tick: number) => {
      ctx.clearRect(0, 0, backingSize, backingSize)
      const len = canvases.length
      if (len === 0) return
      const src = canvases[tick % len]
      if (!src || src.width === 0 || src.height === 0) return
      ctx.imageSmoothingEnabled = smooth
      if (smooth) ctx.imageSmoothingQuality = 'high'
      const rawScale = Math.min(backingSize / src.width, backingSize / src.height)
      const s = !smooth && rawScale >= 1 ? Math.floor(rawScale) : rawScale
      const dw = Math.max(1, Math.round(src.width * s))
      const dh = Math.max(1, Math.round(src.height * s))
      ctx.drawImage(
        src,
        Math.floor((backingSize - dw) / 2),
        Math.floor((backingSize - dh) / 2),
        dw,
        dh
      )
    }

    draw(0)
    if (!playing || canvases.length <= 1) return
    return subscribeTick(draw)
  }, [canvases, playing, subscribeTick, backingSize, smooth])

  return (
    <canvas
      ref={ref}
      width={backingSize}
      height={backingSize}
      className={`${smooth ? '' : 'pixel-crisp '}block`}
      style={{ width: size, height: size }}
    />
  )
})

/**
 * 720p template MP4 player with zero-flicker cache hits (<120ms) and an honest elapsed-seconds
 * stopwatch + smooth progress bar whenever a new MP4 is being rendered on-demand for the first time.
 */
function TemplateVideoPlayer({
  src,
  badge,
  isOpenPose,
  compact = false,
}: {
  src: string
  badge: string
  isOpenPose: boolean
  compact?: boolean
}) {
  const [showOverlay, setShowOverlay] = useState(false)
  const [elapsedSec, setElapsedSec] = useState(0)
  const [failed, setFailed] = useState(false)
  const [videoMeta, setVideoMeta] = useState<{
    width: number
    height: number
    duration: number
  } | null>(null)
  const settledRef = useRef(false)
  const timersRef = useRef<{ show: number | null; tick: number | null }>({ show: null, tick: null })

  const clearTimers = () => {
    if (timersRef.current.show !== null) {
      window.clearTimeout(timersRef.current.show)
      timersRef.current.show = null
    }
    if (timersRef.current.tick !== null) {
      window.clearInterval(timersRef.current.tick)
      timersRef.current.tick = null
    }
  }

  const markReady = () => {
    settledRef.current = true
    clearTimers()
    setShowOverlay(false)
  }

  useEffect(() => {
    settledRef.current = false
    clearTimers()
    setShowOverlay(false)
    setElapsedSec(0)
    setFailed(false)
    setVideoMeta(null)
    const startedAt = performance.now()
    timersRef.current.show = window.setTimeout(() => {
      if (settledRef.current) return
      setShowOverlay(true)
      timersRef.current.tick = window.setInterval(() => {
        if (settledRef.current) {
          clearTimers()
          return
        }
        setElapsedSec((performance.now() - startedAt) / 1000)
      }, 100)
    }, 120)

    return () => {
      settledRef.current = true
      clearTimers()
    }
  }, [src])

  const progressPct = Math.min(92, Math.round(100 * (1 - Math.exp(-elapsedSec / 2.0))))

  return (
    <div
      className={`relative flex aspect-video w-full items-center justify-center overflow-hidden ${
        compact ? 'rounded-lg border border-slate-800' : ''
      } ${isOpenPose ? 'bg-black' : 'bg-[#E2E8F0]'}`}
    >
      <span
        className={`pointer-events-none absolute z-10 rounded bg-slate-950/85 font-mono font-semibold text-amber-300 tabular-nums ${
          compact ? 'top-2 left-2 px-2 py-0.5 text-[10px]' : 'top-2.5 left-2.5 px-2.5 py-1 text-[11px]'
        }`}
      >
        {badge}
        {videoMeta
          ? ` · ${videoMeta.width}×${videoMeta.height} · ${videoMeta.duration.toFixed(1)}s`
          : ''}
      </span>
      <video
        key={src}
        src={src}
        controls
        loop
        autoPlay
        muted
        playsInline
        onLoadedMetadata={(e) => {
          const v = e.currentTarget
          if (v.videoWidth > 0 && v.videoHeight > 0) {
            setVideoMeta({
              width: v.videoWidth,
              height: v.videoHeight,
              duration: Number.isFinite(v.duration) ? v.duration : 0,
            })
          }
        }}
        onLoadedData={markReady}
        onCanPlay={markReady}
        onError={() => {
          settledRef.current = true
          clearTimers()
          setShowOverlay(false)
          setFailed(true)
        }}
        className="h-full w-full object-contain"
      />
      {showOverlay && !failed && (
        <div
          aria-live="polite"
          className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-2.5 bg-slate-950/80 px-5 text-center backdrop-blur-[2px]"
        >
          <div className="flex items-center gap-2 text-xs font-semibold text-amber-200">
            <Loader2 className="h-4 w-4 animate-spin text-amber-300" aria-hidden="true" />
            <span>
              首次渲染 720p {isOpenPose ? 'OpenPose 骨架' : '3D 素模'}视频…
            </span>
          </div>
          <div className="w-full max-w-[240px] space-y-1">
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
              <div
                className="h-full rounded-full bg-cyan-400 transition-[width] duration-150"
                style={{ width: `${Math.max(12, progressPct)}%` }}
              />
            </div>
            <div className="flex items-center justify-between font-mono text-[11px] text-slate-300 tabular-nums">
              <span>已耗时 {elapsedSec.toFixed(1)}s</span>
              <span className="text-slate-400">预计 2–4s</span>
            </div>
          </div>
          <p className="text-[11px] text-slate-400">完成后会缓存到本地，下次秒播</p>
        </div>
      )}
      {failed && (
        <div
          role="alert"
          className="absolute inset-0 z-20 flex items-center justify-center bg-slate-950/85 p-4 text-center text-xs text-rose-200"
        >
          参考视频加载失败，请重试或切换其他方向。
        </div>
      )}
    </div>
  )
}

export function AnimationStudioStage({
  config,
  onConfigChange,
  imageSize = '1K',
  onImageSizeChange,
  onOpenBibleModal,
  onJumpToTurnaround,
  motionCatalog,
  pinnedActions,
  onPinMotion,
  onUnpinAction,
  onMotionsChanged,
  activeAction,
  activeActionHasFrames,
  readyActionDirs = [],
  onActionChange,
  onRequestAction,
  actionReadyCounts,
  previewPools,
  activeAnimatedDirs,
  extraExportActions = [],
  onResolveExtraExportActions,
  customSceneTiles = [],
  characterName,
  bible,
  chromaHex,
  framesByDir,
  rawActionFrameSize = null,
  masterSheet,
  palette,
  processConfig,
  onProcessConfigChange,
  capabilities,
  onOpenStyleLab,
  offsets,
  fps,
  onFpsChange,
  demoMode,
  busy,
  dirProgress,
  cachedVideos,
  qaReport,
  qaBusy,
  onGenerateDirections,
  actionHistorySnapshots = [],
  actionBatchHistory = [],
  activeActionBatchVersionId = null,
  actionDirHistoryByDir = {},
  activeActionDirVersionIds = {},
  onCreateManualActionBatchSnapshot,
  onRestoreActionHistoryBatch,
  onRestoreHistoryVersion,
  onToggleHistoryStar,
  onDeleteHistoryVersion,
  onRunQA,
  onApplyFrameEdit,
  onResetFrameEdit,
  onImportVideoForDirection,
  onApplyVideoTrim,
  canonicalBodyPx,
  standardBodyPx,
  activeScaleClamped = false,
  activeDriftMap = {},
  activeActionCalibrations = {},
  anchorCalibrations = {},
  calibratingAction = false,
  onCalibrateActiveAction,
  onOpenDirCalibrator,
  syncExportConfig,
  onSaveSyncExportConfig,
  onSyncExportToDisk,
  lastSyncResult,
}: AnimationStudioStageProps) {
  const frameCount = config.walkFrameCount
  const frameSize = processConfig.targetSize
  const activeMotionMeta = useMemo(
    () => motionCatalog.find((m) => m.id === activeAction) || null,
    [motionCatalog, activeAction]
  )
  const activeLoopMode =
    activeMotionMeta?.loopMode ?? (activeAction === 'death' ? 'oneshot_hold' : 'loop')
  const isActiveLooping = activeLoopMode === 'loop'
  const isNb3MocapEngine = config.walkEngine === 'nb3_mocap_strip'
  const isOmniEngine =
    !isNb3MocapEngine &&
    (config.walkFrameCount === 8 || config.walkEngine === 'video_omni' || activeAction !== 'walk')
  const canonicalDirs: Direction8[] =
    config.directionMode === 'mirror_5' ? [...CANONICAL_5] : [...DIRECTIONS_8]
  const actionLabelShort =
    activeMotionMeta?.labelZh ||
    (ACTION_LABELS_ZH[activeAction] ? ACTION_LABELS_ZH[activeAction].split(' ')[0] : activeAction)
  const slug = slugifyName(characterName)

  const useMultiView = config.useMultiViewVideoRef ?? true
  const useMotionTpl = config.useMotionTemplate ?? true
  const isCombatVfxCandidate = isCombatVfxAction(activeAction, activeMotionMeta)
  const activeChoreography: ActionChoreographySpec = useMemo(
    () => ({
      vfxMode: config.actionChoreographies?.[activeAction]?.vfxMode || 'unified_baked_vfx',
      vfxPrompt: config.actionChoreographies?.[activeAction]?.vfxPrompt || '',
      heroDirection: config.actionChoreographies?.[activeAction]?.heroDirection ?? null,
      heroPeakFrameIndex: config.actionChoreographies?.[activeAction]?.heroPeakFrameIndex ?? null,
    }),
    [config.actionChoreographies, activeAction]
  )
  const activeVfxMode: ActionVfxMode = activeChoreography.vfxMode
  const updateActiveChoreography = (patch: Partial<ActionChoreographySpec>) => {
    onConfigChange({
      ...config,
      actionChoreographies: {
        ...(config.actionChoreographies || {}),
        [activeAction]: {
          ...activeChoreography,
          ...patch,
        },
      },
    })
  }

  const readyCanonicalSet = useMemo(() => {
    const s = new Set<Direction8>()
    for (const d of readyActionDirs) s.add(d)
    for (const d of canonicalDirs) {
      if (dirProgress[d]?.status === 'done') s.add(d)
    }
    return s
  }, [readyActionDirs, canonicalDirs, dirProgress])

  const completedCanonicalDirs = canonicalDirs.filter((d) => readyCanonicalSet.has(d))
  const missingCanonicalDirs = canonicalDirs.filter((d) => !readyCanonicalSet.has(d))
  const hasPartialProgress =
    completedCanonicalDirs.length > 0 && missingCanonicalDirs.length > 0
  const allCanonicalReady =
    completedCanonicalDirs.length === canonicalDirs.length && canonicalDirs.length > 0
  const remainingDirs = hasPartialProgress ? missingCanonicalDirs : canonicalDirs
  const skipSummaryLabel =
    completedCanonicalDirs.length <= 2
      ? `跳过 ${completedCanonicalDirs.join('/')}`
      : `跳过已生成 ${completedCanonicalDirs.length} 向`
  const isEastReady = readyCanonicalSet.has('E')

  const effectiveHeroDir: Direction8 | null = useMemo(() => {
    if (!isCombatVfxCandidate) return null
    if (
      activeChoreography.heroDirection &&
      readyCanonicalSet.has(activeChoreography.heroDirection)
    ) {
      return activeChoreography.heroDirection
    }
    if (readyCanonicalSet.has('E')) return 'E'
    return completedCanonicalDirs[0] ?? null
  }, [
    isCombatVfxCandidate,
    activeChoreography.heroDirection,
    readyCanonicalSet,
    completedCanonicalDirs,
  ])

  const heroDirFrames = useMemo(
    () => (effectiveHeroDir ? framesByDir[effectiveHeroDir] || [] : []),
    [effectiveHeroDir, framesByDir]
  )

  const effectiveHeroPeakIdx = useMemo(() => {
    if (heroDirFrames.length === 0) return 0
    const manual = activeChoreography.heroPeakFrameIndex
    if (typeof manual === 'number' && manual >= 0 && manual < heroDirFrames.length) {
      return manual
    }
    return pickActionPeakFrameIndexFromBuffers(heroDirFrames, chromaHex)
  }, [heroDirFrames, activeChoreography.heroPeakFrameIndex, chromaHex])

  const hasLockedHeroVfxRef =
    isOmniEngine &&
    isCombatVfxCandidate &&
    activeVfxMode === 'unified_baked_vfx' &&
    Boolean(effectiveHeroDir && heroDirFrames.length > 0)

  const omniInputRefs = {
    multiViewRef: useMultiView,
    motionTemplate: useMotionTpl,
    heroAttackRef: hasLockedHeroVfxRef,
  }
  const singleImageCostUsd = estimateImageUnitUsd(imageSize)
  const video1080CostLabel = formatUsdApprox(estimateVideoUnitUsd('1080p', 3, omniInputRefs))
  const video720CostLabel = formatUsdApprox(estimateVideoUnitUsd('720p', 3, omniInputRefs))
  const video360CostLabel = formatUsdApprox(estimateVideoUnitUsd('360p', 3, omniInputRefs))
  const perDirCostUsd = isOmniEngine
    ? estimateVideoUnitUsd(config.videoResolution || '720p', 3, omniInputRefs)
    : isNb3MocapEngine
      ? estimateImageUnitUsd(imageSize === '4K' ? '4K' : '2K')
      : config.walkFrameCount === 4
        ? singleImageCostUsd * 2
        : singleImageCostUsd
  const perDirCostLabel = formatUsdApprox(perDirCostUsd)
  const engineKindLabel = isOmniEngine
    ? 'AI 生视频'
    : isNb3MocapEngine
      ? 'NB3 四色3D动捕条'
      : 'AI 生图'
  const omniRawCellPx =
    config.sourceRenderMode === 'hd_2d_art' ? 512 : config.spriteSize >= 96 ? 384 : 256

  const anyProgressVisible = canonicalDirs.some(
    (d) => dirProgress[d] && dirProgress[d]!.status !== 'idle'
  )

  // Progressive disclosure panel for generation parameters & tools
  const [genSettingsOpen, setGenSettingsOpen] = useState(false)
  const [restoringActionHistory, setRestoringActionHistory] = useState(false)

  // Sandbox state (defaults to interactive 3-state playable preview: idle / walk / attack)
  const [sandboxMode, setSandboxMode] = useState<SandboxMode>('free')
  const [videoViewMode, setVideoViewMode] = useState<VideoViewMode>('ai')
  const [treadmillWalking, setTreadmillWalking] = useState(true)
  const [live3dClip, setLive3dClip] = useState<SkeletonClip | null>(null)
  const [live3dLoading, setLive3dLoading] = useState(false)
  const [live3dError, setLive3dError] = useState<string | null>(null)
  const [live3dPlaying, setLive3dPlaying] = useState(true)
  const [live3dSpeed, setLive3dSpeed] = useState(1)
  const [live3dTurntable, setLive3dTurntable] = useState(false)
  const [live3dScrub, setLive3dScrub] = useState<number | null>(null)
  const [live3dTime, setLive3dTime] = useState<{ t: number; dur: number }>({ t: 0, dur: 1 })
  const isHdSmooth = processConfig.outputMode === 'hd_smooth'
  const arenaDpr =
    typeof window !== 'undefined' ? Math.max(1, Math.min(3, window.devicePixelRatio || 1)) : 1
  const ARENA_W = 640
  const ARENA_H = 360
  const defaultArenaScale = (sz: number, smoothMode: boolean): number => {
    if (smoothMode) return 1
    const logicalMult = sz >= 128 ? 1 : sz >= 64 ? 2 : sz >= 48 ? 3 : 4
    return Math.max(1, Math.round(logicalMult * arenaDpr))
  }
  const [theme, setTheme] = useState<ArenaTheme>('meadow')
  const [customTileUrl, setCustomTileUrl] = useState<string | null>(null)
  const [loadedCustomTileImg, setLoadedCustomTileImg] = useState<HTMLImageElement | null>(null)
  const [scale, setScale] = useState<number>(() => defaultArenaScale(frameSize, isHdSmooth))
  const [showShadow, setShowShadow] = useState(true)
  const [showHitbox, setShowHitbox] = useState(false)
  const [showRuler, setShowRuler] = useState(false)
  const activeAmplitudeTier: MotionAmplitudeTier =
    activeMotionMeta?.amplitudeTier ||
    (activeAction === 'idle' ? 'micro' : activeAction === 'walk' ? 'moderate' : 'dynamic')
  const isWideAttackCandidate =
    activeMotionMeta?.framingProfile === 'wide_attack' ||
    activeAction === 'attack' ||
    activeScaleClamped
  const activeCanvasScaleMult = resolveActionCanvasScale(
    activeAction,
    config.actionCanvasScales,
    activeMotionMeta?.framingProfile
  )
  const effectiveActionFrameSize = Math.round(frameSize * activeCanvasScaleMult)
  const activeIdlePreset: IdleMotionPreset = config.idleMotionPreset || 'micro_calm'
  const effectiveStdBodyPx =
    standardBodyPx ?? Math.round(processConfig.targetSize * (isHdSmooth ? 0.625 : 0.667))
  const effectiveBodyPx = canonicalBodyPx ?? effectiveStdBodyPx
  const [currentDir, setCurrentDir] = useState<Direction8>('S')
  const [livePreviewState, setLivePreviewState] = useState<PreviewActionState>('idle')
  const [autoWalk, setAutoWalk] = useState(false)
  const [padDir, setPadDir] = useState<Direction8 | null>(null)
  const [matrixPlaying, setMatrixPlaying] = useState(true)
  // Paint above-the-fold Arena + Inspector on Frame 1, then progressively mount the 8 matrix rows
  // in 2-row waves (16 canvases/frame) so switching back to 角色工坊 stays buttery 60fps with 0 Long Tasks!
  const [matrixVisibleRows, setMatrixVisibleRows] = useState(0)
  useEffect(() => {
    let cancelled = false
    let rafId = 0
    const step = (nextCount: number) => {
      rafId = requestAnimationFrame(() => {
        if (cancelled) return
        startTransition(() => setMatrixVisibleRows(nextCount))
        if (nextCount < DIRECTIONS_8.length) {
          step(Math.min(DIRECTIONS_8.length, nextCount + 2))
        }
      })
    }
    step(2)
    return () => {
      cancelled = true
      cancelAnimationFrame(rafId)
    }
  }, [])
  const actionTablistRef = useRef<HTMLDivElement>(null)
  const stageTablistRef = useRef<HTMLDivElement>(null)

  // Modals
  const [motionLibraryOpen, setMotionLibraryOpen] = useState(false)
  const [editingTarget, setEditingTarget] = useState<{ dir: Direction8; frameIdx: number } | null>(
    null
  )
  const [trimmingDir, setTrimmingDir] = useState<Direction8 | null>(null)
  const [pendingImportDir, setPendingImportDir] = useState<Direction8>('E')
  const videoFileRef = useRef<HTMLInputElement>(null)
  const arenaBoxRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const matrixSectionRef = useRef<HTMLElement>(null)
  const matrixTickListenersRef = useRef<Set<(tick: number) => void>>(new Set())
  const wakeMatrixTickerRef = useRef<(() => void) | null>(null)
  const subscribeMatrixTick = useCallback((listener: (tick: number) => void) => {
    matrixTickListenersRef.current.add(listener)
    wakeMatrixTickerRef.current?.()
    return () => {
      matrixTickListenersRef.current.delete(listener)
    }
  }, [])

  useEffect(() => {
    setScale(defaultArenaScale(frameSize, isHdSmooth))
  }, [frameSize, isHdSmooth])

  useEffect(() => {
    if (!customTileUrl) {
      setLoadedCustomTileImg(null)
      return
    }
    let cancelled = false
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => {
      if (!cancelled) setLoadedCustomTileImg(img)
    }
    img.onerror = () => {
      if (!cancelled) setLoadedCustomTileImg(null)
    }
    img.src = customTileUrl
    return () => {
      cancelled = true
    }
  }, [customTileUrl])

  // Pre-render static sandbox arena background once per theme
  const arenaBgCanvas = useMemo(() => {
    const w = 640
    const h = 360
    const bg = document.createElement('canvas')
    bg.width = w
    bg.height = h
    const ctx = bg.getContext('2d')!
    if (customTileUrl && loadedCustomTileImg) {
      const tileSize = 128
      ctx.imageSmoothingEnabled = isHdSmooth
      for (let y = 0; y < h; y += tileSize) {
        for (let x = 0; x < w; x += tileSize) {
          ctx.drawImage(loadedCustomTileImg, x, y, tileSize, tileSize)
        }
      }
      return bg
    }
    if (theme === 'meadow') {
      ctx.fillStyle = '#2d4c2b'
      ctx.fillRect(0, 0, w, h)
      const tile = 32
      for (let y = 0; y < h; y += tile) {
        for (let x = 0; x < w; x += tile) {
          const checker = (x / tile + y / tile) % 2 === 0
          ctx.fillStyle = checker ? '#345832' : '#2e4f2c'
          ctx.fillRect(x, y, tile, tile)
          if ((x * 7 + y * 13) % 5 === 0) {
            ctx.fillStyle = '#477640'
            ctx.fillRect(x + 8, y + 10, 4, 4)
            ctx.fillRect(x + 12, y + 14, 4, 4)
          }
          if ((x * 11 + y * 3) % 17 === 0) {
            ctx.fillStyle = '#e8c468'
            ctx.fillRect(x + 20, y + 18, 4, 4)
          }
        }
      }
      ctx.fillStyle = '#6f6556'
      ctx.fillRect(w / 2 - 44, 0, 88, h)
      ctx.fillRect(0, h / 2 - 36, w, 72)
      ctx.fillStyle = '#857a69'
      for (let y = 8; y < h; y += 24) {
        ctx.fillRect(w / 2 - 34, y, 28, 16)
        ctx.fillRect(w / 2 + 4, y + 8, 28, 14)
      }
    } else if (theme === 'dungeon') {
      ctx.fillStyle = '#1b1d29'
      ctx.fillRect(0, 0, w, h)
      const tile = 32
      for (let y = 0; y < h; y += tile) {
        for (let x = 0; x < w; x += tile) {
          ctx.fillStyle = (x / tile + y / tile) % 2 === 0 ? '#232736' : '#1f2331'
          ctx.fillRect(x + 1, y + 1, tile - 2, tile - 2)
        }
      }
    } else if (theme === 'checker') {
      const tile = 16
      for (let y = 0; y < h; y += tile) {
        for (let x = 0; x < w; x += tile) {
          ctx.fillStyle = (x / tile + y / tile) % 2 === 0 ? '#1e2432' : '#151a24'
          ctx.fillRect(x, y, tile, tile)
        }
      }
    } else {
      ctx.fillStyle = '#0b0f17'
      ctx.fillRect(0, 0, w, h)
      ctx.strokeStyle = 'rgba(34,211,238,0.12)'
      ctx.lineWidth = 1
      for (let x = 0; x <= w; x += 32) {
        ctx.beginPath()
        ctx.moveTo(x + 0.5, 0)
        ctx.lineTo(x + 0.5, h)
        ctx.stroke()
      }
      for (let y = 0; y <= h; y += 32) {
        ctx.beginPath()
        ctx.moveTo(0, y + 0.5)
        ctx.lineTo(w, y + 0.5)
        ctx.stroke()
      }
    }
    return bg
  }, [theme, customTileUrl, loadedCustomTileImg, isHdSmooth])

  // Compile 3-state preview pools once; reuse directly for `walk | idle | attack` active action (0 duplicate work!)
  const {
    canvases: previewCanvasPools,
    lifts: previewLiftPools,
    animatedSets: previewAnimatedSets,
  } = useMemo(
    () => compileRuntimeCanvases(previewPools, processConfig.footMarginPx),
    [previewPools, processConfig.footMarginPx]
  )

  const { frameCanvases, frameLiftRatios } = useMemo(() => {
    if (
      (activeAction === 'walk' || activeAction === 'idle' || activeAction === 'attack') &&
      framesByDir === previewPools[activeAction].framesByDir
    ) {
      return {
        frameCanvases: previewCanvasPools[activeAction],
        frameLiftRatios: previewLiftPools[activeAction],
      }
    }
    const map = {} as Record<Direction8, HTMLCanvasElement[]>
    const lifts = {} as Record<Direction8, number[]>
    const liftCache = new Map<PixelBuffer, number>()
    for (const dir of DIRECTIONS_8) {
      const bufs = framesByDir[dir] || []
      map[dir] = bufs.map((b) => pixelBufferToCanvas(b))
      lifts[dir] = bufs.map((b) => {
        const cached = liftCache.get(b)
        if (cached !== undefined) return cached
        const bbox = getOpaqueBBox(b)
        const floorY = Math.max(1, b.height - 1 - processConfig.footMarginPx)
        const lift = bbox
          ? Math.max(0, Math.min(1, (floorY - bbox.maxY) / Math.max(1, b.height * 0.45)))
          : 0
        liftCache.set(b, lift)
        return lift
      })
    }
    return { frameCanvases: map, frameLiftRatios: lifts }
  }, [activeAction, framesByDir, previewPools, previewCanvasPools, previewLiftPools, processConfig.footMarginPx])

  // Single shared synchronized clock for all 8 below-the-fold AnimatedRowThumb canvases.
  // Pauses completely when `contentvisibilityautostatechange` reports `event.skipped === true`
  // (with IntersectionObserver fallback when `content-visibility` is unsupported) or tab is hidden.
  useEffect(() => {
    if (!matrixPlaying) {
      wakeMatrixTickerRef.current = null
      return
    }
    let rafId = 0
    let tick = 0
    let lastAdvanceTs = performance.now()
    let isSkipped = false
    let pageVisible = typeof document === 'undefined' ? true : !document.hidden
    const intervalMs = Math.max(50, Math.round(1000 / Math.max(1, fps)))

    const stop = () => {
      if (rafId !== 0) {
        cancelAnimationFrame(rafId)
        rafId = 0
      }
    }

    const step = (now: number) => {
      rafId = 0
      if (isSkipped || !pageVisible || matrixTickListenersRef.current.size === 0) return
      if (now - lastAdvanceTs >= intervalMs) {
        tick = (tick + 1) % 100000
        lastAdvanceTs = now
        matrixTickListenersRef.current.forEach((cb) => cb(tick))
      }
      rafId = requestAnimationFrame(step)
    }

    const start = () => {
      if (rafId !== 0 || isSkipped || !pageVisible || matrixTickListenersRef.current.size === 0) return
      lastAdvanceTs = performance.now()
      rafId = requestAnimationFrame(step)
    }

    wakeMatrixTickerRef.current = start

    const onVisibilityChange = () => {
      pageVisible = !document.hidden
      if (!pageVisible) stop()
      else start()
    }
    document.addEventListener('visibilitychange', onVisibilityChange)

    const matrixEl = matrixSectionRef.current
    const supportsCV =
      typeof document !== 'undefined' && 'contentVisibility' in document.documentElement.style
    let io: IntersectionObserver | null = null
    const onCVStateChange = (event: Event) => {
      const skipped = Boolean((event as Event & { skipped?: boolean }).skipped)
      isSkipped = skipped
      if (skipped) stop()
      else start()
    }

    if (matrixEl) {
      if (supportsCV) {
        // Direct listener on the `content-visibility: auto` container (event does not reliably bubble)
        matrixEl.addEventListener('contentvisibilityautostatechange', onCVStateChange)
      } else if (typeof IntersectionObserver !== 'undefined') {
        io = new IntersectionObserver(
          (entries) => {
            const visible = entries.some((e) => e.isIntersecting)
            isSkipped = !visible
            if (isSkipped) stop()
            else start()
          },
          { rootMargin: '200px' }
        )
        io.observe(matrixEl)
      }
    }

    start()
    return () => {
      wakeMatrixTickerRef.current = null
      stop()
      document.removeEventListener('visibilitychange', onVisibilityChange)
      matrixEl?.removeEventListener('contentvisibilityautostatechange', onCVStateChange)
      io?.disconnect()
    }
  }, [matrixPlaying, fps])

  const activeAnimatedSet = useMemo(() => new Set<Direction8>(activeAnimatedDirs), [activeAnimatedDirs])

  // Refs for 60fps Sandbox loop + on-demand wake (0% CPU when static idle or off-screen)
  const keysRef = useRef<Set<string>>(new Set())
  const padDirRef = useRef<Direction8 | null>(null)
  const autoWalkRef = useRef<boolean>(false)
  const attackPendingRef = useRef<boolean>(false)
  const forceIdlePendingRef = useRef<boolean>(false)
  const wakeArenaRef = useRef<(() => void) | null>(null)
  const previewCtrlRef = useRef<PreviewControllerState>(createInitialPreviewState('S'))
  const posRef = useRef({ x: 320, y: 215 })
  const dirRef = useRef<Direction8>('S')
  const animTimeRef = useRef(0)
  const sandboxModeRef = useRef<SandboxMode>(sandboxMode)
  const treadmillWalkingRef = useRef<boolean>(treadmillWalking)

  useEffect(() => {
    padDirRef.current = padDir
    wakeArenaRef.current?.()
  }, [padDir])

  useEffect(() => {
    autoWalkRef.current = autoWalk
    if (autoWalk) wakeArenaRef.current?.()
  }, [autoWalk])

  useEffect(() => {
    sandboxModeRef.current = sandboxMode
    if (sandboxMode === 'treadmill') {
      posRef.current = { x: 320, y: 215 }
    }
    wakeArenaRef.current?.()
  }, [sandboxMode])

  useEffect(() => {
    treadmillWalkingRef.current = treadmillWalking
    wakeArenaRef.current?.()
  }, [treadmillWalking])

  const triggerPreviewAttack = () => {
    onRequestAction?.('attack')
    if (sandboxModeRef.current === 'treadmill') {
      setSandboxMode('free')
    }
    attackPendingRef.current = true
    wakeArenaRef.current?.()
  }

  const triggerPreviewIdle = () => {
    autoWalkRef.current = false
    setAutoWalk(false)
    setPadDir(null)
    keysRef.current.clear()
    forceIdlePendingRef.current = true
    wakeArenaRef.current?.()
  }

  const togglePreviewWalk = () => {
    if (sandboxModeRef.current === 'treadmill') {
      setSandboxMode('free')
    }
    setAutoWalk((prev) => {
      const next = !prev
      autoWalkRef.current = next
      if (!next) {
        forceIdlePendingRef.current = true
      }
      wakeArenaRef.current?.()
      return next
    })
  }

  const focusSandboxDirection = (dir: Direction8) => {
    dirRef.current = dir
    previewCtrlRef.current = { ...previewCtrlRef.current, direction: dir }
    setCurrentDir(dir)
    if (sandboxModeRef.current === 'treadmill') {
      setTreadmillWalking(true)
    }
    wakeArenaRef.current?.()
  }

  const handleTablistKeyDown = <T extends string>(
    e: ReactKeyboardEvent<HTMLElement>,
    items: readonly T[],
    current: T,
    onSelect: (next: T) => void,
    containerRef: React.RefObject<HTMLDivElement | null>
  ) => {
    if (items.length <= 1) return
    const idx = items.indexOf(current)
    let nextIdx = idx
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % items.length
    else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + items.length) % items.length
    else if (e.key === 'Home') nextIdx = 0
    else if (e.key === 'End') nextIdx = items.length - 1
    else return

    e.preventDefault()
    const nextItem = items[nextIdx]
    onSelect(nextItem)
    const btn = containerRef.current?.querySelector<HTMLButtonElement>(
      `[role="tab"][data-tab-key="${CSS.escape(nextItem)}"]`
    )
    btn?.focus()
    btn?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }

  // Track which directions actually contain visible pixels for the current action (fast early-exit scan)
  const populatedDirs = useMemo(() => {
    const out: Direction8[] = []
    for (const dir of DIRECTIONS_8) {
      const frames = framesByDir[dir]
      if (frames && frames.some((f) => hasAnyOpaquePixel(f))) {
        out.push(dir)
      }
    }
    return out
  }, [framesByDir])
  const populatedDirsKey = populatedDirs.join(',')

  // If the currently focused direction is blank while another direction has visible pixels, focus it
  useEffect(() => {
    if (populatedDirs.length === 0) return
    if (populatedDirs.includes(dirRef.current)) return
    const preferred: Direction8 = populatedDirs.includes('S')
      ? 'S'
      : populatedDirs.includes('E')
        ? 'E'
        : populatedDirs[0]
    dirRef.current = preferred
    previewCtrlRef.current = { ...previewCtrlRef.current, direction: preferred }
    setCurrentDir(preferred)
  }, [activeAction, characterName, populatedDirsKey])

  // Video viewer derived state
  const motionRenderStyle: MotionRenderStyle = config.motionRenderStyle || 'openpose'
  const effectiveVideoDir: Direction8 =
    config.directionMode === 'mirror_5' && MIRROR_SOURCE[currentDir]
      ? MIRROR_SOURCE[currentDir]!
      : currentDir
  const isMirroredVideoDir = effectiveVideoDir !== currentDir
  const activeCachedVideo = cachedVideos[effectiveVideoDir]
  const cachedVideoDirs = canonicalDirs.filter((d) => Boolean(cachedVideos[d]?.videoUrl))
  const templateVideoUrl = `/api/motions/${encodeURIComponent(activeAction)}/template-video?direction=${effectiveVideoDir}&perspective=${config.perspective}&style=${motionRenderStyle}&yaw=${activeMotionMeta?.yawOffsetDeg ?? 0}&v=5`

  const [aiVideoMeta, setAiVideoMeta] = useState<{
    url: string
    width: number
    height: number
    duration: number
  } | null>(null)
  const [aiVideoBytes, setAiVideoBytes] = useState<{ url: string; bytes: number } | null>(null)
  const activeVideoUrl = activeCachedVideo?.videoUrl || null
  const currentAiVideoMeta =
    activeVideoUrl && aiVideoMeta?.url === activeVideoUrl ? aiVideoMeta : null
  const currentAiVideoBytes =
    activeVideoUrl && aiVideoBytes?.url === activeVideoUrl
      ? aiVideoBytes.bytes
      : estimateDataUrlBytes(activeVideoUrl)

  useEffect(() => {
    if (!activeVideoUrl || activeVideoUrl.startsWith('data:') || activeVideoUrl.startsWith('blob:')) {
      return
    }
    let cancelled = false
    void fetch(activeVideoUrl, { method: 'HEAD' })
      .then((resp) => {
        const len = Number(resp.headers.get('content-length') || 0)
        if (!cancelled && Number.isFinite(len) && len > 0) {
          setAiVideoBytes({ url: activeVideoUrl, bytes: len })
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [activeVideoUrl])

  const handleAiVideoMetadata = (url: string, v: HTMLVideoElement) => {
    if (v.videoWidth > 0 && v.videoHeight > 0) {
      setAiVideoMeta({
        url,
        width: v.videoWidth,
        height: v.videoHeight,
        duration: Number.isFinite(v.duration) ? v.duration : 0,
      })
    }
  }

  const openVideoViewer = (preferredDir?: Direction8, preferredSubMode?: VideoViewMode) => {
    let targetDir: Direction8 = preferredDir ?? effectiveVideoDir
    if (preferredDir) {
      dirRef.current = preferredDir
      setCurrentDir(preferredDir)
      targetDir =
        config.directionMode === 'mirror_5' && MIRROR_SOURCE[preferredDir]
          ? MIRROR_SOURCE[preferredDir]!
          : preferredDir
    } else if (!cachedVideos[targetDir]?.videoUrl && cachedVideoDirs.length > 0) {
      targetDir = cachedVideoDirs[0]
      dirRef.current = targetDir
      setCurrentDir(targetDir)
    }
    setSandboxMode('video')
    if (preferredSubMode) {
      setVideoViewMode(preferredSubMode)
    } else {
      setVideoViewMode(cachedVideos[targetDir]?.videoUrl ? 'ai' : 'template')
    }
  }

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return
      const target = e.target as HTMLElement | null
      if (
        target &&
        (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable)
      ) {
        return
      }
      const key = e.key.toLowerCase()
      const isMoveKey = [
        'w',
        'a',
        's',
        'd',
        'arrowup',
        'arrowdown',
        'arrowleft',
        'arrowright',
      ].includes(key)

      if (isMoveKey) {
        // Don't hijack ArrowLeft/ArrowRight while user is navigating a tablist with keyboard
        if (key.startsWith('arrow') && target?.closest('[role="tablist"]')) return
        if (key.startsWith('arrow')) e.preventDefault()
        keysRef.current.add(key)
        if (autoWalkRef.current) {
          autoWalkRef.current = false
          setAutoWalk(false)
        }
        if (sandboxModeRef.current === 'treadmill') {
          setSandboxMode('free')
        }
        wakeArenaRef.current?.()
        return
      }

      if (key === 'j' && !e.repeat) {
        if (sandboxModeRef.current === 'free' || sandboxModeRef.current === 'treadmill') {
          if (sandboxModeRef.current === 'treadmill') setSandboxMode('free')
          onRequestAction?.('attack')
          attackPendingRef.current = true
          wakeArenaRef.current?.()
        }
        return
      }

      if (key === ' ' && !e.repeat) {
        // Never hijack native button/link/tab Space activation (accessibility)
        if (target?.closest('button, a, [role="tab"], [role="button"], input, textarea, select')) {
          return
        }
        if (sandboxModeRef.current === 'free' || sandboxModeRef.current === 'treadmill') {
          e.preventDefault()
          if (sandboxModeRef.current === 'treadmill') setSandboxMode('free')
          onRequestAction?.('attack')
          attackPendingRef.current = true
          wakeArenaRef.current?.()
        }
      }
    }
    const onKeyUp = (e: KeyboardEvent) => {
      keysRef.current.delete(e.key.toLowerCase())
      wakeArenaRef.current?.()
    }
    const onBlur = () => {
      keysRef.current.clear()
      wakeArenaRef.current?.()
    }

    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
    }
  }, [])

  // Load & cache raw 3D .glb/.bvh clip when user opens the direct live 3D preset player
  useEffect(() => {
    if (sandboxMode !== 'live3d' || !activeMotionMeta) return
    let cancelled = false
    setLive3dLoading(true)
    setLive3dError(null)
    setLive3dScrub(null)
    void (async () => {
      try {
        const { loadCachedSkeletonClip } = await import('./Puppet3DCanvas')
        const clip = await loadCachedSkeletonClip(activeMotionMeta)
        if (!cancelled) {
          setLive3dClip(clip)
          setLive3dTime({ t: 0, dur: clip.durationSec })
        }
      } catch (err) {
        if (!cancelled) {
          setLive3dClip(null)
          setLive3dError(err instanceof Error ? err.message : String(err))
        }
      } finally {
        if (!cancelled) setLive3dLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [sandboxMode, activeMotionMeta])

  useEffect(() => {
    if (sandboxMode === 'video' || sandboxMode === 'live3d') {
      wakeArenaRef.current = null
      return
    }
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    let rafId = 0
    let lastTs = performance.now()
    let lastPreviewModeState: PreviewActionState = previewCtrlRef.current.mode
    let lastDirState: Direction8 = dirRef.current
    let lastRenderSig = ''
    let inViewport = true
    let pageVisible = typeof document === 'undefined' ? true : !document.hidden

    const fpsByState: Record<PreviewActionState, number> = {
      idle: previewPools.idle.fps,
      walk: previewPools.walk.fps,
      attack: previewPools.attack.fps,
    }
    const hasRealPreviewFrames = (state: PreviewActionState, dir: Direction8) =>
      previewAnimatedSets[state].has(dir)

    const cancelPending = () => {
      if (rafId !== 0) {
        cancelAnimationFrame(rafId)
        rafId = 0
      }
    }

    const scheduleFrame = () => {
      if (rafId !== 0 || !inViewport || !pageVisible) return
      lastTs = performance.now()
      rafId = requestAnimationFrame(loop)
    }

    const loop = (ts: number) => {
      rafId = 0
      if (!inViewport || !pageVisible) return

      const dt = Math.min(0.05, Math.max(0, (ts - lastTs) / 1000))
      lastTs = ts

      const drawW = (frameSize * scale) / arenaDpr
      const drawH = (frameSize * scale) / arenaDpr

      let sprite: HTMLCanvasElement | undefined
      let liftNorm = 0
      let hudColor = '#22D3EE'
      let hudLabel = ''
      let canSleepStatic = false
      let renderSig = ''

      if (sandboxModeRef.current === 'treadmill') {
        posRef.current.x = ARENA_W / 2
        posRef.current.y = Math.round(ARENA_H * 0.72)
        const dir = dirRef.current
        const dirFrames = frameCanvases[dir] || []
        const frameLen = Math.max(1, dirFrames.length)
        const isAnimatedDir = activeAnimatedSet.has(dir)

        let frameIdx = 0
        if (isAnimatedDir) {
          if (treadmillWalkingRef.current) {
            animTimeRef.current += dt * fps
            if (!isActiveLooping) {
              const holdExtra = activeLoopMode === 'oneshot_hold' ? 6 : 3
              const rawStep = Math.floor(animTimeRef.current) % (frameLen + holdExtra)
              frameIdx = Math.min(frameLen - 1, rawStep)
            } else {
              frameIdx = Math.floor(animTimeRef.current) % frameLen
            }
          } else {
            frameIdx = Math.min(1, frameLen - 1)
          }
        }

        sprite = dirFrames[frameIdx] ?? dirFrames[0] ?? previewCanvasPools.idle[dir]?.[0]
        liftNorm = isAnimatedDir ? (frameLiftRatios[dir]?.[frameIdx] ?? 0) : 0
        hudColor = isAnimatedDir ? '#22D3EE' : '#94A3B8'
        hudLabel = isAnimatedDir
          ? `DIR:${dir.padEnd(2, ' ')}  ${actionLabelShort}  F${frameIdx + 1}/${frameCount}`
          : `DIR:${dir.padEnd(2, ' ')}  ${actionLabelShort} · 静态8向`
        renderSig = `tm|${dir}|${frameIdx}|${isAnimatedDir ? 1 : 0}`
        canSleepStatic = !isAnimatedDir || !treadmillWalkingRef.current
      } else {
        let dx = 0
        let dy = 0
        const k = keysRef.current
        if (k.has('w') || k.has('arrowup')) dy -= 1
        if (k.has('s') || k.has('arrowdown')) dy += 1
        if (k.has('a') || k.has('arrowleft')) dx -= 1
        if (k.has('d') || k.has('arrowright')) dx += 1

        if (dx === 0 && dy === 0 && padDirRef.current) {
          dx = DIR_TO_VEC[padDirRef.current].dx
          dy = DIR_TO_VEC[padDirRef.current].dy
        }
        if (dx === 0 && dy === 0 && autoWalkRef.current) {
          dx = DIR_TO_VEC[previewCtrlRef.current.direction].dx
          dy = DIR_TO_VEC[previewCtrlRef.current.direction].dy
        }

        const attackTriggered = attackPendingRef.current
        attackPendingRef.current = false
        const forceIdle = forceIdlePendingRef.current
        forceIdlePendingRef.current = false

        const stepped = stepPreviewController(previewCtrlRef.current, {
          dt,
          dx,
          dy,
          attackTriggered,
          forceIdle,
          fpsByState,
          frameCount,
          hasRealFrames: hasRealPreviewFrames,
        })
        previewCtrlRef.current = stepped.state
        dirRef.current = stepped.state.direction

        if (stepped.shouldTranslate) {
          const speed = 135 * dt
          posRef.current.x += stepped.moveVx * speed
          posRef.current.y += stepped.moveVy * speed
        }
        const padX = Math.round(drawW / 2)
        posRef.current.x = Math.max(padX, Math.min(ARENA_W - padX, posRef.current.x))
        posRef.current.y = Math.max(
          Math.round(drawH * 0.65),
          Math.min(ARENA_H - 18, posRef.current.y)
        )

        if (stepped.state.mode !== lastPreviewModeState) {
          lastPreviewModeState = stepped.state.mode
          setLivePreviewState(stepped.state.mode)
        }
        if (stepped.state.direction !== lastDirState) {
          lastDirState = stepped.state.direction
          setCurrentDir(stepped.state.direction)
        }

        const dir = stepped.state.direction
        const mode = stepped.state.mode
        const dirFrames = previewCanvasPools[mode][dir] || []
        sprite =
          dirFrames[stepped.frameIndex] ??
          dirFrames[0] ??
          previewCanvasPools.idle[dir]?.[0] ??
          previewCanvasPools.idle.S?.[0]
        liftNorm = stepped.isStaticFallback
          ? 0
          : (previewLiftPools[mode][dir]?.[stepped.frameIndex] ?? 0)
        hudColor =
          mode === 'attack' ? '#F59E0B' : mode === 'walk' ? '#22D3EE' : '#34D399'
        const stateText = PREVIEW_STATE_LABELS_ZH[mode]
        hudLabel = stepped.isStaticFallback
          ? `DIR:${dir.padEnd(2, ' ')}  ${stateText} · 静态8向`
          : `DIR:${dir.padEnd(2, ' ')}  ${stateText}  F${stepped.frameIndex + 1}/${frameCount}`

        const pxX = Math.round(posRef.current.x * arenaDpr)
        const pxY = Math.round(posRef.current.y * arenaDpr)
        renderSig = `fr|${mode}|${dir}|${stepped.frameIndex}|${stepped.isStaticFallback ? 1 : 0}|${pxX},${pxY}`
        canSleepStatic =
          mode === 'idle' &&
          stepped.isStaticFallback &&
          !stepped.shouldTranslate &&
          keysRef.current.size === 0 &&
          !padDirRef.current &&
          !autoWalkRef.current &&
          !attackPendingRef.current &&
          !forceIdlePendingRef.current
      }

      if (renderSig !== lastRenderSig) {
        lastRenderSig = renderSig
        ctx.setTransform(arenaDpr, 0, 0, arenaDpr, 0, 0)
        ctx.imageSmoothingEnabled = false
        ctx.drawImage(arenaBgCanvas, 0, 0, ARENA_W, ARENA_H)

        drawCharacterFrameOnCanvas(ctx, {
          sprite,
          x: posRef.current.x,
          y: posRef.current.y,
          drawW,
          drawH,
          frameSize,
          dpr: arenaDpr,
          isHdSmooth,
          liftNorm,
          showShadow,
          showHitbox,
        })

        if (showRuler) {
          const pxPerLogical = drawH / Math.max(1, processConfig.targetSize)
          const footY = posRef.current.y
          const stdCrownY = footY - effectiveStdBodyPx * pxPerLogical
          const charCrownY = footY - effectiveBodyPx * pxPerLogical
          const lineHalfW = Math.max(90, drawW * 0.65)
          const x0 = Math.max(12, posRef.current.x - lineHalfW)
          const x1 = Math.min(ARENA_W - 12, posRef.current.x + lineHalfW)

          // 0.0H Ground line (cyan dashed)
          ctx.strokeStyle = 'rgba(34, 211, 238, 0.85)'
          ctx.setLineDash([5, 4])
          ctx.lineWidth = 1.25
          ctx.beginPath()
          ctx.moveTo(x0, footY)
          ctx.lineTo(x1, footY)
          ctx.stroke()

          // 1.0H Standard Adult Crown line (amber dashed)
          ctx.strokeStyle = 'rgba(251, 191, 36, 0.9)'
          ctx.beginPath()
          ctx.moveTo(x0, stdCrownY)
          ctx.lineTo(x1, stdCrownY)
          ctx.stroke()
          ctx.setLineDash([])

          ctx.font = '600 10px "JetBrains Mono", monospace'
          ctx.fillStyle = 'rgba(11, 14, 20, 0.84)'
          ctx.fillRect(x1 - 54, stdCrownY - 15, 54, 14)
          ctx.fillStyle = '#FCD34D'
          ctx.fillText('1.0H 标杆', x1 - 50, stdCrownY - 5)

          ctx.fillStyle = 'rgba(11, 14, 20, 0.84)'
          ctx.fillRect(x0, footY - 15, 42, 14)
          ctx.fillStyle = '#67E8F9'
          ctx.fillText('0.0H', x0 + 4, footY - 5)

          if (Math.abs(effectiveBodyPx - effectiveStdBodyPx) >= 2) {
            ctx.strokeStyle = 'rgba(52, 211, 153, 0.9)'
            ctx.lineWidth = 1.25
            ctx.beginPath()
            ctx.moveTo(x0, charCrownY)
            ctx.lineTo(x1, charCrownY)
            ctx.stroke()
            ctx.fillStyle = 'rgba(11, 14, 20, 0.84)'
            ctx.fillRect(x0, charCrownY - 15, 58, 14)
            ctx.fillStyle = '#6EE7B7'
            ctx.fillText(`${effectiveBodyPx}px`, x0 + 4, charCrownY - 5)
          }
        }

        ctx.fillStyle = 'rgba(11, 14, 20, 0.82)'
        ctx.fillRect(10, 10, 248, 28)
        ctx.fillStyle = hudColor
        ctx.font = '600 12px "JetBrains Mono", monospace'
        ctx.fillText(hudLabel, 18, 28)
      }

      if (!canSleepStatic) {
        rafId = requestAnimationFrame(loop)
      }
    }

    wakeArenaRef.current = () => {
      lastRenderSig = ''
      scheduleFrame()
    }

    const onVisibilityChange = () => {
      pageVisible = !document.hidden
      if (!pageVisible) cancelPending()
      else scheduleFrame()
    }
    document.addEventListener('visibilitychange', onVisibilityChange)

    let io: IntersectionObserver | null = null
    const box = arenaBoxRef.current
    if (box && typeof IntersectionObserver !== 'undefined') {
      io = new IntersectionObserver(
        (entries) => {
          const visible = entries.some((e) => e.isIntersecting)
          inViewport = visible
          if (!visible) cancelPending()
          else scheduleFrame()
        },
        { rootMargin: '150px' }
      )
      io.observe(box)
    }

    scheduleFrame()
    return () => {
      wakeArenaRef.current = null
      cancelPending()
      document.removeEventListener('visibilitychange', onVisibilityChange)
      io?.disconnect()
    }
  }, [
    sandboxMode,
    frameCanvases,
    frameLiftRatios,
    activeAnimatedSet,
    previewCanvasPools,
    previewLiftPools,
    previewAnimatedSets,
    previewPools.idle.fps,
    previewPools.walk.fps,
    previewPools.attack.fps,
    activeAction,
    activeLoopMode,
    isActiveLooping,
    actionLabelShort,
    frameSize,
    frameCount,
    fps,
    scale,
    arenaDpr,
    isHdSmooth,
    arenaBgCanvas,
    showShadow,
    showHitbox,
    showRuler,
    effectiveStdBodyPx,
    effectiveBodyPx,
    processConfig.targetSize,
  ])

  const triggerVideoImport = (dir: Direction8) => {
    setPendingImportDir(dir)
    videoFileRef.current?.click()
  }

  const activeBuffer =
    editingTarget && framesByDir[editingTarget.dir]
      ? framesByDir[editingTarget.dir][editingTarget.frameIdx] ?? null
      : null

  const activeOffset: FrameOffset =
    editingTarget && offsets[editingTarget.dir]?.[editingTarget.frameIdx]
      ? offsets[editingTarget.dir]![editingTarget.frameIdx]!
      : { dx: 0, dy: 0 }

  const activeTrimVideo = trimmingDir ? cachedVideos[trimmingDir] : undefined

  const genSummaryText = isOmniEngine
    ? `Omni · ${config.videoResolution || '720p'} · ${frameCount}帧`
    : `NB3 (${imageSize}${config.walkFrameCount === 4 ? '×2' : ''}) · ${frameCount}帧`

  const centerPadLabel =
    sandboxMode === 'live3d'
      ? live3dTurntable
        ? '停转'
        : '自转'
      : sandboxMode === 'video'
        ? '切视角'
        : sandboxMode === 'treadmill'
          ? treadmillWalking
            ? '暂停'
            : '播放'
          : '攻击'

  return (
    <div className="space-y-4">
      {/* Hidden shared MP4 file picker */}
      <input
        ref={videoFileRef}
        type="file"
        accept="video/mp4,video/webm,video/quicktime"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0]
          if (f) {
            onImportVideoForDirection(pendingImportDir, f)
            setTrimmingDir(pendingImportDir)
          }
          e.target.value = ''
        }}
      />

      {/* Streamlined Top Action & Generation Bar */}
      <section className="space-y-3 rounded-xl border border-slate-800/90 bg-[#111622] p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Left: Single-Row Scrollable Action Tabs + Single Canonical Motion Library Button */}
          <div className="flex min-w-[240px] flex-1 items-center gap-2">
            <h1 className="sr-only">动画试玩与导出</h1>
            <div
              ref={actionTablistRef}
              role="tablist"
              aria-label="动作列表"
              onKeyDown={(e) => {
                if (busy) return
                handleTablistKeyDown(e, pinnedActions, activeAction, onActionChange, actionTablistRef)
              }}
              className="studio-scroll flex min-w-0 items-center gap-1 overflow-x-auto rounded-lg border border-slate-800 bg-[#0D111A] p-1"
            >
              {pinnedActions.map((act) => {
                const active = activeAction === act
                const meta = motionCatalog.find((m) => m.id === act)
                const label =
                  act === 'walk'
                    ? '行走'
                    : act === 'idle'
                      ? '待机'
                      : act === 'attack'
                        ? '攻击'
                        : meta?.labelZh ||
                          (ACTION_LABELS_ZH[act] ? ACTION_LABELS_ZH[act].split(' ')[0] : act)
                const readyCnt = actionReadyCounts[act] || 0
                const totalCnt = canonicalDirs.length
                const isFixedCore = isCoreStudioAction(act)
                return (
                  <div key={act} className="inline-flex shrink-0 items-center">
                    <button
                      type="button"
                      role="tab"
                      data-tab-key={act}
                      aria-selected={active}
                      tabIndex={active ? 0 : -1}
                      disabled={busy}
                      onClick={() => onActionChange(act)}
                      className="relative inline-flex min-h-[30px] cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1.5 text-xs font-semibold text-slate-400 transition-colors duration-150 hover:bg-slate-800/60 hover:text-slate-200 disabled:opacity-50 aria-[selected=true]:bg-cyan-500/18 aria-[selected=true]:text-cyan-200 aria-[selected=true]:after:pointer-events-none aria-[selected=true]:after:absolute aria-[selected=true]:after:inset-x-2 aria-[selected=true]:after:bottom-0 aria-[selected=true]:after:border-b-2 aria-[selected=true]:after:border-cyan-400"
                    >
                      {act === 'walk' ? (
                        <Footprints className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      ) : act === 'idle' ? (
                        <User className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      ) : act === 'attack' ? (
                        <Swords className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      ) : act === 'run' ? (
                        <Zap className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      ) : (
                        <Film className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      )}
                      <span>{label}</span>
                      <span className="rounded bg-slate-900/90 px-1.5 py-0.5 font-mono text-[10px] leading-none text-slate-300 tabular-nums">
                        {readyCnt > 0 ? `${readyCnt}/${totalCnt}` : '静态'}
                      </span>
                    </button>
                    {!isFixedCore && !busy && (
                      <button
                        type="button"
                        onClick={() => onUnpinAction(act)}
                        aria-label={`从动作栏移除 ${label}`}
                        title={`从动作栏隐藏「${label}」（已生成帧不会丢失）`}
                        className="-ml-0.5 mr-0.5 cursor-pointer rounded p-1 text-slate-500 transition-colors duration-150 hover:bg-slate-800 hover:text-slate-200"
                      >
                        <X className="h-3 w-3" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                )
              })}
            </div>

            <button
              type="button"
              disabled={busy}
              onClick={() => setMotionLibraryOpen(true)}
              className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border border-slate-700/80 bg-[#0D111A] px-2.5 py-2 text-xs font-medium text-slate-200 transition-colors duration-150 hover:border-cyan-400/50 hover:text-cyan-200 disabled:opacity-50"
              title="打开 3D 动作库：搜索 22+ 预设动作，或上传 .glb / .bvh 骨骼文件"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>动作库</span>
              <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                ({motionCatalog.length})
              </span>
            </button>
          </div>

          {/* Right: Collapsible Generation Settings Toggle + Focused Primary CTAs */}
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <button
              type="button"
              aria-expanded={genSettingsOpen}
              onClick={() => setGenSettingsOpen((v) => !v)}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors duration-150 ${
                genSettingsOpen
                  ? 'border-cyan-400/50 bg-cyan-500/12 text-cyan-200'
                  : 'border-slate-800 bg-[#0D111A] text-slate-300 hover:border-slate-700 hover:text-white'
              }`}
            >
              <SlidersHorizontal className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{isOmniEngine ? 'AI 生视频设置' : 'AI 生图设置'}</span>
              <span className="hidden font-mono text-[11px] text-slate-400 tabular-nums md:inline">
                · {genSummaryText}
              </span>
              {genSettingsOpen ? (
                <ChevronUp className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden="true" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden="true" />
              )}
            </button>

            {!demoMode && actionBatchHistory.length > 0 && onRestoreHistoryVersion ? (
              <VersionPickerPopover
                entries={actionBatchHistory}
                activeVersionId={activeActionBatchVersionId}
                triggerLabel="批次版本"
                panelTitle={`「${actionLabelShort}」批次版本库`}
                showQuickCompare
                quickCompareLabel="切上一批"
                onCreateManualSnapshot={onCreateManualActionBatchSnapshot}
                disabled={busy}
                onSelectVersion={onRestoreHistoryVersion}
                onToggleStar={onToggleHistoryStar}
                onDeleteVersion={onDeleteHistoryVersion}
              />
            ) : (
              !demoMode &&
              actionHistorySnapshots.length > 0 &&
              onRestoreActionHistoryBatch && (
                <button
                  type="button"
                  disabled={busy || restoringActionHistory}
                  onClick={async () => {
                    setRestoringActionHistory(true)
                    try {
                      await onRestoreActionHistoryBatch(actionHistorySnapshots.map((s) => s.id))
                    } finally {
                      setRestoringActionHistory(false)
                    }
                  }}
                  title={`一键还原「${actionLabelShort}」的上一版留档（${actionHistorySnapshots.map((s) => s.direction).join(' / ')} 共 ${actionHistorySnapshots.length} 向${actionHistorySnapshots.some((s) => s.hasVideo) ? ' · 含原视频' : ''}）；当前版本会自动备份，再点一次即可来回切回对比`}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-amber-400/40 bg-amber-500/12 px-2.5 py-1.5 text-xs font-medium text-amber-200 transition-colors duration-150 hover:bg-amber-500/20 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {restoringActionHistory ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  <span className="tabular-nums">
                    切上一版「{actionLabelShort}」({actionHistorySnapshots.length}向)
                  </span>
                </button>
              )
            )}

            {!demoMode && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void onGenerateDirections(['E'])}
                title={
                  isEastReady
                    ? `${engineKindLabel}：侧面 E 已生成，点击将单独重刷 E 方向（预估 ${perDirCostLabel}）`
                    : `${engineKindLabel}：先低成本试跑侧面 E（预估 ${perDirCostLabel}），满意后右侧按钮会自动跳过 E 只补齐其余方向`
                }
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/12 px-3 py-1.5 text-xs font-semibold text-cyan-200 transition-colors duration-150 hover:bg-cyan-500/20 disabled:cursor-not-allowed disabled:opacity-45"
              >
                <Play className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="tabular-nums">
                  {isEastReady ? `重刷侧面 E (${perDirCostLabel})` : `试跑侧面 E (${perDirCostLabel})`}
                </span>
              </button>
            )}

            <button
              type="button"
              disabled={busy}
              onClick={() => void onGenerateDirections(remainingDirs)}
              title={
                demoMode
                  ? '重新加载当前范例动作帧'
                  : hasPartialProgress
                    ? `${engineKindLabel}：自动跳过已生成的 ${completedCanonicalDirs.join(' / ')}，本次实际仅生成其余 ${remainingDirs.length} 向（${remainingDirs.join(' / ')}），预估总费用 ${formatUsdApprox(remainingDirs.length * perDirCostUsd)}`
                    : allCanonicalReady
                      ? `${engineKindLabel}：全部 ${canonicalDirs.length} 个主方向均已生成，点击将全量重刷（${canonicalDirs.join(' / ')}），预估 ${formatUsdApprox(canonicalDirs.length * perDirCostUsd)}；若只想微调单个方向请点下方单行「重刷」`
                      : `${engineKindLabel}（${isOmniEngine ? 'Gemini Omni 1.2 Flash' : 'Nano Banana 3'}）：本次生成 ${canonicalDirs.length} 个主方向（${canonicalDirs.join(' / ')}）${config.directionMode === 'mirror_5' ? '并免费镜像其余 3 向' : ''}，预估总费用 ${formatUsdApprox(canonicalDirs.length * perDirCostUsd)}`
              }
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-cyan-400 px-3.5 py-1.5 text-xs font-semibold text-slate-950 transition-colors duration-150 hover:bg-cyan-300 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {busy ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  <span>正在并行生成…</span>
                </>
              ) : (
                <>
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span className="tabular-nums">
                    {demoMode
                      ? '重新加载范例'
                      : hasPartialProgress
                        ? hasLockedHeroVfxRef && effectiveHeroDir
                          ? `按 ${effectiveHeroDir} 样板补齐剩余 ${remainingDirs.length} 向 (${formatUsdApprox(remainingDirs.length * perDirCostUsd)})`
                          : `补齐剩余 ${remainingDirs.length} 向 (${skipSummaryLabel} · ${formatUsdApprox(remainingDirs.length * perDirCostUsd)})`
                        : allCanonicalReady
                          ? `重刷全部 ${canonicalDirs.length} 向${actionLabelShort} (${formatUsdApprox(canonicalDirs.length * perDirCostUsd)})`
                          : isOmniEngine &&
                              isCombatVfxCandidate &&
                              activeVfxMode === 'unified_baked_vfx'
                            ? `两段生成 ${canonicalDirs.length} 向 (先定 E 样板 · ${formatUsdApprox(canonicalDirs.length * perDirCostUsd)})`
                            : config.directionMode === 'mirror_5'
                              ? `生成 5 主向+镜像3向 (${formatUsdApprox(canonicalDirs.length * perDirCostUsd)})`
                              : `生成全部 ${canonicalDirs.length} 向${actionLabelShort} (${formatUsdApprox(canonicalDirs.length * perDirCostUsd)})`}
                  </span>
                </>
              )}
            </button>
          </div>
        </div>

        {/* Combat Choreography & VFX Dual-Mode Strip (combat/wide actions only) */}
        {isCombatVfxCandidate && isOmniEngine && (
          <div className="space-y-2 border-t border-slate-800/70 pt-2.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-cyan-300">
                  <Swords className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>战斗特效模式</span>
                </span>
                <div
                  role="group"
                  aria-label="战斗特效模式"
                  className="inline-flex items-center rounded-md border border-slate-800 bg-[#0D111A] p-0.5 text-[11px]"
                >
                  {(
                    [
                      {
                        id: 'unified_baked_vfx' as ActionVfxMode,
                        label: '统一烘焙特效（默认）',
                        tip: '先定 1 个主方向招式与特效样板，再将其单一峰值帧锁死到其余方向，保证 8 向招式与特效一致',
                      },
                      {
                        id: 'pure_no_vfx' as ActionVfxMode,
                        label: '纯本体无特效',
                        tip: '严格禁止生成任何光效/剑气/粒子，输出纯物理挥砍动作，方便游戏引擎分层叠加统一透明 VFX',
                      },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      disabled={busy}
                      aria-pressed={activeVfxMode === opt.id}
                      title={opt.tip}
                      onClick={() => updateActiveChoreography({ vfxMode: opt.id })}
                      className={`cursor-pointer rounded px-2.5 py-0.5 font-medium transition-colors disabled:opacity-50 ${
                        activeVfxMode === opt.id
                          ? opt.id === 'unified_baked_vfx'
                            ? 'bg-cyan-500/20 text-cyan-200 ring-1 ring-cyan-400/35'
                            : 'bg-emerald-500/20 text-emerald-200 ring-1 ring-emerald-400/35'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              {activeVfxMode === 'pure_no_vfx' ? (
                <span className="text-[11px] text-emerald-300/90">
                  已锁纯物理动作（$0 切换）· 严格禁光效粒子，零绿幕光晕污染，方便引擎分层叠统一 VFX
                </span>
              ) : effectiveHeroDir && heroDirFrames[effectiveHeroPeakIdx] ? (
                <div className="flex flex-wrap items-center gap-2 rounded-lg border border-cyan-500/30 bg-cyan-500/8 px-2.5 py-1">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded border border-cyan-400/35 bg-[#0A0E17]">
                    <PixelCanvas
                      buffer={heroDirFrames[effectiveHeroPeakIdx]}
                      displaySize={36}
                      smooth={isHdSmooth}
                      className="h-9 w-9"
                    />
                  </div>
                  <div className="flex flex-col">
                    <span className="text-[11px] font-semibold text-cyan-200">
                      已锁样板：{effectiveHeroDir} 向 · 第 {effectiveHeroPeakIdx + 1}/
                      {heroDirFrames.length} 帧
                    </span>
                    <span className="text-[10px] text-slate-400">
                      补齐/重刷其他方向将自动复刻此招式与特效（单帧防跑偏）
                    </span>
                  </div>
                  <div className="flex items-center gap-1">
                    {completedCanonicalDirs.length > 1 && (
                      <select
                        aria-label="切换样板来源方向"
                        value={effectiveHeroDir}
                        disabled={busy}
                        onChange={(e) =>
                          updateActiveChoreography({
                            heroDirection: e.target.value as Direction8,
                            heroPeakFrameIndex: null,
                          })
                        }
                        className="cursor-pointer rounded border border-slate-700 bg-[#0D111A] px-1.5 py-0.5 text-[11px] text-slate-200 focus:border-cyan-400 focus:outline-none"
                      >
                        {completedCanonicalDirs.map((d) => (
                          <option key={d} value={d}>
                            {d} 向
                          </option>
                        ))}
                      </select>
                    )}
                    <button
                      type="button"
                      disabled={busy || heroDirFrames.length <= 1}
                      title="切换上一帧作为招式特效样板（本地 $0）"
                      onClick={() =>
                        updateActiveChoreography({
                          heroDirection: effectiveHeroDir,
                          heroPeakFrameIndex:
                            (effectiveHeroPeakIdx - 1 + heroDirFrames.length) %
                            heroDirFrames.length,
                        })
                      }
                      className="cursor-pointer rounded border border-slate-700 bg-[#0D111A] p-1 text-slate-300 hover:border-cyan-400/50 hover:text-white disabled:opacity-40"
                    >
                      <ChevronLeft className="h-3 w-3" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      disabled={busy || heroDirFrames.length <= 1}
                      title="切换下一帧作为招式特效样板（本地 $0）"
                      onClick={() =>
                        updateActiveChoreography({
                          heroDirection: effectiveHeroDir,
                          heroPeakFrameIndex: (effectiveHeroPeakIdx + 1) % heroDirFrames.length,
                        })
                      }
                      className="cursor-pointer rounded border border-slate-700 bg-[#0D111A] p-1 text-slate-300 hover:border-cyan-400/50 hover:text-white disabled:opacity-40"
                    >
                      <ChevronRight className="h-3 w-3" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              ) : (
                <span className="text-[11px] text-amber-200/90">
                  建议先「试跑侧面 E」确认招式与特效；若直接点全量生成，将自动先跑 E 定样板再推其余方向
                </span>
              )}
            </div>

            {activeVfxMode === 'unified_baked_vfx' && (
              <div className="flex flex-wrap items-center gap-2">
                <label
                  htmlFor="combat-vfx-prompt"
                  className="shrink-0 text-[11px] font-medium text-slate-400"
                >
                  招式/特效风格
                </label>
                <input
                  id="combat-vfx-prompt"
                  type="text"
                  disabled={busy}
                  value={activeChoreography.vfxPrompt || ''}
                  onChange={(e) => updateActiveChoreography({ vfxPrompt: e.target.value })}
                  placeholder="可选（留空按武器自动推导），例如：过顶挥枪 + 冰蓝月牙斩弧与细碎微粒"
                  className="min-w-[240px] flex-1 rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1 text-[11px] text-slate-100 placeholder:text-slate-500 focus:border-cyan-400/60 focus:outline-none disabled:opacity-50"
                />
              </div>
            )}
          </div>
        )}

        {/* Action-Specific Fidelity, Canvas & Visual Calibration Controls */}
        {(activeAmplitudeTier === 'micro' || isWideAttackCandidate || activeActionHasFrames) && (
          <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-slate-800/70 pt-2.5 text-xs">
            <div className="flex flex-wrap items-center gap-3">
              {activeAmplitudeTier === 'micro' && (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[11px] font-medium text-emerald-300">待机振幅约束</span>
                  <div className="inline-flex items-center rounded-md border border-slate-800 bg-[#0D111A] p-0.5 text-[11px]">
                    {(
                      [
                        { id: 'micro_calm' as IdleMotionPreset, label: '极克制微呼吸（推荐）' },
                        { id: 'gentle_breeze' as IdleMotionPreset, label: '轻风微拂' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        disabled={busy}
                        aria-pressed={activeIdlePreset === opt.id}
                        onClick={() => onConfigChange({ ...config, idleMotionPreset: opt.id })}
                        title={
                          opt.id === 'micro_calm'
                            ? '锁定静止双脚与自然垂坠披风/长发，禁止强风狂甩，稳态抽帧自动避开突变帧'
                            : '允许柔和微风轻拂披风与发梢，仍严格禁止大幅甩动与脚步挪动'
                        }
                        className={`cursor-pointer rounded px-2 py-0.5 font-medium transition-colors ${
                          activeIdlePreset === opt.id
                            ? 'bg-emerald-500/20 text-emerald-200 ring-1 ring-emerald-400/35'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                  {activeDriftMap[effectiveVideoDir] !== undefined && (
                    <span
                      className={`inline-flex items-center gap-1 rounded px-2 py-0.5 font-mono text-[10px] tabular-nums ${
                        activeDriftMap[effectiveVideoDir]! <= 0.18
                          ? 'bg-emerald-500/12 text-emerald-300'
                          : 'bg-amber-500/18 text-amber-200'
                      }`}
                      title="最新抽帧周期相对基准帧的最大轮廓漂移率（<=18% 为极稳微呼吸；>18% 可点胶片条手选稳态帧）"
                    >
                      轮廓振幅 {Math.round(activeDriftMap[effectiveVideoDir]! * 100)}%
                    </span>
                  )}
                </div>
              )}

              {isWideAttackCandidate && (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[11px] font-medium text-amber-300">宽幅动作画布</span>
                  <div className="inline-flex items-center rounded-md border border-slate-800 bg-[#0D111A] p-0.5 text-[11px]">
                    {(
                      [
                        { mult: 1 as const, label: `标准 ${processConfig.targetSize}px` },
                        {
                          mult: 1.5 as const,
                          label: `扩宽 ${Math.round(processConfig.targetSize * 1.5)}px (1.5×)`,
                        },
                        {
                          mult: 2 as const,
                          label: `超宽 ${Math.round(processConfig.targetSize * 2)}px (2×)`,
                        },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.mult}
                        type="button"
                        aria-pressed={activeCanvasScaleMult === opt.mult}
                        onClick={() =>
                          onConfigChange({
                            ...config,
                            actionCanvasScales: {
                              ...(config.actionCanvasScales || {}),
                              [activeAction]: opt.mult,
                            },
                          })
                        }
                        title="宽幅长矛/大剑横扫与大范围刀光可切 1.5× 或 2× 扩宽画布，保证角色人物净高锁死不变的同时完整容纳全部挥幅（本地 $0）"
                        className={`cursor-pointer rounded px-2 py-0.5 font-medium transition-colors ${
                          activeCanvasScaleMult === opt.mult
                            ? 'bg-amber-500/20 text-amber-200 ring-1 ring-amber-400/35'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                  {activeScaleClamped && activeCanvasScaleMult < 2 && (
                    <span className="text-[11px] text-amber-300">
                      {activeCanvasScaleMult === 1
                        ? `检测到武器/特效触边，建议切 1.5× 或 2× 扩宽画布避免人物被迫缩小`
                        : `检测到长武器/刀光仍触边，建议切 2× 超宽画布保住 ${effectiveBodyPx}px 人物原高`}
                    </span>
                  )}
                </div>
              )}

              {onCalibrateActiveAction && activeActionHasFrames && (
                <div className="flex flex-wrap items-center gap-2">
                  {(() => {
                    const readyDirs = canonicalDirs.filter((d) => readyCanonicalSet.has(d))
                    const calCount = readyDirs.filter((d) => Boolean(activeActionCalibrations[d])).length
                    const manCount = readyDirs.filter(
                      (d) => activeActionCalibrations[d]?.source === 'manual'
                    ).length
                    return (
                      <button
                        type="button"
                        disabled={busy || calibratingAction || demoMode}
                        onClick={() => void onCalibrateActiveAction()}
                        title={
                          demoMode
                            ? '当前为演示/离线模式，可直接开启下方「身高标尺」手拖微调 ($0)'
                            : `一次性拼图调用 Gemini 4 校准「${actionLabelShort}」全部已生成方向的基准站姿身高与重心（同向 8 帧共享锁高倍率，保留已手动锁定方向；约 $0.002）`
                        }
                        className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-0.5 text-[11px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
                          calCount > 0
                            ? 'border-emerald-500/45 bg-emerald-500/12 text-emerald-200 hover:bg-emerald-500/20'
                            : 'border-cyan-500/40 bg-cyan-500/12 text-cyan-200 hover:bg-cyan-500/20'
                        }`}
                      >
                        {calibratingAction ? (
                          <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                        ) : (
                          <Sparkles className="h-3 w-3" aria-hidden="true" />
                        )}
                        <span className="tabular-nums">
                          {calibratingAction
                            ? 'AI 定标中…'
                            : calCount > 0
                              ? `AI 视觉定标 ${calCount}/${readyDirs.length}${manCount > 0 ? ` (手${manCount})` : ''}`
                              : `AI 校准${actionLabelShort}身高 (~$0.002)`}
                        </span>
                      </button>
                    )
                  })()}
                </div>
              )}
            </div>

            <span className="font-mono text-[10px] text-slate-400 tabular-nums">
              跨动作锁高 {effectiveBodyPx}px（与定妆/行走/待机 0px 跳变）
            </span>
          </div>
        )}

        {/* Actionable Empty-Action Callout (only shown when current action has no generated frames yet) */}
        {!activeActionHasFrames && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
            <span>
              「{actionLabelShort}」动作尚未生成，当前以站立锚点占位。可先免费看 3D 参考动作，再决定是否生成。
            </span>
            <button
              type="button"
              onClick={() => {
                setLive3dScrub(null)
                setLive3dPlaying(true)
                setSandboxMode('live3d')
              }}
              className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md border border-amber-400/40 bg-amber-500/20 px-2.5 py-1 text-[11px] font-semibold text-amber-100 transition-colors duration-150 hover:bg-amber-500/30"
            >
              <Compass className="h-3 w-3" aria-hidden="true" />
              <span>查看 3D 参考动作</span>
            </button>
          </div>
        )}

        {/* Progressive-Disclosure AI Generation Settings & Tools Drawer */}
        {genSettingsOpen && (
          <div className="space-y-3 border-t border-slate-800/80 pt-3">
            {/* Explicit Scope Banner: AI Generation vs Local $0 Post-Processing */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-cyan-500/25 bg-cyan-500/8 px-3 py-1.5 text-[11px]">
              <span className="font-mono font-semibold text-cyan-200">
                {isOmniEngine
                  ? `AI 生视频参数 · Gemini Omni 1.2 Flash (${config.videoResolution || '720p'})`
                  : `AI 关键帧生图参数 · Nano Banana 3 (${imageSize}${config.walkFrameCount === 4 ? '×2' : ''})`}
              </span>
              <span className="text-slate-300">
                仅点击「试跑 / 生成 / 重刷」时调用 AI 计费；改输出尺寸、抠图、锁色请用右侧「后期精修 ($0)」
              </span>
            </div>

            {/* Transparent Pipeline I/O Summary Strip */}
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-slate-800/80 bg-[#0D111A]/85 px-3 py-1.5 font-mono text-[11px] text-slate-400 tabular-nums">
              <span className="font-sans font-medium text-slate-500">本步链路</span>
              {isOmniEngine ? (
                <>
                  <span>
                    输入 方向 AI 锚点(扩 1280×720)
                    {(config.useMultiViewVideoRef ?? true) ? ' + 512px三视图' : ''}
                    {hasLockedHeroVfxRef && effectiveHeroDir
                      ? ` + ${effectiveHeroDir}峰值样板`
                      : ''}
                    {(config.useMotionTemplate ?? true)
                      ? ` + 骨架模板(${motionRenderStyle === 'openpose' ? 'OpenPose' : '3D素模'})`
                      : ''}
                    {isCombatVfxCandidate
                      ? activeVfxMode === 'pure_no_vfx'
                        ? ' · 纯本体无特效'
                        : ' · 统一烘焙特效'
                      : ''}
                  </span>
                  <span aria-hidden="true" className="text-slate-600">
                    →
                  </span>
                  <span className="text-cyan-300">
                    AI 输出 {config.videoResolution || '720p'} 3s MP4 → 抽帧 {omniRawCellPx}px
                  </span>
                  <span aria-hidden="true" className="text-slate-600">
                    →
                  </span>
                  <span className="text-emerald-300">本地后期 {effectiveActionFrameSize}px ($0)</span>
                </>
              ) : isNb3MocapEngine ? (
                <>
                  <span>
                    输入 方向 AI 锚点(512px) + 四色 3D 动捕连环条 (左腿绿/右腿紫/左臂蓝/右臂红)
                  </span>
                  <span aria-hidden="true" className="text-slate-600">
                    →
                  </span>
                  <span className="text-cyan-300">
                    1 次 NB3 原生透明条带 ({config.walkFrameCount === 4 ? '4:1' : '21:9'} · 2K) → 连通域自动等分切帧
                  </span>
                  <span aria-hidden="true" className="text-slate-600">
                    →
                  </span>
                  <span className="text-emerald-300">
                    零绿幕残边 · 本地后期 {effectiveActionFrameSize}px ($0)
                  </span>
                </>
              ) : (
                <>
                  <span>输入 方向 AI 锚点(发模型 512px) + 步态蓝图</span>
                  <span aria-hidden="true" className="text-slate-600">
                    →
                  </span>
                  <span className="text-cyan-300">
                    AI 输出{' '}
                    {config.walkFrameCount === 4
                      ? `2 张 1:1 透明关键帧 (${imageSize} · ${GEMINI_IMAGE_SIZE_PIXELS[imageSize]}px)`
                      : `1 张 3:2 透明条带 (${imageSize})`}
                  </span>
                  <span aria-hidden="true" className="text-slate-600">
                    →
                  </span>
                  <span className="text-emerald-300">本地后期 {effectiveActionFrameSize}px ($0)</span>
                </>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-x-5 gap-y-2.5">
              {/* Frame Count & Engine */}
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-medium text-slate-400">动作生成引擎</span>
                <div className="inline-flex flex-wrap items-center rounded-lg border border-slate-800 bg-[#0D111A] p-0.5">
                  {(
                    [
                      {
                        key: 'omni_8',
                        count: 8 as WalkFrameCount,
                        engine: 'video_omni' as const,
                        label: '8帧 · AI 生视频 (Omni)',
                      },
                      {
                        key: 'mocap_6',
                        count: 6 as WalkFrameCount,
                        engine: 'nb3_mocap_strip' as const,
                        label: '6帧 · NB3 四色3D动捕条 (原生透明·省4×)',
                      },
                      {
                        key: 'mocap_8',
                        count: 8 as WalkFrameCount,
                        engine: 'nb3_mocap_strip' as const,
                        label: '8帧 · NB3 四色3D动捕条 (原生透明·省4×)',
                      },
                      {
                        key: 'kf_4',
                        count: 4 as WalkFrameCount,
                        engine: 'keyframe_image' as const,
                        label: '4帧 · NB3 对比关键帧',
                      },
                    ] as const
                  ).map((opt) => {
                    const active =
                      config.walkFrameCount === opt.count &&
                      (opt.engine === 'video_omni'
                        ? isOmniEngine
                        : opt.engine === 'nb3_mocap_strip'
                          ? isNb3MocapEngine
                          : !isOmniEngine && !isNb3MocapEngine)
                    return (
                      <button
                        key={opt.key}
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          onConfigChange({
                            ...config,
                            walkFrameCount: opt.count,
                            walkEngine: opt.engine,
                          })
                        }
                        className={`cursor-pointer rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors duration-150 disabled:opacity-50 ${
                          active
                            ? opt.engine === 'nb3_mocap_strip'
                              ? 'bg-emerald-500/20 text-emerald-200 ring-1 ring-emerald-400/40'
                              : 'bg-cyan-500/18 text-cyan-200 ring-1 ring-cyan-400/35'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {opt.label}
                      </button>
                    )
                  })}
                </div>
                {activeAction !== 'walk' && !isNb3MocapEngine && config.walkFrameCount !== 8 && (
                  <span className="text-[11px] text-amber-300">
                    「{actionLabelShort}」当前走 AI 生视频引擎并抽 {frameCount} 帧（也可切换右侧「NB3 四色3D动捕条」原生透明直出）
                  </span>
                )}
                {activeAction === 'idle' && isNb3MocapEngine && (
                  <span className="text-[11px] text-amber-300">
                    提示：待机属于 1~2px 微呼吸动作，用静态「NB3 动捕条」不易看出起伏；待机推荐切回「AI 生视频 (Omni)」，「NB3 动捕条」更适合行走 / 攻击等大跨步动作。
                  </span>
                )}
              </div>

              {/* AI Video Parameters (Omni) vs AI Keyframe Image Note (Nano Banana 3) */}
              {isOmniEngine ? (
                <>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-medium text-slate-400">AI 生视频画质</span>
                    <div className="inline-flex items-center rounded-lg border border-slate-800 bg-[#0D111A] p-0.5">
                      {(
                        [
                          { id: '1080p', label: '1080p 超清', sub: `${video1080CostLabel}/向` },
                          { id: '720p', label: '720p 高清', sub: `${video720CostLabel}/向` },
                          { id: '360p', label: '360p 省流', sub: `${video360CostLabel}/向` },
                        ] as const
                      ).map((opt) => {
                        const active = (config.videoResolution || '720p') === opt.id
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              onConfigChange({
                                ...config,
                                videoResolution: opt.id,
                                walkEngine: 'video_omni',
                              })
                            }
                            className={`cursor-pointer rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors duration-150 disabled:opacity-50 ${
                              active
                                ? 'bg-cyan-500/18 text-cyan-200 ring-1 ring-cyan-400/35'
                                : 'text-slate-400 hover:text-slate-200'
                            }`}
                          >
                            {opt.label}{' '}
                            <span className="font-mono text-[10px] opacity-75 tabular-nums">
                              {opt.sub}
                            </span>
                          </button>
                        )
                      })}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-medium text-slate-400">
                      视频引导约束 <span className="font-mono text-[10px] text-slate-500">(&lt;$0.01/向)</span>
                    </span>
                    <button
                      type="button"
                      disabled={busy}
                      aria-pressed={useMultiView}
                      onClick={() =>
                        onConfigChange({
                          ...config,
                          useMultiViewVideoRef: !useMultiView,
                        })
                      }
                      title="附加正/侧/背三视图锁人设，减少细节漂移（约增 $0.001 输入 Token）"
                      className={`inline-flex cursor-pointer items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors duration-150 disabled:opacity-50 ${
                        useMultiView
                          ? 'border-emerald-400/40 bg-emerald-500/15 text-emerald-200'
                          : 'border-slate-800 bg-[#0D111A] text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      <Sparkles className="h-3 w-3" aria-hidden="true" />
                      <span>多图锁人设 {useMultiView ? '开' : '关'}</span>
                    </button>

                    <button
                      type="button"
                      disabled={busy}
                      aria-pressed={useMotionTpl}
                      onClick={() =>
                        onConfigChange({
                          ...config,
                          useMotionTemplate: !useMotionTpl,
                        })
                      }
                      title="附加 3 秒 3D 动作模板，统一 8 向步频与姿态（约增 $0.003 输入 Token）"
                      className={`inline-flex cursor-pointer items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors duration-150 disabled:opacity-50 ${
                        useMotionTpl
                          ? 'border-emerald-400/40 bg-emerald-500/15 text-emerald-200'
                          : 'border-slate-800 bg-[#0D111A] text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      <Film className="h-3 w-3" aria-hidden="true" />
                      <span>动作模板 {useMotionTpl ? '开' : '关'}</span>
                    </button>

                    {(config.useMotionTemplate ?? true) && (
                      <div className="inline-flex items-center rounded-md border border-slate-800 bg-[#0D111A] p-0.5 text-[11px]">
                        {(
                          [
                            {
                              id: 'openpose',
                              label: 'OpenPose（推荐）',
                              tip: '纯黑底彩色无材质骨架：彻底杜绝背面/大披风角色在大幅转身时串入 3D 灰白素模质感',
                            },
                            {
                              id: 'clay_mannequin',
                              label: '3D 素模',
                              tip: '传统灰白体积素模人偶（仅用于对比参考，背面大转身动作易串入素模纹理）',
                            },
                          ] as const
                        ).map((st) => (
                          <button
                            key={st.id}
                            type="button"
                            disabled={busy}
                            aria-pressed={motionRenderStyle === st.id}
                            title={st.tip}
                            onClick={() => onConfigChange({ ...config, motionRenderStyle: st.id })}
                            className={`cursor-pointer rounded px-2 py-0.5 font-medium transition-colors duration-150 disabled:opacity-50 ${
                              motionRenderStyle === st.id
                                ? 'bg-cyan-500/18 text-cyan-200'
                                : 'text-slate-400 hover:text-slate-200'
                            }`}
                          >
                            {st.label}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </>
              ) : (
                <div className="flex flex-wrap items-center gap-2.5 text-xs text-slate-300">
                  {onImageSizeChange && (
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-medium text-slate-400">AI 出图分辨率</span>
                      <div
                        role="group"
                        aria-label="AI 出图分辨率"
                        className="inline-flex items-center rounded-lg border border-slate-800 bg-[#0D111A] p-0.5"
                      >
                        {(['1K', '2K', '4K'] as const).map((sz) => {
                          const active = imageSize === sz
                          const dirCost =
                            config.walkFrameCount === 4
                              ? estimateImageUnitUsd(sz) * 2
                              : estimateImageUnitUsd(sz)
                          return (
                            <button
                              key={sz}
                              type="button"
                              disabled={busy}
                              aria-pressed={active}
                              onClick={() => onImageSizeChange(sz)}
                              className={`cursor-pointer rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors duration-150 disabled:opacity-50 ${
                                active
                                  ? 'bg-cyan-500/18 text-cyan-200 ring-1 ring-cyan-400/35'
                                  : 'text-slate-400 hover:text-slate-200'
                              }`}
                            >
                              {sz}{' '}
                              <span className="font-mono text-[10px] opacity-75 tabular-nums">
                                {formatUsdApprox(dirCost)}/向
                              </span>
                            </button>
                          )
                        })}
                      </div>
                    </div>
                  )}
                  <span className="text-[11px] text-slate-400">
                    不调用视频模型；生成后同样可在右侧 $0 实时调后期
                  </span>
                </div>
              )}
            </div>

            {/* Secondary Tools Row inside Settings Drawer */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/70 pt-2.5">
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                <span>
                  当前模式：{DIRECTION_MODE_LABELS_ZH[config.directionMode]}
                  {activeMotionMeta ? ` · ${MOTION_LOOP_LABELS_ZH[activeMotionMeta.loopMode]}` : ''}
                  {config.sourceRenderMode && config.sourceRenderMode !== 'native_pixel'
                    ? ` · ${SOURCE_RENDER_LABELS_ZH[config.sourceRenderMode]}`
                    : ''}
                </span>
                <button
                  type="button"
                  onClick={onJumpToTurnaround}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-800 bg-[#0D111A] px-2 py-1 text-[11px] font-medium text-slate-300 transition-colors duration-150 hover:border-slate-700 hover:text-white"
                >
                  <ArrowLeft className="h-3 w-3" aria-hidden="true" />
                  <span>返回第 2 步改方位</span>
                </button>
                {onOpenBibleModal && (
                  <button
                    type="button"
                    onClick={onOpenBibleModal}
                    title="查看、手改或让 AI 看图重写角色一致性描述（控制动作与服装左右手一致性）"
                    className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-800 bg-[#0D111A] px-2 py-1 text-[11px] font-medium text-amber-200 transition-colors duration-150 hover:border-amber-400/50 hover:text-amber-100"
                  >
                    <Palette className="h-3 w-3 text-amber-400" aria-hidden="true" />
                    <span>一致性描述</span>
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => triggerVideoImport(effectiveVideoDir)}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-700/80 bg-[#0D111A] px-2.5 py-1 text-xs font-medium text-slate-200 transition-colors duration-150 hover:border-slate-600 hover:text-white"
                  title="本地免费 ($0) 导入外部生成的 MP4 视频并自动抽帧"
                >
                  <Upload className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                  <span>导入本地 MP4 ({effectiveVideoDir} · $0)</span>
                </button>

                <button
                  type="button"
                  disabled={qaBusy || busy || demoMode}
                  onClick={() => void onRunQA()}
                  title={
                    demoMode
                      ? '切换到顶部「AI 实时」模式可运行 AI 视觉质检'
                      : '调用 Gemini 4 视觉检查 8 方位外观一致性与轮廓清晰度（预估 <$0.01）'
                  }
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-700/80 bg-[#0D111A] px-2.5 py-1 text-xs font-medium text-amber-200 transition-colors duration-150 hover:border-amber-400/50 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {qaBusy ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <ShieldCheck className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
                  )}
                  <span className="tabular-nums">
                    {qaBusy ? '质检中…' : demoMode ? 'AI 视觉质检' : 'AI 视觉质检 (<$0.01)'}
                  </span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Live Per-Direction Progress Strip */}
        {anyProgressVisible && (
          <div
            aria-live="polite"
            className="flex flex-wrap items-center gap-2 border-t border-slate-800/80 pt-3"
          >
            <span className="text-xs font-medium text-slate-400">分方向进度：</span>
            {canonicalDirs.map((dir) => {
              const info = dirProgress[dir]
              const st = info?.status || 'idle'
              return (
                <div
                  key={dir}
                  className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs ${
                    st === 'done'
                      ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200'
                      : st === 'running'
                        ? 'border-cyan-400/45 bg-cyan-500/15 text-cyan-200'
                        : st === 'error'
                          ? 'border-rose-500/45 bg-rose-500/10 text-rose-200'
                          : 'border-slate-800 bg-[#0D111A] text-slate-400'
                  }`}
                >
                  {st === 'running' && (
                    <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                  )}
                  {st === 'done' && (
                    <CheckCircle2 className="h-3 w-3 text-emerald-400" aria-hidden="true" />
                  )}
                  {st === 'error' && (
                    <AlertTriangle className="h-3 w-3 text-rose-400" aria-hidden="true" />
                  )}
                  <span className="font-mono font-bold">{dir}</span>
                  <span className="text-[11px] opacity-90">
                    {st === 'running'
                      ? info?.label || '生成中…'
                      : st === 'queued'
                        ? '排队中'
                        : st === 'done'
                          ? '已完成'
                          : st === 'error'
                            ? '失败'
                            : '待生成'}
                  </span>
                  {st === 'error' && !busy && (
                    <button
                      type="button"
                      onClick={() => void onGenerateDirections([dir])}
                      title={`使用 ${engineKindLabel} 重试 ${dir} 方向（预估 ${perDirCostLabel}）`}
                      className="ml-1 cursor-pointer rounded bg-rose-500/25 px-1.5 py-0.5 text-[11px] font-semibold text-rose-100 tabular-nums transition-colors duration-150 hover:bg-rose-500/40"
                    >
                      重试 ({perDirCostLabel})
                    </button>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </section>

      {/* Optional AI Vision QA Report Banner */}
      {qaReport && (
        <section
          aria-live="polite"
          className="rounded-xl border border-amber-500/30 bg-amber-950/20 p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-amber-200">
              <CheckCircle2 className="h-4 w-4 text-amber-400" aria-hidden="true" />
              <span>AI 视觉质检报告</span>
            </div>
            <div className="flex flex-wrap items-center gap-4 font-mono text-xs tabular-nums">
              <span className="text-slate-300">
                综合 <strong className="text-cyan-300">{qaReport.overallScore}/100</strong>
              </span>
              <span className="text-slate-300">
                一致性 <strong className="text-emerald-300">{qaReport.consistencyScore}</strong>
              </span>
              <span className="text-slate-300">
                清晰度 <strong className="text-amber-300">{qaReport.silhouetteScore}</strong>
              </span>
            </div>
          </div>
          <p className="mt-2 text-xs leading-relaxed text-slate-300">{qaReport.suggestion}</p>
          {qaReport.issues.length > 0 && (
            <div className="mt-2.5 flex flex-wrap gap-2">
              {qaReport.issues.map((item, i) => (
                <span
                  key={i}
                  className="inline-flex items-center gap-1 rounded-md border border-amber-500/25 bg-[#0D111A] px-2.5 py-1 text-[11px] text-amber-200"
                >
                  <AlertTriangle className="h-3 w-3 shrink-0 text-amber-400" aria-hidden="true" />
                  <strong className="font-mono">{item.direction}</strong>: {item.message}
                </span>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Main Split Workspace: Left (Preview Stage + 8-Dir Matrix) | Right (Sticky Export & Pixel Inspector) */}
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
        {/* LEFT COLUMN */}
        <div className="space-y-4 xl:col-span-7">
          {/* 1. Interactive Preview Stage */}
          <section className="space-y-3.5 rounded-xl border border-slate-800/90 bg-[#111622] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              {/* Clean Single-Row Accessible Stage Mode Tabs */}
              <div
                ref={stageTablistRef}
                role="tablist"
                aria-label="预览舞台模式"
                onKeyDown={(e) =>
                  handleTablistKeyDown(
                    e,
                    STAGE_MODE_ORDER,
                    sandboxMode,
                    (nextMode) => {
                      if (nextMode === 'video') {
                        openVideoViewer()
                      } else if (nextMode === 'live3d') {
                        setLive3dScrub(null)
                        setSandboxMode('live3d')
                      } else if (nextMode === 'treadmill') {
                        setSandboxMode('treadmill')
                        setTreadmillWalking(true)
                      } else {
                        setSandboxMode('free')
                      }
                    },
                    stageTablistRef
                  )
                }
                className="studio-scroll flex items-center gap-0.5 overflow-x-auto rounded-lg border border-slate-800 bg-[#0D111A] p-0.5 text-xs"
              >
                <button
                  type="button"
                  role="tab"
                  data-tab-key="free"
                  aria-selected={sandboxMode === 'free'}
                  tabIndex={sandboxMode === 'free' ? 0 : -1}
                  onClick={() => setSandboxMode('free')}
                  className="relative shrink-0 cursor-pointer rounded-md px-2.5 py-1 font-medium text-slate-400 transition-colors duration-150 hover:text-slate-200 aria-[selected=true]:bg-cyan-500/18 aria-[selected=true]:text-cyan-200 aria-[selected=true]:after:pointer-events-none aria-[selected=true]:after:absolute aria-[selected=true]:after:inset-x-2 aria-[selected=true]:after:bottom-0 aria-[selected=true]:after:border-b-2 aria-[selected=true]:after:border-cyan-400"
                >
                  试玩预览
                </button>
                <button
                  type="button"
                  role="tab"
                  data-tab-key="treadmill"
                  aria-selected={sandboxMode === 'treadmill'}
                  tabIndex={sandboxMode === 'treadmill' ? 0 : -1}
                  onClick={() => {
                    setSandboxMode('treadmill')
                    setTreadmillWalking(true)
                  }}
                  className="relative shrink-0 cursor-pointer rounded-md px-2.5 py-1 font-medium text-slate-400 transition-colors duration-150 hover:text-slate-200 aria-[selected=true]:bg-cyan-500/18 aria-[selected=true]:text-cyan-200 aria-[selected=true]:after:pointer-events-none aria-[selected=true]:after:absolute aria-[selected=true]:after:inset-x-2 aria-[selected=true]:after:bottom-0 aria-[selected=true]:after:border-b-2 aria-[selected=true]:after:border-cyan-400"
                >
                  单动作循环
                </button>
                <button
                  type="button"
                  role="tab"
                  data-tab-key="live3d"
                  aria-selected={sandboxMode === 'live3d'}
                  tabIndex={sandboxMode === 'live3d' ? 0 : -1}
                  onClick={() => {
                    setLive3dScrub(null)
                    setSandboxMode('live3d')
                  }}
                  className="relative inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-2.5 py-1 font-medium text-slate-400 transition-colors duration-150 hover:text-slate-200 aria-[selected=true]:bg-cyan-500/18 aria-[selected=true]:text-cyan-200 aria-[selected=true]:after:pointer-events-none aria-[selected=true]:after:absolute aria-[selected=true]:after:inset-x-2 aria-[selected=true]:after:bottom-0 aria-[selected=true]:after:border-b-2 aria-[selected=true]:after:border-cyan-400"
                >
                  <Compass className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>3D 参考动作</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  data-tab-key="video"
                  aria-selected={sandboxMode === 'video'}
                  tabIndex={sandboxMode === 'video' ? 0 : -1}
                  onClick={() => openVideoViewer()}
                  className="relative inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-2.5 py-1 font-medium text-slate-400 transition-colors duration-150 hover:text-slate-200 aria-[selected=true]:bg-cyan-500/18 aria-[selected=true]:text-cyan-200 aria-[selected=true]:after:pointer-events-none aria-[selected=true]:after:absolute aria-[selected=true]:after:inset-x-2 aria-[selected=true]:after:bottom-0 aria-[selected=true]:after:border-b-2 aria-[selected=true]:after:border-cyan-400"
                >
                  <Film className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>AI 原视频</span>
                  {cachedVideoDirs.length > 0 && (
                    <span className="rounded bg-emerald-500/20 px-1 py-0.5 font-mono text-[10px] leading-none text-emerald-300 tabular-nums">
                      {cachedVideoDirs.length}/{canonicalDirs.length}
                    </span>
                  )}
                </button>
              </div>

              {/* Context-Specific Right Controls */}
              <div className="flex flex-wrap items-center gap-2">
                {sandboxMode === 'treadmill' && (
                  <button
                    type="button"
                    onClick={() => setTreadmillWalking((w) => !w)}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-700/80 bg-[#0D111A] px-2.5 py-1 text-xs text-slate-200 transition-colors duration-150 hover:bg-slate-800"
                  >
                    {treadmillWalking ? (
                      <>
                        <Pause className="h-3.5 w-3.5 text-cyan-300" aria-hidden="true" />
                        <span>暂停</span>
                      </>
                    ) : (
                      <>
                        <Play className="h-3.5 w-3.5 text-cyan-300" aria-hidden="true" />
                        <span>继续播放</span>
                      </>
                    )}
                  </button>
                )}

                {sandboxMode === 'free' && (
                  <>
                    <div
                      role="group"
                      aria-label="三状态切换预览"
                      className="inline-flex items-center gap-0.5 rounded-lg border border-slate-800 bg-[#0D111A] p-0.5 text-xs"
                    >
                      <button
                        type="button"
                        aria-pressed={livePreviewState === 'idle'}
                        onClick={triggerPreviewIdle}
                        title={
                          previewAnimatedSets.idle.has(currentDir)
                            ? `切换到待机状态（${currentDir} 向已生成动态待机）`
                            : `切换到待机状态（${currentDir} 向未生成待机，以静态 8 向展示）`
                        }
                        className={`inline-flex min-h-[26px] cursor-pointer items-center gap-1 rounded-md px-2 py-0.5 font-medium transition-colors duration-150 ${
                          livePreviewState === 'idle'
                            ? 'bg-emerald-500/20 text-emerald-200 ring-1 ring-emerald-400/40'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        <span
                          aria-hidden="true"
                          className={`h-1.5 w-1.5 rounded-full ${
                            previewAnimatedSets.idle.has(currentDir)
                              ? 'bg-emerald-400'
                              : 'bg-slate-600'
                          }`}
                        />
                        <span>待机</span>
                      </button>
                      <button
                        type="button"
                        aria-pressed={livePreviewState === 'walk'}
                        onClick={togglePreviewWalk}
                        title={
                          previewAnimatedSets.walk.has(currentDir)
                            ? `切换行走状态或按住 WASD 移动（${currentDir} 向已生成动态行走）`
                            : `切换行走状态或按住 WASD 移动（${currentDir} 向未生成行走，以静态 8 向展示）`
                        }
                        className={`inline-flex min-h-[26px] cursor-pointer items-center gap-1 rounded-md px-2 py-0.5 font-medium transition-colors duration-150 ${
                          livePreviewState === 'walk'
                            ? 'bg-cyan-500/20 text-cyan-200 ring-1 ring-cyan-400/40'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        <span
                          aria-hidden="true"
                          className={`h-1.5 w-1.5 rounded-full ${
                            previewAnimatedSets.walk.has(currentDir)
                              ? 'bg-emerald-400'
                              : 'bg-slate-600'
                          }`}
                        />
                        <span>{autoWalk ? '行走中' : '行走'}</span>
                      </button>
                      <button
                        type="button"
                        aria-pressed={livePreviewState === 'attack'}
                        onClick={triggerPreviewAttack}
                        title={
                          previewAnimatedSets.attack.has(currentDir)
                            ? `触发一次攻击（快捷键 J / 空格，${currentDir} 向已生成动态攻击）`
                            : `触发一次攻击（快捷键 J / 空格，${currentDir} 向未生成攻击，以静态 8 向展示）`
                        }
                        className={`inline-flex min-h-[26px] cursor-pointer items-center gap-1 rounded-md px-2 py-0.5 font-medium transition-colors duration-150 ${
                          livePreviewState === 'attack'
                            ? 'bg-amber-500/22 text-amber-200 ring-1 ring-amber-400/45'
                            : 'text-slate-400 hover:text-amber-200'
                        }`}
                      >
                        <Swords className="h-3 w-3" aria-hidden="true" />
                        <span>攻击</span>
                        <kbd className="rounded bg-slate-800/90 px-1 font-mono text-[10px] text-slate-300">
                          J
                        </kbd>
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        posRef.current = { x: 320, y: 215 }
                        dirRef.current = 'S'
                        previewCtrlRef.current = createInitialPreviewState('S')
                        autoWalkRef.current = false
                        setAutoWalk(false)
                        setPadDir(null)
                        setLivePreviewState('idle')
                        setCurrentDir('S')
                        wakeArenaRef.current?.()
                      }}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-700/80 bg-[#0D111A] px-2.5 py-1 text-xs text-slate-300 transition-colors duration-150 hover:bg-slate-800 hover:text-white"
                    >
                      <RotateCcw className="h-3 w-3" aria-hidden="true" />
                      <span>复位</span>
                    </button>
                  </>
                )}

                {sandboxMode === 'live3d' && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setLive3dScrub(null)
                        setLive3dPlaying((p) => !p)
                      }}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-700/80 bg-[#0D111A] px-2.5 py-1 text-xs text-slate-200 transition-colors duration-150 hover:bg-slate-800"
                    >
                      {live3dPlaying && live3dScrub === null ? (
                        <Pause className="h-3.5 w-3.5 text-cyan-300" aria-hidden="true" />
                      ) : (
                        <Play className="h-3.5 w-3.5 text-cyan-300" aria-hidden="true" />
                      )}
                      <span>{live3dPlaying && live3dScrub === null ? '暂停' : '播放'}</span>
                    </button>
                    <button
                      type="button"
                      aria-pressed={live3dTurntable}
                      onClick={() => setLive3dTurntable((v) => !v)}
                      className={`inline-flex cursor-pointer items-center gap-1 rounded-md border px-2.5 py-1 text-xs transition-colors duration-150 ${
                        live3dTurntable
                          ? 'border-cyan-400/50 bg-cyan-500/15 text-cyan-200'
                          : 'border-slate-700/80 bg-[#0D111A] text-slate-300 hover:text-white'
                      }`}
                    >
                      <RotateCw className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>自动转 8 向</span>
                    </button>
                  </>
                )}

                {sandboxMode === 'video' && (
                  <div className="inline-flex items-center rounded-md border border-slate-800 bg-[#0D111A] p-0.5 text-[11px]">
                    {(
                      [
                        { id: 'ai', label: 'AI 原视频' },
                        { id: 'template', label: '3D 参考视频' },
                        { id: 'compare', label: '左右对比' },
                      ] as const
                    ).map((sub) => (
                      <button
                        key={sub.id}
                        type="button"
                        aria-pressed={videoViewMode === sub.id}
                        onClick={() => setVideoViewMode(sub.id)}
                        className={`cursor-pointer rounded px-2 py-0.5 font-medium transition-colors duration-150 ${
                          videoViewMode === sub.id
                            ? 'bg-cyan-500/18 text-cyan-200'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {sub.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Viewport */}
            {sandboxMode === 'live3d' ? (
              <div className="relative overflow-hidden rounded-lg border border-slate-800 bg-[#070A10]">
                {live3dError ? (
                  <div
                    role="alert"
                    className="flex aspect-video w-full items-center justify-center p-6 text-center text-xs text-rose-200"
                  >
                    {live3dError}
                  </div>
                ) : !activeMotionMeta && !live3dLoading ? (
                  <div className="flex aspect-video w-full flex-col items-center justify-center gap-2 p-6 text-center text-xs text-slate-400">
                    <Compass className="h-6 w-6 text-slate-500" aria-hidden="true" />
                    <p>3D 动作库尚未载入，暂时无法预览实时骨骼参考。</p>
                  </div>
                ) : (
                  <>
                    <Suspense
                      fallback={
                        <div className="flex aspect-video w-full items-center justify-center bg-[#070A10]">
                          <Loader2 className="h-6 w-6 animate-spin text-cyan-400" aria-hidden="true" />
                        </div>
                      }
                    >
                      <Puppet3DCanvas
                        clip={live3dClip}
                        direction={currentDir}
                        perspective={config.perspective}
                        renderStyle={motionRenderStyle}
                        yawOffsetDeg={activeMotionMeta?.yawOffsetDeg ?? 0}
                        loopMode={activeLoopMode}
                        playing={live3dPlaying}
                        speed={live3dSpeed}
                        autoTurntable={live3dTurntable}
                        width={960}
                        height={540}
                        scrubNorm={live3dScrub}
                        onTimeUpdate={(t, dur) => setLive3dTime({ t, dur })}
                        className="block h-auto w-full"
                      />
                    </Suspense>
                    {live3dLoading && (
                      <div className="absolute inset-0 flex items-center justify-center bg-slate-950/60">
                        <Loader2 className="h-6 w-6 animate-spin text-cyan-400" aria-hidden="true" />
                      </div>
                    )}
                  </>
                )}
              </div>
            ) : sandboxMode === 'video' ? (
              <div className="overflow-hidden rounded-lg border border-slate-800 bg-[#070A10]">
                {videoViewMode === 'compare' ? (
                  <div className="grid grid-cols-1 gap-2 p-2 sm:grid-cols-2">
                    <div className="relative flex aspect-video items-center justify-center overflow-hidden rounded-md border border-slate-800 bg-black">
                      <span className="pointer-events-none absolute top-2 left-2 z-10 rounded bg-slate-950/85 px-2 py-0.5 font-mono text-[10px] font-semibold text-cyan-300 tabular-nums">
                        AI 原视频 · {effectiveVideoDir}
                        {currentAiVideoMeta
                          ? ` · ${currentAiVideoMeta.width}×${currentAiVideoMeta.height} · ${currentAiVideoMeta.duration.toFixed(1)}s`
                          : ''}
                      </span>
                      {activeCachedVideo?.videoUrl ? (
                        <video
                          key={`cmp-ai-${activeCachedVideo.videoUrl}`}
                          src={activeCachedVideo.videoUrl}
                          controls
                          loop
                          autoPlay
                          muted
                          playsInline
                          onLoadedMetadata={(e) =>
                            handleAiVideoMetadata(activeCachedVideo.videoUrl, e.currentTarget)
                          }
                          className="h-full w-full object-contain"
                        />
                      ) : (
                        <div className="space-y-2 p-4 text-center text-xs text-slate-400">
                          <p>
                            {actionLabelShort} ({effectiveVideoDir}) 尚未生成原视频
                          </p>
                          <div className="flex flex-wrap justify-center gap-1.5">
                            {!demoMode && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void onGenerateDirections([effectiveVideoDir])}
                                className="cursor-pointer rounded-md border border-cyan-400/50 bg-cyan-500/15 px-2.5 py-1 text-[11px] font-semibold text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-45"
                              >
                                生成 {effectiveVideoDir} 向 (~${perDirCostUsd.toFixed(2)})
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => triggerVideoImport(effectiveVideoDir)}
                              className="cursor-pointer rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] text-slate-200 hover:border-slate-600"
                            >
                              导入本地 MP4
                            </button>
                          </div>
                        </div>
                      )}
                    </div>

                    <TemplateVideoPlayer
                      src={templateVideoUrl}
                      badge={`720p ${MOTION_RENDER_STYLE_LABELS_ZH[motionRenderStyle]} · ${effectiveVideoDir}`}
                      isOpenPose={motionRenderStyle === 'openpose'}
                      compact
                    />
                  </div>
                ) : videoViewMode === 'template' ? (
                  <TemplateVideoPlayer
                    src={templateVideoUrl}
                    badge={`720p ${MOTION_RENDER_STYLE_LABELS_ZH[motionRenderStyle]}参考 · ${actionLabelShort} · ${effectiveVideoDir}`}
                    isOpenPose={motionRenderStyle === 'openpose'}
                  />
                ) : activeCachedVideo?.videoUrl ? (
                  <div className="relative aspect-video w-full bg-black">
                    <span className="pointer-events-none absolute top-2.5 left-2.5 z-10 rounded bg-slate-950/85 px-2.5 py-1 font-mono text-[11px] font-semibold text-cyan-300 tabular-nums">
                      AI 原始视频 · {actionLabelShort} · {effectiveVideoDir}
                      {currentAiVideoMeta
                        ? ` · ${currentAiVideoMeta.width}×${currentAiVideoMeta.height} · ${currentAiVideoMeta.duration.toFixed(1)}s`
                        : ''}
                    </span>
                    <video
                      key={`ai-${activeCachedVideo.videoUrl}`}
                      src={activeCachedVideo.videoUrl}
                      controls
                      loop
                      autoPlay
                      muted
                      playsInline
                      onLoadedMetadata={(e) =>
                        handleAiVideoMetadata(activeCachedVideo.videoUrl, e.currentTarget)
                      }
                      className="h-full w-full object-contain"
                    />
                  </div>
                ) : (
                  <div className="flex aspect-video w-full flex-col items-center justify-center gap-3 bg-[#090D16] p-6 text-center">
                    <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-slate-800 bg-[#111622]">
                      <Film className="h-5 w-5 text-slate-400" aria-hidden="true" />
                    </div>
                    <div className="space-y-1">
                      <p className="text-xs font-semibold text-white">
                        方向「{effectiveVideoDir} · {actionLabelShort}」暂无 AI 原视频
                      </p>
                      <p className="max-w-sm text-xs text-slate-400">
                        生成视频或导入本地 MP4 后，可在这里回看、下载，或与 3D 参考视频左右对比。
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center justify-center gap-2">
                      <button
                        type="button"
                        onClick={() => setVideoViewMode('template')}
                        className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-700 bg-[#111622] px-3 py-1.5 text-xs font-medium text-amber-200 transition-colors duration-150 hover:border-amber-400/50"
                      >
                        <Play className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>看 3D 参考视频（免费）</span>
                      </button>
                      {!demoMode && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void onGenerateDirections([effectiveVideoDir])}
                          className="inline-flex cursor-pointer items-center gap-1.5 rounded-md bg-cyan-400 px-3 py-1.5 text-xs font-semibold text-slate-950 transition-colors duration-150 hover:bg-cyan-300 disabled:opacity-45"
                        >
                          <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>
                            生成 {effectiveVideoDir} 向 (~${perDirCostUsd.toFixed(2)})
                          </span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => triggerVideoImport(effectiveVideoDir)}
                        className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-700 bg-[#111622] px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors duration-150 hover:border-slate-600"
                      >
                        <Upload className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                        <span>导入本地 MP4</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div
                ref={arenaBoxRef}
                className="pf-contain-widget overflow-hidden rounded-lg border border-slate-800 bg-black"
              >
                <canvas
                  ref={canvasRef}
                  width={Math.round(ARENA_W * arenaDpr)}
                  height={Math.round(ARENA_H * arenaDpr)}
                  className={`${isHdSmooth ? '' : 'pixel-crisp '}block aspect-video w-full`}
                />
              </div>
            )}

            {/* Mode Controls + Clear 8-Direction Pad */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
              {sandboxMode === 'live3d' ? (
                <div className="space-y-3 rounded-lg border border-slate-800 bg-[#0D111A] p-3 sm:col-span-7">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-medium text-slate-200">
                      实时 3D 骨骼 · {activeMotionMeta?.labelZh || actionLabelShort}
                    </span>
                    <div className="inline-flex items-center rounded-md border border-slate-800 bg-[#111622] p-0.5 text-[11px]">
                      {(
                        [
                          { id: 'openpose', label: 'OpenPose（推荐）' },
                          { id: 'clay_mannequin', label: '3D 素模' },
                        ] as const
                      ).map((st) => (
                        <button
                          key={st.id}
                          type="button"
                          aria-pressed={motionRenderStyle === st.id}
                          onClick={() => onConfigChange({ ...config, motionRenderStyle: st.id })}
                          className={`cursor-pointer rounded px-2 py-0.5 font-medium transition-colors duration-150 ${
                            motionRenderStyle === st.id
                              ? 'bg-cyan-500/18 text-cyan-200'
                              : 'text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          {st.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-1">
                    <div className="flex justify-between text-[11px] text-slate-400 tabular-nums">
                      <label htmlFor="live3d-scrub">逐帧拖动时间轴</label>
                      <span className="font-mono">
                        {live3dTime.t.toFixed(2)}s / {live3dTime.dur.toFixed(2)}s
                      </span>
                    </div>
                    <input
                      id="live3d-scrub"
                      type="range"
                      min={0}
                      max={1000}
                      value={Math.round(
                        (live3dScrub !== null
                          ? live3dScrub
                          : live3dTime.t / Math.max(0.1, live3dTime.dur)) * 1000
                      )}
                      aria-valuetext={`${live3dTime.t.toFixed(2)} 秒`}
                      onChange={(e) => {
                        setLive3dPlaying(false)
                        setLive3dScrub(Number(e.target.value) / 1000)
                      }}
                    />
                  </div>

                  <div className="flex items-center gap-3">
                    <label htmlFor="live3d-speed" className="shrink-0 text-xs text-slate-400">
                      倍速
                    </label>
                    <input
                      id="live3d-speed"
                      type="range"
                      min={0.4}
                      max={1.6}
                      step={0.1}
                      value={live3dSpeed}
                      aria-valuetext={`${live3dSpeed.toFixed(1)} 倍速`}
                      onChange={(e) => setLive3dSpeed(Number(e.target.value))}
                      className="flex-1"
                    />
                    <span className="w-10 shrink-0 text-right font-mono text-xs text-cyan-300 tabular-nums">
                      {live3dSpeed.toFixed(1)}x
                    </span>
                  </div>
                </div>
              ) : sandboxMode === 'video' ? (
                <div className="space-y-2.5 rounded-lg border border-slate-800 bg-[#0D111A] p-3 sm:col-span-7">
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <span className="text-xs font-medium text-slate-300">
                      按方向回看（绿点代表已缓存）
                    </span>
                    <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                      {cachedVideoDirs.length}/{canonicalDirs.length}
                    </span>
                  </div>

                  <div className="flex flex-wrap gap-1.5">
                    {canonicalDirs.map((dir) => {
                      const hasAi = Boolean(cachedVideos[dir]?.videoUrl)
                      const isSel = effectiveVideoDir === dir
                      return (
                        <button
                          key={dir}
                          type="button"
                          aria-pressed={isSel}
                          onClick={() => focusSandboxDirection(dir)}
                          className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1 font-mono text-xs font-semibold transition-colors duration-150 ${
                            isSel
                              ? 'border-cyan-400/70 bg-cyan-500/18 text-cyan-200'
                              : 'border-slate-800 bg-[#111622] text-slate-300 hover:border-slate-700 hover:text-white'
                          }`}
                        >
                          <span
                            aria-hidden="true"
                            className={`h-1.5 w-1.5 rounded-full ${
                              hasAi ? 'bg-emerald-400' : 'bg-slate-600'
                            }`}
                          />
                          <span>{dir}</span>
                        </button>
                      )
                    })}
                  </div>

                  {activeCachedVideo?.videoUrl && (
                    <div className="flex flex-wrap items-center gap-2 rounded-md border border-slate-800 bg-[#111622] px-2.5 py-1.5 font-mono text-[11px] text-slate-300 tabular-nums">
                      <span className="text-cyan-300">
                        AI 原视频 ·{' '}
                        {currentAiVideoMeta
                          ? `${currentAiVideoMeta.width}×${currentAiVideoMeta.height}px`
                          : '读取分辨率中…'}
                      </span>
                      {currentAiVideoMeta && currentAiVideoMeta.duration > 0 && (
                        <>
                          <span aria-hidden="true" className="text-slate-600">
                            ·
                          </span>
                          <span>{currentAiVideoMeta.duration.toFixed(1)}s</span>
                        </>
                      )}
                      <span aria-hidden="true" className="text-slate-600">
                        ·
                      </span>
                      <span>MP4</span>
                      {currentAiVideoBytes !== null && (
                        <>
                          <span aria-hidden="true" className="text-slate-600">
                            ·
                          </span>
                          <span>约 {formatBytesApprox(currentAiVideoBytes)}</span>
                        </>
                      )}
                    </div>
                  )}

                  {isMirroredVideoDir && (
                    <p className="text-[11px] text-slate-400">
                      5 向镜像模式：{currentDir} 由 {effectiveVideoDir} 水平镜像生成，当前显示{' '}
                      {effectiveVideoDir} 原视频。
                    </p>
                  )}

                  <div className="flex flex-wrap items-center gap-2 pt-0.5">
                    {activeCachedVideo?.videoUrl && (
                      <>
                        <a
                          href={activeCachedVideo.videoUrl}
                          download={`${slug}_${activeAction}_${effectiveVideoDir.toLowerCase()}.mp4`}
                          className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-cyan-500/40 bg-cyan-500/12 px-2.5 py-1 text-[11px] font-medium text-cyan-200 transition-colors duration-150 hover:bg-cyan-500/20"
                        >
                          <Download className="h-3 w-3" aria-hidden="true" />
                          <span>下载原视频</span>
                        </a>
                        <button
                          type="button"
                          onClick={() => setTrimmingDir(effectiveVideoDir)}
                          className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-700 bg-[#111622] px-2.5 py-1 text-[11px] font-medium text-slate-200 transition-colors duration-150 hover:border-cyan-400/50 hover:text-cyan-200"
                        >
                          <Scissors className="h-3 w-3" aria-hidden="true" />
                          <span>时间轴重抽帧</span>
                        </button>
                      </>
                    )}
                    <a
                      href={`${templateVideoUrl}&download=1`}
                      download={`${activeAction}_${effectiveVideoDir}_${motionRenderStyle}.mp4`}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-700 bg-[#111622] px-2.5 py-1 text-[11px] font-medium text-slate-300 transition-colors duration-150 hover:border-slate-600 hover:text-white"
                    >
                      <Download className="h-3 w-3" aria-hidden="true" />
                      <span>下载 3D 参考</span>
                    </a>
                    <button
                      type="button"
                      onClick={() => triggerVideoImport(effectiveVideoDir)}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-700 bg-[#111622] px-2.5 py-1 text-[11px] font-medium text-slate-300 transition-colors duration-150 hover:border-slate-600 hover:text-white"
                    >
                      <Upload className="h-3 w-3" aria-hidden="true" />
                      <span>{activeCachedVideo?.videoUrl ? '替换 MP4' : '导入 MP4'}</span>
                    </button>
                  </div>
                </div>
              ) : (
                <div className="space-y-2.5 rounded-lg border border-slate-800 bg-[#0D111A] p-3 sm:col-span-7">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-medium text-slate-400">背景</span>
                    <div className="flex flex-wrap gap-1">
                      {(
                        [
                          { id: 'meadow', label: '草地' },
                          { id: 'dungeon', label: '石砖' },
                          { id: 'checker', label: '棋盘' },
                          { id: 'darkgrid', label: '网格' },
                        ] as const
                      ).map((t) => (
                        <button
                          key={t.id}
                          type="button"
                          aria-pressed={!customTileUrl && theme === t.id}
                          onClick={() => {
                            setCustomTileUrl(null)
                            setTheme(t.id)
                          }}
                          className={`cursor-pointer rounded-md border px-2 py-0.5 text-[11px] transition-colors duration-150 ${
                            !customTileUrl && theme === t.id
                              ? 'border-cyan-400/60 bg-cyan-500/18 text-cyan-200'
                              : 'border-slate-800 bg-[#111622] text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          {t.label}
                        </button>
                      ))}
                      {customSceneTiles.map((st) => (
                        <button
                          key={st.id}
                          type="button"
                          aria-pressed={customTileUrl === st.tileUrl}
                          onClick={() => setCustomTileUrl(st.tileUrl)}
                          title={`使用场景工坊生成的无缝地砖：${st.name}`}
                          className={`cursor-pointer rounded-md border px-2 py-0.5 text-[11px] transition-colors duration-150 ${
                            customTileUrl === st.tileUrl
                              ? 'border-emerald-400/70 bg-emerald-500/18 text-emerald-100'
                              : 'border-emerald-800/50 bg-[#111622] text-emerald-300/80 hover:border-emerald-500/60 hover:text-emerald-200'
                          }`}
                        >
                          实景·{st.name.slice(0, 6)}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <div className="flex justify-between text-xs">
                        <label htmlFor="sandbox-fps" className="text-slate-400">
                          帧率 (FPS)
                        </label>
                        <span className="font-mono text-cyan-300 tabular-nums">{fps}</span>
                      </div>
                      <input
                        id="sandbox-fps"
                        type="range"
                        min={4}
                        max={16}
                        value={fps}
                        aria-valuetext={`${fps} 帧每秒`}
                        onChange={(e) => onFpsChange(Number(e.target.value))}
                      />
                    </div>

                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-1 text-xs">
                        <label htmlFor="sandbox-scale" className="text-slate-400">
                          预览缩放
                        </label>
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono text-cyan-300 tabular-nums">
                            {scale === 1 ? '1x (1:1)' : `${scale}x`}
                          </span>
                          {scale !== 1 && (
                            <button
                              type="button"
                              onClick={() => setScale(1)}
                              title="切回真实物理像素 1:1 实寸（零放大模糊）"
                              className="cursor-pointer rounded border border-slate-700 bg-[#111622] px-1.5 py-0.5 font-mono text-[10px] text-emerald-300 transition-colors duration-150 hover:border-emerald-400/50"
                            >
                              1:1
                            </button>
                          )}
                        </div>
                      </div>
                      <input
                        id="sandbox-scale"
                        type="range"
                        min={isHdSmooth ? 0.5 : 1}
                        max={isHdSmooth ? 2 : Math.max(6, Math.round(5 * arenaDpr))}
                        step={isHdSmooth ? 0.25 : 1}
                        value={scale}
                        aria-valuetext={`${scale} 倍`}
                        onChange={(e) => setScale(Number(e.target.value))}
                      />
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-4 text-xs text-slate-300">
                    <label className="flex cursor-pointer items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={showShadow}
                        onChange={(e) => setShowShadow(e.target.checked)}
                        className="cursor-pointer accent-cyan-400"
                      />
                      <span>脚底阴影</span>
                    </label>
                    <label className="flex cursor-pointer items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={showHitbox}
                        onChange={(e) => setShowHitbox(e.target.checked)}
                        className="cursor-pointer accent-cyan-400"
                      />
                      <span>边框与脚底锚点</span>
                    </label>
                    <label
                      className="flex cursor-pointer items-center gap-1.5"
                      title="叠加 0.0H 脚底线与 1.0H 标准成人身高线，切待机/行走/攻击直观校验零跳变"
                    >
                      <input
                        type="checkbox"
                        checked={showRuler}
                        onChange={(e) => setShowRuler(e.target.checked)}
                        className="cursor-pointer accent-amber-400"
                      />
                      <span className="inline-flex items-center gap-1 text-amber-200">
                        <Ruler className="h-3 w-3" aria-hidden="true" />
                        <span>身高标尺 (0.0H/1.0H)</span>
                      </span>
                    </label>
                    {onOpenDirCalibrator && (
                      (() => {
                        const isDirAnimated = activeAnimatedSet.has(currentDir)
                        const effectiveScope: 'action' | 'anchors' = isDirAnimated ? 'action' : 'anchors'
                        const existingCal = isDirAnimated
                          ? activeActionCalibrations[currentDir]
                          : anchorCalibrations[currentDir]
                        return (
                          <button
                            type="button"
                            onClick={() => onOpenDirCalibrator(currentDir, effectiveScope)}
                            title={`打开 ${currentDir} 方向标尺微调弹窗（当前调整：${isDirAnimated ? `${actionLabelShort}动作基准帧` : '静态 8 向锚点'}；$0 手拖头顶/脚底/中轴线）`}
                            className={`inline-flex cursor-pointer items-center gap-1 rounded border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                              existingCal
                                ? existingCal.source === 'manual'
                                  ? 'border-amber-400/55 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25'
                                  : 'border-emerald-400/45 bg-emerald-500/12 text-emerald-200 hover:bg-emerald-500/20'
                                : 'border-slate-700 bg-[#0D111A] text-slate-300 hover:border-amber-400/50 hover:text-amber-200'
                            }`}
                          >
                            <Ruler className="h-3 w-3" aria-hidden="true" />
                            <span>
                              微调 {currentDir} 标尺 ($0)
                              {existingCal ? (existingCal.source === 'manual' ? ' · 手' : ' · AI') : ''}
                            </span>
                          </button>
                        )
                      })()
                    )}
                  </div>
                </div>
              )}

              {/* 8-Dir Compass Pad */}
              <div className="flex flex-col items-center justify-center rounded-lg border border-slate-800 bg-[#0D111A] p-2.5 sm:col-span-5">
                <div className="mb-1.5 flex items-center gap-1.5 text-[11px] text-slate-400">
                  <Keyboard className="h-3.5 w-3.5 text-cyan-400" aria-hidden="true" />
                  <span>
                    {sandboxMode === 'free'
                      ? 'WASD/按住走动 · 松开待机 · 中键/J 攻击'
                      : '点击切换 8 个朝向'}
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-1">
                  {PAD_LAYOUT.map((slot) => {
                    if (slot === 'STOP') {
                      return (
                        <button
                          key="STOP"
                          type="button"
                          onClick={() => {
                            if (sandboxMode === 'treadmill') {
                              setTreadmillWalking((w) => !w)
                            } else if (sandboxMode === 'live3d') {
                              setLive3dTurntable((v) => !v)
                            } else if (sandboxMode === 'video') {
                              setVideoViewMode((m) =>
                                m === 'ai' ? 'template' : m === 'template' ? 'compare' : 'ai'
                              )
                            } else {
                              triggerPreviewAttack()
                            }
                          }}
                          className={`flex h-8 w-12 cursor-pointer items-center justify-center gap-0.5 rounded-md border text-[11px] font-medium transition-colors duration-150 ${
                            sandboxMode === 'free'
                              ? 'border-amber-500/45 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25'
                              : 'border-slate-700 bg-[#111622] text-slate-300 hover:border-slate-600 hover:text-white'
                          }`}
                        >
                          {sandboxMode === 'free' && (
                            <Swords className="h-3 w-3 shrink-0" aria-hidden="true" />
                          )}
                          <span>{centerPadLabel}</span>
                        </button>
                      )
                    }
                    const active = currentDir === slot
                    const slotEffectiveDir =
                      config.directionMode === 'mirror_5' && MIRROR_SOURCE[slot]
                        ? MIRROR_SOURCE[slot]!
                        : slot
                    const slotHasVideo = Boolean(cachedVideos[slotEffectiveDir]?.videoUrl)
                    return (
                      <button
                        key={slot}
                        type="button"
                        aria-label={`切换到 ${slot}（${DIRECTION_LABELS_ZH[slot].split(' ')[0]}）`}
                        aria-pressed={active}
                        onClick={() => {
                          if (
                            sandboxMode === 'treadmill' ||
                            sandboxMode === 'video' ||
                            sandboxMode === 'live3d'
                          ) {
                            if (sandboxMode === 'live3d') setLive3dTurntable(false)
                            focusSandboxDirection(slot)
                          }
                        }}
                        onPointerDown={() => {
                          if (sandboxMode === 'free') {
                            if (autoWalkRef.current) {
                              autoWalkRef.current = false
                              setAutoWalk(false)
                            }
                            setPadDir(slot)
                          }
                        }}
                        onPointerUp={() => setPadDir(null)}
                        onPointerCancel={() => setPadDir(null)}
                        onPointerLeave={() => {
                          if (padDir === slot) setPadDir(null)
                        }}
                        className={`relative flex h-8 w-12 cursor-pointer items-center justify-center rounded-md border font-mono text-xs font-semibold transition-colors duration-150 ${
                          active
                            ? 'border-cyan-400/70 bg-cyan-500/20 text-cyan-100'
                            : 'border-slate-800 bg-[#111622] text-slate-300 hover:border-slate-700 hover:text-white'
                        }`}
                      >
                        {slot}
                        {sandboxMode === 'video' && slotHasVideo && (
                          <span
                            aria-hidden="true"
                            className="absolute top-1 right-1 h-1.5 w-1.5 rounded-full bg-emerald-400"
                          />
                        )}
                      </button>
                    )
                  })}
                </div>
              </div>
            </div>
          </section>

          {/* 2. 8-Direction x N-Frame Sequence Matrix (Post-Processed Sprites — below-the-fold deferred) */}
          <section
            ref={matrixSectionRef}
            className="pf-deferred-matrix space-y-3 rounded-xl border border-slate-800/90 bg-[#111622] p-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-semibold text-white">
                  8 方向 × {frameCount} 帧序列
                </h2>
                <span className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] font-medium text-emerald-300 tabular-nums">
                  {rawActionFrameSize
                    ? `AI 原帧 ${rawActionFrameSize.width}×${rawActionFrameSize.height}px → `
                    : ''}
                  本地后期 {effectiveActionFrameSize}×{effectiveActionFrameSize}px · $0
                </span>
                <span className="text-xs text-slate-400">
                  点缩略图切朝向，点单帧修补；调分辨率/抠图请用右侧「后期精修 ($0)」
                </span>
              </div>
              <button
                type="button"
                onClick={() => setMatrixPlaying((p) => !p)}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1 text-xs text-slate-300 transition-colors duration-150 hover:border-slate-700 hover:text-white"
              >
                {matrixPlaying ? (
                  <Pause className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <Play className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>{matrixPlaying ? '暂停动图' : '播放动图'}</span>
              </button>
            </div>

            <div className="studio-scroll space-y-1.5 overflow-x-auto pb-1">
              {matrixVisibleRows === 0 ? (
                <div
                  aria-hidden="true"
                  className="flex min-h-[600px] items-center justify-center rounded-lg border border-slate-800/70 bg-[#0D111A] text-xs text-slate-500"
                >
                  正在载入 8 方向帧序列…
                </div>
              ) : (
                DIRECTIONS_8.slice(0, matrixVisibleRows).map((dir) => {
                const rowFrames = framesByDir[dir] || []
                const rowCanvases = frameCanvases[dir] || []
                const mirroredFrom =
                  config.directionMode === 'mirror_5' ? MIRROR_SOURCE[dir] : undefined
                const isRunning = dirProgress[dir]?.status === 'running'
                const hasCachedVideo = Boolean(cachedVideos[dir]?.videoUrl)
                const isFocused = currentDir === dir
                const isRowAnimated = activeAnimatedSet.has(dir)

                return (
                  <div
                    key={dir}
                    className={`pf-deferred-matrix-row flex min-w-[560px] items-center gap-2.5 rounded-lg border p-2 transition-colors duration-150 ${
                      isFocused
                        ? 'border-cyan-400/50 bg-cyan-950/15'
                        : 'border-slate-800/80 bg-[#0D111A] hover:border-slate-700'
                    }`}
                  >
                    {/* Animated Preview + Row Actions */}
                    <div className="flex w-52 shrink-0 items-center gap-2">
                      <button
                        type="button"
                        onClick={() => focusSandboxDirection(dir)}
                        aria-label={`在上方预览 ${dir}（${DIRECTION_LABELS_ZH[dir].split(' ')[0]}）方向`}
                        title={`在上方舞台观察 ${dir} 方向`}
                        className={`flex h-13 w-13 shrink-0 cursor-pointer items-center justify-center rounded-md border transition-colors duration-150 pixel-checker-sm ${
                          isFocused
                            ? 'border-cyan-400 ring-1 ring-cyan-400/35'
                            : 'border-slate-700/80 hover:border-cyan-500/50'
                        }`}
                      >
                        <AnimatedRowThumb
                          canvases={rowCanvases}
                          playing={matrixPlaying && isRowAnimated}
                          subscribeTick={subscribeMatrixTick}
                          size={48}
                          smooth={isHdSmooth}
                        />
                      </button>

                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] font-bold text-cyan-300">
                            {dir}
                          </span>
                          <span className="truncate text-xs font-medium text-slate-200">
                            {DIRECTION_LABELS_ZH[dir].split(' ')[0]}
                          </span>
                          {!isRowAnimated && (
                            <span className="shrink-0 rounded border border-slate-700/80 bg-slate-800/80 px-1 py-0.5 text-[9px] leading-none text-slate-400">
                              静态占位
                            </span>
                          )}
                        </div>

                        {mirroredFrom ? (
                          <span className="mt-1 inline-flex items-center gap-1 text-[11px] text-slate-400">
                            <FlipHorizontal2 className="h-3 w-3" aria-hidden="true" />
                            <span>镜像 {mirroredFrom}</span>
                          </span>
                        ) : (
                          <div className="mt-1 flex flex-wrap items-center gap-1">
                            {!demoMode && (
                              <button
                                type="button"
                                disabled={busy || isRunning}
                                onClick={() => void onGenerateDirections([dir])}
                                title={`调用 ${engineKindLabel} 单独重新生成 ${dir} 方向（预估 ${perDirCostLabel}）`}
                                className="inline-flex cursor-pointer items-center gap-0.5 rounded border border-slate-700/80 bg-[#111622] px-1.5 py-0.5 text-[10px] text-slate-300 transition-colors duration-150 hover:border-cyan-400/50 hover:text-cyan-200 disabled:cursor-not-allowed disabled:opacity-40"
                              >
                                {isRunning ? (
                                  <Loader2 className="h-2.5 w-2.5 animate-spin" aria-hidden="true" />
                                ) : (
                                  <RefreshCw className="h-2.5 w-2.5" aria-hidden="true" />
                                )}
                                <span className="tabular-nums">
                                  {isRunning ? '生成中…' : `重刷 ${perDirCostLabel}`}
                                </span>
                              </button>
                            )}
                            {!demoMode &&
                              (actionDirHistoryByDir[dir]?.length || 0) > 0 &&
                              onRestoreHistoryVersion && (
                                <VersionPickerPopover
                                  entries={actionDirHistoryByDir[dir]!}
                                  activeVersionId={activeActionDirVersionIds[dir]}
                                  triggerLabel="历史"
                                  panelTitle={`「${actionLabelShort} · ${dir}」版本库`}
                                  compact
                                  alignStart
                                  disabled={busy || isRunning}
                                  onSelectVersion={onRestoreHistoryVersion}
                                  onToggleStar={onToggleHistoryStar}
                                  onDeleteVersion={onDeleteHistoryVersion}
                                />
                              )}

                            {hasCachedVideo ? (
                              <>
                                <button
                                  type="button"
                                  onClick={() => openVideoViewer(dir, 'ai')}
                                  className="inline-flex cursor-pointer items-center gap-0.5 rounded border border-cyan-500/40 bg-cyan-500/12 px-1.5 py-0.5 text-[10px] font-medium text-cyan-200 transition-colors duration-150 hover:bg-cyan-500/20"
                                  title={`在上方播放 ${dir} 方向 AI 原视频`}
                                >
                                  <Film className="h-2.5 w-2.5" aria-hidden="true" />
                                  <span>原视频</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setTrimmingDir(dir)}
                                  className="inline-flex cursor-pointer items-center gap-0.5 rounded border border-emerald-500/35 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-medium text-emerald-200 transition-colors duration-150 hover:bg-emerald-500/20"
                                  title="本地免费 ($0) 从已缓存 AI 原视频重新截取循环区间，不重新生视频"
                                >
                                  <Scissors className="h-2.5 w-2.5" aria-hidden="true" />
                                  <span>重抽 $0</span>
                                </button>
                              </>
                            ) : (
                              <button
                                type="button"
                                onClick={() => triggerVideoImport(dir)}
                                className="inline-flex cursor-pointer items-center gap-0.5 rounded border border-slate-800 bg-[#111622] px-1.5 py-0.5 text-[10px] text-slate-400 transition-colors duration-150 hover:border-slate-600 hover:text-slate-200"
                                title={`为 ${dir} 方向导入本地 MP4 抽帧`}
                              >
                                <Upload className="h-2.5 w-2.5" aria-hidden="true" />
                                <span>导入 MP4</span>
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Individual Frame Tiles */}
                    <div
                      className="grid flex-1 gap-1"
                      style={{
                        gridTemplateColumns: `repeat(${frameCount}, minmax(${frameCount >= 8 ? 44 : 56}px, 1fr))`,
                      }}
                    >
                      {Array.from({ length: frameCount }).map((_, fIdx) => {
                        const frameBuf = rowFrames[fIdx] ?? null
                        const off = offsets[dir]?.[fIdx]
                        const hasOffset = Boolean(off && (off.dx !== 0 || off.dy !== 0))

                        return (
                          <button
                            key={fIdx}
                            type="button"
                            aria-label={`修补 ${dir} 第 ${fIdx + 1} 帧`}
                            onClick={() => setEditingTarget({ dir, frameIdx: fIdx })}
                            className="group relative flex cursor-pointer flex-col items-center justify-center rounded-md border border-slate-800/90 p-1 transition-colors duration-150 hover:border-cyan-400/60 pixel-checker-sm"
                            title={`点击进入像素修补：${dir} 第 ${fIdx + 1} 帧`}
                          >
                            <PixelCanvas
                              buffer={frameBuf}
                              displaySize={frameCount >= 8 ? 42 : 50}
                              smooth={isHdSmooth}
                            />
                            <span className="mt-0.5 font-mono text-[10px] text-slate-400 tabular-nums">
                              F{fIdx + 1}
                              {hasOffset ? '*' : ''}
                            </span>
                            <span
                              aria-hidden="true"
                              className="pointer-events-none absolute top-0.5 right-0.5 rounded bg-slate-950/85 p-0.5 text-cyan-300 opacity-0 transition-opacity duration-150 group-hover:opacity-100"
                            >
                              <Pencil className="h-2.5 w-2.5" />
                            </span>
                          </button>
                        )
                      })}
                    </div>
                  </div>
                )
              }))}
            </div>
          </section>
        </div>

        {/* RIGHT COLUMN: Sticky Export & Pixel Engine Inspector */}
        <StudioInspectorPanel
          characterName={characterName}
          bible={bible}
          activeAction={activeAction}
          activeMotionMeta={activeMotionMeta}
          isActiveLooping={isActiveLooping}
          extraExportActions={extraExportActions}
          onResolveExtraExportActions={onResolveExtraExportActions}
          framesByDir={framesByDir}
          masterSheet={masterSheet}
          palette={palette}
          frameCount={frameCount}
          frameSize={effectiveActionFrameSize}
          fps={fps}
          processConfig={processConfig}
          onProcessConfigChange={onProcessConfigChange}
          capabilities={capabilities}
          onOpenStyleLab={onOpenStyleLab}
          syncExportConfig={syncExportConfig}
          onSaveSyncExportConfig={onSaveSyncExportConfig}
          onSyncExportToDisk={onSyncExportToDisk}
          lastSyncResult={lastSyncResult}
        />
      </div>

      {/* Per-Frame Pixel Brush & Offset Editor Modal (lazy-loaded on demand) */}
      {editingTarget && activeBuffer && (
        <Suspense fallback={null}>
          <PixelFrameEditorModal
            open={Boolean(editingTarget)}
            direction={editingTarget.dir}
            frameIndex={editingTarget.frameIdx}
            buffer={activeBuffer}
            offset={activeOffset}
            palette={palette}
            onClose={() => setEditingTarget(null)}
            onApply={(newBuf, newOffset) => {
              onApplyFrameEdit(editingTarget.dir, editingTarget.frameIdx, newBuf, newOffset)
              setEditingTarget(null)
            }}
            onReset={() => {
              onResetFrameEdit(editingTarget.dir, editingTarget.frameIdx)
              setEditingTarget(null)
            }}
          />
        </Suspense>
      )}

      {/* Zero-Cost Video Timeline Cycle Trimmer Modal (lazy-loaded on demand) */}
      {trimmingDir && activeTrimVideo && (
        <Suspense fallback={null}>
          <VideoCycleTrimmerModal
            open={Boolean(trimmingDir)}
            direction={trimmingDir}
            actionLabel={actionLabelShort}
            amplitudeTier={activeAmplitudeTier}
            fixedTargetBodyPx={effectiveBodyPx}
            videoUrl={activeTrimVideo.videoUrl}
            initialFrameCount={config.walkFrameCount}
            initialStartNorm={activeTrimVideo.startNorm}
            initialPeriodNorm={activeTrimVideo.periodNorm}
            chromaHex={chromaHex}
            processConfig={
              activeCanvasScaleMult > 1
                ? { ...processConfig, targetSize: effectiveActionFrameSize }
                : processConfig
            }
            fps={fps}
            onClose={() => setTrimmingDir(null)}
            onApply={onApplyVideoTrim}
          />
        </Suspense>
      )}

      {/* 3D Motion Library & Custom .glb/.bvh Upload Modal (lazy-loaded on demand) */}
      {motionLibraryOpen && (
        <Suspense fallback={null}>
          <MotionLibraryModal
            open={motionLibraryOpen}
            onClose={() => setMotionLibraryOpen(false)}
            motions={motionCatalog}
            pinnedActions={pinnedActions}
            activeAction={activeAction}
            perspective={config.perspective}
            renderStyle={motionRenderStyle}
            onRenderStyleChange={(st) => onConfigChange({ ...config, motionRenderStyle: st })}
            onSelectMotion={(motion) => onPinMotion(motion)}
            onMotionsChanged={onMotionsChanged}
          />
        </Suspense>
      )}
    </div>
  )
}
