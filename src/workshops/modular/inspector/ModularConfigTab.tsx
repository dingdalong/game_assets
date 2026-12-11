import { ExternalLink, Eye, Ruler, Sliders } from 'lucide-react'
import {
  CHARACTER_SCALE_CLASS_OPTIONS,
  defaultScaleClassForBodyType,
  MODULAR_BODY_TYPE_OPTIONS,
  type CharacterScaleClass,
  type ModularBodyType,
  type PaperDollRigConfig,
} from '@shared/types'
import type { ModularStepId } from '@shared/pipelines'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { ICON_RARITY_FRAMES, type IconRarityFrame } from '@/lib/iconExport'
import { cn } from '@/lib/utils'
import { PaperDollRigEditor } from '../components/PaperDollRigEditor'
import type { ModularBodyItem, ModularPartItem } from '../types'

export interface ModularConfigTabProps {
  currentStep: ModularStepId
  selectedBody: ModularBodyItem | null
  bodies: readonly ModularBodyItem[]
  parts: readonly ModularPartItem[]
  isPixelStyle: boolean
  iconRarity: IconRarityFrame
  onIconRarityChange: (next: IconRarityFrame) => void
  silhouetteMode: boolean
  onSilhouetteModeChange: (next: boolean) => void
  paperDollRig: PaperDollRigConfig
  savingPaperDoll?: boolean
  onPaperDollRigChange: (next: PaperDollRigConfig) => void
  onOpenFullPaperDoll: () => void
  onUpdateBodyMeta: (
    id: string,
    patch: { bodyType?: ModularBodyType; scaleClass?: CharacterScaleClass; heightScale?: number }
  ) => void | Promise<void>
}

