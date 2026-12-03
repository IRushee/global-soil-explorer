import React, { Suspense, lazy } from 'react'
import { createBrowserRouter, RouterProvider as ReactRouterProvider } from 'react-router-dom'
import { AppShell } from '../layouts/AppShell'

const NotFound = lazy(() =>
  import('../layouts/NotFound').then((m) => ({ default: m.NotFound }))
)
const HistoryPage = lazy(() =>
  import('../layouts/InfoPages').then((m) => ({ default: m.HistoryPage }))
)
const PrivacyPage = lazy(() =>
  import('../layouts/InfoPages').then((m) => ({ default: m.PrivacyPage }))
)
const SecurityPage = lazy(() =>
  import('../layouts/InfoPages').then((m) => ({ default: m.SecurityPage }))
)
const ContributionsPage = lazy(() =>
  import('../layouts/InfoPages').then((m) => ({ default: m.ContributionsPage }))
)
const AcknowledgementsPage = lazy(() =>
  import('../layouts/InfoPages').then((m) => ({ default: m.AcknowledgementsPage }))
)

const lazyRoute = (element: React.ReactNode) => (
  <Suspense fallback={<div className="h-screen w-screen bg-theme-bg" />}>{element}</Suspense>
)

const router = createBrowserRouter([
  {
    path: '/',
    element: <AppShell />,
  },
  {
    path: '/history',
    element: lazyRoute(<HistoryPage />),
  },
  {
    path: '/contributions',
    element: lazyRoute(<ContributionsPage />),
  },
  {
    path: '/acknowledgements',
    element: lazyRoute(<AcknowledgementsPage />),
  },
  {
    path: '/license',
    element: lazyRoute(<AcknowledgementsPage />),
  },
  {
    path: '/privacy',
    element: lazyRoute(<PrivacyPage />),
  },
  {
    path: '/security',
    element: lazyRoute(<SecurityPage />),
  },
  {
    path: '*',
    element: lazyRoute(<NotFound />),
  },
])

export const RouterProvider: React.FC = () => {
  return <ReactRouterProvider router={router} />
}
export default router
