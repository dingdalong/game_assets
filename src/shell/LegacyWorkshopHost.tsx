import { useCallback, useEffect, useRef } from 'react'
import { useQuery } from '@tanstack/react-query'
import { FolderPlus, Palette, Sparkles } from 'lucide-react'
import { Navigate, useLocation, useNavigate, useOutletContext, useParams } from 'react-router'
import App from '@/App'
import { useTRPC } from '@/app/trpc'
import { EmptyState } from '@/components/EmptyState'
import type { StudioModule } from '@/components/HeaderBar'
import { Button } from '@/components/ui/button'
import type { AppShellContext } from './AppShell'

const VALID_GAME_WORKSHOPS = new Set<Exclude<StudioModule, 'style'>>([
  'character',
  'modular',
  'scene',
  'prop',
  'ui',
  'bundle',
])

function isValidGameWorkshop(value: string | undefined): value is Exclude<StudioModule, 'style'> {
  return Boolean(value && VALID_GAME_WORKSHOPS.has(value as Exclude<StudioModule, 'style'>))
}

/**
 * Onboarding route `/games/new` when API key is configured and user creates their first (or new) game.
 * Opens the global `GameDialog` in create mode and navigates to `/g/:gameId/character` upon creation.
 */
export function NewGameRoute() {
  const trpc = useTRPC()
  const navigate = useNavigate()
  const { openGameDialog } = useOutletContext<AppShellContext>()
  const stylePacksQuery = useQuery(trpc.stylePacks.list.queryOptions())
  const autoOpenedRef = useRef(false)

  useEffect(() => {
    if (autoOpenedRef.current) return
    autoOpenedRef.current = true
    openGameDialog('create')
  }, [openGameDialog])

  return (
    <main id="studio-main" className="mx-auto flex w-full max-w-[1560px] flex-1 items-center justify-center px-4 py-10 lg:px-6">
      <section className="mx-auto max-w-2xl rounded-2xl border border-slate-800/90 bg-[#111622] p-8 text-center shadow-xl">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl border border-cyan-500/35 bg-cyan-500/12">
          <Sparkles className="h-6 w-6 text-cyan-300" aria-hidden="true" />
        </div>
        <h1 className="mt-4 text-lg font-semibold text-white">
          先创建一个游戏项目，并锁定它的画风基准
        </h1>
        <p className="mx-auto mt-2 max-w-lg text-xs leading-relaxed text-slate-400">
          PixelForge 采用「全局风格实验室 + 独立游戏项目」双层架构：创建项目时选定一套风格包，后续角色、体模、场景、道具、UI
          与后期能力都会自动保持 100% 统一；需要微调时随时去风格实验室调整或派生子风格。
        </p>
        <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
          <Button
            type="button"
            onClick={() => openGameDialog('create')}
            className="bg-cyan-400 px-5 text-xs font-semibold text-slate-950 hover:bg-cyan-300"
          >
            <FolderPlus className="h-4 w-4" aria-hidden="true" />
            <span>
              新建游戏项目
              {stylePacksQuery.data ? `（内置 ${stylePacksQuery.data.length} 套风格可选）` : ''}
            </span>
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => navigate('/styles')}
            className="border-amber-500/40 bg-amber-500/12 text-xs font-semibold text-amber-200 hover:bg-amber-500/20 hover:text-amber-100"
          >
            <Palette className="h-4 w-4" aria-hidden="true" />
            <span>先去风格实验室自定义 / 派生画风</span>
          </Button>
        </div>
        <div className="mt-5">
          <button
            type="button"
            onClick={() => navigate('/demo/character/master')}
            className="cursor-pointer text-[11px] text-slate-500 underline-offset-4 hover:text-slate-300 hover:underline"
          >
            或先进入免 Key 演示模式体验功能
          </button>
        </div>
      </section>
    </main>
  )
}

/**
 * Transitional Phase 0B layout host that keeps legacy `App.tsx` mounted across route transitions
 * so switching workshops/steps preserves hydrated frames & caches (L-020 / L-026 / L-027),
 * while keeping URL and `App` fully synchronized in both directions.
 */
