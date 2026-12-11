import { useCallback, useEffect, useMemo, useRef } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { JobRecord, JobScope } from '@shared/jobs'
import type { StyleBenchmarkSlot } from '@shared/types'
import { trpc, trpcClient, useTRPC } from '@/app/trpc'
import type { BenchmarkSlotJobStatus } from '../steps/BenchmarkStep'
import { BENCHMARK_SLOT_BY_ID } from '../styleHelpers'

const STYLES_SCOPE: JobScope = { kind: 'styles' }

export interface UseStyleJobsResult {
  allStyleJobs: JobRecord[]
  activeJobs: JobRecord[]
  runningJobsByStyleId: Record<string, { count: number; label: string }>
  extractJob: JobRecord | null
  refineJob: JobRecord | null
  benchmarkJob: JobRecord | null
  slotJobStates: Partial<Record<StyleBenchmarkSlot, BenchmarkSlotJobStatus>>
  cancelJob: (jobId: string) => Promise<void>
}

function getJobStyleId(job: JobRecord): string | null {
  if (job.target?.workshop === 'style' && job.target.assetId) {
    return job.target.assetId
  }
  const input = job.input as Record<string, unknown> | undefined
  if (typeof input?.stylePackId === 'string' && input.stylePackId) {
    return input.stylePackId
  }
  return null
}

function isBenchmarkSlotKey(key: string): key is StyleBenchmarkSlot {
  return key in BENCHMARK_SLOT_BY_ID
}

function isRunningJob(job: JobRecord): boolean {
  return job.state === 'running'
}

/**
 * Projects `{ kind: 'styles' }` SSE-backed `jobs.list` into Style Workshop slots:
 * - Per-style running badges for `AssetList`
 * - Active `style.extract` / `style.refine` / `style.benchmark` jobs for `GenerateButton`
 * - Per-slot benchmark item status overlays
 * - Live React Query invalidation on `trpc.styles.list` and `trpc.styles.get` whenever an item
 *   or job transitions to a terminal state (including mid-batch per-slot completion).
 */
export function useStyleJobs(
  styleId: string | null,
  enabled = true
): UseStyleJobsResult {
  const trpcApi = useTRPC()
  const queryClient = useQueryClient()

  const jobsQuery = useQuery({
    ...trpcApi.jobs.list.queryOptions({ scope: STYLES_SCOPE }),
    enabled,
    staleTime: Infinity,
  })

  const allStyleJobs = useMemo<JobRecord[]>(
    () => (enabled ? ((jobsQuery.data ?? []) as JobRecord[]) : []),
    [enabled, jobsQuery.data]
  )

  const activeJobs = useMemo<JobRecord[]>(
    () => allStyleJobs.filter(isRunningJob),
    [allStyleJobs]
  )

  const runningJobsByStyleId = useMemo(() => {
    const out: Record<string, { count: number; label: string }> = {}
    for (const job of activeJobs) {
      const sid = getJobStyleId(job)
      if (!sid) continue
      const existing = out[sid]
      if (!existing) {
        out[sid] = { count: 1, label: job.title }
      } else {
        existing.count += 1
      }
    }
    return out
  }, [activeJobs])

  const styleJobs = useMemo<JobRecord[]>(() => {
    if (!styleId) return []
    return allStyleJobs.filter((j) => getJobStyleId(j) === styleId)
  }, [allStyleJobs, styleId])

  const styleActiveJobs = useMemo<JobRecord[]>(
    () => styleJobs.filter(isRunningJob),
    [styleJobs]
  )

  // Track job state + succeeded item signatures so each finished benchmark slot refreshes immediately
  const lastInvalidationSigRef = useRef<string | null>(null)

  useEffect(() => {
    lastInvalidationSigRef.current = null
  }, [styleId, enabled])

  useEffect(() => {
    if (!enabled || jobsQuery.isLoading) return
    const sig = allStyleJobs
      .slice(0, 20)
      .map((j) => {
        const doneItems = j.items
          .filter((it) => it.state === 'succeeded' || it.state === 'failed')
          .map((it) => `${it.key}:${it.state}:${it.versionId ?? 'ok'}`)
          .join(',')
        return `${j.id}:${j.state}:${j.finishedAt ?? ''}:${doneItems}`
      })
      .join('|')

    if (lastInvalidationSigRef.current === null) {
      lastInvalidationSigRef.current = sig
      return
    }
    if (sig !== lastInvalidationSigRef.current) {
      lastInvalidationSigRef.current = sig
      void queryClient.invalidateQueries({ queryKey: trpc.styles.list.queryKey() })
      if (styleId) {
        void queryClient.invalidateQueries({ queryKey: trpc.styles.get.queryKey() })
      }
    }
  }, [allStyleJobs, styleId, enabled, jobsQuery.isLoading, queryClient])

  const extractJob = useMemo(
    () => styleActiveJobs.find((j) => j.kind === 'style.extract') ?? null,
    [styleActiveJobs]
  )

  const refineJob = useMemo(
    () => styleActiveJobs.find((j) => j.kind === 'style.refine') ?? null,
    [styleActiveJobs]
  )

  const benchmarkJob = useMemo(
    () => styleActiveJobs.find((j) => j.kind === 'style.benchmark') ?? null,
    [styleActiveJobs]
  )

  const slotJobStates = useMemo(() => {
    const out: Partial<Record<StyleBenchmarkSlot, BenchmarkSlotJobStatus>> = {}
    // Show live running states first, and surface recent failures on the latest benchmark job
    const latestBenchmark =
      benchmarkJob ?? styleJobs.find((j) => j.kind === 'style.benchmark') ?? null
    if (!latestBenchmark) return out
    for (const item of latestBenchmark.items) {
      if (!isBenchmarkSlotKey(item.key)) continue
      if (latestBenchmark.state === 'running' || item.state === 'failed') {
        out[item.key] = {
          state: item.state,
          error: item.error,
          progressMessage: item.progressMessage,
        }
      }
    }
    return out
  }, [benchmarkJob, styleJobs])

  const cancelJob = useCallback(async (jobId: string) => {
    await trpcClient.jobs.cancel.mutate({ scope: STYLES_SCOPE, jobId })
  }, [])

  return {
    allStyleJobs,
    activeJobs,
    runningJobsByStyleId,
    extractJob,
    refineJob,
    benchmarkJob,
    slotJobStates,
    cancelJob,
  }
}
