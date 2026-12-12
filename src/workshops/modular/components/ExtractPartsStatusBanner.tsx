import { AlertTriangle, CheckCircle2, Loader2, RefreshCw, XCircle } from 'lucide-react'
import type { JobRecord } from '@shared/jobs'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

export interface ExtractPartsStatusBannerProps {
  job: JobRecord | null
  apiKeyMissing?: boolean
  retrying?: boolean
  onRetryFailed?: (jobId: string) => void | Promise<void>
  onCancel?: (jobId: string) => void | Promise<void>
}

/**
 * Surfaces batch progress and partial-failure recovery for `modular.extractParts`.
 * When some slots succeed and others fail, succeeded equipment parts remain visible and usable
 * while failed slots can be retried individually via `jobs.retry` without re-running succeeded ones.
 */
export function ExtractPartsStatusBanner({
  job,
  apiKeyMissing = false,
  retrying = false,
  onRetryFailed,
  onCancel,
}: ExtractPartsStatusBannerProps) {
  if (!job) return null
  const isRunning = job.state === 'running'
  const failedItems = job.items.filter(
    (it) => it.state === 'failed' || it.state === 'skipped' || it.state === 'interrupted'
  )
  const succeededItems = job.items.filter((it) => it.state === 'succeeded')
  const showRetry = !isRunning && failedItems.length > 0 && Boolean(onRetryFailed)

  if (!isRunning && failedItems.length === 0) return null

  return (
    <div
      role="status"
      className={cn(
        'space-y-2 rounded-xl border px-3.5 py-2.5 text-xs',
        isRunning
          ? 'border-cyan-500/35 bg-cyan-500/8 text-cyan-100'
          : succeededItems.length > 0
            ? 'border-amber-500/40 bg-amber-500/10 text-amber-100'
            : 'border-rose-500/40 bg-rose-500/10 text-rose-100'
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 font-semibold">
          {isRunning ? (
            <Loader2 className="size-3.5 animate-spin text-cyan-300" aria-hidden="true" />
          ) : succeededItems.length > 0 ? (
            <AlertTriangle className="size-3.5 text-amber-300" aria-hidden="true" />
          ) : (
            <XCircle className="size-3.5 text-rose-300" aria-hidden="true" />
          )}
          <span>
            {isRunning
              ? `${job.title}（已完成 ${succeededItems.length}/${job.items.length}）`
              : succeededItems.length > 0
                ? `${job.title}：已成功入库 ${succeededItems.length} 件，${failedItems.length} 件失败可重试`
                : `${job.title}：提取失败`}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {isRunning && onCancel && (
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => void onCancel(job.id)}
              className="border-rose-500/45 bg-rose-500/12 text-rose-200 hover:bg-rose-500/20"
            >
              取消提取
            </Button>
          )}
          {showRetry && onRetryFailed && (
            <Button
              type="button"
              size="xs"
              disabled={retrying || apiKeyMissing}
              title={apiKeyMissing ? '配置 Gemini API Key 后可用' : undefined}
              onClick={() => void onRetryFailed(job.id)}
              className="bg-amber-400 font-semibold text-slate-950 hover:bg-amber-300"
            >
              {retrying ? (
                <Loader2 className="size-3 animate-spin" aria-hidden="true" />
              ) : (
                <RefreshCw className="size-3" aria-hidden="true" />
              )}
              <span>仅重试失败项 ({failedItems.length})</span>
            </Button>
          )}
        </div>
      </div>

      {job.items.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {job.items.map((item) => {
            const ok = item.state === 'succeeded'
            const running = item.state === 'running'
            const failed =
              item.state === 'failed' || item.state === 'skipped' || item.state === 'interrupted'
            return (
              <span
                key={item.key}
                title={item.error || item.progressMessage || item.label}
                className={cn(
                  'inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10px] font-medium',
                  ok && 'border-emerald-500/35 bg-emerald-500/15 text-emerald-200',
                  running && 'border-cyan-500/35 bg-cyan-500/15 text-cyan-200',
                  failed && 'border-rose-500/35 bg-rose-500/15 text-rose-200',
                  !ok && !running && !failed && 'border-slate-700 bg-slate-900/70 text-slate-300'
                )}
              >
                {ok && <CheckCircle2 className="size-2.5 text-emerald-300" aria-hidden="true" />}
                {running && <Loader2 className="size-2.5 animate-spin text-cyan-300" aria-hidden="true" />}
                {failed && <XCircle className="size-2.5 text-rose-300" aria-hidden="true" />}
                <span>{item.label}</span>
                {failed && item.error && (
                  <span className="max-w-[160px] truncate opacity-80">· {item.error}</span>
                )}
              </span>
            )
          })}
        </div>
      )}
    </div>
  )
}