export function LegacyWorkshopHost() {
  const location = useLocation()
  const params = useParams()
  const navigate = useNavigate()
  const { lastGameId, settingsRevision, openSettings, openGameDialog } =
    useOutletContext<AppShellContext>()

  const isDemo = location.pathname.startsWith('/demo')
  const isStyles = location.pathname.startsWith('/styles')
  const isNewStyle = location.pathname === '/styles/new'
  const isBundleRoute =
    Boolean(params.gameId) &&
    (params.workshop === 'bundle' ||
      /^\/g\/[^/]+\/bundle(\/|$)/.test(location.pathname))

  const routeGameId = !isDemo && !isStyles ? (params.gameId ?? null) : null

  const routeModule: StudioModule = isStyles
    ? 'style'
    : isDemo
      ? 'character'
      : isBundleRoute
        ? 'bundle'
        : isValidGameWorkshop(params.workshop)
          ? params.workshop
          : 'character'

  const routeAssetId = isStyles
    ? (params.styleId ?? null)
    : !isDemo && !isBundleRoute
      ? (params.assetId ?? null)
      : null

  const routeStep = params.step ?? null

  const onNavigateModule = useCallback(
    (mod: StudioModule, opts?: { assetId?: string | null; step?: string | null }) => {
      if (mod === 'style') {
        if (opts?.assetId) {
          const stepSuffix = opts.step ? `/${encodeURIComponent(opts.step)}` : ''
          navigate(`/styles/${encodeURIComponent(opts.assetId)}${stepSuffix}`)
        } else {
          navigate('/styles')
        }
        return
      }

      if (isDemo && mod === 'character' && !routeGameId) {
        const stepSuffix = opts?.step ? `/${encodeURIComponent(opts.step)}` : '/master'
        navigate(`/demo/character${stepSuffix}`)
        return
      }

      const targetGameId = routeGameId ?? lastGameId
      if (!targetGameId) {
        navigate('/games/new')
        return
      }

      const encodedGameId = encodeURIComponent(targetGameId)
      if (mod === 'bundle') {
        const stepSuffix = opts?.step ? `/${encodeURIComponent(opts.step)}` : ''
        navigate(`/g/${encodedGameId}/bundle${stepSuffix}`)
        return
      }

      if (opts?.assetId) {
        const stepSuffix = opts.step ? `/${encodeURIComponent(opts.step)}` : ''
        navigate(
          `/g/${encodedGameId}/${mod}/${encodeURIComponent(opts.assetId)}${stepSuffix}`
        )
        return
      }

      navigate(`/g/${encodedGameId}/${mod}`)
    },
    [isDemo, lastGameId, navigate, routeGameId]
  )

  const onNavigateGame = useCallback(
    (gameId: string, mod: StudioModule = 'character') => {
      const targetMod = mod === 'style' ? 'character' : mod
      navigate(`/g/${encodeURIComponent(gameId)}/${targetMod}`)
    },
    [navigate]
  )

  const onNavigateDemo = useCallback(
    (step = 'master') => {
      navigate(`/demo/character/${encodeURIComponent(step)}`)
    },
    [navigate]
  )

  const onInvalidGame = useCallback(() => {
    navigate('/', { replace: true })
  }, [navigate])

  // Demo mode only exposes the new CharacterWorkshop; other workshops guide API Key setup
  if (isDemo) {
    return (
      <main
        id="studio-main"
        className="mx-auto flex w-full max-w-[1560px] flex-1 items-center justify-center px-4 py-10 lg:px-6"
      >
        <EmptyState
          variant="demo-key-guide"
          onAction={openSettings}
          secondaryActionLabel="进入角色工坊演示"
          onSecondaryAction={() => navigate('/demo/character/master')}
        />
      </main>
    )
  }

  // Gracefully redirect invalid workshop names under `/g/:gameId/:workshop`
  if (
    routeGameId &&
    !isBundleRoute &&
    params.workshop &&
    !isValidGameWorkshop(params.workshop)
  ) {
    return <Navigate to={`/g/${encodeURIComponent(routeGameId)}/character`} replace />
  }

  return (
    <App
      routeGameId={routeGameId}
      routeModule={routeModule}
      routeDemoMode={isDemo}
      routeAssetId={routeAssetId}
      routeStep={routeStep}
      routeNewStyle={isNewStyle}
      settingsRevision={settingsRevision}
      onNavigateModule={onNavigateModule}
      onNavigateGame={onNavigateGame}
      onNavigateDemo={onNavigateDemo}
      onInvalidGame={onInvalidGame}
      onOpenSettings={openSettings}
      onOpenGameDialog={openGameDialog}
    />
  )
}