export function ModularConfigTab({
  currentStep,
  selectedBody,
  bodies,
  parts,
  isPixelStyle,
  iconRarity,
  onIconRarityChange,
  silhouetteMode,
  onSilhouetteModeChange,
  paperDollRig,
  savingPaperDoll = false,
  onPaperDollRigChange,
  onOpenFullPaperDoll,
  onUpdateBodyMeta,
}: ModularConfigTabProps) {
  if (currentStep === 'bodies') {
    if (!selectedBody) {
      return (
        <div className="py-8 text-center text-xs text-slate-500">
          选中一个标准素体后，可在此校准体型分类与世界比例尺高度（1.0H）。
        </div>
      )
    }

    const defScale = defaultScaleClassForBodyType(selectedBody.bodyType)
    const activeScaleClass = selectedBody.scaleClass ?? defScale.scaleClass
    const activeHeightScale =
      typeof selectedBody.heightScale === 'number' && Number.isFinite(selectedBody.heightScale)
        ? selectedBody.heightScale
        : defScale.heightScale

    return (
      <div className="space-y-4 text-xs">
        <div className="flex items-center gap-1.5 font-semibold text-slate-100">
          <Ruler className="size-3.5 text-amber-300" aria-hidden="true" />
          <span>素体比例与身高尺配置 · {selectedBody.name}</span>
        </div>

        <div className="space-y-1.5">
          <div className="text-[11px] font-medium text-slate-300">体型分类</div>
          <div className="grid grid-cols-2 gap-1.5">
            {MODULAR_BODY_TYPE_OPTIONS.map((opt) => {
              const active = selectedBody.bodyType === opt.id
              return (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => void onUpdateBodyMeta(selectedBody.id, { bodyType: opt.id })}
                  className={cn(
                    'cursor-pointer rounded-md border px-2 py-1.5 text-left text-[11px] transition-colors',
                    active
                      ? 'border-violet-400/70 bg-violet-500/18 text-white'
                      : 'border-slate-800 bg-[#0D111A] text-slate-300 hover:border-slate-700'
                  )}
                >
                  {opt.label}
                </button>
              )
            })}
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[11px]">
            <span className="font-medium text-slate-300">世界比例尺档位</span>
            <span className="font-mono text-amber-300 tabular-nums">
              {activeHeightScale.toFixed(2)}H
            </span>
          </div>
          <div className="grid grid-cols-5 gap-1">
            {CHARACTER_SCALE_CLASS_OPTIONS.map((cls) => (
              <button
                key={cls.id}
                type="button"
                aria-pressed={activeScaleClass === cls.id}
                onClick={() =>
                  void onUpdateBodyMeta(selectedBody.id, {
                    scaleClass: cls.id,
                    heightScale: cls.heightScale,
                  })
                }
                className={cn(
                  'cursor-pointer rounded border px-1 py-1 text-center text-[10px] font-medium transition-colors',
                  activeScaleClass === cls.id
                    ? 'border-amber-400/70 bg-amber-500/18 text-amber-200'
                    : 'border-slate-800 bg-[#0D111A] text-slate-400 hover:text-slate-200'
                )}
              >
                <div>{cls.label.split(' ')[0]}</div>
                <div className="font-mono text-[9px] opacity-80 tabular-nums">
                  {cls.heightScale.toFixed(2)}×
                </div>
              </button>
            ))}
          </div>
        </div>

        <label className="block space-y-1">
          <div className="flex items-center justify-between text-[11px] text-slate-300">
            <span>精细身高倍率（0.35H – 2.00H）</span>
            <span className="font-mono text-amber-300 tabular-nums">
              {activeHeightScale.toFixed(2)}H
            </span>
          </div>
          <input
            type="range"
            min={35}
            max={200}
            step={5}
            value={Math.round(activeHeightScale * 100)}
            onChange={(e) =>
              void onUpdateBodyMeta(selectedBody.id, {
                heightScale: Number(e.target.value) / 100,
              })
            }
            className="w-full cursor-pointer accent-amber-400"
          />
        </label>
      </div>
    )
  }

  if (currentStep === 'parts') {
    return (
      <div className="space-y-4 text-xs">
        <div className="flex items-center gap-1.5 font-semibold text-slate-100">
          <Sliders className="size-3.5 text-cyan-300" aria-hidden="true" />
          <span>RPG 背包图标预览与导出设定</span>
        </div>

        <div className="space-y-1.5">
          <div className="text-[11px] font-medium text-slate-300">默认稀有度底框</div>
          <div className="grid grid-cols-2 gap-1.5">
            {ICON_RARITY_FRAMES.map((fr) => {
              const active = iconRarity === fr.id
              return (
                <button
                  key={fr.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onIconRarityChange(fr.id)}
                  className={cn(
                    'flex cursor-pointer items-center gap-2 rounded-md border px-2.5 py-1.5 text-[11px] transition-colors',
                    active
                      ? 'border-cyan-400/70 bg-cyan-500/18 text-cyan-100'
                      : 'border-slate-800 bg-[#0D111A] text-slate-300 hover:border-slate-700'
                  )}
                >
                  <span
                    className="size-3 shrink-0 rounded-xs border border-white/20"
                    style={
                      fr.border
                        ? { backgroundColor: fr.bgStart, borderColor: fr.border }
                        : undefined
                    }
                  />
                  <span>{fr.label}</span>
                </button>
              )
            })}
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-[#0D111A] px-3 py-2.5">
          <div className="space-y-0.5">
            <label
              htmlFor="mod-silhouette-switch"
              className="flex cursor-pointer items-center gap-1.5 text-[11px] font-semibold text-slate-200"
            >
              <Eye className="size-3.5 text-amber-300" aria-hidden="true" />
              <span>纯黑剪影盲测（32/64px）</span>
            </label>
            <p className="text-[10px] text-slate-400">
              验证装备在小尺寸背包格中仅凭外轮廓是否依然一眼可辨
            </p>
          </div>
          <Switch
            id="mod-silhouette-switch"
            checked={silhouetteMode}
            onCheckedChange={onSilhouetteModeChange}
          />
        </div>

        <div className="rounded-lg border border-slate-800/80 bg-[#0D111A] p-3 text-[11px] leading-relaxed text-slate-400">
          高分屏规范（L-013）：中间体检区自动按当前屏幕 <code className="text-slate-200">dpr</code>{' '}
          进行 1:1 物理实寸换算与 <code className="text-slate-200">slotCss × dpr</code> 渐进降采样出图，杜绝小缩图拉伸发糊。
        </div>
      </div>
    )
  }

  // Step 3 (`compose`): PaperDollRig quick editor + jump to full PaperDoll stage
  return (
    <div className="space-y-3 text-xs">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-semibold text-slate-100">
          <Sliders className="size-3.5 text-violet-300" aria-hidden="true" />
          <span>PaperDollRig 挂点配置</span>
        </div>
        <Button
          type="button"
          variant="outline"
          size="xs"
          onClick={onOpenFullPaperDoll}
          className="border-cyan-500/40 bg-cyan-500/10 text-cyan-200 hover:bg-cyan-500/20"
        >
          <ExternalLink className="size-3" aria-hidden="true" />
          <span>主舞台放大编辑</span>
        </Button>
      </div>

      <PaperDollRigEditor
        rig={paperDollRig}
        bodies={bodies}
        parts={parts}
        isPixelStyle={isPixelStyle}
        saving={savingPaperDoll}
        compact
        onChange={onPaperDollRigChange}
      />
    </div>
  )
}
