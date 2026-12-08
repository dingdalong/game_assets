import { memo, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Code2,
  Compass,
  Download,
  FileImage,
  Film,
  FlipHorizontal2,
  FolderSync,
  Gamepad2,
  Keyboard,
  Loader2,
  Pause,
  Pencil,
  Play,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Scissors,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Upload,
  X,
  Zap,
} from 'lucide-react'
import {
  ACTION_LABELS_ZH,
  CANONICAL_5,
  DIRECTIONS_8,
  DIRECTION_LABELS_ZH,
  DIRECTION_MODE_LABELS_ZH,
  MIRROR_SOURCE,
  MOTION_LOOP_LABELS_ZH,
  MOTION_RENDER_STYLE_LABELS_ZH,
  SOURCE_RENDER_LABELS_ZH,
  VERTICAL_ALIGN_LABELS_ZH,
  type ActionType,
  type CharacterBible,
  type CharacterConfig,
  type ChromaKeyColor,
  type Direction8,
  type FrameOffset,
  type MotionClipMeta,
  type MotionRenderStyle,
  type PixelProcessConfig,
  type QAFrameReport,
  type SpriteSize,
  type SyncExportConfig,
  type SyncExportPreset,
  type SyncExportResult,
  type VerticalAlignMode,
  type WalkFrameCount,
} from '@shared/types'
import type { SkeletonClip } from '@shared/skeletonCore'
import { getOpaqueBBox, type PixelBuffer } from '@/lib/pixelCore'
import { pixelBufferToCanvas } from '@/lib/pixelEngine'
import {
  buildAtlasJson,
  buildGodot4SpriteFramesTres,
  encodeAnimatedGifBlob,
  exportFullAssetBundleZip,
  pixelBufferToPngBlob,
  slugifyName,
  triggerDownloadBlob,
  type ExportActionPayload,
} from '@/lib/exporters'
import { PixelCanvas } from './PixelCanvas'
import { PixelFrameEditorModal } from './PixelFrameEditorModal'
import { VideoCycleTrimmerModal } from './VideoCycleTrimmerModal'
import { MotionLibraryModal } from './MotionLibraryModal'
import { loadCachedSkeletonClip, Puppet3DCanvas } from './Puppet3DCanvas'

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

interface AnimationStudioStageProps {
  config: CharacterConfig
  onConfigChange: (next: CharacterConfig) => void
  onJumpToTurnaround: () => void
  motionCatalog: MotionClipMeta[]
  pinnedActions: ActionType[]
  onPinMotion: (motion: MotionClipMeta) => void
  onUnpinAction: (action: ActionType) => void
  onMotionsChanged: () => Promise<void>
  activeAction: ActionType
  activeActionHasFrames: boolean
  onActionChange: (action: ActionType) => void
  actionReadyCounts: Record<string, number>
  hasRunFrames: boolean
  runFramesByDir?: Record<Direction8, PixelBuffer[]>
  runFps?: number
  extraExportActions?: ExportActionPayload[]
  characterName: string
  bible: CharacterBible | null
  chromaHex: ChromaKeyColor
  framesByDir: Record<Direction8, PixelBuffer[]>
  masterSheet: PixelBuffer
  palette: string[]
  processConfig: PixelProcessConfig
  onProcessConfigChange: (next: PixelProcessConfig) => void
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
    frameCount: WalkFrameCount,
    windowMeta: { startNorm: number; periodNorm: number }
  ) => void
  syncExportConfig: SyncExportConfig
  onSaveSyncExportConfig: (next: SyncExportConfig) => Promise<void>
  onSyncExportToDisk: (override?: SyncExportConfig) => Promise<SyncExportResult | null>
  lastSyncResult?: SyncExportResult | null
}

type ArenaTheme = 'meadow' | 'dungeon' | 'checker' | 'darkgrid'
type SandboxMode = 'treadmill' | 'free' | 'live3d' | 'video'
type VideoViewMode = 'ai' | 'template' | 'compare'
type InspectorTab = 'export' | 'pixel'

const VECTOR_TO_DIR = (dx: number, dy: number): Direction8 | null => {
  if (dx === 0 && dy === 0) return null
  if (dx === 0 && dy > 0) return 'S'
  if (dx < 0 && dy > 0) return 'SW'
  if (dx < 0 && dy === 0) return 'W'
  if (dx < 0 && dy < 0) return 'NW'
  if (dx === 0 && dy < 0) return 'N'
  if (dx > 0 && dy < 0) return 'NE'
  if (dx > 0 && dy === 0) return 'E'
  return 'SE'
}

const DIR_TO_VEC: Record<Direction8, { dx: number; dy: number }> = {
  S: { dx: 0, dy: 1 },
  SW: { dx: -1, dy: 1 },
  W: { dx: -1, dy: 0 },
  NW: { dx: -1, dy: -1 },
  N: { dx: 0, dy: -1 },
  NE: { dx: 1, dy: -1 },
  E: { dx: 1, dy: 0 },
  SE: { dx: 1, dy: 1 },
}

const PAD_LAYOUT: (Direction8 | 'STOP')[] = ['NW', 'N', 'NE', 'W', 'STOP', 'E', 'SW', 'S', 'SE']

/**
 * Lightweight zero-React-re-render animated thumbnail canvas for each row in the 8-direction matrix.
 * Draws directly from already-rasterized offscreen HTMLCanvasElement frames on a clean timer.
 */
const AnimatedRowThumb = memo(function AnimatedRowThumb({
  canvases,
  playing,
  fps,
  size = 50,
}: {
  canvases: HTMLCanvasElement[]
  playing: boolean
  fps: number
  size?: number
}) {
  const ref = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ctx = el.getContext('2d')
    if (!ctx) return

    let idx = 0
    const draw = () => {
      ctx.clearRect(0, 0, size, size)
      const src = canvases[idx % Math.max(1, canvases.length)]
      if (!src || src.width === 0 || src.height === 0) return
      ctx.imageSmoothingEnabled = false
      const s = Math.min(size / src.width, size / src.height)
      const dw = Math.floor(src.width * s)
      const dh = Math.floor(src.height * s)
      ctx.drawImage(src, Math.floor((size - dw) / 2), Math.floor((size - dh) / 2), dw, dh)
    }

    draw()
    if (!playing || canvases.length <= 1) return

    const ms = Math.max(50, Math.round(1000 / Math.max(1, fps)))
    const timer = window.setInterval(() => {
      idx = (idx + 1) % canvases.length
      draw()
    }, ms)
    return () => window.clearInterval(timer)
  }, [canvases, playing, fps, size])

  return (
    <canvas
      ref={ref}
      width={size}
      height={size}
      className="pixel-crisp block"
      style={{ width: size, height: size }}
    />
  )
})

