import { memo, startTransition, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  FlipHorizontal2,
  Loader2,
  Pause,
  Pencil,
  Play,
  RefreshCw,
  Scissors,
  Upload,
} from 'lucide-react'
import {
  DIRECTION_LABELS_ZH,
  DIRECTIONS_8,
  MIRROR_SOURCE,
  type Direction8,
  type DirectionMode,
  type FrameOffset,
} from '@shared/types'
import type { JobItemState } from '@shared/jobs'
import type { PixelBuffer } from '@shared/pixelCore'
import { pixelBufferToCanvas } from '@/lib/pixelEngine'
import { PixelCanvas } from '@/components/PixelCanvas'
import { VersionQuickPopover, type VersionPanelEntry } from '@/components/VersionPanel'

const AnimatedRowThumb = memo(function AnimatedRowThumb({
  canvases,
  playing,
  subscribeTick,
  size = 44,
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

export interface FrameMatrixProps {
  actionLabel: string
  directionMode: DirectionMode
  frameCount: number
  frameSize: number
  fps: number
  isHdSmooth: boolean
  framesByDir: Record<Direction8, PixelBuffer[]>
  animatedDirs: readonly Direction8[]
  offsets: Partial<Record<Direction8, FrameOffset[]>>
  currentDir: Direction8
  onFocusDir: (dir: Direction8) => void
  dirJobStates: Partial<Record<Direction8, { state: JobItemState; error?: string }>>
  videoUrlByDir: Partial<Record<Direction8, string>>
  versionsByDir: Partial<Record<Direction8, VersionPanelEntry[]>>
  activeVersionIdsByDir: Partial<Record<Direction8, string>>
  apiKeyMissing: boolean
  onGenerateDir: (dir: Direction8) => void | Promise<void>
  onEditFrame: (dir: Direction8, frameIdx: number) => void
  onOpenTrimmer: (dir: Direction8) => void
  onImportVideo: (dir: Direction8) => void
  onActivateVersion: (versionId: string) => void | Promise<void>
  onToggleStarVersion: (versionId: string, starred: boolean) => void | Promise<void>
  onDeleteVersion: (versionId: string) => void | Promise<void>
}

/**
 * 8-Direction × N-Frame Matrix with progressive 2-row mount, shared visibility-aware clock,
 * per-direction JobItem badges, and compact `VersionQuickPopover` version switching.
 */
export function FrameMatrix({
  actionLabel,
  directionMode,
  frameCount,
  frameSize,
  fps,
  isHdSmooth,
  framesByDir,
  animatedDirs,
  offsets,
  currentDir,
  onFocusDir,
  dirJobStates,
  videoUrlByDir,
  versionsByDir,
  activeVersionIdsByDir,
  apiKeyMissing,
  onGenerateDir,
  onEditFrame,
  onOpenTrimmer,
  onImportVideo,
  onActivateVersion,
  onToggleStarVersion,
  onDeleteVersion,
}: FrameMatrixProps) {
  const [matrixPlaying, setMatrixPlaying] = useState(true)
  const [visibleRows, setVisibleRows] = useState(2)
  const matrixSectionRef = useRef<HTMLElement>(null)
  const listenersRef = useRef<Set<(tick: number) => void>>(new Set())
  const wakeTickerRef = useRef<(() => void) | null>(null)

  const animatedSet = useMemo(() => new Set<Direction8>(animatedDirs), [animatedDirs])

  // Progressive 2-row mounting keeps tab switches buttery 60fps
  useEffect(() => {
    let cancelled = false
    let rafId = 0
    const step = (nextCount: number) => {
      rafId = requestAnimationFrame(() => {
        if (cancelled) return
        startTransition(() => setVisibleRows(nextCount))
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

  const subscribeTick = useCallback((listener: (tick: number) => void) => {
    listenersRef.current.add(listener)
    wakeTickerRef.current?.()
    return () => {
      listenersRef.current.delete(listener)
    }
  }, [])

  // Single shared visibility-aware clock for all 8 row thumbnails
  useEffect(() => {
    if (!matrixPlaying) {
      wakeTickerRef.current = null
      return
    }
    let rafId = 0
    let tick = 0
    let lastTs = performance.now()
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
      if (!pageVisible || listenersRef.current.size === 0) return
      if (now - lastTs >= intervalMs) {
        tick = (tick + 1) % 100000
        lastTs = now
        listenersRef.current.forEach((cb) => cb(tick))
      }
      rafId = requestAnimationFrame(step)
    }

    const start = () => {
      if (rafId !== 0 || !pageVisible || listenersRef.current.size === 0) return
      lastTs = performance.now()
      rafId = requestAnimationFrame(step)
    }

    wakeTickerRef.current = start
    const onVis = () => {
      pageVisible = !document.hidden
      if (!pageVisible) stop()
      else start()
    }
    document.addEventListener('visibilitychange', onVis)
    start()
    return () => {
      wakeTickerRef.current = null
      stop()
      document.removeEventListener('visibilitychange', onVis)
    }
  }, [matrixPlaying, fps])

  const canvasesByDir = useMemo(() => {
    const out = {} as Record<Direction8, HTMLCanvasElement[]>
    for (const dir of DIRECTIONS_8) {
      out[dir] = (framesByDir[dir] || []).map((b) => pixelBufferToCanvas(b))
    }
    return out
  }, [framesByDir])

  return (
    <section
      ref={matrixSectionRef}
      className="pf-deferred-matrix space-y-3 rounded-xl border border-slate-800/90 bg-[#111622] p-3.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-xs font-semibold text-white">
            8 方向 × {frameCount} 帧序列
          </h3>
          <span className="rounded bg-emerald-500/12 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300 tabular-nums">
            后期 {frameSize}×{frameSize}px
          </span>
          <span className="text-[11px] text-slate-400">点缩略图切预览，点任意单帧去 ④ 精修</span>
        </div>
        <button
          type="button"
          onClick={() => setMatrixPlaying((p) => !p)}
          className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-800 bg-[#0D111A] px-2 py-1 text-[11px] text-slate-300 hover:border-slate-700 hover:text-white"
        >
          {matrixPlaying ? (
            <Pause className="h-3 w-3" aria-hidden="true" />
          ) : (
            <Play className="h-3 w-3" aria-hidden="true" />
          )}
          <span>{matrixPlaying ? '暂停' : '播放'}</span>
        </button>
      </div>

      <div className="studio-scroll space-y-1.5 overflow-x-auto pb-1">
        {DIRECTIONS_8.slice(0, visibleRows).map((dir) => {
          const rowFrames = framesByDir[dir] || []
          const rowCanvases = canvasesByDir[dir] || []
          const mirroredFrom = directionMode === 'mirror_5' ? MIRROR_SOURCE[dir] : undefined
          const jobInfo = dirJobStates[dir]
          const isRunning = jobInfo?.state === 'running' || jobInfo?.state === 'queued'
          const isFailed = jobInfo?.state === 'failed' || jobInfo?.state === 'interrupted'
          const hasVideo = Boolean(videoUrlByDir[dir])
          const isFocused = currentDir === dir
          const isRowAnimated = animatedSet.has(dir)
          const dirVersions = versionsByDir[dir] ?? []

          return (
            <div
              key={dir}
              className={`pf-deferred-matrix-row flex min-w-[540px] items-center gap-2.5 rounded-lg border p-2 transition-colors ${
                isFocused
                  ? 'border-cyan-400/50 bg-cyan-950/15'
                  : 'border-slate-800/80 bg-[#0D111A] hover:border-slate-700'
              }`}
            >
              {/* Row Thumbnail & Controls */}
              <div className="flex w-48 shrink-0 items-center gap-2">
                <button
                  type="button"
                  onClick={() => onFocusDir(dir)}
                  aria-label={`预览 ${dir} 方向`}
                  className={`flex h-12 w-12 shrink-0 cursor-pointer items-center justify-center rounded-md border pixel-checker-sm ${
                    isFocused
                      ? 'border-cyan-400 ring-1 ring-cyan-400/35'
                      : 'border-slate-700/80 hover:border-cyan-500/50'
                  }`}
                >
                  <AnimatedRowThumb
                    canvases={rowCanvases}
                    playing={matrixPlaying && isRowAnimated}
                    subscribeTick={subscribeTick}
                    size={44}
                    smooth={isHdSmooth}
                  />
                </button>

                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1">
                    <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] font-bold text-cyan-300">
                      {dir}
                    </span>
                    <span className="truncate text-[11px] font-medium text-slate-200">
                      {DIRECTION_LABELS_ZH[dir].split(' ')[0]}
                    </span>
                    {isRunning && (
                      <Loader2 className="h-3 w-3 shrink-0 animate-spin text-cyan-300" aria-hidden="true" />
                    )}
                    {isFailed && (
                      <AlertTriangle
                        className="h-3 w-3 shrink-0 text-rose-400"
                        aria-hidden="true"
                      />
                    )}
                    {!isRowAnimated && !isRunning && (
                      <span className="shrink-0 rounded bg-slate-800 px-1 py-0.5 text-[9px] text-slate-400">
                        静态
                      </span>
                    )}
                  </div>

                  {mirroredFrom ? (
                    <span className="mt-1 inline-flex items-center gap-1 text-[10px] text-slate-400">
                      <FlipHorizontal2 className="h-2.5 w-2.5" aria-hidden="true" />
                      <span>镜像 {mirroredFrom}</span>
                    </span>
                  ) : (
                    <div className="mt-1 flex flex-wrap items-center gap-1">
                      <button
                        type="button"
                        disabled={isRunning || apiKeyMissing}
                        title={apiKeyMissing ? '配置 API Key 后可用' : undefined}
                        onClick={() => void onGenerateDir(dir)}
                        className="inline-flex cursor-pointer items-center gap-0.5 rounded border border-slate-700/80 bg-[#111622] px-1.5 py-0.5 text-[10px] text-slate-300 hover:border-cyan-400/50 hover:text-cyan-200 disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        <RefreshCw className="h-2.5 w-2.5" aria-hidden="true" />
                        <span>{isFailed ? '重试' : '重刷'}</span>
                      </button>
                      {dirVersions.length > 0 && (
                        <VersionQuickPopover
                          entries={dirVersions}
                          activeVersionId={activeVersionIdsByDir[dir]}
                          panelTitle={`${actionLabel} · ${dir} 版本`}
                          compact
                          align="start"
                          disabled={isRunning}
                          onActivate={(e) => onActivateVersion(e.id)}
                          onToggleStar={(e, s) => onToggleStarVersion(e.id, s)}
                          onDelete={(e) => onDeleteVersion(e.id)}
                        />
                      )}
                      {hasVideo ? (
                        <button
                          type="button"
                          onClick={() => onOpenTrimmer(dir)}
                          title="去 ④ 精修裁剪重抽帧 ($0)"
                          className="inline-flex cursor-pointer items-center gap-0.5 rounded border border-emerald-500/35 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] text-emerald-200 hover:bg-emerald-500/20"
                        >
                          <Scissors className="h-2.5 w-2.5" aria-hidden="true" />
                          <span>重抽</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => onImportVideo(dir)}
                          className="inline-flex cursor-pointer items-center gap-0.5 rounded border border-slate-800 bg-[#111622] px-1.5 py-0.5 text-[10px] text-slate-400 hover:text-slate-200"
                        >
                          <Upload className="h-2.5 w-2.5" aria-hidden="true" />
                          <span>MP4</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>

              {/* Per-frame Cells */}
              <div
                className="grid flex-1 gap-1"
                style={{
                  gridTemplateColumns: `repeat(${frameCount}, minmax(${frameCount >= 8 ? 42 : 52}px, 1fr))`,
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
                      aria-label={`精修 ${dir} 第 ${fIdx + 1} 帧`}
                      onClick={() => onEditFrame(dir, fIdx)}
                      title={`点击进入 ④ 精修：${dir} 第 ${fIdx + 1} 帧`}
                      className="group relative flex cursor-pointer flex-col items-center justify-center rounded-md border border-slate-800/90 p-1 transition-colors hover:border-cyan-400/60 pixel-checker-sm"
                    >
                      <PixelCanvas
                        buffer={frameBuf}
                        displaySize={frameCount >= 8 ? 38 : 46}
                        smooth={isHdSmooth}
                      />
                      <span className="mt-0.5 font-mono text-[9px] text-slate-400 tabular-nums">
                        F{fIdx + 1}
                        {hasOffset ? '*' : ''}
                      </span>
                      <span
                        aria-hidden="true"
                        className="pointer-events-none absolute top-0.5 right-0.5 rounded bg-slate-950/85 p-0.5 text-cyan-300 opacity-0 transition-opacity group-hover:opacity-100"
                      >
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
  )
}
