import { useEffect, useMemo, useState } from 'react'
import { Check, Film, Loader2, RotateCcw, Sparkles } from 'lucide-react'
import {
  DIRECTION_LABELS_ZH,
  type ChromaKeyColor,
  type Direction8,
  type MotionAmplitudeTier,
  type PixelProcessConfig,
  type ActionFrameCount,
} from '@shared/types'
import { processSpriteBatch, type PixelBuffer } from '@shared/pixelCore'
import {
  decodeCandidateFilmstripFromVideo,
  type CandidateFilmstripFrame,
} from '@/lib/videoFrameExtractor'
import { PixelCanvas } from '@/components/PixelCanvas'

export interface VideoCycleTrimmerToolProps {
  direction: Direction8
  actionLabel?: string
  amplitudeTier?: MotionAmplitudeTier
  fixedTargetBodyPx?: number
  videoUrl: string | null
  initialFrameCount: ActionFrameCount
  initialStartNorm?: number
  initialPeriodNorm?: number
  chromaHex: ChromaKeyColor
  processConfig: PixelProcessConfig
  fps: number
  onApply: (
    direction: Direction8,
    rawFrames: PixelBuffer[],
    frameCount: number,
    windowMeta: { startNorm: number; periodNorm: number }
  ) => void
}

function buildUniformIndices(
  total: number,
  count: number,
  startNorm = 0.08,
  periodNorm = 0.65
): number[] {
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

export function VideoCycleTrimmerTool({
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
  onApply,
}: VideoCycleTrimmerToolProps) {
  const [candidates, setCandidates] = useState<CandidateFilmstripFrame[]>([])
  const [recommendedIndices, setRecommendedIndices] = useState<number[]>([])
  const [selectedIndices, setSelectedIndices] = useState<number[]>([])
  const [durationSec, setDurationSec] = useState<number>(3)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)

  const isHdSmooth = processConfig.outputMode === 'hd_smooth'

  useEffect(() => {
    if (!videoUrl) {
      setCandidates([])
      setRecommendedIndices([])
      setSelectedIndices([])
      setError(null)
      return
    }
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
            buildUniformIndices(
              res.frames.length,
              initialFrameCount,
              initialStartNorm,
              initialPeriodNorm
            )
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
  }, [videoUrl, chromaHex, amplitudeTier, initialFrameCount, initialStartNorm, initialPeriodNorm])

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

  useEffect(() => {
    if (processedPreviewFrames.length === 0) return
    const ms = Math.max(50, Math.round(1000 / Math.max(1, fps)))
    const id = window.setInterval(() => {
      setTick((t) => (t + 1) % processedPreviewFrames.length)
    }, ms)
    return () => window.clearInterval(id)
  }, [processedPreviewFrames.length, fps])

  if (!videoUrl) {
    return (
      <div className="flex min-h-[280px] flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-slate-800 bg-[#0D111A] p-6 text-center text-xs text-slate-400">
        <Film className="h-5 w-5 text-slate-500" aria-hidden="true" />
        <p>当前方向没有缓存的 AI 原视频或导入的 MP4，请先在「动作生成」步使用视频引擎生成或导入本地 MP4。</p>
      </div>
    )
  }

  const toggleFrameIndex = (idx: number) => {
    setSelectedIndices((prev) => {
      if (prev.includes(idx)) return prev.filter((x) => x !== idx)
      if (prev.length >= 16) return prev
      return [...prev, idx].sort((a, b) => a - b)
    })
  }

  const pickRecommended = () => {
    if (recommendedIndices.length >= 2) setSelectedIndices([...recommendedIndices])
  }

  const pickCalmOnly = () => {
    const calm = candidates.filter((c) => c.anchorDrift <= 0.16).map((c) => c.index)
    if (calm.length >= 2) {
      const target = Math.min(initialFrameCount, calm.length)
      const picked = Array.from({ length: target }, (_, k) => {
        const pos = Math.min(
          calm.length - 1,
          Math.round((k * (calm.length - 1)) / Math.max(1, target - 1))
        )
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

  const activeLoopIdx = tick % Math.max(1, processedPreviewFrames.length)
  const animBuf = processedPreviewFrames[activeLoopIdx] ?? null
  const activePlayingCandidateIdx = selectedIndices[activeLoopIdx] ?? -1
  const firstSelected = selectedIndices.length > 0 ? candidates[selectedIndices[0]] : null
  const lastSelected =
    selectedIndices.length > 0 ? candidates[selectedIndices[selectedIndices.length - 1]] : null
  const startNormOut = firstSelected?.timeNorm ?? initialStartNorm
  const periodNormOut =
    firstSelected && lastSelected
      ? Math.max(
          0.08,
          Math.min(0.98 - startNormOut, lastSelected.timeNorm - firstSelected.timeNorm + 0.04)
        )
      : initialPeriodNorm
  const selectedMaxDrift = selectedIndices.reduce(
    (mx, idx) => Math.max(mx, candidates[idx]?.anchorDrift ?? 0),
    0
  )

  return (
    <div className="space-y-4 rounded-xl border border-slate-800/90 bg-[#111622] p-4">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 pb-3">
        <div className="flex items-center gap-2">
          <Film className="h-4 w-4 text-cyan-300" aria-hidden="true" />
          <div>
            <h3 className="text-xs font-semibold text-white">
              胶片条勾选式抽帧 · {actionLabel ? `${actionLabel} · ` : ''}
              {direction} ({DIRECTION_LABELS_ZH[direction]})
            </h3>
            <p className="text-[11px] text-slate-400">
              整段 {durationSec.toFixed(1)}s 原视频切出 28 张候选帧，支持 2~16 帧非均匀抽帧保存为新版本（$0）
            </p>
          </div>
        </div>
        <button
          type="button"
          disabled={loading || selectedRawFrames.length < 2}
          onClick={() =>
            onApply(direction, selectedRawFrames, selectedRawFrames.length, {
              startNorm: Number(startNormOut.toFixed(3)),
              periodNorm: Number(periodNormOut.toFixed(3)),
            })
          }
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-cyan-400 px-3.5 py-1.5 text-xs font-bold text-slate-950 transition hover:bg-cyan-300 disabled:opacity-45"
        >
          <Check className="h-3.5 w-3.5" aria-hidden="true" />
          <span>应用 {selectedRawFrames.length} 帧存新版本 ($0)</span>
        </button>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:col-span-6">
          <div className="space-y-1">
            <span className="text-[11px] font-semibold text-slate-400">原始 AI 视频</span>
            <div className="flex h-40 items-center justify-center overflow-hidden rounded-xl border border-slate-800 bg-black">
              <video
                src={videoUrl}
                controls
                loop
                autoPlay
                muted
                playsInline
                className="max-h-40 w-full object-contain"
              />
            </div>
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between text-[11px]">
              <span className="font-semibold text-slate-300">实时循环效果 ({fps} FPS)</span>
              <span className="font-mono text-emerald-300 tabular-nums">
                已选 {selectedIndices.length} 帧
              </span>
            </div>
            <div className="flex h-40 flex-col items-center justify-center gap-1.5 rounded-xl border border-cyan-500/35 bg-[#0B0E14] p-2 pixel-checker">
              {loading ? (
                <div className="flex flex-col items-center gap-2 text-xs text-cyan-300">
                  <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
                  <span>正在拆解 28 帧胶片条…</span>
                </div>
              ) : animBuf ? (
                <PixelCanvas
                  buffer={animBuf}
                  displaySize={116}
                  smooth={isHdSmooth}
                  showBaseline
                  footMarginPx={processConfig.footMarginPx}
                />
              ) : (
                <span className="text-xs text-slate-500">请至少勾选 2 帧</span>
              )}
              {!loading && selectedIndices.length >= 2 && (
                <div className="flex items-center gap-1.5 rounded bg-slate-950/85 px-2 py-0.5 font-mono text-[10px] text-slate-300 tabular-nums">
                  <span>
                    {(firstSelected?.timeSec ?? 0).toFixed(2)}s →{' '}
                    {(lastSelected?.timeSec ?? 0).toFixed(2)}s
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
                    漂移 {Math.round(selectedMaxDrift * 100)}%
                  </span>
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="flex flex-col justify-between gap-3 rounded-xl border border-slate-800 bg-[#0B0E14] p-3 lg:col-span-6">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <span className="text-xs font-semibold text-slate-200">快捷预设勾选</span>
              <div className="flex items-center gap-2 text-[10px] text-slate-400">
                <span className="inline-flex items-center gap-1">
                  <span className="h-2 w-2 rounded-full bg-emerald-400" /> 稳态
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="h-2 w-2 rounded-full bg-amber-400" /> 中幅
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="h-2 w-2 rounded-full bg-rose-400" /> 大漂移
                </span>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={loading}
                onClick={pickRecommended}
                className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-cyan-400/45 bg-cyan-500/15 px-2 py-1 text-[11px] font-semibold text-cyan-200 transition hover:bg-cyan-500/25 disabled:opacity-50"
              >
                <Sparkles className="h-3 w-3" aria-hidden="true" />
                <span>
                  {amplitudeTier === 'micro' ? '稳态推荐' : 'SSM 周期'} ({recommendedIndices.length})
                </span>
              </button>
              <button
                type="button"
                disabled={loading || candidates.length === 0}
                onClick={pickCalmOnly}
                className="cursor-pointer rounded-md border border-emerald-400/40 bg-emerald-500/12 px-2 py-1 text-[11px] font-medium text-emerald-200 transition hover:bg-emerald-500/22 disabled:opacity-50"
              >
                只选稳态帧
              </button>
              {([4, 6, 8] as const).map((cnt) => (
                <button
                  key={cnt}
                  type="button"
                  disabled={loading || candidates.length === 0}
                  onClick={() => setSelectedIndices(buildUniformIndices(candidates.length, cnt))}
                  className="cursor-pointer rounded-md border border-slate-700/80 bg-[#111622] px-2 py-1 font-mono text-[11px] text-slate-300 transition hover:border-slate-500 hover:text-white disabled:opacity-50"
                >
                  均匀 {cnt}
                </button>
              ))}
              <button
                type="button"
                disabled={loading || selectedIndices.length === 0}
                onClick={() => setSelectedIndices([])}
                className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-800 px-2 py-1 text-[11px] text-slate-400 transition hover:text-rose-300 disabled:opacity-40"
              >
                <RotateCcw className="h-3 w-3" aria-hidden="true" />
                <span>清空</span>
              </button>
            </div>
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between text-[11px] text-slate-400">
              <span>已选输出序列（{selectedIndices.length}/16）</span>
              {fixedTargetBodyPx && (
                <span className="font-mono text-[10px] text-emerald-300/90 tabular-nums">
                  锁净高 {fixedTargetBodyPx}px
                </span>
              )}
            </div>
            <div className="flex min-h-[68px] items-center gap-1.5 overflow-x-auto rounded-lg border border-slate-800/80 bg-[#111622] p-1.5">
              {processedPreviewFrames.length === 0 ? (
                <span className="mx-auto text-[11px] text-slate-500">点击下方胶片格加入序列</span>
              ) : (
                processedPreviewFrames.map((buf, orderIdx) => {
                  const candIdx = selectedIndices[orderIdx]
                  return (
                    <button
                      key={`${candIdx}-${orderIdx}`}
                      type="button"
                      onClick={() => toggleFrameIndex(candIdx)}
                      title={`移除第 ${orderIdx + 1} 帧（来自 #${candIdx + 1}）`}
                      className={`flex shrink-0 cursor-pointer flex-col items-center rounded-md border p-1 transition pixel-checker-sm ${
                        activeLoopIdx === orderIdx
                          ? 'border-cyan-400 bg-cyan-500/15'
                          : 'border-slate-800 hover:border-rose-400/60'
                      }`}
                    >
                      <PixelCanvas buffer={buf} displaySize={40} smooth={isHdSmooth} />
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

      <div className="space-y-2 rounded-xl border border-slate-800 bg-[#0B0E14] p-3">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-semibold text-white">全视频候选帧胶片条（{candidates.length} 帧）</span>
          <span className="font-mono text-[11px] text-cyan-300 tabular-nums">
            已勾选：{selectedIndices.map((i) => `#${i + 1}`).join(', ') || '无'}
          </span>
        </div>

        {loading ? (
          <div className="flex h-24 items-center justify-center gap-2 text-xs text-slate-400">
            <Loader2 className="h-4 w-4 animate-spin text-cyan-400" aria-hidden="true" />
            <span>正在逐帧采样原视频并计算轮廓稳态…</span>
          </div>
        ) : (
          <div
            role="listbox"
            aria-label="候选视频帧胶片条"
            aria-multiselectable="true"
            className="studio-scroll flex flex-nowrap gap-2 overflow-x-auto pb-2 pt-1"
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
                  className={`relative flex w-[72px] shrink-0 cursor-pointer flex-col items-center rounded-lg border p-1.5 transition ${
                    isSelected
                      ? isPlayingNow
                        ? 'border-cyan-300 bg-cyan-500/20 ring-2 ring-cyan-400/70'
                        : 'border-emerald-400/80 bg-emerald-500/12'
                      : 'border-slate-800 bg-[#111622] opacity-75 hover:border-slate-600 hover:opacity-100'
                  }`}
                >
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
                    width={60}
                    height={60}
                    className={`h-15 w-15 rounded border border-slate-800/80 object-contain pixel-checker-sm ${
                      isHdSmooth ? '' : 'pixel-crisp'
                    }`}
                  />
                  <div className="mt-1 flex w-full items-center justify-between font-mono text-[9px] tabular-nums">
                    <span className={isSelected ? 'font-semibold text-emerald-200' : 'text-slate-400'}>
                      #{String(cand.index + 1).padStart(2, '0')}
                    </span>
                    <span className="text-slate-500">{cand.timeSec.toFixed(1)}s</span>
                    <span className={`h-1.5 w-1.5 rounded-full ${dotClass}`} />
                  </div>
                </button>
              )
            })}
          </div>
        )}

        {error && (
          <div className="rounded-lg border border-rose-500/35 bg-rose-950/40 p-2 text-xs text-rose-200">
            {error}
          </div>
        )}
      </div>
    </div>
  )
}
