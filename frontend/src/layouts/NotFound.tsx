import React from 'react'
import { Link } from 'react-router-dom'

export const NotFound: React.FC = () => {
  return (
    <div className="flex flex-col items-center justify-center h-screen w-screen bg-theme-bg text-theme-text font-sans gap-4">
      <h1 className="text-4xl font-extrabold text-teal-700 dark:text-teal-400">404</h1>
      <p className="text-theme-text-muted">Page not found.</p>
      <Link
        to="/"
        className="px-4 py-2 bg-stone-900 hover:bg-stone-800 dark:bg-teal-600 dark:hover:bg-teal-500 rounded-lg text-sm font-semibold transition-colors text-white"
      >
        Back to Explorer
      </Link>
    </div>
  )
}
