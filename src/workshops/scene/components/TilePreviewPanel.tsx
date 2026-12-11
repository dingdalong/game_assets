import { useEffect, useMemo, useRef, useState } from 'react'
import { Download, Grid, Sparkles, Upload } from 'lucide-react'
import type { JobRecord } from '@shared/jobs'
import {
  estimateImageUnitUsd,
  type GeminiImageSize,
  type SeamlessTileSeamMetrics,
} from '@shared/types'
import { GenerateButton } from '@/components/GenerateButton'
import { VersionQuickPopover, type VersionPanelEntry } from '@/components/VersionPanel'
import { cn } from '@/lib/utils'
import { triggerUrlDownload } from '../sceneHelpers'

export type TileSeamAxis = 'both' | 'x' | 'y'

export interface TilePreviewPanelProps {
  sceneId: string
  sceneName: string
  tileUrl?: string | null
  tileSeamMetrics?: SeamlessTileSeamMetrics | null
  isPixelStyle: boolean
  imageSize: GeminiImageSize
  demoMode: boolean
  tileVersions?: readonly VersionPanelEntry[]
  activeTileVersionId?: string | null
  onActivateVersion?: (entry: VersionPanelEntry) => Promise<void>
  onToggleStarVersion?: (entry: VersionPanelEntry, starred: boolean) => Promise<void>
  onDeleteVersion?: (entry: VersionPanelEntry) => Promise<void>
  onFixSeam?: (axis: TileSeamAxis) => Promise<void>
  onUploadTile?: (file: File) => Promise<void>
  uploadingTile?: boolean
  fixSeamJob?: JobRecord | null
  activeJobs?: readonly JobRecord[]
  requestedLocks?: readonly string[]
  onCancelJob?: (jobId: string) => Promise<void>
  submitting?: boolean
}

const LOGICAL_PREVIEW_PX = 420

