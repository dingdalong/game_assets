import {
  estimateImageUnitUsd,
  estimateVideoUnitUsd,
  GEMINI_IMAGE_SIZE_PIXELS,
  type GeminiImageSize,
  type GeminiVideoResolution,
  type Nb3TaskKind,
} from '@shared/types'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useStudioPricing } from '@/hooks/useStudioPricing'
import { formatUsd } from '@/lib/format'
import { cn } from '@/lib/utils'

export interface ResolutionOption<T extends string = GeminiImageSize> {
  value: T
  label: string
  /** Pixel / resolution summary, e.g. '1024px' or '1280×720' */
  dimensionHint?: string
  /** Concise helper copy describing when to pick this tier */
  description?: string
  /** Optional short badge such as '推荐' or '高耗' */
  badge?: string
  /** Reference single-call cost in USD */
  unitCostUsd?: number
  disabled?: boolean
  disabledReason?: string
}

export const IMAGE_RESOLUTION_OPTIONS: readonly ResolutionOption<GeminiImageSize>[] = [
  {
    value: '1K',
    label: '1K',
    dimensionHint: `${GEMINI_IMAGE_SIZE_PIXELS['1K']}px`,
    description: '迭代快、成本低，适合常规预览与批量锚点',
    badge: '推荐',
    unitCostUsd: estimateImageUnitUsd('1K'),
  },
  {
    value: '2K',
    label: '2K',
    dimensionHint: `${GEMINI_IMAGE_SIZE_PIXELS['2K']}px`,
    description: '高清细节，适合正式定妆图、场景定调与高清 2D',
    unitCostUsd: estimateImageUnitUsd('2K'),
  },
  {
    value: '4K',
    label: '4K',
    dimensionHint: `${GEMINI_IMAGE_SIZE_PIXELS['4K']}px`,
    description: '超清母版，生成耗时与单次费用显著更高',
    unitCostUsd: estimateImageUnitUsd('4K'),
  },
] as const

export const VIDEO_RESOLUTION_OPTIONS: readonly ResolutionOption<GeminiVideoResolution>[] = [
  {
    value: '360p',
    label: '360p',
    dimensionHint: '640×360',
    description: '快速低成本验证动作节奏（约 1/3 费用）',
    badge: '省费',
    unitCostUsd: estimateVideoUnitUsd('360p', 3),
  },
  {
    value: '720p',
    label: '720p',
    dimensionHint: '1280×720',
    description: '标准高清画质，像素与高清 2D 通用平衡档',
    badge: '推荐',
    unitCostUsd: estimateVideoUnitUsd('720p', 3),
  },
  {
    value: '1080p',
    label: '1080p',
    dimensionHint: '1920×1080',
    description: '精细细节，适合 256px+ 高清终版动作',
    unitCostUsd: estimateVideoUnitUsd('1080p', 3),
  },
] as const

export interface ResolutionPickerProps<T extends string = GeminiImageSize> {
  value: T
  onChange: (value: T) => void
  /** Selectable resolution options; defaults to 1K / 2K / 4K image resolutions */
  options?: readonly ResolutionOption<T>[]
  /** Field label (e.g. '出图分辨率', '视频分辨率') */
  label?: string
  /** Optional override for the helper text beneath the control */
  hint?: string
  /** Optional NB3 task kind used to reflect user thinking-level defaults in 1K/2K/4K unit estimates */
  taskKind?: Nb3TaskKind
  /** Multiply each option's `unitCostUsd` by batch size (e.g. 5 for 5-dir anchors) */
  costMultiplier?: number
  /** Compact segmented bar (default) or multi-column option cards */
  layout?: 'segmented' | 'cards'
  /** Optional override for which value displays the 「推荐」 badge */
  recommendedValue?: T
  disabled?: boolean
  className?: string
}

