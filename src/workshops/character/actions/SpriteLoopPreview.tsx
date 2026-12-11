import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import {
  Compass,
  Download,
  Film,
  Loader2,
  Pause,
  Play,
  RotateCw,
  Scissors,
  Upload,
} from 'lucide-react'
import {
  DIRECTION_LABELS_ZH,
  MIRROR_SOURCE,
  MOTION_RENDER_STYLE_LABELS_ZH,
  type ActionType,
  type Direction8,
  type DirectionMode,
  type MotionClipMeta,
  type MotionRenderStyle,
  type PerspectiveMode,
} from '@shared/types'
import type { SkeletonClip } from '@shared/skeletonCore'
import type { PixelBuffer } from '@shared/pixelCore'
import { PixelCanvas } from '@/components/PixelCanvas'
import { loadCachedSkeletonClip } from '@/lib/skeletonClipCache'

const Puppet3DCanvas = lazy(() =>
  import('@/components/Puppet3DCanvas').then((m) => ({ default: m.Puppet3DCanvas }))
)

export type LoopPreviewTab = 'loop' | 'live3d' | 'video'
type VideoSubMode = 'ai' | 'template' | 'compare'

export interface SpriteLoopPreviewProps {
  characterSlug: string
  activeAction: ActionType
  actionLabel: string
  activeMotionMeta: MotionClipMeta | null
  direction: Direction8
  directionMode: DirectionMode
  perspective: PerspectiveMode
  motionRenderStyle: MotionRenderStyle
  onMotionRenderStyleChange: (style: MotionRenderStyle) => void
  frames: PixelBuffer[]
  isAnimatedDir: boolean
  fps: number
  onFpsChange: (fps: number) => void
  isHdSmooth: boolean
  footMarginPx: number
  videoUrl: string | null
  onImportVideo: (dir: Direction8) => void
  onOpenTrimmer: (dir: Direction8) => void
}

function TemplateVideoBox({
  src,
  badge,
  isOpenPose,
}: {
  src: string
  badge: string
  isOpenPose: boolean
}) {
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    setFailed(false)
  }, [src])

  return (
    <div
      className={`relative flex aspect-video w-full items-center justify-center overflow-hidden rounded-lg border border-slate-800 ${
        isOpenPose ? 'bg-black' : 'bg-[#E2E8F0]'
      }`}
    >
      <span className="pointer-events-none absolute top-2 left-2 z-10 rounded bg-slate-950/85 px-2 py-0.5 font-mono text-[10px] font-semibold text-amber-300">
        {badge}
      </span>
      {failed ? (
        <span className="text-xs text-rose-300">3D 参考视频加载失败</span>
      ) : (
        <video
          key={src}
          src={src}
          controls
          loop
          autoPlay
          muted
          playsInline
          onError={() => setFailed(true)}
          className="h-full w-full object-contain"
        />
      )}
    </div>
  )
}

/**
 * Single-direction sprite loop preview + 3D skeleton reference + AI original video viewer
 * for Step ③ `ActionsStep`. Uses a clean lightweight timer for frame index without any
 * duplicate Playtest WASD rAF loop (WASD playtest lives exclusively in Step ⑤ `PlaytestStep`).
 */
