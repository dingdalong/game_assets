import { useEffect, useState } from 'react'
import { Download, Eye, PackageCheck } from 'lucide-react'
import type { ModularEquipmentPart } from '@shared/types'
import {
  downloadEquipmentIconPng,
  getRetinaPhysicalCssSize,
  ICON_RARITY_FRAMES,
  renderEquipmentIconDataUrl,
  type IconExportSize,
  type IconRarityFrame,
} from '@/lib/iconExport'
import { cn } from '@/lib/utils'

export interface EquipmentIconInspectorProps {
  part: ModularEquipmentPart
  isPixelStyle: boolean
  iconFillRatio?: number
  rarity: IconRarityFrame
  onRarityChange: (next: IconRarityFrame) => void
  silhouetteMode?: boolean
  onSilhouetteModeChange?: (next: boolean) => void
}

function getDeviceDpr(): number {
  if (typeof window === 'undefined') return 1
  return Math.max(1, Math.min(3, window.devicePixelRatio || 1))
}

function resolveSimulatedSlotBitmapSize(slotCssPx: number, dpr: number): IconExportSize {
  const needed = Math.ceil(slotCssPx * dpr)
  if (needed <= 64) return 64
  if (needed <= 128) return 128
  return 256
}

/**
 * Real-time zero-cost ($0) RPG inventory icon inspector & exporter.
 * Strictly obeys L-013 HiDPI/Retina rules:
 * - Simulated fixed CSS slots (e.g. 64px RPG bag slot) generate a `slotCss * dpr` bitmap
 *   (128px on 2x Retina) via progressive halving downsampling — never stretching a low-res bitmap.
 * - Fixed export resolution previews (128/64/32px) render at exact `getRetinaPhysicalCssSize(px, dpr)`
 *   CSS pixels (1:1 physical pixels) or integer 2x `pixel-crisp` inspection zoom.
 */