/**
 * 720p template MP4 player with zero-flicker cache hits (<120ms) and an honest elapsed-seconds
 * stopwatch + smooth progress bar whenever a new (motion, direction, perspective, style) MP4 is
 * being rendered on-demand for the first time (~2-3s, permanently cached afterwards).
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
        className={`pointer-events-none absolute z-10 rounded bg-slate-950/85 font-mono font-semibold text-amber-300 ${
          compact ? 'top-2 left-2 px-2 py-0.5 text-[10px]' : 'top-2.5 left-2.5 px-2.5 py-1 text-[11px]'
        }`}
      >
        {badge}
      </span>
      <video
        key={src}
        src={src}
        controls
        loop
        autoPlay
        muted
        playsInline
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
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-2.5 bg-slate-950/80 px-5 text-center backdrop-blur-[2px]">
          <div className="flex items-center gap-2 text-xs font-semibold text-amber-200">
            <Loader2 className="h-4 w-4 animate-spin text-amber-300" />
            <span>
              首次渲染 720p {isOpenPose ? 'OpenPose 骨架' : '真 3D 素模'}视频...
            </span>
          </div>
          <div className="w-full max-w-[240px] space-y-1">
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
              <div
                className="h-full rounded-full bg-gradient-to-r from-amber-400 to-cyan-400 transition-all duration-150"
                style={{ width: `${Math.max(12, progressPct)}%` }}
              />
            </div>
            <div className="flex items-center justify-between font-mono text-[10px] text-slate-300">
              <span>已耗时 {elapsedSec.toFixed(1)}s</span>
              <span className="text-slate-400">预计 ~2-4s</span>
            </div>
          </div>
          <p className="text-[10px] text-slate-400">
            完成后自动永久缓存到本地，下次点开秒播
          </p>
        </div>
      )}
      {failed && (
        <div className="absolute inset-0 z-20 flex items-center justify-center bg-slate-950/85 p-4 text-center text-xs text-rose-200">
          参考视频加载失败，请稍后重试或切换其他动作方向。
        </div>
      )}
    </div>
  )
}

export function AnimationStudioStage({
  config,
  onConfigChange,
  onJumpToTurnaround,
  motionCatalog,
  pinnedActions,
  onPinMotion,
  onUnpinAction,
  onMotionsChanged,
  activeAction,
  activeActionHasFrames,
  onActionChange,
  actionReadyCounts,
  hasRunFrames,
  runFramesByDir,
  runFps = 14,
  extraExportActions = [],
  characterName,
  bible,
  chromaHex,
  framesByDir,
  masterSheet,
  palette,
  processConfig,
  onProcessConfigChange,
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
  onRunQA,
  onApplyFrameEdit,
  onResetFrameEdit,
  onImportVideoForDirection,
  onApplyVideoTrim,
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
  const activeLoopMode = activeMotionMeta?.loopMode ?? (activeAction === 'death' ? 'oneshot_hold' : 'loop')
  const isActiveLooping = activeLoopMode === 'loop'
  const isOmniEngine =
    config.walkFrameCount === 8 || config.walkEngine === 'video_omni' || activeAction !== 'walk'
  const canonicalDirs: Direction8[] =
    config.directionMode === 'mirror_5' ? [...CANONICAL_5] : [...DIRECTIONS_8]
  const actionLabelShort =
    activeMotionMeta?.labelZh ||
    (ACTION_LABELS_ZH[activeAction] ? ACTION_LABELS_ZH[activeAction].split(' ')[0] : activeAction)
  const actionLabelFull = activeMotionMeta
    ? `${activeMotionMeta.labelZh} (${activeMotionMeta.id})`
    : ACTION_LABELS_ZH[activeAction] || activeAction

  const perDirCostUsd = isOmniEngine
    ? (config.videoResolution || '720p') === '360p'
      ? 0.069
      : 0.21
    : config.walkFrameCount === 4
      ? 0.067
      : 0.05

  // Determine which canonical directions still need generation (or haven't been run in this session)
  const completedInSession = canonicalDirs.filter((d) => dirProgress[d]?.status === 'done')
  const remainingDirs =
    completedInSession.length > 0 && completedInSession.length < canonicalDirs.length
      ? canonicalDirs.filter((d) => dirProgress[d]?.status !== 'done')
      : canonicalDirs

  const anyProgressVisible = canonicalDirs.some(
    (d) => dirProgress[d] && dirProgress[d]!.status !== 'idle'
  )

  // Sandbox state
  const [sandboxMode, setSandboxMode] = useState<SandboxMode>('treadmill')
  const [videoViewMode, setVideoViewMode] = useState<VideoViewMode>('ai')
  const [treadmillWalking, setTreadmillWalking] = useState(true)
  // Live 60fps 3D preset skeleton playback state (direct .glb/.bvh, zero MP4 encoding wait)
  const [live3dClip, setLive3dClip] = useState<SkeletonClip | null>(null)
  const [live3dLoading, setLive3dLoading] = useState(false)
  const [live3dError, setLive3dError] = useState<string | null>(null)
  const [live3dPlaying, setLive3dPlaying] = useState(true)
  const [live3dSpeed, setLive3dSpeed] = useState(1)
  const [live3dTurntable, setLive3dTurntable] = useState(false)
  const [live3dScrub, setLive3dScrub] = useState<number | null>(null)
  const [live3dTime, setLive3dTime] = useState<{ t: number; dur: number }>({ t: 0, dur: 1 })
  const [theme, setTheme] = useState<ArenaTheme>('meadow')
  const [scale, setScale] = useState<number>(() =>
    frameSize >= 96 ? 2 : frameSize >= 48 ? 3 : 4
  )
  const [showShadow, setShowShadow] = useState(true)
  const [showHitbox, setShowHitbox] = useState(false)
  const [currentDir, setCurrentDir] = useState<Direction8>('S')
  const [isMoving, setIsMoving] = useState(true)
  const [padDir, setPadDir] = useState<Direction8 | null>(null)

  // Matrix & Inspector state
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('export')
  const [matrixPlaying, setMatrixPlaying] = useState(true)
  const [gifDir, setGifDir] = useState<Direction8>('S')
  const [exporting, setExporting] = useState<string | null>(null)
  const [editingSyncDir, setEditingSyncDir] = useState(false)
  const [syncDirInput, setSyncDirInput] = useState(syncExportConfig.targetDir)
  const [syncError, setSyncError] = useState<string | null>(null)

  // Modals
  const [motionLibraryOpen, setMotionLibraryOpen] = useState(false)
  const [editingTarget, setEditingTarget] = useState<{ dir: Direction8; frameIdx: number } | null>(
    null
  )
  const [trimmingDir, setTrimmingDir] = useState<Direction8 | null>(null)
  const [pendingImportDir, setPendingImportDir] = useState<Direction8>('E')
  const videoFileRef = useRef<HTMLInputElement>(null)

  const canvasRef = useRef<HTMLCanvasElement>(null)
  const sheetPreviewRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    setScale(frameSize >= 96 ? 2 : frameSize >= 48 ? 3 : 4)
  }, [frameSize])

  // Pre-render static sandbox arena background once per theme (eliminates ~500 fillRects/frame at 60fps!)
  const arenaBgCanvas = useMemo(() => {
    const w = 640
    const h = 360
    const bg = document.createElement('canvas')
    bg.width = w
    bg.height = h
    const ctx = bg.getContext('2d')!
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
  }, [theme])

  // Pre-convert frames to offscreen canvases + measure airborne lift ratio for realistic jump shadows
  const { frameCanvases, frameLiftRatios } = useMemo(() => {
    const map = {} as Record<Direction8, HTMLCanvasElement[]>
    const lifts = {} as Record<Direction8, number[]>
    for (const dir of DIRECTIONS_8) {
      const bufs = framesByDir[dir] || []
      map[dir] = bufs.map((b) => pixelBufferToCanvas(b))
      lifts[dir] = bufs.map((b) => {
        const bbox = getOpaqueBBox(b)
        if (!bbox) return 0
        const floorY = Math.max(1, b.height - 1 - processConfig.footMarginPx)
        return Math.max(0, Math.min(1, (floorY - bbox.maxY) / Math.max(1, b.height * 0.45)))
      })
    }
    return { frameCanvases: map, frameLiftRatios: lifts }
  }, [framesByDir, processConfig.footMarginPx])

  const runFrameCanvases = useMemo(() => {
    if (!runFramesByDir) return null
    const map = {} as Record<Direction8, HTMLCanvasElement[]>
    for (const dir of DIRECTIONS_8) {
      map[dir] = (runFramesByDir[dir] || []).map((b) => pixelBufferToCanvas(b))
    }
    return map
  }, [runFramesByDir])

  // Render Master Sheet preview canvas whenever tab is 'export' or sheet updates
  useEffect(() => {
    if (inspectorTab !== 'export') return
    const c = sheetPreviewRef.current
    if (!c || !masterSheet) return
    c.width = masterSheet.width
    c.height = masterSheet.height
    const ctx = c.getContext('2d')!
    ctx.clearRect(0, 0, c.width, c.height)
    ctx.putImageData(
      new ImageData(new Uint8ClampedArray(masterSheet.data), masterSheet.width, masterSheet.height),
      0,
      0
    )
  }, [masterSheet, inspectorTab])

  // Refs for 60fps Sandbox loop
  const keysRef = useRef<Set<string>>(new Set())
  const padDirRef = useRef<Direction8 | null>(null)
  const posRef = useRef({ x: 320, y: 215 })
  const dirRef = useRef<Direction8>('S')
  const animTimeRef = useRef(0)
  const sandboxModeRef = useRef<SandboxMode>(sandboxMode)
  const treadmillWalkingRef = useRef<boolean>(treadmillWalking)

  useEffect(() => {
    padDirRef.current = padDir
  }, [padDir])

  useEffect(() => {
    sandboxModeRef.current = sandboxMode
    if (sandboxMode === 'treadmill') {
      posRef.current = { x: 320, y: 215 }
    }
  }, [sandboxMode])

  useEffect(() => {
    treadmillWalkingRef.current = treadmillWalking
  }, [treadmillWalking])

  const focusSandboxDirection = (dir: Direction8) => {
    dirRef.current = dir
    setCurrentDir(dir)
    if (sandboxModeRef.current === 'treadmill') {
      setTreadmillWalking(true)
    }
  }

  // Video viewer derived state (maps mirrored directions back to their canonical video source)
  const motionRenderStyle: MotionRenderStyle = config.motionRenderStyle || 'clay_mannequin'
  const effectiveVideoDir: Direction8 =
    config.directionMode === 'mirror_5' && MIRROR_SOURCE[currentDir]
      ? MIRROR_SOURCE[currentDir]!
      : currentDir
  const isMirroredVideoDir = effectiveVideoDir !== currentDir
  const activeCachedVideo = cachedVideos[effectiveVideoDir]
  const cachedVideoDirs = canonicalDirs.filter((d) => Boolean(cachedVideos[d]?.videoUrl))
  const templateVideoUrl = `/api/motions/${encodeURIComponent(activeAction)}/template-video?direction=${effectiveVideoDir}&perspective=${config.perspective}&style=${motionRenderStyle}&yaw=${activeMotionMeta?.yawOffsetDeg ?? 0}&v=4`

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
      const target = e.target as HTMLElement | null
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return
      const key = e.key.toLowerCase()
      if (
        ['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'shift'].includes(
          key
        )
      ) {
        if (key.startsWith('arrow')) e.preventDefault()
        keysRef.current.add(key)
        // Pressing WASD automatically lets the user roam freely if they were in treadmill mode
        if (sandboxModeRef.current === 'treadmill' && key !== 'shift') {
          setSandboxMode('free')
        }
      }
    }
    const onKeyUp = (e: KeyboardEvent) => {
      keysRef.current.delete(e.key.toLowerCase())
    }
    const onBlur = () => keysRef.current.clear()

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
    if (sandboxMode === 'video' || sandboxMode === 'live3d') return
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    let rafId = 0
    let lastTs = performance.now()
    let lastMovingState = true
    let lastDirState: Direction8 = dirRef.current

    const loop = (ts: number) => {
      const dt = Math.min(0.05, (ts - lastTs) / 1000)
      lastTs = ts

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

      const nextDir = VECTOR_TO_DIR(dx, dy)
      if (nextDir) dirRef.current = nextDir

      let moving = false
      let sprinting = activeAction === 'run'
      if (sandboxModeRef.current === 'treadmill') {
        moving = treadmillWalkingRef.current
        posRef.current.x = canvas.width / 2
        posRef.current.y = Math.round(canvas.height * 0.64)
        if (moving) {
          animTimeRef.current += dt * fps
        } else {
          animTimeRef.current = 1
        }
      } else {
        moving = dx !== 0 || dy !== 0
        const shiftHeld = k.has('shift')
        sprinting = activeAction === 'run' || (shiftHeld && Boolean(runFrameCanvases))
        const speed = (shiftHeld || activeAction === 'run' ? 215 : 125) * dt
        if (moving) {
          const len = Math.hypot(dx, dy) || 1
          posRef.current.x += (dx / len) * speed
          posRef.current.y += (dy / len) * speed
          const activeRate = sprinting
            ? runFrameCanvases && activeAction !== 'run'
              ? runFps
              : fps
            : shiftHeld
              ? fps * 1.45
              : fps
          animTimeRef.current += dt * activeRate
        } else {
          animTimeRef.current = 1
        }
        const pad = Math.round((frameSize * scale) / 2)
        posRef.current.x = Math.max(pad, Math.min(canvas.width - pad, posRef.current.x))
        posRef.current.y = Math.max(pad + 12, Math.min(canvas.height - 18, posRef.current.y))
      }

      if (moving !== lastMovingState) {
        lastMovingState = moving
        setIsMoving(moving)
      }
      if (dirRef.current !== lastDirState) {
        lastDirState = dirRef.current
        setCurrentDir(dirRef.current)
      }

      ctx.drawImage(arenaBgCanvas, 0, 0)

      const activePool =
        sandboxModeRef.current === 'free' && sprinting && runFrameCanvases
          ? runFrameCanvases
          : frameCanvases
      const dirFrames = activePool[dirRef.current] || []
      const frameLen = Math.max(1, dirFrames.length)
      let frameIdx = Math.min(1, frameLen - 1)
      if (moving) {
        if (sandboxModeRef.current === 'treadmill' && !isActiveLooping) {
          // One-shot actions pause briefly at the end frame (especially crisp for death/attack) before replaying
          const holdExtra = activeLoopMode === 'oneshot_hold' ? 6 : 3
          const rawStep = Math.floor(animTimeRef.current) % (frameLen + holdExtra)
          frameIdx = Math.min(frameLen - 1, rawStep)
        } else {
          frameIdx = Math.floor(animTimeRef.current) % frameLen
        }
      }
      const sprite = dirFrames[frameIdx]

      const drawW = frameSize * scale
      const drawH = frameSize * scale
      const drawX = Math.round(posRef.current.x - drawW / 2)
      const drawY = Math.round(posRef.current.y - drawH + 4 * scale)

      if (showShadow) {
        const liftNorm =
          activePool === frameCanvases ? (frameLiftRatios[dirRef.current]?.[frameIdx] ?? 0) : 0
        const shScale = Math.max(0.45, 1 - liftNorm * 0.5)
        const shAlpha = Math.max(0.14, 0.36 - liftNorm * 0.2)
        ctx.fillStyle = `rgba(0, 0, 0, ${shAlpha.toFixed(3)})`
        ctx.beginPath()
        ctx.ellipse(
          posRef.current.x,
          posRef.current.y - 2,
          drawW * 0.27 * shScale,
          drawH * 0.09 * shScale,
          0,
          0,
          Math.PI * 2
        )
        ctx.fill()
      }

      if (sprite) {
        ctx.imageSmoothingEnabled = false
        ctx.drawImage(sprite, drawX, drawY, drawW, drawH)
      }

      if (showHitbox) {
        ctx.strokeStyle = '#22D3EE'
        ctx.lineWidth = 1.5
        ctx.strokeRect(drawX + 0.5, drawY + 0.5, drawW - 1, drawH - 1)
        ctx.fillStyle = '#F59E0B'
        ctx.fillRect(posRef.current.x - 2, posRef.current.y - 2, 4, 4)
      }

      // Crisp HUD overlay
      const modeText =
        sandboxModeRef.current === 'treadmill'
          ? activeAction === 'run'
            ? '原地跑'
            : activeAction === 'walk'
              ? '原地走'
              : `原地${actionLabelShort}`
          : sprinting
            ? '冲刺跑'
            : '自由走'
      ctx.fillStyle = 'rgba(11, 14, 20, 0.74)'
      ctx.fillRect(10, 10, 232, 28)
      ctx.fillStyle = sprinting ? '#F59E0B' : '#22D3EE'
      ctx.font = '600 12px "JetBrains Mono", monospace'
      ctx.fillText(
        `DIR:${dirRef.current.padEnd(2, ' ')}  ${modeText}  F${frameIdx + 1}/${frameCount}`,
        18,
        28
      )

      rafId = requestAnimationFrame(loop)
    }

    rafId = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(rafId)
  }, [
    sandboxMode,
    frameCanvases,
    frameLiftRatios,
    runFrameCanvases,
    activeAction,
    activeLoopMode,
    isActiveLooping,
    actionLabelShort,
    runFps,
    frameSize,
    frameCount,
    fps,
    scale,
    arenaBgCanvas,
    showShadow,
    showHitbox,
  ])

  // Exporters
  const slug = slugifyName(characterName)

  const handleExportPng = async () => {
    setExporting('png')
    try {
      const blob = await pixelBufferToPngBlob(masterSheet)
      triggerDownloadBlob(blob, `${slug}_${activeAction}_8dir_${frameSize}px.png`)
    } finally {
      setExporting(null)
    }
  }

  const handleExportJson = () => {
    const atlas = buildAtlasJson({
      characterName,
      sheetFilename: `${slug}_${activeAction}_8dir_${frameSize}px.png`,
      frameSize,
      frameCount,
      fps,
      actionType: activeAction,
    })
    triggerDownloadBlob(
      new Blob([JSON.stringify(atlas, null, 2)], { type: 'application/json' }),
      `${slug}_${activeAction}_atlas.json`
    )
  }

  const handleExportGodot = () => {
    const tres = buildGodot4SpriteFramesTres({
      sheetFilename: `${slug}_${activeAction}_8dir_${frameSize}px.png`,
      frameSize,
      frameCount,
      fps,
      actionType: activeAction,
      loop: isActiveLooping,
      extraActions: extraExportActions.map((a) => ({
        actionType: a.actionType,
        sheetFilename: `${slug}_${a.actionType}_8dir_${frameSize}px.png`,
        frameSize,
        frameCount: a.frameCount,
        fps: a.fps,
        loop: a.loop,
      })),
    })
    triggerDownloadBlob(
      new Blob([tres], { type: 'text/plain;charset=utf-8' }),
      `${slug}_godot4.tres`
    )
  }

  const handleExportGif = () => {
    setExporting('gif')
    try {
      const blob = encodeAnimatedGifBlob(framesByDir[gifDir] || [], fps, 4)
      triggerDownloadBlob(blob, `${slug}_${activeAction}_${gifDir.toLowerCase()}.gif`)
    } finally {
      setExporting(null)
    }
  }

  const handleExportZip = async () => {
    setExporting('zip')
    try {
      const blob = await exportFullAssetBundleZip({
        characterName,
        bible,
        masterSheet,
        framesByDir,
        frameSize,
        frameCount,
        fps,
        actionType: activeAction,
        loop: isActiveLooping,
        extraActions: extraExportActions,
      })
      triggerDownloadBlob(blob, `${slug}_8dir_bundle.zip`)
    } finally {
      setExporting(null)
    }
  }

  const handleSyncExport = async () => {
    setSyncError(null)
    const dir = (editingSyncDir ? syncDirInput : syncExportConfig.targetDir).trim()
    if (!dir) {
      setEditingSyncDir(true)
      setSyncDirInput(syncExportConfig.targetDir)
      return
    }
    setExporting('sync')
    try {
      const nextCfg: SyncExportConfig = { ...syncExportConfig, targetDir: dir }
      if (dir !== syncExportConfig.targetDir) {
        await onSaveSyncExportConfig(nextCfg)
      }
      setEditingSyncDir(false)
      await onSyncExportToDisk(nextCfg)
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : String(err))
    } finally {
      setExporting(null)
    }
  }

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

  return (
    <div className="space-y-5">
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

      {/* Top Generation & Cost-Safe Action Bar */}
      <div className="space-y-3 rounded-2xl border border-slate-800/90 bg-[#111622] p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <Gamepad2 className="h-5 w-5 text-cyan-400" />
              <h2 className="text-sm font-semibold text-white">3. 动画工坊 · 实机试玩与导出</h2>
              <button
                type="button"
                onClick={onJumpToTurnaround}
                title="方位策略在第 2 步「8向锚点」设置，点击可跳转修改"
                className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-700/80 bg-[#0B0E14] px-2 py-0.5 font-mono text-[10px] font-medium text-slate-300 transition hover:border-cyan-400/50 hover:text-cyan-200"
              >
                <span>{DIRECTION_MODE_LABELS_ZH[config.directionMode]}</span>
                <span className="text-slate-500">· 改方位</span>
              </button>
              {config.sourceRenderMode === 'hd_cel' && (
                <span className="inline-flex items-center rounded-md border border-fuchsia-400/35 bg-fuchsia-500/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-fuchsia-200">
                  {SOURCE_RENDER_LABELS_ZH.hd_cel}
                </span>
              )}
            </div>
            <p className="text-xs text-slate-400">
              {isOmniEngine
                ? `当前动作「${actionLabelFull} · ${MOTION_LOOP_LABELS_ZH[activeLoopMode]}」：基于 3D 骨骼胶囊木偶参考驱动 Gemini Omni 生成视频并自动${isActiveLooping ? ' SSM 截取单周期' : '截取完整动作弧线'}；建议先试跑侧面 E 满意再补齐全部。`
                : '复古关键帧模式：1:1 反相关键帧拼接，低成本快速出图；上方直接试走看效果，右侧同屏调参或一键导出游戏引擎包。'}
            </p>
          </div>

          {/* Dynamic Multi-Action Selector + 3D Motion Library / Upload Trigger */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex flex-wrap items-center gap-0.5 rounded-xl border border-slate-800 bg-[#0B0E14] p-1">
              {pinnedActions.map((act) => {
                const active = activeAction === act
                const meta = motionCatalog.find((m) => m.id === act)
                const label =
                  meta?.labelZh ||
                  (ACTION_LABELS_ZH[act] ? ACTION_LABELS_ZH[act].split(' ')[0] : act)
                const readyCnt = actionReadyCounts[act] || 0
                const totalCnt = canonicalDirs.length
                return (
                  <div key={act} className="inline-flex items-center">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => onActionChange(act)}
                      className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition disabled:opacity-50 ${
                        active
                          ? act === 'run'
                            ? 'bg-amber-500/20 text-amber-200 ring-1 ring-amber-400/40'
                            : act === 'walk'
                              ? 'bg-cyan-500/20 text-cyan-200 ring-1 ring-cyan-400/40'
                              : 'bg-indigo-500/20 text-indigo-200 ring-1 ring-indigo-400/40'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {act === 'run' ? (
                        <Zap className="h-3.5 w-3.5" />
                      ) : act === 'walk' ? (
                        <Play className="h-3.5 w-3.5" />
                      ) : (
                        <Film className="h-3.5 w-3.5" />
                      )}
                      <span>{label}</span>
                      <span className="rounded bg-slate-900/90 px-1.5 py-0.5 font-mono text-[9px] text-slate-300">
                        {readyCnt > 0 ? `${readyCnt}/${totalCnt}` : '待生成'}
                      </span>
                    </button>
                    {act !== 'walk' && pinnedActions.length > 2 && !busy && (
                      <button
                        type="button"
                        onClick={() => onUnpinAction(act)}
                        title={`从动作栏隐藏「${label}」（已生成帧不会丢失）`}
                        className="-ml-1 mr-0.5 cursor-pointer rounded p-0.5 text-slate-500 hover:bg-slate-800 hover:text-slate-200"
                      >
                        <X className="h-3 w-3" />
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
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-indigo-400/50 bg-indigo-500/15 px-3 py-2 text-xs font-semibold text-indigo-200 shadow-[0_0_16px_rgba(99,102,241,0.14)] transition hover:bg-indigo-500/25 disabled:opacity-50"
              title="打开 3D 骨骼动作库：支持搜索、分类筛选、8 方向实时木偶预览，或上传 .glb / .bvh"
            >
              <Search className="h-3.5 w-3.5" />
              <span>选 3D 动作预设 ({motionCatalog.length})</span>
            </button>
          </div>
        </div>

        {/* Dedicated Action & Video Generation Parameters Bar (Step 3 exclusive) */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-slate-800/80 bg-[#0B0E14]/90 px-3 py-2.5">
          {/* Active 3D Motion Preset Quick Switch & Preview */}
          {activeMotionMeta && (
            <>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] font-semibold text-slate-400">3D 动作模板</span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setMotionLibraryOpen(true)}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-indigo-400/40 bg-indigo-500/12 px-2.5 py-1 text-[11px] font-semibold text-indigo-100 transition hover:bg-indigo-500/25 disabled:opacity-50"
                  title="点击搜索、筛选并实时预览内置 22+ 套 CC0 3D 动作预设"
                >
                  <Film className="h-3 w-3 text-indigo-300" />
                  <span>{activeMotionMeta.labelZh}</span>
                  <span className="font-mono text-[10px] text-indigo-300/80">
                    {MOTION_LOOP_LABELS_ZH[activeMotionMeta.loopMode]}
                  </span>
                  <span className="text-[10px] text-cyan-300">· 搜索/更换</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setLive3dScrub(null)
                    setLive3dPlaying(true)
                    setSandboxMode('live3d')
                  }}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-cyan-400/40 bg-cyan-500/12 px-2 py-1 text-[11px] font-medium text-cyan-200 transition hover:bg-cyan-500/20"
                  title="在下方直接 60fps 实时播放此 3D 骨骼预设动作（非录屏视频，支持 8 向瞬切、360° 旋转与逐帧拖动）"
                >
                  <Compass className="h-3 w-3 text-cyan-300" />
                  <span>直播 3D 动作</span>
                </button>
              </div>
              <div className="hidden h-4 w-px bg-slate-800 sm:block" />
            </>
          )}
          {/* Frame Count & Engine */}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-semibold text-slate-400">步态帧数与引擎</span>
            <div className="inline-flex items-center rounded-lg border border-slate-800 bg-[#111622] p-0.5">
              {(
                [
                  { count: 8 as WalkFrameCount, label: '8帧 · Omni视频' },
                  { count: 6 as WalkFrameCount, label: '6帧 · 关键帧' },
                  { count: 4 as WalkFrameCount, label: '4帧 · 复古帧' },
                ] as const
              ).map((opt) => {
                const active = config.walkFrameCount === opt.count
                return (
                  <button
                    key={opt.count}
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      onConfigChange({
                        ...config,
                        walkFrameCount: opt.count,
                        walkEngine: opt.count === 8 ? 'video_omni' : 'keyframe_image',
                      })
                    }
                    className={`cursor-pointer rounded-md px-2 py-1 text-[11px] font-medium transition disabled:opacity-50 ${
                      active
                        ? opt.count === 8
                          ? 'bg-indigo-500/25 text-indigo-200 ring-1 ring-indigo-400/35'
                          : 'bg-amber-500/20 text-amber-200 ring-1 ring-amber-400/35'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {opt.label}
                  </button>
                )
              })}
            </div>
            {activeAction !== 'walk' && config.walkFrameCount !== 8 && (
              <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-300">
                「{actionLabelShort}」走 Omni 3D 木偶视频并抽 {frameCount} 帧
              </span>
            )}
          </div>

          {/* Omni Video Quality (only relevant when Omni video engine is active) */}
          {isOmniEngine && (
            <>
              <div className="hidden h-4 w-px bg-slate-800 sm:block" />
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] font-semibold text-slate-400">Omni 画质</span>
                <div className="inline-flex items-center rounded-lg border border-slate-800 bg-[#111622] p-0.5">
                  {(
                    [
                      { id: '720p', label: '720p 高清', sub: '~$0.21' },
                      { id: '360p', label: '360p 省流', sub: '~$0.07' },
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
                        className={`cursor-pointer rounded-md px-2 py-1 text-[11px] font-medium transition disabled:opacity-50 ${
                          active
                            ? 'bg-indigo-500/25 text-indigo-200 ring-1 ring-indigo-400/35'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {opt.label}{' '}
                        <span className="font-mono text-[9px] opacity-75">{opt.sub}</span>
                      </button>
                    )
                  })}
                </div>
              </div>

              <div className="hidden h-4 w-px bg-slate-800 sm:block" />

              {/* Zero-cost Omni Constraints: Multi-view Identity Ref + Motion Template */}
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] font-semibold text-slate-400">视频辅助 ($0)</span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    onConfigChange({
                      ...config,
                      useMultiViewVideoRef: !(config.useMultiViewVideoRef ?? true),
                    })
                  }
                  title="生成动作视频时自动附加 S/E/N 三视图定妆锚点锁人设，减少细节漂移（$0 额外费用）"
                  className={`inline-flex cursor-pointer items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-semibold transition disabled:opacity-50 ${
                    (config.useMultiViewVideoRef ?? true)
                      ? 'border-emerald-400/40 bg-emerald-500/15 text-emerald-200'
                      : 'border-slate-800 bg-[#111622] text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Sparkles className="h-3 w-3" />
                  <span>多图锁人设 {(config.useMultiViewVideoRef ?? true) ? '开' : '关'}</span>
                </button>

                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    onConfigChange({
                      ...config,
                      useMotionTemplate: !(config.useMotionTemplate ?? true),
                    })
                  }
                  title="开启后将自动附加内置 3 秒无特征木偶动作模板视频（$0 额外费用），统一 8 向步频与前倾冲刺姿态"
                  className={`inline-flex cursor-pointer items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-semibold transition disabled:opacity-50 ${
                    (config.useMotionTemplate ?? true)
                      ? 'border-emerald-400/40 bg-emerald-500/15 text-emerald-200'
                      : 'border-slate-800 bg-[#111622] text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Film className="h-3 w-3" />
                  <span>动作模板 {(config.useMotionTemplate ?? true) ? '开' : '关'}</span>
                </button>

                {(config.useMotionTemplate ?? true) && (
                  <div className="inline-flex items-center rounded-lg border border-slate-800 bg-[#111622] p-0.5 text-[10px]">
                    {(
                      [
                        { id: 'clay_mannequin', label: '3D 素模' },
                        { id: 'openpose', label: 'OpenPose' },
                      ] as const
                    ).map((st) => (
                      <button
                        key={st.id}
                        type="button"
                        disabled={busy}
                        onClick={() => onConfigChange({ ...config, motionRenderStyle: st.id })}
                        title={
                          st.id === 'clay_mannequin'
                            ? '行业标准 3D 素模灰人（带立体定向光照，最推荐 Gemini Omni 使用）'
                            : '行业标准 OpenPose COCO-18 黑底彩色骨架（适合 ControlNet / 外部工具对比）'
                        }
                        className={`cursor-pointer rounded px-2 py-0.5 font-semibold transition disabled:opacity-50 ${
                          motionRenderStyle === st.id
                            ? st.id === 'openpose'
                              ? 'bg-fuchsia-500/25 text-fuchsia-200 ring-1 ring-fuchsia-400/35'
                              : 'bg-cyan-500/20 text-cyan-200 ring-1 ring-cyan-400/35'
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
          )}
        </div>

        {/* Action-level Buttons Row */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/70 pt-3">
          <div className="text-[11px] text-slate-400">
            {!activeActionHasFrames ? (
              <span className="text-amber-300">
                「{actionLabelShort}」动作尚未生成（当前以站立锚点占位）：点右侧「试跑{actionLabelShort} E (~${perDirCostUsd.toFixed(2)})」即可用 CC0 3D 骨骼模板一键试看！
              </span>
            ) : extraExportActions.length > 0 ? (
              <span className="text-emerald-300">
                已就绪 {extraExportActions.length + 1} 套动作{hasRunFrames ? '（WASD 按住 Shift 可切换冲刺跑）' : ''}：导出 Godot .tres 与 .ZIP 将自动合并全部已生成动作！
              </span>
            ) : (
              <span>
                点右上角「选 3D 动作预设 ({motionCatalog.length})」可搜索并预览待机、挥砍、施法、起跳、潜行、跳舞等动作；生成后的 AI 原视频可在下方「AI 原始视频」直接回看与对比。
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Import External MP4 (Veo / Kling / Seedance / Flow) */}
            <button
              type="button"
              onClick={() => triggerVideoImport(MIRROR_SOURCE[currentDir] || currentDir)}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-slate-700 bg-[#0B0E14] px-3 py-2 text-xs font-medium text-slate-200 transition hover:border-indigo-400/50 hover:text-indigo-200"
              title="导入外部 Veo / 可灵 / 即梦 / Google Flow MP4 视频，本地 SSM 零费用抽帧"
            >
              <Upload className="h-3.5 w-3.5 text-indigo-300" />
              导入 MP4 ({MIRROR_SOURCE[currentDir] || currentDir})
            </button>

            {/* AI Vision QA */}
            <button
              type="button"
              disabled={qaBusy || busy || demoMode}
              onClick={() => void onRunQA()}
              title={
                demoMode
                  ? '切换到 Gemini 实时模式可调用 Gemini 4 自动视觉质检'
                  : '用 Gemini 4 检查 8 方位一致性与边缘质量'
              }
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs font-semibold text-amber-200 transition hover:bg-amber-500/20 disabled:cursor-not-allowed disabled:opacity-45"
            >
              {qaBusy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <ShieldCheck className="h-3.5 w-3.5" />
              )}
              AI 质检
            </button>

            {/* Try 1 Direction First (Cost-Safe Preview) */}
            <button
              type="button"
              disabled={busy || demoMode}
              onClick={() => void onGenerateDirections(['E'])}
              title={
                demoMode
                  ? '演示模式已预加载女武神，切到 Gemini 实时模式即可实跑'
                  : `先试跑东向侧面 E（约 $${perDirCostUsd.toFixed(2)}，约 35 秒），满意再生成其余方向`
              }
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-cyan-400/45 bg-cyan-500/15 px-3 py-2 text-xs font-semibold text-cyan-200 transition hover:bg-cyan-500/25 disabled:cursor-not-allowed disabled:opacity-45"
            >
              <Play className="h-3.5 w-3.5" />
              <span>试跑{actionLabelShort} E (~${perDirCostUsd.toFixed(2)})</span>
            </button>

            {/* Generate All / Remaining Canonical Directions */}
            <button
              type="button"
              disabled={busy}
              onClick={() => void onGenerateDirections(remainingDirs)}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-gradient-to-r from-cyan-400 to-sky-500 px-3.5 py-2 text-xs font-bold text-slate-950 shadow-[0_0_20px_rgba(34,211,238,0.22)] transition hover:brightness-110 disabled:opacity-50"
            >
              {busy ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>分方向并行生成中...</span>
                </>
              ) : (
                <>
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>
                    {demoMode
                      ? '重新加载当前演示'
                      : remainingDirs.length < canonicalDirs.length
                        ? `补齐其余 ${remainingDirs.length} 向${actionLabelShort} (~$${(remainingDirs.length * perDirCostUsd).toFixed(2)})`
                        : `生成全部 ${canonicalDirs.length} 向${actionLabelShort} (~$${(canonicalDirs.length * perDirCostUsd).toFixed(2)})`}
                  </span>
                </>
              )}
            </button>
          </div>
        </div>

        {/* Live Per-Direction Progress Strip */}
        {anyProgressVisible && (
          <div className="flex flex-wrap items-center gap-2 border-t border-slate-800/80 pt-3">
            <span className="text-[11px] font-semibold text-slate-400">分方向进度：</span>
            {canonicalDirs.map((dir) => {
              const info = dirProgress[dir]
              const st = info?.status || 'idle'
              return (
                <div
                  key={dir}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] ${
                    st === 'done'
                      ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200'
                      : st === 'running'
                        ? 'border-cyan-400/45 bg-cyan-500/15 text-cyan-200'
                        : st === 'error'
                          ? 'border-rose-500/45 bg-rose-500/10 text-rose-200'
                          : 'border-slate-800 bg-[#0B0E14] text-slate-400'
                  }`}
                >
                  {st === 'running' && <Loader2 className="h-3 w-3 animate-spin" />}
                  {st === 'done' && <CheckCircle2 className="h-3 w-3 text-emerald-400" />}
                  {st === 'error' && <AlertTriangle className="h-3 w-3 text-rose-400" />}
                  <span className="font-mono font-bold">{dir}</span>
                  <span className="text-[10px] opacity-85">
                    {st === 'running'
                      ? info?.label || '生成中...'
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
                      className="ml-1 cursor-pointer rounded bg-rose-500/25 px-1.5 py-0.5 text-[10px] font-semibold text-rose-100 hover:bg-rose-500/40"
                    >
                      重试
                    </button>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* Optional Gemini 4 QA Report Banner */}
      {qaReport && (
        <div className="rounded-2xl border border-amber-500/30 bg-amber-950/20 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-amber-200">
              <CheckCircle2 className="h-4 w-4 text-amber-400" />
              <span>Gemini 4 视觉质检报告</span>
            </div>
            <div className="flex items-center gap-4 font-mono text-xs">
              <span className="text-slate-300">
                综合评分 <strong className="text-cyan-300">{qaReport.overallScore}/100</strong>
              </span>
              <span className="text-slate-300">
                一致性 <strong className="text-emerald-300">{qaReport.consistencyScore}</strong>
              </span>
              <span className="text-slate-300">
                清晰度 <strong className="text-amber-300">{qaReport.silhouetteScore}</strong>
              </span>
            </div>
          </div>
          <p className="mt-2 text-xs text-slate-300">{qaReport.suggestion}</p>
          {qaReport.issues.length > 0 && (
            <div className="mt-2.5 flex flex-wrap gap-2">
              {qaReport.issues.map((item, i) => (
                <span
                  key={i}
                  className="inline-flex items-center gap-1 rounded-lg border border-amber-500/25 bg-[#0B0E14] px-2.5 py-1 text-[11px] text-amber-200"
                >
                  <AlertTriangle className="h-3 w-3 text-amber-400" />
                  <strong className="font-mono">{item.direction}</strong>: {item.message}
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Unified Split Workspace: Left (Live Sandbox + 8-Dir Matrix) | Right (Export / Pixel Engine Tabs) */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        {/* LEFT COLUMN */}
        <div className="space-y-5 xl:col-span-7">
          {/* 1. Interactive 8-Direction Live Sandbox & AI Raw Video Viewer */}
          <section className="space-y-3.5 rounded-2xl border border-slate-800/90 bg-[#111622] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              {/* Mode Toggle: Treadmill vs Free WASD vs AI Raw Video */}
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex items-center rounded-lg border border-slate-800 bg-[#0B0E14] p-0.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => {
                      setSandboxMode('treadmill')
                      setTreadmillWalking(true)
                    }}
                    className={`cursor-pointer rounded-md px-2.5 py-1 font-semibold transition ${
                      sandboxMode === 'treadmill'
                        ? 'bg-cyan-500/20 text-cyan-200'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    原地走看细节
                  </button>
                  <button
                    type="button"
                    onClick={() => setSandboxMode('free')}
                    className={`cursor-pointer rounded-md px-2.5 py-1 font-semibold transition ${
                      sandboxMode === 'free'
                        ? 'bg-cyan-500/20 text-cyan-200'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    WASD 自由跑图
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setLive3dScrub(null)
                      setSandboxMode('live3d')
                    }}
                    className={`inline-flex cursor-pointer items-center gap-1 rounded-md px-2.5 py-1 font-semibold transition ${
                      sandboxMode === 'live3d'
                        ? 'bg-emerald-500/20 text-emerald-200 ring-1 ring-emerald-400/35'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                    title="直接 60fps 实时播放 .glb/.bvh 3D 预设骨骼动作（非视频录制，0 延迟切 8 向与逐帧拖动）"
                  >
                    <Compass className="h-3 w-3" />
                    <span>3D 预设动作</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => openVideoViewer()}
                    className={`inline-flex cursor-pointer items-center gap-1 rounded-md px-2.5 py-1 font-semibold transition ${
                      sandboxMode === 'video'
                        ? 'bg-indigo-500/25 text-indigo-200 ring-1 ring-indigo-400/35'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <Film className="h-3 w-3" />
                    <span>AI 原始视频</span>
                    {cachedVideoDirs.length > 0 && (
                      <span className="rounded bg-emerald-500/20 px-1 py-0.2 font-mono text-[9px] text-emerald-300">
                        {cachedVideoDirs.length}/{canonicalDirs.length}
                      </span>
                    )}
                  </button>
                </div>

                {sandboxMode === 'treadmill' && (
                  <button
                    type="button"
                    onClick={() => setTreadmillWalking((w) => !w)}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] text-slate-200 hover:bg-slate-800"
                  >
                    {treadmillWalking ? (
                      <>
                        <Pause className="h-3 w-3 text-cyan-300" />
                        暂停
                      </>
                    ) : (
                      <>
                        <Play className="h-3 w-3 text-cyan-300" />
                        继续走
                      </>
                    )}
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {sandboxMode === 'live3d' ? (
                  <>
                    <div className="inline-flex items-center rounded-lg border border-slate-800 bg-[#0B0E14] p-0.5 text-[10px]">
                      {(
                        [
                          { id: 'clay_mannequin', label: '3D 素模' },
                          { id: 'openpose', label: 'OpenPose' },
                        ] as const
                      ).map((st) => (
                        <button
                          key={st.id}
                          type="button"
                          onClick={() => onConfigChange({ ...config, motionRenderStyle: st.id })}
                          className={`cursor-pointer rounded px-2 py-0.5 font-semibold transition ${
                            motionRenderStyle === st.id
                              ? st.id === 'openpose'
                                ? 'bg-fuchsia-500/25 text-fuchsia-200'
                                : 'bg-cyan-500/20 text-cyan-200'
                              : 'text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          {st.label}
                        </button>
                      ))}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setLive3dScrub(null)
                        setLive3dPlaying((p) => !p)
                      }}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-200 hover:bg-slate-800"
                    >
                      {live3dPlaying && live3dScrub === null ? (
                        <Pause className="h-3 w-3 text-emerald-300" />
                      ) : (
                        <Play className="h-3 w-3 text-emerald-300" />
                      )}
                      {live3dPlaying && live3dScrub === null ? '暂停' : '播放'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setLive3dTurntable((v) => !v)}
                      className={`inline-flex cursor-pointer items-center gap-1 rounded-lg border px-2 py-1 text-[11px] transition ${
                        live3dTurntable
                          ? 'border-emerald-400/50 bg-emerald-500/15 text-emerald-200'
                          : 'border-slate-700 bg-slate-900 text-slate-300 hover:text-white'
                      }`}
                    >
                      <RotateCw className="h-3 w-3" />
                      自动转 8 向
                    </button>
                  </>
                ) : sandboxMode === 'video' ? (
                  <div className="inline-flex items-center rounded-lg border border-slate-800 bg-[#0B0E14] p-0.5 text-[10px]">
                    {(
                      [
                        { id: 'ai', label: 'AI 原视频' },
                        { id: 'template', label: '录制参考 (MP4)' },
                        { id: 'compare', label: '左右对比' },
                      ] as const
                    ).map((sub) => (
                      <button
                        key={sub.id}
                        type="button"
                        onClick={() => setVideoViewMode(sub.id)}
                        className={`cursor-pointer rounded px-2 py-0.5 font-semibold transition ${
                          videoViewMode === sub.id
                            ? 'bg-indigo-500/25 text-indigo-200'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {sub.label}
                      </button>
                    ))}
                  </div>
                ) : (
                  <>
                    <span className="hidden text-[11px] text-slate-400 sm:inline">
                      按{' '}
                      <kbd className="rounded bg-slate-800 px-1 py-0.5 font-mono text-[10px] text-cyan-200">
                        WASD
                      </kbd>{' '}
                      可随时切自由跑
                    </span>
                    {sandboxMode === 'free' && (
                      <button
                        type="button"
                        onClick={() => {
                          posRef.current = { x: 320, y: 215 }
                          dirRef.current = 'S'
                          setCurrentDir('S')
                        }}
                        className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] text-slate-300 hover:bg-slate-800"
                      >
                        <RotateCcw className="h-3 w-3" />
                        复位
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>

            {/* Arena Canvas OR Live 60fps 3D Preset Player OR AI Raw / Recorded Template Video Stage */}
            {sandboxMode === 'live3d' ? (
              <div className="relative overflow-hidden rounded-xl border border-emerald-500/35 bg-[#070A10] shadow-inner">
                {live3dError ? (
                  <div className="flex aspect-video w-full items-center justify-center p-6 text-center text-xs text-rose-200">
                    {live3dError}
                  </div>
                ) : (
                  <>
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
                      width={640}
                      height={360}
                      scrubNorm={live3dScrub}
                      onTimeUpdate={(t, dur) => setLive3dTime({ t, dur })}
                      className="block h-auto w-full"
                    />
                    {live3dLoading && (
                      <div className="absolute inset-0 flex items-center justify-center bg-slate-950/50">
                        <Loader2 className="h-6 w-6 animate-spin text-emerald-400" />
                      </div>
                    )}
                  </>
                )}
              </div>
            ) : sandboxMode === 'video' ? (
              <div className="overflow-hidden rounded-xl border border-indigo-500/35 bg-[#070A10] shadow-inner">
                {videoViewMode === 'compare' ? (
                  <div className="grid grid-cols-1 gap-2 p-2 sm:grid-cols-2">
                    <div className="relative flex aspect-video items-center justify-center overflow-hidden rounded-lg border border-slate-800 bg-black">
                      <span className="pointer-events-none absolute top-2 left-2 z-10 rounded bg-slate-950/85 px-2 py-0.5 font-mono text-[10px] font-semibold text-cyan-300">
                        AI 原视频 · {effectiveVideoDir}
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
                          className="h-full w-full object-contain"
                        />
                      ) : (
                        <div className="space-y-2 p-4 text-center text-[11px] text-slate-400">
                          <p>
                            {actionLabelShort} ({effectiveVideoDir}) 尚未生成 AI 原视频
                          </p>
                          <div className="flex flex-wrap justify-center gap-1.5">
                            {!demoMode && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void onGenerateDirections([effectiveVideoDir])}
                                className="cursor-pointer rounded-lg border border-cyan-400/50 bg-cyan-500/15 px-2.5 py-1 text-[11px] font-semibold text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-45"
                              >
                                生成 {effectiveVideoDir} 向 (~${perDirCostUsd.toFixed(2)})
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => triggerVideoImport(effectiveVideoDir)}
                              className="cursor-pointer rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] text-slate-200 hover:border-indigo-400/50"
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
                    badge={`720p ${MOTION_RENDER_STYLE_LABELS_ZH[motionRenderStyle]}参考 · ${actionLabelShort} · DIR:${effectiveVideoDir} ($0)`}
                    isOpenPose={motionRenderStyle === 'openpose'}
                  />
                ) : activeCachedVideo?.videoUrl ? (
                  <div className="relative aspect-video w-full bg-black">
                    <span className="pointer-events-none absolute top-2.5 left-2.5 z-10 rounded bg-slate-950/85 px-2.5 py-1 font-mono text-[11px] font-semibold text-cyan-300">
                      AI 原始生成视频 · {actionLabelShort} · DIR:{effectiveVideoDir}
                    </span>
                    <video
                      key={`ai-${activeCachedVideo.videoUrl}`}
                      src={activeCachedVideo.videoUrl}
                      controls
                      loop
                      autoPlay
                      muted
                      playsInline
                      className="h-full w-full object-contain"
                    />
                  </div>
                ) : (
                  <div className="flex aspect-video w-full flex-col items-center justify-center gap-3 bg-[#090D16] p-6 text-center">
                    <div className="flex h-11 w-11 items-center justify-center rounded-2xl border border-indigo-400/30 bg-indigo-500/15">
                      <Film className="h-5 w-5 text-indigo-300" />
                    </div>
                    <div className="space-y-1">
                      <p className="text-xs font-semibold text-white">
                        当前方向「{effectiveVideoDir} · {actionLabelShort}」尚未缓存 AI 原始视频
                      </p>
                      <p className="max-w-md text-[11px] text-slate-400">
                        用 Gemini Omni 生成动作视频或导入本地 MP4 后，可在这里直接完整播放原视频、下载 MP4，或与 3D 木偶参考左右对比。
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center justify-center gap-2">
                      <button
                        type="button"
                        onClick={() => setVideoViewMode('template')}
                        className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-amber-400/45 bg-amber-500/15 px-3 py-1.5 text-xs font-semibold text-amber-200 hover:bg-amber-500/25"
                      >
                        <Play className="h-3.5 w-3.5" />
                        先看 3D 参考木偶视频 ($0)
                      </button>
                      {!demoMode && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void onGenerateDirections([effectiveVideoDir])}
                          className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-cyan-400/45 bg-cyan-500/15 px-3 py-1.5 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-45"
                        >
                          <Sparkles className="h-3.5 w-3.5" />
                          生成 {effectiveVideoDir} 向 AI 视频 (~${perDirCostUsd.toFixed(2)})
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => triggerVideoImport(effectiveVideoDir)}
                        className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-indigo-400/50"
                      >
                        <Upload className="h-3.5 w-3.5 text-indigo-300" />
                        导入本地 MP4
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="overflow-hidden rounded-xl border border-slate-700/80 bg-black shadow-inner">
                <canvas
                  ref={canvasRef}
                  width={640}
                  height={360}
                  className="pixel-crisp block h-auto w-full"
                />
              </div>
            )}

            {/* Sandbox Controls / Live 3D Controls / Video Controls + Virtual 8-Dir D-Pad */}
            <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-12">
              {sandboxMode === 'live3d' ? (
                <div className="space-y-2.5 rounded-xl border border-slate-800 bg-[#0B0E14] p-3 sm:col-span-7">
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <span className="text-[11px] font-semibold text-emerald-200">
                      实时 3D 骨骼播放（直接解析 {activeMotionMeta?.format.toUpperCase() || 'GLB'}，非视频录制）
                    </span>
                    <span className="font-mono text-[10px] text-slate-400">
                      {live3dTime.t.toFixed(2)}s / {live3dTime.dur.toFixed(2)}s
                    </span>
                  </div>

                  {/* Interactive Frame-by-Frame 3D Timeline Scrubber */}
                  <div className="space-y-1">
                    <div className="flex justify-between text-[10px] text-slate-400">
                      <span>逐帧拖动检查姿势</span>
                      <span>
                        {live3dScrub !== null ? '已定格当前帧（点播放恢复）' : '实时 60fps 播放中'}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={1000}
                      value={Math.round(
                        (live3dScrub !== null
                          ? live3dScrub
                          : live3dTime.t / Math.max(0.1, live3dTime.dur)) * 1000
                      )}
                      onChange={(e) => {
                        setLive3dPlaying(false)
                        setLive3dScrub(Number(e.target.value) / 1000)
                      }}
                      className="w-full accent-emerald-400"
                    />
                  </div>

                  <div className="flex flex-wrap items-center gap-3">
                    <span className="text-[11px] text-slate-400">播放倍速</span>
                    <input
                      type="range"
                      min={0.4}
                      max={1.6}
                      step={0.1}
                      value={live3dSpeed}
                      onChange={(e) => setLive3dSpeed(Number(e.target.value))}
                      className="min-w-[100px] flex-1 accent-emerald-400"
                    />
                    <span className="w-9 text-right font-mono text-[11px] text-emerald-300">
                      {live3dSpeed.toFixed(1)}x
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 pt-0.5">
                    <button
                      type="button"
                      onClick={() => setMotionLibraryOpen(true)}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-indigo-400/45 bg-indigo-500/15 px-2.5 py-1 text-[11px] font-semibold text-indigo-200 transition hover:bg-indigo-500/25"
                    >
                      <Search className="h-3 w-3" />
                      搜索 / 换其他 3D 预设
                    </button>
                    <button
                      type="button"
                      onClick={() => openVideoViewer(effectiveVideoDir, 'template')}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] text-slate-300 transition hover:border-amber-400/50 hover:text-amber-200"
                    >
                      <Film className="h-3 w-3 text-amber-300" />
                      看送给 AI 的 3s 录制 MP4
                    </button>
                  </div>
                </div>
              ) : sandboxMode === 'video' ? (
                <div className="space-y-2.5 rounded-xl border border-slate-800 bg-[#0B0E14] p-3 sm:col-span-7">
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <span className="text-[11px] font-semibold text-slate-400">
                      按方向回看视频（绿点 = 已有 AI 原视频）
                    </span>
                    <span className="font-mono text-[10px] text-indigo-300">
                      {cachedVideoDirs.length}/{canonicalDirs.length} 已缓存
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
                          onClick={() => focusSandboxDirection(dir)}
                          className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1 font-mono text-[11px] font-bold transition ${
                            isSel
                              ? 'border-indigo-400 bg-indigo-500/20 text-indigo-100'
                              : 'border-slate-800 bg-slate-900 text-slate-300 hover:border-slate-700 hover:text-white'
                          }`}
                        >
                          <span
                            className={`h-1.5 w-1.5 rounded-full ${
                              hasAi ? 'bg-emerald-400' : 'bg-slate-600'
                            }`}
                          />
                          <span>{dir}</span>
                        </button>
                      )
                    })}
                  </div>

                  {isMirroredVideoDir && (
                    <p className="text-[10px] text-indigo-300">
                      当前为 5 向镜像模式：{currentDir} 由 {effectiveVideoDir} 水平镜像生成，已自动对应展示 {effectiveVideoDir} 方向视频。
                    </p>
                  )}

                  <div className="flex flex-wrap items-center gap-2 pt-0.5">
                    {activeCachedVideo?.videoUrl && (
                      <>
                        <a
                          href={activeCachedVideo.videoUrl}
                          download={`${slug}_${activeAction}_${effectiveVideoDir.toLowerCase()}.mp4`}
                          className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-cyan-400/45 bg-cyan-500/15 px-2.5 py-1 text-[11px] font-semibold text-cyan-200 transition hover:bg-cyan-500/25"
                        >
                          <Download className="h-3 w-3" />
                          下载 AI 原视频
                        </a>
                        <button
                          type="button"
                          onClick={() => setTrimmingDir(effectiveVideoDir)}
                          className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-indigo-400/45 bg-indigo-500/15 px-2.5 py-1 text-[11px] font-semibold text-indigo-200 transition hover:bg-indigo-500/25"
                        >
                          <Scissors className="h-3 w-3" />
                          时间轴重抽 ($0)
                        </button>
                      </>
                    )}
                    <a
                      href={`${templateVideoUrl}&download=1`}
                      download={`${activeAction}_${effectiveVideoDir}_${motionRenderStyle}.mp4`}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-amber-400/35 bg-amber-500/10 px-2.5 py-1 text-[11px] font-medium text-amber-200 transition hover:bg-amber-500/20"
                      title="下载当前样式（3D 素模 / OpenPose）的标准 3 秒参考 MP4，也可直接用于外部工具"
                    >
                      <Download className="h-3 w-3" />
                      下载{motionRenderStyle === 'openpose' ? ' OpenPose' : ' 3D素模'} MP4
                    </a>
                    <button
                      type="button"
                      onClick={() => triggerVideoImport(effectiveVideoDir)}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] text-slate-300 transition hover:border-indigo-400/50 hover:text-white"
                    >
                      <Upload className="h-3 w-3 text-indigo-300" />
                      {activeCachedVideo?.videoUrl ? '替换 MP4' : '导入本地 MP4'}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="space-y-2.5 rounded-xl border border-slate-800 bg-[#0B0E14] p-3 sm:col-span-7">
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <span className="text-[11px] font-semibold text-slate-400">场景背景</span>
                    <div className="flex flex-wrap gap-1">
                      {(
                        [
                          { id: 'meadow', label: '草地' },
                          { id: 'dungeon', label: '石砖' },
                          { id: 'checker', label: '透明棋盘' },
                          { id: 'darkgrid', label: '网格' },
                        ] as const
                      ).map((t) => (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => setTheme(t.id)}
                          className={`cursor-pointer rounded border px-2 py-0.5 text-[11px] transition ${
                            theme === t.id
                              ? 'border-cyan-400/60 bg-cyan-500/20 text-cyan-200'
                              : 'border-slate-800 bg-slate-900 text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          {t.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <div className="flex justify-between text-[11px]">
                        <span className="text-slate-400">帧率 (FPS)</span>
                        <span className="font-mono text-cyan-300">{fps}</span>
                      </div>
                      <input
                        type="range"
                        min={4}
                        max={16}
                        value={fps}
                        onChange={(e) => onFpsChange(Number(e.target.value))}
                        className="w-full accent-cyan-400"
                      />
                    </div>

                    <div className="space-y-1">
                      <div className="flex justify-between text-[11px]">
                        <span className="text-slate-400">放大倍数</span>
                        <span className="font-mono text-cyan-300">{scale}x</span>
                      </div>
                      <input
                        type="range"
                        min={1}
                        max={5}
                        value={scale}
                        onChange={(e) => setScale(Number(e.target.value))}
                        className="w-full accent-cyan-400"
                      />
                    </div>
                  </div>

                  <div className="flex items-center gap-4 text-[11px] text-slate-300">
                    <label className="flex cursor-pointer items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={showShadow}
                        onChange={(e) => setShowShadow(e.target.checked)}
                        className="accent-cyan-400"
                      />
                      脚底阴影
                    </label>
                    <label className="flex cursor-pointer items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={showHitbox}
                        onChange={(e) => setShowHitbox(e.target.checked)}
                        className="accent-cyan-400"
                      />
                      边框与脚底锚点
                    </label>
                  </div>
                </div>
              )}

              {/* 8-Dir Quick Switch / Virtual Pad */}
              <div className="flex flex-col items-center justify-center rounded-xl border border-slate-800 bg-[#0B0E14] p-2.5 sm:col-span-5">
                <div className="mb-1.5 flex items-center gap-1.5 text-[10px] text-slate-400">
                  <Keyboard className="h-3 w-3 text-cyan-400" />
                  <span>
                    {sandboxMode === 'live3d'
                      ? '点击瞬切 8 方向 3D 视角'
                      : sandboxMode === 'video'
                        ? '点击切换 8 方向视频'
                        : sandboxMode === 'treadmill'
                          ? '点击切换 8 方向观察'
                          : '按住方向键走动'}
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
                              setPadDir(null)
                            }
                          }}
                          className="flex h-8 w-11 cursor-pointer items-center justify-center rounded-lg border border-slate-700 bg-slate-900 font-mono text-[10px] text-slate-400 hover:text-white"
                          title={
                            sandboxMode === 'live3d'
                              ? '开启/关闭 8 方向自动旋转'
                              : sandboxMode === 'video'
                                ? '切换 AI 视频 / 录制参考 / 左右对比'
                                : sandboxMode === 'treadmill'
                                  ? '暂停/恢复原地行走'
                                  : '停止持续行走'
                          }
                        >
                          {sandboxMode === 'live3d'
                            ? '360°'
                            : sandboxMode === 'video'
                              ? 'MP4'
                              : isMoving
                                ? '●'
                                : 'IDLE'}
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
                          if (sandboxMode === 'free') setPadDir(slot)
                        }}
                        onPointerUp={() => setPadDir(null)}
                        onPointerLeave={() => {
                          if (padDir === slot) setPadDir(null)
                        }}
                        className={`relative flex h-8 w-11 cursor-pointer items-center justify-center rounded-lg border font-mono text-[11px] font-bold transition ${
                          active
                            ? 'border-cyan-400 bg-cyan-500/25 text-cyan-100'
                            : 'border-slate-800 bg-slate-900/90 text-slate-300 hover:border-cyan-500/40 hover:text-white'
                        }`}
                      >
                        {slot}
                        {sandboxMode === 'video' && slotHasVideo && (
                          <span className="absolute top-1 right-1 h-1.5 w-1.5 rounded-full bg-emerald-400" />
                        )}
                      </button>
                    )
                  })}
                </div>
              </div>
            </div>
          </section>

          {/* 2. Compact 8-Direction x N-Frame Matrix */}
          <section className="space-y-2.5 rounded-2xl border border-slate-800/90 bg-[#111622] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2 px-1">
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-white">
                  8 方向 × {frameCount} 帧序列矩阵
                </span>
                <span className="text-[11px] text-slate-400">
                  点左侧动图切沙盒朝向 · 点任意单帧精修像素
                </span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setMatrixPlaying((p) => !p)}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-800 bg-[#0B0E14] px-2 py-0.5 text-[11px] text-slate-300 hover:text-white"
                >
                  {matrixPlaying ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
                  {matrixPlaying ? '暂停列表' : '播放列表'}
                </button>
              </div>
            </div>

            <div className="space-y-1.5 overflow-x-auto">
              {DIRECTIONS_8.map((dir) => {
                const rowFrames = framesByDir[dir] || []
                const rowCanvases = frameCanvases[dir] || []
                const mirroredFrom =
                  config.directionMode === 'mirror_5' ? MIRROR_SOURCE[dir] : undefined
                const isRunning = dirProgress[dir]?.status === 'running'
                const hasCachedVideo = Boolean(cachedVideos[dir]?.videoUrl)
                const isFocused = currentDir === dir

                return (
                  <div
                    key={dir}
                    className={`flex min-w-[560px] items-center gap-2.5 rounded-xl border p-2 transition ${
                      isFocused
                        ? 'border-cyan-400/55 bg-cyan-950/15'
                        : 'border-slate-800/80 bg-[#0B0E14] hover:border-slate-700'
                    }`}
                  >
                    {/* Animated Preview + Row Actions */}
                    <div className="flex w-48 shrink-0 items-center gap-2">
                      <button
                        type="button"
                        onClick={() => focusSandboxDirection(dir)}
                        title={`在上方沙盒中观察 ${dir} 方向`}
                        className={`flex h-14 w-14 shrink-0 cursor-pointer items-center justify-center rounded-lg border transition pixel-checker-sm ${
                          isFocused
                            ? 'border-cyan-400 ring-1 ring-cyan-400/40'
                            : 'border-slate-700/80 hover:border-cyan-500/50'
                        }`}
                      >
                        <AnimatedRowThumb
                          canvases={rowCanvases}
                          playing={matrixPlaying}
                          fps={fps}
                          size={50}
                        />
                      </button>

                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1">
                          <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] font-bold text-cyan-300">
                            {dir}
                          </span>
                          <span className="truncate text-[11px] font-medium text-slate-200">
                            {DIRECTION_LABELS_ZH[dir].split(' ')[0]}
                          </span>
                        </div>

                        {mirroredFrom ? (
                          <span className="mt-1 inline-flex items-center gap-1 text-[10px] text-indigo-300">
                            <FlipHorizontal2 className="h-2.5 w-2.5" />
                            镜像 {mirroredFrom}
                          </span>
                        ) : (
                          <div className="mt-1 flex flex-wrap items-center gap-1">
                            <button
                              type="button"
                              disabled={busy || isRunning || demoMode}
                              onClick={() => void onGenerateDirections([dir])}
                              className="inline-flex cursor-pointer items-center gap-0.5 rounded border border-slate-700/80 bg-slate-900 px-1.5 py-0.5 text-[10px] text-slate-300 hover:border-cyan-400/50 hover:text-cyan-200 disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              {isRunning ? (
                                <Loader2 className="h-2.5 w-2.5 animate-spin" />
                              ) : (
                                <RefreshCw className="h-2.5 w-2.5" />
                              )}
                              重刷
                            </button>

                            {hasCachedVideo ? (
                              <>
                                <button
                                  type="button"
                                  onClick={() => openVideoViewer(dir, 'ai')}
                                  className="inline-flex cursor-pointer items-center gap-0.5 rounded border border-cyan-400/40 bg-cyan-500/15 px-1.5 py-0.5 text-[10px] font-medium text-cyan-200 hover:bg-cyan-500/25"
                                  title={`在上方播放 ${dir} 方向的 AI 原始生成视频`}
                                >
                                  <Film className="h-2.5 w-2.5" />
                                  原视频
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setTrimmingDir(dir)}
                                  className="inline-flex cursor-pointer items-center gap-0.5 rounded border border-indigo-400/40 bg-indigo-500/15 px-1.5 py-0.5 text-[10px] font-medium text-indigo-200 hover:bg-indigo-500/25"
                                  title="基于已缓存原视频零费用重新截取循环区间"
                                >
                                  <Scissors className="h-2.5 w-2.5" />
                                  重抽
                                </button>
                              </>
                            ) : (
                              <button
                                type="button"
                                onClick={() => triggerVideoImport(dir)}
                                className="inline-flex cursor-pointer items-center gap-0.5 rounded border border-slate-800 bg-slate-900/70 px-1.5 py-0.5 text-[10px] text-slate-400 hover:border-indigo-400/40 hover:text-indigo-200"
                                title="为此方向导入本地 MP4 视频抽帧"
                              >
                                <Upload className="h-2.5 w-2.5" />
                                MP4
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
                            onClick={() => setEditingTarget({ dir, frameIdx: fIdx })}
                            className="group relative flex cursor-pointer flex-col items-center justify-center rounded-lg border border-slate-800/90 p-1 transition hover:border-cyan-400/60 pixel-checker-sm"
                            title={`点击精修 ${dir} 第 ${fIdx + 1} 帧`}
                          >
                            <PixelCanvas
                              buffer={frameBuf}
                              displaySize={frameCount >= 8 ? 42 : 50}
                            />
                            <span className="mt-0.5 font-mono text-[9px] text-slate-500">
                              F{fIdx + 1}
                              {hasOffset ? '*' : ''}
                            </span>
                            <span className="pointer-events-none absolute top-0.5 right-0.5 rounded bg-slate-950/80 p-0.5 text-cyan-300 opacity-0 transition group-hover:opacity-100">
                              <Pencil className="h-2.5 w-2.5" />
                            </span>
                          </button>
                        )
                      })}
                    </div>
                  </div>
                )
              })}
            </div>
          </section>
        </div>

        {/* RIGHT COLUMN: Tabbed Inspector (Master Sheet + Export | Live Pixel Engine) */}
        <aside className="xl:col-span-5">
          <div className="sticky top-16 space-y-4 rounded-2xl border border-slate-800/90 bg-[#111622] p-5">
            {/* Inspector Tab Bar */}
            <div className="grid grid-cols-2 gap-1 rounded-xl border border-slate-800 bg-[#0B0E14] p-1">
              <button
                type="button"
                onClick={() => setInspectorTab('export')}
                className={`flex cursor-pointer items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-semibold transition ${
                  inspectorTab === 'export'
                    ? 'bg-cyan-500/20 text-cyan-200 ring-1 ring-cyan-400/40'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Archive className="h-3.5 w-3.5" />
                精灵总表与导出
              </button>
              <button
                type="button"
                onClick={() => setInspectorTab('pixel')}
                className={`flex cursor-pointer items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-semibold transition ${
                  inspectorTab === 'pixel'
                    ? 'bg-cyan-500/20 text-cyan-200 ring-1 ring-cyan-400/40'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
                去背与像素引擎
              </button>
            </div>

            {inspectorTab === 'export' ? (
              <div className="space-y-4">
                {/* Master Sheet Preview */}
                <div className="space-y-2.5">
                  <div>
                    <h3 className="text-xs font-semibold text-white">
                      最终 8×{frameCount} 透明精灵图总表
                    </h3>
                    <p className="font-mono text-[11px] text-slate-400">
                      {masterSheet.width}×{masterSheet.height}px · 单帧 {frameSize}×{frameSize}px ·{' '}
                      {palette.length} 色 · 无损 RGBA PNG
                    </p>
                  </div>

                  <div className="flex max-h-[300px] items-center justify-center overflow-auto rounded-xl border border-slate-800 pixel-checker p-4">
                    {(() => {
                      const previewScale = Math.min(
                        256 / Math.max(1, masterSheet.height),
                        360 / Math.max(1, masterSheet.width),
                        2
                      )
                      return (
                        <canvas
                          ref={sheetPreviewRef}
                          className="pixel-crisp block rounded border border-white/10"
                          style={{
                            width: Math.round(masterSheet.width * previewScale),
                            height: Math.round(masterSheet.height * previewScale),
                          }}
                        />
                      )
                    })()}
                  </div>
                </div>

                {/* One-Click Engine Exporters */}
                <div className="space-y-2.5">
                  <button
                    type="button"
                    disabled={Boolean(exporting)}
                    onClick={() => void handleExportZip()}
                    className="flex w-full cursor-pointer items-center justify-between rounded-xl bg-gradient-to-r from-cyan-400 to-emerald-400 px-4 py-3 text-left text-slate-950 shadow-[0_0_24px_rgba(34,211,238,0.2)] transition hover:brightness-110 disabled:opacity-60"
                  >
                    <div className="flex items-center gap-3">
                      {exporting === 'zip' ? (
                        <Loader2 className="h-5 w-5 animate-spin" />
                      ) : (
                        <Archive className="h-5 w-5" />
                      )}
                      <div>
                        <div className="text-xs font-extrabold">下载完整游戏资产包 (.ZIP)</div>
                        <div className="text-[10px] font-medium text-slate-900/80">
                          {extraExportActions.length > 0
                            ? `含 ${extraExportActions.length + 1} 套动作 8×${frameCount} 总表 + GIF + Godot .tres + Unity JSON`
                            : `8×${frameCount} 总表 + 单帧 PNG + 8 向 GIF + Godot .tres + Unity JSON`}
                        </div>
                      </div>
                    </div>
                    <Download className="h-4 w-4 shrink-0" />
                  </button>

                  {/* One-Click Direct Sync Export to Local Game Engine Folder */}
                  <div className="space-y-2 rounded-xl border border-emerald-500/30 bg-[#0B0E14] p-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-200">
                        <FolderSync className="h-3.5 w-3.5 text-emerald-400" />
                        一键同步到游戏工程目录
                      </span>
                      <div className="flex items-center gap-1">
                        {(
                          [
                            { id: 'godot4', label: 'Godot' },
                            { id: 'unity_phaser', label: 'Unity' },
                            { id: 'all', label: '全格式' },
                          ] as { id: SyncExportPreset; label: string }[]
                        ).map((p) => (
                          <button
                            key={p.id}
                            type="button"
                            onClick={() =>
                              void onSaveSyncExportConfig({ ...syncExportConfig, preset: p.id })
                            }
                            className={`cursor-pointer rounded px-1.5 py-0.5 text-[10px] font-medium transition ${
                              syncExportConfig.preset === p.id
                                ? 'bg-emerald-500/25 text-emerald-200 ring-1 ring-emerald-400/40'
                                : 'bg-slate-900 text-slate-400 hover:text-slate-200'
                            }`}
                          >
                            {p.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {editingSyncDir || !syncExportConfig.targetDir ? (
                      <div className="flex gap-1.5">
                        <input
                          type="text"
                          value={syncDirInput}
                          onChange={(e) => setSyncDirInput(e.target.value)}
                          placeholder="/Users/你的用户名/my_game/assets/sprites"
                          className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-[#111622] px-2.5 py-1.5 font-mono text-[11px] text-slate-100 placeholder-slate-500 focus:border-emerald-400 focus:outline-none"
                        />
                        <button
                          type="button"
                          disabled={Boolean(exporting) || !syncDirInput.trim()}
                          onClick={() => void handleSyncExport()}
                          className="cursor-pointer rounded-lg bg-emerald-500 px-3 py-1.5 text-[11px] font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
                        >
                          {exporting === 'sync' ? '同步中...' : '保存并同步'}
                        </button>
                      </div>
                    ) : (
                      <div className="flex items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setSyncDirInput(syncExportConfig.targetDir)
                            setEditingSyncDir(true)
                          }}
                          title="点击修改同步目录"
                          className="min-w-0 flex-1 truncate rounded-lg border border-slate-800 bg-[#111622] px-2.5 py-1.5 text-left font-mono text-[10px] text-slate-300 hover:border-slate-700"
                        >
                          {syncExportConfig.targetDir}
                          {syncExportConfig.createSubfolder ? `/${slug}` : ''}
                        </button>
                        <button
                          type="button"
                          disabled={Boolean(exporting)}
                          onClick={() => void handleSyncExport()}
                          className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg bg-emerald-500 px-3 py-1.5 text-[11px] font-bold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-50"
                        >
                          {exporting === 'sync' ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <FolderSync className="h-3.5 w-3.5" />
                          )}
                          立即同步
                        </button>
                      </div>
                    )}

                    {syncError && (
                      <p className="text-[10px] text-rose-300">{syncError}</p>
                    )}
                    {lastSyncResult && !syncError && (
                      <p className="truncate text-[10px] text-emerald-300">
                        ✓ 已写入 {lastSyncResult.writtenFiles.length} 个文件至 {lastSyncResult.outputDir}
                      </p>
                    )}
                  </div>

                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <button
                      type="button"
                      disabled={Boolean(exporting)}
                      onClick={() => void handleExportPng()}
                      className="flex cursor-pointer items-center gap-2 rounded-xl border border-slate-700/80 bg-[#0B0E14] px-3 py-2.5 text-left text-xs text-slate-200 transition hover:border-cyan-500/50 hover:bg-slate-900"
                    >
                      <FileImage className="h-4 w-4 shrink-0 text-cyan-400" />
                      <div>
                        <div className="font-semibold">Sprite Sheet PNG</div>
                        <div className="text-[10px] text-slate-400">透明通道总表</div>
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={handleExportGodot}
                      className="flex cursor-pointer items-center gap-2 rounded-xl border border-slate-700/80 bg-[#0B0E14] px-3 py-2.5 text-left text-xs text-slate-200 transition hover:border-cyan-500/50 hover:bg-slate-900"
                    >
                      <Code2 className="h-4 w-4 shrink-0 text-indigo-400" />
                      <div>
                        <div className="font-semibold">Godot 4 (.tres)</div>
                        <div className="text-[10px] text-slate-400">
                          {extraExportActions.length > 0
                            ? `含全部 ${extraExportActions.length + 1} 套动作（自动区分循环/单次）`
                            : `${activeAction}_* / idle_* 动画`}
                        </div>
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={handleExportJson}
                      className="flex cursor-pointer items-center gap-2 rounded-xl border border-slate-700/80 bg-[#0B0E14] px-3 py-2.5 text-left text-xs text-slate-200 transition hover:border-cyan-500/50 hover:bg-slate-900"
                    >
                      <Code2 className="h-4 w-4 shrink-0 text-emerald-400" />
                      <div>
                        <div className="font-semibold">Unity / Phaser JSON</div>
                        <div className="text-[10px] text-slate-400">TexturePacker 索引</div>
                      </div>
                    </button>

                    <div className="flex items-center gap-1.5 rounded-xl border border-slate-700/80 bg-[#0B0E14] px-2.5 py-2">
                      <Film className="h-4 w-4 shrink-0 text-amber-400" />
                      <select
                        value={gifDir}
                        onChange={(e) => setGifDir(e.target.value as Direction8)}
                        aria-label="选择导出 GIF 的方向"
                        className="min-w-0 flex-1 bg-transparent font-mono text-xs text-slate-200 focus:outline-none"
                      >
                        {DIRECTIONS_8.map((d) => (
                          <option key={d} value={d} className="bg-slate-900">
                            {d} · {DIRECTION_LABELS_ZH[d].split(' ')[0]}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        disabled={Boolean(exporting)}
                        onClick={handleExportGif}
                        className="cursor-pointer rounded-lg bg-amber-500/20 px-2 py-1 text-[11px] font-semibold text-amber-200 hover:bg-amber-500/30"
                      >
                        GIF
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            ) : (
              /* Tab 2: Real-Time True-Pixel Post-Processing Engine */
              <div className="space-y-3.5">
                <p className="text-[11px] text-slate-400">
                  拖动任意滑块，左侧沙盒里的角色与下方 8 方向矩阵都会毫秒级实时更新（0 API 消耗）。
                </p>

                {/* Chroma Key & Despill */}
                <div className="space-y-2.5 rounded-xl border border-slate-800 bg-[#0B0E14] p-3.5">
                  <label className="flex cursor-pointer items-center justify-between text-xs font-semibold text-slate-200">
                    <span>智能色度去背 + 紫边剥离</span>
                    <input
                      type="checkbox"
                      checked={processConfig.removeBackground}
                      onChange={(e) =>
                        onProcessConfigChange({
                          ...processConfig,
                          removeBackground: e.target.checked,
                        })
                      }
                      className="h-4 w-4 accent-cyan-400"
                    />
                  </label>

                  {processConfig.removeBackground && (
                    <>
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] text-slate-400">背景抠图色</span>
                        <div className="flex gap-1">
                          {(
                            ['auto', '#FF00FF', '#00FF00', '#00FFFF'] as (ChromaKeyColor | 'auto')[]
                          ).map((hex) => (
                            <button
                              key={hex}
                              type="button"
                              onClick={() =>
                                onProcessConfigChange({ ...processConfig, chromaHex: hex })
                              }
                              className={`cursor-pointer rounded border px-2 py-0.5 font-mono text-[10px] transition ${
                                processConfig.chromaHex === hex
                                  ? 'border-cyan-400 bg-cyan-500/20 text-cyan-200'
                                  : 'border-slate-700 bg-slate-900 text-slate-400'
                              }`}
                            >
                              {hex === 'auto' ? 'Auto' : hex}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="space-y-1">
                        <div className="flex justify-between text-[11px]">
                          <span className="text-slate-400">色度容差</span>
                          <span className="font-mono text-cyan-300">
                            {processConfig.chromaTolerance}
                          </span>
                        </div>
                        <input
                          type="range"
                          min={15}
                          max={150}
                          value={processConfig.chromaTolerance}
                          onChange={(e) =>
                            onProcessConfigChange({
                              ...processConfig,
                              chromaTolerance: Number(e.target.value),
                            })
                          }
                          className="w-full accent-cyan-400"
                        />
                      </div>

                      <div className="space-y-1">
                        <div className="flex justify-between text-[11px]">
                          <span className="text-slate-400">边缘溢色净化 (Despill)</span>
                          <span className="font-mono text-cyan-300">
                            {processConfig.despillStrength}%
                          </span>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={100}
                          value={processConfig.despillStrength}
                          onChange={(e) =>
                            onProcessConfigChange({
                              ...processConfig,
                              despillStrength: Number(e.target.value),
                            })
                          }
                          className="w-full accent-cyan-400"
                        />
                      </div>
                    </>
                  )}
                </div>

                {/* Logical Grid Size & Foot Alignment */}
                <div className="space-y-2.5 rounded-xl border border-slate-800 bg-[#0B0E14] p-3.5">
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-slate-200">逻辑像素网格尺寸</span>
                      <span className="text-[10px] text-slate-500">本地实时重采样 · $0</span>
                    </div>
                    <div className="grid grid-cols-5 gap-1">
                      {([32, 48, 64, 96, 128] as SpriteSize[]).map((sz) => (
                        <button
                          key={sz}
                          type="button"
                          onClick={() =>
                            onProcessConfigChange({ ...processConfig, targetSize: sz })
                          }
                          className={`cursor-pointer rounded border py-1 font-mono text-[11px] ${
                            processConfig.targetSize === sz
                              ? 'border-cyan-400 bg-cyan-500/20 text-cyan-200'
                              : 'border-slate-700 bg-slate-900 text-slate-400'
                          }`}
                        >
                          {sz}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="flex items-center justify-between">
                    <span className="text-[11px] text-slate-400">采样算法</span>
                    <div className="flex gap-1">
                      {(
                        [
                          { id: 'majority', label: '多数投票' },
                          { id: 'median', label: '中值' },
                          { id: 'center', label: '中心' },
                        ] as const
                      ).map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() =>
                            onProcessConfigChange({ ...processConfig, sampleMethod: m.id })
                          }
                          className={`cursor-pointer rounded border px-2 py-0.5 text-[11px] ${
                            processConfig.sampleMethod === m.id
                              ? 'border-cyan-400 bg-cyan-500/20 text-cyan-200'
                              : 'border-slate-700 bg-slate-900 text-slate-400'
                          }`}
                        >
                          {m.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <label className="flex cursor-pointer items-center justify-between pt-1 text-xs font-medium text-slate-200">
                    <span>跨方向核心等高 + 脚底对齐</span>
                    <input
                      type="checkbox"
                      checked={processConfig.alignFeetBaseline}
                      onChange={(e) =>
                        onProcessConfigChange({
                          ...processConfig,
                          alignFeetBaseline: e.target.checked,
                        })
                      }
                      className="h-4 w-4 accent-cyan-400"
                    />
                  </label>

                  {processConfig.alignFeetBaseline && (
                    <div className="space-y-2.5">
                      {/* Dual-Mode Vertical Anchoring (Ground Lock vs Airborne Jump Preservation) */}
                      <div className="space-y-1">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="text-slate-400">垂直高度模式</span>
                          <span className="text-[10px] text-cyan-300">
                            {(processConfig.verticalAlignMode ?? 'auto') === 'auto'
                              ? activeMotionMeta?.preserveVerticalArc
                                ? '当前自动：保留离地高度'
                                : '当前自动：每帧锁脚底'
                              : VERTICAL_ALIGN_LABELS_ZH[processConfig.verticalAlignMode!]}
                          </span>
                        </div>
                        <div className="grid grid-cols-3 gap-1">
                          {(['auto', 'preserve_arc', 'lock_feet'] as VerticalAlignMode[]).map(
                            (mode) => (
                              <button
                                key={mode}
                                type="button"
                                onClick={() =>
                                  onProcessConfigChange({
                                    ...processConfig,
                                    verticalAlignMode: mode,
                                  })
                                }
                                className={`cursor-pointer rounded border py-1 text-[10px] font-medium transition ${
                                  (processConfig.verticalAlignMode ?? 'auto') === mode
                                    ? mode === 'preserve_arc'
                                      ? 'border-amber-400/70 bg-amber-500/20 text-amber-200'
                                      : 'border-cyan-400 bg-cyan-500/20 text-cyan-200'
                                    : 'border-slate-700 bg-slate-900 text-slate-400 hover:text-slate-200'
                                }`}
                              >
                                {VERTICAL_ALIGN_LABELS_ZH[mode]}
                              </button>
                            )
                          )}
                        </div>
                        <p className="text-[10px] leading-relaxed text-slate-500">
                          「保留离地高度」用于完整跳跃精灵图；若由 Godot/Unity 物理代码控制跳跃抛物线，可切「每帧锁脚底」。
                        </p>
                      </div>

                      <div className="space-y-1">
                        <div className="flex justify-between text-[11px]">
                          <span className="text-slate-400">脚底留边 (px)</span>
                          <span className="font-mono text-cyan-300">
                            {processConfig.footMarginPx}px
                          </span>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={8}
                          value={processConfig.footMarginPx}
                          onChange={(e) =>
                            onProcessConfigChange({
                              ...processConfig,
                              footMarginPx: Number(e.target.value),
                            })
                          }
                          className="w-full accent-cyan-400"
                        />
                      </div>
                    </div>
                  )}
                </div>

                {/* Global Palette Lock + 1px Auto Outline */}
                <div className="space-y-2.5 rounded-xl border border-slate-800 bg-[#0B0E14] p-3.5">
                  <label className="flex cursor-pointer items-center justify-between text-xs font-semibold text-slate-200">
                    <span>全 8 方向统一调色板锁定</span>
                    <input
                      type="checkbox"
                      checked={processConfig.lockGlobalPalette}
                      onChange={(e) =>
                        onProcessConfigChange({
                          ...processConfig,
                          lockGlobalPalette: e.target.checked,
                        })
                      }
                      className="h-4 w-4 accent-cyan-400"
                    />
                  </label>

                  {processConfig.lockGlobalPalette && (
                    <div className="space-y-1">
                      <div className="flex justify-between text-[11px]">
                        <span className="text-slate-400">限制总颜色数</span>
                        <span className="font-mono text-cyan-300">
                          {processConfig.maxColors} 色
                        </span>
                      </div>
                      <input
                        type="range"
                        min={8}
                        max={64}
                        step={2}
                        value={processConfig.maxColors}
                        onChange={(e) =>
                          onProcessConfigChange({
                            ...processConfig,
                            maxColors: Number(e.target.value),
                          })
                        }
                        className="w-full accent-cyan-400"
                      />
                    </div>
                  )}

                  <label className="flex cursor-pointer items-center justify-between pt-1 text-xs font-medium text-slate-200">
                    <span>自动补齐 1px 硬轮廓描边</span>
                    <input
                      type="checkbox"
                      checked={processConfig.addOutline}
                      onChange={(e) =>
                        onProcessConfigChange({
                          ...processConfig,
                          addOutline: e.target.checked,
                        })
                      }
                      className="h-4 w-4 accent-cyan-400"
                    />
                  </label>

                  {palette.length > 0 && (
                    <div className="space-y-1 border-t border-slate-800/80 pt-2">
                      <div className="flex justify-between text-[10px] text-slate-500">
                        <span>当前生效调色板</span>
                        <span className="font-mono">{palette.length} 色</span>
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {palette.slice(0, 48).map((hex) => (
                          <span
                            key={hex}
                            title={hex}
                            className="h-3.5 w-3.5 rounded-sm border border-white/15"
                            style={{ backgroundColor: hex }}
                          />
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </aside>
      </div>

      {/* Per-Frame Pixel Brush & Offset Editor Modal */}
      {editingTarget && activeBuffer && (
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
      )}

      {/* Zero-Cost ($0) Video Timeline Cycle Trimmer Modal */}
      {trimmingDir && activeTrimVideo && (
        <VideoCycleTrimmerModal
          open={Boolean(trimmingDir)}
          direction={trimmingDir}
          videoUrl={activeTrimVideo.videoUrl}
          initialFrameCount={config.walkFrameCount}
          initialStartNorm={activeTrimVideo.startNorm}
          initialPeriodNorm={activeTrimVideo.periodNorm}
          chromaHex={chromaHex}
          processConfig={processConfig}
          fps={fps}
          onClose={() => setTrimmingDir(null)}
          onApply={onApplyVideoTrim}
        />
      )}
      {/* 3D Motion Library & Custom .glb/.bvh Upload Modal */}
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
    </div>
  )
}
