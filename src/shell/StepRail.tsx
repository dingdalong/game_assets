import type { ReactNode } from 'react'
import { ArrowRight, Check, ChevronRight, Lock } from 'lucide-react'
import { nextStep, type ResolvedStep } from '@shared/pipelines'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

export interface StepRailProps<Id extends string = string> {
  /** Resolved pipeline steps from `resolveSteps(pipeline, progress)` */
  steps: readonly ResolvedStep<Id>[]
  /** Currently active step ID */
  currentStep: Id
  /** Invoked when the user clicks an unlocked (`ready` or `done`) step or the Next CTA */
  onSelectStep: (stepId: Id) => void
  /** Optional leading content rendered before the step list (e.g. workshop title or panel toggle) */
  leftSlot?: ReactNode
  /**
   * Optional override for the right-hand primary action area.
   * When omitted, automatically computes and renders 「下一步：<label> →」 via `nextStep(steps, currentStep)`.
   * Pass `null` to suppress the automatic Next button.
   */
  rightAction?: ReactNode
  /** Optional extra actions rendered before the automatic Next button (e.g. 「去精修 →」) */
  rightExtra?: ReactNode
  /** Optional trailing controls rendered at the far right edge (after the Next button) */
  rightTrailingSlot?: ReactNode
  /** Custom formatter for the automatic Next button label */
  formatNextLabel?: (next: ResolvedStep<Id>) => string
  className?: string
}

export function StepRail<Id extends string = string>({
  steps,
  currentStep,
  onSelectStep,
  leftSlot,
  rightAction,
  rightExtra,
  rightTrailingSlot,
  formatNextLabel,
  className,
}: StepRailProps<Id>) {
  const recommendedNext = rightAction === undefined ? nextStep(steps, currentStep) : null

  return (
    <header
      className={cn(
        'flex min-h-11 shrink-0 items-center justify-between gap-3 border-b border-slate-800/90 bg-[#0D111A] px-3 py-1.5',
        className
      )}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2">
        {leftSlot && <div className="flex shrink-0 items-center gap-1.5">{leftSlot}</div>}

        <nav
          aria-label="工坊流程步骤"
          className="studio-scroll flex min-w-0 flex-1 items-center gap-1 overflow-x-auto py-0.5"
        >
          <ol className="flex items-center gap-1">
            {steps.map((step, index) => {
              const isCurrent = step.id === currentStep
              const isLocked = step.state === 'locked'
              const isDone = step.state === 'done'
              const stepNumber = index + 1

              const buttonEl = (
                <button
                  type="button"
                  disabled={isLocked}
                  aria-current={isCurrent ? 'step' : undefined}
                  aria-disabled={isLocked || undefined}
                  onClick={() => {
                    if (!isLocked) onSelectStep(step.id)
                  }}
                  className={cn(
                    'inline-flex shrink-0 items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors',
                    isLocked &&
                      'pointer-events-none border-transparent bg-transparent text-slate-600 opacity-75',
                    !isLocked && 'cursor-pointer',
                    !isLocked &&
                      isCurrent &&
                      'border-cyan-400/55 bg-cyan-500/16 text-white ring-1 ring-cyan-400/20',
                    !isLocked &&
                      !isCurrent &&
                      isDone &&
                      'border-emerald-500/25 bg-emerald-500/8 text-emerald-100/90 hover:border-emerald-400/45 hover:bg-emerald-500/15',
                    !isLocked &&
                      !isCurrent &&
                      !isDone &&
                      (step.optional
                        ? 'border-dashed border-slate-700/80 bg-transparent text-slate-300 hover:border-slate-600 hover:bg-slate-800/60 hover:text-white'
                        : 'border-slate-800 bg-[#111622] text-slate-300 hover:border-slate-700 hover:bg-slate-800/70 hover:text-white')
                  )}
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      'inline-flex size-4 shrink-0 items-center justify-center rounded-full font-mono text-[10px] font-bold leading-none tabular-nums',
                      isLocked && 'bg-slate-800/80 text-slate-500',
                      !isLocked && isDone && 'bg-emerald-500/25 text-emerald-300',
                      !isLocked &&
                        !isDone &&
                        isCurrent &&
                        'bg-cyan-400 text-slate-950',
                      !isLocked &&
                        !isDone &&
                        !isCurrent &&
                        'bg-slate-800 text-slate-400'
                    )}
                  >
                    {isLocked ? (
                      <Lock className="size-2.5" />
                    ) : isDone ? (
                      <Check className="size-2.5 stroke-[2.75]" />
                    ) : (
                      stepNumber
                    )}
                  </span>

                  <span>{step.label}</span>

                  {step.optional && !isDone && !isLocked && (
                    <span className="rounded bg-slate-800/90 px-1 py-0.5 text-[9px] leading-none font-normal text-slate-400">
                      可选
                    </span>
                  )}
                </button>
              )

              return (
                <li key={step.id} className="flex shrink-0 items-center gap-1">
                  {index > 0 && (
                    <ChevronRight
                      className="size-3.5 shrink-0 text-slate-700"
                      aria-hidden="true"
                    />
                  )}

                  {isLocked ? (
                    <Tooltip>
                      <TooltipTrigger asChild>
                        {/* Wrap disabled button so pointer hover & keyboard focus still trigger Radix Tooltip */}
                        <span
                          tabIndex={0}
                          aria-label={`${step.label}（已锁定：${step.lockedReason ?? '前置步骤尚未完成'}）`}
                          className="inline-flex cursor-not-allowed rounded-md focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
                        >
                          {buttonEl}
                        </span>
                      </TooltipTrigger>
                      <TooltipContent side="bottom">
                        <span className="inline-flex items-center gap-1.5">
                          <Lock className="size-3 text-amber-300" aria-hidden="true" />
                          <span>{step.lockedReason ?? '前置步骤尚未完成'}</span>
                        </span>
                      </TooltipContent>
                    </Tooltip>
                  ) : (
                    buttonEl
                  )}
                </li>
              )
            })}
          </ol>
        </nav>
      </div>

      {(rightExtra || rightAction !== undefined || recommendedNext || rightTrailingSlot) && (
        <div className="flex shrink-0 items-center gap-2">
          {rightExtra}

          {rightAction !== undefined
            ? rightAction
            : recommendedNext && (
                <Button
                  type="button"
                  size="xs"
                  onClick={() => onSelectStep(recommendedNext.id)}
                  className="bg-cyan-400 font-semibold text-slate-950 hover:bg-cyan-300"
                >
                  <span>
                    {formatNextLabel
                      ? formatNextLabel(recommendedNext)
                      : `下一步：${recommendedNext.label}`}
                  </span>
                  <ArrowRight className="size-3.5" aria-hidden="true" />
                </Button>
              )}

          {rightTrailingSlot}
        </div>
      )}
    </header>
  )
}
