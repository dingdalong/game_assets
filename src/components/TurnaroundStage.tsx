import { useEffect, useRef, useState } from 'react'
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
  Palette,
  Pencil,
  RefreshCw,
  Ruler,
  Sparkles,
  Upload,
  X,
} from 'lucide-react'
import {
  CANONICAL_5,
  DEFAULT_HD_STYLE_CAPABILITIES,
  DEFAULT_PIXEL_STYLE_CAPABILITIES,
  DIRECTION_LABELS_ZH,
  DIRECTION_MODE_LABELS_ZH,
  DIRECTIONS_8,
  estimateDataUrlBytes,
  estimateImageUnitUsd,
  formatBytesApprox,
  formatUsdApprox,
  GEMINI_IMAGE_SIZE_PIXELS,
  MIRROR_SOURCE,
  PERSPECTIVE_LABELS_ZH,
  SOURCE_RENDER_LABELS_ZH,
  type Direction8,
  type DirectionMode,
  type GeminiImageSize,
  type PerspectiveMode,
  type PixelProcessConfig,
  type ProjectHistoryEntry,
  type SourceRenderMode,
  type SpriteCalibrationAnchor,
  type SpriteSize,
  type StyleCapabilities,
} from '@shared/types'
import type { PixelBuffer } from '@shared/pixelCore'
import { PixelCanvas } from './PixelCanvas'
import {
  CanvasMarkupMaskOverlay,
  type CanvasOverlayExport,
} from './CanvasMarkupMaskOverlay'
import { VersionPickerPopover } from './VersionPickerPopover'

