import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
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
  return `约 ${formatUsd(costUsd)}`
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
 * invalidate relevant queries on terminal states, and notify via Sonner toast.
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
      } catch {
        return
      }

      const prevJobs = queryClient.getQueryData<JobRecord[]>(listQueryKey)
      const prevCost = queryClient.getQueryData<JobCostSummary>(costQueryKey)
      const prevState: JobStreamCacheState | undefined =
        prevJobs !== undefined || prevCost !== undefined
          ? {
              scope: stableScope,
              jobs: prevJobs ?? [],
              costSummary: prevCost ?? createEmptyCostSummary(stableScope),
            }
          : undefined

      const nextState = reduceJobStreamEvent(prevState, event)
      if (nextState !== prevState) {
        queryClient.setQueryData<JobRecord[]>(listQueryKey, nextState.jobs)
        queryClient.setQueryData<JobCostSummary>(costQueryKey, nextState.costSummary)
      }

      if (event.type === 'job.finished') {
        const job = event.job
        // Invalidate relevant caches by scope / workshop
        void queryClient.invalidateQueries({ queryKey: trpc.games.list.queryKey() })
        if (stableScope.kind === 'styles' || job.target?.workshop === 'style' || job.kind.startsWith('style.')) {
          void queryClient.invalidateQueries({ queryKey: trpc.styles.list.queryKey() })
          if (job.target?.assetId) {
            void queryClient.invalidateQueries({
              queryKey: trpc.styles.get.queryKey({ id: job.target.assetId }),
            })
          } else {
            void queryClient.invalidateQueries({ queryKey: trpc.styles.get.queryKey() })
          }
        } else {
          void queryClient.invalidateQueries({
            queryKey: trpc.games.get.queryKey({ id: stableScope.gameId }),
          })
          if (job.target?.workshop) {
            void queryClient.invalidateQueries({
              queryKey: ['workshop', stableScope.gameId, job.target.workshop],
            })
          }
          if (job.target?.workshop === 'character' || job.kind.startsWith('character.')) {
            void queryClient.invalidateQueries({
              queryKey: trpc.character.list.queryKey({ gameId: stableScope.gameId }),
            })
            void queryClient.invalidateQueries({
              queryKey: trpc.character.get.queryKey(),
            })
          }
          if (job.target?.workshop === 'modular' || job.kind.startsWith('modular.')) {
            void queryClient.invalidateQueries({
              queryKey: trpc.modular.overview.queryKey({ gameId: stableScope.gameId }),
            })
            void queryClient.invalidateQueries({
              queryKey: trpc.modular.list.queryKey({ gameId: stableScope.gameId }),
            })
            void queryClient.invalidateQueries({
              queryKey: trpc.modular.get.queryKey(),
            })
          }
          if (job.target?.workshop === 'scene' || job.kind.startsWith('scene.')) {
            void queryClient.invalidateQueries({
              queryKey: trpc.scene.list.queryKey({ gameId: stableScope.gameId }),
            })
            void queryClient.invalidateQueries({
              queryKey: trpc.scene.get.queryKey(),
            })
          }
          if (job.target?.workshop === 'prop' || job.kind.startsWith('prop.')) {
            void queryClient.invalidateQueries({
              queryKey: trpc.prop.list.queryKey({ gameId: stableScope.gameId }),
            })
            void queryClient.invalidateQueries({
              queryKey: trpc.prop.get.queryKey(),
            })
          }
          if (job.target?.workshop === 'ui' || job.kind.startsWith('ui.')) {
            void queryClient.invalidateQueries({
              queryKey: trpc.ui.list.queryKey({ gameId: stableScope.gameId }),
            })
            void queryClient.invalidateQueries({
              queryKey: trpc.ui.get.queryKey(),
            })
          }
          if (job.target?.workshop === 'bundle' || job.kind.startsWith('bundle.')) {
            void queryClient.invalidateQueries({
              queryKey: trpc.bundle.manifest.queryKey({ gameId: stableScope.gameId }),
            })
            void queryClient.invalidateQueries({
              queryKey: trpc.games.get.queryKey({ id: stableScope.gameId }),
            })
            if (job.kind === 'bundle.upscale') {
              void queryClient.invalidateQueries({
                queryKey: trpc.character.list.queryKey({ gameId: stableScope.gameId }),
              })
              void queryClient.invalidateQueries({
                queryKey: trpc.character.get.queryKey(),
              })
              void queryClient.invalidateQueries({
                queryKey: trpc.modular.overview.queryKey({ gameId: stableScope.gameId }),
              })
              void queryClient.invalidateQueries({
                queryKey: trpc.scene.list.queryKey({ gameId: stableScope.gameId }),
              })
              void queryClient.invalidateQueries({
                queryKey: trpc.scene.get.queryKey(),
              })
              void queryClient.invalidateQueries({
                queryKey: trpc.prop.list.queryKey({ gameId: stableScope.gameId }),
              })
              void queryClient.invalidateQueries({
                queryKey: trpc.prop.get.queryKey(),
              })
              void queryClient.invalidateQueries({
                queryKey: trpc.ui.list.queryKey({ gameId: stableScope.gameId }),
              })
              void queryClient.invalidateQueries({
                queryKey: trpc.ui.get.queryKey(),
              })
            }
          }
        }

        // Notify via Sonner once per job completion event
        const toastKey = `${job.id}:${job.state}:${job.finishedAt ?? job.updatedAt}`
        if (toastedFinishKeysRef.current.has(toastKey)) return
        toastedFinishKeysRef.current.add(toastKey)
        if (toastedFinishKeysRef.current.size > 200) {
          const oldest = toastedFinishKeysRef.current.values().next().value
          if (oldest) toastedFinishKeysRef.current.delete(oldest)
        }

        const href = buildJobTargetHref(job)
        const costText = formatCostSuffix(job.costUsd)
        const action = href
          ? {
              label: '查看',
              onClick: () => navigateRef.current(href),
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
