import { useEffect, useState } from 'react'
import { Contrast, Download } from 'lucide-react'
import {
  downloadEquipmentIconPng,
  getRetinaPhysicalCssSize,
  ICON_RARITY_FRAMES,
  renderEquipmentIconDataUrl,
  type IconExportSize,
  type IconRarityFrame,
} from '@/lib/iconExport'
import { cn } from '@/lib/utils'
import { clampDevicePixelRatio, resolveRetinaSlotBitmapSize } from '../propHelpers'

export interface RetinaIconReadoutProps {
  imageUrl: string | null
  assetId: string
  assetName: string
  rarity: IconRarityFrame
  onRarityChange?: (next: IconRarityFrame) => void
  isPixelStyle: boolean
  fullBleed?: boolean
  iconFillRatio?: number
  /** Show the simulated 64px CSS RPG slot backed by `slotCss * dpr` bitmap (L-013 rule 3) */
  showSimulatedSlot64?: boolean
  /** Show 1:1 physical vs 2x integer pixel zoom toggle */
  showZoomToggle?: boolean
  /** Show pure-black silhouette 64px preview next to 128/64/32 */
  showSilhouetteTile?: boolean
  /** Show quick 32/64/128/256/1024px download pills */
  showQuickDownloads?: boolean
  compact?: boolean
  className?: string
}

function getCurrentDpr(): number {
  if (typeof window === 'undefined') return 1
  return clampDevicePixelRatio(window.devicePixelRatio || 1)
}

/**
 * Reusable L-013 HiDPI / Retina Icon Size & Silhouette Readout:
 * 1. Simulated `64px` CSS RPG slot renders at `resolveRetinaSlotBitmapSize(64, dpr)` (`128px` @ 2×, `256px` @ 3×)
 *    using progressive halving downsampling (`renderEquipmentIconDataUrl`) — zero upscale blur.
 * 2. Fixed export previews (`128/64/32px` + `64px` silhouette) render at exact `getRetinaPhysicalCssSize(px, dpr)`
 *    (1:1 physical screen pixels), or optional integer `2×` `pixel-crisp` inspection zoom.
 */
