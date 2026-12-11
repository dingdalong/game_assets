import { useEffect, useState } from 'react'
import {
  ArrowRight,
  Compass,
  FlipHorizontal2,
  Loader2,
  Pencil,
  RefreshCw,
  Ruler,
  X,
} from 'lucide-react'
import {
  CANONICAL_5,
  DIRECTION_LABELS_ZH,
  DIRECTION_MODE_LABELS_ZH,
  DIRECTIONS_8,
  estimateImageUnitUsd,
  formatUsdApprox,
  MIRROR_SOURCE,
  type Direction8,
  type DirectionMode,
  type GeminiImageSize,
  type SpriteCalibrationAnchor,
} from '@shared/types'
import type { JobItemState } from '@shared/jobs'
import type { PixelBuffer } from '@shared/pixelCore'
import { PixelCanvas } from '@/components/PixelCanvas'
import {
  CanvasMarkupMaskOverlay,
  type CanvasOverlayExport,
} from '@/components/CanvasMarkupMaskOverlay'
import { VersionQuickPopover, type VersionPanelEntry } from '@/components/VersionPanel'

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

export interface AnchorsStepProps {
  directionMode: DirectionMode
  imageSize: GeminiImageSize
  processedAnchors: Partial<Record<Direction8, PixelBuffer>>
  rawAnchorUrls: Partial<Record<Direction8, string>>
  anchorCalibrations: Partial<Record<Direction8, SpriteCalibrationAnchor>>
  targetSize: number
  footMarginPx: number
  isHdSmooth: boolean
  demoMode: boolean
  dirJobStates: Partial<Record<Direction8, { state: JobItemState; progressMessage?: string }>>
  anchorVersionsByDir: Partial<Record<Direction8, VersionPanelEntry[]>>
  activeAnchorVersionIds: Partial<Record<Direction8, string>>
  anchorsBatchVersions: readonly VersionPanelEntry[]
  activeAnchorsBatchVersionId?: string | null
  onRegenerateSingleDir: (dir: Direction8) => void | Promise<void>
  onEditSingleDir: (
    dir: Direction8,
    instruction: string,
    overlay?: { maskDataUrl?: string | null; markupDataUrl?: string | null }
  ) => void | Promise<void>
  onActivateVersion: (versionId: string) => void | Promise<void>
  onToggleStarVersion: (versionId: string, starred: boolean) => void | Promise<void>
  onDeleteVersion: (versionId: string) => void | Promise<void>
  onGoToRefineAnchor: (dir: Direction8) => void
}