export function TilePreviewPanel({
  sceneId,
  sceneName,
  tileUrl,
  tileSeamMetrics,
  isPixelStyle,
  imageSize,
  demoMode,
  tileVersions = [],
  activeTileVersionId = null,
  onActivateVersion,
  onToggleStarVersion,
  onDeleteVersion,
  onFixSeam,
  onUploadTile,
  uploadingTile = false,
  fixSeamJob = null,
  activeJobs = [],
  requestedLocks,
  onCancelJob,
  submitting = false,
}: TilePreviewPanelProps) {
  const [gridSize, setGridSize] = useState<2 | 3>(3)
  const [showSeamGrid, setShowSeamGrid] = useState(true)
  const [seamAxis, setSeamAxis] = useState<TileSeamAxis>('both')
  const [tileNaturalSize, setTileNaturalSize] = useState<{ w: number; h: number } | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  const dpr = useMemo(
    () => (typeof window !== 'undefined' ? Math.min(3, Math.max(1, window.devicePixelRatio || 1)) : 1),
    []
  )

  // Draw 2×2 or 3×3 seamless tiling on a Retina physical-resolution <canvas> (L-013)
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !tileUrl) {
      setTileNaturalSize(null)
      return
    }
    let cancelled = false
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => {
      if (cancelled) return
      const nw = img.naturalWidth || img.width
      const nh = img.naturalHeight || img.height
      setTileNaturalSize({ w: nw, h: nh })

      const physPx = Math.round(LOGICAL_PREVIEW_PX * dpr)
      if (canvas.width !== physPx || canvas.height !== physPx) {
        canvas.width = physPx
        canvas.height = physPx
      }
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      ctx.clearRect(0, 0, physPx, physPx)
      ctx.imageSmoothingEnabled = !isPixelStyle
      if (!isPixelStyle) ctx.imageSmoothingQuality = 'high'

      const cellPx = physPx / gridSize
      for (let r = 0; r < gridSize; r++) {
        for (let c = 0; c < gridSize; c++) {
          const x0 = Math.round(c * cellPx)
          const y0 = Math.round(r * cellPx)
          const x1 = Math.round((c + 1) * cellPx)
          const y1 = Math.round((r + 1) * cellPx)
          ctx.drawImage(img, x0, y0, x1 - x0, y1 - y0)
        }
      }

      if (showSeamGrid) {
        ctx.save()
        ctx.strokeStyle = 'rgba(34, 211, 238, 0.55)'
        ctx.lineWidth = Math.max(1, Math.round(dpr))
        ctx.setLineDash([Math.round(5 * dpr), Math.round(4 * dpr)])
        for (let i = 1; i < gridSize; i++) {
          const pos = Math.round(i * cellPx) + 0.5
          ctx.beginPath()
          ctx.moveTo(pos, 0)
          ctx.lineTo(pos, physPx)
          ctx.stroke()

          ctx.beginPath()
          ctx.moveTo(0, pos)
          ctx.lineTo(physPx, pos)
          ctx.stroke()
        }
        ctx.restore()
      }
    }
    img.src = tileUrl
    return () => {
      cancelled = true
    }
  }, [tileUrl, gridSize, showSeamGrid, isPixelStyle, dpr])

  const unitCost = estimateImageUnitUsd(imageSize)

  if (!tileUrl) {
    return (
      <div className="flex min-h-[380px] flex-col items-center justify-center rounded-xl border border-dashed border-slate-800 bg-[#0D111A] p-6 text-center">
        <Grid className="size-10 text-slate-600" aria-hidden="true" />
        <p className="mt-2.5 text-xs font-medium text-slate-200">尚未生成无缝地砖</p>
        <p className="mt-1 max-w-md text-[11px] leading-relaxed text-slate-500">
          在右侧「参数」面板输入地面材质并点击生成，或直接上传本地无缝贴图，即可在此 2×2 / 3×3 验收拼缝并执行半格修缝。
        </p>
        {onUploadTile && !demoMode && (
          <div className="mt-4">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/webp,image/jpeg"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0]
                e.target.value = ''
                if (file) void onUploadTile(file)
              }}
            />
            <button
              type="button"
              disabled={uploadingTile}
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/12 px-3 py-1.5 text-xs font-medium text-cyan-200 transition-colors hover:bg-cyan-500/20 disabled:opacity-50"
            >
              <Upload className="size-3.5" aria-hidden="true" />
              <span>{uploadingTile ? '上传中…' : '上传自定义无缝地砖 PNG'}</span>
            </button>
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="space-y-3">
      {/* Top control strip */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label="地砖平铺网格倍数"
            className="inline-flex items-center rounded-md border border-slate-800 bg-[#0D111A] p-0.5 text-[11px]"
          >
            {([2, 3] as const).map((n) => (
              <button
                key={n}
                type="button"
                aria-pressed={gridSize === n}
                onClick={() => setGridSize(n)}
                className={cn(
                  'cursor-pointer rounded px-2.5 py-0.5 font-mono font-medium transition-colors',
                  gridSize === n
                    ? 'bg-cyan-500/20 text-cyan-100'
                    : 'text-slate-400 hover:text-slate-200'
                )}
              >
                {n}×{n} 平铺
              </button>
            ))}
          </div>

          <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-300">
            <input
              type="checkbox"
              checked={showSeamGrid}
              onChange={(e) => setShowSeamGrid(e.target.checked)}
              className="cursor-pointer accent-cyan-400"
            />
            <span>拼缝参考线</span>
          </label>

          {tileNaturalSize && (
            <span className="rounded bg-slate-800/80 px-1.5 py-0.5 font-mono text-[10px] text-slate-400 tabular-nums">
              {tileNaturalSize.w}×{tileNaturalSize.h}px
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {tileVersions.length > 0 && onActivateVersion && (
            <VersionQuickPopover
              entries={tileVersions}
              activeVersionId={activeTileVersionId}
              triggerLabel="地砖版本"
              panelTitle="无缝地砖版本"
              showQuickCompare
              onActivate={onActivateVersion}
              onToggleStar={onToggleStarVersion}
              onDelete={onDeleteVersion}
            />
          )}

          {onUploadTile && !demoMode && (
            <>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/webp,image/jpeg"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  e.target.value = ''
                  if (file) void onUploadTile(file)
                }}
              />
              <button
                type="button"
                disabled={uploadingTile}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex cursor-pointer items-center gap-1 rounded border border-slate-700 bg-[#0D111A] px-2 py-1 text-[11px] text-slate-300 hover:border-cyan-400/50 hover:text-white disabled:opacity-50"
              >
                <Upload className="size-3" aria-hidden="true" />
                <span>{uploadingTile ? '上传中…' : '上传替换'}</span>
              </button>
            </>
          )}

          <button
            type="button"
            onClick={() => triggerUrlDownload(tileUrl, `${sceneId || 'scene'}_ground_tile.png`)}
            className="inline-flex cursor-pointer items-center gap-1 rounded border border-slate-700 bg-[#0D111A] px-2 py-1 text-[11px] text-slate-200 hover:border-cyan-400/50"
          >
            <Download className="size-3" aria-hidden="true" />
            <span>下载 PNG</span>
          </button>
        </div>
      </div>

      {/* Retina DPR-backed Tiled Canvas */}
      <div className="mx-auto flex max-w-[440px] items-center justify-center overflow-hidden rounded-xl border border-slate-800 bg-[#090C12] p-2">
        <canvas
          ref={canvasRef}
          width={Math.round(LOGICAL_PREVIEW_PX * dpr)}
          height={Math.round(LOGICAL_PREVIEW_PX * dpr)}
          aria-label={`${sceneName} ${gridSize}×${gridSize} 无缝地砖平铺预览`}
          className={cn(
            'aspect-square w-full max-w-[420px] rounded-md',
            isPixelStyle && 'pixel-crisp'
          )}
        />
      </div>

      {/* Bottom metrics & fixSeam bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800/90 bg-[#0D111A] px-3 py-2 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          {tileSeamMetrics ? (
            <span
              title={`左右接缝比 ${tileSeamMetrics.scoreX.toFixed(2)} · 上下接缝比 ${tileSeamMetrics.scoreY.toFixed(2)}（越接近 1.0 越无缝，≤ 1.6 为通过）`}
              className={cn(
                'inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 font-mono text-[10px] font-semibold tabular-nums',
                tileSeamMetrics.verdict === 'seamless'
                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200'
                  : tileSeamMetrics.verdict === 'minor_seam'
                    ? 'border-amber-500/40 bg-amber-500/15 text-amber-200'
                    : 'border-rose-500/45 bg-rose-500/15 text-rose-200'
              )}
            >
              <span>
                接缝比 {tileSeamMetrics.overallScore.toFixed(2)} (X:{tileSeamMetrics.scoreX.toFixed(1)} / Y:
                {tileSeamMetrics.scoreY.toFixed(1)})
              </span>
              <span>·</span>
              <span>
                {tileSeamMetrics.verdict === 'seamless'
                  ? '无缝通过'
                  : tileSeamMetrics.verdict === 'minor_seam'
                    ? '轻微拼缝'
                    : '明显拼缝'}
              </span>
            </span>
          ) : (
            <span className="text-[11px] text-slate-400">
              关闭拼缝参考线检查接缝是否连贯；若存在明显十字拼缝可执行一键半格修缝。
            </span>
          )}
        </div>

        {onFixSeam && (
          <div className="flex flex-wrap items-center gap-1.5">
            <div
              role="group"
              aria-label="修缝轴向"
              className="inline-flex items-center rounded border border-slate-800 bg-[#111622] p-0.5 text-[10px]"
            >
              {(
                [
                  ['both', '双向'],
                  ['x', '仅水平'],
                  ['y', '仅垂直'],
                ] as const
              ).map(([ax, label]) => (
                <button
                  key={ax}
                  type="button"
                  aria-pressed={seamAxis === ax}
                  onClick={() => setSeamAxis(ax)}
                  className={cn(
                    'cursor-pointer rounded px-1.5 py-0.5 font-medium transition-colors',
                    seamAxis === ax
                      ? 'bg-cyan-500/20 text-cyan-100'
                      : 'text-slate-400 hover:text-slate-200'
                  )}
                >
                  {label}
                </button>
              ))}
            </div>

            <GenerateButton
              label="一键半格修缝"
              icon={<Sparkles className="size-3.5" aria-hidden="true" />}
              estimatedCostUsd={unitCost}
              demoMode={demoMode}
              job={fixSeamJob}
              activeJobs={activeJobs}
              requestedLocks={requestedLocks}
              submitting={submitting}
              onClick={() => onFixSeam(seamAxis)}
              onCancel={fixSeamJob && onCancelJob ? () => onCancelJob(fixSeamJob.id) : undefined}
              variant="secondary"
              size="xs"
            />
          </div>
        )}
      </div>
    </div>
  )
}
