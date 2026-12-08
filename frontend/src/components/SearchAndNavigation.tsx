import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Search, X, MapPin, Bookmark as BookmarkIcon, History, Plus, Minus, Home, Menu, Loader2 } from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import { useGlobalStore, Bookmark } from '../store'
import { scientificRenderingEngine } from '../map/renderingEngine'
import { loadSoilObservationForCoordinate } from '../api/client'
import { eventBus } from '../utils/eventBus'
import { logger } from '../utils/logger'
import { SearchResultItem } from '../types'
import { FastPlaceSearchProvider, matchBuiltinLocations, parseCoordinates } from '../services/search'
import { studyAreaRegistry } from '../services/studyArea'

function buildLocalSuggestions(
  trimmed: string,
  bookmarks: Bookmark[],
  history: any[]
): SearchResultItem[] {
  const results: SearchResultItem[] = []
  if (!trimmed) {
    // On empty focus, surface recent bookmarks & history immediately
    bookmarks.slice(0, 3).forEach((b) => {
      results.push({
        id: b.id,
        label: `Bookmark: ${b.name}`,
        category: 'bookmark',
        coordinate: { lat: b.latitude, lon: b.longitude },
        score: 1.5,
      })
    })
    history.slice(0, 4).forEach((h) => {
      results.push({
        id: h.id,
        label: `History: ${h.name}`,
        category: 'history',
        coordinate: { lat: h.latitude, lon: h.longitude },
        score: 1.2,
      })
    })
    return deduplicateResults(results).slice(0, 6)
  }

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

  if (trimmed.length >= 2) {
    const lowerQuery = trimmed.toLowerCase()
    bookmarks
      .filter((b) => b.name.toLowerCase().includes(lowerQuery))
      .forEach((b) => {
        results.push({
          id: b.id,
          label: `Bookmark: ${b.name}`,
          category: 'bookmark',
          coordinate: { lat: b.latitude, lon: b.longitude },
          score: 1.5,
        })
      })

    history
      .filter((h) => h.name.toLowerCase().includes(lowerQuery))
      .forEach((h) => {
        results.push({
          id: h.id,
          label: `History: ${h.name}`,
          category: 'history',
          coordinate: { lat: h.latitude, lon: h.longitude },
          score: 1.2,
        })
      })

    results.push(...matchBuiltinLocations(trimmed))
  }

  return deduplicateResults(results).slice(0, 8)
}

