import { useMutation, useQuery } from '@tanstack/react-query'
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  EyeOff,
  Loader2,
  Receipt,
  RotateCcw,
  Square,
  Trash2,
  XCircle,
} from 'lucide-react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { isLocalOnlyJob, type JobItem, type JobRecord, type JobScope } from '@shared/jobs'
import { usePrefsStore } from '@/app/prefsStore'
import { useTRPC } from '@/app/trpc'
import { useApiKeyMissing } from '@/app/useApiKeyMissing'
import { buildJobTargetHref, useJobStream } from '@/app/useJobStream'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'
import { formatRelativeTime, formatUsd } from '@/lib/format'

export interface TaskTrayProps {
  scope: JobScope | null
  onOpenBilling?: () => void
}

function isJobRemotelyCancellable(job: JobRecord): boolean {
  const runningItems = job.items.filter((i) => i.state === 'running')
  if (runningItems.length > 0) {
    return runningItems.every((i) => i.cancellable)
  }
  if (job.items.length === 0) return true
  return job.items.every((i) => i.cancellable !== false)
}

function getJobProgressStats(job: JobRecord): {
  done: number
  total: number
  percent: number
  activeMessage?: string
} {
  const total = job.items.length
  if (total === 0) {
    return { done: job.state === 'running' ? 0 : 1, total: 1, percent: job.state === 'running' ? 15 : 100 }
  }
  let done = 0
  let activeMessage: string | undefined
  for (const item of job.items) {
    if (
      item.state === 'succeeded' ||
      item.state === 'failed' ||
      item.state === 'cancelled' ||
      item.state === 'skipped' ||
      item.state === 'interrupted'
    ) {
      done++
    }
    if (item.state === 'running' && item.progressMessage && !activeMessage) {
      activeMessage = item.progressMessage
    }
  }
  const percent = Math.min(100, Math.round((done / total) * 100))
  return { done, total, percent, activeMessage }
}

function itemStateDotClass(state: JobItem['state']): string {
  switch (state) {
    case 'succeeded':
      return 'bg-emerald-400'
    case 'running':
      return 'bg-cyan-400 animate-pulse'
    case 'failed':
      return 'bg-rose-400'
    case 'interrupted':
    case 'skipped':
      return 'bg-amber-400'
    case 'cancelled':
      return 'bg-slate-500'
    default:
      return 'bg-slate-600'
  }
}

function JobStateIcon({ state }: { state: JobRecord['state'] }) {
  switch (state) {
    case 'running':
      return <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-cyan-400" aria-hidden="true" />
    case 'succeeded':
      return <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" aria-hidden="true" />
    case 'partial':
    case 'interrupted':
      return <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-400" aria-hidden="true" />
    case 'failed':
      return <XCircle className="h-3.5 w-3.5 shrink-0 text-rose-400" aria-hidden="true" />
    case 'cancelled':
      return <Ban className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden="true" />
  }
}

