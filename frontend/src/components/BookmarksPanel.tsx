import React, { useCallback, useMemo, useState } from 'react'
import { Trash2, Edit, Check, X } from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import { useGlobalStore, Bookmark } from '../store'
import { scientificRenderingEngine } from '../map/renderingEngine'
import { loadSoilObservationForCoordinate } from '../api/client'
import { eventBus } from '../utils/eventBus'
import { formatCoordinatePair } from '../utils/formatters'
import { Coordinate } from '../types'

/** Bookmarks and recent searches workspace panel with keyboard-accessible rename and clear-history confirmation. */
export const BookmarksPanel: React.FC = React.memo(() => {
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [newName, setNewName] = useState('')
  const [confirmClearHistory, setConfirmClearHistory] = useState(false)

  const {
    bookmarks,
    history,
    selectedCoordinate,
    coordFormat,
    addBookmark,
    removeBookmark,
    renameBookmark,
    clearHistory,
  } = useGlobalStore(
    useShallow((s) => ({
      bookmarks: s.bookmarks,
      history: s.history,
      selectedCoordinate: s.selectedCoordinate,
      coordFormat: s.coordFormat,
      addBookmark: s.addBookmark,
      removeBookmark: s.removeBookmark,
      renameBookmark: s.renameBookmark,
      clearHistory: s.clearHistory,
    }))
  )

  const handleSaveCurrent = useCallback(() => {
    if (!selectedCoordinate) return
    addBookmark({
      latitude: selectedCoordinate.latitude,
      longitude: selectedCoordinate.longitude,
    })
  }, [selectedCoordinate, addBookmark])

  const handleNavigate = useCallback(async (coord: Coordinate) => {
    const lat = coord.latitude
    const lon = coord.longitude
    scientificRenderingEngine.flyTo(lat, lon, 9)
    scientificRenderingEngine.setSelectionMarker(lat, lon)

    useGlobalStore.getState().setSelectedCoordinate(coord)
    eventBus.dispatch('CoordinateSelected', coord)

    await loadSoilObservationForCoordinate(coord, {
      errorContext: 'Failed to retrieve soil observation from bookmark:',
    })
  }, [])

  const startRenaming = useCallback((b: Bookmark) => {
    setRenamingId(b.id)
    setNewName(b.name)
  }, [])

  const cancelRename = useCallback(() => {
    setRenamingId(null)
    setNewName('')
  }, [])

  const saveRename = useCallback((b: Bookmark) => {
    if (newName.trim()) {
      renameBookmark(b, newName.trim())
    }
    setRenamingId(null)
    setNewName('')
  }, [newName, renameBookmark])

  const handleConfirmClearHistory = useCallback(() => {
    clearHistory()
    setConfirmClearHistory(false)
  }, [clearHistory])

  const isCurrentBookmarked = useMemo(() => {
    if (!selectedCoordinate) return false
    return (bookmarks as Bookmark[]).some(
      (b) => b.latitude === selectedCoordinate.latitude && b.longitude === selectedCoordinate.longitude
    )
  }, [selectedCoordinate, bookmarks])

  return (
    <div className="flex flex-col gap-4 font-sans text-[13px]">
      {/* Bookmarks Section */}
      <div className="border border-theme-border bg-theme-card p-4 rounded-xl flex flex-col gap-3">
        <div className="flex flex-wrap justify-between items-center gap-1.5 border-b border-theme-border-sec pb-1.5">
          <span className="font-semibold text-theme-text uppercase tracking-wider text-[12px]">Saved Bookmarks</span>
          {selectedCoordinate && !isCurrentBookmarked && (
            <button
              type="button"
              onClick={handleSaveCurrent}
              aria-label="Save current location as bookmark"
              className="text-[11.5px] px-2 py-0.5 rounded bg-teal-500/10 text-teal-700 dark:text-teal-300 hover:bg-teal-500/20 border border-teal-500/30 font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
            >
              Save Current
            </button>
          )}
        </div>

        {(bookmarks as Bookmark[]).length > 0 ? (
          <ul className="flex flex-col gap-1.5 max-h-36 overflow-y-auto pr-1">
            {(bookmarks as Bookmark[]).map((b) => (
              <li
                key={b.id}
                className="flex items-center justify-between gap-2 p-1.5 rounded bg-theme-btn-bg/40 border border-theme-border hover:border-theme-border/80"
              >
                {renamingId === b.id ? (
                  <div className="flex items-center gap-1 w-full">
                    <input
                      type="text"
                      autoFocus
                      value={newName}
                      aria-label={`Rename bookmark ${b.name}`}
                      onChange={(e) => setNewName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          saveRename(b)
                        } else if (e.key === 'Escape') {
                          e.preventDefault()
                          cancelRename()
                        }
                      }}
                      className="w-full bg-theme-bg border border-theme-border rounded px-1.5 py-0.5 text-[13px] text-theme-text outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
                    />
                    <button
                      type="button"
                      onClick={() => saveRename(b)}
                      aria-label="Confirm rename"
                      title="Save name"
                      className="p-1 rounded bg-teal-500/10 text-teal-700 dark:text-teal-300 hover:bg-teal-500/20 border border-teal-500/30 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
                    >
                      <Check className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      onClick={cancelRename}
                      aria-label="Cancel rename"
                      title="Cancel"
                      className="p-1 rounded bg-theme-btn-bg text-theme-text-muted hover:text-theme-text border border-theme-border cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
                    >
                      <X className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  </div>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => handleNavigate(b)}
                      aria-label={`Navigate to bookmark ${b.name}`}
                      className="text-left font-medium text-theme-text-sec hover:text-theme-text leading-snug break-words flex-1 rounded cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
                      title={b.name}
                    >
                      {b.name}
                    </button>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => startRenaming(b)}
                        aria-label={`Rename bookmark ${b.name}`}
                        className="p-1 text-theme-text-muted hover:text-theme-text rounded cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
                        title="Rename Bookmark"
                      >
                        <Edit className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        onClick={() => removeBookmark(b)}
                        aria-label={`Delete bookmark ${b.name}`}
                        className="p-1 text-theme-text-muted hover:text-red-500 rounded cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
                        title="Delete Bookmark"
                      >
                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <div className="text-theme-text-muted italic text-[13px] text-center p-2">
            No bookmarks saved. Click a location on map to save it.
          </div>
        )}
      </div>

      {/* Recent History Section */}
      <div className="border border-theme-border bg-theme-card p-4 rounded-xl flex flex-col gap-3">
        <div className="flex flex-wrap justify-between items-center border-b border-theme-border-sec pb-1.5 gap-1.5">
          <span className="font-semibold text-theme-text uppercase tracking-wider text-[12px]">Recent Searches</span>
          {history.length > 0 && (
            confirmClearHistory ? (
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={handleConfirmClearHistory}
                  aria-label="Confirm clear search history"
                  className="text-[11px] px-2 py-0.5 rounded bg-red-500/15 text-red-700 dark:text-red-300 border border-red-500/30 font-semibold cursor-pointer whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
                >
                  Confirm Clear
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmClearHistory(false)}
                  aria-label="Cancel clear search history"
                  className="text-[11px] px-1.5 py-0.5 rounded text-theme-text-muted hover:text-theme-text cursor-pointer whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmClearHistory(true)}
                aria-label="Clear search history"
                className="text-[11.5px] text-theme-text-muted hover:text-theme-text cursor-pointer rounded px-1 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
              >
                Clear History
              </button>
            )
          )}
        </div>

        {history.length > 0 ? (
          <ul className="flex flex-col gap-1.5 max-h-36 overflow-y-auto pr-1">
            {history.map((h: any) => {
              const coordLabel = formatCoordinatePair(h.latitude, h.longitude, coordFormat, 3).combined
              return (
                <li key={h.id}>
                  <button
                    type="button"
                    onClick={() => handleNavigate(h)}
                    aria-label={`Navigate to recent search ${h.name} (${coordLabel})`}
                    className="w-full flex items-start justify-between gap-2 p-1.5 rounded bg-theme-btn-bg/30 hover:bg-theme-btn-bg/60 cursor-pointer text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
                  >
                    <span className="leading-snug break-words text-theme-text-sec hover:text-theme-text flex-1">{h.name}</span>
                    <span className="text-[12px] font-mono text-theme-text-muted shrink-0">
                      {coordLabel}
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        ) : (
          <div className="text-theme-text-muted italic text-[13px] text-center p-2">
            No recent search history.
          </div>
        )}
      </div>
    </div>
  )
})
BookmarksPanel.displayName = 'BookmarksPanel'
