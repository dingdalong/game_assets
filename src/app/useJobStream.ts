import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router'
import { toast } from 'sonner'
import {
  jobScopeKey,
  type JobCostSummary,
  type JobEvent,
  type JobRecord,
  type JobScope,
} from '@shared/jobs'
import { formatUsd } from '@/lib/format'
import {
  createEmptyCostSummary,
  reduceJobStreamEvent,
  type JobStreamCacheState,
} from './jobStreamReducer'
import { trpc, useTRPC } from './trpc'

export interface HandleJobStreamEventParams {
  queryClient: QueryClient
  scope: JobScope
  event: JobEvent
  listQueryKey: readonly unknown[]
  costQueryKey: readonly unknown[]
  toastedFinishKeys: Set<string>
  onNavigate?: (href: string) => void
}

type GameWorkshopKey = 'character' | 'modular' | 'scene' | 'prop' | 'ui'

/** Declarative 1-row-per-workshop invalidation map supporting per-`assetId` targeted invalidation. */
const GAME_WORKSHOP_QUERY_KEYS: Record<
  GameWorkshopKey,
  (gameId: string, assetId?: string) => ReadonlyArray<readonly unknown[]>
> = {
  character: (gameId, id) => [
    trpc.character.list.queryKey({ gameId }),
    id ? trpc.character.get.queryKey({ gameId, id }) : trpc.character.get.queryKey(),
  ],
  modular: (gameId, id) => [
    trpc.modular.overview.queryKey({ gameId }),
    trpc.modular.list.queryKey({ gameId }),
    id ? trpc.modular.get.queryKey({ gameId, id }) : trpc.modular.get.queryKey(),
  ],
  scene: (gameId, id) => [
    trpc.scene.list.queryKey({ gameId }),
    id ? trpc.scene.get.queryKey({ gameId, id }) : trpc.scene.get.queryKey(),
  ],
  prop: (gameId, id) => [
    trpc.prop.list.queryKey({ gameId }),
    id ? trpc.prop.get.queryKey({ gameId, id }) : trpc.prop.get.queryKey(),
  ],
  ui: (gameId, id) => [
    trpc.ui.list.queryKey({ gameId }),
    id ? trpc.ui.get.queryKey({ gameId, id }) : trpc.ui.get.queryKey(),
  ],
}

const GAME_WORKSHOPS: readonly GameWorkshopKey[] = ['character', 'modular', 'scene', 'prop', 'ui']

function resolveJobWorkshop(job: JobRecord): GameWorkshopKey | 'style' | 'bundle' | null {
  const targetWs = job.target?.workshop
  if (targetWs === 'style' || job.kind.startsWith('style.')) return 'style'
  if (targetWs === 'bundle' || job.kind.startsWith('bundle.')) return 'bundle'
  if (targetWs === 'motion') return 'character'
  for (const ws of GAME_WORKSHOPS) {
    if (targetWs === ws || job.kind.startsWith(`${ws}.`)) return ws
  }
  return null
}

function resolveJobAssetId(job: JobRecord): string | undefined {
  if (job.target?.assetId) return job.target.assetId
  const input = job.input as Record<string, unknown> | undefined
  if (!input) return undefined
  for (const key of ['characterId', 'sceneId', 'propId', 'uiId', 'stylePackId', 'bodyId', 'partId', 'compositeId']) {
    const val = input[key]
    if (typeof val === 'string' && val.trim()) return val.trim()
  }
  return undefined
}