function deduplicateResults(items: SearchResultItem[]): SearchResultItem[] {
  const seen = new Set<string>()
  return items.filter((item) => {
    const key = `${item.coordinate.lat.toFixed(4)},${item.coordinate.lon.toFixed(4)}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

// 2. SearchBox Component
/** Accessible WAI-ARIA combobox supporting instant coordinates, bookmarks, history, and place geocoding. */
export const SearchBox: React.FC<{ isHeader?: boolean; onSelect?: () => void; placeholder?: string; onMenuClick?: () => void }> = React.memo(({
  isHeader,
  onSelect,
  placeholder = 'Search places or coordinates',
  onMenuClick,
}) => {
  const [query, setQuery] = useState('')
  const [remoteResults, setRemoteResults] = useState<SearchResultItem[]>([])
  const [isSearching, setIsSearching] = useState(false)
  const [isOpen, setIsOpen] = useState(false)
  const [activeIndex, setActiveIndex] = useState(-1)
  const dropdownRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const listboxId = useId()

  const {
    activeStudyArea,
    bookmarks,
    history,
    sidebarOpen,
  } = useGlobalStore(
    useShallow((s) => ({
      activeStudyArea: s.activeStudyArea,
      bookmarks: s.bookmarks,
      history: s.history,
      sidebarOpen: s.sidebarOpen,
    }))
  )

  const provider = useRef(new FastPlaceSearchProvider())

  const trimmedQuery = query.trim()

  // Synchronous 0ms local matches (coordinates, bookmarks, history, built-in places)
  const localSuggestions = useMemo(
    () => buildLocalSuggestions(trimmedQuery, bookmarks as Bookmark[], history as any[]),
    [trimmedQuery, bookmarks, history]
  )

  const suggestions = useMemo(
    () => deduplicateResults([...localSuggestions, ...remoteResults]).slice(0, 8),
    [localSuggestions, remoteResults]
  )

  // Fast debounced remote geocoding (non-blocking for instant local suggestions)
  useEffect(() => {
    if (trimmedQuery.length < 2 || parseCoordinates(trimmedQuery)) {
      setRemoteResults([])
      setIsSearching(false)
      return
    }

    const controller = new AbortController()
    setIsSearching(true)
    const delayDebounce = setTimeout(async () => {
      try {
        const placeResults = await provider.current.search(trimmedQuery, activeStudyArea.bounds, controller.signal)
        if (!controller.signal.aborted) {
          setRemoteResults(placeResults)
          setIsSearching(false)
        }
      } catch (e) {
        if (!controller.signal.aborted) {
          logger.error('Search box geocoding fetch failure:', e)
          setRemoteResults([])
          setIsSearching(false)
        }
      }
    }, 150)

    return () => {
      clearTimeout(delayDebounce)
      controller.abort()
    }
  }, [trimmedQuery, activeStudyArea.bounds])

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

  // Execute fly-to, ensure study area bounds don't block global targets, and load soil observation
  const handleSelect = useCallback(async (item: SearchResultItem) => {
    setQuery('')
    setRemoteResults([])
    setIsSearching(false)
    setIsOpen(false)
    setActiveIndex(-1)
    if (inputRef.current) inputRef.current.blur()

    const lat = item.coordinate.lat
    const lon = item.coordinate.lon
    const store = useGlobalStore.getState()
    const [[west, south], [east, north]] = store.activeStudyArea.bounds

    if (store.activeStudyArea.id !== 'world' && (lon < west || lon > east || lat < south || lat > north)) {
      const world = studyAreaRegistry.get('world')
      store.setActiveStudyArea(world)
      scientificRenderingEngine.setMaxBounds(undefined as any)
      eventBus.dispatch('StudyAreaChanged', world)
    }

    logger.info(`Navigating to query: ${item.label} [${lat}, ${lon}]`)

    scientificRenderingEngine.flyTo(lat, lon, 9)
    scientificRenderingEngine.setSelectionMarker(lat, lon)

    const coord = { latitude: lat, longitude: lon }
    store.setSelectedCoordinate(coord)
    store.setInfoPanelOpen(true)
    eventBus.dispatch('CoordinateSelected', coord)

    store.addHistory({ latitude: lat, longitude: lon, name: item.label.replace(/^(Bookmark|History|Go to Coordinate): /, '') } as any)

    await loadSoilObservationForCoordinate(coord, {
      closeSidebar: true,
      errorContext: 'Failed to retrieve soil observation after navigation:',
    })
    onSelect?.()
  }, [onSelect])

  const executeImmediateSearch = useCallback(async () => {
    const q = query.trim()
    if (!q) return

    if (activeIndex >= 0 && activeIndex < suggestions.length) {
      await handleSelect(suggestions[activeIndex])
      return
    }
    if (suggestions.length > 0 && !isSearching) {
      await handleSelect(suggestions[0])
      return
    }
    const coord = parseCoordinates(q)
    if (coord) {
      await handleSelect({
        id: 'coord-enter',
        label: `${coord.latitude.toFixed(4)}, ${coord.longitude.toFixed(4)}`,
        category: 'coordinate',
        coordinate: { lat: coord.latitude, lon: coord.longitude },
        score: 2.0,
      })
      return
    }
    if (q.length >= 2) {
      setIsSearching(true)
      setIsOpen(true)
      const fetched = await provider.current.search(q, activeStudyArea.bounds)
      const combined = deduplicateResults([...localSuggestions, ...fetched])
      setRemoteResults(fetched)
      setIsSearching(false)
      if (combined.length > 0) {
        await handleSelect(combined[0])
      }
    }
  }, [query, activeIndex, suggestions, isSearching, handleSelect, activeStudyArea.bounds, localSuggestions])

  const showDropdown = isOpen && (trimmedQuery.length >= 2 || suggestions.length > 0 || isSearching)

  // Keyboard navigation handler (works even on immediate Enter before debounce finishes)
  const handleKeyDown = useCallback((e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      setIsOpen(false)
      setActiveIndex(-1)
      return
    }

    if (e.key === 'Enter') {
      e.preventDefault()
      void executeImmediateSearch()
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
    }
  }, [isOpen, suggestions.length, executeImmediateSearch])

  const activeDescendantId =
    showDropdown && activeIndex >= 0 && activeIndex < suggestions.length
      ? `${listboxId}-option-${activeIndex}`
      : undefined

  const leftClass = sidebarOpen ? 'left-4' : 'left-16'
  return (
    <div ref={dropdownRef} className={isHeader ? 'relative w-full font-sans' : `absolute top-4 ${leftClass} z-20 w-80 font-sans transition-[left] duration-300`}>
      <div className="relative flex items-center bg-theme-panel border border-theme-border hover:border-teal-500/35 rounded-xl shadow-md transition-colors duration-300">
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
          <button
            type="button"
            onClick={() => void executeImmediateSearch()}
            aria-label="Run search"
            className="ml-2 p-1 rounded-md text-stone-900 dark:text-slate-300 hover:text-teal-700 dark:hover:text-teal-300 cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
            title="Search"
          >
            {isSearching ? (
              <Loader2 className="w-4 h-4 animate-spin text-teal-600 dark:text-teal-400" aria-hidden="true" />
            ) : (
              <Search className="w-4 h-4 stroke-[2] dark:stroke-[1.75]" aria-hidden="true" />
            )}
          </button>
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
          className="w-full bg-transparent border-none outline-none px-2.5 py-2.5 text-[13px] text-theme-text placeholder-theme-text-muted font-sans font-medium rounded-xl focus-visible:ring-2 focus-visible:ring-teal-500"
        />
        {query && (
          <button
            type="button"
            aria-label="Clear search query"
            onClick={() => {
              setQuery('')
              setRemoteResults([])
              setIsSearching(false)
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
            <>
              <ul id={listboxId} role="listbox" aria-label="Search suggestions" className="max-h-60 overflow-y-auto">
                {suggestions.map((item, idx) => {
                  const isActive = idx === activeIndex
                  return (
                    <li
                      key={item.id}
                      id={`${listboxId}-option-${idx}`}
                      role="option"
                      aria-selected={isActive}
                      onClick={() => void handleSelect(item)}
                      onMouseEnter={() => setActiveIndex(idx)}
                      className={`flex items-center justify-between gap-2 px-3.5 py-2.5 text-[13px] transition-colors cursor-pointer border-b border-theme-border-sec last:border-none ${
                        isActive ? 'bg-stone-900 text-white font-bold border-l-4 border-stone-700 dark:bg-teal-500/25 dark:text-teal-200' : 'text-theme-text-sec hover:bg-theme-btn-bg/50 hover:text-theme-text'
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        {item.category === 'coordinate' && <MapPin className="w-4 h-4 text-amber-700 dark:text-amber-400 stroke-[2] dark:stroke-[1.75] shrink-0" aria-hidden="true" />}
                        {item.category === 'bookmark' && <BookmarkIcon className="w-4 h-4 text-stone-900 dark:text-teal-400 stroke-[2] dark:stroke-[1.75] shrink-0" aria-hidden="true" />}
                        {item.category === 'history' && <History className="w-4 h-4 text-stone-700 dark:text-slate-300 stroke-[2] dark:stroke-[1.75] shrink-0" aria-hidden="true" />}
                        {item.category === 'location' && <MapPin className="w-4 h-4 text-stone-900 dark:text-sky-400 stroke-[2] dark:stroke-[1.75] shrink-0" aria-hidden="true" />}
                        <span className="leading-snug">{item.label}</span>
                      </div>
                      <span className={`text-[10px] font-mono shrink-0 ${isActive ? 'text-white/80 dark:text-teal-200/80' : 'text-theme-text-muted'}`}>
                        {item.coordinate.lat.toFixed(2)}, {item.coordinate.lon.toFixed(2)}
                      </span>
                    </li>
                  )
                })}
              </ul>
              {isSearching && (
                <div className="px-3 py-1.5 border-t border-theme-border-sec text-[11px] text-theme-text-muted flex items-center gap-1.5">
                  <Loader2 className="w-3 h-3 animate-spin text-teal-600 dark:text-teal-400" aria-hidden="true" />
                  <span>Searching worldwide places...</span>
                </div>
              )}
            </>
          ) : isSearching ? (
            <div id={listboxId} role="status" className="p-3 text-[13px] text-theme-text-muted flex items-center justify-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin text-teal-600 dark:text-teal-400" aria-hidden="true" />
              <span>Searching places...</span>
            </div>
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
    <div className={`absolute ${topOffset} left-4 z-20 flex flex-col gap-1.5 font-sans transition-[top] duration-300`}>
      <button
        type="button"
        onClick={handleZoomIn}
        aria-label="Zoom in"
        className="p-2.5 rounded-xl bg-theme-panel backdrop-blur-md border border-theme-border hover:border-teal-500/35 text-theme-text hover:text-teal-700 dark:hover:text-teal-300 shadow-md transition-colors cursor-pointer flex items-center justify-center h-10 w-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
        title="Zoom In"
      >
        <Plus className="w-4 h-4" aria-hidden="true" />
      </button>

      <button
        type="button"
        onClick={handleZoomOut}
        aria-label="Zoom out"
        className="p-2.5 rounded-xl bg-theme-panel backdrop-blur-md border border-theme-border hover:border-teal-500/35 text-theme-text hover:text-teal-700 dark:hover:text-teal-300 shadow-md transition-colors cursor-pointer flex items-center justify-center h-10 w-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
        title="Zoom Out"
      >
        <Minus className="w-4 h-4" aria-hidden="true" />
      </button>

      <button
        type="button"
        onClick={handleHome}
        aria-label="Reset map to home"
        className="p-2.5 rounded-xl bg-theme-panel backdrop-blur-md border border-theme-border hover:border-teal-500/35 text-theme-text hover:text-teal-700 dark:hover:text-teal-300 shadow-md transition-colors cursor-pointer flex items-center justify-center h-10 w-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
        title="Reset Map to Home"
      >
        <Home className="w-4 h-4" aria-hidden="true" />
      </button>
    </div>
  )
})
NavigationControls.displayName = 'NavigationControls'
