import { lazy, Suspense, type ReactNode } from 'react'
import { Loader2 } from 'lucide-react'
import { createBrowserRouter, Navigate, useNavigate, useOutletContext, useParams } from 'react-router'
import { EmptyState } from '@/components/EmptyState'
import { AppShell, type AppShellContext } from '@/shell/AppShell'
import { NewGameRoute } from '@/shell/NewGameRoute'
import { StartupRedirect } from './startupRedirect'

const BundleWorkshop = lazy(() =>
  import('@/workshops/bundle/BundleWorkshop').then((m) => ({ default: m.BundleWorkshop }))
)
const CharacterWorkshop = lazy(() =>
  import('@/workshops/character/CharacterWorkshop').then((m) => ({ default: m.CharacterWorkshop }))
)
const MotionWorkshop = lazy(() =>
  import('@/workshops/character/MotionWorkshop').then((m) => ({ default: m.MotionWorkshop }))
)
const ModularWorkshop = lazy(() =>
  import('@/workshops/modular/ModularWorkshop').then((m) => ({ default: m.ModularWorkshop }))
)
const PropWorkshop = lazy(() =>
  import('@/workshops/prop/PropWorkshop').then((m) => ({ default: m.PropWorkshop }))
)
const SceneWorkshop = lazy(() =>
  import('@/workshops/scene/SceneWorkshop').then((m) => ({ default: m.SceneWorkshop }))
)
const StyleWorkshop = lazy(() =>
  import('@/workshops/style/StyleWorkshop').then((m) => ({ default: m.StyleWorkshop }))
)
const UiWorkshop = lazy(() =>
  import('@/workshops/ui/UiWorkshop').then((m) => ({ default: m.UiWorkshop }))
)

function WorkshopRouteFallback() {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2.5 bg-[#0B0E14] text-xs text-slate-400">
      <Loader2 className="size-5 animate-spin text-cyan-400" aria-hidden="true" />
      <span>正在加载工坊模块…</span>
    </div>
  )
}

function withWorkshopSuspense(node: ReactNode) {
  return <Suspense fallback={<WorkshopRouteFallback />}>{node}</Suspense>
}

function GameIndexRedirect() {
  const { gameId } = useParams()
  if (!gameId) return <Navigate to="/" replace />
  return <Navigate to={`/g/${encodeURIComponent(gameId)}/character`} replace />
}

function DemoOtherWorkshopEmptyState() {
  const navigate = useNavigate()
  const { openSettings } = useOutletContext<AppShellContext>()
  return (
    <main
      id="studio-main"
      className="mx-auto flex w-full max-w-[1560px] flex-1 items-center justify-center px-4 py-10 lg:px-6"
    >
      <EmptyState
        variant="demo-key-guide"
        onAction={openSettings}
        secondaryActionLabel="返回人物工坊演示"
        onSecondaryAction={() => navigate('/demo/character/master')}
      />
    </main>
  )
}

export const router = createBrowserRouter([
  {
    path: '/',
    element: <AppShell />,
    children: [
      { index: true, element: <StartupRedirect /> },
      { path: 'games/new', element: <NewGameRoute /> },
      { path: 'demo', element: <Navigate to="/demo/character/master" replace /> },
      { path: 'demo/character/:step?', element: withWorkshopSuspense(<CharacterWorkshop demoMode />) },
      { path: 'demo/motion/:step?', element: withWorkshopSuspense(<MotionWorkshop demoMode />) },
      { path: 'demo/:workshop', element: <DemoOtherWorkshopEmptyState /> },
      { path: 'demo/:workshop/*', element: <DemoOtherWorkshopEmptyState /> },
      { path: 'styles', element: withWorkshopSuspense(<StyleWorkshop />) },
      { path: 'styles/new', element: withWorkshopSuspense(<StyleWorkshop />) },
      { path: 'styles/:styleId/:step?', element: withWorkshopSuspense(<StyleWorkshop />) },
      { path: 'g/:gameId', element: <GameIndexRedirect /> },
      { path: 'g/:gameId/character', element: withWorkshopSuspense(<CharacterWorkshop />) },
      { path: 'g/:gameId/character/new', element: withWorkshopSuspense(<CharacterWorkshop />) },
      { path: 'g/:gameId/character/:assetId/:step?', element: withWorkshopSuspense(<CharacterWorkshop />) },
      { path: 'g/:gameId/motion', element: withWorkshopSuspense(<MotionWorkshop />) },
      { path: 'g/:gameId/motion/:assetId/:step?', element: withWorkshopSuspense(<MotionWorkshop />) },
      { path: 'g/:gameId/modular', element: withWorkshopSuspense(<ModularWorkshop />) },
      { path: 'g/:gameId/modular/:segment1', element: withWorkshopSuspense(<ModularWorkshop />) },
      { path: 'g/:gameId/modular/:assetId/:step', element: withWorkshopSuspense(<ModularWorkshop />) },
      { path: 'g/:gameId/scene', element: withWorkshopSuspense(<SceneWorkshop />) },
      { path: 'g/:gameId/scene/new', element: withWorkshopSuspense(<SceneWorkshop />) },
      { path: 'g/:gameId/scene/:segment1', element: withWorkshopSuspense(<SceneWorkshop />) },
      { path: 'g/:gameId/scene/:assetId/:step', element: withWorkshopSuspense(<SceneWorkshop />) },
      { path: 'g/:gameId/prop', element: withWorkshopSuspense(<PropWorkshop />) },
      { path: 'g/:gameId/prop/new', element: withWorkshopSuspense(<PropWorkshop />) },
      { path: 'g/:gameId/prop/:segment1', element: withWorkshopSuspense(<PropWorkshop />) },
      { path: 'g/:gameId/prop/:assetId/:step', element: withWorkshopSuspense(<PropWorkshop />) },
      { path: 'g/:gameId/ui', element: withWorkshopSuspense(<UiWorkshop />) },
      { path: 'g/:gameId/ui/new', element: withWorkshopSuspense(<UiWorkshop />) },
      { path: 'g/:gameId/ui/:segment1', element: withWorkshopSuspense(<UiWorkshop />) },
      { path: 'g/:gameId/ui/:assetId/:step', element: withWorkshopSuspense(<UiWorkshop />) },
      { path: 'g/:gameId/bundle', element: withWorkshopSuspense(<BundleWorkshop />) },
      { path: 'g/:gameId/bundle/:step', element: withWorkshopSuspense(<BundleWorkshop />) },
      { path: 'g/:gameId/*', element: <GameIndexRedirect /> },
      { path: '*', element: <Navigate to="/" replace /> },
    ],
  },
])
