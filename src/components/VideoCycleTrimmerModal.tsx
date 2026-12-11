import { useEffect, useMemo, useState } from 'react'
import { Check, Film, Loader2, RotateCcw, Sparkles, X } from 'lucide-react'
import {
  DIRECTION_LABELS_ZH,
  type ChromaKeyColor,
  type Direction8,
  type MotionAmplitudeTier,
  type PixelProcessConfig,
  type WalkFrameCount,
} from '@shared/types'
import { processSpriteBatch, type PixelBuffer } from '@shared/pixelCore'
import {
  decodeCandidateFilmstripFromVideo,
  type CandidateFilmstripFrame,
} from '@/lib/videoFrameExtractor'
import { PixelCanvas } from './PixelCanvas'

interface VideoCycleTrimmerModalProps {
  open: boolean
  direction: Direction8
  actionLabel?: string
  amplitudeTier?: MotionAmplitudeTier
  /** Locked cross-action character body height in output pixels so loop preview matches Stage 1:1 */
  fixedTargetBodyPx?: number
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
    frameCount: number,
    windowMeta: { startNorm: number; periodNorm: number }
  ) => void
}

function buildUniformIndices(total: number, count: number, startNorm = 0.08, periodNorm = 0.65): number[] {
  if (total === 0) return []
  const safeCount = Math.max(2, Math.min(total, count))
  const startIdx = Math.max(0, Math.min(total - safeCount, Math.round(startNorm * total)))
  const span = Math.max(safeCount, Math.min(total - 1 - startIdx, Math.round(periodNorm * total)))
  const set = new Set<number>()
  const out: number[] = []
  for (let k = 0; k < safeCount; k++) {
    let idx = Math.min(total - 1, Math.round(startIdx + (k * span) / safeCount))
    while (set.has(idx) && idx < total - 1) idx++
    if (!set.has(idx)) {
      set.add(idx)
      out.push(idx)
    }
  }
  return out.sort((a, b) => a - b)
}

