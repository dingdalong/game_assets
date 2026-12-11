import { useState } from 'react'
import { ArrowRight, Link2, RotateCcw, Save, SlidersHorizontal, Sparkles } from 'lucide-react'
import {
  UI_CATEGORY_META,
  type NineSliceMargins,
  type UiAsset,
} from '@shared/types'
import { resolvePixelNineSliceMargins } from '@/lib/uiExport'
import { Switch } from '@/components/ui/switch'
import { NineSliceBox } from '../components/NineSliceBox'

export interface UiNineSliceTabProps {
  asset: UiAsset
  margins: NineSliceMargins
  suggestedMargins?: NineSliceMargins | null
  naturalDims: { width: number; height: number } | null
  marginsDirty: boolean
  savingMargins: boolean
  onMarginsChange: (next: NineSliceMargins) => void
  onSaveMargins: () => void | Promise<void>
  onOpenPreviewStep: () => void
}

const MARGIN_PRESETS: readonly { label: string; value: number }[] = [
  { label: '细边框 12%', value: 0.12 },
  { label: '标准 22%', value: 0.22 },
  { label: '宽角饰 32%', value: 0.32 },
] as const

export function UiNineSliceTab({
  asset,
  margins,
  suggestedMargins,
  naturalDims,
  marginsDirty,
  savingMargins,
  onMarginsChange,
  onSaveMargins,
  onOpenPreviewStep,
}: UiNineSliceTabProps) {
  const [lockSymmetry, setLockSymmetry] = useState(true)

  const refW = naturalDims?.width ?? 512
  const refH =
    naturalDims?.height ??
    (asset.aspectRatio === '4:1'
      ? 128
      : asset.aspectRatio === '16:9'
        ? 288
        : asset.aspectRatio === '4:3'
          ? 384
          : 512)
  const pixelMargins = resolvePixelNineSliceMargins(refW, refH, margins)

  const updateMargin = (key: keyof NineSliceMargins, value: number) => {
    const clamped = Number(Math.max(0.04, Math.min(0.44, value)).toFixed(3))
    if (!lockSymmetry) {
      onMarginsChange({ ...margins, [key]: clamped })
      return
    }
    if (key === 'left' || key === 'right') {
      onMarginsChange({ ...margins, left: clamped, right: clamped })
    } else {
      onMarginsChange({ ...margins, top: clamped, bottom: clamped })
    }
  }

  return (
    <div className="@container min-w-0 space-y-4">
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-white">
          <SlidersHorizontal className="size-3.5 text-sky-300" aria-hidden="true" />
          <span>9-Slice 切线标定</span>
        </span>
        <button
          type="button"
          onClick={() => onMarginsChange(UI_CATEGORY_META[asset.category].defaultMargins)}
          className="inline-flex cursor-pointer items-center gap-1 text-[10px] text-slate-400 hover:text-sky-300"
        >
          <RotateCcw className="size-2.5" aria-hidden="true" />
          <span>重置品类推荐</span>
        </button>
      </div>

      {/* Symmetry Lock Toggle */}
      <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-[#0D111A] px-2.5 py-2 text-[11px]">
        <label
          htmlFor="ui-slice-symmetry"
          className="inline-flex cursor-pointer items-center gap-1.5 text-slate-200 select-none"
        >
          <Link2 className="size-3 text-cyan-300" aria-hidden="true" />
          <span>对称联动（L=R · T=B）</span>
        </label>
        <Switch
          id="ui-slice-symmetry"
          checked={lockSymmetry}
          onCheckedChange={setLockSymmetry}
        />
      </div>

      {/* Quick Margin Presets */}
      <div className="space-y-1.5">
        {suggestedMargins && (
          <button
            type="button"
            onClick={() => onMarginsChange(suggestedMargins)}
            className="flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-md border border-cyan-500/40 bg-cyan-500/12 px-2.5 py-1.5 text-[11px] font-semibold text-cyan-100 hover:bg-cyan-500/20"
          >
            <Sparkles className="size-3 text-cyan-300" aria-hidden="true" />
            <span>
              套用自动测算建议切线 (L{Math.round(suggestedMargins.left * 100)}/R
              {Math.round(suggestedMargins.right * 100)}/T
              {Math.round(suggestedMargins.top * 100)}/B
              {Math.round(suggestedMargins.bottom * 100)}%)
            </span>
          </button>
        )}
        <div className="grid grid-cols-3 gap-1.5">
          {MARGIN_PRESETS.map((p) => (
            <button
              key={p.label}
              type="button"
              onClick={() =>
                onMarginsChange({
                  left: p.value,
                  right: p.value,
                  top: p.value,
                  bottom: p.value,
                })
              }
              className="cursor-pointer rounded-md border border-slate-800 bg-[#0D111A] px-2 py-1 text-[10px] font-medium text-slate-300 hover:border-sky-400/50 hover:text-white"
            >
              {p.label}
            </button>
          ))}
        </div>
      </div>

      {/* Top / Right / Bottom / Left Sliders with Exact Pixel Readout */}
      <div className="space-y-3 rounded-lg border border-slate-800 bg-[#0D111A] p-3 text-[11px]">
        {(
          [
            { key: 'top', label: '上边高 (Top)', color: 'text-amber-300' },
            { key: 'right', label: '右角宽 (Right)', color: 'text-cyan-300' },
            { key: 'bottom', label: '下边高 (Bottom)', color: 'text-amber-300' },
            { key: 'left', label: '左角宽 (Left)', color: 'text-cyan-300' },
          ] as const
        ).map((item) => (
          <label key={item.key} className="block space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-300">{item.label}</span>
              <span className={`font-mono tabular-nums ${item.color}`}>
                {Math.round(margins[item.key] * 100)}% · {pixelMargins[item.key]}px
              </span>
            </div>
            <input
              type="range"
              min={0.04}
              max={0.44}
              step={0.01}
              value={margins[item.key]}
              onChange={(e) => updateMargin(item.key, Number(e.target.value))}
              className="w-full accent-sky-400"
            />
          </label>
        ))}
        <div className="border-t border-slate-800/80 pt-2 font-mono text-[10px] text-slate-500 tabular-nums">
          参考尺寸：{refW}×{refH}px{naturalDims ? '（实测原图）' : '（估算基准）'}
        </div>
      </div>

      {/* Live Mini Retina Preview */}
      {asset.imageUrl && (
        <div className="space-y-1.5 rounded-lg border border-slate-800 bg-[#0D111A] p-2.5">
          <div className="text-[10px] font-medium text-slate-400">Retina 实时微缩拉伸预览</div>
          <div className="flex items-center justify-center rounded-md border border-slate-800/80 bg-[#070A10] p-3">
            <NineSliceBox
              imageUrl={asset.imageUrl}
              margins={margins}
              width={asset.category === 'slot_frame' ? 76 : 228}
              height={
                asset.category === 'bar_frame'
                  ? 34
                  : asset.category === 'button'
                    ? 48
                    : asset.category === 'slot_frame'
                      ? 76
                      : 84
              }
              pixelCrisp={asset.isPixelStyle}
              cornerScale={0.35}
            >
              <span className="text-[10px] font-semibold text-slate-100 drop-shadow">
                {asset.category === 'slot_frame' ? '1' : asset.name.slice(0, 10)}
              </span>
            </NineSliceBox>
          </div>
        </div>
      )}

      {/* Explicit Save + Jump to Preview */}
      <div className="space-y-2">
        <button
          type="button"
          disabled={savingMargins || !asset.id}
          onClick={() => void onSaveMargins()}
          className={`flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg border py-2 text-xs font-semibold transition-colors disabled:opacity-45 ${
            marginsDirty
              ? 'border-sky-400/60 bg-sky-500/20 text-sky-100 hover:bg-sky-500/30'
              : 'border-slate-700 bg-[#0D111A] text-slate-200 hover:border-sky-400/50'
          }`}
        >
          <Save className="size-3.5" aria-hidden="true" />
          <span>{savingMargins ? '保存中…' : marginsDirty ? '立即保存 9-Slice 切线' : '切线已同步本地'}</span>
        </button>

        {asset.imageUrl && (
          <button
            type="button"
            onClick={onOpenPreviewStep}
            className="flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-slate-800 bg-[#0D111A] py-1.5 text-[11px] font-medium text-sky-200 hover:border-sky-400/45 hover:bg-sky-500/10"
          >
            <span>打开第 ② 步：多尺寸拉伸与深色 HUD 实景</span>
            <ArrowRight className="size-3" aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  )
}
