import React, { useCallback, useMemo, useState } from 'react'
import { Trash2, Edit } from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import { useGlobalStore, Bookmark } from '../store'
import { scientificRenderingEngine } from '../map/renderingEngine'
import { loadSoilObservationForCoordinate } from '../api/client'
import { eventBus } from '../utils/eventBus'
import { Coordinate } from '../types'

export const BookmarksPanel: React.FC = React.memo(() => {
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [newName, setNewName] = useState('')

  const {
    bookmarks,
    history,
    selectedCoordinate,
    addBookmark,
    removeBookmark,
    renameBookmark,
    clearHistory,
  } = useGlobalStore(
    useShallow((s) => ({
      bookmarks: s.bookmarks,
      history: s.history,
      selectedCoordinate: s.selectedCoordinate,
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

  const saveRename = useCallback((b: Bookmark) => {
    if (newName.trim()) {
      renameBookmark(b, newName.trim())
    }
    setRenamingId(null)
    setNewName('')
  }, [newName, renameBookmark])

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
        <div className="flex justify-between items-center border-b border-theme-border-sec pb-1.5">
          <span className="font-semibold text-theme-text uppercase tracking-wider text-[12px]">Saved Bookmarks</span>
          {selectedCoordinate && !isCurrentBookmarked && (
            <button
              onClick={handleSaveCurrent}
              className="text-[12px] px-2 py-0.5 rounded bg-teal-500/10 text-teal-650 dark:text-teal-400 hover:bg-teal-500/20 border border-teal-500/30 font-medium transition-colors cursor-pointer"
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
                      value={newName}
                      onChange={(e) => setNewName(e.target.value)}
                      className="w-full bg-theme-bg border border-theme-border rounded px-1.5 py-0.5 text-[13px] text-theme-text outline-none"
                    />
                    <button
                      onClick={() => saveRename(b)}
                      className="px-1.5 py-0.5 rounded bg-teal-500/10 text-teal-655 dark:text-teal-400 hover:bg-teal-500/20 border border-teal-500/30 text-[12px]"
                    >
                      Save
                    </button>
                  </div>
                ) : (
                  <>
                    <button
                      onClick={() => handleNavigate(b)}
                      className="text-left font-medium text-theme-text-sec hover:text-theme-text truncate flex-1"
                      title={b.name}
                    >
                      {b.name}
                    </button>
                    <div className="flex items-center gap-1">
                      <button
                        onClick={() => startRenaming(b)}
                        className="p-1 text-theme-text-muted hover:text-theme-text"
                        title="Rename Bookmark"
                      >
                        <Edit className="w-3.5 h-3.5" />
                      </button>
                      <button
                        onClick={() => removeBookmark(b)}
                        className="p-1 text-theme-text-muted hover:text-red-500"
                        title="Delete Bookmark"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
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
        <div className="flex justify-between items-center border-b border-theme-border-sec pb-1.5">
          <span className="font-semibold text-theme-text uppercase tracking-wider text-[12px]">Recent Searches</span>
          {history.length > 0 && (
            <button
              onClick={clearHistory}
              className="text-[12px] text-theme-text-muted hover:text-theme-text cursor-pointer"
            >
              Clear
            </button>
          )}
        </div>

        {history.length > 0 ? (
          <ul className="flex flex-col gap-1.5 max-h-36 overflow-y-auto pr-1">
            {history.map((h: any) => (
              <li
                key={h.id}
                className="flex items-center justify-between gap-2 p-1.5 rounded bg-theme-btn-bg/30 hover:bg-theme-btn-bg/60 cursor-pointer"
                onClick={() => handleNavigate(h)}
              >
                <span className="truncate text-theme-text-sec hover:text-theme-text flex-1">{h.name}</span>
                <span className="text-[13px] font-mono text-theme-text-muted shrink-0">
                  {h.latitude.toFixed(3)}, {h.longitude.toFixed(3)}
                </span>
              </li>
            ))}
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
