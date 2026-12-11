import { useQuery } from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'
import { Navigate } from 'react-router'
import { useTRPC } from './trpc'

/**
 * Root `/` startup resolver:
 * - No API Key configured (or backend offline) -> `/demo/character/master`
 * - API Key configured & has games -> last opened game `/g/:gameId/character` (or first game)
 * - API Key configured & no games -> `/games/new`
 */
export function StartupRedirect() {
  const trpc = useTRPC()

  const statusQuery = useQuery({
    ...trpc.system.status.queryOptions(),
    retry: 2,
    retryDelay: 500,
  })

  const configured = Boolean(statusQuery.data?.configured)

  const gamesQuery = useQuery({
    ...trpc.games.list.queryOptions(),
    enabled: configured,
    retry: 1,
  })

  const studioConfigQuery = useQuery({
    ...trpc.system.getStudioConfig.queryOptions(),
    enabled: configured,
    retry: 1,
  })

  if (statusQuery.isPending) {
    return (
      <div className="flex h-full min-h-[60vh] items-center justify-center bg-[#0B0E14] text-xs text-slate-400">
        <Loader2 className="mr-2 h-4 w-4 animate-spin text-cyan-400" aria-hidden="true" />
        <span>正在初始化 PixelForge Studio…</span>
      </div>
    )
  }

  // Offline or API key not configured -> jump straight into browser-only Demo Mode
  if (statusQuery.isError || !configured) {
    return <Navigate to="/demo/character/master" replace />
  }

  if (gamesQuery.isPending || studioConfigQuery.isPending) {
    return (
      <div className="flex h-full min-h-[60vh] items-center justify-center bg-[#0B0E14] text-xs text-slate-400">
        <Loader2 className="mr-2 h-4 w-4 animate-spin text-cyan-400" aria-hidden="true" />
        <span>正在加载游戏项目列表…</span>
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
