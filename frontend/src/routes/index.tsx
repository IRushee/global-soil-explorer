import React, { Suspense } from 'react'
import { createBrowserRouter, RouterProvider as ReactRouterProvider, useRouteError } from 'react-router-dom'
import { AppShell } from '../layouts/AppShell'
import { isChunkLoadError, lazyWithRetry } from '../utils/lazyRetry'

const NotFound = lazyWithRetry(() =>
  import('../layouts/NotFound').then((m) => ({ default: m.NotFound }))
)
const HistoryPage = lazyWithRetry(() =>
  import('../layouts/InfoPages').then((m) => ({ default: m.HistoryPage }))
)
const PrivacyPage = lazyWithRetry(() =>
  import('../layouts/InfoPages').then((m) => ({ default: m.PrivacyPage }))
)
const SecurityPage = lazyWithRetry(() =>
  import('../layouts/InfoPages').then((m) => ({ default: m.SecurityPage }))
)
const ContributionsPage = lazyWithRetry(() =>
  import('../layouts/InfoPages').then((m) => ({ default: m.ContributionsPage }))
)
const AcknowledgementsPage = lazyWithRetry(() =>
  import('../layouts/InfoPages').then((m) => ({ default: m.AcknowledgementsPage }))
)

/** Clean route fallback preventing React Router's default developer error screen. */
export const RouteErrorFallback: React.FC = () => {
  const error = useRouteError()
  const isStaleChunk = isChunkLoadError(error)
  const detail = error instanceof Error ? error.message : 'Unexpected application error.'

  return (
    <div className="min-h-screen w-screen bg-theme-bg text-theme-text flex items-center justify-center p-6 font-sans">
      <div className="max-w-md w-full rounded-2xl border border-theme-border bg-theme-panel p-6 shadow-premium flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <span className="text-[11px] font-extrabold uppercase tracking-wider text-teal-800 dark:text-teal-300">
            {isStaleChunk ? 'App Update Available' : 'View Recovery'}
          </span>
          <h1 className="text-lg font-bold text-theme-text">
            {isStaleChunk ? 'A newer version of Global Soil Explorer is live' : 'Something went wrong'}
          </h1>
          <p className="text-xs text-theme-text-sec leading-relaxed">
            {isStaleChunk
              ? 'Your open tab requested an older script bundle that was replaced by a newer build. Reload to sync the latest interface.'
              : detail}
          </p>
        </div>
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="px-3.5 py-2 rounded-xl bg-stone-900 text-white dark:bg-teal-500/20 dark:border dark:border-teal-400/50 dark:text-teal-200 text-xs font-bold cursor-pointer"
          >
            Reload Page
          </button>
          <a
            href="/"
            className="px-3.5 py-2 rounded-xl bg-theme-btn-bg border border-theme-border text-xs font-semibold text-theme-text-sec hover:text-theme-text"
          >
            Reset to Map
          </a>
        </div>
      </div>
    </div>
  )
}

const lazyRoute = (element: React.ReactNode) => (
  <Suspense fallback={<div className="h-screen w-screen bg-theme-bg" />}>{element}</Suspense>
)

const router = createBrowserRouter([
  {
    errorElement: <RouteErrorFallback />,
    children: [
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
    ],
  },
])

export const RouterProvider: React.FC = () => {
  return <ReactRouterProvider router={router} />
}
export default router
