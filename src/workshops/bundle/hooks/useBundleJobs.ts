import { useCallback, useEffect, useMemo, useRef } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { JobRecord, JobScope } from '@shared/jobs'
import { trpc, trpcClient, useTRPC } from '@/app/trpc'

export interface UseBundleJobsResult {
  allGameJobs: JobRecord[]
  bundleJobs: JobRecord[]
  activeJobs: JobRecord[]
  auditJob: JobRecord | null
  upscalingKeys: Set<string>
  runningJobsByAssetKey: Record<string, { count: number; label: string }>
  cancelJob: (jobId: string) => Promise<void>
  retryJob: (jobId: string) => Promise<JobRecord | null>
}

function isRunning(job: JobRecord): boolean {
  return job.state === 'running'
}

function extractUpscaleAssetKey(job: JobRecord): string | null {
  const input = job.input as { ref?: { kind?: string; id?: string; slot?: string } } | undefined
  if (input?.ref?.kind && input.ref.id) {
    return input.ref.slot
      ? `${input.ref.kind}:${input.ref.id}:${input.ref.slot}`
      : `${input.ref.kind}:${input.ref.id}`
  }
  return null
}

/**
 * Projects game-scoped SSE `jobs.list` into Bundle Workshop running jobs
 * (`bundle.audit`, `bundle.upscale`), per-asset AssetList indicators, and real-time cache invalidation.
 */
export function useBundleJobs(gameId: string | null, demoMode: boolean): UseBundleJobsResult {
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

  const bundleJobs = useMemo<JobRecord[]>(
    () =>
      allGameJobs.filter((j) => j.kind.startsWith('bundle.') || j.target?.workshop === 'bundle'),
    [allGameJobs]
  )

  const activeJobs = useMemo<JobRecord[]>(() => allGameJobs.filter(isRunning), [allGameJobs])

  const bundleActiveJobs = useMemo<JobRecord[]>(
    () => bundleJobs.filter(isRunning),
    [bundleJobs]
  )

  const auditJob = useMemo(
    () => bundleActiveJobs.find((j) => j.kind === 'bundle.audit') ?? null,
    [bundleActiveJobs]
  )

  const { upscalingKeys, runningJobsByAssetKey } = useMemo(() => {
    const keys = new Set<string>()
    const byKey: Record<string, { count: number; label: string }> = {}
    for (const job of bundleActiveJobs) {
      if (job.kind !== 'bundle.upscale') continue
      const key = extractUpscaleAssetKey(job)
      if (!key) continue
      keys.add(key)
      const existing = byKey[key]
      if (!existing) {
        byKey[key] = { count: 1, label: job.title }
      } else {
        existing.count += 1
      }
    }
    return { upscalingKeys: keys, runningJobsByAssetKey: byKey }
  }, [bundleActiveJobs])

  // Real-time cache refresh whenever bundle jobs settle
  const lastSigRef = useRef<string | null>(null)
  useEffect(() => {
    lastSigRef.current = null
  }, [gameId, demoMode])

  useEffect(() => {
    if (!gameId || demoMode || jobsQuery.isLoading) return
    const sig = bundleJobs
      .slice(0, 24)
      .map((j) => `${j.id}:${j.state}:${j.finishedAt ?? ''}`)
      .join('|')

    if (lastSigRef.current === null) {
      lastSigRef.current = sig
      return
    }
    if (sig !== lastSigRef.current) {
      lastSigRef.current = sig
      void queryClient.invalidateQueries({
        queryKey: trpc.bundle.manifest.queryKey({ gameId }),
      })
      void queryClient.invalidateQueries({
        queryKey: trpc.games.get.queryKey({ id: gameId }),
      })
      void queryClient.invalidateQueries({
        queryKey: trpc.character.list.queryKey({ gameId }),
      })
      void queryClient.invalidateQueries({
        queryKey: trpc.character.get.queryKey(),
      })
      void queryClient.invalidateQueries({
        queryKey: trpc.modular.overview.queryKey({ gameId }),
      })
      void queryClient.invalidateQueries({
        queryKey: trpc.scene.list.queryKey({ gameId }),
      })
      void queryClient.invalidateQueries({
        queryKey: trpc.scene.get.queryKey(),
      })
      void queryClient.invalidateQueries({
        queryKey: trpc.prop.list.queryKey({ gameId }),
      })
      void queryClient.invalidateQueries({
        queryKey: trpc.ui.list.queryKey({ gameId }),
      })
    }
  }, [bundleJobs, gameId, demoMode, jobsQuery.isLoading, queryClient])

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
    bundleJobs,
    activeJobs,
    auditJob,
    upscalingKeys,
    runningJobsByAssetKey,
    cancelJob,
    retryJob,
  }
}
