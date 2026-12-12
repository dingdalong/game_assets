import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, Loader2, RefreshCw } from 'lucide-react'
import { Navigate } from 'react-router'
import { Button } from '@/components/ui/button'
import { useTRPC } from './trpc'

/**
 * Root `/` startup resolver:
 * - Backend unreachable -> show connection error with retry button
 * - Has games -> last opened game `/g/:gameId/character` (or first game)
 * - No games -> `/games/new`
 */
export function StartupRedirect() {
  const trpc = useTRPC()

  const gamesQuery = useQuery({
    ...trpc.games.list.queryOptions(),
    retry: 2,
    retryDelay: 500,
  })

  const studioConfigQuery = useQuery({
    ...trpc.system.getStudioConfig.queryOptions(),
    retry: 1,
  })

  if (gamesQuery.isError) {
    const retrying = gamesQuery.isFetching || studioConfigQuery.isFetching
    return (
      <div className="flex h-full min-h-[60vh] items-center justify-center bg-[#0B0E14] px-4">
        <div className="max-w-md rounded-xl border border-rose-500/30 bg-[#111622] p-6 text-center shadow-lg">
          <div className="mx-auto mb-3 flex size-10 items-center justify-center rounded-xl border border-rose-500/35 bg-rose-500/12">
            <AlertTriangle className="size-5 text-rose-300" aria-hidden="true" />
          </div>
          <h2 className="text-sm font-semibold text-slate-100">无法连接本地后端服务</h2>
          <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
            请确认已启动本地服务（<code className="text-slate-200">npm run dev</code>），然后点击重试。
          </p>
          <div className="mt-4">
            <Button
              type="button"
              size="sm"
              disabled={retrying}
              onClick={() => {
                void gamesQuery.refetch()
                void studioConfigQuery.refetch()
              }}
              className="bg-cyan-400 font-semibold text-slate-950 hover:bg-cyan-300"
            >
              <RefreshCw
                className={`size-3.5 ${retrying ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>{retrying ? '正在重连…' : '重新连接'}</span>
            </Button>
          </div>
        </div>
      </div>
    )
  }

  if (gamesQuery.isPending || studioConfigQuery.isPending) {
    return (
      <div className="flex h-full min-h-[60vh] items-center justify-center bg-[#0B0E14] text-xs text-slate-400">
        <Loader2 className="mr-2 h-4 w-4 animate-spin text-cyan-400" aria-hidden="true" />
        <span>正在初始化 PixelForge Studio…</span>
      </div>
    )
  }

  const games = gamesQuery.data ?? []
  if (games.length === 0) {
    return <Navigate to="/games/new" replace />
  }

  const lastOpenedId = studioConfigQuery.data?.lastOpenedGameId
  const targetGameId =
    lastOpenedId && games.some((g) => g.id === lastOpenedId)
      ? lastOpenedId
      : games[0].id

  return <Navigate to={`/g/${encodeURIComponent(targetGameId)}/character`} replace />
}
