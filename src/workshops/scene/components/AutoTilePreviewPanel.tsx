import { useEffect, useMemo, useRef, useState } from 'react'
import { Download, Grid3X3, Layers, RotateCcw } from 'lucide-react'
import type { SceneAutoTileAsset } from '@shared/types'
import { VersionQuickPopover, type VersionPanelEntry } from '@/components/VersionPanel'
import { cn } from '@/lib/utils'
import {
  buildGodot4AutoTileTres,
  CANONICAL_47_BLOB_MASKS,
  computeGridCellBlobMask,
  resolveBlobMaskQuadrants,
  triggerBlobDownload,
  triggerUrlDownload,
} from '../sceneHelpers'

export interface AutoTilePreviewPanelProps {
  sceneId: string
  sceneName: string
  autoTile?: SceneAutoTileAsset | null
  isPixelStyle: boolean
  autotileVersions?: readonly VersionPanelEntry[]
  activeAutotileVersionId?: string | null
  onActivateVersion?: (entry: VersionPanelEntry) => Promise<void>
  onToggleStarVersion?: (entry: VersionPanelEntry, starred: boolean) => Promise<void>
  onDeleteVersion?: (entry: VersionPanelEntry) => Promise<void>
}

const DEFAULT_ISLAND_GRID: number[][] = [
  [0, 1, 1, 1, 0],
  [1, 1, 1, 1, 1],
  [1, 1, 1, 1, 1],
  [0, 1, 1, 1, 0],
]

/** Draw a single 47-blob tile from a 3×3 island image by composing its 4 quadrants. */
function drawSynthesizedBlobTile(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  mask: number,
  dx: number,
  dy: number,
  tilePx: number
) {
  const sw = img.naturalWidth || img.width
  const sh = img.naturalHeight || img.height
  if (!sw || !sh) return
  const cellW = sw / 3
  const cellH = sh / 3
  const halfSrcW = cellW / 2
  const halfSrcH = cellH / 2
  const halfDst = tilePx / 2
  const q = resolveBlobMaskQuadrants(mask)

  const drawQuad = (
    spec: ReturnType<typeof resolveBlobMaskQuadrants>['tl'],
    qx: number,
    qy: number
  ) => {
    const sx = spec.srcCol * cellW + spec.halfX * halfSrcW
    const sy = spec.srcRow * cellH + spec.halfY * halfSrcH
    ctx.drawImage(img, sx, sy, halfSrcW, halfSrcH, qx, qy, halfDst, halfDst)
  }

  drawQuad(q.tl, dx, dy)
  drawQuad(q.tr, dx + halfDst, dy)
  drawQuad(q.bl, dx, dy + halfDst)
  drawQuad(q.br, dx + halfDst, dy + halfDst)
}

