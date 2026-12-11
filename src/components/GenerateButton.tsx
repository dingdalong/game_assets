import type { ReactNode } from 'react'
import { KeyRound, Loader2, Lock, Sparkles, Square } from 'lucide-react'
import { findLockConflict, type JobRecord } from '@shared/jobs'
import { Button, type ButtonProps } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { formatUsd } from '@/lib/format'
import { cn } from '@/lib/utils'

export interface GenerateButtonProps {
  /** Action label in idle/ready state (e.g. '生成定妆图', '批量生成 5 向锚点') */
  label: string
  /** Optional custom icon in idle state (defaults to Sparkles) */
  icon?: ReactNode
  /** Click handler for triggering generation */
  onClick: () => void | Promise<void>
  /** Estimated USD cost displayed next to label via `formatUsd` */
  estimatedCostUsd?: number | null
  /** Demo mode: disables button and displays 「演示模式：配置 API Key 后可用」 */
  demoMode?: boolean
  /** Override label in demo mode */
  demoLabel?: string
  /** Explicit running flag (auto-true when `job?.state === 'running'`) */
  running?: boolean
  /** Submitting state before the background job appears in stream */
  submitting?: boolean
  /** Progress text shown while running (auto-derived from `job` if omitted) */
  progressText?: string
  /** Whether the running task supports remote cancellation (auto-derived from `job` if omitted) */
  cancellable?: boolean
  /** Cancel callback invoked by the running-state cancel / stop-waiting button */
  onCancel?: () => void | Promise<void>
  /** Disables the cancel button while cancel request is in flight */
  cancelling?: boolean
  /** Optional bound background job for this button (auto-derives running, progressText, cancellable) */
  job?: JobRecord | null
  /**
   * Optional hierarchical lock paths requested by this action + current active jobs.
   * When a conflicting running job exists, the button disables automatically with a lock tooltip.
   */
  requestedLocks?: readonly string[]
  activeJobs?: readonly JobRecord[]
  /** Explicit disabled flag (e.g. missing prompt or prerequisite) */
  disabled?: boolean
  /** Explicit reason shown in Tooltip when disabled / blocked */
  disabledReason?: string | null
  variant?: 'primary' | 'secondary' | 'outline'
  size?: ButtonProps['size']
  fullWidth?: boolean
  className?: string
}

function deriveJobCancellable(job: JobRecord): boolean {
  const runningItems = job.items.filter((i) => i.state === 'running')
  if (runningItems.length > 0) {
    return runningItems.every((i) => i.cancellable)
  }
  if (job.items.length === 0) return true
  return job.items.every((i) => i.cancellable !== false)
}

function deriveJobProgressText(job: JobRecord): string {
  const total = job.items.length
  if (total === 0) return `${job.title}…`

  let finished = 0
  let activeMessage: string | undefined
  for (const item of job.items) {
    if (
      item.state === 'succeeded' ||
      item.state === 'failed' ||
      item.state === 'cancelled' ||
      item.state === 'skipped' ||
      item.state === 'interrupted'
    ) {
      finished++
    }
    if (item.state === 'running' && item.progressMessage && !activeMessage) {
      activeMessage = item.progressMessage
    }
  }

  if (total > 1) {
    return activeMessage
      ? `${activeMessage} (${finished}/${total})`
      : `${job.title} (${finished}/${total})`
  }
  return activeMessage || `${job.title}…`
}

function formatCostTag(costUsd: number | null | undefined): string | null {
  if (costUsd === null || costUsd === undefined || !Number.isFinite(costUsd) || costUsd < 0) {
    return null
  }
  if (costUsd === 0) return '$0'
  return `~${formatUsd(costUsd)}`
}

