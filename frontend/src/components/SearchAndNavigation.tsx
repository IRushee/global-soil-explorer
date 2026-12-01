import React, { useCallback, useEffect, useId, useRef, useState } from 'react'
import { Search, X, MapPin, Bookmark as BookmarkIcon, History, Plus, Minus, Home, Menu } from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import { useGlobalStore, Bookmark } from '../store'
import { scientificRenderingEngine } from '../map/renderingEngine'
import { loadSoilObservationForCoordinate } from '../api/client'
import { eventBus } from '../utils/eventBus'
import { logger } from '../utils/logger'
import { SearchResultItem } from '../types'
import { NominatimSearchProvider, parseCoordinates } from '../services/search'

// 2. SearchBox Component
/** Accessible WAI-ARIA combobox supporting place geocoding, coordinates, bookmarks, and history. */
export const SearchBox: React.FC<{ isHeader?: boolean; onSelect?: () => void; placeholder?: string; onMenuClick?: () => void }> = React.memo(({
  isHeader,
  onSelect,
  placeholder = 'Search places or coordinates',
  onMenuClick,
}) => {
  const [query, setQuery] = useState('')
  const [suggestions, setSuggestions] = useState<SearchResultItem[]>([])
  const [isOpen, setIsOpen] = useState(false)
  const [activeIndex, setActiveIndex] = useState(-1)
  const dropdownRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const listboxId = useId()

  const {
    activeStudyAreaBounds,
    bookmarks,
    history,
    sidebarOpen,
  } = useGlobalStore(
    useShallow((s) => ({
      activeStudyAreaBounds: s.activeStudyArea.bounds,
      bookmarks: s.bookmarks,
      history: s.history,
      sidebarOpen: s.sidebarOpen,
    }))
  )

  const provider = useRef(new NominatimSearchProvider())

  // Handle Search Fetch on Query Change with AbortController cancellation
  useEffect(() => {
    const controller = new AbortController()
    const delayDebounce = setTimeout(async () => {
      const trimmed = query.trim()
      if (trimmed.length < 2) {
        setSuggestions([])
        return
      }

      const results: SearchResultItem[] = []

      // A. Check for coordinate input
      const coord = parseCoordinates(trimmed)
      if (coord) {
        results.push({
          id: 'coord-search',
          label: `Go to Coordinate: ${coord.latitude.toFixed(4)}, ${coord.longitude.toFixed(4)}`,
          category: 'coordinate',
          coordinate: { lat: coord.latitude, lon: coord.longitude },
          score: 2.0,
        })
      }

      // B. Search registered Place Geocoder (OSM Nominatim)
      try {
        const placeResults = await provider.current.search(trimmed, activeStudyAreaBounds, controller.signal)
        if (controller.signal.aborted) return
        results.push(...placeResults)
      } catch (e) {
        if (!controller.signal.aborted) {
          logger.error('Search box geocoding fetch failure:', e)
        }
      }

      const lowerQuery = trimmed.toLowerCase()

      // C. Search local Bookmarks
      const matchedBookmarks = (bookmarks as Bookmark[])
        .filter((b) => b.name.toLowerCase().includes(lowerQuery))
        .map((b) => ({
          id: b.id,
          label: `Bookmark: ${b.name}`,
          category: 'bookmark' as const,
          coordinate: { lat: b.latitude, lon: b.longitude },
          score: 1.5,
        }))
      results.push(...matchedBookmarks)

      // D. Search local History
      const matchedHistory = (history as any[])
        .filter((h) => h.name.toLowerCase().includes(lowerQuery))
        .map((h) => ({
          id: h.id,
          label: `History: ${h.name}`,
          category: 'history' as const,
          coordinate: { lat: h.latitude, lon: h.longitude },
          score: 1.2,
        }))
      results.push(...matchedHistory)

      // Deduplicate results by exact coordinates
      const seen = new Set<string>()
      const uniqueResults = results.filter((item) => {
        const key = `${item.coordinate.lat.toFixed(5)},${item.coordinate.lon.toFixed(5)}`
        if (seen.has(key)) return false
        seen.add(key)
        return true
      })

      if (!controller.signal.aborted) {
        setSuggestions(uniqueResults.slice(0, 8))
      }
    }, 300)

    return () => {
      clearTimeout(delayDebounce)
      controller.abort()
    }
  }, [query, bookmarks, history, activeStudyAreaBounds])

  // Close dropdown on outside click
  useEffect(() => {
    const handleOutsideClick = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setIsOpen(false)
        setActiveIndex(-1)
      }
    }
    document.addEventListener('mousedown', handleOutsideClick)
    return () => document.removeEventListener('mousedown', handleOutsideClick)
  }, [])

  // Execute fly-to and backend soil retrieval
  const handleSelect = useCallback(async (item: SearchResultItem) => {
    setQuery('')
    setIsOpen(false)
    setActiveIndex(-1)
    if (inputRef.current) inputRef.current.blur()

    const lat = item.coordinate.lat
    const lon = item.coordinate.lon

    logger.info(`Navigating to query: ${item.label} [${lat}, ${lon}]`)

    // Smooth Fly-to Animation
    scientificRenderingEngine.flyTo(lat, lon, 9)
    scientificRenderingEngine.setSelectionMarker(lat, lon)

    const store = useGlobalStore.getState()
    const coord = { latitude: lat, longitude: lon }
    store.setSelectedCoordinate(coord)
    eventBus.dispatch('CoordinateSelected', coord)

    // Update History (Deduplicated inside store)
    store.addHistory({ latitude: lat, longitude: lon, name: item.label.replace(/^(Bookmark|History|Go to Coordinate): /, '') } as any)

    await loadSoilObservationForCoordinate(coord, {
      closeSidebar: true,
      errorContext: 'Failed to retrieve soil observation after navigation:',
    })
    onSelect?.()
  }, [onSelect])

  const showDropdown = isOpen && (query.trim().length >= 2 || suggestions.length > 0)

  // Keyboard navigation handler
  const handleKeyDown = useCallback((e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      setIsOpen(false)
      setActiveIndex(-1)
      return
    }

    if (suggestions.length === 0) return

    if (e.key === 'ArrowDown') {
      e.preventDefault()
      if (!isOpen) {
        setIsOpen(true)
        setActiveIndex(0)
      } else {
        setActiveIndex((prev) => (prev + 1) % suggestions.length)
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      if (!isOpen) {
        setIsOpen(true)
        setActiveIndex(suggestions.length - 1)
      } else {
        setActiveIndex((prev) => (prev - 1 + suggestions.length) % suggestions.length)
      }
    } else if (e.key === 'Enter' && isOpen) {
      e.preventDefault()
      if (activeIndex >= 0 && activeIndex < suggestions.length) {
        handleSelect(suggestions[activeIndex])
      } else {
        handleSelect(suggestions[0])
      }
    }
  }, [isOpen, suggestions, activeIndex, handleSelect])

  const activeDescendantId =
    showDropdown && activeIndex >= 0 && activeIndex < suggestions.length
      ? `${listboxId}-option-${activeIndex}`
      : undefined

  const leftClass = sidebarOpen ? 'left-4' : 'left-16'
  return (
    <div ref={dropdownRef} className={isHeader ? 'relative w-full font-sans' : `absolute top-4 ${leftClass} z-20 w-80 font-sans transition-all duration-300`}>
      <div className="relative flex items-center bg-theme-panel border border-theme-border hover:border-teal-500/35 rounded-xl shadow-md transition-all duration-300">
        {onMenuClick ? (
          <button
            type="button"
            onClick={onMenuClick}
            aria-label="Open navigation menu"
            className="p-2 ml-1 rounded-lg text-stone-900 hover:text-stone-950 hover:bg-stone-200/60 transition-colors cursor-pointer flex items-center justify-center shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
            title="App Menu"
          >
            <Menu className="w-4.5 h-4.5 text-stone-900 dark:text-teal-300 stroke-[2] dark:stroke-[1.75]" aria-hidden="true" />
          </button>
        ) : (
          <Search className="w-4.5 h-4.5 ml-3 text-stone-900 dark:text-slate-400 stroke-[2] dark:stroke-[1.75] pointer-events-none shrink-0" aria-hidden="true" />
        )}
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={showDropdown}
          aria-controls={listboxId}
          aria-activedescendant={activeDescendantId}
          aria-label={placeholder}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            setIsOpen(true)
            setActiveIndex(-1)
          }}
          onFocus={() => setIsOpen(true)}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          className="w-full bg-transparent border-none outline-none px-3 py-2.5 text-[13px] text-theme-text placeholder-theme-text-muted font-sans font-medium rounded-xl focus-visible:ring-2 focus-visible:ring-teal-500"
        />
        {query && (
          <button
            type="button"
            aria-label="Clear search query"
            onClick={() => {
              setQuery('')
              setSuggestions([])
              setActiveIndex(-1)
              inputRef.current?.focus()
            }}
            className="p-1 mr-2 rounded-md text-stone-900 dark:text-slate-300 hover:text-stone-950 dark:hover:text-white cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
          >
            <X className="w-4 h-4 stroke-[2]" aria-hidden="true" />
          </button>
        )}
      </div>

      {/* Auto-suggest Dropdown */}
      {showDropdown && (
        <div className="absolute top-11 left-0 w-full bg-theme-panel border border-theme-border rounded-xl shadow-lg overflow-hidden z-30 mt-1 animate-fade-in">
          {suggestions.length > 0 ? (
            <ul id={listboxId} role="listbox" aria-label="Search suggestions" className="max-h-60 overflow-y-auto">
              {suggestions.map((item, idx) => {
                const isActive = idx === activeIndex
                return (
                  <li
                    key={item.id}
                    id={`${listboxId}-option-${idx}`}
                    role="option"
                    aria-selected={isActive}
                    onClick={() => handleSelect(item)}
                    onMouseEnter={() => setActiveIndex(idx)}
                    className={`flex items-center gap-2.5 px-3.5 py-2.5 text-[13px] transition-colors cursor-pointer border-b border-theme-border-sec last:border-none ${
                      isActive ? 'bg-stone-900 text-white font-bold border-l-4 border-stone-700 dark:bg-teal-500/25 dark:text-teal-200' : 'text-theme-text-sec hover:bg-theme-btn-bg/50 hover:text-theme-text'
                    }`}
                  >
                    {item.category === 'coordinate' && <MapPin className="w-4 h-4 text-amber-700 dark:text-amber-400 stroke-[2] dark:stroke-[1.75] shrink-0" aria-hidden="true" />}
                    {item.category === 'bookmark' && <BookmarkIcon className="w-4 h-4 text-stone-900 dark:text-teal-400 stroke-[2] dark:stroke-[1.75] shrink-0" aria-hidden="true" />}
                    {item.category === 'history' && <History className="w-4 h-4 text-stone-700 dark:text-slate-300 stroke-[2] dark:stroke-[1.75] shrink-0" aria-hidden="true" />}
                    {item.category === 'location' && <MapPin className="w-4 h-4 text-stone-900 dark:text-sky-400 stroke-[2] dark:stroke-[1.75] shrink-0" aria-hidden="true" />}
                    <span className="truncate">{item.label}</span>
                  </li>
                )
              })}
            </ul>
          ) : (
            <div id={listboxId} role="status" className="p-3 text-[13px] text-theme-text-muted italic text-center">
              No results found. Type coordinates (e.g. 52.0, 10.0) or place names.
            </div>
          )}
        </div>
      )}
    </div>
  )
})
SearchBox.displayName = 'SearchBox'