export function SpriteLoopPreview({
  characterSlug,
  activeAction,
  actionLabel,
  activeMotionMeta,
  direction,
  directionMode,
  perspective,
  motionRenderStyle,
  onMotionRenderStyleChange,
  frames,
  isAnimatedDir,
  fps,
  onFpsChange,
  isHdSmooth,
  footMarginPx,
  videoUrl,
  onImportVideo,
  onOpenTrimmer,
}: SpriteLoopPreviewProps) {
  const [tab, setTab] = useState<LoopPreviewTab>('loop')
  const [playing, setPlaying] = useState(true)
  const [frameIdx, setFrameIdx] = useState(0)
  const [videoSubMode, setVideoSubMode] = useState<VideoSubMode>('ai')

  // Live 3D skeleton state
  const [live3dClip, setLive3dClip] = useState<SkeletonClip | null>(null)
  const [live3dLoading, setLive3dLoading] = useState(false)
  const [live3dError, setLive3dError] = useState<string | null>(null)
  const [live3dSpeed, setLive3dSpeed] = useState(1)
  const [live3dTurntable, setLive3dTurntable] = useState(false)
  const [live3dScrub, setLive3dScrub] = useState<number | null>(null)
  const [live3dTime, setLive3dTime] = useState({ t: 0, dur: 1 })
  const containerRef = useRef<HTMLDivElement>(null)

  const effectiveVideoDir: Direction8 =
    directionMode === 'mirror_5' && MIRROR_SOURCE[direction] ? MIRROR_SOURCE[direction]! : direction
  const templateVideoUrl = `/api/motions/${encodeURIComponent(activeAction)}/template-video?direction=${effectiveVideoDir}&perspective=${perspective}&style=${motionRenderStyle}&yaw=${activeMotionMeta?.yawOffsetDeg ?? 0}&v=5`

  useEffect(() => {
    setFrameIdx(0)
  }, [activeAction, direction, frames.length])

  useEffect(() => {
    if (tab !== 'loop' || !playing || !isAnimatedDir || frames.length <= 1) return
    const ms = Math.max(50, Math.round(1000 / Math.max(1, fps)))
    const id = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return
      setFrameIdx((idx) => (idx + 1) % frames.length)
    }, ms)
    return () => window.clearInterval(id)
  }, [tab, playing, isAnimatedDir, frames.length, fps])

  useEffect(() => {
    if (tab !== 'live3d' || !activeMotionMeta) return
    let cancelled = false
    setLive3dLoading(true)
    setLive3dError(null)
    void loadCachedSkeletonClip(activeMotionMeta)
      .then((clip) => {
        if (!cancelled) setLive3dClip(clip)
      })
      .catch((err) => {
        if (!cancelled) {
          setLive3dClip(null)
          setLive3dError(err instanceof Error ? err.message : String(err))
        }
      })
      .finally(() => {
        if (!cancelled) setLive3dLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [tab, activeMotionMeta])

  const activeBuf = frames[frameIdx % Math.max(1, frames.length)] ?? null
  const loopMode = activeMotionMeta?.loopMode ?? (activeAction === 'death' ? 'oneshot_hold' : 'loop')

  return (
    <div
      ref={containerRef}
      className="space-y-3 rounded-xl border border-slate-800/90 bg-[#111622] p-3.5"
    >
      {/* Header Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          role="tablist"
          aria-label="动作预览模式"
          className="inline-flex items-center gap-0.5 rounded-lg border border-slate-800 bg-[#0D111A] p-0.5 text-xs"
        >
          {(
            [
              { id: 'loop', label: '单向循环' },
              { id: 'live3d', label: '3D 骨骼参考' },
              { id: 'video', label: 'AI 原视频' },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              onClick={() => setTab(item.id)}
              className={`cursor-pointer rounded-md px-2.5 py-1 font-medium transition-colors ${
                tab === item.id
                  ? 'bg-cyan-500/18 text-cyan-200'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2 text-xs">
          {tab === 'loop' && (
            <>
              <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                {direction} · {DIRECTION_LABELS_ZH[direction].split(' ')[0]} ·{' '}
                {isAnimatedDir ? `F${(frameIdx % Math.max(1, frames.length)) + 1}/${frames.length}` : '静态锚点'}
              </span>
              <button
                type="button"
                onClick={() => setPlaying((p) => !p)}
                className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-700/80 bg-[#0D111A] px-2 py-1 text-[11px] text-slate-200 hover:bg-slate-800"
              >
                {playing ? (
                  <Pause className="h-3 w-3 text-cyan-300" aria-hidden="true" />
                ) : (
                  <Play className="h-3 w-3 text-cyan-300" aria-hidden="true" />
                )}
                <span>{playing ? '暂停' : '播放'}</span>
              </button>
            </>
          )}
          {tab === 'live3d' && (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setPlaying((p) => !p)}
                className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-700 bg-[#0D111A] px-2 py-1 text-[11px] text-slate-200"
              >
                {playing ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
                <span>{playing ? '暂停' : '播放'}</span>
              </button>
              <button
                type="button"
                onClick={() => setLive3dTurntable((v) => !v)}
                className={`inline-flex cursor-pointer items-center gap-1 rounded-md border px-2 py-1 text-[11px] ${
                  live3dTurntable
                    ? 'border-cyan-400/50 bg-cyan-500/15 text-cyan-200'
                    : 'border-slate-700 bg-[#0D111A] text-slate-300'
                }`}
              >
                <RotateCw className="h-3 w-3" aria-hidden="true" />
                <span>自转</span>
              </button>
            </div>
          )}
          {tab === 'video' && (
            <div className="inline-flex items-center rounded-md border border-slate-800 bg-[#0D111A] p-0.5 text-[11px]">
              {(
                [
                  { id: 'ai', label: 'AI 视频' },
                  { id: 'template', label: '3D 参考' },
                  { id: 'compare', label: '对比' },
                ] as const
              ).map((sub) => (
                <button
                  key={sub.id}
                  type="button"
                  aria-pressed={videoSubMode === sub.id}
                  onClick={() => setVideoSubMode(sub.id)}
                  className={`cursor-pointer rounded px-2 py-0.5 font-medium ${
                    videoSubMode === sub.id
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
      {tab === 'loop' && (
        <div className="space-y-2.5">
          <div className="flex min-h-[210px] items-center justify-center rounded-lg border border-slate-800 pixel-checker p-4">
            {activeBuf ? (
              <PixelCanvas
                buffer={activeBuf}
                displaySize={180}
                smooth={isHdSmooth}
                showBaseline
                footMarginPx={footMarginPx}
              />
            ) : (
              <span className="text-xs text-slate-500">当前方向暂无可预览帧</span>
            )}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-800/80 bg-[#0D111A] px-3 py-2 text-xs">
            <div className="flex flex-1 items-center gap-2.5">
              <label htmlFor="loop-preview-fps" className="shrink-0 text-[11px] text-slate-400">
                帧率 (FPS)
              </label>
              <input
                id="loop-preview-fps"
                type="range"
                min={4}
                max={16}
                value={fps}
                onChange={(e) => onFpsChange(Number(e.target.value))}
                className="max-w-[160px] flex-1"
              />
              <span className="font-mono text-[11px] text-cyan-300 tabular-nums">{fps}</span>
            </div>
            <div className="flex items-center gap-1.5">
              {videoUrl && (
                <button
                  type="button"
                  onClick={() => onOpenTrimmer(effectiveVideoDir)}
                  className="inline-flex cursor-pointer items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/12 px-2 py-1 text-[11px] text-emerald-200 hover:bg-emerald-500/20"
                >
                  <Scissors className="h-3 w-3" aria-hidden="true" />
                  <span>去裁剪抽帧</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => onImportVideo(effectiveVideoDir)}
                className="inline-flex cursor-pointer items-center gap-1 rounded border border-slate-700 bg-[#111622] px-2 py-1 text-[11px] text-slate-300 hover:text-white"
              >
                <Upload className="h-3 w-3" aria-hidden="true" />
                <span>导入 MP4</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {tab === 'live3d' && (
        <div className="space-y-2.5">
          <div className="relative overflow-hidden rounded-lg border border-slate-800 bg-[#070A10]">
            {live3dError ? (
              <div className="flex aspect-video items-center justify-center p-4 text-xs text-rose-200">
                {live3dError}
              </div>
            ) : !activeMotionMeta ? (
              <div className="flex aspect-video flex-col items-center justify-center gap-2 p-4 text-xs text-slate-400">
                <Compass className="h-5 w-5 text-slate-500" aria-hidden="true" />
                <span>3D 动作模板未载入</span>
              </div>
            ) : (
              <Suspense
                fallback={
                  <div className="flex aspect-video items-center justify-center">
                    <Loader2 className="h-5 w-5 animate-spin text-cyan-400" />
                  </div>
                }
              >
                <Puppet3DCanvas
                  clip={live3dClip}
                  direction={direction}
                  perspective={perspective}
                  renderStyle={motionRenderStyle}
                  yawOffsetDeg={activeMotionMeta.yawOffsetDeg ?? 0}
                  loopMode={loopMode}
                  playing={playing}
                  speed={live3dSpeed}
                  autoTurntable={live3dTurntable}
                  width={640}
                  height={360}
                  scrubNorm={live3dScrub}
                  onTimeUpdate={(t, dur) => setLive3dTime({ t, dur })}
                  className="block h-auto w-full"
                />
                {live3dLoading && (
                  <div className="absolute inset-0 flex items-center justify-center bg-slate-950/60">
                    <Loader2 className="h-5 w-5 animate-spin text-cyan-400" />
                  </div>
                )}
              </Suspense>
            )}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-[#0D111A] px-3 py-2 text-[11px]">
            <div className="inline-flex rounded border border-slate-800 bg-[#111622] p-0.5">
              {(
                [
                  { id: 'openpose', label: 'OpenPose' },
                  { id: 'clay_mannequin', label: '3D 素模' },
                ] as const
              ).map((st) => (
                <button
                  key={st.id}
                  type="button"
                  onClick={() => onMotionRenderStyleChange(st.id)}
                  className={`cursor-pointer rounded px-2 py-0.5 font-medium ${
                    motionRenderStyle === st.id
                      ? 'bg-cyan-500/20 text-cyan-200'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {st.label}
                </button>
              ))}
            </div>
            <div className="flex flex-1 items-center gap-2">
              <input
                type="range"
                aria-label="拖动 3D 动作时间轴"
                min={0}
                max={1000}
                value={Math.round(
                  (live3dScrub !== null
                    ? live3dScrub
                    : live3dTime.t / Math.max(0.1, live3dTime.dur)) * 1000
                )}
                onChange={(e) => {
                  setPlaying(false)
                  setLive3dScrub(Number(e.target.value) / 1000)
                }}
                className="flex-1"
              />
              <span className="font-mono text-slate-400 tabular-nums">
                {live3dTime.t.toFixed(2)}s
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="text-slate-400">倍速</span>
              <input
                type="range"
                aria-label="3D 预览倍速"
                min={0.4}
                max={1.6}
                step={0.1}
                value={live3dSpeed}
                onChange={(e) => setLive3dSpeed(Number(e.target.value))}
                className="w-16"
              />
              <span className="w-8 font-mono text-cyan-300 tabular-nums">
                {live3dSpeed.toFixed(1)}x
              </span>
            </div>
          </div>
        </div>
      )}

      {tab === 'video' && (
        <div className="space-y-2.5">
          {videoSubMode === 'compare' ? (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div className="relative flex aspect-video items-center justify-center overflow-hidden rounded-lg border border-slate-800 bg-black">
                <span className="pointer-events-none absolute top-2 left-2 z-10 rounded bg-slate-950/85 px-2 py-0.5 font-mono text-[10px] font-semibold text-cyan-300">
                  AI 原视频 · {effectiveVideoDir}
                </span>
                {videoUrl ? (
                  <video
                    key={videoUrl}
                    src={videoUrl}
                    controls
                    loop
                    autoPlay
                    muted
                    playsInline
                    className="h-full w-full object-contain"
                  />
                ) : (
                  <span className="text-xs text-slate-500">暂无 AI 原视频</span>
                )}
              </div>
              <TemplateVideoBox
                src={templateVideoUrl}
                badge={`${MOTION_RENDER_STYLE_LABELS_ZH[motionRenderStyle]} · ${effectiveVideoDir}`}
                isOpenPose={motionRenderStyle === 'openpose'}
              />
            </div>
          ) : videoSubMode === 'template' ? (
            <TemplateVideoBox
              src={templateVideoUrl}
              badge={`720p ${MOTION_RENDER_STYLE_LABELS_ZH[motionRenderStyle]} · ${actionLabel} · ${effectiveVideoDir}`}
              isOpenPose={motionRenderStyle === 'openpose'}
            />
          ) : videoUrl ? (
            <div className="relative aspect-video w-full overflow-hidden rounded-lg border border-slate-800 bg-black">
              <span className="pointer-events-none absolute top-2 left-2 z-10 rounded bg-slate-950/85 px-2 py-0.5 font-mono text-[10px] font-semibold text-cyan-300">
                AI 原视频 · {actionLabel} · {effectiveVideoDir}
              </span>
              <video
                key={videoUrl}
                src={videoUrl}
                controls
                loop
                autoPlay
                muted
                playsInline
                className="h-full w-full object-contain"
              />
            </div>
          ) : (
            <div className="flex aspect-video flex-col items-center justify-center gap-2 rounded-lg border border-slate-800 bg-[#090D16] p-4 text-center text-xs text-slate-400">
              <Film className="h-5 w-5 text-slate-500" aria-hidden="true" />
              <p>方向 {effectiveVideoDir} 暂无 AI 原视频，可切「3D 参考」预览或导入本地 MP4。</p>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            {videoUrl && (
              <>
                <a
                  href={videoUrl}
                  download={`${characterSlug}_${activeAction}_${effectiveVideoDir.toLowerCase()}.mp4`}
                  className="inline-flex items-center gap-1 rounded border border-cyan-500/40 bg-cyan-500/12 px-2.5 py-1 text-cyan-200 hover:bg-cyan-500/20"
                >
                  <Download className="h-3 w-3" aria-hidden="true" />
                  <span>下载原视频</span>
                </a>
                <button
                  type="button"
                  onClick={() => onOpenTrimmer(effectiveVideoDir)}
                  className="inline-flex cursor-pointer items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/12 px-2.5 py-1 text-emerald-200 hover:bg-emerald-500/20"
                >
                  <Scissors className="h-3 w-3" aria-hidden="true" />
                  <span>去裁剪抽帧 ($0)</span>
                </button>
              </>
            )}
            <a
              href={`${templateVideoUrl}&download=1`}
              download={`${activeAction}_${effectiveVideoDir}_${motionRenderStyle}.mp4`}
              className="inline-flex items-center gap-1 rounded border border-slate-700 bg-[#0D111A] px-2.5 py-1 text-slate-300 hover:text-white"
            >
              <Download className="h-3 w-3" aria-hidden="true" />
              <span>下载 3D 参考</span>
            </a>
            <button
              type="button"
              onClick={() => onImportVideo(effectiveVideoDir)}
              className="inline-flex cursor-pointer items-center gap-1 rounded border border-slate-700 bg-[#0D111A] px-2.5 py-1 text-slate-300 hover:text-white"
            >
              <Upload className="h-3 w-3" aria-hidden="true" />
              <span>{videoUrl ? '替换 MP4' : '导入 MP4'}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