export function GenerateButton({
  label,
  icon,
  onClick,
  estimatedCostUsd,
  demoMode = false,
  demoLabel = '演示模式：配置 API Key 后可用',
  running,
  submitting = false,
  progressText,
  cancellable,
  onCancel,
  cancelling = false,
  job = null,
  requestedLocks,
  activeJobs,
  disabled = false,
  disabledReason,
  variant = 'primary',
  size = 'sm',
  fullWidth = false,
  className,
}: GenerateButtonProps) {
  // 1. Demo mode always takes precedence over generation triggers
  if (demoMode) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            tabIndex={0}
            className={cn(
              'inline-flex cursor-not-allowed rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
              fullWidth && 'w-full',
              className
            )}
          >
            <Button
              type="button"
              size={size}
              variant="outline"
              disabled
              className={cn(
                'pointer-events-none border-amber-500/35 bg-amber-500/8 text-amber-200/85',
                fullWidth && 'w-full'
              )}
            >
              <KeyRound className="size-3.5 shrink-0 text-amber-300" aria-hidden="true" />
              <span className="truncate">{demoLabel}</span>
            </Button>
          </span>
        </TooltipTrigger>
        <TooltipContent side="top">
          当前处于免 Key 演示模式，无法调用 Gemini AI；请点击左下角「Key / 设置」配置本地 API Key。
        </TooltipContent>
      </Tooltip>
    )
  }

  // Resolve bound running job vs conflicting sibling job
  const isJobRunning = Boolean(job && job.state === 'running')
  const isRunning = running ?? isJobRunning

  const conflictingJob =
    !isRunning && requestedLocks && requestedLocks.length > 0 && activeJobs && activeJobs.length > 0
      ? activeJobs.find(
          (candidate) =>
            candidate.state === 'running' &&
            candidate.id !== job?.id &&
            findLockConflict(requestedLocks, candidate.locks) !== null
        ) ?? null
      : null

  // 2. Running state: show progress text + cancel/stop-waiting button
  if (isRunning) {
    const resolvedCancellable =
      cancellable ?? (job ? deriveJobCancellable(job) : true)
    const resolvedProgress =
      progressText ?? (job ? deriveJobProgressText(job) : `${label}中…`)

    const cancelBtn = onCancel ? (
      <Button
        type="button"
        size={size === 'lg' ? 'sm' : 'xs'}
        variant="outline"
        disabled={cancelling}
        onClick={() => void onCancel()}
        className={cn(
          'shrink-0 font-medium',
          resolvedCancellable
            ? 'border-rose-500/45 bg-rose-500/12 text-rose-200 hover:bg-rose-500/22 hover:text-rose-100'
            : 'border-amber-500/45 bg-amber-500/12 text-amber-200 hover:bg-amber-500/22 hover:text-amber-100'
        )}
      >
        {cancelling ? (
          <Loader2 className="size-3 animate-spin" aria-hidden="true" />
        ) : (
          <Square className="size-2.5 fill-current" aria-hidden="true" />
        )}
        <span>{resolvedCancellable ? '取消' : '停止等待（可能已计费）'}</span>
      </Button>
    ) : null

    return (
      <div
        role="status"
        aria-live="polite"
        className={cn(
          'inline-flex items-center justify-between gap-2 rounded-md border border-cyan-500/40 bg-cyan-500/10 px-2.5 py-1.5 text-xs text-cyan-100',
          fullWidth && 'flex w-full',
          className
        )}
      >
        <div className="flex min-w-0 items-center gap-2">
          <Loader2 className="size-3.5 shrink-0 animate-spin text-cyan-300" aria-hidden="true" />
          <span className="truncate font-medium tabular-nums">{resolvedProgress}</span>
        </div>

        {cancelBtn &&
          (resolvedCancellable ? (
            cancelBtn
          ) : (
            <Tooltip>
              <TooltipTrigger asChild>{cancelBtn}</TooltipTrigger>
              <TooltipContent side="top">
                当前模型调用不支持远端取消：停止等待将立即断开并丢弃结果，但该次调用可能已产生 API 费用。
              </TooltipContent>
            </Tooltip>
          ))}
      </div>
    )
  }

  // 3. Blocked / lock conflict / disabled state
  const effectiveBlockedReason =
    disabledReason ||
    (conflictingJob ? `该资产正在执行「${conflictingJob.title}」，请等待完成或先取消` : null)
  const isDisabled = disabled || submitting || Boolean(conflictingJob) || Boolean(disabledReason)
  const costTag = formatCostTag(estimatedCostUsd)

  const buttonVariantClass =
    variant === 'primary'
      ? 'bg-cyan-400 font-semibold text-slate-950 hover:bg-cyan-300'
      : variant === 'secondary'
        ? 'border border-cyan-500/35 bg-cyan-500/15 font-medium text-cyan-100 hover:bg-cyan-500/25'
        : 'border border-slate-700 bg-[#111622] font-medium text-slate-100 hover:border-cyan-400/50 hover:bg-slate-800/80'

  const buttonNode = (
    <Button
      type="button"
      size={size}
      variant={variant === 'primary' ? 'default' : variant}
      disabled={isDisabled}
      onClick={() => void onClick()}
      className={cn(
        buttonVariantClass,
        fullWidth && 'w-full justify-between',
        isDisabled && effectiveBlockedReason && 'pointer-events-none',
        !effectiveBlockedReason && className
      )}
    >
      <span className="inline-flex min-w-0 items-center gap-1.5">
        {submitting ? (
          <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden="true" />
        ) : conflictingJob ? (
          <Lock className="size-3.5 shrink-0" aria-hidden="true" />
        ) : (
          icon ?? <Sparkles className="size-3.5 shrink-0" aria-hidden="true" />
        )}
        <span className="truncate">{submitting ? '提交任务中…' : label}</span>
      </span>

      {costTag && (
        <span
          className={cn(
            'shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] leading-none font-semibold tabular-nums',
            variant === 'primary'
              ? 'bg-slate-950/15 text-slate-950/85'
              : 'bg-slate-900/80 text-cyan-300'
          )}
        >
          {costTag}
        </span>
      )}
    </Button>
  )

  if (isDisabled && effectiveBlockedReason) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            tabIndex={0}
            className={cn(
              'inline-flex cursor-not-allowed rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
              fullWidth && 'w-full',
              className
            )}
          >
            {buttonNode}
          </span>
        </TooltipTrigger>
        <TooltipContent side="top">
          <span className="inline-flex items-center gap-1.5">
            <Lock className="size-3 shrink-0 text-amber-300" aria-hidden="true" />
            <span>{effectiveBlockedReason}</span>
          </span>
        </TooltipContent>
      </Tooltip>
    )
  }

  return buttonNode
}
