import { useCallback, useEffect, useMemo, useRef } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { JobRecord, JobScope } from '@shared/jobs'
import { trpc, trpcClient, useTRPC } from '@/app/trpc'

export interface UseSceneJobsResult {
  allGameJobs: JobRecord[]
  sceneJobs: JobRecord[]
  activeJobs: JobRecord[]
  runningJobsBySceneId: Record<string, { count: number; label: string }>
  masterJob: JobRecord | null
  tileJob: JobRecord | null
  fixSeamJob: JobRecord | null
  autotileJob: JobRecord | null
  decomposeJob: JobRecord | null
  latestDecomposeJob: JobRecord | null
  resplitJobByLayerId: Record<string, JobRecord>
  relightJob: JobRecord | null
  latestRelightJob: JobRecord | null
  extractJob: JobRecord | null
  cancelJob: (jobId: string) => Promise<void>
  retryJob: (jobId: string) => Promise<JobRecord | null>
}

function isRunning(job: JobRecord): boolean {
  return job.state === 'running'
}

function extractJobSceneId(job: JobRecord): string | null {
  if (job.target?.workshop === 'scene' && job.target.assetId) {
    return job.target.assetId
  }
  const input = job.input as Record<string, unknown> | undefined
  for (const key of ['sceneId', 'id']) {
    const val = input?.[key]
    if (typeof val === 'string' && val.trim()) return val.trim()
  }
  return null
}

function extractJobLayerId(job: JobRecord): string | null {
  const input = job.input as Record<string, unknown> | undefined
  const lid = input?.layerId
  return typeof lid === 'string' && lid.trim() ? lid.trim() : null
}

/**
 * Projects game-scoped SSE `jobs.list` into Scene Workshop running & recent job slots,
 * per-scene `AssetList` indicators, per-layer resplit slots, partial relight/decompose retry banners,
 * and immediate React Query invalidation whenever any item or job completes.
 */
export function useSceneJobs(
  gameId: string | null,
  activeSceneId: string | null,
  demoMode: boolean
): UseSceneJobsResult {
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

  const sceneJobs = useMemo<JobRecord[]>(
    () =>
      allGameJobs.filter(
        (j) => j.kind.startsWith('scene.') || j.target?.workshop === 'scene'
      ),
    [allGameJobs]
  )

  const activeJobs = useMemo<JobRecord[]>(
    () => allGameJobs.filter(isRunning),
    [allGameJobs]
  )

  const sceneActiveJobs = useMemo<JobRecord[]>(
    () => sceneJobs.filter(isRunning),
    [sceneJobs]
  )

  const runningJobsBySceneId = useMemo(() => {
    const out: Record<string, { count: number; label: string }> = {}
    for (const job of sceneActiveJobs) {
      const sid = extractJobSceneId(job)
      if (!sid) continue
      const existing = out[sid]
      if (!existing) {
        out[sid] = { count: 1, label: job.title }
      } else {
        existing.count += 1
      }
    }
    return out
  }, [sceneActiveJobs])

  const currentSceneJobs = useMemo<JobRecord[]>(() => {
    if (!activeSceneId) return []
    return sceneJobs.filter((j) => extractJobSceneId(j) === activeSceneId)
  }, [sceneJobs, activeSceneId])

  const currentSceneActiveJobs = useMemo<JobRecord[]>(
    () => currentSceneJobs.filter(isRunning),
    [currentSceneJobs]
  )

  // Real-time cache refresh whenever individual items (e.g. relight layers / decompose stages) or jobs settle
  const lastSigRef = useRef<string | null>(null)
  useEffect(() => {
    lastSigRef.current = null
  }, [gameId, activeSceneId, demoMode])

  useEffect(() => {
    if (!gameId || demoMode || jobsQuery.isLoading) return
    const sig = sceneJobs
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
        queryKey: trpc.scene.list.queryKey({ gameId }),
      })
      if (activeSceneId) {
        void queryClient.invalidateQueries({
          queryKey: trpc.scene.get.queryKey({ gameId, id: activeSceneId }),
        })
      } else {
        void queryClient.invalidateQueries({
          queryKey: trpc.scene.get.queryKey(),
        })
      }
    }
  }, [sceneJobs, gameId, activeSceneId, demoMode, jobsQuery.isLoading, queryClient])

  const masterJob = useMemo(
    () => currentSceneActiveJobs.find((j) => j.kind === 'scene.master') ?? null,
    [currentSceneActiveJobs]
  )
  const tileJob = useMemo(
    () => currentSceneActiveJobs.find((j) => j.kind === 'scene.tile') ?? null,
    [currentSceneActiveJobs]
  )
  const fixSeamJob = useMemo(
    () => currentSceneActiveJobs.find((j) => j.kind === 'scene.fixSeam') ?? null,
    [currentSceneActiveJobs]
  )
  const autotileJob = useMemo(
    () => currentSceneActiveJobs.find((j) => j.kind === 'scene.autotile') ?? null,
    [currentSceneActiveJobs]
  )
  const decomposeJob = useMemo(
    () => currentSceneActiveJobs.find((j) => j.kind === 'scene.decomposeLayers') ?? null,
    [currentSceneActiveJobs]
  )
  const latestDecomposeJob = useMemo(() => {
    if (decomposeJob) return decomposeJob
    const latest = currentSceneJobs.find((j) => j.kind === 'scene.decomposeLayers') ?? null
    if (!latest) return null
    if (
      latest.state === 'partial' ||
      latest.state === 'failed' ||
      latest.state === 'interrupted'
    ) {
      return latest
    }
    return null
  }, [decomposeJob, currentSceneJobs])

  const resplitJobByLayerId = useMemo(() => {
    const out: Record<string, JobRecord> = {}
    for (const j of currentSceneActiveJobs) {
      if (j.kind !== 'scene.resplitLayer') continue
      const lid = extractJobLayerId(j)
      if (lid) out[lid] = j
    }
    return out
  }, [currentSceneActiveJobs])

  const relightJob = useMemo(
    () => currentSceneActiveJobs.find((j) => j.kind === 'scene.relight') ?? null,
    [currentSceneActiveJobs]
  )
  const latestRelightJob = useMemo(() => {
    if (relightJob) return relightJob
    const latest = currentSceneJobs.find((j) => j.kind === 'scene.relight') ?? null
    if (!latest) return null
    if (
      latest.state === 'partial' ||
      latest.state === 'failed' ||
      latest.state === 'interrupted'
    ) {
      return latest
    }
    return null
  }, [relightJob, currentSceneJobs])

  const extractJob = useMemo(
    () => currentSceneActiveJobs.find((j) => j.kind === 'scene.extractObjects') ?? null,
    [currentSceneActiveJobs]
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
    sceneJobs,
    activeJobs,
    runningJobsBySceneId,
    masterJob,
    tileJob,
    fixSeamJob,
    autotileJob,
    decomposeJob,
    latestDecomposeJob,
    resplitJobByLayerId,
    relightJob,
    latestRelightJob,
    extractJob,
    cancelJob,
    retryJob,
  }
}
