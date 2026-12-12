/**
 * Unified job projection hook replacing all 7 workshop-specific `use*Jobs.ts` hooks.
 *
 * Reads the SSE-driven `trpc.jobs.list` React Query cache without triggering duplicate
 * `invalidateQueries` storms (all item-level and terminal invalidation lives exclusively
 * in `src/app/useJobStream.ts`).
 */

import { useCallback, useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  isLockConflict,
  type JobItemState,
  type JobRecord,
  type JobScope,
} from '@shared/jobs'
import { DIRECTIONS_8, type Direction8 } from '@shared/types'
import { trpcClient, useTRPC } from '@/app/trpc'

export type AssetJobWorkshop =
  | 'character'
  | 'motion'
  | 'scene'
  | 'prop'
  | 'ui'
  | 'style'
  | 'modular'
  | 'bundle'

export interface RunningJobBadge {
  count: number
  label: string
}

export interface DirectionJobInfo {
  state: JobItemState
  error?: string
}

export interface UseAssetJobsOptions {
  scope: JobScope | null
  workshop: AssetJobWorkshop
  /** Active asset ID for scoping `assetJobs` / `assetActiveJobs` / `findActive`. */
  assetId?: string | null
  /** Optional custom asset-key extractor for `runningJobsByAssetId`. */
  extractAssetKey?: (job: JobRecord) => string | null
}

export interface UseAssetJobsResult {
  allJobs: JobRecord[]
  workshopJobs: JobRecord[]
  activeJobs: JobRecord[]
  workshopActiveJobs: JobRecord[]
  assetJobs: JobRecord[]
  assetActiveJobs: JobRecord[]
  runningJobsByAssetId: Record<string, RunningJobBadge>
  findActive: (
    kinds: string | readonly string[],
    predicate?: (job: JobRecord) => boolean
  ) => JobRecord | null
  findLatestIssue: (
    kinds: string | readonly string[],
    source?: readonly JobRecord[]
  ) => JobRecord | null
  findByLock: (lockPath: string) => JobRecord | null
  cancelJob: (jobId: string) => Promise<void>
  retryJob: (jobId: string) => Promise<JobRecord | null>
}

const INPUT_ID_KEYS: Record<AssetJobWorkshop, readonly string[]> = {
  character: ['characterId', 'id'],
  motion: ['characterId', 'id'],
  scene: ['sceneId', 'id'],
  prop: ['propId', 'id'],
  ui: ['uiId', 'id'],
  style: ['stylePackId', 'id'],
  modular: ['bodyId', 'partId', 'compositeId', 'baseBodyId'],
  bundle: [],
}

function isSameWorkshopFamily(
  jobTargetWs: string | undefined,
  workshop: AssetJobWorkshop
): boolean {
  if (!jobTargetWs) return false
  if (jobTargetWs === workshop) return true
  if (
    (workshop === 'character' || workshop === 'motion') &&
    (jobTargetWs === 'character' || jobTargetWs === 'motion')
  ) {
    return true
  }
  return false
}

export function extractJobAssetKey(job: JobRecord, workshop: AssetJobWorkshop): string | null {
  if (workshop === 'bundle') {
    const input = job.input as { ref?: { kind?: string; id?: string; slot?: string } } | undefined
    if (input?.ref?.kind && input.ref.id) {
      return input.ref.slot
        ? `${input.ref.kind}:${input.ref.id}:${input.ref.slot}`
        : `${input.ref.kind}:${input.ref.id}`
    }
    return null
  }
  if (isSameWorkshopFamily(job.target?.workshop, workshop) && job.target?.assetId) {
    return job.target.assetId
  }
  const input = job.input as Record<string, unknown> | undefined
  if (!input) return null
  for (const key of INPUT_ID_KEYS[workshop]) {
    const val = input[key]
    if (typeof val === 'string' && val.trim()) return val.trim()
  }
  return null
}

const DIRECTION_SET = new Set<string>(DIRECTIONS_8)

export function collectDirectionJobStates(
  jobs: readonly JobRecord[]
): Partial<Record<Direction8, DirectionJobInfo>> {
  const out: Partial<Record<Direction8, DirectionJobInfo>> = {}
  for (const job of jobs) {
    for (const item of job.items) {
      if (DIRECTION_SET.has(item.key)) {
        out[item.key as Direction8] = { state: item.state, error: item.error }
      }
    }
  }
  return out
}

function isRunningJob(job: JobRecord): boolean {
  return job.state === 'running'
}

function matchesKinds(job: JobRecord, kinds: string | readonly string[]): boolean {
  return typeof kinds === 'string' ? job.kind === kinds : kinds.includes(job.kind)
}