export function AutoTilePreviewPanel({
  sceneId,
  sceneName,
  autoTile,
  isPixelStyle,
  autotileVersions = [],
  activeAutotileVersionId = null,
  onActivateVersion,
  onToggleStarVersion,
  onDeleteVersion,
}: AutoTilePreviewPanelProps) {
  const [previewMode, setPreviewMode] = useState<'interactive' | 'blob47'>('interactive')
  const [islandGrid, setIslandGrid] = useState<number[][]>(DEFAULT_ISLAND_GRID)
  const [platformLength, setPlatformLength] = useState(5)
  const [show47Grid, setShow47Grid] = useState(true)
  const [loadedImg, setLoadedImg] = useState<HTMLImageElement | null>(null)

  const blob47CanvasRef = useRef<HTMLCanvasElement | null>(null)
  const mapCanvasRef = useRef<HTMLCanvasElement | null>(null)

  const dpr = useMemo(
    () => (typeof window !== 'undefined' ? Math.min(3, Math.max(1, window.devicePixelRatio || 1)) : 1),
    []
  )

  useEffect(() => {
    if (!autoTile?.imageUrl) {
      setLoadedImg(null)
      return
    }
    let cancelled = false
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => {
      if (!cancelled) setLoadedImg(img)
    }
    img.onerror = () => {
      if (!cancelled) setLoadedImg(null)
    }
    img.src = autoTile.imageUrl
    return () => {
      cancelled = true
    }
  }, [autoTile?.imageUrl])

  const isPlatform = autoTile?.mode === 'platform_3tile'
  const isNative47 = Boolean(autoTile && autoTile.cols * autoTile.rows >= 47)

  // Render Retina DPR 47-tile blob preview canvas (8×6 grid = 48 cells, 47 canonical bitmasks)
  useEffect(() => {
    if (previewMode !== 'blob47' || !loadedImg || !autoTile || isPlatform) return
    const canvas = blob47CanvasRef.current
    if (!canvas) return
    const cols = 8
    const rows = 6
    const tileLogical = 46
    const gapLogical = 4
    const padLogical = 8
    const logicalW = padLogical * 2 + cols * tileLogical + (cols - 1) * gapLogical
    const logicalH = padLogical * 2 + rows * tileLogical + (rows - 1) * gapLogical
    const physW = Math.round(logicalW * dpr)
    const physH = Math.round(logicalH * dpr)
    if (canvas.width !== physW || canvas.height !== physH) {
      canvas.width = physW
      canvas.height = physH
    }
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.fillStyle = '#071525'
    ctx.fillRect(0, 0, physW, physH)
    ctx.imageSmoothingEnabled = !isPixelStyle
    if (!isPixelStyle) ctx.imageSmoothingQuality = 'high'

    const tilePhys = Math.round(tileLogical * dpr)
    const gapPhys = Math.round(gapLogical * dpr)
    const padPhys = Math.round(padLogical * dpr)

    CANONICAL_47_BLOB_MASKS.forEach((mask, idx) => {
      const c = idx % cols
      const r = Math.floor(idx / cols)
      const dx = padPhys + c * (tilePhys + gapPhys)
      const dy = padPhys + r * (tilePhys + gapPhys)

      if (show47Grid) {
        ctx.fillStyle = 'rgba(15, 23, 42, 0.72)'
        ctx.fillRect(dx, dy, tilePhys, tilePhys)
      }

      if (isNative47) {
        const sw = (loadedImg.naturalWidth || loadedImg.width) / autoTile.cols
        const sh = (loadedImg.naturalHeight || loadedImg.height) / autoTile.rows
        const sc = idx % autoTile.cols
        const sr = Math.floor(idx / autoTile.cols)
        ctx.drawImage(loadedImg, sc * sw, sr * sh, sw, sh, dx, dy, tilePhys, tilePhys)
      } else {
        drawSynthesizedBlobTile(ctx, loadedImg, mask, dx, dy, tilePhys)
      }

      if (show47Grid) {
        ctx.strokeStyle = 'rgba(139, 92, 246, 0.35)'
        ctx.lineWidth = Math.max(1, Math.round(dpr * 0.75))
        ctx.strokeRect(dx + 0.5, dy + 0.5, tilePhys - 1, tilePhys - 1)
      }
    })
  }, [previewMode, loadedImg, autoTile, isPlatform, isNative47, isPixelStyle, show47Grid, dpr])

  // Render Retina DPR interactive 5×4 island map using 47-tile corner rules
  useEffect(() => {
    if (previewMode !== 'interactive' || !loadedImg || !autoTile || isPlatform) return
    const canvas = mapCanvasRef.current
    if (!canvas) return
    const rows = islandGrid.length
    const cols = islandGrid[0]?.length ?? 5
    const tileLogical = 52
    const physW = Math.round(cols * tileLogical * dpr)
    const physH = Math.round(rows * tileLogical * dpr)
    if (canvas.width !== physW || canvas.height !== physH) {
      canvas.width = physW
      canvas.height = physH
    }
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.fillStyle = '#071525'
    ctx.fillRect(0, 0, physW, physH)
    ctx.imageSmoothingEnabled = !isPixelStyle
    if (!isPixelStyle) ctx.imageSmoothingQuality = 'high'

    const tilePhys = Math.round(tileLogical * dpr)
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const dx = c * tilePhys
        const dy = r * tilePhys
        if (islandGrid[r][c] === 1) {
          const mask = computeGridCellBlobMask(islandGrid, r, c)
          if (isNative47) {
            const idx = Math.max(0, CANONICAL_47_BLOB_MASKS.indexOf(mask))
            const sw = (loadedImg.naturalWidth || loadedImg.width) / autoTile.cols
            const sh = (loadedImg.naturalHeight || loadedImg.height) / autoTile.rows
            const sc = idx % autoTile.cols
            const sr = Math.floor(idx / autoTile.cols)
            ctx.drawImage(loadedImg, sc * sw, sr * sh, sw, sh, dx, dy, tilePhys, tilePhys)
          } else {
            drawSynthesizedBlobTile(ctx, loadedImg, mask, dx, dy, tilePhys)
          }
        } else {
          ctx.strokeStyle = 'rgba(34, 211, 238, 0.14)'
          ctx.lineWidth = Math.max(1, Math.round(dpr * 0.75))
          ctx.strokeRect(dx + 0.5, dy + 0.5, tilePhys - 1, tilePhys - 1)
        }
      }
    }
  }, [previewMode, loadedImg, autoTile, isPlatform, isNative47, islandGrid, isPixelStyle, dpr])

  if (!autoTile?.imageUrl) {
    return (
      <div className="flex min-h-[380px] flex-col items-center justify-center rounded-xl border border-dashed border-slate-800 bg-[#0D111A] p-6 text-center">
        <Layers className="size-10 text-slate-600" aria-hidden="true" />
        <p className="mt-2.5 text-xs font-medium text-slate-200">
          尚未生成 3×3 岛屿自动砖或 3 格横版平台
        </p>
        <p className="mt-1 max-w-md text-[11px] leading-relaxed text-slate-500">
          在右侧「参数」面板选择自动砖模式并生成后，可在此免费点击绘制 5×4 地形、检视 47 瓦片全形态（Blob）并导出 Godot 4 TileSet。
        </p>
      </div>
    )
  }

  return (
    <div className="space-y-3">
      {/* Header bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {!isPlatform && (
            <div
              role="group"
              aria-label="自动砖预览模式"
              className="inline-flex items-center rounded-md border border-slate-800 bg-[#0D111A] p-0.5 text-[11px]"
            >
              <button
                type="button"
                aria-pressed={previewMode === 'interactive'}
                onClick={() => setPreviewMode('interactive')}
                className={cn(
                  'cursor-pointer rounded px-2.5 py-0.5 font-medium transition-colors',
                  previewMode === 'interactive'
                    ? 'bg-violet-500/25 text-violet-100'
                    : 'text-slate-400 hover:text-slate-200'
                )}
              >
                交互式地形试拼
              </button>
              <button
                type="button"
                aria-pressed={previewMode === 'blob47'}
                onClick={() => setPreviewMode('blob47')}
                className={cn(
                  'inline-flex cursor-pointer items-center gap-1 rounded px-2.5 py-0.5 font-medium transition-colors',
                  previewMode === 'blob47'
                    ? 'bg-violet-500/25 text-violet-100'
                    : 'text-slate-400 hover:text-slate-200'
                )}
              >
                <Grid3X3 className="size-3" aria-hidden="true" />
                <span>47 瓦片全形态 ($0)</span>
              </button>
            </div>
          )}

          <span className="rounded border border-violet-500/35 bg-violet-500/12 px-2 py-0.5 font-mono text-[10px] text-violet-200">
            {isPlatform
              ? `3 格横版平台 (${autoTile.cols}×${autoTile.rows})`
              : isNative47
                ? `47 瓦片原生集 (${autoTile.cols}×${autoTile.rows})`
                : `3×3 岛屿九宫 (${autoTile.cols}×${autoTile.rows})`}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {autotileVersions.length > 0 && onActivateVersion && (
            <VersionQuickPopover
              entries={autotileVersions}
              activeVersionId={activeAutotileVersionId}
              triggerLabel="自动砖版本"
              panelTitle="自动砖版本"
              showQuickCompare
              onActivate={onActivateVersion}
              onToggleStar={onToggleStarVersion}
              onDelete={onDeleteVersion}
            />
          )}

          <button
            type="button"
            onClick={() => {
              const tres = buildGodot4AutoTileTres({
                sceneId: sceneId || 'scene',
                cols: autoTile.cols,
                rows: autoTile.rows,
                mode: autoTile.mode,
              })
              triggerBlobDownload(
                new Blob([tres], { type: 'text/plain;charset=utf-8' }),
                `${sceneId || 'scene'}_tileset.tres`
              )
            }}
            className="inline-flex cursor-pointer items-center gap-1 rounded border border-violet-500/45 bg-violet-500/15 px-2.5 py-1 text-[11px] font-medium text-violet-100 hover:bg-violet-500/25"
          >
            <Download className="size-3" aria-hidden="true" />
            <span>Godot TileSet (.tres)</span>
          </button>

          <button
            type="button"
            onClick={() =>
              triggerUrlDownload(autoTile.imageUrl!, `${sceneId || 'scene'}_auto_tile.png`)
            }
            className="inline-flex cursor-pointer items-center gap-1 rounded border border-slate-700 bg-[#0D111A] px-2.5 py-1 text-[11px] text-slate-200 hover:border-violet-400/50"
          >
            <Download className="size-3" aria-hidden="true" />
            <span>下载 PNG</span>
          </button>
        </div>
      </div>

      {/* Main content */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
        {/* Left: Raw Sheet */}
        <div className="space-y-1.5 lg:col-span-5">
          <div className="flex items-center justify-between text-[11px] text-slate-400">
            <span>原始切块图</span>
            <span className="font-mono text-[10px] text-slate-500">
              {autoTile.cols}×{autoTile.rows}
            </span>
          </div>
          <div className="relative flex aspect-square items-center justify-center overflow-hidden rounded-lg border border-slate-800 pixel-checker p-2">
            <img
              src={autoTile.imageUrl}
              alt={`${sceneName} 自动砖套装`}
              className={cn('max-h-full max-w-full object-contain', isPixelStyle && 'pixel-crisp')}
            />
          </div>
        </div>

        {/* Right: Interactive / 47-Tile Blob Stage */}
        <div className="space-y-2 lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <span className="font-medium text-violet-200">
              {isPlatform
                ? `实时平台拼接试玩（${platformLength} 格）`
                : previewMode === 'blob47'
                  ? '47 种 8 邻域标准自动砖位掩码总览（Retina 1:1）'
                  : '点击任意格子绘制/擦除陆地，实时验收四角与边沿拼合'}
            </span>

            {isPlatform ? (
              <div className="inline-flex items-center gap-1.5 text-[10px] text-slate-300">
                <span>长度</span>
                <input
                  type="range"
                  aria-label="横版平台格数"
                  min={3}
                  max={7}
                  value={platformLength}
                  onChange={(e) => setPlatformLength(Number(e.target.value))}
                  className="w-20 cursor-pointer accent-violet-400"
                />
                <span className="font-mono tabular-nums">{platformLength}</span>
              </div>
            ) : previewMode === 'blob47' ? (
              <label className="flex cursor-pointer items-center gap-1.5 text-[10px] text-slate-300">
                <input
                  type="checkbox"
                  checked={show47Grid}
                  onChange={(e) => setShow47Grid(e.target.checked)}
                  className="cursor-pointer accent-violet-400"
                />
                <span>显示格线</span>
              </label>
            ) : (
              <button
                type="button"
                onClick={() => setIslandGrid(DEFAULT_ISLAND_GRID.map((r) => [...r]))}
                className="inline-flex cursor-pointer items-center gap-1 rounded border border-slate-700 bg-[#0D111A] px-2 py-0.5 text-[10px] text-slate-300 hover:text-white"
              >
                <RotateCcw className="size-2.5" aria-hidden="true" />
                <span>重置岛屿</span>
              </button>
            )}
          </div>

          <div className="flex min-h-[270px] items-center justify-center rounded-lg border border-slate-800 bg-[#0B111C] p-3">
            {isPlatform ? (
              <div className="flex items-center justify-center">
                {Array.from({ length: platformLength }).map((_, idx) => {
                  const posX =
                    idx === 0 ? '0%' : idx === platformLength - 1 ? '100%' : '50%'
                  return (
                    <div
                      key={idx}
                      className={cn('h-16 w-16 shrink-0', isPixelStyle && 'pixel-crisp')}
                      style={{
                        backgroundImage: `url("${autoTile.imageUrl}")`,
                        backgroundSize: '300% 100%',
                        backgroundPosition: `${posX} 0%`,
                        backgroundRepeat: 'no-repeat',
                      }}
                    />
                  )
                })}
              </div>
            ) : previewMode === 'blob47' ? (
              <canvas
                ref={blob47CanvasRef}
                aria-label={`${sceneName} 47 瓦片全形态预览`}
                className={cn(
                  'block h-auto w-full max-w-[412px] aspect-[412/312] rounded',
                  isPixelStyle && 'pixel-crisp'
                )}
              />
            ) : (
              <div className="relative inline-block w-full max-w-[260px] overflow-hidden rounded border border-slate-800/90">
                <canvas
                  ref={mapCanvasRef}
                  aria-label="交互式 5×4 自动砖拼图画布"
                  className={cn('block h-auto w-full aspect-[5/4]', isPixelStyle && 'pixel-crisp')}
                />
                {/* Accessible invisible click grid overlay matching exact 5×4 canvas cells */}
                <div className="absolute inset-0 grid grid-cols-5 grid-rows-4">
                  {islandGrid.map((row, r) =>
                    row.map((cell, c) => (
                      <button
                        key={`${r}-${c}`}
                        type="button"
                        aria-label={`地图格 ${r + 1}-${c + 1} (${cell ? '陆地' : '水面'})`}
                        onClick={() =>
                          setIslandGrid((prev) =>
                            prev.map((gr, ri) =>
                              ri === r
                                ? gr.map((val, ci) => (ci === c ? (val ? 0 : 1) : val))
                                : gr
                            )
                          )
                        }
                        className="cursor-pointer transition-colors hover:bg-violet-400/15 focus-visible:outline-1 focus-visible:outline-violet-400"
                      />
                    ))
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      <p className="text-[11px] text-slate-400">
        提示：导入 Godot 4 <code className="rounded bg-slate-800 px-1 py-0.5 font-mono text-[10px] text-slate-200">TileSetAtlasSource</code>{' '}
        或 Unity Tile Palette 时按 {autoTile.cols}×{autoTile.rows} 等分切格即可直接刷地图；47 瓦片预览按标准 8 邻域门控位掩码合成。
      </p>
    </div>
  )
}
