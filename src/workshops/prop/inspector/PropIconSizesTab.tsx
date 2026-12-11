import { Film, ScanEye } from 'lucide-react'
import type { PropIconAsset, PropRarityTier, WorldMetricsSpec } from '@shared/types'
import { RetinaIconReadout } from '../components/RetinaIconReadout'

export interface PropIconSizesTabProps {
  prop: PropIconAsset
  activeVariantId: string | null
  worldMetrics: WorldMetricsSpec
  onPatchDraft: (patch: Partial<PropIconAsset>) => void
}

/**
 * Right Inspector Tab 2 (`图标尺寸`, mapped to `InspectorTabs` `post` slot):
 * - Dedicated L-013 Retina 1:1 physical pixel inspector (128 / 64 / 32px) + simulated 64px RPG slot (`slotCss * dpr`)
 *   + quick per-size PNG download strip.
 * - For `vfx_sheet`: shows sprite strip dimensions, frame count, and FPS playback configuration.
 */
export function PropIconSizesTab({
  prop,
  activeVariantId,
  worldMetrics,
  onPatchDraft,
}: PropIconSizesTabProps) {
  const activeVariant = activeVariantId
    ? prop.variants.find((v) => v.id === activeVariantId) ?? null
    : null
  const activeImageUrl = activeVariant?.imageUrl ?? prop.imageUrl ?? null

  if (prop.category === 'vfx_sheet') {
    const cols = prop.sheetCols ?? prop.frameCount ?? 6
    const rows = prop.sheetRows ?? 1
    const frameCount = prop.frameCount ?? cols * rows
    const fps = prop.fps ?? 10

    return (
      <div className="@container min-w-0 space-y-3.5">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-cyan-200">
          <Film className="size-3.5" aria-hidden="true" />
          <span>VFX 序列帧切格参数</span>
        </div>

        <div className="space-y-2 rounded-lg border border-slate-800 bg-[#0D111A] p-3 text-[11px]">
          <div className="flex items-center justify-between text-slate-300">
            <span>网格排列</span>
            <span className="font-mono text-cyan-200 tabular-nums">
              {cols} 列 × {rows} 行（共 {frameCount} 帧）
            </span>
          </div>
          <label className="block space-y-1 pt-1 text-slate-300">
            <div className="flex justify-between">
              <span>默认播放速率 (FPS)</span>
              <span className="font-mono text-cyan-300 tabular-nums">{fps} FPS</span>
            </div>
            <input
              type="range"
              min={4}
              max={24}
              value={fps}
              onChange={(e) => onPatchDraft({ fps: Number(e.target.value) })}
              className="w-full cursor-pointer accent-cyan-400"
            />
          </label>
        </div>

        <p className="text-[10px] leading-relaxed text-slate-400">
          VFX 序列帧保留原生柔边半透明 Alpha 通道，不做硬边背包框裁切；可在中间画布或步骤 ②「VFX 特效循环」实时检视暗底辉光与叠景效果。
        </p>
      </div>
    )
  }

  const fullBleed = prop.category === 'skill_icon' && prop.framing === 'full_bleed'

  return (
    <div className="@container min-w-0 space-y-3.5">
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-100">
            <ScanEye className="size-3.5 text-rose-300" aria-hidden="true" />
            <span>图标尺寸与 Retina 实寸</span>
          </span>
          <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[9px] text-slate-300 tabular-nums">
            占格 {Math.round((worldMetrics.iconFillRatio ?? 0.78) * 100)}%
          </span>
        </div>
        <p className="text-[10px] text-slate-400">
          当前检视：{activeVariant ? `变体「${activeVariant.label}」` : '主图（默认态）'} · 自动按设备 DPR 校准 1:1 物理像素。
        </p>
      </div>

      <RetinaIconReadout
        imageUrl={activeImageUrl}
        assetId={activeVariant ? `${prop.id}_${activeVariant.id}` : prop.id}
        assetName={activeVariant ? `${prop.name}_${activeVariant.label}` : prop.name}
        rarity={prop.rarityHint}
        onRarityChange={(next: PropRarityTier) => onPatchDraft({ rarityHint: next })}
        isPixelStyle={prop.isPixelStyle}
        fullBleed={fullBleed}
        iconFillRatio={worldMetrics.iconFillRatio}
        showSimulatedSlot64
        showZoomToggle
        showSilhouetteTile
        showQuickDownloads
        compact
      />
    </div>
  )
}
