import { createBrowserRouter, Navigate, useParams } from 'react-router'
import { AppShell } from '@/shell/AppShell'
import { LegacyWorkshopHost, NewGameRoute } from '@/shell/LegacyWorkshopHost'
import { StartupRedirect } from './startupRedirect'

function GameIndexRedirect() {
  const { gameId } = useParams()
  if (!gameId) return <Navigate to="/" replace />
  return <Navigate to={`/g/${encodeURIComponent(gameId)}/character`} replace />
}

export const router = createBrowserRouter([
  {
    path: '/',
    element: <AppShell />,
    children: [
      { index: true, element: <StartupRedirect /> },
      { path: 'games/new', element: <NewGameRoute /> },
      { path: 'demo', element: <Navigate to="/demo/character/master" replace /> },
      { path: 'g/:gameId', element: <GameIndexRedirect /> },
      {
        element: <LegacyWorkshopHost />,
        children: [
          { path: 'demo/character/:step?', element: null },
          { path: 'styles', element: null },
          { path: 'styles/new', element: null },
          { path: 'styles/:styleId/:step?', element: null },
          { path: 'g/:gameId/bundle/:step?', element: null },
          { path: 'g/:gameId/:workshop', element: null },
          { path: 'g/:gameId/:workshop/:assetId/:step?', element: null },
        ],
      },
      { path: '*', element: <Navigate to="/" replace /> },
    ],
  },
])