function invalidateQueriesForJob(
  queryClient: QueryClient,
  scope: JobScope,
  job: JobRecord,
  isFinal: boolean
): void {
  const workshop = resolveJobWorkshop(job)
  const assetId = resolveJobAssetId(job)

  if (isFinal) {
    void queryClient.invalidateQueries({ queryKey: trpc.games.list.queryKey() })
  }

  if (scope.kind === 'styles' || workshop === 'style') {
    void queryClient.invalidateQueries({ queryKey: trpc.styles.list.queryKey() })
    void queryClient.invalidateQueries({
      queryKey: assetId ? trpc.styles.get.queryKey({ id: assetId }) : trpc.styles.get.queryKey(),
    })
    return
  }

  const gameId = scope.gameId
  if (isFinal) {
    void queryClient.invalidateQueries({ queryKey: trpc.games.get.queryKey({ id: gameId }) })
    void queryClient.invalidateQueries({ queryKey: trpc.bundle.manifest.queryKey({ gameId }) })
  }

  if (job.kind === 'bundle.upscale') {
    for (const ws of GAME_WORKSHOPS) {
      for (const queryKey of GAME_WORKSHOP_QUERY_KEYS[ws](gameId)) {
        void queryClient.invalidateQueries({ queryKey })
      }
    }
    return
  }

  if (workshop && workshop !== 'bundle') {
    for (const queryKey of GAME_WORKSHOP_QUERY_KEYS[workshop](gameId, assetId)) {
      void queryClient.invalidateQueries({ queryKey })
    }
  }
}

/**
 * Apply one parsed SSE `JobEvent` to React Query caches:
 * - Cancels any slower in-flight initial HTTP `jobs.list` / `costSummary` requests before
 *   writing fresher SSE state so stale responses cannot overwrite live updates.
 * - Single source of truth for React Query invalidation on BOTH `job.item.updated (succeeded)`
 *   and `job.finished`, using per-`assetId` targeted keys from `GAME_WORKSHOP_QUERY_KEYS`.
 */