export function useAssetJobs({
  scope,
  workshop,
  assetId,
  extractAssetKey,
}: UseAssetJobsOptions): UseAssetJobsResult {
  const trpcApi = useTRPC()
  const stableScopeKey = scope ? (scope.kind === 'styles' ? 'styles' : `game:${scope.gameId}`) : null
  const stableScope = useMemo<JobScope | null>(() => {
    if (!scope) return null
    return scope.kind === 'styles'
      ? { kind: 'styles' }
      : { kind: 'game', gameId: scope.gameId }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stableScopeKey])

  const jobsQuery = useQuery({
    ...trpcApi.jobs.list.queryOptions({
      scope: stableScope ?? { kind: 'styles' },
    }),
    enabled: stableScope !== null,
    staleTime: Infinity,
  })

  const allJobs = useMemo<JobRecord[]>(
    () => (stableScope ? ((jobsQuery.data ?? []) as JobRecord[]) : []),
    [stableScope, jobsQuery.data]
  )

  const workshopJobs = useMemo<JobRecord[]>(
    () =>
      allJobs.filter(
        (j) =>
          j.kind.startsWith(`${workshop === 'motion' ? 'character' : workshop}.`) ||
          isSameWorkshopFamily(j.target?.workshop, workshop)
      ),
    [allJobs, workshop]
  )

  const activeJobs = useMemo<JobRecord[]>(() => allJobs.filter(isRunningJob), [allJobs])

  const workshopActiveJobs = useMemo<JobRecord[]>(
    () => workshopJobs.filter(isRunningJob),
    [workshopJobs]
  )

  const keyExtractor = useCallback(
    (job: JobRecord) => (extractAssetKey ? extractAssetKey(job) : extractJobAssetKey(job, workshop)),
    [extractAssetKey, workshop]
  )

  const runningJobsByAssetId = useMemo(() => {
    const out: Record<string, RunningJobBadge> = {}
    for (const job of workshopActiveJobs) {
      const key = keyExtractor(job)
      if (!key) continue
      const existing = out[key]
      if (!existing) {
        out[key] = { count: 1, label: job.title }
      } else {
        existing.count += 1
      }
    }
    return out
  }, [workshopActiveJobs, keyExtractor])

  const assetJobs = useMemo<JobRecord[]>(() => {
    if (assetId === undefined) return workshopJobs
    if (!assetId) return []
    return workshopJobs.filter((j) => keyExtractor(j) === assetId)
  }, [workshopJobs, assetId, keyExtractor])

  const assetActiveJobs = useMemo<JobRecord[]>(
    () => assetJobs.filter(isRunningJob),
    [assetJobs]
  )

  const findActive = useCallback(
    (
      kinds: string | readonly string[],
      predicate?: (job: JobRecord) => boolean
    ): JobRecord | null =>
      assetActiveJobs.find((j) => matchesKinds(j, kinds) && (!predicate || predicate(j))) ?? null,
    [assetActiveJobs]
  )

  const findLatestIssue = useCallback(
    (
      kinds: string | readonly string[],
      source: readonly JobRecord[] = assetJobs
    ): JobRecord | null => {
      const running = source.find((j) => isRunningJob(j) && matchesKinds(j, kinds))
      if (running) return running
      const latest = source.find((j) => matchesKinds(j, kinds)) ?? null
      if (
        latest &&
        (latest.state === 'partial' || latest.state === 'failed' || latest.state === 'interrupted')
      ) {
        return latest
      }
      return null
    },
    [assetJobs]
  )

  const findByLock = useCallback(
    (lockPath: string): JobRecord | null =>
      activeJobs.find((j) => j.locks.some((l) => isLockConflict(l, lockPath))) ?? null,
    [activeJobs]
  )

  const cancelJob = useCallback(
    async (jobId: string) => {
      if (!stableScope) return
      await trpcClient.jobs.cancel.mutate({ scope: stableScope, jobId })
    },
    [stableScope]
  )

  const retryJob = useCallback(
    async (jobId: string): Promise<JobRecord | null> => {
      if (!stableScope) return null
      const retried = await trpcClient.jobs.retry.mutate({ scope: stableScope, jobId })
      return retried as JobRecord
    },
    [stableScope]
  )

  return {
    allJobs,
    workshopJobs,
    activeJobs,
    workshopActiveJobs,
    assetJobs,
    assetActiveJobs,
    runningJobsByAssetId,
    findActive,
    findLatestIssue,
    findByLock,
    cancelJob,
    retryJob,
  }
}