export function VideoCycleTrimmerModal({
  open,
  direction,
  actionLabel,
  amplitudeTier = 'moderate',
  fixedTargetBodyPx,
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
  const [candidates, setCandidates] = useState<CandidateFilmstripFrame[]>([])
  const [recommendedIndices, setRecommendedIndices] = useState<number[]>([])
  const [selectedIndices, setSelectedIndices] = useState<number[]>([])
  const [durationSec, setDurationSec] = useState<number>(3)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)

  const isHdSmooth = processConfig.outputMode === 'hd_smooth'

  // Decode 28 dense candidate frames ONCE when modal opens ($0 local browser decode)
  useEffect(() => {
    if (!open || !videoUrl) return
    let cancelled = false
    setLoading(true)
    setError(null)
    setTick(0)

    void decodeCandidateFilmstripFromVideo(videoUrl, {
      count: 28,
      chromaHex,
      amplitudeTier,
      targetPickCount: initialFrameCount,
    })
      .then((res) => {
        if (cancelled) return
        setCandidates(res.frames)
        setDurationSec(res.durationSec)
        setRecommendedIndices(res.recommendedIndices)
        if (res.recommendedIndices.length >= 2) {
          setSelectedIndices(res.recommendedIndices)
        } else {
          setSelectedIndices(
            buildUniformIndices(res.frames.length, initialFrameCount, initialStartNorm, initialPeriodNorm)
          )
        }
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [open, videoUrl, chromaHex, amplitudeTier, initialFrameCount, initialStartNorm, initialPeriodNorm])

  const selectedRawFrames = useMemo(
    () =>
      selectedIndices
        .map((idx) => candidates[idx]?.buffer)
        .filter((b): b is PixelBuffer => Boolean(b)),
    [selectedIndices, candidates]
  )

  const processedPreviewFrames = useMemo(() => {
    if (selectedRawFrames.length === 0) return []
    const res = processSpriteBatch(
      selectedRawFrames,
      {
        ...processConfig,
        chromaHex: processConfig.chromaHex === 'auto' ? chromaHex : processConfig.chromaHex,
      },
      undefined,
      { fixedTargetBodyPx }
    )
    return res.frames
  }, [selectedRawFrames, processConfig, chromaHex, fixedTargetBodyPx])

  // Live animation loop for preview canvas
  useEffect(() => {
    if (!open || processedPreviewFrames.length === 0) return
    const ms = Math.max(50, Math.round(1000 / Math.max(1, fps)))
    const id = window.setInterval(() => {
      setTick((t) => (t + 1) % processedPreviewFrames.length)
    }, ms)
    return () => window.clearInterval(id)
  }, [open, processedPreviewFrames.length, fps])

  const toggleFrameIndex = (idx: number) => {
    setSelectedIndices((prev) => {
      if (prev.includes(idx)) {
        return prev.filter((x) => x !== idx)
      }
      if (prev.length >= 16) return prev
      return [...prev, idx].sort((a, b) => a - b)
    })
  }

  const pickRecommended = () => {
    if (recommendedIndices.length >= 2) {
      setSelectedIndices([...recommendedIndices])
    }
  }

  const pickCalmOnly = () => {
    const calm = candidates.filter((c) => c.anchorDrift <= 0.16).map((c) => c.index)
    if (calm.length >= 2) {
      const target = Math.min(initialFrameCount, calm.length)
      const picked = Array.from({ length: target }, (_, k) => {
        const pos = Math.min(calm.length - 1, Math.round((k * (calm.length - 1)) / Math.max(1, target - 1)))
        return calm[pos]
      })
      setSelectedIndices(Array.from(new Set(picked)).sort((a, b) => a - b))
    } else {
      const sorted = [...candidates]
        .sort((a, b) => a.anchorDrift - b.anchorDrift)
        .slice(0, Math.min(initialFrameCount, candidates.length))
        .map((c) => c.index)
        .sort((a, b) => a - b)
      setSelectedIndices(sorted)
    }
  }

  if (!open) return null

  const activeLoopIdx = tick % Math.max(1, processedPreviewFrames.length)
  const animBuf = processedPreviewFrames[activeLoopIdx] ?? null
  const activePlayingCandidateIdx = selectedIndices[activeLoopIdx] ?? -1
  const firstSelected = selectedIndices.length > 0 ? candidates[selectedIndices[0]] : null
  const lastSelected =
    selectedIndices.length > 0 ? candidates[selectedIndices[selectedIndices.length - 1]] : null
  const startNormOut = firstSelected?.timeNorm ?? initialStartNorm
  const periodNormOut =
    firstSelected && lastSelected
      ? Math.max(0.08, Math.min(0.98 - startNormOut, lastSelected.timeNorm - firstSelected.timeNorm + 0.04))
      : initialPeriodNorm
  const selectedMaxDrift = selectedIndices.reduce(
    (mx, idx) => Math.max(mx, candidates[idx]?.anchorDrift ?? 0),
    0
  )

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="胶片条勾选式抽帧器"
    >
      <div className="flex max-h-[94vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-slate-700/90 bg-[#111622] shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-cyan-400/35 bg-cyan-500/15">
              <Film className="h-4 w-4 text-cyan-300" aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-white">
                胶片条勾选式抽帧器 · {actionLabel ? `${actionLabel} · ` : ''}
                {direction} ({DIRECTION_LABELS_ZH[direction]})
              </h2>
              <p className="text-[11px] text-slate-400">
                已将整段 {durationSec.toFixed(1)}s 原视频切出 28 张候选帧并智能预勾；直接点击下方任意胶片格即可增删微调（支持 2~16 帧非均匀节奏 · 本地 $0）
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭窗口"
            className="cursor-pointer rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          {/* Top Row: Left (Original MP4 + Live Looped Result) | Right (Selected Frame Strip + Presets) */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:col-span-6">
              <div className="space-y-1.5">
                <span className="text-[11px] font-semibold text-slate-400">原始 AI 视频</span>
                <div className="flex h-44 items-center justify-center overflow-hidden rounded-xl border border-slate-800 bg-black">
                  <video
                    src={videoUrl}
                    controls
                    loop
                    autoPlay
                    muted
                    playsInline
                    className="max-h-44 w-full object-contain"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-semibold text-slate-300">实时循环效果 ({fps} FPS)</span>
                  <span className="font-mono text-emerald-300 tabular-nums">
                    已选 {selectedIndices.length} 帧
                  </span>
                </div>
                <div className="flex h-44 flex-col items-center justify-center gap-2 rounded-xl border border-cyan-500/35 bg-[#0B0E14] p-2 pixel-checker">
                  {loading ? (
                    <div className="flex flex-col items-center gap-2 text-xs text-cyan-300">
                      <Loader2 className="h-6 w-6 animate-spin" aria-hidden="true" />
                      <span>正在拆解 28 帧胶片条…</span>
                    </div>
                  ) : animBuf ? (
                    <PixelCanvas
                      buffer={animBuf}
                      displaySize={132}
                      smooth={isHdSmooth}
                      showBaseline
                      footMarginPx={processConfig.footMarginPx}
                    />
                  ) : (
                    <span className="text-xs text-slate-500">请至少勾选 2 帧</span>
                  )}
                  {!loading && selectedIndices.length >= 2 && (
                    <div className="flex items-center gap-2 rounded bg-slate-950/85 px-2 py-0.5 font-mono text-[10px] text-slate-300 tabular-nums">
                      <span>
                        {(firstSelected?.timeSec ?? 0).toFixed(2)}s → {(lastSelected?.timeSec ?? 0).toFixed(2)}s
                      </span>
                      <span className="text-slate-600">·</span>
                      <span
                        className={
                          selectedMaxDrift <= 0.16
                            ? 'text-emerald-300'
                            : selectedMaxDrift <= 0.26
                              ? 'text-amber-300'
                              : 'text-rose-300'
                        }
                      >
                        最大漂移 {Math.round(selectedMaxDrift * 100)}%
                      </span>
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Right: Quick Presets + Selected Sequence Preview */}
            <div className="flex flex-col justify-between gap-3 rounded-xl border border-slate-800 bg-[#0B0E14] p-4 lg:col-span-6">
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-200">快捷预设勾选</span>
                  <div className="flex items-center gap-2 text-[10px] text-slate-400">
                    <span className="inline-flex items-center gap-1">
                      <span className="h-2 w-2 rounded-full bg-emerald-400" /> 稳态 (&lt;12%)
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="h-2 w-2 rounded-full bg-amber-400" /> 中幅
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="h-2 w-2 rounded-full bg-rose-400" /> 大漂移 (&gt;24%)
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    disabled={loading}
                    onClick={pickRecommended}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-cyan-400/45 bg-cyan-500/15 px-2.5 py-1 text-[11px] font-semibold text-cyan-200 transition hover:bg-cyan-500/25 disabled:opacity-50"
                  >
                    <Sparkles className="h-3 w-3" aria-hidden="true" />
                    <span>
                      {amplitudeTier === 'micro' ? '稳态微循环推荐' : 'SSM 智能周期推荐'} ({recommendedIndices.length}帧)
                    </span>
                  </button>
                  <button
                    type="button"
                    disabled={loading || candidates.length === 0}
                    onClick={pickCalmOnly}
                    title="只保留相对起始帧轮廓变化最小的稳态帧（特别适合去掉待机中突然飘起来的披风帧）"
                    className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-emerald-400/40 bg-emerald-500/12 px-2.5 py-1 text-[11px] font-medium text-emerald-200 transition hover:bg-emerald-500/22 disabled:opacity-50"
                  >
                    <span>只选稳态帧</span>
                  </button>
                  {([4, 6, 8] as const).map((cnt) => (
                    <button
                      key={cnt}
                      type="button"
                      disabled={loading || candidates.length === 0}
                      onClick={() => setSelectedIndices(buildUniformIndices(candidates.length, cnt))}
                      className="cursor-pointer rounded-lg border border-slate-700/80 bg-[#111622] px-2.5 py-1 font-mono text-[11px] text-slate-300 transition hover:border-slate-500 hover:text-white disabled:opacity-50"
                    >
                      均匀 {cnt} 帧
                    </button>
                  ))}
                  <button
                    type="button"
                    disabled={loading || selectedIndices.length === 0}
                    onClick={() => setSelectedIndices([])}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-slate-800 px-2 py-1 text-[11px] text-slate-400 transition hover:text-rose-300 disabled:opacity-40"
                  >
                    <RotateCcw className="h-3 w-3" aria-hidden="true" />
                    <span>清空</span>
                  </button>
                </div>
              </div>

              {/* Final Selected Sequence Strip */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[11px] text-slate-400">
                  <span>已选输出序列（点击可移除 · {selectedIndices.length}/16）</span>
                  {fixedTargetBodyPx && (
                    <span className="font-mono text-[10px] text-emerald-300/90 tabular-nums">
                      锁净高 {fixedTargetBodyPx}px
                    </span>
                  )}
                </div>
                <div className="flex min-h-[76px] items-center gap-1.5 overflow-x-auto rounded-lg border border-slate-800/80 bg-[#111622] p-2">
                  {processedPreviewFrames.length === 0 ? (
                    <span className="mx-auto text-[11px] text-slate-500">
                      在下方横排胶片条中点击帧即可加入序列
                    </span>
                  ) : (
                    processedPreviewFrames.map((buf, orderIdx) => {
                      const candIdx = selectedIndices[orderIdx]
                      return (
                        <button
                          key={`${candIdx}-${orderIdx}`}
                          type="button"
                          onClick={() => toggleFrameIndex(candIdx)}
                          title={`移除输出第 ${orderIdx + 1} 帧（来自胶片 #${candIdx + 1}）`}
                          className={`group relative flex shrink-0 cursor-pointer flex-col items-center rounded-lg border p-1 transition pixel-checker-sm ${
                            activeLoopIdx === orderIdx
                              ? 'border-cyan-400 bg-cyan-500/15'
                              : 'border-slate-800 hover:border-rose-400/60'
                          }`}
                        >
                          <PixelCanvas buffer={buf} displaySize={46} smooth={isHdSmooth} />
                          <span className="mt-0.5 font-mono text-[9px] text-slate-400 tabular-nums">
                            F{orderIdx + 1}
                          </span>
                        </button>
                      )
                    })
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* Bottom Full-Width Horizontal Filmstrip Picker Row */}
          <div className="space-y-2 rounded-xl border border-slate-800 bg-[#0B0E14] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-white">
                  全视频候选帧胶片条（共 {candidates.length} 帧）
                </span>
                <span className="text-[11px] text-slate-400">
                  左右滑动浏览全部切片，点击任意帧勾选或取消（亮绿勾 = 已入选最终序列）
                </span>
              </div>
              <span className="font-mono text-[11px] text-cyan-300 tabular-nums">
                已勾选：{selectedIndices.map((i) => `#${i + 1}`).join(', ') || '无'}
              </span>
            </div>

            {loading ? (
              <div className="flex h-28 items-center justify-center gap-2 text-xs text-slate-400">
                <Loader2 className="h-4 w-4 animate-spin text-cyan-400" aria-hidden="true" />
                <span>正在逐帧采样原视频并计算每帧轮廓稳态评分…</span>
              </div>
            ) : (
              <div
                role="listbox"
                aria-label="候选视频帧胶片条"
                aria-multiselectable="true"
                className="flex flex-nowrap gap-2 overflow-x-auto pb-2 pt-1"
              >
                {candidates.map((cand) => {
                  const orderIdx = selectedIndices.indexOf(cand.index)
                  const isSelected = orderIdx >= 0
                  const isPlayingNow = activePlayingCandidateIdx === cand.index
                  const dotClass =
                    cand.stability === 'calm'
                      ? 'bg-emerald-400'
                      : cand.stability === 'moderate'
                        ? 'bg-amber-400'
                        : 'bg-rose-400'
                  return (
                    <button
                      key={cand.index}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      onClick={() => toggleFrameIndex(cand.index)}
                      title={`#${cand.index + 1} · ${cand.timeSec.toFixed(2)}s · 相对首帧轮廓漂移 ${Math.round(cand.anchorDrift * 100)}%（点击${isSelected ? '取消勾选' : '勾选纳入序列'}）`}
                      className={`relative flex w-[76px] shrink-0 cursor-pointer flex-col items-center rounded-lg border p-1.5 transition ${
                        isSelected
                          ? isPlayingNow
                            ? 'border-cyan-300 bg-cyan-500/20 ring-2 ring-cyan-400/70'
                            : 'border-emerald-400/80 bg-emerald-500/12'
                          : 'border-slate-800 bg-[#111622] opacity-75 hover:border-slate-600 hover:opacity-100'
                      }`}
                    >
                      {/* Top-right selection badge */}
                      <span
                        className={`absolute top-1 right-1 z-10 flex h-4 min-w-[16px] items-center justify-center rounded-full px-1 font-mono text-[9px] font-bold tabular-nums ${
                          isSelected
                            ? 'bg-emerald-400 text-slate-950'
                            : 'border border-slate-600 bg-slate-900/90 text-slate-500'
                        }`}
                      >
                        {isSelected ? orderIdx + 1 : ''}
                      </span>

                      <img
                        src={cand.previewDataUrl}
                        alt={`候选帧 #${cand.index + 1}`}
                        width={64}
                        height={64}
                        className={`h-16 w-16 rounded border border-slate-800/80 object-contain pixel-checker-sm ${
                          isHdSmooth ? '' : 'pixel-crisp'
                        }`}
                      />

                      <div className="mt-1 flex w-full items-center justify-between font-mono text-[9px] tabular-nums">
                        <span className={isSelected ? 'font-semibold text-emerald-200' : 'text-slate-400'}>
                          #{String(cand.index + 1).padStart(2, '0')}
                        </span>
                        <span className="text-slate-500">{cand.timeSec.toFixed(2)}s</span>
                        <span className={`h-1.5 w-1.5 rounded-full ${dotClass}`} />
                      </div>
                    </button>
                  )
                })}
              </div>
            )}

            {error && (
              <div className="rounded-lg border border-rose-500/35 bg-rose-950/40 p-2.5 text-xs text-rose-200">
                {error}
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 px-5 py-3.5">
          <span className="text-[11px] text-slate-400">
            提示：勾选 2~16 帧均可应用；跳过失真/风吹过大帧后，立即生效且自动留档旧序列。
          </span>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="cursor-pointer rounded-xl border border-slate-700 px-4 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800"
            >
              取消
            </button>
            <button
              type="button"
              disabled={loading || selectedRawFrames.length < 2}
              onClick={() => {
                onApply(direction, selectedRawFrames, selectedRawFrames.length, {
                  startNorm: Number(startNormOut.toFixed(3)),
                  periodNorm: Number(periodNormOut.toFixed(3)),
                })
                onClose()
              }}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-gradient-to-r from-cyan-400 to-emerald-400 px-5 py-2 text-xs font-bold text-slate-950 transition hover:brightness-110 disabled:opacity-45"
            >
              <Check className="h-3.5 w-3.5" aria-hidden="true" />
              <span>应用已选 {selectedRawFrames.length} 帧到 {direction} 方向（$0）</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