export function handleJobStreamEvent({
  queryClient,
  scope,
  event,
  listQueryKey,
  costQueryKey,
  toastedFinishKeys,
  onNavigate,
}: HandleJobStreamEventParams): void {
  const prevJobs = queryClient.getQueryData<JobRecord[]>(listQueryKey)
  const prevCost = queryClient.getQueryData<JobCostSummary>(costQueryKey)
  const prevState: JobStreamCacheState | undefined =
    prevJobs !== undefined || prevCost !== undefined
      ? {
          scope,
          jobs: prevJobs ?? [],
          costSummary: prevCost ?? createEmptyCostSummary(scope),
        }
      : undefined

  const nextState = reduceJobStreamEvent(prevState, event)
  if (nextState !== prevState) {
    void queryClient.cancelQueries({ queryKey: listQueryKey })
    void queryClient.cancelQueries({ queryKey: costQueryKey })
    queryClient.setQueryData<JobRecord[]>(listQueryKey, nextState.jobs)
    queryClient.setQueryData<JobCostSummary>(costQueryKey, nextState.costSummary)
  }

  if (event.type === 'snapshot') {
    void queryClient.invalidateQueries({ queryKey: trpc.jobs.billingOverview.queryKey() })
    return
  }

  if (event.type === 'job.item.updated') {
    const prevJob = prevJobs?.find((j) => j.id === event.jobId)
    const costChanged = prevJob !== undefined && prevJob.costUsd !== event.costUsd
    const isTerminalItem =
      event.item.state === 'succeeded' ||
      event.item.state === 'failed' ||
      event.item.state === 'cancelled' ||
      event.item.state === 'interrupted'
    if (isTerminalItem || costChanged) {
      void queryClient.invalidateQueries({ queryKey: trpc.jobs.billingOverview.queryKey() })
    }
    if (event.item.state === 'succeeded') {
      const owner = nextState?.jobs.find((j) => j.id === event.jobId)
      if (owner) {
        invalidateQueriesForJob(queryClient, scope, owner, false)
      }
    }
    return
  }

  if (event.type === 'job.updated') {
    const prevJob = prevJobs?.find((j) => j.id === event.job.id)
    if (!prevJob || prevJob.costUsd !== event.job.costUsd) {
      void queryClient.invalidateQueries({ queryKey: trpc.jobs.billingOverview.queryKey() })
    }
    return
  }

  // Live per-round UI refresh while `style.autoIterate` runs multiple rounds inside `auto_loop`
  if (event.type === 'job.progress' && event.message.includes('已完成第')) {
    void queryClient.invalidateQueries({ queryKey: trpc.jobs.billingOverview.queryKey() })
    const owner = nextState?.jobs.find((j) => j.id === event.jobId)
    if (owner && owner.kind === 'style.autoIterate') {
      invalidateQueriesForJob(queryClient, scope, owner, false)
    }
    return
  }

  if (event.type !== 'job.finished') return

  const job = event.job
  void queryClient.invalidateQueries({ queryKey: trpc.jobs.billingOverview.queryKey() })
  invalidateQueriesForJob(queryClient, scope, job, true)

  // Notify via Sonner once per job completion event
  const toastKey = `${job.id}:${job.state}:${job.finishedAt ?? job.updatedAt}`
  if (toastedFinishKeys.has(toastKey)) return
  toastedFinishKeys.add(toastKey)
  if (toastedFinishKeys.size > 200) {
    const oldest = toastedFinishKeys.values().next().value
    if (oldest) toastedFinishKeys.delete(oldest)
  }

  const href = buildJobTargetHref(job)
  const costText = formatCostSuffix(job.costUsd)
  const action =
    href && onNavigate
      ? {
          label: '查看',
          onClick: () => onNavigate(href),
        }
      : undefined

  if (job.state === 'succeeded') {
    toast.success(job.title, {
      id: `job-${job.id}`,
      description: costText ? `已完成 · ${costText}` : '任务已完成',
      action,
    })
  } else if (job.state === 'partial') {
    const okCount = job.items.filter((i) => i.state === 'succeeded').length
    const desc = [`已完成 ${okCount}/${job.items.length} 项`, costText, job.error]
      .filter(Boolean)
      .join(' · ')
    toast.warning(`${job.title}（部分完成）`, {
      id: `job-${job.id}`,
      description: desc || '部分子项失败，可在任务托盘重试',
      action,
    })
  } else if (job.state === 'failed') {
    toast.error(`${job.title} 失败`, {
      id: `job-${job.id}`,
      description: job.error || '生成失败，请在任务托盘查看详情或重试',
      action,
    })
  } else if (job.state === 'cancelled') {
    toast.info(`${job.title} 已取消`, {
      id: `job-${job.id}`,
      description: costText ? `已停止任务 · ${costText}` : '任务已取消',
    })
  }
}

export function buildJobTargetHref(job: JobRecord): string | null {
  if (job.target?.href) return job.target.href
  const target = job.target
  if (job.scope.kind === 'styles' || target?.workshop === 'style') {
    if (target?.assetId) {
      const stepPart = target.step ? `/${encodeURIComponent(target.step)}` : ''
      return `/styles/${encodeURIComponent(target.assetId)}${stepPart}`
    }
    return '/styles'
  }
  const gameId = encodeURIComponent(job.scope.gameId)
  if (!target?.workshop) {
    return `/g/${gameId}/character`
  }
  if (target.workshop === 'bundle') {
    const stepPart = target.step ? `/${encodeURIComponent(target.step)}` : ''
    return `/g/${gameId}/bundle${stepPart}`
  }
  const workshop = encodeURIComponent(target.workshop)
  if (target.assetId) {
    const assetId = encodeURIComponent(target.assetId)
    const stepPart = target.step ? `/${encodeURIComponent(target.step)}` : ''
    return `/g/${gameId}/${workshop}/${assetId}${stepPart}`
  }
  return `/g/${gameId}/${workshop}`
}

function buildStreamUrl(scope: JobScope): string {
  if (scope.kind === 'styles') {
    return '/api/jobs/stream?scope=styles'
  }
  return `/api/jobs/stream?gameId=${encodeURIComponent(scope.gameId)}`
}

function formatCostSuffix(costUsd: number): string {
  if (!Number.isFinite(costUsd) || costUsd <= 0) return ''
  return `实付 ${formatUsd(costUsd)}`
}

