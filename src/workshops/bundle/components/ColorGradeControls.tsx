import { Download, Lock, Palette, RotateCcw } from 'lucide-react'
import {
  COLOR_GRADE_PRESETS,
  DEFAULT_COLOR_GRADE_CONFIG,
  type ColorGradeConfig,
  type ColorGradePresetId,
} from '@shared/types'
import {
  buildColorGradeCubeLutText,
  buildGodot4ColorGradeShader,
  buildUnityUrpGradingJson,
  getColorGradePresetConfig,
} from '@/lib/colorGrading'
import { cn } from '@/lib/utils'

export interface ColorGradeControlsProps {
  colorGrade: ColorGradeConfig
  onChange: (next: ColorGradeConfig) => void
  allowGlobalLut: boolean
  stylePackName?: string | null
  onOpenStyleLab?: () => void
  /** Compact spacing for narrow right inspector panel */
  compact?: boolean
  className?: string
}

const SLIDER_SPECS = [
  { key: 'temperature', label: '色温（冷蓝 ↔ 暖阳）', min: -100, max: 100 },
  { key: 'tint', label: '色调（青绿 ↔ 品红）', min: -100, max: 100 },
  { key: 'saturation', label: '饱和度', min: -100, max: 100 },
  { key: 'contrast', label: '对比度', min: -100, max: 100 },
  { key: 'exposure', label: '曝光增益', min: -50, max: 50 },
  { key: 'sceneRecession', label: '场景退让柔化', min: 0, max: 100 },
  { key: 'vignette', label: '边缘影院暗角', min: 0, max: 100 },
] as const