export function RetinaIconReadout({
  imageUrl,
  assetId,
  assetName,
  rarity,
  onRarityChange,
  isPixelStyle,
  fullBleed = false,
  iconFillRatio,
  showSimulatedSlot64 = true,
  showZoomToggle = true,
  showSilhouetteTile = true,
  showQuickDownloads = false,
  compact = false,
  className,
}: RetinaIconReadoutProps) {
  const [dpr, setDpr] = useState<number>(getCurrentDpr)
  const [zoomMode, setZoomMode] = useState<'physical_1x' | 'zoom_2x'>('physical_1x')
  const [silhouetteOnly, setSilhouetteOnly] = useState(false)
  const [previews, setPreviews] = useState<{
    slot64Hd: string | null
    s128: string | null
    s64: string | null
    s32: string | null
    sil64: string | null
  }>({ slot64Hd: null, s128: null, s64: null, s32: null, sil64: null })

  useEffect(() => {
    const onResize = () => setDpr(getCurrentDpr())
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  const simulatedSlotSize = resolveRetinaSlotBitmapSize(64, dpr)

  useEffect(() => {
    if (!imageUrl) {
      setPreviews({ slot64Hd: null, s128: null, s64: null, s32: null, sil64: null })
      return
    }
    let cancelled = false

    const common = {
      imageUrl,
      rarity,
      pixelCrisp: isPixelStyle,
      fullBleed,
      fillRatio: iconFillRatio,
      silhouetteMode: silhouetteOnly,
    }

    void Promise.all([
      showSimulatedSlot64
        ? renderEquipmentIconDataUrl({ ...common, size: simulatedSlotSize })
        : Promise.resolve(null),
      renderEquipmentIconDataUrl({ ...common, size: 128 }),
      renderEquipmentIconDataUrl({ ...common, size: 64 }),
      renderEquipmentIconDataUrl({ ...common, size: 32 }),
      showSilhouetteTile
        ? renderEquipmentIconDataUrl({
            imageUrl,
            size: 64,
            pixelCrisp: isPixelStyle,
            fullBleed,
            fillRatio: iconFillRatio,
            silhouetteMode: true,
          })
        : Promise.resolve(null),
    ])
      .then(([slot64Hd, s128, s64, s32, sil64]) => {
        if (!cancelled) setPreviews({ slot64Hd, s128, s64, s32, sil64 })
      })
      .catch(() => {
        if (!cancelled) {
          setPreviews({ slot64Hd: null, s128: null, s64: null, s32: null, sil64: null })
        }
      })

    return () => {
      cancelled = true
    }
  }, [
    imageUrl,
    rarity,
    isPixelStyle,
    fullBleed,
    iconFillRatio,
    silhouetteOnly,
    simulatedSlotSize,
    showSimulatedSlot64,
    showSilhouetteTile,
  ])

  const zoomMul = zoomMode === 'zoom_2x' ? 2 : 1
  const crispCls = isPixelStyle || zoomMode === 'zoom_2x' ? 'pixel-crisp' : ''

  const css128 = getRetinaPhysicalCssSize(128, dpr) * zoomMul
  const css64 = getRetinaPhysicalCssSize(64, dpr) * zoomMul
  const css32 = getRetinaPhysicalCssSize(32, dpr) * zoomMul

  if (!imageUrl) {
    return (
      <div
        className={cn(
          'rounded-lg border border-dashed border-slate-800 bg-[#0D111A]/60 p-4 text-center text-[11px] text-slate-500',
          className
        )}
      >
        生成或上传图标后，可在此检视 128/64/32px 高分屏实寸与纯黑剪影。
      </div>
    )
  }

  return (
    <div className={cn('min-w-0 space-y-2.5', className)}>
      {/* Optional rarity & zoom controls */}
      {(onRarityChange || showZoomToggle) && (
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          {onRarityChange && (
            <div className="flex flex-wrap gap-1">
              {ICON_RARITY_FRAMES.map((rf) => (
                <button
                  key={rf.id}
                  type="button"
                  aria-pressed={rarity === rf.id}
                  onClick={() => onRarityChange(rf.id)}
                  className={cn(
                    'cursor-pointer rounded border px-1.5 py-0.5 text-[10px] font-medium transition-colors',
                    rarity === rf.id
                      ? 'border-rose-400/70 bg-rose-500/20 text-rose-100'
                      : 'border-slate-800 bg-[#0D111A] text-slate-400 hover:text-slate-200'
                  )}
                >
                  {rf.label}
                </button>
              ))}
            </div>
          )}

          {showZoomToggle && (
            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                aria-pressed={silhouetteOnly}
                onClick={() => setSilhouetteOnly((v) => !v)}
                className={cn(
                  'inline-flex cursor-pointer items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-medium transition-colors',
                  silhouetteOnly
                    ? 'border-amber-400/70 bg-amber-500/20 text-amber-100'
                    : 'border-slate-800 bg-[#0D111A] text-slate-400 hover:text-slate-200'
                )}
              >
                <Contrast className="size-2.5" aria-hidden="true" />
                <span>纯黑剪影</span>
              </button>
              <div className="inline-flex rounded border border-slate-800 bg-[#0D111A] p-0.5 text-[10px]">
                <button
                  type="button"
                  aria-pressed={zoomMode === 'physical_1x'}
                  onClick={() => setZoomMode('physical_1x')}
                  className={cn(
                    'cursor-pointer rounded px-1.5 py-0.5 font-medium',
                    zoomMode === 'physical_1x'
                      ? 'bg-emerald-500/20 text-emerald-200'
                      : 'text-slate-400 hover:text-slate-200'
                  )}
                >
                  1:1 实寸
                </button>
                <button
                  type="button"
                  aria-pressed={zoomMode === 'zoom_2x'}
                  onClick={() => setZoomMode('zoom_2x')}
                  className={cn(
                    'cursor-pointer rounded px-1.5 py-0.5 font-medium',
                    zoomMode === 'zoom_2x'
                      ? 'bg-cyan-500/20 text-cyan-200'
                      : 'text-slate-400 hover:text-slate-200'
                  )}
                >
                  2× 放大
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Previews stage */}
      <div
        className={cn(
          'space-y-2 rounded-lg border border-slate-800 bg-[#0D111A]',
          compact ? 'p-2.5' : 'p-3'
        )}
      >
        <div className="flex flex-wrap items-end gap-3.5">
          {showSimulatedSlot64 && (
            <div className="flex flex-col items-center gap-1 border-r border-slate-800 pr-3">
              <div
                className="flex items-center justify-center rounded-md border border-cyan-500/35 bg-[#111622] p-1 pixel-checker-sm"
                title={`模拟 64×64 CSS RPG 背包格 · 实际位图 ${simulatedSlotSize}×${simulatedSlotSize}px（slotCss × dpr）`}
              >
                {previews.slot64Hd ? (
                  <img
                    src={previews.slot64Hd}
                    alt={`${assetName} 64px 背包格高清预览`}
                    width={64}
                    height={64}
                    style={{ width: 64, height: 64 }}
                    className={isPixelStyle ? 'pixel-crisp' : ''}
                  />
                ) : (
                  <div style={{ width: 64, height: 64 }} className="bg-slate-900/50" />
                )}
              </div>
              <span className="font-mono text-[9px] text-cyan-300 tabular-nums">
                RPG 格 ({simulatedSlotSize}px)
              </span>
            </div>
          )}

          {(
            [
              { key: 's128', px: 128, css: css128, label: '128px' },
              { key: 's64', px: 64, css: css64, label: '64px' },
              { key: 's32', px: 32, css: css32, label: '32px' },
            ] as const
          ).map((tile) => (
            <div key={tile.key} className="flex flex-col items-center gap-1">
              <div
                className="flex items-center justify-center rounded border border-slate-800 p-1 pixel-checker-sm"
                title={`位图 ${tile.px}×${tile.px}px · 渲染 ${tile.css}×${tile.css} CSS px`}
              >
                {previews[tile.key] ? (
                  <img
                    src={previews[tile.key]!}
                    alt={`${assetName} ${tile.label} 实寸图标`}
                    width={tile.css}
                    height={tile.css}
                    style={{ width: tile.css, height: tile.css }}
                    className={crispCls}
                  />
                ) : (
                  <div style={{ width: tile.css, height: tile.css }} className="bg-slate-900/50" />
                )}
              </div>
              <span className="font-mono text-[10px] text-slate-400 tabular-nums">{tile.label}</span>
            </div>
          ))}

          {showSilhouetteTile && (
            <div className="flex flex-col items-center gap-1 border-l border-slate-800 pl-3">
              <div
                className="flex items-center justify-center rounded border border-slate-700 p-1"
                title={`64px 纯黑剪影盲测 · 渲染 ${css64}×${css64} CSS px`}
              >
                {previews.sil64 ? (
                  <img
                    src={previews.sil64}
                    alt={`${assetName} 64px 纯黑剪影`}
                    width={css64}
                    height={css64}
                    style={{ width: css64, height: css64 }}
                    className={crispCls}
                  />
                ) : (
                  <div style={{ width: css64, height: css64 }} className="bg-slate-900/50" />
                )}
              </div>
              <span className="font-mono text-[10px] text-amber-300">纯黑剪影</span>
            </div>
          )}
        </div>

        <div className="text-[10px] leading-relaxed text-slate-500">
          {dpr > 1
            ? zoomMode === 'physical_1x'
              ? `已按 ${dpr}× 高分屏校准：128/64/32px 按 1:1 真实物理像素直出，64px 背包格以 ${simulatedSlotSize}px 渐进折半降采样出图（零拉伸发虚）。`
              : `2× 整数像素放大检视（pixel-crisp 硬边无模糊），导出仍为标准 128/64/32px 位图。`
            : '原生渐进折半降采样 + 透明安全微锐化（1:1 物理像素直出）。'}
        </div>
      </div>

      {/* Quick Download Buttons */}
      {showQuickDownloads && (
        <div className="flex flex-wrap items-center gap-1.5">
          {([32, 64, 128, 256, 1024] as IconExportSize[]).map((sz) => (
            <button
              key={sz}
              type="button"
              onClick={() =>
                void downloadEquipmentIconPng({
                  imageUrl,
                  filename: `${assetId}_${sz}px.png`,
                  size: sz,
                  rarity: sz === 1024 ? 'none' : rarity,
                  pixelCrisp: isPixelStyle,
                  fullBleed,
                })
              }
              className="inline-flex cursor-pointer items-center gap-1 rounded border border-slate-800 bg-[#0D111A] px-2 py-1 font-mono text-[10px] text-slate-200 transition-colors hover:border-rose-400/55 hover:text-white"
            >
              <Download className="size-2.5" aria-hidden="true" />
              <span>{sz === 1024 ? '原图 1024px' : `${sz}px`}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
