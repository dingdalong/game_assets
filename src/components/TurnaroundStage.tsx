import { useRef, useState } from 'react'
import {
  ArrowRight,
  Compass,
  FlipHorizontal2,
  Loader2,
  RefreshCw,
  Upload,
} from 'lucide-react'
import {
  DIRECTION_LABELS_ZH,
  DIRECTION_MODE_LABELS_ZH,
  MIRROR_SOURCE,
  PERSPECTIVE_LABELS_ZH,
  SOURCE_RENDER_LABELS_ZH,
  type Direction8,
  type DirectionMode,
  type PerspectiveMode,
  type SourceRenderMode,
} from '@shared/types'
import type { PixelBuffer } from '@/lib/pixelCore'
import { PixelCanvas } from './PixelCanvas'

interface TurnaroundStageProps {
  directionMode: DirectionMode
  onDirectionModeChange: (mode: DirectionMode) => void
  perspective: PerspectiveMode
  sourceRenderMode: SourceRenderMode
  isAsymmetrical?: boolean
  rawTurnaroundSheetUrl: string | null
  processedAnchors: Partial<Record<Direction8, PixelBuffer>>
  spriteSize: number
  demoMode: boolean
  busy: boolean
  busyLabel: string
  regeneratingDir: Direction8 | null
  onGenerateTurnaround: () => Promise<void>
  onRegenerateSingleDir: (dir: Direction8) => Promise<void>
  onImportExternalTurnaround: (file: File, cols: 4 | 8) => Promise<void>
  onNextStage: () => void
}

/** 3x3 compass arrangement around center */
const COMPASS_GRID: (Direction8 | 'CENTER')[] = [
  'NW',
  'N',
  'NE',
  'W',
  'CENTER',
  'E',
  'SW',
  'S',
  'SE',
]