export function AnchorsStep({
  directionMode,
  imageSize,
  processedAnchors,
  rawAnchorUrls,
  anchorCalibrations,
  targetSize,
  footMarginPx,
  isHdSmooth,
  demoMode,
  dirJobStates,
  anchorVersionsByDir,
  activeAnchorVersionIds,
  anchorsBatchVersions,
  activeAnchorsBatchVersionId,
  onRegenerateSingleDir,
  onEditSingleDir,
  onActivateVersion,
  onToggleStarVersion,
  onDeleteVersion,
  onGoToRefineAnchor,
}: AnchorsStepProps) {
  const [tileZoom, setTileZoom] = useState<'actual' | 'fit'>(() => (isHdSmooth ? 'actual' : 'fit'))
  const [editingDir, setEditingDir] = useState<Direction8 | null>(null)
  const [dirEditPrompt, setDirEditPrompt] = useState('')
  const [dirOverlayOpen, setDirOverlayOpen] = useState(false)
  const [dirOverlayPayload, setDirOverlayPayload] = useState<CanvasOverlayExport | null>(null)

  useEffect(() => {
    setTileZoom(isHdSmooth ? 'actual' : 'fit')
  }, [isHdSmooth])

  const deviceDpr =
    typeof window !== 'undefined' ? Math.max(1, Math.min(3, window.devicePixelRatio || 1)) : 1
  const singleCostLabel = formatUsdApprox(estimateImageUnitUsd(imageSize))
  const canonicalDirs: Direction8[] =
    directionMode === 'mirror_5' ? [...CANONICAL_5] : [...DIRECTIONS_8]
  const readyCanonicalCount = canonicalDirs.filter((d) => Boolean(processedAnchors[d])).length
  const readyTotalCount = DIRECTIONS_8.filter((d) => Boolean(processedAnchors[d])).length

  return (
    <section className="space-y-4 rounded-xl border border-slate-800/90 bg-[#111622] p-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-sm font-semibold text-white">8 向站立锚点罗盘</h2>
          <span className="rounded bg-emerald-500/15 px-2 py-0.5 font-mono text-[10px] font-medium text-emerald-300 tabular-nums">
            {readyTotalCount}/8 就绪
          </span>
          <span className="text-[11px] text-slate-400">
            {DIRECTION_MODE_LABELS_ZH[directionMode]} · 后期 {targetSize}px
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <div className="inline-flex rounded border border-slate-800 bg-[#0D111A] p-0.5 text-[10px]">
            <button
              type="button"
              aria-pressed={tileZoom === 'actual'}
              onClick={() => setTileZoom('actual')}
              className={`cursor-pointer rounded px-2 py-0.5 ${
                tileZoom === 'actual' ? 'bg-cyan-500/20 text-cyan-200' : 'text-slate-400'
              }`}
            >
              1:1 实寸
            </button>
            <button
              type="button"
              aria-pressed={tileZoom === 'fit'}
              onClick={() => setTileZoom('fit')}
              className={`cursor-pointer rounded px-2 py-0.5 ${
                tileZoom === 'fit' ? 'bg-cyan-500/20 text-cyan-200' : 'text-slate-400'
              }`}
            >
              {isHdSmooth ? '适应格' : '整数放大'}
            </button>
          </div>

          {!demoMode && anchorsBatchVersions.length > 0 && (
            <VersionQuickPopover
              entries={anchorsBatchVersions}
              activeVersionId={activeAnchorsBatchVersionId}
              triggerLabel="锚点批次"
              panelTitle="8 向锚点批次版本"
              showQuickCompare
              quickCompareLabel="切上一批"
              onActivate={(e) => onActivateVersion(e.id)}
              onToggleStar={(e, s) => onToggleStarVersion(e.id, s)}
              onDelete={(e) => onDeleteVersion(e.id)}
            />
          )}

          <button
            type="button"
            onClick={() => onGoToRefineAnchor('S')}
            className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-amber-400/45 bg-amber-500/12 px-2.5 py-1 text-xs font-semibold text-amber-200 hover:bg-amber-500/22"
          >
            <Ruler className="h-3.5 w-3.5" aria-hidden="true" />
            <span>去精修</span>
            <ArrowRight className="h-3 w-3" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* 3x3 Compass Grid */}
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
                  后期 {targetSize}×{targetSize}px
                </p>
                <p className="mt-1 text-[10px] text-slate-500">
                  点各方向卡可单独重刷、硬遮罩微调或快速切版
                </p>
              </div>
            )
          }

          const buf = processedAnchors[slot] ?? null
          const mirroredFrom = directionMode === 'mirror_5' ? MIRROR_SOURCE[slot] : undefined
          const jobInfo = dirJobStates[slot]
          const isRunning = jobInfo?.state === 'running' || jobInfo?.state === 'queued'
          const isMasterSouth = slot === 'S'
          const dirVersions = anchorVersionsByDir[slot] ?? []
          const cal = anchorCalibrations[slot]

          return (
            <div
              key={slot}
              className={`relative flex flex-col rounded-xl border p-3 transition-colors ${
                isMasterSouth
                  ? 'border-cyan-500/35 bg-[#0D111A]'
                  : 'border-slate-800 bg-[#0D111A] hover:border-slate-700'
              }`}
            >
              {/* Card Header */}
              <div className="mb-2 flex flex-wrap items-center justify-between gap-1.5">
                <div className="flex min-w-0 items-center gap-1.5">
                  <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[11px] font-bold text-cyan-300">
                    {slot}
                  </span>
                  <span className="truncate text-xs font-medium text-slate-200">
                    {DIRECTION_LABELS_ZH[slot].split(' ')[0]}
                  </span>
                  {isMasterSouth && (
                    <span className="shrink-0 rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[9px] text-emerald-300">
                      复用 S
                    </span>
                  )}
                  {slot === 'N' && buf && (
                    <span className="shrink-0 rounded bg-indigo-500/18 px-1.5 py-0.5 font-mono text-[9px] text-indigo-200">
                      背面基准
                    </span>
                  )}
                </div>

                {mirroredFrom ? (
                  <span className="inline-flex shrink-0 items-center gap-1 rounded bg-slate-800/90 px-1.5 py-0.5 text-[10px] text-slate-300">
                    <FlipHorizontal2 className="h-3 w-3 text-slate-400" aria-hidden="true" />
                    <span>镜像 {mirroredFrom}</span>
                  </span>
                ) : (
                  <div className="flex shrink-0 items-center gap-1">
                    {buf && (
                      <button
                        type="button"
                        onClick={() => onGoToRefineAnchor(slot)}
                        title={`去 ④ 精修调整 ${slot} 方向标尺 ($0)`}
                        className={`inline-flex cursor-pointer items-center gap-0.5 rounded border px-1.5 py-0.5 text-[10px] font-medium ${
                          cal
                            ? cal.source === 'manual'
                              ? 'border-amber-400/55 bg-amber-500/15 text-amber-200'
                              : 'border-emerald-400/45 bg-emerald-500/12 text-emerald-200'
                            : 'border-slate-700/80 bg-[#111622] text-slate-300 hover:border-amber-400/50 hover:text-amber-200'
                        }`}
                      >
                        <Ruler className="h-2.5 w-2.5" aria-hidden="true" />
                        <span>{cal ? (cal.source === 'manual' ? '手标' : 'AI标') : '标尺'}</span>
                      </button>
                    )}

                    {buf && !demoMode && (
                      <button
                        type="button"
                        disabled={isRunning}
                        onClick={() => {
                          if (editingDir === slot) {
                            setEditingDir(null)
                          } else {
                            setEditingDir(slot)
                            setDirEditPrompt('')
                            setDirOverlayOpen(false)
                            setDirOverlayPayload(null)
                          }
                        }}
                        className={`inline-flex cursor-pointer items-center gap-0.5 rounded border px-1.5 py-0.5 text-[10px] font-medium disabled:opacity-40 ${
                          editingDir === slot
                            ? 'border-amber-400/60 bg-amber-500/15 text-amber-200'
                            : 'border-slate-700/80 bg-[#111622] text-slate-300 hover:border-amber-400/50'
                        }`}
                      >
                        <Pencil className="h-2.5 w-2.5" aria-hidden="true" />
                        <span>微调</span>
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={isRunning || demoMode}
                      onClick={() => void onRegenerateSingleDir(slot)}
                      title={
                        demoMode
                          ? '演示模式：配置 API Key 后可用'
                          : `单方向重新生成 ${slot} (${singleCostLabel})`
                      }
                      className="inline-flex cursor-pointer items-center gap-0.5 rounded border border-slate-700/80 bg-[#111622] px-1.5 py-0.5 text-[10px] font-medium text-slate-300 hover:border-cyan-400/50 hover:text-cyan-200 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      {isRunning ? (
                        <Loader2 className="h-2.5 w-2.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <RefreshCw className="h-2.5 w-2.5" aria-hidden="true" />
                      )}
                      <span>重刷</span>
                    </button>

                    {!demoMode && dirVersions.length > 0 && (
                      <VersionQuickPopover
                        entries={dirVersions}
                        activeVersionId={activeAnchorVersionIds[slot]}
                        panelTitle={`${slot} 方向锚点版本`}
                        compact
                        disabled={isRunning}
                        onActivate={(e) => onActivateVersion(e.id)}
                        onToggleStar={(e, s) => onToggleStarVersion(e.id, s)}
                        onDelete={(e) => onDeleteVersion(e.id)}
                      />
                    )}
                  </div>
                )}
              </div>

              {/* Sprite Tile + Running Overlay */}
              <div className="relative flex h-36 w-full items-center justify-center rounded-lg pixel-checker-sm">
                {buf ? (
                  <PixelCanvas
                    buffer={buf}
                    displaySize={
                      tileZoom === 'actual'
                        ? Math.max(16, Math.min(132, buf.width / deviceDpr))
                        : 132
                    }
                    showBaseline
                    footMarginPx={footMarginPx}
                    smooth={isHdSmooth}
                  />
                ) : (
                  <span className="text-xs text-slate-500">待生成</span>
                )}

                {isRunning && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 rounded-lg bg-slate-950/75 text-center backdrop-blur-[1px]">
                    <Loader2 className="h-5 w-5 animate-spin text-cyan-400" aria-hidden="true" />
                    <span className="px-2 text-[10px] font-medium text-cyan-200">
                      {jobInfo?.progressMessage ||
                        (jobInfo?.state === 'queued' ? '排队中…' : '生成中…')}
                    </span>
                  </div>
                )}
              </div>

              {/* Inline Single-Direction Mask Edit Drawer */}
              {editingDir === slot && !demoMode && (
                <div className="mt-2 space-y-2 border-t border-slate-800/80 pt-2">
                  <div className="flex items-center gap-1">
                    <input
                      type="text"
                      aria-label={`${slot} 方向微调指令`}
                      value={dirEditPrompt}
                      disabled={isRunning}
                      onChange={(e) => setDirEditPrompt(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.nativeEvent.isComposing && dirEditPrompt.trim()) {
                          e.preventDefault()
                          const cmd = dirEditPrompt.trim()
                          const ov =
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
                          void onEditSingleDir(slot, cmd, ov)
                        }
                      }}
                      placeholder="如：右手握枪、披风微向左垂…"
                      className="min-w-0 flex-1 rounded border border-slate-700 bg-[#111622] px-2 py-1 text-[11px] text-slate-100 placeholder-slate-500 focus:border-amber-400 focus:outline-none"
                    />
                    {rawAnchorUrls[slot] && (
                      <button
                        type="button"
                        aria-pressed={dirOverlayOpen}
                        onClick={() => setDirOverlayOpen((v) => !v)}
                        className={`shrink-0 cursor-pointer rounded border px-1.5 py-1 text-[10px] font-medium ${
                          dirOverlayOpen
                            ? 'border-cyan-400/60 bg-cyan-500/20 text-cyan-100'
                            : 'border-slate-700 bg-[#111622] text-slate-300'
                        }`}
                      >
                        遮罩
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={isRunning || !dirEditPrompt.trim()}
                      onClick={() => {
                        const cmd = dirEditPrompt.trim()
                        if (!cmd) return
                        const ov =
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
                        void onEditSingleDir(slot, cmd, ov)
                      }}
                      className="shrink-0 cursor-pointer rounded border border-amber-400/50 bg-amber-500/18 px-2 py-1 font-mono text-[10px] font-semibold text-amber-100 disabled:opacity-45"
                    >
                      应用
                    </button>
                    <button
                      type="button"
                      aria-label="取消微调"
                      onClick={() => setEditingDir(null)}
                      className="shrink-0 cursor-pointer rounded p-1 text-slate-500 hover:text-slate-200"
                    >
                      <X className="h-3 w-3" aria-hidden="true" />
                    </button>
                  </div>
                  {dirOverlayOpen && rawAnchorUrls[slot] && (
                    <CanvasMarkupMaskOverlay
                      imageUrl={rawAnchorUrls[slot]!}
                      allowedModes={['mask', 'markup']}
                      initialMode="mask"
                      pixelCrisp={!isHdSmooth}
                      maxHeightClass="max-h-[200px]"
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
  )
}