export function TaskTray({ scope, onOpenBilling }: TaskTrayProps) {
  const trpc = useTRPC()
  const trayExpanded = usePrefsStore((s) => s.trayExpanded)
  const toggleTrayExpanded = usePrefsStore((s) => s.toggleTrayExpanded)

  const { jobs, costSummary, connected, runningJobs, completedCount, failedCount } =
    useJobStream(scope)

  const apiKeyMissing = useApiKeyMissing()
  const billingQuery = useQuery(trpc.jobs.billingOverview.queryOptions({ range: '30d' }))
  const globalAllTimeLabel =
    billingQuery.data !== undefined ? formatUsd(billingQuery.data.allTimeUsd) : '—'

  const cancelMutation = useMutation(trpc.jobs.cancel.mutationOptions())
  const retryMutation = useMutation(trpc.jobs.retry.mutationOptions())
  const hideMutation = useMutation(trpc.jobs.hide.mutationOptions())

  if (!scope) {
    return (
      <footer
        aria-label="运行状态栏"
        className="flex h-8 shrink-0 items-center justify-between border-t border-slate-800/90 bg-[#080B12] px-4 text-[11px] text-slate-500"
      >
        <div className="flex items-center gap-2">
          <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-slate-600" />
          <span>请先选择或创建游戏项目以启用服务端后台任务托盘</span>
        </div>
        {onOpenBilling && (
          <button
            type="button"
            onClick={onOpenBilling}
            className="inline-flex cursor-pointer items-center gap-1 rounded bg-cyan-500/12 px-2 py-0.5 font-mono text-[10px] text-cyan-200 tabular-nums transition-colors hover:bg-cyan-500/20"
          >
            <Receipt className="h-3 w-3" aria-hidden="true" />
            <span>全站总账 {globalAllTimeLabel}</span>
          </button>
        )}
      </footer>
    )
  }

  const primaryRunning = runningJobs[0] ?? null
  const primaryProgress = primaryRunning ? getJobProgressStats(primaryRunning) : null
  const primaryCancellable = primaryRunning ? isJobRemotelyCancellable(primaryRunning) : true
  const nonRunningJobs = jobs.filter((j) => j.state !== 'running')

  const handleCancelJob = async (job: JobRecord) => {
    try {
      await cancelMutation.mutateAsync({ scope, jobId: job.id })
    } catch (err) {
      toast.error('取消任务失败', {
        description: err instanceof Error ? err.message : String(err),
      })
    }
  }

  const handleRetryJob = async (job: JobRecord) => {
    try {
      await retryMutation.mutateAsync({ scope, jobId: job.id })
      toast.info(`已重新提交「${job.title}」`)
    } catch (err) {
      toast.error('重试任务失败', {
        description: err instanceof Error ? err.message : String(err),
      })
    }
  }

  const handleHideJob = async (jobId: string) => {
    try {
      await hideMutation.mutateAsync({ scope, jobId, hidden: true })
    } catch (err) {
      toast.error('隐藏任务失败', {
        description: err instanceof Error ? err.message : String(err),
      })
    }
  }

  const handleClearFinished = async () => {
    for (const job of nonRunningJobs) {
      try {
        await hideMutation.mutateAsync({ scope, jobId: job.id, hidden: true })
      } catch {
        // Ignore individual hide race errors
      }
    }
  }

  const scopeLabel = scope.kind === 'styles' ? '风格任务' : '项目任务'

  return (
    <section
      aria-label="后台任务托盘"
      className="shrink-0 border-t border-slate-800/90 bg-[#080B12] text-slate-200"
    >
      {/* Expanded Job Drawer */}
      {trayExpanded && (
        <div className="border-b border-slate-800/80 bg-[#0B0F18]">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/70 px-4 py-2">
            <div className="flex items-center gap-2 text-xs">
              <span className="font-semibold text-white">{scopeLabel}队列</span>
              <Badge variant="outline" className="font-mono text-[10px] tabular-nums">
                运行中 {runningJobs.length}
              </Badge>
              <Badge variant="success" className="font-mono text-[10px] tabular-nums">
                已完成 {completedCount}
              </Badge>
              {failedCount > 0 && (
                <Badge variant="destructive" className="font-mono text-[10px] tabular-nums">
                  失败/中断 {failedCount}
                </Badge>
              )}
              {costSummary && costSummary.totalCostUsd > 0 && (
                <span className="font-mono text-[11px] text-slate-300 tabular-nums">
                  当前队列 {formatUsd(costSummary.totalCostUsd)}
                </span>
              )}
              {onOpenBilling && (
                <button
                  type="button"
                  onClick={onOpenBilling}
                  className="inline-flex cursor-pointer items-center gap-1 rounded border border-cyan-500/30 bg-cyan-500/10 px-2 py-0.5 font-mono text-[10px] text-cyan-200 tabular-nums transition-colors hover:bg-cyan-500/20"
                >
                  <Receipt className="h-3 w-3" aria-hidden="true" />
                  <span>全站总账 {globalAllTimeLabel}</span>
                </button>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              {nonRunningJobs.length > 0 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  disabled={hideMutation.isPending}
                  onClick={() => void handleClearFinished()}
                  className="text-[11px] text-slate-400 hover:text-slate-100"
                >
                  <Trash2 className="h-3 w-3" aria-hidden="true" />
                  清空已结束
                </Button>
              )}
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                onClick={toggleTrayExpanded}
                aria-label="收起任务托盘"
              >
                <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
            </div>
          </div>

          <ScrollArea className="max-h-64">
            <div className="divide-y divide-slate-800/60 px-4 py-1">
              {jobs.length === 0 ? (
                <div className="py-6 text-center text-xs text-slate-500">
                  当前作用域暂无后台任务记录。发起 AI 生成后会自动出现在这里，支持查看进度与一键取消。
                </div>
              ) : (
                jobs.map((job) => {
                  const prog = getJobProgressStats(job)
                  const cancellable = isJobRemotelyCancellable(job)
                  const href = buildJobTargetHref(job)
                  const canRetry =
                    job.retryable &&
                    (job.state === 'failed' ||
                      job.state === 'partial' ||
                      job.state === 'interrupted' ||
                      job.state === 'cancelled')
                  const retryRequiresKey = apiKeyMissing && !isLocalOnlyJob(job)

                  return (
                    <div key={job.id} className="flex flex-col gap-1.5 py-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex min-w-0 flex-1 items-center gap-2">
                          <JobStateIcon state={job.state} />
                          {href ? (
                            <Link
                              to={href}
                              className="truncate text-xs font-medium text-slate-100 hover:text-cyan-300 hover:underline"
                            >
                              {job.title}
                            </Link>
                          ) : (
                            <span className="truncate text-xs font-medium text-slate-100">
                              {job.title}
                            </span>
                          )}
                          {job.items.length > 1 && (
                            <span className="shrink-0 font-mono text-[10px] text-slate-400 tabular-nums">
                              {prog.done}/{prog.total}
                            </span>
                          )}
                          {job.costUsd > 0 && (
                            <span className="shrink-0 font-mono text-[10px] text-cyan-300 tabular-nums">
                              {formatUsd(job.costUsd)}
                            </span>
                          )}
                          <span className="shrink-0 text-[10px] text-slate-500 tabular-nums">
                            {formatRelativeTime(job.updatedAt)}
                          </span>
                        </div>

                        <div className="flex shrink-0 items-center gap-1.5">
                          {job.state === 'running' && (
                            <Button
                              type="button"
                              variant={cancellable ? 'outline' : 'secondary'}
                              size="xs"
                              disabled={cancelMutation.isPending}
                              onClick={() => void handleCancelJob(job)}
                              title={
                                cancellable
                                  ? '取消后台任务并中断请求'
                                  : '该模型不支持远端取消：将停止等待并丢弃结果，可能已产生 API 费用'
                              }
                              className={
                                cancellable
                                  ? 'border-rose-500/40 text-rose-200 hover:bg-rose-500/15 hover:text-rose-100'
                                  : 'border-amber-500/40 bg-amber-500/12 text-amber-200 hover:bg-amber-500/20'
                              }
                            >
                              <Square className="h-2.5 w-2.5 fill-current" aria-hidden="true" />
                              <span>{cancellable ? '取消' : '停止等待（可能已计费）'}</span>
                            </Button>
                          )}

                          {canRetry && (
                            <Button
                              type="button"
                              variant="outline"
                              size="xs"
                              disabled={retryMutation.isPending || retryRequiresKey}
                              title={retryRequiresKey ? '配置 API Key 后可用' : undefined}
                              onClick={() => void handleRetryJob(job)}
                              className="border-cyan-500/40 text-cyan-200 hover:bg-cyan-500/15"
                            >
                              <RotateCcw className="h-3 w-3" aria-hidden="true" />
                              <span>重试</span>
                            </Button>
                          )}

                          {job.state !== 'running' && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-xs"
                              disabled={hideMutation.isPending}
                              onClick={() => void handleHideJob(job.id)}
                              aria-label={`隐藏任务 ${job.title}`}
                              title="隐藏该记录"
                              className="text-slate-500 hover:text-slate-200"
                            >
                              <EyeOff className="h-3 w-3" aria-hidden="true" />
                            </Button>
                          )}
                        </div>
                      </div>

                      {/* Progress bar for active jobs */}
                      {job.state === 'running' && (
                        <div className="flex items-center gap-2 pl-5">
                          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-800">
                            <div
                              className="h-full rounded-full bg-cyan-400 transition-[width] duration-200"
                              style={{ width: `${Math.max(8, prog.percent)}%` }}
                            />
                          </div>
                          {prog.activeMessage && (
                            <span className="max-w-[260px] truncate text-[10px] text-cyan-200/85">
                              {prog.activeMessage}
                            </span>
                          )}
                        </div>
                      )}

                      {/* Sub-items chips when multi-item */}
                      {job.items.length > 1 && (
                        <div className="flex flex-wrap items-center gap-1 pl-5">
                          {job.items.map((item) => (
                            <span
                              key={item.key}
                              title={item.error || item.progressMessage || item.label}
                              className="inline-flex items-center gap-1 rounded border border-slate-800 bg-[#111622] px-1.5 py-0.5 text-[10px] text-slate-300"
                            >
                              <span
                                aria-hidden="true"
                                className={`h-1.5 w-1.5 rounded-full ${itemStateDotClass(item.state)}`}
                              />
                              <span>{item.label}</span>
                            </span>
                          ))}
                        </div>
                      )}

                      {job.error && (
                        <p className="pl-5 text-[11px] leading-relaxed text-rose-300 [overflow-wrap:anywhere]">
                          {job.error}
                        </p>
                      )}
                    </div>
                  )
                })
              )}
            </div>
          </ScrollArea>
        </div>
      )}

      {/* Compact Always-Visible Bottom Status Bar */}
      <div className="flex h-9 items-center justify-between gap-3 px-4 text-xs">
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <button
            type="button"
            onClick={toggleTrayExpanded}
            aria-expanded={trayExpanded}
            className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded px-1.5 py-0.5 text-[11px] font-medium text-slate-300 transition-colors hover:bg-slate-800/70 hover:text-white"
          >
            <span
              aria-hidden="true"
              className={`h-2 w-2 rounded-full ${
                runningJobs.length > 0
                  ? 'animate-pulse bg-cyan-400'
                  : connected
                    ? 'bg-emerald-400'
                    : 'bg-slate-500'
              }`}
            />
            <span>{scopeLabel}</span>
          </button>

          {primaryRunning && primaryProgress ? (
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-cyan-400" aria-hidden="true" />
              <span className="truncate text-[11px] font-medium text-cyan-100">
                {primaryRunning.title}
                {runningJobs.length > 1 ? `（+${runningJobs.length - 1}）` : ''}
              </span>
              <div className="hidden h-1.5 w-24 shrink-0 overflow-hidden rounded-full bg-slate-800 sm:block">
                <div
                  className="h-full rounded-full bg-cyan-400 transition-[width] duration-200"
                  style={{ width: `${Math.max(10, primaryProgress.percent)}%` }}
                />
              </div>
              {primaryRunning.items.length > 1 && (
                <span className="shrink-0 font-mono text-[10px] text-slate-400 tabular-nums">
                  {primaryProgress.done}/{primaryProgress.total}
                </span>
              )}
              {primaryRunning.costUsd > 0 && (
                <span className="shrink-0 font-mono text-[10px] text-cyan-300 tabular-nums">
                  {formatUsd(primaryRunning.costUsd)}
                </span>
              )}
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={cancelMutation.isPending}
                onClick={() => void handleCancelJob(primaryRunning)}
                className={
                  primaryCancellable
                    ? 'h-6 shrink-0 border-rose-500/40 px-2 text-[10px] text-rose-200 hover:bg-rose-500/15'
                    : 'h-6 shrink-0 border-amber-500/40 bg-amber-500/12 px-2 text-[10px] text-amber-200 hover:bg-amber-500/20'
                }
              >
                {primaryCancellable ? '取消' : '停止等待（可能已计费）'}
              </Button>
            </div>
          ) : (
            <span className="truncate text-[11px] text-slate-500">
              {jobs.length === 0 ? '空闲 · 暂无后台任务' : '空闲'}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-2 text-[11px]">
          {completedCount > 0 && (
            <button
              type="button"
              onClick={toggleTrayExpanded}
              className="cursor-pointer font-mono text-emerald-300/90 tabular-nums hover:underline"
            >
              已完成 {completedCount}
            </button>
          )}
          {failedCount > 0 && (
            <button
              type="button"
              onClick={toggleTrayExpanded}
              className="cursor-pointer font-mono text-rose-300 tabular-nums hover:underline"
            >
              失败 {failedCount}
            </button>
          )}
          {costSummary && costSummary.totalCostUsd > 0 && (
            <button
              type="button"
              onClick={toggleTrayExpanded}
              title="当前作用域队列近 30 天 API 花费"
              className="hidden cursor-pointer rounded bg-slate-800/80 px-1.5 py-0.5 font-mono text-[10px] text-slate-300 tabular-nums hover:bg-slate-800 lg:inline-block"
            >
              当前队列 {formatUsd(costSummary.totalCostUsd)}
            </button>
          )}
          {onOpenBilling && (
            <button
              type="button"
              onClick={onOpenBilling}
              title="点击查看全站真实 API 账单与思考 token 明细"
              className="inline-flex cursor-pointer items-center gap-1 rounded border border-cyan-500/30 bg-cyan-500/10 px-1.5 py-0.5 font-mono text-[10px] text-cyan-200 tabular-nums transition-colors hover:bg-cyan-500/20"
            >
              <Receipt className="h-3 w-3" aria-hidden="true" />
              <span>全站总账 {globalAllTimeLabel}</span>
            </button>
          )}
          <button
            type="button"
            onClick={toggleTrayExpanded}
            aria-label={trayExpanded ? '收起任务托盘' : '展开任务托盘'}
            className="inline-flex cursor-pointer items-center justify-center rounded p-1 text-slate-400 transition-colors hover:bg-slate-800 hover:text-white"
          >
            {trayExpanded ? (
              <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>
    </section>
  )
}
