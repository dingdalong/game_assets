import { useCallback, useEffect, useMemo, useRef } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { JobRecord, JobScope } from '@shared/jobs'
import { trpc, trpcClient, useTRPC } from '@/app/trpc'

export interface UseModularJobsResult {
  allGameJobs: JobRecord[]
  modularJobs: JobRecord[]
  activeJobs: JobRecord[]
  runningJobsByAssetId: Record<string, { count: number; label: string }>
  bodyJob: JobRecord | null
  partJob: JobRecord | null
  extractJob: JobRecord | null
  /** Latest running OR partial/failed extractParts job for retry banner */
  latestExtractJob: JobRecord | null
  composeJob: JobRecord | null
  cancelJob: (jobId: string) => Promise<void>
  retryJob: (jobId: string) => Promise<JobRecord | null>
}

function isRunning(job: JobRecord): boolean {
  return job.state === 'running'
}

function getJobAssetId(job: JobRecord): string | null {
  if (job.target?.workshop === 'modular' && job.target.assetId) {
    return job.target.assetId
  }
  const input = job.input as Record<string, unknown> | undefined
  for (const key of ['bodyId', 'partId', 'compositeId', 'baseBodyId']) {
    const val = input?.[key]
    if (typeof val === 'string' && val.trim()) return val.trim()
  }
  return null
}

/**
 * Projects game-scoped SSE `jobs.list` into Modular Workshop active job slots,
 * partial-failure extract banner state, AssetList running indicators, and real-time
 * React Query invalidation whenever any modular item or job completes.
 */
export function useModularJobs(
  gameId: string | null,
  demoMode: boolean
): UseModularJobsResult {
  const trpcApi = useTRPC()
  const queryClient = useQueryClient()

  const scope = useMemo<JobScope | null>(
    () => (!demoMode && gameId ? { kind: 'game', gameId } : null),
    [demoMode, gameId]
  )

  const jobsQuery = useQuery({
    ...trpcApi.jobs.list.queryOptions({
      scope: scope ?? { kind: 'styles' },
    }),
    enabled: scope !== null,
    staleTime: Infinity,
  })

  const allGameJobs = useMemo<JobRecord[]>(
    () => (scope ? ((jobsQuery.data ?? []) as JobRecord[]) : []),
    [scope, jobsQuery.data]
  )

  const modularJobs = useMemo<JobRecord[]>(
    () =>
      allGameJobs.filter(
        (j) => j.kind.startsWith('modular.') || j.target?.workshop === 'modular'
      ),
    [allGameJobs]
  )

  const activeJobs = useMemo<JobRecord[]>(
    () => allGameJobs.filter(isRunning),
    [allGameJobs]
  )

  const modularActiveJobs = useMemo<JobRecord[]>(
    () => modularJobs.filter(isRunning),
    [modularJobs]
  )

  const runningJobsByAssetId = useMemo(() => {
    const out: Record<string, { count: number; label: string }> = {}
    for (const job of modularActiveJobs) {
      const aid = getJobAssetId(job)
      if (!aid) continue
      const existing = out[aid]
      if (!existing) {
        out[aid] = { count: 1, label: job.title }
      } else {
        existing.count += 1
      }
    }
    return out
  }, [modularActiveJobs])

  // Real-time cache refresh as individual items (e.g. extractParts slots) or jobs finish
  const lastSigRef = useRef<string | null>(null)
  useEffect(() => {
    lastSigRef.current = null
  }, [gameId, demoMode])

  useEffect(() => {
    if (!gameId || demoMode || jobsQuery.isLoading) return
    const sig = modularJobs
      .slice(0, 20)
      .map((j) => {
        const doneItems = j.items
          .filter((it) => it.state === 'succeeded')
          .map((it) => `${it.key}:${it.versionId ?? 'ok'}`)
          .join(',')
        return `${j.id}:${j.state}:${j.finishedAt ?? ''}:${doneItems}`
      })
      .join('|')

    if (lastSigRef.current === null) {
      lastSigRef.current = sig
      return
    }
    if (sig !== lastSigRef.current) {
      lastSigRef.current = sig
      void queryClient.invalidateQueries({
        queryKey: trpc.modular.overview.queryKey({ gameId }),
      })
      void queryClient.invalidateQueries({
        queryKey: trpc.modular.list.queryKey({ gameId }),
      })
      void queryClient.invalidateQueries({
        queryKey: trpc.modular.get.queryKey(),
      })
    }
  }, [modularJobs, gameId, demoMode, jobsQuery.isLoading, queryClient])

  const bodyJob = useMemo(
    () => modularActiveJobs.find((j) => j.kind === 'modular.body') ?? null,
    [modularActiveJobs]
  )
  const partJob = useMemo(
    () => modularActiveJobs.find((j) => j.kind === 'modular.part') ?? null,
    [modularActiveJobs]
  )
  const extractJob = useMemo(
    () => modularActiveJobs.find((j) => j.kind === 'modular.extractParts') ?? null,
    [modularActiveJobs]
  )
  const latestExtractJob = useMemo(() => {
    if (extractJob) return extractJob
    const latest = modularJobs.find((j) => j.kind === 'modular.extractParts') ?? null
    if (!latest) return null
    if (
      latest.state === 'partial' ||
      latest.state === 'failed' ||
      latest.state === 'interrupted'
    ) {
      return latest
    }
    return null
  }, [extractJob, modularJobs])

  const composeJob = useMemo(
    () => modularActiveJobs.find((j) => j.kind === 'modular.compose') ?? null,
    [modularActiveJobs]
  )

  const cancelJob = useCallback(
    async (jobId: string) => {
      if (!scope) return
      await trpcClient.jobs.cancel.mutate({ scope, jobId })
    },
    [scope]
  )

  const retryJob = useCallback(
    async (jobId: string): Promise<JobRecord | null> => {
      if (!scope) return null
      const retried = await trpcClient.jobs.retry.mutate({ scope, jobId })
      return retried as JobRecord
    },
    [scope]
  )

  return {
    allGameJobs,
    modularJobs,
    activeJobs,
    runningJobsByAssetId,
    bodyJob,
    partJob,
    extractJob,
    latestExtractJob,
    composeJob,
    cancelJob,
    retryJob,
  }
}
