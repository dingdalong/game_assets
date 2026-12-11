import { useCallback, useEffect, useMemo, useRef } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { DIRECTIONS_8, type ActionType, type Direction8 } from '@shared/types'
import type { JobItemState, JobRecord, JobScope } from '@shared/jobs'
import { trpc, trpcClient, useTRPC } from '@/app/trpc'

export interface CharacterDirJobInfo {
  state: JobItemState
  error?: string
}

export interface UseCharacterJobsResult {
  allGameJobs: JobRecord[]
  activeJobs: JobRecord[]
  runningJobsByCharId: Record<string, { count: number; label: string }>
  masterJob: JobRecord | null
  bibleJob: JobRecord | null
  auditJob: JobRecord | null
  anchorsJob: JobRecord | null
  actionJob: JobRecord | null
  calibrateJob: JobRecord | null
  qaJob: JobRecord | null
  variantJob: JobRecord | null
  anchorDirJobStates: Partial<Record<Direction8, CharacterDirJobInfo>>
  actionDirJobStates: Partial<Record<Direction8, CharacterDirJobInfo>>
  cancelJob: (jobId: string) => Promise<void>
}

const DIRECTION_SET = new Set<string>(DIRECTIONS_8)

function isDirectionKey(key: string): key is Direction8 {
  return DIRECTION_SET.has(key)
}

function getJobCharacterId(job: JobRecord): string | null {
  if (job.target?.workshop === 'character' && job.target.assetId) {
    return job.target.assetId
  }
  const input = job.input as Record<string, unknown> | undefined
  if (typeof input?.characterId === 'string' && input.characterId) {
    return input.characterId
  }
  return null
}

function isRunningJob(job: JobRecord): boolean {
  return job.state === 'running'
}

/**
 * Projects game-scoped SSE `jobs.list` into Character Workshop job slots, per-direction item
 * badges, AssetList running indicators, and live React Query invalidation as each item or job finishes.
 */
export function useCharacterJobs(
  gameId: string | null,
  characterId: string | null,
  activeAction: ActionType,
  demoMode: boolean
): UseCharacterJobsResult {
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

  const activeJobs = useMemo<JobRecord[]>(
    () => allGameJobs.filter(isRunningJob),
    [allGameJobs]
  )

  const runningJobsByCharId = useMemo(() => {
    const out: Record<string, { count: number; label: string }> = {}
    for (const job of activeJobs) {
      const cid = getJobCharacterId(job)
      if (!cid) continue
      const existing = out[cid]
      if (!existing) {
        out[cid] = { count: 1, label: job.title }
      } else {
        existing.count += 1
      }
    }
    return out
  }, [activeJobs])

  const charJobs = useMemo<JobRecord[]>(() => {
    if (!characterId) return []
    return allGameJobs.filter((j) => getJobCharacterId(j) === characterId)
  }, [allGameJobs, characterId])

  const charActiveJobs = useMemo<JobRecord[]>(
    () => charJobs.filter(isRunningJob),
    [charJobs]
  )

  // Track job state + succeeded item signatures so each finished direction immediately refreshes CharacterView
  const lastInvalidationSigRef = useRef<string | null>(null)

  useEffect(() => {
    lastInvalidationSigRef.current = null
  }, [gameId, characterId, demoMode])

  useEffect(() => {
    if (!gameId || !characterId || demoMode || jobsQuery.isLoading) return
    const sig = charJobs
      .slice(0, 20)
      .map((j) => {
        const doneItems = j.items
          .filter((it) => it.state === 'succeeded')
          .map((it) => `${it.key}:${it.versionId ?? 'ok'}`)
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
      void queryClient.invalidateQueries({
        queryKey: trpc.character.get.queryKey(),
      })
      void queryClient.invalidateQueries({
        queryKey: trpc.character.list.queryKey({ gameId }),
      })
    }
  }, [charJobs, gameId, characterId, demoMode, jobsQuery.isLoading, queryClient])

  const findActive = useCallback(
    (kinds: readonly string[], predicate?: (j: JobRecord) => boolean): JobRecord | null =>
      charActiveJobs.find((j) => kinds.includes(j.kind) && (!predicate || predicate(j))) ?? null,
    [charActiveJobs]
  )

  const masterJob = useMemo(
    () => findActive(['character.master', 'character.editMaster']),
    [findActive]
  )
  const bibleJob = useMemo(() => findActive(['character.bible']), [findActive])
  const auditJob = useMemo(() => findActive(['character.auditMaster']), [findActive])
  const anchorsJob = useMemo(
    () => findActive(['character.anchors', 'character.editAnchor']),
    [findActive]
  )
  const actionJob = useMemo(
    () =>
      findActive(['character.actions'], (j) => {
        const input = j.input as { actionType?: string } | undefined
        return !input?.actionType || input.actionType === activeAction
      }),
    [findActive, activeAction]
  )
  const calibrateJob = useMemo(() => findActive(['character.calibrate']), [findActive])
  const qaJob = useMemo(() => findActive(['character.qa']), [findActive])
  const variantJob = useMemo(() => findActive(['character.variant']), [findActive])

  const anchorDirJobStates = useMemo(() => {
    const out: Partial<Record<Direction8, CharacterDirJobInfo>> = {}
    for (const job of charActiveJobs) {
      if (job.kind !== 'character.anchors' && job.kind !== 'character.editAnchor') continue
      for (const item of job.items) {
        if (isDirectionKey(item.key)) {
          out[item.key] = { state: item.state, error: item.error }
        }
      }
    }
    return out
  }, [charActiveJobs])

  const actionDirJobStates = useMemo(() => {
    const out: Partial<Record<Direction8, CharacterDirJobInfo>> = {}
    if (!actionJob) return out
    for (const item of actionJob.items) {
      if (isDirectionKey(item.key)) {
        out[item.key] = { state: item.state, error: item.error }
      }
    }
    return out
  }, [actionJob])

  const cancelJob = useCallback(
    async (jobId: string) => {
      if (!scope) return
      await trpcClient.jobs.cancel.mutate({ scope, jobId })
    },
    [scope]
  )

  return {
    allGameJobs,
    activeJobs,
    runningJobsByCharId,
    masterJob,
    bibleJob,
    auditJob,
    anchorsJob,
    actionJob,
    calibrateJob,
    qaJob,
    variantJob,
    anchorDirJobStates,
    actionDirJobStates,
    cancelJob,
  }
}