export function TurnaroundStage({
  directionMode,
  onDirectionModeChange,
  perspective,
  sourceRenderMode,
  isAsymmetrical = false,
  rawTurnaroundSheetUrl,
  processedAnchors,
  spriteSize,
  demoMode,
  busy,
  busyLabel,
  regeneratingDir,
  onGenerateTurnaround,
  onRegenerateSingleDir,
  onImportExternalTurnaround,
  onNextStage,
}: TurnaroundStageProps) {
  const [showRawSheet, setShowRawSheet] = useState(false)
  const importRef = useRef<HTMLInputElement>(null)
  const hasAllAnchors = Boolean(processedAnchors.S && processedAnchors.N && processedAnchors.E)

  return (
    <div className="space-y-6">
      {/* Control Banner */}
      <div className="space-y-3 rounded-2xl border border-slate-800/90 bg-[#111622] p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <Compass className="h-5 w-5 text-cyan-400" />
              <h2 className="text-sm font-semibold text-white">2. 8 方位站立定妆锚点（Turnaround Sheet）</h2>
              <span className="rounded-md border border-slate-800 bg-[#0B0E14] px-2 py-0.5 font-mono text-[10px] text-slate-400">
                沿用定妆：{spriteSize}px · {PERSPECTIVE_LABELS_ZH[perspective].split(' ')[0]} ·{' '}
                {SOURCE_RENDER_LABELS_ZH[sourceRenderMode]}
              </span>
            </div>
            <p className="text-xs text-slate-400">
              {directionMode === 'mirror_5'
                ? '当前策略：保留南向 (S) 定妆图，并行生成 4 张独立 1:1 高清方图（SE / E / NE / N），再水平镜像出 SW / W / NW（省 37% 额度）。'
                : '当前策略：保留南向 (S) 定妆图，并行生成其余 7 张独立 1:1 高清方图，严格区分非对称左右手装备。'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {/* Single Authoritative 8-Direction Strategy Switch */}
            <div className="flex items-center rounded-lg border border-slate-800 bg-[#0B0E14] p-0.5 text-xs">
              <button
                type="button"
                onClick={() => onDirectionModeChange('mirror_5')}
                title="生成 5 个主方向并水平镜像出其余 3 向，省 37% 生图与视频额度"
                className={`cursor-pointer rounded-md px-2.5 py-1 font-medium transition ${
                  directionMode === 'mirror_5'
                    ? 'bg-cyan-500/20 text-cyan-200'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {DIRECTION_MODE_LABELS_ZH.mirror_5}
              </button>
              <button
                type="button"
                onClick={() => onDirectionModeChange('full_8')}
                title="8 个方向全部独立生成，适合非对称武器或肩甲"
                className={`cursor-pointer rounded-md px-2.5 py-1 font-medium transition ${
                  directionMode === 'full_8'
                    ? 'bg-cyan-500/20 text-cyan-200'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {DIRECTION_MODE_LABELS_ZH.full_8}
              </button>
            </div>

            {/* Import external turnaround sheet (e.g., from Google Flow / Gemini Web) */}
            <input
              ref={importRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0]
                if (f) void onImportExternalTurnaround(f, directionMode === 'mirror_5' ? 4 : 8)
                e.target.value = ''
              }}
            />
            <button
              type="button"
              onClick={() => importRef.current?.click()}
              className="flex cursor-pointer items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-300 transition hover:border-slate-600 hover:text-white"
              title="支持直接导入 Google Flow 或 Gemini 网页版生成的 4:1 / 8:1 横排转向图"
            >
              <Upload className="h-3.5 w-3.5" />
              导入外部转向图
            </button>

            <button
              type="button"
              disabled={busy}
              onClick={() => void onGenerateTurnaround()}
              className="flex cursor-pointer items-center gap-2 rounded-xl bg-gradient-to-r from-cyan-400 to-sky-500 px-4 py-2 text-xs font-bold text-slate-950 shadow-[0_0_20px_rgba(34,211,238,0.22)] transition hover:brightness-110 disabled:opacity-50"
            >
              {busy ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>{busyLabel || '生成转向表中...'}</span>
                </>
              ) : (
                <>
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>{hasAllAnchors ? '重新生成 8 方位转向表' : '一键生成 8 方位转向表'}</span>
                </>
              )}
            </button>
          </div>
        </div>

        {isAsymmetrical && directionMode === 'mirror_5' && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2 text-xs text-amber-200">
            <span>
              设定卡检测到角色含非对称装备（如单手持武器）：若需严格区分左右手持，建议切换为「{DIRECTION_MODE_LABELS_ZH.full_8}」。
            </span>
            <button
              type="button"
              onClick={() => onDirectionModeChange('full_8')}
              className="cursor-pointer rounded-lg border border-amber-400/40 bg-amber-500/20 px-2.5 py-1 text-[11px] font-semibold text-amber-100 hover:bg-amber-500/30"
            >
              切为{DIRECTION_MODE_LABELS_ZH.full_8}
            </button>
          </div>
        )}
      </div>

      {/* Compass 3x3 Layout */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        <div className="rounded-2xl border border-slate-800/90 bg-[#111622] p-5 xl:col-span-8">
          <div className="mb-4 flex items-center justify-between">
            <h3 className="text-xs font-semibold tracking-wider text-slate-300 uppercase">
              8 方位罗盘检视（任意单方向偏离可单独 1:1 重刷）
            </h3>
            {rawTurnaroundSheetUrl && (
              <button
                type="button"
                onClick={() => setShowRawSheet((v) => !v)}
                className="cursor-pointer text-xs font-medium text-cyan-300 hover:text-cyan-200"
              >
                {showRawSheet ? '隐藏原始 AI 转向条带' : '查看原始 AI 转向条带'}
              </button>
            )}
          </div>

          {showRawSheet && rawTurnaroundSheetUrl && (
            <div className="mb-5 overflow-x-auto rounded-xl border border-slate-700 bg-[#0B0E14] p-3">
              <img
                src={rawTurnaroundSheetUrl}
                alt="AI 原始转向条带"
                className="mx-auto max-h-40 rounded object-contain pixel-crisp"
              />
            </div>
          )}

          <div className="grid grid-cols-3 gap-3">
            {COMPASS_GRID.map((slot) => {
              if (slot === 'CENTER') {
                return (
                  <div
                    key="CENTER"
                    className="flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-700/80 bg-[#0B0E14]/60 p-4 text-center"
                  >
                    <Compass className="mb-2 h-8 w-8 text-cyan-400/50" />
                    <div className="font-pixel text-xs text-slate-300">8-DIR HUB</div>
                    <p className="mt-1 text-[11px] text-slate-500">
                      逻辑尺寸 {spriteSize}×{spriteSize}px
                    </p>
                    <p className="mt-0.5 text-[10px] text-slate-500">
                      已自动统一身高与脚底基线
                    </p>
                  </div>
                )
              }

              const buf = processedAnchors[slot] ?? null
              const mirroredFrom = directionMode === 'mirror_5' ? MIRROR_SOURCE[slot] : undefined
              const isRegen = regeneratingDir === slot

              return (
                <div
                  key={slot}
                  className="group relative flex flex-col items-center rounded-xl border border-slate-800 bg-[#0B0E14] p-3 transition hover:border-cyan-500/40"
                >
                  <div className="mb-2 flex w-full items-center justify-between">
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-200">
                      <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-cyan-300">
                        {slot}
                      </span>
                      <span className="hidden text-[11px] text-slate-400 sm:inline">
                        {DIRECTION_LABELS_ZH[slot].split(' ')[0]}
                      </span>
                    </span>
                    {mirroredFrom ? (
                      <span
                        className="inline-flex items-center gap-1 rounded bg-indigo-500/15 px-1.5 py-0.5 text-[10px] text-indigo-300"
                        title={`由 ${mirroredFrom} 方向精确水平镜像`}
                      >
                        <FlipHorizontal2 className="h-2.5 w-2.5" />
                        镜像 {mirroredFrom}
                      </span>
                    ) : (
                      <button
                        type="button"
                        disabled={busy || isRegen || demoMode}
                        onClick={() => void onRegenerateSingleDir(slot)}
                        title={demoMode ? '切换到 Gemini 实时模式可单方向重生成' : `单独重生成 ${slot} 方向`}
                        className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-700/80 bg-slate-900 px-1.5 py-0.5 text-[10px] text-slate-300 opacity-80 transition hover:border-cyan-400/50 hover:text-cyan-200 disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        {isRegen ? (
                          <Loader2 className="h-2.5 w-2.5 animate-spin" />
                        ) : (
                          <RefreshCw className="h-2.5 w-2.5" />
                        )}
                        重刷
                      </button>
                    )}
                  </div>

                  <div className="flex h-32 w-full items-center justify-center rounded-lg pixel-checker-sm">
                    {buf ? (
                      <PixelCanvas buffer={buf} displaySize={112} showBaseline footMarginPx={2} />
                    ) : (
                      <span className="text-[11px] text-slate-600">待生成</span>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        </div>

        {/* Right Info & Next Step */}
        <div className="flex flex-col justify-between gap-4 rounded-2xl border border-slate-800/90 bg-[#111622] p-5 xl:col-span-4">
          <div className="space-y-4">
            <h3 className="text-sm font-semibold text-white">为什么先锁 8 方位锚点？</h3>
            <ul className="space-y-2.5 text-xs leading-relaxed text-slate-300">
              <li className="rounded-xl border border-slate-800 bg-[#0B0E14] p-3">
                <strong className="text-cyan-300">1. 杜绝角度漂移</strong>
                <p className="mt-1 text-slate-400">
                  把正面定妆图与服务端渲染的「方位姿态蓝图」一起喂给 Nano Banana 2.1，能保证背面的披风、头发和高度与正面 100% 吻合。
                </p>
              </li>
              <li className="rounded-xl border border-slate-800 bg-[#0B0E14] p-3">
                <strong className="text-cyan-300">2. 低成本局部修复</strong>
                <p className="mt-1 text-slate-400">
                  若某一个斜角（如 NE 东北背侧）不满意，点该格右上角「重刷」即可单独用 1:1 补画（仅 ~$0.034），无需全部重来。
                </p>
              </li>
              <li className="rounded-xl border border-slate-800 bg-[#0B0E14] p-3">
                <strong className="text-cyan-300">3. 锁死 Omni 视频首尾帧</strong>
                <p className="mt-1 text-slate-400">
                  下一步进入动画工坊后，每个方向的锚点会作为 Gemini Omni 1.2 Flash 3 秒原地行走视频的首尾同帧，先确认锚点再跑视频最省额度。
                </p>
              </li>
            </ul>
          </div>

          <button
            type="button"
            disabled={!hasAllAnchors || busy}
            onClick={onNextStage}
            className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-emerald-500 py-3 text-xs font-bold text-slate-950 shadow-[0_0_20px_rgba(16,185,129,0.25)] transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <span>锚点确认无误，进入第 3 步：动画试玩与导出</span>
            <ArrowRight className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  )
}