interface TurnaroundStageProps {
  directionMode: DirectionMode
  onDirectionModeChange: (mode: DirectionMode) => void
  perspective: PerspectiveMode
  sourceRenderMode: SourceRenderMode
  imageSize?: GeminiImageSize
  onImageSizeChange?: (size: GeminiImageSize) => void
  onOpenBibleModal?: () => void
  isAsymmetrical?: boolean
  rawTurnaroundSheetUrl: string | null
  rawAnchorsDataUrl?: Partial<Record<Direction8, string>>
  rawAnchorSize?: { width: number; height: number } | null
  processedAnchors: Partial<Record<Direction8, PixelBuffer>>
  processConfig: PixelProcessConfig
  onProcessConfigChange: (next: PixelProcessConfig) => void
  capabilities?: StyleCapabilities
  smooth?: boolean
  demoMode: boolean
  busy: boolean
  busyLabel: string
  regeneratingDir: Direction8 | null
  onGenerateTurnaround: (opts?: {
    targetDirections?: Direction8[]
    modeLabel?: string
  }) => Promise<void>
  onRegenerateSingleDir: (dir: Direction8) => Promise<void>
  onEditSingleDir?: (
    dir: Direction8,
    instruction: string,
    overlay?: { maskDataUrl?: string | null; markupDataUrl?: string | null }
  ) => Promise<void>
  onImportExternalTurnaround: (file: File, cols: 4 | 8) => Promise<void>
  anchorCalibrations?: Partial<Record<Direction8, SpriteCalibrationAnchor>>
  calibratingAnchors?: boolean
  onCalibrateAllAnchors?: () => Promise<void>
  onOpenAnchorCalibrator?: (dir: Direction8) => void
  turnaroundBatchHistory?: ProjectHistoryEntry[]
  activeTurnaroundVersionId?: string | null
  anchorHistoryByDir?: Partial<Record<Direction8, ProjectHistoryEntry[]>>
  activeAnchorVersionIds?: Partial<Record<Direction8, string>>
  onRestoreHistoryVersion?: (snapshotId: string) => Promise<void>
  onToggleHistoryStar?: (snapshotId: string) => Promise<void>
  onDeleteHistoryVersion?: (snapshotId: string) => Promise<void>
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
  imageSize = '1K',
  onImageSizeChange,
  onOpenBibleModal,
  isAsymmetrical = false,
  rawTurnaroundSheetUrl,
  rawAnchorsDataUrl = {},
  rawAnchorSize = null,
  processedAnchors,
  processConfig,
  onProcessConfigChange,
  capabilities,
  smooth = false,
  demoMode,
  busy,
  busyLabel,
  regeneratingDir,
  onGenerateTurnaround,
  onRegenerateSingleDir,
  onEditSingleDir,
  onImportExternalTurnaround,
  anchorCalibrations = {},
  calibratingAnchors = false,
  onCalibrateAllAnchors,
  onOpenAnchorCalibrator,
  turnaroundBatchHistory = [],
  activeTurnaroundVersionId = null,
  anchorHistoryByDir = {},
  activeAnchorVersionIds = {},
  onRestoreHistoryVersion,
  onToggleHistoryStar,
  onDeleteHistoryVersion,
  onPrevStage,
  onNextStage,
}: TurnaroundStageProps) {
  const [showRawSheet, setShowRawSheet] = useState(false)
  const [tileZoom, setTileZoom] = useState<'actual' | 'fit'>(() => (smooth ? 'actual' : 'fit'))
  const [editingDir, setEditingDir] = useState<Direction8 | null>(null)
  const [dirEditPrompt, setDirEditPrompt] = useState('')
  const [dirOverlayOpen, setDirOverlayOpen] = useState(false)
  const [dirOverlayPayload, setDirOverlayPayload] = useState<CanvasOverlayExport | null>(null)
  const [rawSheetNaturalSize, setRawSheetNaturalSize] = useState<{
    width: number
    height: number
  } | null>(null)
  const importRef = useRef<HTMLInputElement>(null)
  const rawSheetBytes = estimateDataUrlBytes(rawTurnaroundSheetUrl)

  useEffect(() => {
    setTileZoom(smooth ? 'actual' : 'fit')
  }, [smooth])

  const spriteSize = processConfig.targetSize
  const postIsHdSmooth = processConfig.outputMode === 'hd_smooth'
  const deviceDpr =
    typeof window !== 'undefined' ? Math.max(1, Math.min(3, window.devicePixelRatio || 1)) : 1
  const effectiveCapabilities =
    capabilities ??
    (postIsHdSmooth ? DEFAULT_HD_STYLE_CAPABILITIES : DEFAULT_PIXEL_STYLE_CAPABILITIES)
  const postSizeOptions: SpriteSize[] = effectiveCapabilities.allowedSpriteSizes
  const singleImageCostUsd = estimateImageUnitUsd(imageSize)
  const singleCostLabel = formatUsdApprox(singleImageCostUsd)
  const batchImageCount = directionMode === 'mirror_5' ? 4 : 7
  const batchCostLabel = formatUsdApprox(batchImageCount * singleImageCostUsd)

  const canonicalDirs: Direction8[] =
    directionMode === 'mirror_5' ? [...CANONICAL_5] : [...DIRECTIONS_8]
  const nonSouthCanonical = canonicalDirs.filter((d) => d !== 'S')
  const readyCanonicalCount = canonicalDirs.filter((d) => Boolean(processedAnchors[d])).length
  const readyTotalCount = DIRECTIONS_8.filter((d) => Boolean(processedAnchors[d])).length
  const hasAllAnchors = Boolean(processedAnchors.S && processedAnchors.N && processedAnchors.E)
  const hasBackAnchor = Boolean(processedAnchors.N)
  const missingCanonicalDirs = nonSouthCanonical.filter((d) => !processedAnchors[d])
  const missingAxisDirs = (['N', 'E'] as Direction8[]).filter((d) => !processedAnchors[d])
  const nonBackDirs = nonSouthCanonical.filter((d) => d !== 'N')
  const nonBackCostLabel = formatUsdApprox(nonBackDirs.length * singleImageCostUsd)
  const missingDirsCostLabel = formatUsdApprox(missingCanonicalDirs.length * singleImageCostUsd)
  const missingAxisCostLabel = formatUsdApprox(missingAxisDirs.length * singleImageCostUsd)
  const calibratedCanonicalCount = canonicalDirs.filter((d) => Boolean(anchorCalibrations[d])).length
  const manualCanonicalCount = canonicalDirs.filter(
    (d) => anchorCalibrations[d]?.source === 'manual'
  ).length

  return (
    <div className="space-y-4">
      {/* Compact Stage Header & AI Image Generation Controls */}
      <section className="space-y-3 rounded-xl border border-slate-800/90 bg-[#111622] p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-base font-semibold text-white">8 方位站立锚点</h1>
              <span className="rounded-md border border-cyan-500/30 bg-cyan-500/10 px-2 py-0.5 font-mono text-[10px] font-medium text-cyan-200 tabular-nums">
                AI 生图 · Nano Banana 3 ({imageSize})
              </span>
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
              <span className="rounded-md border border-slate-800 bg-[#0D111A] px-2 py-0.5 font-mono text-[11px] text-slate-400">
                {PERSPECTIVE_LABELS_ZH[perspective].split(' ')[0]} ·{' '}
                {SOURCE_RENDER_LABELS_ZH[sourceRenderMode]}
              </span>
            </div>
            <p className="text-xs text-slate-400">
              {directionMode === 'mirror_5'
                ? '复用正面 S 底片，调用 AI 生图生成 4 个主方向（SE / E / NE / N）并免费镜像其余 3 向；仅点「生成 / 重刷」时计费。'
                : '复用正面 S 底片，调用 AI 生图独立生成其余 7 个方向，保留左右手武器与肩甲差异；仅点「生成 / 重刷」时计费。'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Direction Mode Switch */}
            <div
              role="group"
              aria-label="AI 方位生图策略"
              className="flex items-center rounded-lg border border-slate-800 bg-[#0D111A] p-0.5 text-xs"
            >
              <button
                type="button"
                disabled={busy}
                aria-pressed={directionMode === 'mirror_5'}
                onClick={() => onDirectionModeChange('mirror_5')}
                title={`AI 生成 4 张主方向并免费镜像 3 向，预估 ${formatUsdApprox(4 * singleImageCostUsd)}`}
                className={`cursor-pointer rounded-md px-2.5 py-1 font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50 ${
                  directionMode === 'mirror_5'
                    ? 'bg-cyan-500/18 text-cyan-200 ring-1 ring-cyan-400/35'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {DIRECTION_MODE_LABELS_ZH.mirror_5}
                <span className="ml-1 font-mono text-[10px] opacity-75">4张</span>
              </button>
              <button
                type="button"
                disabled={busy}
                aria-pressed={directionMode === 'full_8'}
                onClick={() => onDirectionModeChange('full_8')}
                title={`AI 独立生成其余 7 向（含非对称细节），预估 ${formatUsdApprox(7 * singleImageCostUsd)}`}
                className={`cursor-pointer rounded-md px-2.5 py-1 font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50 ${
                  directionMode === 'full_8'
                    ? 'bg-cyan-500/18 text-cyan-200 ring-1 ring-cyan-400/35'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {DIRECTION_MODE_LABELS_ZH.full_8}
                <span className="ml-1 font-mono text-[10px] opacity-75">7张</span>
              </button>
            </div>

            {/* AI Output Resolution Switch (Nano Banana 3: 1K / 2K / 4K) */}
            {onImageSizeChange && (
              <div
                role="group"
                aria-label="AI 出图分辨率"
                className="flex items-center rounded-lg border border-slate-800 bg-[#0D111A] p-0.5 text-xs"
              >
                {(['1K', '2K', '4K'] as const).map((sz) => {
                  const active = imageSize === sz
                  return (
                    <button
                      key={sz}
                      type="button"
                      disabled={busy}
                      aria-pressed={active}
                      onClick={() => onImageSizeChange(sz)}
                      title={`Nano Banana 3 单向原图输出 ${GEMINI_IMAGE_SIZE_PIXELS[sz]}×${GEMINI_IMAGE_SIZE_PIXELS[sz]}px（约 ${formatUsdApprox(estimateImageUnitUsd(sz))}/张）`}
                      className={`cursor-pointer rounded-md px-2 py-1 font-mono font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50 ${
                        active
                          ? 'bg-cyan-500/18 text-cyan-200 ring-1 ring-cyan-400/35'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {sz}
                    </button>
                  )
                })}
              </div>
            )}

            {!demoMode && turnaroundBatchHistory.length > 0 && onRestoreHistoryVersion && (
              <VersionPickerPopover
                entries={turnaroundBatchHistory}
                activeVersionId={activeTurnaroundVersionId}
                triggerLabel="转向批次"
                panelTitle="8 方位转向版本库"
                showQuickCompare
                quickCompareLabel="切上一批"
                disabled={busy}
                onSelectVersion={onRestoreHistoryVersion}
                onToggleStar={onToggleHistoryStar}
                onDeleteVersion={onDeleteHistoryVersion}
              />
            )}

            {onOpenBibleModal && (
              <button
                type="button"
                onClick={onOpenBibleModal}
                title="查看、手改或让 AI 看图重写角色一致性描述（控制 8 方位外观与左右手一致性）"
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-700/80 bg-[#0D111A] px-2.5 py-1.5 text-xs font-medium text-slate-200 transition-colors duration-150 hover:border-amber-400/50 hover:text-amber-100"
              >
                <Palette className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
                <span>一致性描述</span>
              </button>
            )}

            {onCalibrateAllAnchors && readyCanonicalCount > 0 && (
              <button
                type="button"
                disabled={busy || calibratingAnchors || demoMode}
                onClick={() => void onCalibrateAllAnchors()}
                title={
                  demoMode
                    ? '当前为演示/离线模式，可直接点单向卡片上的「标尺」手动微调 ($0)'
                    : '一次性拼图调用 Gemini 4 视觉定标全部已生成方向（自动排除高举长枪、护手、翅膀与光环，并保留已手动锁定的方向；约 $0.002）'
                }
                className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-45 ${
                  calibratedCanonicalCount > 0
                    ? 'border-emerald-500/45 bg-emerald-500/12 text-emerald-200 hover:bg-emerald-500/20'
                    : 'border-amber-500/45 bg-amber-500/12 text-amber-200 hover:bg-amber-500/20'
                }`}
              >
                {calibratingAnchors ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span className="tabular-nums">
                  {calibratingAnchors
                    ? 'AI 定标中…'
                    : calibratedCanonicalCount > 0
                      ? `AI 定标 ${calibratedCanonicalCount}/${canonicalDirs.length}${manualCanonicalCount > 0 ? ` (手${manualCanonicalCount})` : ''}`
                      : 'AI 视觉定标 (~$0.002)'}
                </span>
              </button>
            )}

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
              title="免费 ($0) 导入外部生成的 4:1 或 8:1 横排转向图"
            >
              <Upload className="h-3.5 w-3.5" aria-hidden="true" />
              <span>导入转向图</span>
            </button>

            {/* Secondary 3-View Axis / Reuse-N Action (Zero extra cost vs full turnaround!) */}
            {!demoMode && missingAxisDirs.length > 0 && (
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void onGenerateTurnaround({
                    targetDirections: missingAxisDirs,
                    modeLabel: `三视图主轴（${missingAxisDirs.join(' + ')}）`,
                  })
                }
                title={`先独立生成 1:1 满画幅 ${missingAxisDirs.join(' + ')} 凑齐三视图（正 S / 侧 E / 背 N）供你检查与微调，后续补齐斜角自动复用不重复收费；预估 ${missingAxisCostLabel}`}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-indigo-400/45 bg-indigo-500/15 px-3 py-1.5 text-xs font-semibold text-indigo-100 transition-colors duration-150 hover:bg-indigo-500/25 disabled:cursor-not-allowed disabled:opacity-45"
              >
                <Compass className="h-3.5 w-3.5 text-indigo-300" aria-hidden="true" />
                <span className="tabular-nums">
                  先出主轴 {missingAxisDirs.join('+')} ({missingAxisCostLabel})
                </span>
              </button>
            )}

            {!demoMode && hasBackAnchor && missingCanonicalDirs.length === 0 && (
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void onGenerateTurnaround({
                    targetDirections: nonBackDirs,
                    modeLabel: `按当前 S+N 重刷其余 ${nonBackDirs.length} 向`,
                  })
                }
                title={`保留你当前已确认的正面 S 与背面 N ($0)，用 S + N 双图参考一次性重刷其余 ${nonBackDirs.length} 个方向（${nonBackDirs.join('/')}），让侧面与后斜角严格统一到当前背面；预估 ${nonBackCostLabel}`}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-indigo-400/45 bg-indigo-500/15 px-3 py-1.5 text-xs font-semibold text-indigo-100 transition-colors duration-150 hover:bg-indigo-500/25 disabled:cursor-not-allowed disabled:opacity-45"
              >
                <RefreshCw className="h-3.5 w-3.5 text-indigo-300" aria-hidden="true" />
                <span className="tabular-nums">
                  按当前 S+N 重刷其余 {nonBackDirs.length} 向 ({nonBackCostLabel})
                </span>
              </button>
            )}

            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void onGenerateTurnaround(
                  !demoMode && hasBackAnchor && missingCanonicalDirs.length > 0
                    ? {
                        targetDirections: missingCanonicalDirs,
                        modeLabel: `按三视图补齐其余 ${missingCanonicalDirs.length} 向`,
                      }
                    : undefined
                )
              }
              title={
                demoMode
                  ? '加载当前范例的 8 方位锚点'
                  : hasBackAnchor && missingCanonicalDirs.length > 0
                    ? `复用已就绪的正面 S 与背面 N ($0)，仅补齐缺失的 ${missingCanonicalDirs.join('/')} 共 ${missingCanonicalDirs.length} 张，预估 ${missingDirsCostLabel}`
                    : `两波三视图生成：正面 S 复用 ($0) → 第 1 波先生成正背 N 并锁定背面外观 → 第 2 波用 S + N 双图并行生成其余方向，共 ${batchImageCount} 张，预估 ${batchCostLabel}`
              }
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
                  <span className="tabular-nums">
                    {demoMode
                      ? hasAllAnchors
                        ? '重新加载全部锚点'
                        : '加载 8 向范例锚点'
                      : hasBackAnchor && missingCanonicalDirs.length > 0
                        ? `按 S+N 补齐其余 ${missingCanonicalDirs.length} 向 (${missingDirsCostLabel})`
                        : directionMode === 'mirror_5'
                          ? hasAllAnchors
                            ? `两波重刷其余 4 主向 (${batchCostLabel})`
                            : `两波补齐 4 主向 (${batchCostLabel})`
                          : hasAllAnchors
                            ? `两波重刷其余 7 向 (${batchCostLabel})`
                            : `两波补齐其余 7 向 (${batchCostLabel})`}
                  </span>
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

        {/* Transparent Pipeline I/O Summary Strip */}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-slate-800/80 bg-[#0D111A]/85 px-3 py-1.5 font-mono text-[11px] text-slate-400 tabular-nums">
          <span className="font-sans font-medium text-slate-500">两波三视图链路</span>
          <span>
            复用正面 S ({rawAnchorSize ? `${rawAnchorSize.width}px` : `${GEMINI_IMAGE_SIZE_PIXELS[imageSize]}px`} · $0)
          </span>
          <span aria-hidden="true" className="text-slate-600">
            →
          </span>
          <span className="text-indigo-300">
            先锁正背 N {hasBackAnchor ? '(已就绪)' : '(第 1 波)'}
          </span>
          <span aria-hidden="true" className="text-slate-600">
            →
          </span>
          <span className="text-cyan-300">
            以 S + N 双图 + 真 3D 素模生成其余各向 ({imageSize} 1:1 透明 PNG · 单向重刷也自动沿用 N)
          </span>
          <span aria-hidden="true" className="text-slate-600">
            →
          </span>
          <span className="text-emerald-300">本地后期 {spriteSize}px ($0)</span>
          {imageSize !== '1K' && (
            <span className="font-sans text-[10px] text-amber-300">
              · 提示：第 3 步视频会自动缩至 720p，仅需静态超清 8 向图时才建议用 {imageSize}
            </span>
          )}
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

      {/* Main Full-Width 3x3 Compass Workspace (Local $0 Post-Processed Preview) */}
      <section className="rounded-xl border border-slate-800/90 bg-[#111622] p-4 sm:p-5">
        <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-semibold text-white">8 方位罗盘预览</h2>
            <span className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] font-medium text-emerald-300 tabular-nums">
              本地后期成品 · $0
            </span>
            <span className="text-xs text-slate-400">
              基于 AI 转向底片实时缩放对齐（不改原图）
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Local $0 Post-Processing Size Bar */}
            <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-slate-800 bg-[#0D111A] px-2.5 py-1">
              <span className="text-[11px] text-slate-400">
                后期输出尺寸 <span className="text-slate-500">($0)</span>
              </span>
              <div className="flex items-center gap-1">
                {postSizeOptions.map((sz) => (
                  <button
                    key={sz}
                    type="button"
                    aria-pressed={processConfig.targetSize === sz}
                    onClick={() =>
                      onProcessConfigChange({
                        ...processConfig,
                        targetSize: sz,
                        footMarginPx: postIsHdSmooth && sz >= 256 ? 4 : 2,
                        maxColors:
                          sz >= 64
                            ? Math.max(processConfig.maxColors, 40)
                            : Math.min(processConfig.maxColors, 24),
                      })
                    }
                    className={`cursor-pointer rounded border px-1.5 py-0.5 font-mono text-[11px] tabular-nums transition-colors duration-150 ${
                      processConfig.targetSize === sz
                        ? postIsHdSmooth
                          ? 'border-emerald-400/70 bg-emerald-500/18 text-emerald-200'
                          : 'border-cyan-400/70 bg-cyan-500/18 text-cyan-200'
                        : 'border-slate-800 bg-[#111622] text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {sz}px
                  </button>
                ))}
              </div>
              <div
                role="group"
                aria-label="罗盘预览比例"
                className="ml-0.5 inline-flex items-center rounded border border-slate-800 bg-[#111622] p-0.5 text-[10px]"
              >
                <button
                  type="button"
                  aria-pressed={tileZoom === 'actual'}
                  onClick={() => setTileZoom('actual')}
                  title={`按真实物理像素 1:1 预览（${spriteSize}px 对应物理 ${spriteSize}×${spriteSize} 像素点，单格上限 136pt）`}
                  className={`cursor-pointer rounded px-1.5 py-0.5 transition-colors duration-150 ${
                    tileZoom === 'actual'
                      ? smooth
                        ? 'bg-emerald-500/20 text-emerald-200'
                        : 'bg-cyan-500/20 text-cyan-200'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  1:1 实寸
                </button>
                <button
                  type="button"
                  aria-pressed={tileZoom === 'fit'}
                  onClick={() => setTileZoom('fit')}
                  title={smooth ? '放大填满罗盘格' : '整数倍放大罗盘格（无像素大小不均）'}
                  className={`cursor-pointer rounded px-1.5 py-0.5 transition-colors duration-150 ${
                    tileZoom === 'fit'
                      ? smooth
                        ? 'bg-emerald-500/20 text-emerald-200'
                        : 'bg-cyan-500/20 text-cyan-200'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {smooth ? '适应格' : '整数放大'}
                </button>
              </div>
            </div>

            {rawTurnaroundSheetUrl && (
              <button
                type="button"
                onClick={() => setShowRawSheet((v) => !v)}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1 text-xs font-medium text-cyan-300 transition-colors duration-150 hover:border-slate-700 hover:text-cyan-200"
              >
                <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{showRawSheet ? '收起 AI 原图底片' : '查看 AI 原图底片'}</span>
              </button>
            )}
          </div>
        </div>

        {showRawSheet && rawTurnaroundSheetUrl && (
          <div className="mb-4 overflow-x-auto rounded-lg border border-slate-800 bg-[#0D111A] p-3">
            <img
              src={rawTurnaroundSheetUrl}
              alt="AI 原始转向条带底片"
              width={640}
              height={160}
              onLoad={(e) => {
                const img = e.currentTarget
                if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                  setRawSheetNaturalSize({ width: img.naturalWidth, height: img.naturalHeight })
                }
              }}
              className={`mx-auto max-h-40 w-auto rounded object-contain ${smooth ? '' : 'pixel-crisp'}`}
            />
            <div className="mt-2 flex flex-wrap items-center justify-center gap-2 font-mono text-[11px] text-slate-300 tabular-nums">
              <span className="text-cyan-300">
                AI 原始转向底片
                {rawSheetNaturalSize
                  ? ` · ${rawSheetNaturalSize.width}×${rawSheetNaturalSize.height}px`
                  : ''}
              </span>
              {rawAnchorSize && (
                <>
                  <span aria-hidden="true" className="text-slate-600">
                    ·
                  </span>
                  <span>单向底片 {rawAnchorSize.width}×{rawAnchorSize.height}px</span>
                </>
              )}
              {rawSheetBytes !== null && (
                <>
                  <span aria-hidden="true" className="text-slate-600">
                    ·
                  </span>
                  <span>PNG · 约 {formatBytesApprox(rawSheetBytes)}</span>
                </>
              )}
              <span aria-hidden="true" className="text-slate-600">
                ·
              </span>
              <span className="text-slate-400">未经上方本地后期缩放</span>
            </div>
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
                    {rawAnchorSize ? `底片 ${rawAnchorSize.width}×${rawAnchorSize.height}px → ` : ''}
                    后期 {spriteSize}×{spriteSize}px
                  </p>
                  <p className="mt-1 text-[11px] text-slate-500">
                    {DIRECTION_MODE_LABELS_ZH[directionMode]} · 已对齐身高基线 ($0)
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
                      <span
                        title="正面南向 S 直接复用第 1 步定妆图，批量生成时不重复计费 ($0)"
                        className="shrink-0 rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300"
                      >
                        复用定妆 · $0
                      </span>
                    )}
                    {slot === 'N' && Boolean(buf) && (
                      <span
                        title="正北 N 作为背面视觉基准：重刷 NW / NE / E / W / SE / SW 时会自动同时参考正面 S 与当前背面 N"
                        className="shrink-0 rounded bg-indigo-500/18 px-1.5 py-0.5 font-mono text-[10px] text-indigo-200"
                      >
                        背面基准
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
                    <div className="flex shrink-0 items-center gap-1">
                      {onOpenAnchorCalibrator && buf && (
                        <button
                          type="button"
                          onClick={() => onOpenAnchorCalibrator(slot)}
                          aria-label={`微调 ${slot} 方向标尺`}
                          title={
                            anchorCalibrations[slot]
                              ? `已定标（${anchorCalibrations[slot]!.source === 'manual' ? '手动锁定' : 'AI 视觉定标'}${anchorCalibrations[slot]!.note ? ` · ${anchorCalibrations[slot]!.note}` : ''}），点此手拖标尺微调 ($0)`
                              : `打开 ${slot} 方向标尺微调（$0 手拖头顶/脚底/中轴线）`
                          }
                          className={`inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-medium transition-colors duration-150 ${
                            anchorCalibrations[slot]
                              ? anchorCalibrations[slot]!.source === 'manual'
                                ? 'border-amber-400/55 bg-amber-500/15 text-amber-200'
                                : 'border-emerald-400/45 bg-emerald-500/12 text-emerald-200'
                              : 'border-slate-700/80 bg-[#111622] text-slate-300 hover:border-amber-400/50 hover:text-amber-200'
                          }`}
                        >
                          <Ruler className="h-3 w-3" aria-hidden="true" />
                          <span>
                            {anchorCalibrations[slot]
                              ? anchorCalibrations[slot]!.source === 'manual'
                                ? '手标'
                                : 'AI标'
                              : '标尺'}
                          </span>
                        </button>
                      )}
                      {onEditSingleDir && buf && !demoMode && (
                        <button
                          type="button"
                          disabled={busy || isRegen}
                          onClick={() => {
                            if (editingDir === slot) {
                              setEditingDir(null)
                            } else {
                              setEditingDir(slot)
                              setDirEditPrompt('')
                            }
                          }}
                          aria-label={`局部微调 ${slot} 方向`}
                          title={`基于当前 ${slot} 锚点定向局部微调（如改左右手、调披风/武器位置），预估 ${singleCostLabel}`}
                          className={`inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-40 ${
                            editingDir === slot
                              ? 'border-amber-400/60 bg-amber-500/15 text-amber-200'
                              : 'border-slate-700/80 bg-[#111622] text-slate-300 hover:border-amber-400/50 hover:text-amber-200'
                          }`}
                        >
                          <Pencil className="h-3 w-3" aria-hidden="true" />
                          <span>微调</span>
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busy || isRegen || demoMode}
                        onClick={() => void onRegenerateSingleDir(slot)}
                        aria-label={`单独重刷 ${slot} 方向`}
                        title={
                          demoMode
                            ? '切换到顶部「AI 实时」模式可单独重刷某个方向'
                            : hasBackAnchor && slot !== 'S' && slot !== 'N'
                              ? `调用 Nano Banana 3 (${imageSize}) 结合正面 S + 当前背面 N 双图参考单独重刷 ${slot}，预估费用 ${singleCostLabel}`
                              : `调用 Nano Banana 3 (${imageSize}) 单独重新生成 ${slot} 方向底片，预估费用 ${singleCostLabel}`
                        }
                        className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md border border-slate-700/80 bg-[#111622] px-2 py-0.5 text-[11px] font-medium text-slate-300 transition-colors duration-150 hover:border-cyan-400/50 hover:text-cyan-200 disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        {isRegen ? (
                          <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                        ) : (
                          <RefreshCw className="h-3 w-3" aria-hidden="true" />
                        )}
                        <span className="tabular-nums">
                          {isRegen ? '重刷中…' : demoMode ? '重刷' : `重刷 ${singleCostLabel}`}
                        </span>
                      </button>
                      {!demoMode &&
                        (anchorHistoryByDir[slot]?.length || 0) > 0 &&
                        onRestoreHistoryVersion && (
                          <VersionPickerPopover
                            entries={anchorHistoryByDir[slot]!}
                            activeVersionId={activeAnchorVersionIds[slot]}
                            triggerLabel="历史"
                            panelTitle={`${slot} 方向锚点版本库`}
                            compact
                            disabled={busy || isRegen}
                            onSelectVersion={onRestoreHistoryVersion}
                            onToggleStar={onToggleHistoryStar}
                            onDeleteVersion={onDeleteHistoryVersion}
                          />
                        )}
                    </div>
                  )}
                </div>

                <div className="flex h-40 w-full items-center justify-center rounded-lg pixel-checker-sm">
                  {buf ? (
                    <PixelCanvas
                      buffer={buf}
                      displaySize={
                        tileZoom === 'actual'
                          ? Math.max(16, Math.min(136, buf.width / deviceDpr))
                          : 136
                      }
                      showBaseline
                      footMarginPx={smooth && buf.width >= 256 ? 4 : 2}
                      smooth={smooth}
                    />
                  ) : (
                    <span className="text-xs text-slate-500">待生成</span>
                  )}
                </div>

                {editingDir === slot && onEditSingleDir && !demoMode && (
                  <div className="mt-2 space-y-2 border-t border-slate-800/80 pt-2">
                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        aria-label={`${slot} 方向局部微调指令`}
                        value={dirEditPrompt}
                        disabled={busy || isRegen}
                        onChange={(e) => setDirEditPrompt(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault()
                            if (e.nativeEvent.isComposing || e.keyCode === 229) return
                            const cmd = dirEditPrompt.trim()
                            if (!cmd || busy || isRegen) return
                            const overlay =
                              dirOverlayOpen && dirOverlayPayload?.hasDrawing
                                ? {
                                    maskDataUrl: dirOverlayPayload.maskDataUrl,
                                    markupDataUrl: dirOverlayPayload.markupDataUrl,
                                  }
                                : undefined
                            setEditingDir(null)
                            setDirEditPrompt('')
                            setDirOverlayOpen(false)
                            setDirOverlayPayload(null)
                            void onEditSingleDir(slot, cmd, overlay)
                          }
                        }}
                        placeholder="如：改用前景右手握枪，左手收于胸后…"
                        className="min-w-0 flex-1 rounded-md border border-slate-700 bg-[#111622] px-2 py-1 text-[11px] text-slate-100 placeholder-slate-500 focus:border-amber-400 focus:outline-none"
                      />
                      {rawAnchorsDataUrl[slot] && (
                        <button
                          type="button"
                          aria-pressed={dirOverlayOpen}
                          onClick={() => setDirOverlayOpen((v) => !v)}
                          title="在当前方向锚点上画硬遮罩或红笔圈选"
                          className={`shrink-0 cursor-pointer rounded-md border px-1.5 py-1 text-[10px] font-medium transition-colors ${
                            dirOverlayOpen
                              ? 'border-cyan-400/60 bg-cyan-500/20 text-cyan-100'
                              : 'border-slate-700 bg-[#111622] text-slate-300 hover:border-cyan-400/50'
                          }`}
                        >
                          {dirOverlayOpen ? '收起画板' : '遮罩/圈选'}
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busy || isRegen || !dirEditPrompt.trim()}
                        onClick={() => {
                          const cmd = dirEditPrompt.trim()
                          if (!cmd) return
                          const overlay =
                            dirOverlayOpen && dirOverlayPayload?.hasDrawing
                              ? {
                                  maskDataUrl: dirOverlayPayload.maskDataUrl,
                                  markupDataUrl: dirOverlayPayload.markupDataUrl,
                                }
                              : undefined
                          setEditingDir(null)
                          setDirEditPrompt('')
                          setDirOverlayOpen(false)
                          setDirOverlayPayload(null)
                          void onEditSingleDir(slot, cmd, overlay)
                        }}
                        className="shrink-0 cursor-pointer rounded-md border border-amber-400/50 bg-amber-500/18 px-2 py-1 font-mono text-[10px] font-semibold text-amber-100 transition-colors hover:bg-amber-500/28 disabled:cursor-not-allowed disabled:opacity-45"
                      >
                        应用 {singleCostLabel}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingDir(null)
                          setDirOverlayOpen(false)
                          setDirOverlayPayload(null)
                        }}
                        aria-label="取消微调"
                        className="shrink-0 cursor-pointer rounded p-1 text-slate-500 hover:bg-slate-800 hover:text-slate-200"
                      >
                        <X className="h-3 w-3" aria-hidden="true" />
                      </button>
                    </div>
                    {dirOverlayOpen && rawAnchorsDataUrl[slot] && (
                      <CanvasMarkupMaskOverlay
                        imageUrl={rawAnchorsDataUrl[slot]!}
                        allowedModes={['mask', 'markup']}
                        initialMode="mask"
                        pixelCrisp={!smooth}
                        maxHeightClass="max-h-[220px]"
                        onChange={setDirOverlayPayload}
                      />
                    )}
                  </div>
                )}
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
