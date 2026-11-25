import React, { Suspense, lazy } from 'react'
import { createBrowserRouter, RouterProvider as ReactRouterProvider } from 'react-router-dom'
import { AppShell } from '../layouts/AppShell'

const NotFound = lazy(() =>
  import('../layouts/NotFound').then((m) => ({ default: m.NotFound }))
)

const router = createBrowserRouter([
  {
    path: '/',
    element: <AppShell />,
  },
  {
    path: '*',
    element: (
      <Suspense fallback={<div className="h-screen w-screen bg-theme-bg" />}>
        <NotFound />
      </Suspense>
    ),
  },
])

export const RouterProvider: React.FC = () => {
  return <ReactRouterProvider router={router} />
}
export default router
