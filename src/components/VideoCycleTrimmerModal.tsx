import { useEffect, useMemo, useState } from 'react'
import { Check, Film, Loader2, Sparkles, X } from 'lucide-react'
import {
  DIRECTION_LABELS_ZH,
  type ChromaKeyColor,
  type Direction8,
  type PixelProcessConfig,
  type WalkFrameCount,
} from '@shared/types'
import { processSpriteBatch, type PixelBuffer } from '@/lib/pixelCore'
import { extractFramesDetailedFromVideoSource } from '@/lib/videoFrameExtractor'
import { PixelCanvas } from './PixelCanvas'

interface VideoCycleTrimmerModalProps {
  open: boolean
  direction: Direction8
  videoUrl: string
  initialFrameCount: WalkFrameCount
  initialStartNorm?: number
  initialPeriodNorm?: number
  chromaHex: ChromaKeyColor
  processConfig: PixelProcessConfig
  fps: number
  onClose: () => void
  onApply: (
    direction: Direction8,
    rawFrames: PixelBuffer[],
    frameCount: WalkFrameCount,
    windowMeta: { startNorm: number; periodNorm: number }
  ) => void
}

export function VideoCycleTrimmerModal({
  open,
  direction,
  videoUrl,
  initialFrameCount,
  initialStartNorm = 0.12,
  initialPeriodNorm = 0.48,
  chromaHex,
  processConfig,
  fps,
  onClose,
  onApply,
}: VideoCycleTrimmerModalProps) {
  const [frameCount, setFrameCount] = useState<WalkFrameCount>(initialFrameCount)
  const [startNorm, setStartNorm] = useState<number>(initialStartNorm)
  const [periodNorm, setPeriodNorm] = useState<number>(initialPeriodNorm)
  const [durationSec, setDurationSec] = useState<number>(3)
  const [rawPreviewFrames, setRawPreviewFrames] = useState<PixelBuffer[]>([])
  const [extracting, setExtracting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)

  useEffect(() => {
    if (!open) return
    setFrameCount(initialFrameCount)
    setStartNorm(initialStartNorm)
    setPeriodNorm(initialPeriodNorm)
  }, [open, initialFrameCount, initialStartNorm, initialPeriodNorm])

  // Auto-run preview extraction when modal opens or sliders/count change (debounced 140ms)
  useEffect(() => {
    if (!open || !videoUrl) return
    let cancelled = false
    const timer = window.setTimeout(async () => {
      setExtracting(true)
      setError(null)
      try {
        const res = await extractFramesDetailedFromVideoSource(videoUrl, frameCount, {
          autoDetectCycle: false,
          chromaHex,
          windowStartNorm: startNorm,
          windowPeriodNorm: periodNorm,
        })
        if (!cancelled) {
          setDurationSec(res.durationSec)
          setRawPreviewFrames(res.frames)
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err))
      } finally {
        if (!cancelled) setExtracting(false)
      }
    }, 140)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [open, videoUrl, frameCount, startNorm, periodNorm, chromaHex])

  // Live animation loop for preview canvas
  useEffect(() => {
    if (!open || rawPreviewFrames.length === 0) return
    const ms = Math.max(50, Math.round(1000 / Math.max(1, fps)))
    const id = window.setInterval(() => {
      setTick((t) => (t + 1) % rawPreviewFrames.length)
    }, ms)
    return () => window.clearInterval(id)
  }, [open, rawPreviewFrames.length, fps])

  const processedPreviewFrames = useMemo(() => {
    if (rawPreviewFrames.length === 0) return []
    const res = processSpriteBatch(rawPreviewFrames, {
      ...processConfig,
      chromaHex: processConfig.chromaHex === 'auto' ? chromaHex : processConfig.chromaHex,
    })
    return res.frames
  }, [rawPreviewFrames, processConfig, chromaHex])

  const handleAutoDetectSsm = async () => {
    setExtracting(true)
    setError(null)
    try {
      const res = await extractFramesDetailedFromVideoSource(videoUrl, frameCount, {
        autoDetectCycle: true,
        chromaHex,
      })
      setDurationSec(res.durationSec)
      setStartNorm(Number(res.windowStartNorm.toFixed(2)))
      setPeriodNorm(Number(res.windowPeriodNorm.toFixed(2)))
      setRawPreviewFrames(res.frames)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setExtracting(false)
    }
  }

  if (!open) return null

  const startSec = (startNorm * durationSec).toFixed(2)
  const endSec = (Math.min(0.98, startNorm + periodNorm) * durationSec).toFixed(2)
  const spanSec = (periodNorm * durationSec).toFixed(2)
  const animBuf = processedPreviewFrames[tick % Math.max(1, processedPreviewFrames.length)] ?? null

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="原视频循环区间微调器"
    >
      <div className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-700/90 bg-[#111622] shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-indigo-400/35 bg-indigo-500/15">
              <Film className="h-4 w-4 text-indigo-300" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-white">
                视频循环区间微调 · {direction} ({DIRECTION_LABELS_ZH[direction]})
              </h2>
              <p className="text-[11px] text-slate-400">
                本地零费用（$0）实时重抽帧，拖动起止点或切换帧数即可把步态循环调到最丝滑
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭窗口"
            className="cursor-pointer rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="grid flex-1 grid-cols-1 gap-5 overflow-y-auto p-5 lg:grid-cols-12">
          {/* Left: Source Video + Live Extracted Pixel Loop */}
          <div className="space-y-4 lg:col-span-6">
            <div className="space-y-1.5">
              <span className="text-[11px] font-semibold text-slate-400">原始循环视频</span>
              <div className="overflow-hidden rounded-xl border border-slate-800 bg-black">
                <video
                  src={videoUrl}
                  controls
                  loop
                  autoPlay
                  muted
                  playsInline
                  className="max-h-48 w-full object-contain"
                />
              </div>
            </div>

            <div className="flex items-center gap-4 rounded-xl border border-slate-800 bg-[#0B0E14] p-4">
              <div className="flex h-28 w-28 shrink-0 items-center justify-center rounded-xl border border-cyan-500/35 pixel-checker">
                {extracting ? (
                  <Loader2 className="h-6 w-6 animate-spin text-cyan-400" />
                ) : (
                  <PixelCanvas buffer={animBuf} displaySize={104} />
                )}
              </div>
              <div className="space-y-1.5 text-xs">
                <div className="font-semibold text-white">实时像素循环预览</div>
                <div className="font-mono text-[11px] text-cyan-300">
                  区间：{startSec}s → {endSec}s（周期 {spanSec}s）
                </div>
                <p className="text-[11px] leading-relaxed text-slate-400">
                  观察左侧人物脚步：如果结尾回跳到第 1 帧有轻微卡顿，微调「循环周期长度」直到接缝完全平滑。
                </p>
              </div>
            </div>
          </div>

          {/* Right: Sliders + Frame Strip Preview */}
          <div className="space-y-4 lg:col-span-6">
            <div className="space-y-3 rounded-xl border border-slate-800 bg-[#0B0E14] p-4">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-200">抽取帧数</span>
                <button
                  type="button"
                  disabled={extracting}
                  onClick={() => void handleAutoDetectSsm()}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-indigo-400/40 bg-indigo-500/15 px-2.5 py-1 text-[11px] font-semibold text-indigo-200 transition hover:bg-indigo-500/25 disabled:opacity-50"
                >
                  <Sparkles className="h-3 w-3" />
                  SSM 智能重找单周期
                </button>
              </div>

              <div className="grid grid-cols-3 gap-2">
                {([4, 6, 8] as WalkFrameCount[]).map((cnt) => (
                  <button
                    key={cnt}
                    type="button"
                    onClick={() => setFrameCount(cnt)}
                    className={`cursor-pointer rounded-lg border py-1.5 font-mono text-xs font-semibold transition ${
                      frameCount === cnt
                        ? 'border-cyan-400/60 bg-cyan-500/15 text-cyan-200'
                        : 'border-slate-800 bg-[#111622] text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {cnt} 帧
                  </button>
                ))}
              </div>

              {/* Start Slider */}
              <div className="space-y-1">
                <div className="flex justify-between text-[11px]">
                  <span className="text-slate-400">起始时间偏移</span>
                  <span className="font-mono text-cyan-300">
                    {startSec}s ({Math.round(startNorm * 100)}%)
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={0.7}
                  step={0.01}
                  value={startNorm}
                  onChange={(e) => {
                    const nextStart = Number(e.target.value)
                    setStartNorm(nextStart)
                    if (nextStart + periodNorm > 0.98) {
                      setPeriodNorm(Math.max(0.15, Number((0.98 - nextStart).toFixed(2))))
                    }
                  }}
                  className="w-full accent-cyan-400"
                />
              </div>

              {/* Period Slider */}
              <div className="space-y-1">
                <div className="flex justify-between text-[11px]">
                  <span className="text-slate-400">单圈步态周期长度</span>
                  <span className="font-mono text-cyan-300">
                    {spanSec}s ({Math.round(periodNorm * 100)}%)
                  </span>
                </div>
                <input
                  type="range"
                  min={0.18}
                  max={Math.max(0.25, Number((0.98 - startNorm).toFixed(2)))}
                  step={0.01}
                  value={periodNorm}
                  onChange={(e) => setPeriodNorm(Number(e.target.value))}
                  className="w-full accent-cyan-400"
                />
              </div>

              {/* Visual Timeline Bar */}
              <div className="relative h-3 w-full overflow-hidden rounded-full bg-slate-800">
                <div
                  className="absolute top-0 bottom-0 rounded-full bg-gradient-to-r from-cyan-400 to-indigo-400"
                  style={{
                    left: `${Math.round(startNorm * 100)}%`,
                    width: `${Math.round(Math.min(1 - startNorm, periodNorm) * 100)}%`,
                  }}
                />
              </div>
            </div>

            {/* Extracted Frame Strip Preview */}
            <div className="space-y-2 rounded-xl border border-slate-800 bg-[#0B0E14] p-3.5">
              <div className="flex items-center justify-between text-[11px] text-slate-400">
                <span>预览抽出的 {frameCount} 帧序列</span>
                {extracting && <span className="text-cyan-300">重抽中...</span>}
              </div>
              <div
                className="grid gap-1.5"
                style={{ gridTemplateColumns: `repeat(${Math.min(frameCount, 8)}, minmax(0, 1fr))` }}
              >
                {processedPreviewFrames.map((buf, idx) => (
                  <div
                    key={idx}
                    className={`flex flex-col items-center rounded-lg border p-1 pixel-checker-sm ${
                      tick === idx ? 'border-cyan-400 bg-cyan-500/10' : 'border-slate-800'
                    }`}
                  >
                    <PixelCanvas buffer={buf} displaySize={48} />
                    <span className="mt-0.5 font-mono text-[9px] text-slate-500">F{idx + 1}</span>
                  </div>
                ))}
              </div>
            </div>

            {error && (
              <div className="rounded-lg border border-rose-500/35 bg-rose-950/40 p-2.5 text-xs text-rose-200">
                {error}
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2.5 border-t border-slate-800 px-5 py-3.5">
          <button
            type="button"
            onClick={onClose}
            className="cursor-pointer rounded-xl border border-slate-700 px-4 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800"
          >
            取消
          </button>
          <button
            type="button"
            disabled={extracting || rawPreviewFrames.length === 0}
            onClick={() => {
              onApply(direction, rawPreviewFrames, frameCount, { startNorm, periodNorm })
              onClose()
            }}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-gradient-to-r from-cyan-400 to-emerald-400 px-5 py-2 text-xs font-bold text-slate-950 transition hover:brightness-110 disabled:opacity-50"
          >
            <Check className="h-3.5 w-3.5" />
            应用到 {direction} 方向（$0 零消耗）
          </button>
        </div>
      </div>
    </div>
  )
}
