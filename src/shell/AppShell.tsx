import { useCallback, useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Outlet, useLocation, useNavigate, useParams } from 'react-router'
import type { JobScope } from '@shared/jobs'
import type { WorkshopKind } from '@shared/pipelines'
import type { StudioStatusResponse } from '@shared/types'
import { useTRPC } from '@/app/trpc'
import { AppNav } from './AppNav'
import { GameDialog } from './GameDialog'
import { SettingsDialog } from './SettingsDialog'
import { TaskTray } from './TaskTray'

export interface AppShellContext {
  lastGameId: string | null
  settingsRevision: number
  openSettings: () => void
  openGameDialog: (tab?: 'create' | 'manage', preselectStyleId?: string | null) => void
}

const GAME_WORKSHOP_MODULES = new Set<Exclude<WorkshopKind, 'style'>>([
  'character',
  'motion',
  'modular',
  'scene',
  'prop',
  'ui',
  'bundle',
])

function isGameWorkshopModule(value: string | undefined): value is Exclude<WorkshopKind, 'style'> {
  return Boolean(value && GAME_WORKSHOP_MODULES.has(value as Exclude<WorkshopKind, 'style'>))
}

export function resolveActiveModule(
  pathname: string,
  workshopParam?: string
): WorkshopKind | null {
  if (pathname.startsWith('/styles')) return 'style'
  if (pathname.startsWith('/demo/')) {
    const demoSegment = pathname.split('/')[2]
    if (demoSegment === 'style') return 'style'
    if (isGameWorkshopModule(demoSegment)) return demoSegment
    return 'character'
  }
  if (pathname.startsWith('/g/')) {
    if (isGameWorkshopModule(workshopParam)) return workshopParam
    const pathSegment = pathname.split('/')[3]
    if (isGameWorkshopModule(pathSegment)) return pathSegment
    if (pathname.includes('/bundle')) return 'bundle'
    return 'character'
  }
  return null
}

export function AppShell() {
  const trpc = useTRPC()
  const location = useLocation()
  const params = useParams()
  const navigate = useNavigate()

  const gamesQuery = useQuery(trpc.games.list.queryOptions())
  const studioConfigQuery = useQuery(trpc.system.getStudioConfig.queryOptions())

  const [lastGameId, setLastGameId] = useState<string | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsRevision, setSettingsRevision] = useState(0)

  const [gameDialogOpen, setGameDialogOpen] = useState(false)
  const [gameDialogTab, setGameDialogTab] = useState<'create' | 'manage'>('create')
  const [gameDialogPreselectStyleId, setGameDialogPreselectStyleId] = useState<string | null>(null)

  const routeGameId = params.gameId ?? null
  const isDemoMode = location.pathname.startsWith('/demo')
  const isStylesRoute = location.pathname.startsWith('/styles')
  const activeModule = resolveActiveModule(location.pathname, params.workshop)

  // Track last active game so navigating to /styles or /demo remembers where to return
  useEffect(() => {
    if (routeGameId) {
      setLastGameId(routeGameId)
      return
    }
    const games = gamesQuery.data
    if (!games || games.length === 0) return
    setLastGameId((prev) => {
      if (prev && games.some((g) => g.id === prev)) return prev
      const savedLast = studioConfigQuery.data?.lastOpenedGameId
      if (savedLast && games.some((g) => g.id === savedLast)) return savedLast
      return games[0].id
    })
  }, [routeGameId, gamesQuery.data, studioConfigQuery.data?.lastOpenedGameId])

  const activeJobScope = useMemo<JobScope | null>(() => {
    if (isStylesRoute) return { kind: 'styles' }
    if (routeGameId) return { kind: 'game', gameId: routeGameId }
    return null
  }, [isStylesRoute, routeGameId])

  const openSettings = useCallback(() => {
    setSettingsOpen(true)
  }, [])

  const openGameDialog = useCallback(
    (tab: 'create' | 'manage' = 'create', preselectStyleId?: string | null) => {
      setGameDialogTab(tab)
      setGameDialogPreselectStyleId(preselectStyleId ?? null)
      setGameDialogOpen(true)
    },
    []
  )

  const handleSettingsSaved = useCallback((_updated: StudioStatusResponse) => {
    setSettingsRevision((r) => r + 1)
  }, [])

  const handleSelectGame = useCallback(
    (gameId: string) => {
      const workshop =
        activeModule && activeModule !== 'style' ? activeModule : 'character'
      navigate(`/g/${encodeURIComponent(gameId)}/${workshop}`)
    },
    [activeModule, navigate]
  )

  const handleGameCreated = useCallback(
    (gameId: string) => {
      setLastGameId(gameId)
      navigate(`/g/${encodeURIComponent(gameId)}/character`)
    },
    [navigate]
  )

  const handleGameDeleted = useCallback(
    (deletedId: string, nextGameId: string | null) => {
      if (lastGameId === deletedId) {
        setLastGameId(nextGameId)
      }
      if (routeGameId === deletedId) {
        if (nextGameId) {
          navigate(`/g/${encodeURIComponent(nextGameId)}/character`, { replace: true })
        } else {
          navigate('/games/new', { replace: true })
        }
      }
    },
    [lastGameId, routeGameId, navigate]
  )

  const handleOpenStyleLab = useCallback(
    (stylePackId?: string | null) => {
      if (stylePackId) {
        navigate(`/styles/${encodeURIComponent(stylePackId)}`)
      } else {
        navigate('/styles')
      }
    },
    [navigate]
  )

  const outletContext = useMemo<AppShellContext>(
    () => ({
      lastGameId,
      settingsRevision,
      openSettings,
      openGameDialog,
    }),
    [lastGameId, settingsRevision, openSettings, openGameDialog]
  )

  return (
    <div className="flex h-dvh w-full overflow-hidden bg-[#0B0E14] text-slate-100">
      <a
        href="#studio-main"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-lg focus:bg-cyan-400 focus:px-3 focus:py-2 focus:text-xs focus:font-semibold focus:text-slate-950"
      >
        跳到主工作区
      </a>

      <AppNav
        activeGameId={routeGameId}
        effectiveGameId={routeGameId ?? lastGameId}
        activeModule={activeModule}
        demoMode={isDemoMode}
        activeJobScope={activeJobScope}
        onOpenSettings={openSettings}
        onOpenGameDialog={openGameDialog}
      />

      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <div className="studio-scroll flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
          <Outlet context={outletContext} />
        </div>
        <TaskTray scope={activeJobScope} demoMode={isDemoMode} />
      </div>

      <SettingsDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        onSaved={handleSettingsSaved}
      />

      <GameDialog
        open={gameDialogOpen}
        onOpenChange={setGameDialogOpen}
        initialTab={gameDialogTab}
        activeGameId={routeGameId ?? lastGameId}
        preselectedStylePackId={gameDialogPreselectStyleId}
        onSelectGame={handleSelectGame}
        onGameCreated={handleGameCreated}
        onGameDeleted={handleGameDeleted}
        onOpenStyleLab={handleOpenStyleLab}
      />
    </div>
  )
}