export interface UseJobStreamResult {
  jobs: JobRecord[]
  costSummary: JobCostSummary | null
  connected: boolean
  runningJobs: JobRecord[]
  completedCount: number
  failedCount: number
}

/**
 * Subscribe to the scoped SSE job stream (`/api/jobs/stream?...`), fold every event into
 * React Query's `jobs.list` and `jobs.costSummary` caches via `reduceJobStreamEvent`,
 * invalidate relevant queries on item/job completions, and notify via Sonner toast.
 *
 * Strictly closes the underlying `EventSource` on unmount so React `<StrictMode>` double-mounts
 * never leak connections or double-toast.
 */
export function useJobStream(scope: JobScope | null): UseJobStreamResult {
  const queryClient = useQueryClient()
  const trpcApi = useTRPC()
  const navigate = useNavigate()
  const navigateRef = useRef(navigate)
  navigateRef.current = navigate

  const [connected, setConnected] = useState(false)
  const toastedFinishKeysRef = useRef<Set<string>>(new Set())

  const scopeKey = scope ? jobScopeKey(scope) : null
  const stableScope = useMemo<JobScope | null>(() => {
    if (!scope) return null
    return scope.kind === 'styles'
      ? { kind: 'styles' }
      : { kind: 'game', gameId: scope.gameId }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeKey])

  const jobsQuery = useQuery({
    ...trpcApi.jobs.list.queryOptions({
      scope: stableScope ?? { kind: 'styles' },
    }),
    enabled: stableScope !== null,
    staleTime: Infinity,
  })

  const costQuery = useQuery({
    ...trpcApi.jobs.costSummary.queryOptions({
      scope: stableScope ?? { kind: 'styles' },
    }),
    enabled: stableScope !== null,
    staleTime: Infinity,
  })

  useEffect(() => {
    if (!stableScope || typeof EventSource === 'undefined') {
      setConnected(false)
      return
    }

    let disposed = false
    const listQueryKey = trpc.jobs.list.queryKey({ scope: stableScope })
    const costQueryKey = trpc.jobs.costSummary.queryKey({ scope: stableScope })
    const es = new EventSource(buildStreamUrl(stableScope))

    es.onopen = () => {
      if (!disposed) {
        setConnected(true)
      }
    }

    es.onerror = () => {
      if (!disposed) {
        setConnected(false)
      }
    }

    es.onmessage = (msg: MessageEvent<string>) => {
      if (disposed || !msg.data) return
      let event: JobEvent
      try {
        event = JSON.parse(msg.data) as JobEvent
      } catch (err) {
        console.warn('[useJobStream] Failed to parse SSE event payload:', err)
        return
      }

      handleJobStreamEvent({
        queryClient,
        scope: stableScope,
        event,
        listQueryKey,
        costQueryKey,
        toastedFinishKeys: toastedFinishKeysRef.current,
        onNavigate: (href) => navigateRef.current(href),
      })
    }

    return () => {
      disposed = true
      es.close()
      setConnected(false)
    }
  }, [stableScope, queryClient])

  const jobs = (stableScope ? (jobsQuery.data ?? []) : []) as JobRecord[]
  const costSummary = (stableScope ? (costQuery.data ?? null) : null) as JobCostSummary | null

  return useMemo(() => {
    const runningJobs: JobRecord[] = []
    let completedCount = 0
    let failedCount = 0
    for (const job of jobs) {
      if (job.state === 'running') {
        runningJobs.push(job)
      } else if (job.state === 'succeeded') {
        completedCount++
      } else if (
        job.state === 'failed' ||
        job.state === 'partial' ||
        job.state === 'interrupted'
      ) {
        failedCount++
      }
    }
    return {
      jobs,
      costSummary,
      connected,
      runningJobs,
      completedCount,
      failedCount,
    }
  }, [jobs, costSummary, connected])
}
