import { useEffect, useId, useState, type CSSProperties } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  AlertTriangle,
  Brain,
  CheckCircle2,
  FolderKanban,
  Loader2,
  Receipt,
  RefreshCw,
  RotateCcw,
  Trash2,
  XCircle,
} from 'lucide-react'
import { toast } from 'sonner'
import type { BillingEntryStatus, BillingOverviewRange } from '@shared/jobs'
import { formatModelRateHint } from '@shared/types'
import { trpc, useTRPC } from '@/app/trpc'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { formatDateTime, formatRelativeTime, formatUsd } from '@/lib/format'

export interface BillingDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

const RANGE_OPTIONS: readonly { value: BillingOverviewRange; label: string }[] = [
  { value: '7d', label: '近 7 天' },
  { value: '30d', label: '近 30 天' },
  { value: 'all', label: '全部历史' },
]

function formatCompactTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return '0'
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(2)}M`
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}K`
  return String(Math.round(tokens))
}

function formatPct(ratio: number): string {
  if (!Number.isFinite(ratio) || ratio <= 0) return '0%'
  return `${Math.round(ratio * 100)}%`
}

/** Consistent 4-decimal tabular formatting for itemized breakdown cells so column decimals align cleanly. */
function formatItemizedUsd(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return '$0.0000'
  if (amount >= 10) return formatUsd(amount, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return formatUsd(amount, { minimumFractionDigits: 4, maximumFractionDigits: 4 })
}

function StatusBadge({ status }: { status: BillingEntryStatus }) {
  if (status === 'completed') {
    return (
      <span className="inline-flex items-center gap-1 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
        <CheckCircle2 className="h-2.5 w-2.5" aria-hidden="true" />
        完成
      </span>
    )
  }
  if (status === 'failed') {
    return (
      <span className="inline-flex items-center gap-1 rounded bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-medium text-rose-300">
        <XCircle className="h-2.5 w-2.5" aria-hidden="true" />
        失败计费
      </span>
    )
  }
  if (status === 'incomplete') {
    return (
      <span className="inline-flex items-center gap-1 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
        <AlertTriangle className="h-2.5 w-2.5" aria-hidden="true" />
        未完成计费
      </span>
    )
  }
  return (
    <span className="inline-flex items-center gap-1 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
      <AlertTriangle className="h-2.5 w-2.5" aria-hidden="true" />
      取消计费
    </span>
  )
}

const MODEL_TABLE_LABELS = {
  '--label-2': '"调用"',
  '--label-3': '"输入费"',
  '--label-4': '"正文/出图/视频"',
  '--label-5': '"思考费(占比)"',
  '--label-6': '"合计"',
} as CSSProperties

const RECENT_TABLE_LABELS = {
  '--label-2': '"模型 / 标签"',
  '--label-3': '"作用域"',
  '--label-4': '"状态"',
  '--label-5': '"Token (入/出/思)"',
  '--label-6': '"实付"',
} as CSSProperties

export function BillingDialog({ open, onOpenChange }: BillingDialogProps) {
  const trpcApi = useTRPC()
  const queryClient = useQueryClient()
  const modelCaptionId = useId()
  const recentCaptionId = useId()

  const [range, setRange] = useState<BillingOverviewRange>('30d')
  const [confirmOpen, setConfirmOpen] = useState(false)

  // Close confirmation sub-modal cleanly if parent dialog closes programmatically
  useEffect(() => {
    if (!open && confirmOpen) {
      setConfirmOpen(false)
    }
  }, [open, confirmOpen])

  const overviewQuery = useQuery({
    ...trpcApi.jobs.billingOverview.queryOptions({ range }),
    enabled: open,
    placeholderData: keepPreviousData,
    staleTime: 0,
    refetchOnMount: 'always',
  })

  const resetMutation = useMutation(trpcApi.jobs.resetBillingLedger.mutationOptions())

  const handleConfirmReset = async () => {
    try {
      await resetMutation.mutateAsync({ confirm: 'RESET_BILLING_LEDGER' })
      setConfirmOpen(false)
      await queryClient.invalidateQueries({ queryKey: trpc.jobs.billingOverview.queryKey() })
      toast.success('全局 API 账本已清零，现从 $0.00 重新记账')
    } catch (err) {
      toast.error('清空账本失败', {
        description: err instanceof Error ? err.message : String(err),
      })
    }
  }

  const data = overviewQuery.data
  const byModel = data?.byModel ?? []
  const byScope = data?.byScope ?? []
  const recentCalls = data?.recentCalls ?? []

  const rangeTotalUsd = data?.rangeTotalUsd ?? 0
  const rangeThoughtUsd = data?.rangeThoughtUsd ?? 0
  const overallThoughtRatio = rangeTotalUsd > 0 ? rangeThoughtUsd / rangeTotalUsd : 0
  const maxScopeCost = byScope.reduce((max, s) => Math.max(max, s.costUsd), 0)
  const hasAnyHistory =
    Boolean(data) &&
    ((data?.allTimeUsd ?? 0) > 0 || (data?.rangeCalls ?? 0) > 0 || recentCalls.length > 0)

  const resolveScopeDisplay = (scopeKey: string): string => {
    const matched = byScope.find((s) => s.scopeKey === scopeKey)
    if (matched) return matched.label
    if (scopeKey === 'styles') return '风格实验室'
    if (scopeKey === 'system') return '系统设置 / 独立调用'
    return scopeKey
  }

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="flex max-h-[90dvh] flex-col gap-0 overflow-hidden border-slate-700/80 bg-[#111622] p-0 text-slate-100 sm:max-w-4xl">
          <DialogHeader className="border-b border-slate-800 px-6 py-4 pr-12">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex min-w-0 items-center gap-2.5">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-cyan-500/35 bg-cyan-500/12">
                  <Receipt className="h-4.5 w-4.5 text-cyan-300" aria-hidden="true" />
                </div>
                <div className="min-w-0">
                  <DialogTitle className="text-base font-semibold text-white">
                    全站真实 API 账单
                  </DialogTitle>
                  <DialogDescription className="mt-0.5 text-xs text-slate-400">
                    按 Google API 返回的真实 token 用量自动记账（含思考 token、重试、失败与已删项目）
                  </DialogDescription>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <div
                  role="group"
                  aria-label="统计时间范围"
                  className="inline-flex rounded-lg border border-slate-800 bg-[#0B0E14] p-0.5"
                >
                  {RANGE_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      aria-pressed={range === opt.value}
                      onClick={() => setRange(opt.value)}
                      className={`cursor-pointer rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                        range === opt.value
                          ? 'bg-cyan-500/20 text-cyan-200'
                          : 'text-slate-400 hover:text-slate-100'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => void overviewQuery.refetch()}
                  disabled={overviewQuery.isFetching}
                  aria-label="刷新账单"
                  title="刷新账单数据"
                  className="text-slate-400 hover:text-white"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${overviewQuery.isFetching ? 'animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                </Button>
              </div>
            </div>
          </DialogHeader>

          {/* Body */}
          <div className="studio-scroll flex-1 space-y-5 overflow-y-auto p-6">
            {overviewQuery.isError ? (
              <div
                role="alert"
                className="flex flex-col items-center gap-3 rounded-xl border border-rose-500/35 bg-rose-950/25 px-6 py-10 text-center"
              >
                <XCircle className="h-7 w-7 text-rose-400" aria-hidden="true" />
                <div className="space-y-1">
                  <p className="text-sm font-medium text-rose-200">无法加载全局 API 账单</p>
                  <p className="text-xs text-rose-300/80">
                    {overviewQuery.error instanceof Error
                      ? overviewQuery.error.message
                      : '后端账单接口暂时不可用，请重试。'}
                  </p>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void overviewQuery.refetch()}
                  className="border-rose-500/40 text-rose-200 hover:bg-rose-500/15"
                >
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  重新加载
                </Button>
              </div>
            ) : overviewQuery.isLoading && !data ? (
              <div
                role="status"
                aria-live="polite"
                className="flex items-center justify-center gap-2.5 rounded-xl border border-slate-800 bg-[#0B0E14] px-6 py-14 text-xs text-slate-400"
              >
                <Loader2 className="h-4 w-4 animate-spin text-cyan-400" aria-hidden="true" />
                <span>正在读取持久化账本…</span>
              </div>
            ) : (
              <>
                {/* 4 KPI Summary Cards */}
                <section aria-label="花费总览" className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <div className="rounded-xl border border-slate-800 bg-[#0B0E14] p-3.5">
                    <div className="text-[11px] text-slate-400">今日实付</div>
                    <div className="mt-1 font-mono text-lg font-semibold text-white tabular-nums">
                      {formatUsd(data?.todayUsd ?? 0)}
                    </div>
                    <div className="mt-0.5 text-[10px] text-slate-500">按本机自然日统计（00:00 起）</div>
                  </div>

                  <div className="rounded-xl border border-slate-800 bg-[#0B0E14] p-3.5">
                    <div className="text-[11px] text-slate-400">近 7 天</div>
                    <div className="mt-1 font-mono text-lg font-semibold text-cyan-200 tabular-nums">
                      {formatUsd(data?.last7DaysUsd ?? 0)}
                    </div>
                    <div className="mt-0.5 text-[10px] text-slate-500">跨所有项目与风格包</div>
                  </div>

                  <div className="rounded-xl border border-slate-800 bg-[#0B0E14] p-3.5">
                    <div className="text-[11px] text-slate-400">近 30 天</div>
                    <div className="mt-1 font-mono text-lg font-semibold text-cyan-300 tabular-nums">
                      {formatUsd(data?.last30DaysUsd ?? 0)}
                    </div>
                    <div className="mt-0.5 text-[10px] text-slate-500">含取消与失败账单</div>
                  </div>

                  <div className="rounded-xl border border-cyan-500/30 bg-cyan-950/20 p-3.5">
                    <div className="text-[11px] text-cyan-200/90">历史累计总账</div>
                    <div className="mt-1 font-mono text-lg font-semibold text-cyan-100 tabular-nums">
                      {formatUsd(data?.allTimeUsd ?? 0)}
                    </div>
                    <div className="mt-0.5 text-[10px] text-cyan-300/75 tabular-nums">
                      当前窗口 {data?.rangeCalls ?? 0} 次调用
                      {(data?.estimatedCalls ?? 0) > 0
                        ? `（含 ${data?.estimatedCalls} 次估算兜底）`
                        : ''}
                    </div>
                  </div>
                </section>

                {/* Thought-Token Callout when thought share is significant */}
                {rangeTotalUsd > 0 && overallThoughtRatio >= 0.3 && (
                  <div className="flex items-start gap-2.5 rounded-xl border border-amber-500/35 bg-amber-950/25 px-4 py-3 text-xs text-amber-100">
                    <Brain className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" aria-hidden="true" />
                    <div className="leading-relaxed">
                      当前统计窗口内{' '}
                      <strong className="font-mono text-amber-200">
                        {formatPct(overallThoughtRatio)}
                      </strong>{' '}
                      的花费（<span className="font-mono">{formatUsd(rangeThoughtUsd)}</span>）来自模型「思考过程 token」。如需进一步省钱，可在「设置 → 模型与思考档位」里调低默认思考档位。
                    </div>
                  </div>
                )}

                {/* Empty State */}
                {!hasAnyHistory ? (
                  <div className="rounded-xl border border-dashed border-slate-800 bg-[#0B0E14]/70 px-6 py-10 text-center">
                    <Receipt className="mx-auto h-8 w-8 text-slate-600" aria-hidden="true" />
                    <p className="mt-3 text-sm font-medium text-slate-200">
                      全局账本已从 $0.00 开始记账，暂无记录
                    </p>
                    <p className="mx-auto mt-1.5 max-w-md text-xs leading-relaxed text-slate-400">
                      从现在开始，每一次 Gemini 生图、文本规划、视觉质检、连通测试和视频生成都会自动按 Google 返回的真实 token 写入持久化账本（即使删掉项目也不会丢账）。
                    </p>
                  </div>
                ) : (
                  <>
                    {/* By-Model Breakdown Table */}
                    <section className="space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h2 id={modelCaptionId} className="text-xs font-semibold text-slate-200">
                          按模型拆分（含思考费占比）
                        </h2>
                        <span className="text-[11px] text-slate-400">
                          思考 token 与文本输出同价，常占总账单 30%~60%
                        </span>
                      </div>

                      {byModel.length === 0 ? (
                        <div className="rounded-lg border border-slate-800 bg-[#0B0E14] px-4 py-5 text-center text-xs text-slate-500">
                          所选时间范围内暂无模型调用记录
                        </div>
                      ) : (
                        <div
                          tabIndex={0}
                          role="region"
                          aria-labelledby={modelCaptionId}
                          className="pf-billing-table-wrap studio-scroll rounded-xl border border-slate-800 bg-[#0D111A]"
                        >
                          <table className="pf-billing-table text-xs" style={MODEL_TABLE_LABELS}>
                            <caption className="sr-only">按模型拆分的 API 费用与思考占比</caption>
                            <thead>
                              <tr className="text-[11px] text-slate-400">
                                <th scope="col" className="px-3.5 py-2.5 text-left font-medium">
                                  模型
                                </th>
                                <th scope="col" className="px-3 py-2.5 text-right font-medium">
                                  调用
                                </th>
                                <th scope="col" className="px-3 py-2.5 text-right font-medium">
                                  输入费
                                </th>
                                <th scope="col" className="px-3 py-2.5 text-right font-medium">
                                  正文/出图/视频
                                </th>
                                <th scope="col" className="px-3 py-2.5 text-right font-medium">
                                  思考费（占比）
                                </th>
                                <th scope="col" className="px-3.5 py-2.5 text-right font-medium">
                                  合计
                                </th>
                              </tr>
                            </thead>
                            <tbody>
                              {byModel.map((row) => {
                                const mediaAndTextCost = row.outputTextUsd + row.outputMediaUsd
                                const highThought = row.thoughtRatio >= 0.35
                                return (
                                  <tr key={row.model} className="hover:bg-slate-800/30">
                                    <th scope="row" className="max-w-[240px] px-3.5 py-2.5">
                                      <div
                                        className="truncate font-mono text-xs text-slate-100"
                                        title={row.model}
                                      >
                                        {row.model}
                                      </div>
                                      <div className="mt-0.5 truncate text-[10px] font-normal text-slate-500">
                                        {formatModelRateHint(row.model)}
                                      </div>
                                    </th>
                                    <td className="px-3 py-2.5 text-right font-mono text-slate-300 tabular-nums">
                                      {row.calls}
                                    </td>
                                    <td className="px-3 py-2.5 text-right font-mono text-slate-300 tabular-nums">
                                      {formatItemizedUsd(row.inputUsd)}
                                    </td>
                                    <td className="px-3 py-2.5 text-right font-mono text-slate-300 tabular-nums">
                                      {formatItemizedUsd(mediaAndTextCost)}
                                    </td>
                                    <td className="px-3 py-2.5 text-right font-mono whitespace-nowrap tabular-nums">
                                      <span
                                        className={
                                          highThought
                                            ? 'font-semibold text-amber-300'
                                            : 'text-slate-300'
                                        }
                                      >
                                        {formatItemizedUsd(row.thoughtUsd)}
                                      </span>
                                      <span
                                        className={`ml-1.5 inline-block rounded px-1 py-0.5 text-[10px] ${
                                          highThought
                                            ? 'bg-amber-500/20 text-amber-200'
                                            : 'bg-slate-800 text-slate-400'
                                        }`}
                                      >
                                        {formatPct(row.thoughtRatio)}
                                      </span>
                                    </td>
                                    <td className="px-3.5 py-2.5 text-right font-mono font-semibold text-cyan-200 tabular-nums">
                                      {formatItemizedUsd(row.costUsd)}
                                    </td>
                                  </tr>
                                )
                              })}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </section>

                    {/* By-Scope Breakdown */}
                    {byScope.length > 0 && (
                      <section className="space-y-2.5">
                        <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
                          <FolderKanban className="h-3.5 w-3.5 text-cyan-400" aria-hidden="true" />
                          <h2>按项目 / 风格实验室拆分</h2>
                        </div>
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                          {byScope.map((item) => {
                            const pct =
                              maxScopeCost > 0
                                ? Math.max(4, (item.costUsd / maxScopeCost) * 100)
                                : 0
                            return (
                              <div
                                key={item.scopeKey}
                                className="rounded-lg border border-slate-800 bg-[#0D111A] px-3.5 py-2.5"
                              >
                                <div className="flex items-center justify-between gap-2 text-xs">
                                  <span
                                    className="truncate font-medium text-slate-200"
                                    title={item.label}
                                  >
                                    {item.label}
                                  </span>
                                  <span className="shrink-0 font-mono font-semibold text-cyan-200 tabular-nums">
                                    {formatItemizedUsd(item.costUsd)}
                                  </span>
                                </div>
                                <div className="mt-1.5 flex items-center gap-2">
                                  <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-800">
                                    <div
                                      className="h-full rounded-full bg-cyan-400/80"
                                      style={{ width: `${pct}%` }}
                                    />
                                  </div>
                                  <span className="shrink-0 font-mono text-[10px] text-slate-500 tabular-nums">
                                    {item.calls} 次
                                  </span>
                                </div>
                              </div>
                            )
                          })}
                        </div>
                      </section>
                    )}

                    {/* Recent Calls Feed */}
                    <section className="space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <h2 id={recentCaptionId} className="text-xs font-semibold text-slate-200">
                          最近调用流水（最多显示 50 条）
                        </h2>
                        <span className="text-[11px] text-slate-500">
                          <span className="text-emerald-300">真实账单</span> = Google API 实测 token
                        </span>
                      </div>

                      {recentCalls.length === 0 ? (
                        <div className="rounded-lg border border-slate-800 bg-[#0B0E14] px-4 py-5 text-center text-xs text-slate-500">
                          所选时间范围内暂无调用记录
                        </div>
                      ) : (
                        <div
                          tabIndex={0}
                          role="region"
                          aria-labelledby={recentCaptionId}
                          className="pf-billing-table-wrap studio-scroll max-h-72 rounded-xl border border-slate-800 bg-[#0D111A]"
                        >
                          <table className="pf-billing-table text-xs" style={RECENT_TABLE_LABELS}>
                            <caption className="sr-only">最近 API 调用明细流水</caption>
                            <thead>
                              <tr className="text-[11px] text-slate-400">
                                <th scope="col" className="px-3 py-2 text-left font-medium">
                                  时间
                                </th>
                                <th scope="col" className="px-3 py-2 text-left font-medium">
                                  模型 / 标签
                                </th>
                                <th scope="col" className="px-3 py-2 text-left font-medium">
                                  作用域
                                </th>
                                <th scope="col" className="px-3 py-2 text-left font-medium">
                                  状态
                                </th>
                                <th scope="col" className="px-3 py-2 text-right font-medium">
                                  Token（入 / 出 / 思）
                                </th>
                                <th scope="col" className="px-3 py-2 text-right font-medium">
                                  实付
                                </th>
                              </tr>
                            </thead>
                            <tbody>
                              {recentCalls.slice(0, 50).map((entry) => {
                                const outputTokens =
                                  entry.tokens.outputImage +
                                  entry.tokens.outputVideo +
                                  entry.tokens.outputText
                                const scopeLabel = resolveScopeDisplay(entry.scopeKey)
                                return (
                                  <tr key={entry.id} className="hover:bg-slate-800/30">
                                    <th scope="row" className="px-3 py-2 whitespace-nowrap">
                                      <div
                                        className="font-mono text-[11px] text-slate-300 tabular-nums"
                                        title={formatDateTime(entry.ts, { includeSeconds: true })}
                                      >
                                        {formatRelativeTime(entry.ts)}
                                      </div>
                                    </th>
                                    <td className="px-3 py-2">
                                      <div className="flex flex-wrap items-center gap-1.5">
                                        <span className="font-mono text-[11px] text-slate-100">
                                          {entry.model}
                                        </span>
                                        {entry.label && (
                                          <Badge
                                            variant="outline"
                                            className="h-4 max-w-[160px] truncate border-slate-700 px-1.5 text-[9px] text-slate-400"
                                            title={entry.label}
                                          >
                                            {entry.label}
                                          </Badge>
                                        )}
                                      </div>
                                    </td>
                                    <td
                                      className="max-w-[170px] truncate px-3 py-2 text-[11px] text-slate-400"
                                      title={scopeLabel}
                                    >
                                      {scopeLabel}
                                    </td>
                                    <td className="px-3 py-2">
                                      <StatusBadge status={entry.status} />
                                    </td>
                                    <td className="px-3 py-2 text-right font-mono text-[11px] whitespace-nowrap text-slate-400 tabular-nums">
                                      <span>{formatCompactTokens(entry.tokens.input)}</span>
                                      <span className="mx-1 text-slate-600">/</span>
                                      <span>{formatCompactTokens(outputTokens)}</span>
                                      <span className="mx-1 text-slate-600">/</span>
                                      <span
                                        className={
                                          entry.tokens.thought > 2500
                                            ? 'text-amber-300'
                                            : 'text-slate-300'
                                        }
                                      >
                                        {formatCompactTokens(entry.tokens.thought)}
                                      </span>
                                    </td>
                                    <td className="px-3 py-2 text-right whitespace-nowrap">
                                      <div className="font-mono text-xs font-semibold text-cyan-200 tabular-nums">
                                        {formatItemizedUsd(entry.costUsd)}
                                      </div>
                                      <div
                                        className={`text-[9px] ${
                                          entry.costSource === 'usage'
                                            ? 'text-emerald-400/90'
                                            : 'text-amber-400/90'
                                        }`}
                                      >
                                        {entry.costSource === 'usage' ? '真实账单' : '估算兜底'}
                                      </div>
                                    </td>
                                  </tr>
                                )
                              })}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </section>
                  </>
                )}
              </>
            )}
          </div>

          <DialogFooter className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800 bg-[#0D111A] px-6 py-3.5 sm:justify-between">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={resetMutation.isPending || !hasAnyHistory}
              onClick={() => setConfirmOpen(true)}
              className="text-xs text-rose-300 hover:bg-rose-500/15 hover:text-rose-200"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              清空并从 $0 重新记账
            </Button>

            <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)}>
              关闭
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Confirmation dialog for destructive ledger reset (Radix Dialog preserves Sonner toast layering) */}
      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent className="border-slate-700/80 bg-[#111622] text-slate-100 sm:max-w-md">
          <DialogHeader>
            <div className="flex items-start gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-rose-500/35 bg-rose-500/12">
                <Trash2 className="h-4 w-4 text-rose-300" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <DialogTitle className="text-sm font-semibold text-white">
                  确认清空全局 API 账本？
                </DialogTitle>
                <DialogDescription className="mt-1.5 text-xs leading-relaxed text-slate-400">
                  将删除本地累计流水并从 <span className="font-mono text-slate-200">$0.00</span>{' '}
                  重新开始记账。此操作只清除本地统计账本，不影响已生成的游戏素材，也无法撤销。
                </DialogDescription>
              </div>
            </div>
          </DialogHeader>

          <DialogFooter className="mt-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={resetMutation.isPending}
              onClick={() => setConfirmOpen(false)}
            >
              取消
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={resetMutation.isPending}
              onClick={() => void handleConfirmReset()}
              className="bg-rose-600 text-white hover:bg-rose-500"
            >
              {resetMutation.isPending && (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              )}
              确认清零
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
