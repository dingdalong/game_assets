import { useRef, useState } from 'react'
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  Compass,
  Eye,
  FlipHorizontal2,
  Loader2,
  RefreshCw,
  Upload,
} from 'lucide-react'
import {
  CANONICAL_5,
  DIRECTION_LABELS_ZH,
  DIRECTION_MODE_LABELS_ZH,
  DIRECTIONS_8,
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
  onPrevStage: () => void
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
  onPrevStage,
  onNextStage,
}: TurnaroundStageProps) {
  const [showRawSheet, setShowRawSheet] = useState(false)
  const importRef = useRef<HTMLInputElement>(null)

  const canonicalDirs: Direction8[] =
    directionMode === 'mirror_5' ? [...CANONICAL_5] : [...DIRECTIONS_8]
  const readyCanonicalCount = canonicalDirs.filter((d) => Boolean(processedAnchors[d])).length
  const readyTotalCount = DIRECTIONS_8.filter((d) => Boolean(processedAnchors[d])).length
  const hasAllAnchors = Boolean(processedAnchors.S && processedAnchors.N && processedAnchors.E)

  return (
    <div className="space-y-4">
      {/* Compact Stage Header & Controls */}
      <section className="space-y-3 rounded-xl border border-slate-800/90 bg-[#111622] p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-base font-semibold text-white">8 方位站立锚点</h1>
              <span
                className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-mono text-[11px] font-medium tabular-nums ${
                  hasAllAnchors
                    ? 'bg-emerald-500/15 text-emerald-300'
                    : 'bg-slate-800 text-slate-300'
                }`}
              >
                {hasAllAnchors && <CheckCircle2 className="h-3 w-3" aria-hidden="true" />}
                {readyTotalCount}/8 就绪
              </span>
              <span className="rounded-md border border-slate-800 bg-[#0D111A] px-2 py-0.5 font-mono text-[11px] text-slate-400 tabular-nums">
                {spriteSize}px · {PERSPECTIVE_LABELS_ZH[perspective].split(' ')[0]} ·{' '}
                {SOURCE_RENDER_LABELS_ZH[sourceRenderMode]}
              </span>
            </div>
            <p className="text-xs text-slate-400">
              {directionMode === 'mirror_5'
                ? '生成 5 个主方向（S / SE / E / NE / N）并自动水平镜像左侧 3 向；任意单向不满意可单独重刷。'
                : '8 个方向全部独立生成，保留左右手持武器与肩甲差异；任意单向不满意可单独重刷。'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Direction Mode Switch */}
            <div
              role="group"
              aria-label="方位生成策略"
              className="flex items-center rounded-lg border border-slate-800 bg-[#0D111A] p-0.5 text-xs"
            >
              <button
                type="button"
                disabled={busy}
                aria-pressed={directionMode === 'mirror_5'}
                onClick={() => onDirectionModeChange('mirror_5')}
                title="生成 5 个主方向并水平镜像出其余 3 向，更省额度"
                className={`cursor-pointer rounded-md px-2.5 py-1 font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50 ${
                  directionMode === 'mirror_5'
                    ? 'bg-cyan-500/18 text-cyan-200 ring-1 ring-cyan-400/35'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {DIRECTION_MODE_LABELS_ZH.mirror_5}
              </button>
              <button
                type="button"
                disabled={busy}
                aria-pressed={directionMode === 'full_8'}
                onClick={() => onDirectionModeChange('full_8')}
                title="8 个方向全部独立生成，适合非对称武器或肩甲"
                className={`cursor-pointer rounded-md px-2.5 py-1 font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50 ${
                  directionMode === 'full_8'
                    ? 'bg-cyan-500/18 text-cyan-200 ring-1 ring-cyan-400/35'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {DIRECTION_MODE_LABELS_ZH.full_8}
              </button>
            </div>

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
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-700/80 bg-[#0D111A] px-3 py-1.5 text-xs font-medium text-slate-300 transition-colors duration-150 hover:border-slate-600 hover:text-white"
              title="导入外部生成的 4:1 或 8:1 横排转向图"
            >
              <Upload className="h-3.5 w-3.5" aria-hidden="true" />
              <span>导入转向图</span>
            </button>

            <button
              type="button"
              disabled={busy}
              onClick={() => void onGenerateTurnaround()}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-cyan-400 px-3.5 py-1.5 text-xs font-semibold text-slate-950 transition-colors duration-150 hover:bg-cyan-300 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {busy ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  <span>{busyLabel || '生成转向锚点中…'}</span>
                </>
              ) : (
                <>
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{hasAllAnchors ? '重新生成全部锚点' : '一键生成 8 向锚点'}</span>
                </>
              )}
            </button>

            <button
              type="button"
              disabled={!hasAllAnchors || busy}
              onClick={onNextStage}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 transition-colors duration-150 hover:bg-emerald-400 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-45"
            >
              <span>下一步：动画与导出</span>
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Actionable Asymmetry Notice */}
        {isAsymmetrical && directionMode === 'mirror_5' && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3.5 py-2 text-xs text-amber-200">
            <span className="inline-flex items-center gap-2">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-400" aria-hidden="true" />
              <span>
                角色含单手武器或非对称装备：若需严格区分左右手持，建议切为「{DIRECTION_MODE_LABELS_ZH.full_8}」。
              </span>
            </span>
            <button
              type="button"
              onClick={() => onDirectionModeChange('full_8')}
              className="shrink-0 cursor-pointer rounded-md border border-amber-400/40 bg-amber-500/20 px-2.5 py-1 text-[11px] font-semibold text-amber-100 transition-colors duration-150 hover:bg-amber-500/30"
            >
              切换为{DIRECTION_MODE_LABELS_ZH.full_8}
            </button>
          </div>
        )}
      </section>

      {/* Main Full-Width 3x3 Compass Workspace */}
      <section className="rounded-xl border border-slate-800/90 bg-[#111622] p-4 sm:p-5">
        <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold text-white">8 方位罗盘检视</h2>
            <span className="text-xs text-slate-400">
              检查正、侧、背轮廓与身高比例是否一致
            </span>
          </div>
          {rawTurnaroundSheetUrl && (
            <button
              type="button"
              onClick={() => setShowRawSheet((v) => !v)}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1 text-xs font-medium text-cyan-300 transition-colors duration-150 hover:border-slate-700 hover:text-cyan-200"
            >
              <Eye className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{showRawSheet ? '收起原始转向图' : '查看 AI 原始转向图'}</span>
            </button>
          )}
        </div>

        {showRawSheet && rawTurnaroundSheetUrl && (
          <div className="mb-4 overflow-x-auto rounded-lg border border-slate-800 bg-[#0D111A] p-3">
            <img
              src={rawTurnaroundSheetUrl}
              alt="AI 原始转向条带"
              width={640}
              height={160}
              className="mx-auto max-h-40 w-auto rounded object-contain pixel-crisp"
            />
          </div>
        )}

        <div className="mx-auto grid max-w-5xl grid-cols-1 gap-3 sm:grid-cols-3">
          {COMPASS_GRID.map((slot) => {
            if (slot === 'CENTER') {
              return (
                <div
                  key="CENTER"
                  className="flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-800 bg-[#0D111A]/80 p-4 text-center"
                >
                  <Compass className="mb-2 h-7 w-7 text-cyan-400/70" aria-hidden="true" />
                  <div className="text-xs font-semibold text-slate-200 tabular-nums">
                    主方向 {readyCanonicalCount}/{canonicalDirs.length} 已就绪
                  </div>
                  <p className="mt-1 font-mono text-[11px] text-slate-400 tabular-nums">
                    {spriteSize}×{spriteSize}px · {DIRECTION_MODE_LABELS_ZH[directionMode]}
                  </p>
                  <p className="mt-1 text-[11px] text-slate-500">
                    已自动统一身高与脚底基线
                  </p>
                </div>
              )
            }

            const buf = processedAnchors[slot] ?? null
            const mirroredFrom = directionMode === 'mirror_5' ? MIRROR_SOURCE[slot] : undefined
            const isRegen = regeneratingDir === slot
            const isMasterSouth = slot === 'S'

            return (
              <div
                key={slot}
                className={`flex flex-col rounded-xl border p-3 transition-colors duration-150 ${
                  isMasterSouth
                    ? 'border-cyan-500/35 bg-[#0D111A]'
                    : 'border-slate-800 bg-[#0D111A] hover:border-slate-700'
                }`}
              >
                <div className="mb-2.5 flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-cyan-300">
                      {slot}
                    </span>
                    <span className="truncate text-xs font-medium text-slate-200">
                      {DIRECTION_LABELS_ZH[slot].split(' ')[0]}
                    </span>
                    {isMasterSouth && (
                      <span className="shrink-0 rounded bg-cyan-500/15 px-1.5 py-0.5 text-[10px] text-cyan-300">
                        定妆基准
                      </span>
                    )}
                  </div>

                  {mirroredFrom ? (
                    <span
                      className="inline-flex shrink-0 items-center gap-1 rounded bg-slate-800/90 px-1.5 py-0.5 text-[11px] text-slate-300"
                      title={`由 ${mirroredFrom} 方向水平镜像生成`}
                    >
                      <FlipHorizontal2 className="h-3 w-3 text-slate-400" aria-hidden="true" />
                      <span>镜像 {mirroredFrom}</span>
                    </span>
                  ) : (
                    <button
                      type="button"
                      disabled={busy || isRegen || demoMode}
                      onClick={() => void onRegenerateSingleDir(slot)}
                      aria-label={`单独重刷 ${slot} 方向`}
                      title={
                        demoMode
                          ? '切换到顶部「AI 实时」模式可单独重刷某个方向'
                          : `单独重新生成 ${slot} 方向`
                      }
                      className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md border border-slate-700/80 bg-[#111622] px-2 py-0.5 text-[11px] font-medium text-slate-300 transition-colors duration-150 hover:border-cyan-400/50 hover:text-cyan-200 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      {isRegen ? (
                        <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                      ) : (
                        <RefreshCw className="h-3 w-3" aria-hidden="true" />
                      )}
                      <span>{isRegen ? '重刷中…' : '重刷'}</span>
                    </button>
                  )}
                </div>

                <div className="flex h-40 w-full items-center justify-center rounded-lg pixel-checker-sm">
                  {buf ? (
                    <PixelCanvas buffer={buf} displaySize={136} showBaseline footMarginPx={2} />
                  ) : (
                    <span className="text-xs text-slate-500">待生成</span>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      </section>

      {/* Bottom Wayfinding Bar + Collapsible Concise Guide */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={onPrevStage}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-800 bg-[#111622] px-3.5 py-2 text-xs font-medium text-slate-300 transition-colors duration-150 hover:border-slate-700 hover:text-white"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          <span>返回第 1 步：角色定妆</span>
        </button>

        <button
          type="button"
          disabled={!hasAllAnchors || busy}
          onClick={onNextStage}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-emerald-500 px-5 py-2 text-xs font-semibold text-slate-950 transition-colors duration-150 hover:bg-emerald-400 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-45"
        >
          <span>锚点无误，进入第 3 步：动画与导出</span>
          <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>

      {/* Collapsible Native <details> Tip (zero clutter when not needed) */}
      <details className="group rounded-xl border border-slate-800/80 bg-[#111622]/70 px-4 py-3 text-xs text-slate-400">
        <summary className="flex cursor-pointer list-none items-center justify-between font-medium text-slate-300 select-none">
          <span>小提示：为什么先确认 8 方位锚点再生成动画？</span>
          <ChevronDown
            className="h-4 w-4 text-slate-500 transition-transform duration-150 group-open:rotate-180"
            aria-hidden="true"
          />
        </summary>
        <div className="mt-3 grid grid-cols-1 gap-3 border-t border-slate-800/80 pt-3 sm:grid-cols-3">
          <div>
            <div className="font-medium text-slate-200">1. 防止转身走样</div>
            <p className="mt-1 leading-relaxed">
              先把正、侧、背的披风、发型和身高对齐，后续生成行走或攻击动画时角色不会忽高忽矮。
            </p>
          </div>
          <div>
            <div className="font-medium text-slate-200">2. 单向低成本修补</div>
            <p className="mt-1 leading-relaxed">
              哪个斜角不满意直接点该格右上角「重刷」单独补画，不必整套推倒重来。
            </p>
          </div>
          <div>
            <div className="font-medium text-slate-200">3. 动画无缝循环</div>
            <p className="mt-1 leading-relaxed">
              每个方向的锚点会作为第 3 步动画生成的首尾基准帧，先锁好锚点最省时间与费用。
            </p>
          </div>
        </div>
      </details>
    </div>
  )
}
