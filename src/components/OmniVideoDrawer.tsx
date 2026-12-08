import { useRef, useState } from 'react'
import { Film, Loader2, Sparkles, Upload, Wand2, X } from 'lucide-react'
import {
  DIRECTIONS_8,
  DIRECTION_LABELS_ZH,
  type CharacterBible,
  type ChromaKeyColor,
  type Direction8,
  type ModelSettings,
  type WalkFrameCount,
} from '@shared/types'
import { apiGenerateOmniVideo } from '@/lib/api'
import type { PixelBuffer } from '@/lib/pixelCore'
import { extractFramesFromVideoSource } from '@/lib/videoFrameExtractor'

interface OmniVideoDrawerProps {
  open: boolean
  onClose: () => void
  demoMode: boolean
  bible: CharacterBible | null
  chromaHex: ChromaKeyColor
  models: ModelSettings
  rawAnchorsDataUrl: Partial<Record<Direction8, string>>
  walkFrameCount: WalkFrameCount
  onInjectExtractedFrames: (direction: Direction8, frames: PixelBuffer[], costUsd?: number) => void
}

export function OmniVideoDrawer({
  open,
  onClose,
  demoMode,
  bible,
  chromaHex,
  models,
  rawAnchorsDataUrl,
  walkFrameCount,
  onInjectExtractedFrames,
}: OmniVideoDrawerProps) {
  const [tab, setTab] = useState<'omni' | 'import'>('omni')
  const [direction, setDirection] = useState<Direction8>('S')
  const [actionPrompt, setActionPrompt] = useState(
    'Smooth rhythmic walking-in-place cycle with alternating leg strides and natural arm swing'
  )
  const [durationSec, setDurationSec] = useState<number>(3)
  const [resolution, setResolution] = useState<'360p' | '720p' | '1080p'>('360p')
  const [extractCount, setExtractCount] = useState<number>(walkFrameCount)
  const [videoUrl, setVideoUrl] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [extracting, setExtracting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [successMsg, setSuccessMsg] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  if (!open) return null

  const handleGenerateOmni = async () => {
    const anchor = rawAnchorsDataUrl[direction] || rawAnchorsDataUrl.S
    if (!anchor || !bible) {
      setError('请先在第 1~2 步生成角色正面定妆图或方向锚点。')
      return
    }
    setBusy(true)
    setError(null)
    setSuccessMsg(null)
    try {
      const res = await apiGenerateOmniVideo({
        anchorDataUrl: anchor,
        direction,
        actionPrompt,
        bible,
        chromaHex,
        durationSec,
        resolution,
        models,
      })
      setVideoUrl(res.videoDataUrl)
      setSuccessMsg(
        `Gemini Omni 1.2 Flash 已生成 ${res.durationSec}s (${res.resolution}) 无缝循环视频（预估 $${res.estimatedCostUsd.toFixed(3)}）。点击下方即可直接免 FFmpeg 抽帧送入像素引擎！`
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const handleImportLocalVideo = (file: File | undefined) => {
    if (!file) return
    setError(null)
    setSuccessMsg(null)
    const objUrl = URL.createObjectURL(file)
    setVideoUrl(objUrl)
    setSuccessMsg(`已载入外部视频「${file.name}」，可选择目标方向并一键抽帧像素化。`)
  }

  const handleExtractIntoPipeline = async () => {
    if (!videoUrl) return
    setExtracting(true)
    setError(null)
    try {
      const frames = await extractFramesFromVideoSource(videoUrl, extractCount)
      onInjectExtractedFrames(direction, frames)
      setSuccessMsg(
        `已从视频均匀抽取 ${frames.length} 帧并注入「${DIRECTION_LABELS_ZH[direction]}」行走序列，已自动执行去背与像素对齐！`
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setExtracting(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/70 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="Gemini Omni 1.2 视频动作实验室与 Google Flow 导入"
    >
      <div className="flex h-full w-full max-w-xl flex-col border-l border-slate-800 bg-[#111622] shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <Film className="h-5 w-5 text-indigo-400" />
            <div>
              <h2 className="text-sm font-semibold text-white">
                Omni 1.2 视频动作实验室 & Google Flow 导入
              </h2>
              <p className="text-[11px] text-slate-400">
                免 FFmpeg 浏览器端直抽帧，无缝整合 Gemini Omni 1.2 Flash 与 Ultra Flow 积分产出
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭抽屉"
            className="cursor-pointer rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Tabs */}
        <div className="flex gap-1 border-b border-slate-800 bg-[#0D111A] px-5 py-2.5">
          <button
            type="button"
            onClick={() => setTab('omni')}
            className={`cursor-pointer rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              tab === 'omni'
                ? 'bg-indigo-500/20 text-indigo-200 ring-1 ring-indigo-400/40'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Gemini Omni 1.2 Flash 首尾循环生成
          </button>
          <button
            type="button"
            onClick={() => setTab('import')}
            className={`cursor-pointer rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              tab === 'import'
                ? 'bg-indigo-500/20 text-indigo-200 ring-1 ring-indigo-400/40'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            导入 Google Flow / 本地视频
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-5 overflow-y-auto p-5">
          {/* Target Direction */}
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label htmlFor="omni-dir" className="text-xs font-semibold text-slate-200">
                目标方向
              </label>
              <select
                id="omni-dir"
                value={direction}
                onChange={(e) => setDirection(e.target.value as Direction8)}
                className="w-full rounded-lg border border-slate-700 bg-[#0B0E14] px-3 py-2 text-xs text-slate-100"
              >
                {DIRECTIONS_8.map((d) => (
                  <option key={d} value={d}>
                    {d} · {DIRECTION_LABELS_ZH[d]}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="extract-cnt" className="text-xs font-semibold text-slate-200">
                抽帧数量
              </label>
              <select
                id="extract-cnt"
                value={extractCount}
                onChange={(e) => setExtractCount(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-700 bg-[#0B0E14] px-3 py-2 text-xs text-slate-100"
              >
                <option value={4}>4 帧（标准行走循环）</option>
                <option value={6}>6 帧（丝滑行走循环）</option>
                <option value={8}>8 帧（高帧率动作）</option>
              </select>
            </div>
          </div>

          {tab === 'omni' ? (
            <div className="space-y-4 rounded-xl border border-slate-800 bg-[#0B0E14] p-4">
              <div className="flex items-start gap-2 text-xs text-slate-300">
                <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-indigo-400" />
                <span>
                  自动以当前方向锚点同时作为<strong>首帧与尾帧</strong>调用{' '}
                  <code className="rounded bg-slate-800 px-1 py-0.5 text-indigo-300">
                    gemini-omni-1.2-flash
                  </code>
                  ，生成无缝循环动画视频（360p 3秒仅约 $0.069，非常适合快速抽帧像素化）。
                </span>
              </div>

              <div className="space-y-1.5">
                <label htmlFor="omni-prompt" className="text-xs font-semibold text-slate-200">
                  动作描述
                </label>
                <textarea
                  id="omni-prompt"
                  rows={2}
                  value={actionPrompt}
                  onChange={(e) => setActionPrompt(e.target.value)}
                  className="w-full resize-none rounded-lg border border-slate-700 bg-[#111622] px-3 py-2 text-xs text-slate-100 focus:border-indigo-400 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <span className="text-[11px] text-slate-400">时长（3~10秒）</span>
                  <select
                    value={durationSec}
                    onChange={(e) => setDurationSec(Number(e.target.value))}
                    className="w-full rounded-lg border border-slate-700 bg-[#111622] px-2.5 py-1.5 text-xs text-slate-100"
                  >
                    <option value={3}>3 秒（最省钱，推荐抽帧）</option>
                    <option value={5}>5 秒</option>
                  </select>
                </div>
                <div className="space-y-1">
                  <span className="text-[11px] text-slate-400">清晰度</span>
                  <select
                    value={resolution}
                    onChange={(e) => setResolution(e.target.value as '360p' | '720p' | '1080p')}
                    className="w-full rounded-lg border border-slate-700 bg-[#111622] px-2.5 py-1.5 text-xs text-slate-100"
                  >
                    <option value="360p">360p ($0.023/秒 · 像素抽帧够用)</option>
                    <option value="720p">720p ($0.070/秒 · 清晰展示)</option>
                    <option value="1080p">1080p ($0.104/秒)</option>
                  </select>
                </div>
              </div>

              <button
                type="button"
                disabled={busy || demoMode}
                onClick={() => void handleGenerateOmni()}
                className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-indigo-500 py-2.5 text-xs font-bold text-white transition hover:bg-indigo-400 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {busy ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>Omni 1.2 Flash 正在生成循环视频（约 30~90 秒）...</span>
                  </>
                ) : (
                  <>
                    <Wand2 className="h-4 w-4" />
                    <span>
                      {demoMode
                        ? '请先切回「Gemini 实时模式」使用 Omni 1.2 API'
                        : '生成首尾无缝循环动作视频'}
                    </span>
                  </>
                )}
              </button>
            </div>
          ) : (
            <div className="space-y-3 rounded-xl border border-slate-800 bg-[#0B0E14] p-4">
              <p className="text-xs leading-relaxed text-slate-300">
                如果你在 <strong>Google Flow</strong>（Ultra 会员自带海量月度 Flow 积分）或{' '}
                <strong>Gemini App</strong> 里生成了纯色底角色行走视频，可直接拖入这里，浏览器端零依赖均匀抽帧并送入真像素引擎！
              </p>
              <input
                ref={fileRef}
                type="file"
                accept="video/mp4,video/webm,video/quicktime"
                className="hidden"
                onChange={(e) => handleImportLocalVideo(e.target.files?.[0])}
              />
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                className="flex w-full cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-slate-700 bg-[#111622] py-8 text-xs text-slate-300 transition hover:border-indigo-400 hover:text-indigo-200"
              >
                <Upload className="h-6 w-6 text-indigo-400" />
                <span>点击选择本地 MP4 / WebM 视频文件</span>
              </button>
            </div>
          )}

          {/* Video Player & Extract CTA */}
          {videoUrl && (
            <div className="space-y-3 rounded-xl border border-slate-800 bg-[#0B0E14] p-4">
              <video
                src={videoUrl}
                controls
                loop
                autoPlay
                muted
                className="mx-auto max-h-60 w-full rounded-lg bg-black"
              />
              <button
                type="button"
                disabled={extracting}
                onClick={() => void handleExtractIntoPipeline()}
                className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-emerald-500 py-2.5 text-xs font-bold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-50"
              >
                {extracting ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>正在抽帧并执行像素化...</span>
                  </>
                ) : (
                  <span>
                    抽取 {extractCount} 帧并注入「{DIRECTION_LABELS_ZH[direction]}」行走序列
                  </span>
                )}
              </button>
            </div>
          )}

          {successMsg && (
            <div className="rounded-xl border border-emerald-500/35 bg-emerald-500/10 p-3 text-xs text-emerald-200">
              {successMsg}
            </div>
          )}
          {error && (
            <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 p-3 text-xs text-rose-200">
              {error}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
