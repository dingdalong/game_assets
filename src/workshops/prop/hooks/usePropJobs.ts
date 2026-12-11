import { useCallback, useEffect, useMemo, useRef } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { JobRecord, JobScope } from '@shared/jobs'
import { trpc, trpcClient, useTRPC } from '@/app/trpc'

export interface UsePropJobsResult {
  allGameJobs: JobRecord[]
  propJobs: JobRecord[]
  activeJobs: JobRecord[]
  runningJobsByPropId: Record<string, { count: number; label: string }>
  generateJob: JobRecord | null
  variantJob: JobRecord | null
  auditJob: JobRecord | null
  cancelJob: (jobId: string) => Promise<void>
  retryJob: (jobId: string) => Promise<JobRecord | null>
}

function isRunning(job: JobRecord): boolean {
  return job.state === 'running'
}

function extractJobPropId(job: JobRecord): string | null {
  if (job.target?.workshop === 'prop' && job.target.assetId) {
    return job.target.assetId
  }
  const input = job.input as Record<string, unknown> | undefined
  for (const key of ['propId', 'id']) {
    const val = input?.[key]
    if (typeof val === 'string' && val.trim()) return val.trim()
  }
  return null
}

/**
 * Projects game-scoped SSE `jobs.list` into Prop & Icon Workshop running slots
 * (`prop.generate`, `prop.variant`, `prop.audit`), per-prop `AssetList` indicators,
 * and immediate React Query invalidation whenever any prop item or job settles.
 */
export function usePropJobs(
  gameId: string | null,
  activePropId: string | null,
  demoMode: boolean
): UsePropJobsResult {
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

  const propJobs = useMemo<JobRecord[]>(
    () =>
      allGameJobs.filter(
        (j) => j.kind.startsWith('prop.') || j.target?.workshop === 'prop'
      ),
    [allGameJobs]
  )

  const activeJobs = useMemo<JobRecord[]>(
    () => allGameJobs.filter(isRunning),
    [allGameJobs]
  )

  const propActiveJobs = useMemo<JobRecord[]>(
    () => propJobs.filter(isRunning),
    [propJobs]
  )

  const runningJobsByPropId = useMemo(() => {
    const out: Record<string, { count: number; label: string }> = {}
    for (const job of propActiveJobs) {
      const pid = extractJobPropId(job)
      if (!pid) continue
      const existing = out[pid]
      if (!existing) {
        out[pid] = { count: 1, label: job.title }
      } else {
        existing.count += 1
      }
    }
    return out
  }, [propActiveJobs])

  const currentPropActiveJobs = useMemo<JobRecord[]>(() => {
    if (!activePropId) return []
    return propActiveJobs.filter((j) => extractJobPropId(j) === activePropId)
  }, [propActiveJobs, activePropId])

  // Real-time cache refresh whenever prop items or jobs settle
  const lastSigRef = useRef<string | null>(null)
  useEffect(() => {
    lastSigRef.current = null
  }, [gameId, activePropId, demoMode])

  useEffect(() => {
    if (!gameId || demoMode || jobsQuery.isLoading) return
    const sig = propJobs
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
        queryKey: trpc.prop.list.queryKey({ gameId }),
      })
      if (activePropId) {
        void queryClient.invalidateQueries({
          queryKey: trpc.prop.get.queryKey({ gameId, id: activePropId }),
        })
      } else {
        void queryClient.invalidateQueries({
          queryKey: trpc.prop.get.queryKey(),
        })
      }
    }
  }, [propJobs, gameId, activePropId, demoMode, jobsQuery.isLoading, queryClient])

  const generateJob = useMemo(
    () => currentPropActiveJobs.find((j) => j.kind === 'prop.generate') ?? null,
    [currentPropActiveJobs]
  )
  const variantJob = useMemo(
    () => currentPropActiveJobs.find((j) => j.kind === 'prop.variant') ?? null,
    [currentPropActiveJobs]
  )
  const auditJob = useMemo(
    () => currentPropActiveJobs.find((j) => j.kind === 'prop.audit') ?? null,
    [currentPropActiveJobs]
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
    propJobs,
    activeJobs,
    runningJobsByPropId,
    generateJob,
    variantJob,
    auditJob,
    cancelJob,
    retryJob,
  }
}