export function ResolutionPicker<T extends string = GeminiImageSize>({
  value,
  onChange,
  options,
  label = '出图分辨率',
  hint,
  taskKind,
  costMultiplier = 1,
  layout = 'segmented',
  recommendedValue,
  disabled = false,
  className,
}: ResolutionPickerProps<T>) {
  const { getImageResolutionOptions } = useStudioPricing()
  const resolvedOptions = (options ??
    (getImageResolutionOptions(taskKind) as unknown as readonly ResolutionOption<T>[]))

  const selectedOption =
    resolvedOptions.find((opt) => opt.value === value) ?? resolvedOptions[0]

  const resolveBadge = (opt: ResolutionOption<T>): string | undefined => {
    if (recommendedValue !== undefined) {
      return opt.value === recommendedValue ? '推荐' : undefined
    }
    return opt.badge
  }

  const formatOptionCost = (opt: ResolutionOption<T>): string | null => {
    if (typeof opt.unitCostUsd !== 'number' || !Number.isFinite(opt.unitCostUsd)) return null
    const total = opt.unitCostUsd * Math.max(1, costMultiplier)
    if (total === 0) return '$0'
    return `约 ${formatUsd(total)}`
  }

  if (layout === 'cards') {
    return (
      <div className={cn('space-y-2', className)}>
        {label && (
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="font-medium text-slate-200">{label}</span>
            {selectedOption && (
              <span className="font-mono text-[10px] text-slate-400 tabular-nums">
                {[selectedOption.dimensionHint, formatOptionCost(selectedOption)]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            )}
          </div>
        )}

        <div
          role="radiogroup"
          aria-label={label}
          className={cn(
            'grid gap-1.5',
            resolvedOptions.length === 2 ? 'grid-cols-2' : 'grid-cols-3'
          )}
        >
          {resolvedOptions.map((opt) => {
            const active = opt.value === value
            const optDisabled = disabled || Boolean(opt.disabled)
            const badge = resolveBadge(opt)
            const costText = formatOptionCost(opt)

            const btn = (
              <button
                key={opt.value}
                type="button"
                role="radio"
                aria-checked={active}
                disabled={optDisabled}
                onClick={() => {
                  if (!optDisabled) onChange(opt.value)
                }}
                className={cn(
                  'flex w-full flex-col items-start gap-1 rounded-lg border p-2 text-left transition-colors',
                  optDisabled ? 'cursor-not-allowed opacity-45' : 'cursor-pointer',
                  active
                    ? 'border-cyan-400/60 bg-cyan-500/14 text-white ring-1 ring-cyan-400/20'
                    : 'border-slate-800 bg-[#0D111A] text-slate-300 hover:border-slate-700 hover:text-white'
                )}
              >
                <div className="flex w-full items-center justify-between gap-1">
                  <span className="font-mono text-xs font-semibold">{opt.label}</span>
                  {badge && (
                    <span className="rounded bg-emerald-500/18 px-1 py-0.5 text-[9px] leading-none font-medium text-emerald-300">
                      {badge}
                    </span>
                  )}
                </div>

                {(opt.dimensionHint || costText) && (
                  <div className="font-mono text-[10px] text-slate-400 tabular-nums">
                    {[opt.dimensionHint, costText].filter(Boolean).join(' · ')}
                  </div>
                )}

                {opt.description && (
                  <p className="line-clamp-2 text-[10px] leading-snug text-slate-400">
                    {opt.description}
                  </p>
                )}
              </button>
            )

            if (optDisabled && opt.disabledReason) {
              return (
                <Tooltip key={opt.value}>
                  <TooltipTrigger asChild>
                    <span tabIndex={0} className="inline-flex w-full cursor-not-allowed">
                      <span className="pointer-events-none w-full">{btn}</span>
                    </span>
                  </TooltipTrigger>
                  <TooltipContent side="top">{opt.disabledReason}</TooltipContent>
                </Tooltip>
              )
            }

            return btn
          })}
        </div>

        {hint && <p className="text-[11px] leading-relaxed text-slate-500">{hint}</p>}
      </div>
    )
  }

  const selectedCostText = selectedOption ? formatOptionCost(selectedOption) : null
  const activeHint = hint ?? selectedOption?.description

  return (
    <div className={cn('space-y-1.5', className)}>
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="font-medium text-slate-300">{label}</span>
          {selectedOption && (selectedOption.dimensionHint || selectedCostText) && (
            <span className="font-mono text-[10px] text-slate-500 tabular-nums">
              {[selectedOption.dimensionHint, selectedCostText].filter(Boolean).join(' · ')}
            </span>
          )}
        </div>

        <div
          role="radiogroup"
          aria-label={label}
          className="inline-flex items-center rounded-md border border-slate-800 bg-[#0D111A] p-0.5 text-[11px]"
        >
          {resolvedOptions.map((opt) => {
            const active = opt.value === value
            const optDisabled = disabled || Boolean(opt.disabled)
            const badge = resolveBadge(opt)

            const btn = (
              <button
                key={opt.value}
                type="button"
                role="radio"
                aria-checked={active}
                disabled={optDisabled}
                onClick={() => {
                  if (!optDisabled) onChange(opt.value)
                }}
                className={cn(
                  'inline-flex items-center gap-1 rounded px-2 py-0.5 font-mono font-medium transition-colors',
                  optDisabled ? 'cursor-not-allowed opacity-45' : 'cursor-pointer',
                  active
                    ? 'bg-cyan-500/20 text-cyan-100'
                    : 'text-slate-400 hover:text-slate-200'
                )}
              >
                <span>{opt.label}</span>
                {badge && (
                  <span
                    className={cn(
                      'rounded px-1 py-0.5 font-sans text-[9px] leading-tight',
                      active
                        ? 'bg-emerald-500/25 text-emerald-200'
                        : 'bg-slate-800 text-slate-400'
                    )}
                  >
                    {badge}
                  </span>
                )}
              </button>
            )

            if (optDisabled && opt.disabledReason) {
              return (
                <Tooltip key={opt.value}>
                  <TooltipTrigger asChild>
                    <span tabIndex={0} className="inline-flex cursor-not-allowed">
                      <span className="pointer-events-none inline-flex">{btn}</span>
                    </span>
                  </TooltipTrigger>
                  <TooltipContent side="top">{opt.disabledReason}</TooltipContent>
                </Tooltip>
              )
            }

            return btn
          })}
        </div>
      </div>

      {activeHint && <p className="text-[11px] leading-relaxed text-slate-500">{activeHint}</p>}
    </div>
  )
}
