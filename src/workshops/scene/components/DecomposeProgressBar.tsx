import { AlertTriangle, Check, Layers, Loader2, RefreshCw, Square, XCircle } from 'lucide-react'
import type { JobRecord } from '@shared/jobs'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { parseDecomposeProgress } from '../sceneHelpers'

export interface DecomposeProgressBarProps {
  job: JobRecord | null
  apiKeyMissing?: boolean
  onCancel?: (jobId: string) => Promise<void>
  onRetry?: (jobId: string) => Promise<void>
  retrying?: boolean
  className?: string
}

/**
 * 6-Stage Real-Time Progress Bar for `scene.decomposeLayers`:
 * 规划 → 部件分割 → 各图层 → 语义门控 → 光学对位 → 审计
 */
export function DecomposeProgressBar({
  job,
  apiKeyMissing = false,
  onCancel,
  onRetry,
  retrying = false,
  className,
}: DecomposeProgressBarProps) {
  const parsed = parseDecomposeProgress(job)
  if (!job || !parsed) return null

  const isRunning = job.state === 'running'
  const isPartial = job.state === 'partial'
  const isFailed = job.state === 'failed' || job.state === 'interrupted'
  const isSucceeded = job.state === 'succeeded'

  const toneClass = isRunning
    ? 'border-cyan-500/40 bg-cyan-500/8'
    : isSucceeded
      ? 'border-emerald-500/35 bg-emerald-500/8'
      : isPartial
        ? 'border-amber-500/45 bg-amber-500/10'
        : isFailed
          ? 'border-rose-500/40 bg-rose-500/10'
          : 'border-slate-800 bg-[#0D111A]'

  return (
    <section
      role="status"
      aria-live="polite"
      aria-label="场景多图层拆解 6 阶段进度"
      className={cn('space-y-2.5 rounded-xl border p-3 text-xs', toneClass, className)}
    >
      {/* Top headline + controls */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          {isRunning ? (
            <Loader2 className="size-4 shrink-0 animate-spin text-cyan-300" aria-hidden="true" />
          ) : isSucceeded ? (
            <Check className="size-4 shrink-0 text-emerald-300" aria-hidden="true" />
          ) : isPartial ? (
            <AlertTriangle className="size-4 shrink-0 text-amber-300" aria-hidden="true" />
          ) : isFailed ? (
            <XCircle className="size-4 shrink-0 text-rose-300" aria-hidden="true" />
          ) : (
            <Layers className="size-4 shrink-0 text-slate-400" aria-hidden="true" />
          )}
          <span className="truncate font-semibold text-slate-100">{parsed.headline}</span>
          <span className="shrink-0 rounded bg-slate-950/70 px-1.5 py-0.5 font-mono text-[10px] text-slate-300 tabular-nums">
            {parsed.percent}%
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {isRunning && onCancel && (
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => void onCancel(job.id)}
              className="border-rose-500/45 bg-rose-500/12 text-rose-200 hover:bg-rose-500/22"
            >
              <Square className="size-2.5 fill-current" aria-hidden="true" />
              <span>取消拆层</span>
            </Button>
          )}
          {(isPartial || isFailed) && onRetry && (
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={retrying || apiKeyMissing}
              title={apiKeyMissing ? '配置 Gemini API Key 后可用' : undefined}
              onClick={() => void onRetry(job.id)}
              className="border-amber-400/50 bg-amber-500/15 text-amber-100 hover:bg-amber-500/25"
            >
              {retrying ? (
                <Loader2 className="size-3 animate-spin" aria-hidden="true" />
              ) : (
                <RefreshCw className="size-3" aria-hidden="true" />
              )}
              <span>{isPartial ? '仅重试失败层' : '重试拆层'}</span>
            </Button>
          )}
        </div>
      </div>

      {/* Continuous progress bar */}
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-900/90">
        <div
          className={cn(
            'h-full rounded-full transition-all duration-300',
            isSucceeded
              ? 'bg-emerald-400'
              : isPartial
                ? 'bg-amber-400'
                : isFailed
                  ? 'bg-rose-400'
                  : 'bg-cyan-400'
          )}
          style={{ width: `${parsed.percent}%` }}
        />
      </div>

      {/* 6 observable stage pills */}
      <ol className="grid grid-cols-2 gap-1.5 sm:grid-cols-3 lg:grid-cols-6">
        {parsed.stages.map((st) => {
          const isStDone = st.status === 'done'
          const isStRun = st.status === 'running'
          const isStFail = st.status === 'failed'

          return (
            <li
              key={st.id}
              title={st.detail ? `${st.label}：${st.detail}` : st.description}
              className={cn(
                'flex items-center gap-1.5 rounded-lg border px-2 py-1.5 transition-colors',
                isStRun
                  ? 'border-cyan-400/60 bg-cyan-500/15 text-cyan-100'
                  : isStDone
                    ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200'
                    : isStFail
                      ? 'border-rose-500/45 bg-rose-500/12 text-rose-200'
                      : 'border-slate-800/90 bg-[#0D111A]/80 text-slate-500'
              )}
            >
              <span
                className={cn(
                  'inline-flex size-4 shrink-0 items-center justify-center rounded-full font-mono text-[9px] font-bold',
                  isStRun
                    ? 'bg-cyan-400 text-slate-950'
                    : isStDone
                      ? 'bg-emerald-500/25 text-emerald-200'
                      : isStFail
                        ? 'bg-rose-500/25 text-rose-200'
                        : 'bg-slate-800 text-slate-400'
                )}
              >
                {isStRun ? (
                  <Loader2 className="size-2.5 animate-spin" aria-hidden="true" />
                ) : isStDone ? (
                  <Check className="size-2.5 stroke-[2.75]" aria-hidden="true" />
                ) : isStFail ? (
                  <XCircle className="size-2.5" aria-hidden="true" />
                ) : (
                  st.index
                )}
              </span>

              <div className="min-w-0 flex-1">
                <div className="truncate text-[11px] font-semibold leading-tight">
                  {st.shortLabel}
                </div>
                {st.detail && (
                  <div className="truncate font-mono text-[9px] leading-tight opacity-80">
                    {st.detail}
                  </div>
                )}
              </div>
            </li>
          )
        })}
      </ol>
    </section>
  )
}
