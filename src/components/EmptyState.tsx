import type { ReactNode } from 'react'
import { KeyRound, Sparkles } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

export type EmptyStateVariant = 'default' | 'demo-key-guide' | 'compact'

export interface EmptyStateProps {
  /** Visual variant: `'demo-key-guide'` renders a dedicated API Key onboarding empty state */
  variant?: EmptyStateVariant
  /** Custom icon node (defaults to KeyRound for `demo-key-guide`, Sparkles otherwise) */
  icon?: ReactNode
  /** Main heading (defaults automatically when `variant="demo-key-guide"`) */
  title?: string
  /** Concise explanation below the title */
  description?: ReactNode
  /** Primary CTA button label */
  actionLabel?: string
  /** Primary CTA click handler */
  onAction?: () => void
  actionIcon?: ReactNode
  actionDisabled?: boolean
  actionDisabledReason?: string
  /** Optional secondary CTA button (e.g. 「体验角色工坊演示」) */
  secondaryActionLabel?: string
  onSecondaryAction?: () => void
  /** Optional extra content below buttons */
  children?: ReactNode
  className?: string
}

export function EmptyState({
  variant = 'default',
  icon,
  title,
  description,
  actionLabel,
  onAction,
  actionIcon,
  actionDisabled = false,
  actionDisabledReason,
  secondaryActionLabel,
  onSecondaryAction,
  children,
  className,
}: EmptyStateProps) {
  const isDemoGuide = variant === 'demo-key-guide'
  const isCompact = variant === 'compact'

  const resolvedTitle =
    title ?? (isDemoGuide ? '配置 Gemini API Key 后解锁此工坊' : '暂无内容')

  const resolvedDescription =
    description ??
    (isDemoGuide
      ? '当前处于免 Key 演示模式，仅角色工坊支持完整离线体验。配置本地 API Key 后即可在所有工坊生成并保存资产。'
      : undefined)

  const resolvedActionLabel =
    actionLabel ?? (isDemoGuide ? '配置 API Key' : undefined)

  const resolvedIcon =
    icon ??
    (isDemoGuide ? (
      <KeyRound className="size-5 text-amber-300" aria-hidden="true" />
    ) : (
      <Sparkles className="size-5 text-cyan-300" aria-hidden="true" />
    ))

  const primaryButton =
    resolvedActionLabel && onAction ? (
      <Button
        type="button"
        size={isCompact ? 'xs' : 'sm'}
        disabled={actionDisabled}
        onClick={onAction}
        className={cn(
          isDemoGuide
            ? 'bg-amber-400 font-semibold text-slate-950 hover:bg-amber-300'
            : 'bg-cyan-400 font-semibold text-slate-950 hover:bg-cyan-300',
          actionDisabled && actionDisabledReason && 'pointer-events-none'
        )}
      >
        {actionIcon ??
          (isDemoGuide ? <KeyRound className="size-3.5" aria-hidden="true" /> : null)}
        <span>{resolvedActionLabel}</span>
      </Button>
    ) : null

  return (
    <div
      className={cn(
        'flex flex-col items-center justify-center text-center',
        isCompact
          ? 'rounded-lg border border-dashed border-slate-800 bg-[#0D111A]/60 px-4 py-6'
          : 'mx-auto my-auto max-w-md rounded-xl border border-slate-800/90 bg-[#111622] px-6 py-8 shadow-lg',
        isDemoGuide && 'border-amber-500/30 bg-[#121520]',
        className
      )}
    >
      <div
        className={cn(
          'mb-3 flex items-center justify-center rounded-xl border',
          isCompact ? 'size-9' : 'size-11',
          isDemoGuide
            ? 'border-amber-500/35 bg-amber-500/12'
            : 'border-cyan-500/30 bg-cyan-500/10'
        )}
      >
        {resolvedIcon}
      </div>

      <h3
        className={cn(
          'font-semibold text-slate-100',
          isCompact ? 'text-xs' : 'text-sm'
        )}
      >
        {resolvedTitle}
      </h3>

      {resolvedDescription && (
        <div
          className={cn(
            'mt-1.5 leading-relaxed text-slate-400',
            isCompact ? 'text-[11px]' : 'text-xs'
          )}
        >
          {resolvedDescription}
        </div>
      )}

      {(primaryButton || (secondaryActionLabel && onSecondaryAction)) && (
        <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
          {primaryButton &&
            (actionDisabled && actionDisabledReason ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <span tabIndex={0} className="inline-flex cursor-not-allowed">
                    {primaryButton}
                  </span>
                </TooltipTrigger>
                <TooltipContent side="top">{actionDisabledReason}</TooltipContent>
              </Tooltip>
            ) : (
              primaryButton
            ))}

          {secondaryActionLabel && onSecondaryAction && (
            <Button
              type="button"
              variant="outline"
              size={isCompact ? 'xs' : 'sm'}
              onClick={onSecondaryAction}
              className="border-slate-700 bg-[#0D111A] text-slate-200 hover:border-slate-600 hover:text-white"
            >
              {secondaryActionLabel}
            </Button>
          )}
        </div>
      )}

      {children && <div className="mt-4 w-full">{children}</div>}
    </div>
  )
}
