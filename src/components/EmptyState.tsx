import type { ReactNode } from 'react'
import { Sparkles } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

export type EmptyStateVariant = 'default' | 'compact'

export interface EmptyStateProps {
  /** Visual variant */
  variant?: EmptyStateVariant
  /** Custom icon node (defaults to Sparkles) */
  icon?: ReactNode
  /** Main heading */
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
  /** Optional secondary CTA button */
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
  const isCompact = variant === 'compact'

  const resolvedTitle = title ?? '暂无内容'
  const resolvedIcon = icon ?? <Sparkles className="size-5 text-cyan-300" aria-hidden="true" />

  const primaryButton =
    actionLabel && onAction ? (
      <Button
        type="button"
        size={isCompact ? 'xs' : 'sm'}
        disabled={actionDisabled}
        onClick={onAction}
        className={cn(
          'bg-cyan-400 font-semibold text-slate-950 hover:bg-cyan-300',
          actionDisabled && actionDisabledReason && 'pointer-events-none'
        )}
      >
        {actionIcon ?? null}
        <span>{actionLabel}</span>
      </Button>
    ) : null

  return (
    <div
      className={cn(
        'flex flex-col items-center justify-center text-center',
        isCompact
          ? 'rounded-lg border border-dashed border-slate-800 bg-[#0D111A]/60 px-4 py-6'
          : 'mx-auto my-auto max-w-md rounded-xl border border-slate-800/90 bg-[#111622] px-6 py-8 shadow-lg',
        className
      )}
    >
      <div
        className={cn(
          'mb-3 flex items-center justify-center rounded-xl border border-cyan-500/30 bg-cyan-500/10',
          isCompact ? 'size-9' : 'size-11'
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

      {description && (
        <div
          className={cn(
            'mt-1.5 leading-relaxed text-slate-400',
            isCompact ? 'text-[11px]' : 'text-xs'
          )}
        >
          {description}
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
