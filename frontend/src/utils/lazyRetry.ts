import React, { lazy } from 'react'

const CHUNK_RELOAD_KEY = 'gse_chunk_reload_at'
const RELOAD_COOLDOWN_MS = 15000

export function isChunkLoadError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '')
  return (
    msg.includes('Failed to fetch dynamically imported module') ||
    msg.includes('Importing a module script failed') ||
    msg.includes('error loading dynamically imported module') ||
    msg.includes('ChunkLoadError')
  )
}

/** Reloads once (guarded by sessionStorage cooldown) when stale deploy chunks expire. */
export function reloadOnStaleChunk(err: unknown): boolean {
  if (!isChunkLoadError(err) || typeof window === 'undefined') return false
  try {
    const last = Number(window.sessionStorage.getItem(CHUNK_RELOAD_KEY) || '0')
    const now = Date.now()
    if (!Number.isFinite(last) || now - last > RELOAD_COOLDOWN_MS) {
      window.sessionStorage.setItem(CHUNK_RELOAD_KEY, String(now))
      window.location.reload()
      return true
    }
  } catch {
    // ignore storage errors
  }
  return false
}

/** React.lazy wrapper that reloads seamlessly once on stale hashed chunk errors. */
export function lazyWithRetry<T extends React.ComponentType<any>>(
  factory: () => Promise<{ default: T }>
): React.LazyExoticComponent<T> {
  return lazy(() =>
    factory().catch((err) => {
      if (reloadOnStaleChunk(err)) {
        return new Promise<{ default: T }>(() => {})
      }
      throw err
    })
  )
}