// 3. NavigationControls (Zoom & Home buttons)
/** Map zoom and home reset buttons. */
export const NavigationControls: React.FC = React.memo(() => {
  const sidebarOpen = useGlobalStore((s) => s.sidebarOpen)

  const handleZoomIn = useCallback(() => {
    const current = scientificRenderingEngine.getZoom()
    if (current !== null) {
      scientificRenderingEngine.setZoom(Math.min(current + 1, 18))
    }
  }, [])

  const handleZoomOut = useCallback(() => {
    const current = scientificRenderingEngine.getZoom()
    if (current !== null) {
      scientificRenderingEngine.setZoom(Math.max(current - 1, 1))
    }
  }, [])

  const handleHome = useCallback(() => {
    const store = useGlobalStore.getState()
    const { activeStudyArea } = store
    const lat = (activeStudyArea.bounds[0][1] + activeStudyArea.bounds[1][1]) / 2
    const lon = (activeStudyArea.bounds[0][0] + activeStudyArea.bounds[1][0]) / 2

    logger.info(`Resetting map view to study area home: [${lon}, ${lat}]`)

    scientificRenderingEngine.flyTo(lat, lon, activeStudyArea.defaultZoom)
    scientificRenderingEngine.setSelectionMarker(null, null)
    store.setSelectedCoordinate(null)
    store.setActiveObservation(null)
    store.setInfoPanelOpen(false)
  }, [])

  const topOffset = sidebarOpen ? 'top-16' : 'top-28'

  return (
    <div className={`absolute ${topOffset} left-4 z-20 flex flex-col gap-1.5 font-sans transition-all duration-300`}>
      <button
        type="button"
        onClick={handleZoomIn}
        aria-label="Zoom in"
        className="p-2.5 rounded-xl bg-theme-panel backdrop-blur-md border border-theme-border hover:border-teal-500/35 text-theme-text hover:text-teal-700 dark:hover:text-teal-300 shadow-md transition-all cursor-pointer flex items-center justify-center h-10 w-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
        title="Zoom In"
      >
        <Plus className="w-4 h-4" aria-hidden="true" />
      </button>

      <button
        type="button"
        onClick={handleZoomOut}
        aria-label="Zoom out"
        className="p-2.5 rounded-xl bg-theme-panel backdrop-blur-md border border-theme-border hover:border-teal-500/35 text-theme-text hover:text-teal-700 dark:hover:text-teal-300 shadow-md transition-all cursor-pointer flex items-center justify-center h-10 w-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
        title="Zoom Out"
      >
        <Minus className="w-4 h-4" aria-hidden="true" />
      </button>

      <button
        type="button"
        onClick={handleHome}
        aria-label="Reset map to home"
        className="p-2.5 rounded-xl bg-theme-panel backdrop-blur-md border border-theme-border hover:border-teal-500/35 text-theme-text hover:text-teal-700 dark:hover:text-teal-300 shadow-md transition-all cursor-pointer flex items-center justify-center h-10 w-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
        title="Reset Map to Home"
      >
        <Home className="w-4 h-4" aria-hidden="true" />
      </button>
    </div>
  )
})
NavigationControls.displayName = 'NavigationControls'