export function EquipmentIconInspector({
  part,
  isPixelStyle,
  iconFillRatio = 0.78,
  rarity,
  onRarityChange,
  silhouetteMode = false,
  onSilhouetteModeChange,
}: EquipmentIconInspectorProps) {
  const [zoomMode, setZoomMode] = useState<'physical_1x' | 'zoom_2x'>('physical_1x')
  const [dpr, setDpr] = useState<number>(getDeviceDpr)
  const [previews, setPreviews] = useState<{
    slot64Hd: string | null
    s128: string | null
    s64: string | null
    s32: string | null
  }>({ slot64Hd: null, s128: null, s64: null, s32: null })

  useEffect(() => {
    const onResize = () => setDpr(getDeviceDpr())
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  const simulatedSlotSize = resolveSimulatedSlotBitmapSize(64, dpr)

  useEffect(() => {
    let cancelled = false
    if (!part.imageUrl) {
      setPreviews({ slot64Hd: null, s128: null, s64: null, s32: null })
      return
    }
    const url = part.imageUrl
    Promise.all([
      renderEquipmentIconDataUrl({
        imageUrl: url,
        size: simulatedSlotSize,
        rarity,
        pixelCrisp: isPixelStyle,
        fillRatio: iconFillRatio,
        silhouetteMode,
      }),
      renderEquipmentIconDataUrl({
        imageUrl: url,
        size: 128,
        rarity,
        pixelCrisp: isPixelStyle,
        fillRatio: iconFillRatio,
        silhouetteMode,
      }),
      renderEquipmentIconDataUrl({
        imageUrl: url,
        size: 64,
        rarity,
        pixelCrisp: isPixelStyle,
        fillRatio: iconFillRatio,
        silhouetteMode,
      }),
      renderEquipmentIconDataUrl({
        imageUrl: url,
        size: 32,
        rarity,
        pixelCrisp: isPixelStyle,
        fillRatio: iconFillRatio,
        silhouetteMode,
      }),
    ])
      .then(([slot64Hd, s128, s64, s32]) => {
        if (!cancelled) setPreviews({ slot64Hd, s128, s64, s32 })
      })
      .catch(() => {
        if (!cancelled) setPreviews({ slot64Hd: null, s128: null, s64: null, s32: null })
      })
    return () => {
      cancelled = true
    }
  }, [part.imageUrl, simulatedSlotSize, rarity, isPixelStyle, iconFillRatio, silhouetteMode])

  const zoomMul = zoomMode === 'zoom_2x' ? 2 : 1

  const handleDownload = async (size: IconExportSize) => {
    if (!part.imageUrl) return
    await downloadEquipmentIconPng({
      imageUrl: part.imageUrl,
      filename: `${part.id}_icon_${size}px.png`,
      size,
      rarity: size === 1024 ? 'none' : rarity,
      pixelCrisp: isPixelStyle,
    })
  }

  return (
    <section className="space-y-3 rounded-xl border border-cyan-500/25 bg-[#0D111A] p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <PackageCheck className="size-4 shrink-0 text-cyan-300" aria-hidden="true" />
            <h3 className="truncate text-xs font-semibold text-white">
              RPG 背包图标高分屏体检 & 导出（本地 $0）— {part.name}
            </h3>
          </div>
          <p className="mt-0.5 text-[10px] text-slate-400">
            {dpr > 1
              ? zoomMode === 'physical_1x'
                ? `已按 ${dpr}× 高分屏校准：64px 背包槽以 ${simulatedSlotSize}px 物理图渲染，128/64/32px 实寸按 1:1 物理像素直出（零拉伸发虚）`
                : `当前为 2× 整数像素放大检视（近邻硬边无模糊），导出仍为标准 128/64/32px 位图`
              : '已启用原生渐进折半降采样与透明安全微锐化，可一键导出多尺寸背包图标'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {onSilhouetteModeChange && (
            <button
              type="button"
              aria-pressed={silhouetteMode}
              onClick={() => onSilhouetteModeChange(!silhouetteMode)}
              className={cn(
                'inline-flex cursor-pointer items-center gap-1 rounded border px-2 py-0.5 text-[10px] font-medium transition-colors',
                silhouetteMode
                  ? 'border-amber-400/65 bg-amber-500/20 text-amber-100'
                  : 'border-slate-800 bg-[#111622] text-slate-400 hover:text-slate-200'
              )}
            >
              <Eye className="size-3" aria-hidden="true" />
              <span>纯黑剪影盲测</span>
            </button>
          )}

          <div className="flex items-center rounded border border-slate-800 bg-[#111622] p-0.5">
            <button
              type="button"
              aria-pressed={zoomMode === 'physical_1x'}
              onClick={() => setZoomMode('physical_1x')}
              className={cn(
                'cursor-pointer rounded px-2 py-0.5 text-[10px] font-medium transition-colors',
                zoomMode === 'physical_1x'
                  ? 'bg-emerald-500/20 text-emerald-200'
                  : 'text-slate-400 hover:text-slate-200'
              )}
            >
              1:1 物理实寸
            </button>
            <button
              type="button"
              aria-pressed={zoomMode === 'zoom_2x'}
              onClick={() => setZoomMode('zoom_2x')}
              className={cn(
                'cursor-pointer rounded px-2 py-0.5 text-[10px] font-medium transition-colors',
                zoomMode === 'zoom_2x'
                  ? 'bg-cyan-500/20 text-cyan-200'
                  : 'text-slate-400 hover:text-slate-200'
              )}
            >
              2× 像素检视
            </button>
          </div>

          {ICON_RARITY_FRAMES.map((fr) => (
            <button
              key={fr.id}
              type="button"
              aria-pressed={rarity === fr.id}
              onClick={() => onRarityChange(fr.id)}
              className={cn(
                'cursor-pointer rounded border px-2 py-0.5 text-[10px] font-medium transition-colors',
                rarity === fr.id
                  ? 'border-cyan-400/70 bg-cyan-500/18 text-cyan-100'
                  : 'border-slate-800 bg-[#111622] text-slate-400 hover:text-slate-200'
              )}
            >
              {fr.label}
            </button>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-wrap items-end gap-5">
          {/* Simulated 64px CSS RPG Slot backed by slotCss * dpr HD bitmap (L-013 rule 3) */}
          <div className="flex flex-col items-center gap-1.5">
            <div
              className="flex items-center justify-center rounded-lg border border-cyan-500/40 bg-[#111622] p-1.5 pixel-checker-sm"
              title={`模拟 64×64 CSS RPG 背包格 · 实际位图 ${simulatedSlotSize}×${simulatedSlotSize}px（满足 slotCss × dpr 高分屏铁律）`}
            >
              {previews.slot64Hd ? (
                <img
                  src={previews.slot64Hd}
                  alt={`${part.name} RPG 背包格高清预览`}
                  width={64}
                  height={64}
                  style={{ width: 64, height: 64 }}
                  className={isPixelStyle ? 'pixel-crisp' : ''}
                />
              ) : (
                <div style={{ width: 64, height: 64 }} className="bg-slate-900/50" />
              )}
            </div>
            <span className="font-mono text-[10px] text-cyan-300">
              背包格模拟 ({simulatedSlotSize}px@{dpr}×)
            </span>
          </div>

          {/* 1:1 Physical Pixel Inspection across 128/64/32px export sizes (L-013 rule 2) */}
          {(
            [
              { key: 's128', px: 128, label: '128×128 详情框' },
              { key: 's64', px: 64, label: '64×64 背包格' },
              { key: 's32', px: 32, label: '32×32 快捷栏' },
            ] as const
          ).map((item) => {
            const cssPx = getRetinaPhysicalCssSize(item.px, dpr) * zoomMul
            const crispClass = isPixelStyle || zoomMode === 'zoom_2x' ? 'pixel-crisp' : ''
            return (
              <div key={item.key} className="flex flex-col items-center gap-1.5">
                <div
                  className="flex items-center justify-center rounded-md border border-slate-800 p-1.5 pixel-checker-sm"
                  title={`导出位图 ${item.px}×${item.px} 像素 · 屏幕渲染 ${cssPx}×${cssPx} CSS px（${
                    zoomMode === 'physical_1x' ? '1:1 真实物理像素' : '2× 整数像素放大'
                  }）`}
                >
                  {previews[item.key] ? (
                    <img
                      src={previews[item.key]!}
                      alt={`${part.name} ${item.px}px 图标`}
                      width={cssPx}
                      height={cssPx}
                      style={{ width: cssPx, height: cssPx }}
                      className={crispClass}
                    />
                  ) : (
                    <div
                      style={{ width: cssPx, height: cssPx }}
                      className="bg-slate-900/50"
                    />
                  )}
                </div>
                <span className="font-mono text-[10px] text-slate-400">{item.label}</span>
              </div>
            )
          })}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {([32, 64, 128, 256, 1024] as IconExportSize[]).map((sz) => (
            <button
              key={sz}
              type="button"
              onClick={() => void handleDownload(sz)}
              className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-700 bg-[#111622] px-2.5 py-1.5 text-[11px] font-medium text-slate-200 transition-colors hover:border-cyan-400/60 hover:text-cyan-200"
            >
              <Download className="size-3" aria-hidden="true" />
              <span>{sz === 1024 ? '原图 1024px' : `${sz}px`}</span>
            </button>
          ))}
        </div>
      </div>
    </section>
  )
}
