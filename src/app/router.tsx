import { createBrowserRouter, Navigate, useNavigate, useOutletContext, useParams } from 'react-router'
import { EmptyState } from '@/components/EmptyState'
import { AppShell, type AppShellContext } from '@/shell/AppShell'
import { LegacyWorkshopHost, NewGameRoute } from '@/shell/LegacyWorkshopHost'
import { CharacterWorkshop } from '@/workshops/character/CharacterWorkshop'
import { ModularWorkshop } from '@/workshops/modular/ModularWorkshop'
import { PropWorkshop } from '@/workshops/prop/PropWorkshop'
import { SceneWorkshop } from '@/workshops/scene/SceneWorkshop'
import { StyleWorkshop } from '@/workshops/style/StyleWorkshop'
import { UiWorkshop } from '@/workshops/ui/UiWorkshop'
import { StartupRedirect } from './startupRedirect'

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
        secondaryActionLabel="返回角色工坊演示"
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
      { path: 'demo/character/:step?', element: <CharacterWorkshop demoMode /> },
      { path: 'demo/:workshop', element: <DemoOtherWorkshopEmptyState /> },
      { path: 'demo/:workshop/*', element: <DemoOtherWorkshopEmptyState /> },
      { path: 'styles', element: <StyleWorkshop /> },
      { path: 'styles/new', element: <StyleWorkshop /> },
      { path: 'styles/:styleId/:step?', element: <StyleWorkshop /> },
      { path: 'g/:gameId', element: <GameIndexRedirect /> },
      { path: 'g/:gameId/character', element: <CharacterWorkshop /> },
      { path: 'g/:gameId/character/new', element: <CharacterWorkshop /> },
      { path: 'g/:gameId/character/:assetId/:step?', element: <CharacterWorkshop /> },
      { path: 'g/:gameId/modular', element: <ModularWorkshop /> },
      { path: 'g/:gameId/modular/:segment1', element: <ModularWorkshop /> },
      { path: 'g/:gameId/modular/:assetId/:step', element: <ModularWorkshop /> },
      { path: 'g/:gameId/scene', element: <SceneWorkshop /> },
      { path: 'g/:gameId/scene/new', element: <SceneWorkshop /> },
      { path: 'g/:gameId/scene/:segment1', element: <SceneWorkshop /> },
      { path: 'g/:gameId/scene/:assetId/:step', element: <SceneWorkshop /> },
      { path: 'g/:gameId/prop', element: <PropWorkshop /> },
      { path: 'g/:gameId/prop/new', element: <PropWorkshop /> },
      { path: 'g/:gameId/prop/:segment1', element: <PropWorkshop /> },
      { path: 'g/:gameId/prop/:assetId/:step', element: <PropWorkshop /> },
      { path: 'g/:gameId/ui', element: <UiWorkshop /> },
      { path: 'g/:gameId/ui/new', element: <UiWorkshop /> },
      { path: 'g/:gameId/ui/:segment1', element: <UiWorkshop /> },
      { path: 'g/:gameId/ui/:assetId/:step', element: <UiWorkshop /> },
      {
        element: <LegacyWorkshopHost />,
        children: [
          { path: 'g/:gameId/bundle/:step?', element: null },
          { path: 'g/:gameId/:workshop', element: null },
          { path: 'g/:gameId/:workshop/:assetId/:step?', element: null },
        ],
      },
      { path: '*', element: <Navigate to="/" replace /> },
    ],
  },
])