function downloadTextFile(text: string, filename: string, mime = 'text/plain;charset=utf-8') {
  const blob = new Blob([text], { type: mime })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/**
 * Reusable engine-grade LUT / ColorGradeConfig desk shared by both the right-hand
 * 「调色」 Inspector tab and the Step ② Grade stage. Respects `StyleCapabilities.allowGlobalLut`.
 */
export function ColorGradeControls({
  colorGrade,
  onChange,
  allowGlobalLut,
  stylePackName,
  onOpenStyleLab,
  compact = false,
  className,
}: ColorGradeControlsProps) {
  if (!allowGlobalLut) {
    return (
      <div
        className={cn(
          'space-y-3 rounded-xl border border-slate-800/90 bg-[#0D111A] p-3.5',
          className
        )}
      >
        <div className="flex items-center gap-2 text-xs font-bold text-slate-200">
          <Lock className="size-4 shrink-0 text-amber-300" aria-hidden="true" />
          <span>全局 LUT 调色未开放</span>
        </div>
        <p className="text-[11px] leading-relaxed text-slate-400">
          当前游戏项目绑定的风格包已关闭「整包全局 LUT 调色」能力，保持原画 100% 原始色彩输出。
        </p>
        {onOpenStyleLab && (
          <button
            type="button"
            onClick={onOpenStyleLab}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/12 px-3 py-1.5 text-xs font-medium text-amber-200 transition-colors hover:bg-amber-500/20"
          >
            <Palette className="size-3.5 shrink-0" aria-hidden="true" />
            <span>去风格实验室开启 LUT 能力 →</span>
          </button>
        )}
      </div>
    )
  }

  const applyPreset = (presetId: Exclude<ColorGradePresetId, 'custom'>) => {
    onChange(getColorGradePresetConfig(presetId))
  }

  const updateField = <K extends keyof ColorGradeConfig>(key: K, val: ColorGradeConfig[K]) => {
    onChange({
      ...colorGrade,
      enabled: key === 'enabled' ? Boolean(val) : true,
      presetId: key === 'enabled' ? colorGrade.presetId : 'custom',
      [key]: val,
    })
  }

  return (
    <div className={cn('min-w-0 space-y-3.5', className)}>
      {/* Enable toggle + Reset */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold text-white">
          <input
            type="checkbox"
            checked={colorGrade.enabled}
            onChange={(e) => updateField('enabled', e.target.checked)}
            className="size-4 accent-teal-400"
          />
          <span>启用全局引擎 LUT 调色</span>
        </label>
        <button
          type="button"
          onClick={() => onChange({ ...DEFAULT_COLOR_GRADE_CONFIG })}
          className="inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-slate-400 transition-colors hover:bg-slate-800 hover:text-slate-100"
        >
          <RotateCcw className="size-3" aria-hidden="true" />
          <span>复位</span>
        </button>
      </div>

      {/* 6 Commercial Game LUT Presets */}
      <div className={cn('grid gap-1.5', compact ? 'grid-cols-2' : 'grid-cols-2')}>
        {COLOR_GRADE_PRESETS.map((preset) => {
          const active = colorGrade.presetId === preset.id
          return (
            <button
              key={preset.id}
              type="button"
              aria-pressed={active}
              onClick={() => applyPreset(preset.id)}
              className={cn(
                'min-w-0 cursor-pointer rounded-lg border px-2.5 py-2 text-left transition-colors',
                active
                  ? 'border-teal-400/70 bg-teal-500/15 text-teal-100'
                  : 'border-slate-800 bg-[#0D111A] text-slate-300 hover:border-slate-700 hover:text-slate-100'
              )}
            >
              <div className="truncate text-[11px] font-bold">{preset.label}</div>
              <div className="mt-0.5 line-clamp-2 text-[10px] leading-snug text-slate-400">
                {preset.desc}
              </div>
            </button>
          )
        })}
      </div>

      {/* Precision Sliders */}
      <div className="space-y-2.5 border-t border-slate-800/80 pt-3">
        {SLIDER_SPECS.map((s) => (
          <div key={s.key} className="space-y-0.5">
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <span className="truncate text-slate-300">{s.label}</span>
              <span className="shrink-0 font-mono text-teal-200 tabular-nums">
                {colorGrade[s.key]}
              </span>
            </div>
            <input
              type="range"
              aria-label={s.label}
              min={s.min}
              max={s.max}
              value={colorGrade[s.key]}
              onChange={(e) => updateField(s.key, Number(e.target.value))}
              className="w-full accent-teal-400"
            />
          </div>
        ))}

        {/* Split-Toning Shadow & Highlight */}
        <div className="grid grid-cols-2 gap-2 pt-1">
          <div className="min-w-0 rounded-lg border border-slate-800 bg-[#0D111A] p-2">
            <div className="flex items-center justify-between gap-1 text-[10px] text-slate-400">
              <span className="truncate">暗部染色</span>
              <input
                type="color"
                aria-label="暗部染色颜色"
                value={colorGrade.shadowTintHex}
                onChange={(e) => updateField('shadowTintHex', e.target.value)}
                className="h-4 w-6 shrink-0 cursor-pointer rounded border-0 bg-transparent"
              />
            </div>
            <input
              type="range"
              aria-label="暗部染色强度"
              min={0}
              max={100}
              value={colorGrade.shadowTintStrength}
              onChange={(e) => updateField('shadowTintStrength', Number(e.target.value))}
              className="mt-1 w-full accent-cyan-400"
            />
          </div>

          <div className="min-w-0 rounded-lg border border-slate-800 bg-[#0D111A] p-2">
            <div className="flex items-center justify-between gap-1 text-[10px] text-slate-400">
              <span className="truncate">亮部染色</span>
              <input
                type="color"
                aria-label="亮部染色颜色"
                value={colorGrade.highlightTintHex}
                onChange={(e) => updateField('highlightTintHex', e.target.value)}
                className="h-4 w-6 shrink-0 cursor-pointer rounded border-0 bg-transparent"
              />
            </div>
            <input
              type="range"
              aria-label="亮部染色强度"
              min={0}
              max={100}
              value={colorGrade.highlightTintStrength}
              onChange={(e) => updateField('highlightTintStrength', Number(e.target.value))}
              className="mt-1 w-full accent-amber-400"
            />
          </div>
        </div>
      </div>

      {/* Standalone LUT & Shader Downloads */}
      <div className="grid grid-cols-1 gap-1.5 border-t border-slate-800/80 pt-3 @[260px]:grid-cols-3">
        <button
          type="button"
          onClick={() =>
            downloadTextFile(
              buildColorGradeCubeLutText(
                colorGrade,
                17,
                stylePackName || 'PixelForge_LUT'
              ),
              'pixelforge_lut17.cube'
            )
          }
          className="inline-flex cursor-pointer items-center justify-center gap-1 rounded-lg border border-slate-700 bg-[#0D111A] px-2 py-1.5 text-[10px] font-semibold text-slate-200 transition-colors hover:border-teal-400/50 hover:text-teal-200"
        >
          <Download className="size-3 shrink-0" aria-hidden="true" />
          <span className="truncate">.cube LUT</span>
        </button>
        <button
          type="button"
          onClick={() =>
            downloadTextFile(
              buildGodot4ColorGradeShader(colorGrade),
              'godot_color_grade.gdshader'
            )
          }
          className="inline-flex cursor-pointer items-center justify-center gap-1 rounded-lg border border-slate-700 bg-[#0D111A] px-2 py-1.5 text-[10px] font-semibold text-slate-200 transition-colors hover:border-teal-400/50 hover:text-teal-200"
        >
          <Download className="size-3 shrink-0" aria-hidden="true" />
          <span className="truncate">.gdshader</span>
        </button>
        <button
          type="button"
          onClick={() =>
            downloadTextFile(
              `${JSON.stringify(
                buildUnityUrpGradingJson(colorGrade, 'pixelforge_lut17.cube'),
                null,
                2
              )}\n`,
              'unity_urp_grading.json',
              'application/json'
            )
          }
          className="inline-flex cursor-pointer items-center justify-center gap-1 rounded-lg border border-slate-700 bg-[#0D111A] px-2 py-1.5 text-[10px] font-semibold text-slate-200 transition-colors hover:border-teal-400/50 hover:text-teal-200"
        >
          <Download className="size-3 shrink-0" aria-hidden="true" />
          <span className="truncate">Unity URP</span>
        </button>
      </div>
    </div>
  )
}
