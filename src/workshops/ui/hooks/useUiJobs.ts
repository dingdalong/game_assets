import { useCallback, useEffect, useMemo, useRef } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { JobRecord, JobScope } from '@shared/jobs'
import { trpc, trpcClient, useTRPC } from '@/app/trpc'

export interface UseUiJobsResult {
  allGameJobs: JobRecord[]
  uiJobs: JobRecord[]
  activeJobs: JobRecord[]
  runningJobsByUiId: Record<string, { count: number; label: string }>
  generateJob: JobRecord | null
  auditJob: JobRecord | null
  cancelJob: (jobId: string) => Promise<void>
  retryJob: (jobId: string) => Promise<JobRecord | null>
}

function isRunning(job: JobRecord): boolean {
  return job.state === 'running'
}

function extractJobUiId(job: JobRecord): string | null {
  if (job.target?.workshop === 'ui' && job.target.assetId) {
    return job.target.assetId
  }
  const input = job.input as Record<string, unknown> | undefined
  for (const key of ['uiId', 'id']) {
    const val = input?.[key]
    if (typeof val === 'string' && val.trim()) return val.trim()
  }
  return null
}

/**
 * Projects game-scoped SSE `jobs.list` into UI Workshop running slots,
 * per-asset `AssetList` indicators, and real-time React Query cache invalidation.
 */
export function useUiJobs(
  gameId: string | null,
  activeUiId: string | null,
  demoMode: boolean
): UseUiJobsResult {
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

  const uiJobs = useMemo<JobRecord[]>(
    () =>
      allGameJobs.filter((j) => j.kind.startsWith('ui.') || j.target?.workshop === 'ui'),
    [allGameJobs]
  )

  const activeJobs = useMemo<JobRecord[]>(
    () => allGameJobs.filter(isRunning),
    [allGameJobs]
  )

  const uiActiveJobs = useMemo<JobRecord[]>(
    () => uiJobs.filter(isRunning),
    [uiJobs]
  )

  const runningJobsByUiId = useMemo(() => {
    const out: Record<string, { count: number; label: string }> = {}
    for (const job of uiActiveJobs) {
      const uid = extractJobUiId(job)
      if (!uid) continue
      const existing = out[uid]
      if (!existing) {
        out[uid] = { count: 1, label: job.title }
      } else {
        existing.count += 1
      }
    }
    return out
  }, [uiActiveJobs])

  const currentUiActiveJobs = useMemo<JobRecord[]>(() => {
    if (!activeUiId) return []
    return uiActiveJobs.filter((j) => extractJobUiId(j) === activeUiId)
  }, [uiActiveJobs, activeUiId])

  // Real-time cache refresh whenever UI job items or terminal states settle
  const lastSigRef = useRef<string | null>(null)
  useEffect(() => {
    lastSigRef.current = null
  }, [gameId, activeUiId, demoMode])

  useEffect(() => {
    if (!gameId || demoMode || jobsQuery.isLoading) return
    const sig = uiJobs
      .slice(0, 24)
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
        queryKey: trpc.ui.list.queryKey({ gameId }),
      })
      if (activeUiId) {
        void queryClient.invalidateQueries({
          queryKey: trpc.ui.get.queryKey({ gameId, id: activeUiId }),
        })
      } else {
        void queryClient.invalidateQueries({
          queryKey: trpc.ui.get.queryKey(),
        })
      }
    }
  }, [uiJobs, gameId, activeUiId, demoMode, jobsQuery.isLoading, queryClient])

  const generateJob = useMemo(
    () => currentUiActiveJobs.find((j) => j.kind === 'ui.generate') ?? null,
    [currentUiActiveJobs]
  )

  const auditJob = useMemo(
    () => currentUiActiveJobs.find((j) => j.kind === 'ui.audit') ?? null,
    [currentUiActiveJobs]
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
    uiJobs,
    activeJobs,
    runningJobsByUiId,
    generateJob,
    auditJob,
    cancelJob,
    retryJob,
  }
}
