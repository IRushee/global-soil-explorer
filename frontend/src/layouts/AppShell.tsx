import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useGlobalStore } from '../store'
import { scientificRenderingEngine } from '../map/renderingEngine'
import { studyAreaRegistry } from '../services/studyArea'
import { logger } from '../utils/logger'
import { abortActiveObservationRequest, loadSoilObservationForCoordinate, soilApi } from '../api/client'
import { configService } from '../services/config'
import { Coordinate, SoilObservation, Command } from '../types'
import { eventBus } from '../utils/eventBus'
import { commandManager } from '../utils/commandBus'
import { SearchBox } from '../components/SearchAndNavigation'
import { MapHoverOverlay } from '../components/MapHoverOverlay'
import {
  Database,
  Bookmark as BookmarkIcon,
  Settings,
  Sun,
  Moon,
  User,
  Plus,
  Minus,
  Home,
  ChevronRight,
  ChevronLeft,
  Trash2,
  HelpCircle,
  Map as MapIcon,
  X,
  Copy,
  Share2,
  Download
} from 'lucide-react'

const ObservationSummary = lazy(() =>
  import('../components/ScientificPanelComponents').then((m) => ({ default: m.ObservationSummary }))
)
const ProfileSelector = lazy(() =>
  import('../components/ScientificPanelComponents').then((m) => ({ default: m.ProfileSelector }))
)
const LayerList = lazy(() =>
  import('../components/ScientificPanelComponents').then((m) => ({ default: m.LayerList }))
)
const ClassificationCard = lazy(() =>
  import('../components/ScientificPanelComponents').then((m) => ({ default: m.ClassificationCard }))
)
const BookmarksPanel = lazy(() =>
  import('../components/BookmarksPanel').then((m) => ({ default: m.BookmarksPanel }))
)
const LayerLegendPanel = lazy(() =>
  import('../components/LayerLegendPanel').then((m) => ({ default: m.LayerLegendPanel }))
)

// Basemap Metadata
const BASEMAPS = [
  { id: 'satellite', name: 'Satellite', desc: 'Satellite imagery', icon: '🌍' },
  { id: 'terrain', name: 'Terrain', desc: 'Physical relief', icon: '⛰️' },
  { id: 'streets', name: 'Streets', desc: 'Streets map', icon: '🗺️' }
]

interface SavedView {
  id: string
  name: string
  center: [number, number]
  zoom: number
  basemap: string
  visibleLayers: string[]
}

class SelectCoordinateCommand implements Command {
  id = 'SelectCoordinate'
  timestamp = Date.now()
  private previousProfileIndex: number
  private previousLayerIndex: number | null

  constructor(
    private coord: Coordinate,
    private previousCoord: Coordinate | null,
    private previousObs: SoilObservation | null,
    private selectFn: (coord: Coordinate | null, executeFetch: boolean) => Promise<void>
  ) {
    const store = useGlobalStore.getState()
    this.previousProfileIndex = store.activeProfileIndex
    this.previousLayerIndex = store.activeLayerIndex
  }

  async execute() {
    await this.selectFn(this.coord, true)
  }

  async undo() {
    await this.selectFn(this.previousCoord, false)
    const store = useGlobalStore.getState()
    store.setActiveObservation(this.previousObs)
    store.setActiveProfileIndex(this.previousProfileIndex)
    store.setActiveLayerIndex(this.previousLayerIndex)
  }
}

const PanelLazyFallback = (
  <div className="p-4 flex items-center justify-center text-[12px] text-theme-text-muted">
    Loading panel...
  </div>
)

export const AppShell: React.FC = () => {
  const mapContainerRef = useRef<HTMLDivElement>(null)
  const basemapContainerRef = useRef<HTMLDivElement>(null)
  const registeredLayerIdsRef = useRef<Set<string>>(new Set())
  const prevStudyAreaIdRef = useRef<string | null>(null)
  const wasResizingRef = useRef(false)
  const [mapReadyGen, setMapReadyGen] = useState(0)

  const {
    isInitialized,
    sidebarOpen,
    infoPanelOpen,
    activeStudyArea,
    activeDatasetId,
    selectedCoordinate,
    activeObservation,
    loading,
    error,
    basemap,
    activeProfileIndex,
    activeLayerIndex,
  } = useGlobalStore(
    useShallow((s) => ({
      isInitialized: s.isInitialized,
      sidebarOpen: s.sidebarOpen,
      infoPanelOpen: s.infoPanelOpen,
      activeStudyArea: s.activeStudyArea,
      activeDatasetId: s.activeDatasetId,
      selectedCoordinate: s.selectedCoordinate,
      activeObservation: s.activeObservation,
      loading: s.loading,
      error: s.error,
      basemap: s.basemap,
      activeProfileIndex: s.activeProfileIndex,
      activeLayerIndex: s.activeLayerIndex,
    }))
  )

  // Toast notification state
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'info' | 'error' } | null>(null)

  const showToast = useCallback((message: string, type: 'success' | 'info' | 'error' = 'success') => {
    setToast({ message, type })
  }, [])

  useEffect(() => {
    if (toast) {
      const timer = setTimeout(() => setToast(null), 3000)
      return () => clearTimeout(timer)
    }
  }, [toast])

  // Theme state
  const [theme, setTheme] = useState(() => {
    return localStorage.getItem('gse_theme') || 'light'
  })

  // Panel widths states (resizing specifications)
  const [rightPanelWidth, setRightPanelWidth] = useState(() => {
    const saved = localStorage.getItem('gse_right_panel_width')
    return saved ? parseInt(saved, 10) : 384
  })
  const [leftPanelWidth, setLeftPanelWidth] = useState(() => {
    const saved = localStorage.getItem('gse_left_panel_width')
    return saved ? parseInt(saved, 10) : 272
  })
  const [isResizingLeft, setIsResizingLeft] = useState(false)
  const [isResizingRight, setIsResizingRight] = useState(false)

  // Active dock tab ("Explorer" matches the sidebar tab label)
  const [activeTab, setActiveTab] = useState<'data' | 'workspace' | 'settings'>(() => {
    return (localStorage.getItem('gse_active_tab') as any) || 'data'
  })

  // Basemap gallery popover state
  const [isBasemapGalleryOpen, setIsBasemapGalleryOpen] = useState(false)

  // Saved Views inside Workspace
  const [savedViews, setSavedViews] = useState<SavedView[]>(() => {
    const saved = localStorage.getItem('gse_saved_views')
    return saved ? JSON.parse(saved) : []
  })

  // Settings tab preferences
  const [depthUnits, setDepthUnits] = useState(() => localStorage.getItem('gse_units') || 'metric')
  const [coordFormat, setCoordFormat] = useState(() => localStorage.getItem('gse_coord_format') || 'decimal')

  const studyAreaIds = useMemo(() => studyAreaRegistry.list(), [])

  // Synchronize Theme class on root element
  useEffect(() => {
    const root = document.documentElement
    root.classList.remove('dark', 'high-contrast')
    if (theme === 'dark') {
      root.classList.add('dark')
    } else if (theme === 'high-contrast') {
      root.classList.add('dark', 'high-contrast')
    }
    localStorage.setItem('gse_theme', theme)
  }, [theme])

  useEffect(() => {
    localStorage.setItem('gse_units', depthUnits)
  }, [depthUnits])

  useEffect(() => {
    localStorage.setItem('gse_coord_format', coordFormat)
  }, [coordFormat])

  const handleRightPanelMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault()
    setIsResizingRight(true)
    const startX = e.clientX
    const startWidth = rightPanelWidth
    let latestWidth = startWidth
    const handleMouseMove = (moveEvent: MouseEvent) => {
      latestWidth = Math.max(320, Math.min(520, startWidth - (moveEvent.clientX - startX)))
      setRightPanelWidth(latestWidth)
    }
    const handleMouseUp = () => {
      setIsResizingRight(false)
      localStorage.setItem('gse_right_panel_width', String(latestWidth))
      document.removeEventListener('mousemove', handleMouseMove)
      document.removeEventListener('mouseup', handleMouseUp)
    }
    document.addEventListener('mousemove', handleMouseMove)
    document.addEventListener('mouseup', handleMouseUp)
  }, [rightPanelWidth])

  const handleLeftPanelMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault()
    setIsResizingLeft(true)
    const startX = e.clientX
    const startWidth = leftPanelWidth
    let latestWidth = startWidth
    const handleMouseMove = (moveEvent: MouseEvent) => {
      latestWidth = Math.max(200, Math.min(500, startWidth + (moveEvent.clientX - startX)))
      setLeftPanelWidth(latestWidth)
    }
    const handleMouseUp = () => {
      setIsResizingLeft(false)
      localStorage.setItem('gse_left_panel_width', String(latestWidth))
      document.removeEventListener('mousemove', handleMouseMove)
      document.removeEventListener('mouseup', handleMouseUp)
    }
    document.addEventListener('mousemove', handleMouseMove)
    document.addEventListener('mouseup', handleMouseUp)
  }, [leftPanelWidth])

  // Restore state from URL and localStorage on initial mount
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const urlLat = parseFloat(params.get('lat') || '')
    const urlLon = parseFloat(params.get('lon') || '')
    const urlZoom = parseFloat(params.get('zoom') || '')

    const store = useGlobalStore.getState()

    const savedSidebarOpen = localStorage.getItem('gse_sidebar_open') === 'true'
    const savedInfoPanelOpen = localStorage.getItem('gse_info_panel_open') !== 'false'
    store.setSidebarOpen(savedSidebarOpen)
    store.setInfoPanelOpen(savedInfoPanelOpen)

    const savedStudyAreaId = localStorage.getItem('gse_active_study_area_id')
    if (savedStudyAreaId) {
      const area = studyAreaRegistry.get(savedStudyAreaId)
      if (area) {
        store.setActiveStudyArea(area)
        eventBus.dispatch('StudyAreaChanged', area)
      }
    }

    const savedDatasetId = localStorage.getItem('gse_active_dataset_id')
    if (savedDatasetId) {
      store.setActiveDatasetId(savedDatasetId)
      eventBus.dispatch('DatasetChanged', savedDatasetId)
    }

    const savedBasemap = localStorage.getItem('gse_active_basemap')
    if (savedBasemap) {
      store.setBasemap(savedBasemap)
    }

    if (!isNaN(urlLat) && !isNaN(urlLon)) {
      store.setCenter([urlLon, urlLat])
    }
    if (!isNaN(urlZoom)) {
      store.setZoom(urlZoom)
    }

    const selectedLat = parseFloat(params.get('selected_lat') || '')
    const selectedLon = parseFloat(params.get('selected_lon') || '')
    let initialTimer: ReturnType<typeof setTimeout> | null = null
    if (!isNaN(selectedLat) && !isNaN(selectedLon)) {
      const coord = { latitude: selectedLat, longitude: selectedLon }
      initialTimer = setTimeout(() => {
        store.setSelectedCoordinate(coord)
        eventBus.dispatch('CoordinateSelected', coord)
        scientificRenderingEngine.setSelectionMarker(selectedLat, selectedLon)
        loadSoilObservationForCoordinate(coord, {
          closeSidebar: true,
          errorContext: 'Failed to restore soil observation from URL:',
        })
      }, 500)
    }

    return () => {
      if (initialTimer) clearTimeout(initialTimer)
      abortActiveObservationRequest()
    }
  }, [])

  // Synchronize URL with state via store subscription (debounced, avoids AppShell re-renders on pan/zoom)
  useEffect(() => {
    let debounceTimer: ReturnType<typeof setTimeout> | null = null
    let prevSearch = window.location.search

    const syncUrl = () => {
      const { center, zoom, selectedCoordinate: selCoord } = useGlobalStore.getState()
      const params = new URLSearchParams()
      params.set('lat', center[1].toFixed(5))
      params.set('lon', center[0].toFixed(5))
      params.set('zoom', zoom.toFixed(1))

      if (selCoord) {
        params.set('selected_lat', selCoord.latitude.toFixed(5))
        params.set('selected_lon', selCoord.longitude.toFixed(5))
      }

      const nextSearch = `?${params.toString()}`
      if (nextSearch !== prevSearch) {
        prevSearch = nextSearch
        window.history.replaceState(null, '', `${window.location.pathname}${nextSearch}`)
      }
    }

    syncUrl()

    const unsubscribe = useGlobalStore.subscribe((state, prevState) => {
      if (
        state.center !== prevState.center ||
        state.zoom !== prevState.zoom ||
        state.selectedCoordinate !== prevState.selectedCoordinate
      ) {
        if (debounceTimer) clearTimeout(debounceTimer)
        debounceTimer = setTimeout(syncUrl, 150)
      }
    })

    return () => {
      if (debounceTimer) clearTimeout(debounceTimer)
      unsubscribe()
    }
  }, [])

  useEffect(() => {
    localStorage.setItem('gse_sidebar_open', String(sidebarOpen))
  }, [sidebarOpen])

  useEffect(() => {
    localStorage.setItem('gse_info_panel_open', String(infoPanelOpen))
  }, [infoPanelOpen])

  useEffect(() => {
    localStorage.setItem('gse_active_tab', activeTab)
  }, [activeTab])

  useEffect(() => {
    if (activeStudyArea) {
      localStorage.setItem('gse_active_study_area_id', activeStudyArea.id)
    }
  }, [activeStudyArea])

  useEffect(() => {
    if (activeDatasetId) {
      localStorage.setItem('gse_active_dataset_id', activeDatasetId)
    }
  }, [activeDatasetId])

  useEffect(() => {
    if (basemap) {
      localStorage.setItem('gse_active_basemap', basemap)
    }
  }, [basemap])

  // Close floating popovers on outside click / Escape
  useEffect(() => {
    const handleOutsideClick = (e: MouseEvent) => {
      if (basemapContainerRef.current && !basemapContainerRef.current.contains(e.target as Node)) {
        setIsBasemapGalleryOpen(false)
      }
    }

    const handleEscapeKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsBasemapGalleryOpen(false)
        useGlobalStore.getState().setSidebarOpen(false)
      }
    }

    document.addEventListener('mousedown', handleOutsideClick)
    document.addEventListener('keydown', handleEscapeKey)
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick)
      document.removeEventListener('keydown', handleEscapeKey)
    }
  }, [])

  // Stable map click handler
  const handleMapClick = useCallback(async (e: any) => {
    const coord = e.coordinate
    const store = useGlobalStore.getState()

    const cmd = new SelectCoordinateCommand(
      coord,
      store.selectedCoordinate,
      store.activeObservation,
      async (selectedCoord, executeFetch) => {
        const s = useGlobalStore.getState()
        s.setSelectedCoordinate(selectedCoord)
        if (selectedCoord) {
          eventBus.dispatch('CoordinateSelected', selectedCoord)
          if (executeFetch) {
            await loadSoilObservationForCoordinate(selectedCoord, {
              closeSidebar: true,
              errorContext: 'Failed to retrieve soil observation:',
            })
          }
        } else {
          abortActiveObservationRequest()
          s.setActiveObservation(null)
        }
      }
    )

    commandManager.executeCommand(cmd)
  }, [])

  const handleMapMoveEnd = useCallback(() => {
    const newCenter = scientificRenderingEngine.getCenter()
    const newZoom = scientificRenderingEngine.getZoom()
    const store = useGlobalStore.getState()
    if (newCenter) {
      store.setCenter(newCenter)
    }
    if (newZoom !== null) {
      store.setZoom(newZoom)
    }
  }, [])

  // Initialize Map wrapper once
  useEffect(() => {
    if (mapContainerRef.current) {
      try {
        const initial = useGlobalStore.getState()
        scientificRenderingEngine.initialize('map-canvas-container', {
          container: 'map-canvas-container',
          style: initial.basemap,
          center: initial.center,
          zoom: initial.zoom,
          maxBounds: initial.activeStudyArea.bounds,
        })
        initial.setInitialized(true)
        setMapReadyGen((g) => g + 1)
        logger.info('Map wrapper initialized inside AppShell layout')

        scientificRenderingEngine.on('click', handleMapClick)
        scientificRenderingEngine.on('moveend', handleMapMoveEnd)
        scientificRenderingEngine.on('zoomend', handleMapMoveEnd)

        // Warm serverless backend and prefetch lazy results panel before first map click
        soilApi.warmUp()
        const prefetchPanel = () => {
          void import('../components/ScientificPanelComponents')
        }
        if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
          ;(window as Window & { requestIdleCallback: (cb: () => void) => number }).requestIdleCallback(prefetchPanel)
        } else {
          setTimeout(prefetchPanel, 100)
        }
      } catch (err) {
        logger.error('AppShell failed to load Map engine:', err)
      }
    }

    return () => {
      registeredLayerIdsRef.current.clear()
      prevStudyAreaIdRef.current = null
      scientificRenderingEngine.off('click', handleMapClick)
      scientificRenderingEngine.off('moveend', handleMapMoveEnd)
      scientificRenderingEngine.off('zoomend', handleMapMoveEnd)
      scientificRenderingEngine.destroy()
      useGlobalStore.getState().setInitialized(false)
      logger.info('Map wrapper destroyed on AppShell unmount')
    }
  }, [handleMapClick, handleMapMoveEnd])

  // Manage selection indicator marker
  useEffect(() => {
    if (isInitialized) {
      if (selectedCoordinate) {
        scientificRenderingEngine.setSelectionMarker(selectedCoordinate.latitude, selectedCoordinate.longitude)
      } else {
        scientificRenderingEngine.setSelectionMarker(null, null)
      }
    }
  }, [selectedCoordinate, isInitialized])

  // Manage cursor feedback
  useEffect(() => {
    if (isInitialized) {
      scientificRenderingEngine.setCursor(loading ? 'wait' : 'pointer')
    }
  }, [loading, isInitialized])

  // Trigger map resize when sidebar or infoPanel toggles (accounts for 300ms CSS transition)
  useEffect(() => {
    if (isInitialized) {
      scientificRenderingEngine.resize()
      const timer = setTimeout(() => {
        scientificRenderingEngine.resize()
      }, 310)
      return () => clearTimeout(timer)
    }
  }, [sidebarOpen, infoPanelOpen, isInitialized])

  // Defer map resize until panel drag-resizing finishes (avoids 60fps resize thrashing)
  useEffect(() => {
    if (isResizingLeft || isResizingRight) {
      wasResizingRef.current = true
      return
    }
    if (!isInitialized || !wasResizingRef.current) return
    wasResizingRef.current = false
    const timer = setTimeout(() => {
      scientificRenderingEngine.resize()
    }, 50)
    return () => clearTimeout(timer)
  }, [isResizingLeft, isResizingRight, rightPanelWidth, leftPanelWidth, isInitialized])

  // Register newly added overlays on the Map renderer without re-rendering AppShell on opacity/visibility ticks
  useEffect(() => {
    if (!isInitialized) return

    const syncNewLayers = (layers: ReturnType<typeof useGlobalStore.getState>['overlays']) => {
      const config = configService.get()
      layers.forEach((layer) => {
        if (registeredLayerIdsRef.current.has(layer.id)) return
        try {
          const resolvedLayer = {
            ...layer,
            sourceUrl: layer.sourceUrl && layer.sourceUrl.startsWith('/') && !layer.sourceUrl.startsWith('//')
              ? `${config.apiBaseUrl}${layer.sourceUrl}`
              : layer.sourceUrl
          }
          scientificRenderingEngine.addLayer(resolvedLayer)
          registeredLayerIdsRef.current.add(layer.id)
        } catch (err) {
          logger.warn(`Failed to sync layer ${layer.id}:`, err)
        }
      })
    }

    syncNewLayers(useGlobalStore.getState().overlays)

    return useGlobalStore.subscribe((state, prevState) => {
      if (state.overlays !== prevState.overlays) {
        syncNewLayers(state.overlays)
      }
    })
  }, [isInitialized])

  // Synchronize active study area bounds to global window and re-register visible/materialized tile layers when study area changes
  useEffect(() => {
    if (!activeStudyArea) return
    ;(window as any).gseActiveStudyAreaBounds = activeStudyArea.bounds
    if (!isInitialized) return

    if (prevStudyAreaIdRef.current === null) {
      prevStudyAreaIdRef.current = activeStudyArea.id
      return
    }
    if (prevStudyAreaIdRef.current === activeStudyArea.id) {
      return
    }
    prevStudyAreaIdRef.current = activeStudyArea.id

    const config = configService.get()
    const currentOverlays = useGlobalStore.getState().overlays
    currentOverlays.forEach((layer) => {
      const resolvedLayer = {
        ...layer,
        sourceUrl: layer.sourceUrl && layer.sourceUrl.startsWith('/') && !layer.sourceUrl.startsWith('//')
          ? `${config.apiBaseUrl}${layer.sourceUrl}`
          : layer.sourceUrl
      }
      const isMaterialized = layer.visible || scientificRenderingEngine.hasMapLayer(layer.id)
      if (isMaterialized && resolvedLayer.sourceUrl && resolvedLayer.sourceUrl.includes('/tiles/')) {
        try {
          scientificRenderingEngine.unregisterLayer(resolvedLayer.id)
          scientificRenderingEngine.registerLayer(resolvedLayer)
          registeredLayerIdsRef.current.add(resolvedLayer.id)
        } catch (err) {
          logger.warn(`Failed to re-register layer ${layer.id} on bounds change:`, err)
        }
      }
    })
  }, [activeStudyArea, isInitialized])

  const handleStudyAreaChange = useCallback((e: React.ChangeEvent<HTMLSelectElement>) => {
    const areaId = e.target.value
    const area = studyAreaRegistry.get(areaId)
    const store = useGlobalStore.getState()
    store.setActiveStudyArea(area)
    eventBus.dispatch('StudyAreaChanged', area)

    const defaultBm = area.availableBasemaps[0] || 'satellite'
    store.setBasemap(defaultBm)
    scientificRenderingEngine.setBasemapStyle(defaultBm)
    eventBus.dispatch('BasemapChanged', defaultBm)

    scientificRenderingEngine.setMaxBounds(area.bounds)

    const lat = (area.bounds[0][1] + area.bounds[1][1]) / 2
    const lon = (area.bounds[0][0] + area.bounds[1][0]) / 2
    scientificRenderingEngine.setCenter(lat, lon)
    scientificRenderingEngine.setZoom(area.defaultZoom)
  }, [])

  const handleDatasetChange = useCallback((e: React.ChangeEvent<HTMLSelectElement>) => {
    const ds = e.target.value
    useGlobalStore.getState().setActiveDatasetId(ds)
    eventBus.dispatch('DatasetChanged', ds)
  }, [])

  const handleTabClick = useCallback((tab: 'data' | 'workspace' | 'settings') => {
    const store = useGlobalStore.getState()
    if (store.sidebarOpen && activeTab === tab) {
      store.setSidebarOpen(false)
    } else {
      setActiveTab(tab)
      store.setSidebarOpen(true)
    }
  }, [activeTab])

  // Saved Views Logic
  const handleSaveView = useCallback(() => {
    const store = useGlobalStore.getState()
    const currentCenter = scientificRenderingEngine.getCenter() || store.center
    const currentZoom = scientificRenderingEngine.getZoom() || store.zoom
    const currentBasemap = store.basemap
    const visibleLayerIds = store.overlays.filter((l) => l.visible).map((l) => l.id)

    setSavedViews((prev) => {
      const newView: SavedView = {
        id: `view-${Date.now()}`,
        name: `View ${prev.length + 1} (${currentCenter[1].toFixed(2)}, ${currentCenter[0].toFixed(2)})`,
        center: currentCenter,
        zoom: currentZoom,
        basemap: currentBasemap,
        visibleLayers: visibleLayerIds
      }
      const updated = [...prev, newView]
      localStorage.setItem('gse_saved_views', JSON.stringify(updated))
      return updated
    })
  }, [])

  const handleLoadView = useCallback((view: SavedView) => {
    const store = useGlobalStore.getState()
    scientificRenderingEngine.flyTo(view.center[1], view.center[0], view.zoom)
    store.setCenter(view.center)
    store.setZoom(view.zoom)

    store.setBasemap(view.basemap)
    scientificRenderingEngine.setBasemapStyle(view.basemap)
    eventBus.dispatch('BasemapChanged', view.basemap)

    const updatedOverlays = store.overlays.map((l) => {
      const isVisible = view.visibleLayers.includes(l.id)
      try {
        scientificRenderingEngine.updateLayer(l.id, { visible: isVisible })
      } catch (err) {
        logger.debug('Failed to update layer visibility', err)
      }
      return { ...l, visible: isVisible }
    })
    store.setOverlays(updatedOverlays)
  }, [])

  const handleDeleteView = useCallback((id: string, e: React.MouseEvent) => {
    e.stopPropagation()
    setSavedViews((prev) => {
      const updated = prev.filter((v) => v.id !== id)
      localStorage.setItem('gse_saved_views', JSON.stringify(updated))
      return updated
    })
  }, [])

  // Floating Contextual Action Chips handlers
  const handleCopyCoordinates = useCallback(() => {
    if (selectedCoordinate) {
      const coordsText = `${selectedCoordinate.latitude.toFixed(5)}, ${selectedCoordinate.longitude.toFixed(5)}`
      navigator.clipboard.writeText(coordsText)
      showToast(`Coordinates copied: ${coordsText}`, 'success')
    }
  }, [selectedCoordinate, showToast])

  const handleShareObservation = useCallback(() => {
    const shareUrl = window.location.href
    navigator.clipboard.writeText(shareUrl)
    showToast('Observation link copied to clipboard', 'success')
  }, [showToast])

  const handleExportObservation = useCallback(() => {
    if (activeObservation) {
      const dataStr = 'data:text/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(activeObservation, null, 2))
      const downloadAnchor = document.createElement('a')
      downloadAnchor.setAttribute('href', dataStr)
      downloadAnchor.setAttribute('download', `soil_observation_${selectedCoordinate?.latitude.toFixed(4)}_${selectedCoordinate?.longitude.toFixed(4)}.json`)
      document.body.appendChild(downloadAnchor)
      downloadAnchor.click()
      downloadAnchor.remove()
      showToast('Observation exported successfully as JSON', 'success')
    }
  }, [activeObservation, selectedCoordinate, showToast])

  const handleHomeReset = useCallback(() => {
    const store = useGlobalStore.getState()
    if (activeStudyArea.id === 'world') {
      scientificRenderingEngine.flyTo(20, 0, 2.2)
    } else {
      const leftPadding = sidebarOpen ? 64 + leftPanelWidth + 20 : 50
      const rightPadding = infoPanelOpen ? 16 + rightPanelWidth + 20 : 50
      scientificRenderingEngine.fitBounds(activeStudyArea.bounds, {
        padding: { top: 80, bottom: 80, left: leftPadding, right: rightPadding },
        duration: 1200
      })
    }

    abortActiveObservationRequest()
    scientificRenderingEngine.setSelectionMarker(null, null)
    store.setSelectedCoordinate(null)
    store.setActiveObservation(null)
    store.setSidebarOpen(false)
    store.setInfoPanelOpen(true)
  }, [activeStudyArea, sidebarOpen, leftPanelWidth, infoPanelOpen, rightPanelWidth])

  const handleZoomIn = useCallback(() => {
    const z = scientificRenderingEngine.getZoom()
    if (z !== null) scientificRenderingEngine.setZoom(Math.min(z + 1, 18))
  }, [])

  const handleZoomOut = useCallback(() => {
    const z = scientificRenderingEngine.getZoom()
    if (z !== null) scientificRenderingEngine.setZoom(Math.max(z - 1, 1))
  }, [])

  const handleProfileChange = useCallback((idx: number) => {
    const store = useGlobalStore.getState()
    const profiles = store.activeObservation?.profiles || []
    store.setActiveProfileIndex(idx)
    store.setActiveLayerIndex(profiles[idx]?.layers?.length ? 0 : null)
  }, [])

  const handleLayerSelect = useCallback((idx: number | null) => {
    useGlobalStore.getState().setActiveLayerIndex(idx)
  }, [])

  const renderScientificProfile = () => {
    if (!selectedCoordinate) {
      return (
        <div className="flex-1 p-5 text-theme-text-sec text-[13px] flex flex-col gap-4 overflow-y-auto font-sans leading-relaxed select-none">
          <div className="flex flex-col gap-1.5 pb-3 border-b border-theme-border">
            <h3 className="text-[15px] font-bold text-theme-text bg-gradient-to-r from-teal-500 to-cyan-500 dark:from-teal-400 dark:to-cyan-400 bg-clip-text text-transparent">
              Welcome to Global Soil Explorer
            </h3>
            <p className="text-[13px] text-theme-text-muted">
              An open-source Web GIS platform for exploring soil datasets and scientific characteristics.
            </p>
          </div>

          <div className="flex flex-col gap-3">
            <span className="text-[12px] font-bold text-theme-text-muted uppercase tracking-wider">How to get started:</span>

            <div className="flex gap-2.5 items-start p-2.5 rounded-xl bg-theme-card border border-theme-border">
              <div className="flex items-center justify-center w-5 h-5 rounded-full bg-teal-500/15 text-teal-800 dark:text-teal-300 border border-teal-600/30 dark:border-teal-500/30 font-bold font-mono text-[12px] shrink-0 mt-0.5">
                1
              </div>
              <div className="flex flex-col gap-0.5">
                <span className="font-semibold text-theme-text">Select a Location</span>
                <span className="text-[13px] text-theme-text-sec">Click any point on the map, or use the search box in the top-left to query coordinates.</span>
              </div>
            </div>

            <div className="flex gap-2.5 items-start p-2.5 rounded-xl bg-theme-card border border-theme-border">
              <div className="flex items-center justify-center w-5 h-5 rounded-full bg-teal-555/15 text-teal-655 dark:text-teal-400 border border-teal-500/30 font-bold font-mono text-[12px] shrink-0 mt-0.5">
                2
              </div>
              <div className="flex flex-col gap-0.5">
                <span className="font-semibold text-theme-text">View Soil Horizons</span>
                <span className="text-[13px] text-theme-text-sec">Soil profiles are split into depth layers (horizons). Click a horizon card to reveal chemical and physical properties.</span>
              </div>
            </div>

            <div className="flex gap-2.5 items-start p-2.5 rounded-xl bg-theme-card border border-theme-border">
              <div className="flex items-center justify-center w-5 h-5 rounded-full bg-teal-555/15 text-teal-655 dark:text-teal-400 border border-teal-500/30 font-bold font-mono text-[12px] shrink-0 mt-0.5">
                3
              </div>
              <div className="flex flex-col gap-0.5">
                <span className="font-semibold text-theme-text">Explore Interactive Glossary</span>
                <span className="text-[13px] text-theme-text-sec">Click on any soil measurement (like pH, Base Saturation, or Organic Carbon) in the properties table to view its definition.</span>
              </div>
            </div>
          </div>

          <div className="mt-2 p-3 rounded-xl border border-theme-border bg-theme-btn-bg/35 text-[13px] text-theme-text-muted">
            <span className="font-semibold text-theme-text block mb-1">💡 Pro-Tip</span>
            You can configure the active <strong className="text-theme-text">Study Area</strong> or active <strong className="text-theme-text">Dataset</strong> in the left <strong className="text-theme-text">Data</strong> panel.
          </div>
        </div>
      )
    }

    if (loading && !activeObservation) {
      return (
        <div className="flex-1 p-6 text-theme-text-sec text-[15px] flex flex-col items-center justify-center gap-4 font-sans">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-teal-500"></div>
          <p className="text-theme-text-sec font-medium">Loading soil profile...</p>
        </div>
      )
    }

    if (error && !activeObservation) {
      const displayMsg = error.includes('Network Error') || error.includes('Failed to fetch') || error.includes('ERR_CONNECTION_REFUSED') || error.includes('AxiosError')
        ? 'Unable to connect to the soil dataset service. Please check your network connection or ensure the server is running.'
        : error

      return (
        <div className="flex-1 p-6 text-theme-text-sec text-[15px] flex flex-col gap-4 overflow-y-auto font-sans">
          <div className="bg-red-950/20 border border-red-900/50 p-4 rounded-xl text-[13px] text-red-650 dark:text-red-400">
            <span className="font-semibold block mb-1 font-sans">Data Query Status:</span>
            <p className="leading-relaxed">{displayMsg}</p>
          </div>
        </div>
      )
    }

    if (!activeObservation && !loading) {
      return (
        <div className="flex-1 p-6 text-theme-text-sec text-[15px] flex flex-col gap-4 overflow-y-auto font-sans">
          <p className="italic text-[13px] text-theme-text-muted leading-relaxed">
            Water or Unmapped Land. No soil profile is available for this coordinate.
          </p>
        </div>
      )
    }

    const obs = activeObservation || { profiles: [] }
    const profiles = obs.profiles || []
    const activeProfile = profiles[activeProfileIndex] || profiles[0]

    return (
      <div className="flex-1 p-5 text-theme-text-sec text-[15px] flex flex-col gap-5 overflow-y-auto select-none relative">
        {error && activeObservation && (
          <div className="bg-red-950/20 border border-red-900/50 p-3 rounded-xl text-[13px] text-red-650 dark:text-red-400">
            <span className="font-semibold block font-sans">Data Refresh Alert:</span>
            <p className="leading-relaxed mt-0.5">
              {error.includes('Network Error') || error.includes('Failed to fetch') || error.includes('ERR_CONNECTION_REFUSED') || error.includes('AxiosError')
                ? 'Unable to refresh soil observation due to a network connectivity issue.'
                : error}
            </p>
          </div>
        )}

        <Suspense fallback={PanelLazyFallback}>
          {activeObservation && (
            <ObservationSummary
              observation={activeObservation}
              selectedCoordinate={selectedCoordinate}
              datasetId={activeDatasetId}
            />
          )}

          {profiles.length > 0 && (
            <ProfileSelector
              profiles={profiles}
              activeIndex={activeProfileIndex}
              onChange={handleProfileChange}
            />
          )}

          {activeProfile ? (
            <div className="flex flex-col gap-4">
              <ClassificationCard profile={activeProfile} />

              <LayerList
                layers={activeProfile.layers || []}
                activeLayerIndex={activeLayerIndex}
                onLayerSelect={handleLayerSelect}
              />
            </div>
          ) : (
            !loading && <div className="text-[13px] text-theme-text-muted italic">No profile data available.</div>
          )}
        </Suspense>
      </div>
    )
  }

  const renderSidebarContent = () => {
    switch (activeTab) {
      case 'data': {
        return (
          <div className="flex flex-col gap-4 text-[13px] text-theme-text-sec font-sans select-none">
            {/* Study Area Selection Selector */}
            <div className="flex flex-col gap-2.5 p-3 rounded-xl border border-theme-border bg-theme-card">
              <span className="font-bold text-theme-text uppercase tracking-wider text-[13px] border-b border-theme-border/40 pb-1">
                Study Area Selection
              </span>
              <div className="flex flex-col gap-1">
                <label className="text-[13px] text-theme-text-muted font-medium">Select Active Region:</label>
                <select
                  value={activeStudyArea.id}
                  onChange={handleStudyAreaChange}
                  className="w-full bg-theme-btn-bg border border-theme-border hover:border-teal-500/30 px-2 py-1.5 rounded-lg text-theme-text text-[13px] outline-none transition-all cursor-pointer font-sans"
                >
                  {studyAreaIds.map((areaId) => {
                    const area = studyAreaRegistry.get(areaId)
                    return (
                      <option key={areaId} value={areaId} className="bg-theme-bg text-theme-text">
                        {area.name}
                      </option>
                    )
                  })}
                </select>
              </div>
            </div>

            {/* Dataset Selection Selector - Hidden if only 1 exists */}
            {activeStudyArea.availableDatasets.length > 1 && (
              <div className="flex flex-col gap-2.5 p-3 rounded-xl border border-theme-border bg-theme-card">
                <span className="font-bold text-theme-text uppercase tracking-wider text-[13px] border-b border-theme-border/40 pb-1">
                  Dataset Selection
                </span>
                <div className="flex flex-col gap-1">
                  <label className="text-[13px] text-theme-text-muted font-medium">Select Active Schema:</label>
                  <select
                    value={activeDatasetId}
                    onChange={handleDatasetChange}
                    className="w-full bg-theme-btn-bg border border-theme-border hover:border-teal-500/30 px-2 py-1.5 rounded-lg text-theme-text text-[13px] outline-none transition-all cursor-pointer font-sans"
                  >
                    {activeStudyArea.availableDatasets.map((ds) => (
                      <option key={ds} value={ds} className="bg-theme-bg text-theme-text">
                        {ds.toUpperCase()}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            )}

            {/* Thematic Overlays & Legends */}
            <div className="border border-theme-border bg-theme-card p-3.5 rounded-xl shadow-premium">
              <Suspense fallback={PanelLazyFallback}>
                <LayerLegendPanel />
              </Suspense>
            </div>

            {/* Future Data Providers & Plugins */}
            <div className="border border-theme-border border-dashed bg-theme-card/30 p-3 rounded-xl flex flex-col gap-1 opacity-50 select-none">
              <span className="font-semibold text-theme-text-muted uppercase tracking-wider text-[13px]">Data Providers & Plugins</span>
              <span className="text-[13px] italic text-theme-text-muted font-medium">Register custom WMS/WFS or NetCDF adapters in future.</span>
            </div>
          </div>
        )
      }
      case 'workspace':
        return (
          <div className="flex flex-col gap-4.5 font-sans">
            <Suspense fallback={PanelLazyFallback}>
              <BookmarksPanel />
            </Suspense>

            {/* Saved Views Panel */}
            <div className="border border-theme-border bg-theme-card p-3 rounded-xl flex flex-col gap-2.5 text-[13px]">
              <div className="flex justify-between items-center border-b border-theme-border-sec pb-1 select-none">
                <span className="font-semibold text-theme-text uppercase tracking-wider text-[13px]">Saved Views</span>
                <button
                  onClick={handleSaveView}
                  className="text-[13px] px-2 py-1 rounded bg-stone-900 text-white font-bold dark:bg-teal-500/20 dark:text-teal-300 transition-colors cursor-pointer"
                >
                  Capture View
                </button>
              </div>

              {savedViews.length > 0 ? (
                <ul className="flex flex-col gap-1 max-h-36 overflow-y-auto pr-1">
                  {savedViews.map((v) => (
                    <li
                      key={v.id}
                      onClick={() => handleLoadView(v)}
                      className="flex items-center justify-between gap-2 p-1.5 rounded bg-theme-btn-bg/40 border border-theme-border hover:border-theme-border/80 cursor-pointer text-[12px]"
                    >
                      <span className="font-medium text-theme-text-sec hover:text-theme-text truncate flex-1" title={v.name}>
                        {v.name}
                      </span>
                      <button
                        onClick={(e) => handleDeleteView(v.id, e)}
                        className="p-0.5 text-stone-700 hover:text-red-600 dark:text-slate-300 shrink-0 cursor-pointer"
                        title="Delete View"
                      >
                        <Trash2 className="w-3.5 h-3.5 stroke-[2]" />
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="text-theme-text-muted italic text-[12px] text-center p-1 select-none">
                  No views saved. Click capture to save active zoom and basemap configuration.
                </div>
              )}
            </div>

            {/* Future Saved Projects */}
            <div className="border border-theme-border bg-theme-card/50 p-3 rounded-xl flex flex-col gap-1 opacity-50 select-none">
              <span className="font-semibold text-theme-text-muted uppercase tracking-wider text-[13px]">Saved Projects</span>
              <span className="text-[13px] italic text-theme-text-muted font-medium">Cloud synchronization is coming soon.</span>
            </div>
          </div>
        )

      case 'settings':
        return (
          <div className="flex flex-col gap-3.5 text-[13px] text-theme-text-sec font-sans select-none">
            <div className="flex flex-col gap-2 p-3 border border-theme-border bg-theme-card rounded-xl">
              <span className="font-bold text-theme-text uppercase tracking-wider text-[13px] border-b border-theme-border pb-1">
                Measurement Units
              </span>
              <div className="flex items-center justify-between gap-4 mt-0.5">
                <span className="text-theme-text-muted text-[12px]">Depth Dimension:</span>
                <div className="flex bg-theme-btn-bg rounded-lg p-0.5 border border-theme-btn-border">
                  <button
                    onClick={() => setDepthUnits('metric')}
                    className={`px-2 py-0.5 rounded-md text-[13px] font-semibold transition-all cursor-pointer ${
                      depthUnits === 'metric' ? 'bg-stone-900 text-white shadow-sm dark:bg-teal-500' : 'text-theme-text-muted hover:text-theme-text'
                    }`}
                  >
                    Metric (cm)
                  </button>
                  <button
                    onClick={() => setDepthUnits('imperial')}
                    className={`px-2 py-0.5 rounded-md text-[13px] font-semibold transition-all cursor-pointer ${
                      depthUnits === 'imperial' ? 'bg-stone-900 text-white shadow-sm dark:bg-teal-500' : 'text-theme-text-muted hover:text-theme-text'
                    }`}
                  >
                    Imperial (in)
                  </button>
                </div>
              </div>
            </div>

            <div className="flex flex-col gap-2 p-3 border border-theme-border bg-theme-card rounded-xl">
              <span className="font-bold text-theme-text uppercase tracking-wider text-[13px] border-b border-theme-border pb-1">
                Coordinates Display
              </span>
              <div className="flex items-center justify-between gap-4 mt-0.5">
                <span className="text-theme-text-muted text-[12px]">Format:</span>
                <div className="flex bg-theme-btn-bg rounded-lg p-0.5 border border-theme-btn-border">
                  <button
                    onClick={() => setCoordFormat('decimal')}
                    className={`px-2 py-0.5 rounded-md text-[13px] font-semibold transition-all cursor-pointer ${
                      coordFormat === 'decimal' ? 'bg-stone-900 text-white shadow-sm dark:bg-teal-500' : 'text-theme-text-muted hover:text-theme-text'
                    }`}
                  >
                    Dec Degrees
                  </button>
                  <button
                    onClick={() => setCoordFormat('dms')}
                    className={`px-2 py-0.5 rounded-md text-[13px] font-semibold transition-all cursor-pointer ${
                      coordFormat === 'dms' ? 'bg-stone-900 text-white shadow-sm dark:bg-teal-500' : 'text-theme-text-muted hover:text-theme-text'
                    }`}
                  >
                    DMS Format
                  </button>
                </div>
              </div>
            </div>

            <div className="flex flex-col gap-2 p-3 border border-theme-border bg-theme-card rounded-xl">
              <span className="font-bold text-theme-text uppercase tracking-wider text-[13px] border-b border-theme-border pb-1 flex items-center gap-1">
                <HelpCircle className="w-4 h-4 text-stone-900 dark:text-teal-400 stroke-[2]" />
                <span>Quick Hotkeys</span>
              </span>
              <div className="flex flex-col gap-1.5 mt-1 text-[12px]">
                <div className="flex justify-between items-center">
                  <span className="text-theme-text-muted">Toggle Sidebar Panels:</span>
                  <kbd className="px-1.5 py-0.5 bg-theme-btn-bg border border-theme-btn-border rounded text-[11px] font-mono text-theme-text font-bold">Esc</kbd>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-theme-text-muted">Zoom Control:</span>
                  <kbd className="px-1.5 py-0.5 bg-theme-btn-bg border border-theme-btn-border rounded text-[11px] font-mono text-theme-text font-bold">+ / -</kbd>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-theme-text-muted">Pan Map View:</span>
                  <kbd className="px-1.5 py-0.5 bg-theme-btn-bg border border-theme-btn-border rounded text-[11px] font-mono text-theme-text font-bold">Arrow Keys</kbd>
                </div>
              </div>
            </div>
          </div>
        )
      default:
        return null
    }
  }

  return (
    <div className="relative w-screen h-screen overflow-hidden bg-theme-bg select-none font-sans text-theme-text">
      {/* 1. Scientific Rendering Engine Map Layer Container */}
      <div
        id="map-canvas-container"
        ref={mapContainerRef}
        className="absolute inset-0 w-full h-full z-0 bg-theme-bg"
      />

      {/* 2. Floating App Header */}
      <header className="absolute top-4 left-4 right-4 z-10 flex items-center justify-between pointer-events-none">
        <div className="w-1" />
      </header>

      {/* Left Side Group (Sidebar Drawer + Permanent Vertical Activity Bar) */}
      <div className="absolute inset-0 pointer-events-none z-15">
        {/* Left Side Panel Drawer */}
        <aside
          style={{ width: sidebarOpen ? `min(${leftPanelWidth}px, calc(100vw - 5rem))` : 0 }}
          className={`absolute top-16 border border-theme-border bg-theme-panel backdrop-blur-xl rounded-2xl shadow-premium shrink-0 max-h-[calc(100vh-11rem)] pointer-events-auto z-15 left-16 flex flex-col ${
            sidebarOpen ? 'p-3.5 gap-3' : 'overflow-hidden border-none pointer-events-none'
          } ${isResizingLeft ? '' : 'transition-all duration-300'}`}
        >
          {sidebarOpen && (
            <>
              <div
                onMouseDown={handleLeftPanelMouseDown}
                className="w-1.5 h-full cursor-col-resize hover:bg-stone-400/50 active:bg-stone-500 transition-colors z-20 absolute right-0 top-0 rounded-r-2xl select-none"
              />
              <div className="flex flex-col h-full w-full select-none justify-between gap-3 min-h-0">
                <div className="flex flex-col gap-2.5 flex-1 min-h-0">
                  <div className="flex items-center justify-between border-b border-theme-border/40 pb-2 shrink-0">
                    <span className="font-extrabold text-[13px] text-theme-text uppercase tracking-wider">
                      {activeTab === 'data' && 'Explorer'}
                      {activeTab === 'workspace' && 'Workspace'}
                      {activeTab === 'settings' && 'Settings'}
                    </span>
                    <button
                      onClick={() => useGlobalStore.getState().setSidebarOpen(false)}
                      className="p-1 rounded-md hover:bg-theme-btn-bg text-stone-900 dark:text-slate-200 cursor-pointer transition-colors"
                      title="Close Drawer"
                    >
                      <X className="w-4 h-4 stroke-[2]" />
                    </button>
                  </div>

                  <div className="flex-1 overflow-y-auto pr-0.5">
                    {renderSidebarContent()}
                  </div>
                </div>

                <div className="pt-2 border-t border-theme-border/30 shrink-0 select-none flex items-center justify-between text-[13px] text-theme-text-muted font-bold tracking-wide uppercase">
                  <span>🌍 Global Soil Explorer</span>
                  <span>v2.0</span>
                </div>
              </div>
            </>
          )}
        </aside>

        {/* Right Side Group (Scientific Info Panel) */}
        <aside
          style={{ width: infoPanelOpen ? `min(${rightPanelWidth}px, calc(100vw - 5rem))` : 0 }}
          className={`absolute top-4 right-4 flex flex-col border border-theme-border bg-theme-panel backdrop-blur-xl rounded-2xl shadow-premium shrink-0 h-[calc(100vh-2rem)] pointer-events-auto z-15 ${
            infoPanelOpen ? '' : 'overflow-hidden border-none pointer-events-none'
          } ${isResizingRight ? '' : 'transition-all duration-300'}`}
        >
          {infoPanelOpen && (
            <>
              <div
                onMouseDown={handleRightPanelMouseDown}
                className="w-1.5 h-full cursor-col-resize hover:bg-stone-400/50 active:bg-stone-500 transition-colors z-20 absolute left-0 top-0 rounded-l-2xl select-none"
              />

              <div className="px-4 py-3 border-b border-theme-border flex items-center bg-theme-btn-bg/15 h-12 justify-between select-none rounded-t-2xl shrink-0 gap-3">
                <h2 className="font-black text-theme-text tracking-wider text-[15px] uppercase shrink-0">
                  Scientific Profile
                </h2>

                <div className="flex items-center gap-1 ml-auto">
                  <button
                    onClick={handleCopyCoordinates}
                    disabled={!activeObservation}
                    className={`p-1.5 rounded-lg transition-all duration-200 flex items-center justify-center ${
                      activeObservation
                        ? 'text-stone-900 dark:text-teal-400 hover:bg-theme-btn-bg cursor-pointer hover:scale-105 active:scale-95'
                        : 'text-theme-text-muted opacity-30 cursor-not-allowed pointer-events-none'
                    }`}
                    title="Copy Observation"
                  >
                    <Copy className="w-4 h-4 stroke-[2]" />
                  </button>

                  <button
                    onClick={handleShareObservation}
                    disabled={!activeObservation}
                    className={`p-1.5 rounded-lg transition-all duration-200 flex items-center justify-center ${
                      activeObservation
                        ? 'text-stone-900 dark:text-teal-400 hover:bg-theme-btn-bg cursor-pointer hover:scale-105 active:scale-95'
                        : 'text-theme-text-muted opacity-30 cursor-not-allowed pointer-events-none'
                    }`}
                    title="Share Observation"
                  >
                    <Share2 className="w-4 h-4 stroke-[2]" />
                  </button>

                  <button
                    onClick={handleExportObservation}
                    disabled={!activeObservation}
                    className={`p-1.5 rounded-lg transition-all duration-200 flex items-center justify-center ${
                      activeObservation
                        ? 'text-stone-900 dark:text-teal-400 hover:bg-theme-btn-bg cursor-pointer hover:scale-105 active:scale-95'
                        : 'text-theme-text-muted opacity-30 cursor-not-allowed pointer-events-none'
                    }`}
                    title="Download Observation"
                  >
                    <Download className="w-4 h-4 stroke-[2]" />
                  </button>

                  <div className="w-px h-4 bg-theme-border/30 mx-1 shrink-0" />

                  <button
                    onClick={() => useGlobalStore.getState().setInfoPanelOpen(false)}
                    className="p-1.5 rounded-lg text-stone-900 dark:text-slate-200 hover:bg-theme-btn-bg cursor-pointer transition-all duration-200 flex items-center justify-center hover:scale-105 active:scale-95"
                    title="Collapse Scientific Panel"
                  >
                    <ChevronRight className="w-4 h-4 stroke-[2]" />
                  </button>
                </div>
              </div>

              <div className="flex-1 overflow-y-auto min-w-[320px]">
                {renderScientificProfile()}
              </div>
            </>
          )}
        </aside>
      </div>

      {/* Floating Center Controls */}
      <div className="absolute inset-0 pointer-events-none z-20">
        {/* Unified Search controls */}
        <div className="absolute top-4 left-4 z-20 flex items-center gap-2 pointer-events-auto select-none">
          <div className="shadow-premium rounded-xl overflow-hidden w-80 shrink-0">
            <SearchBox
              isHeader={true}
              placeholder="Search places or coordinates"
            />
          </div>
        </div>

        {/* Floating Activity Bar - Top Left */}
        <div className="absolute top-16 left-4 z-20 flex flex-col gap-2 font-sans items-center p-1 bg-theme-panel backdrop-blur-xl border border-theme-border rounded-xl shadow-premium pointer-events-auto select-none w-10">
          <button
            onClick={() => handleTabClick('data')}
            className={`p-2.5 rounded-xl transition-all cursor-pointer flex items-center justify-center h-10 w-10 ${
              sidebarOpen && activeTab === 'data'
                ? 'bg-blue-600 text-white shadow-md shadow-blue-600/20 border border-blue-600 dark:bg-teal-500/15 dark:text-teal-300 dark:border-teal-500/35'
                : 'text-theme-text-muted hover:text-theme-text hover:bg-theme-btn-bg border border-transparent hover:scale-105 active:scale-95'
            }`}
            title="Explorer"
          >
            <Database className="w-5 h-5 stroke-[2] dark:stroke-[1.75]" />
          </button>

          <button
            onClick={() => handleTabClick('workspace')}
            className={`p-2.5 rounded-xl transition-all cursor-pointer flex items-center justify-center h-10 w-10 ${
              sidebarOpen && activeTab === 'workspace'
                ? 'bg-blue-600 text-white shadow-md shadow-blue-600/20 border border-blue-600 dark:bg-teal-500/15 dark:text-teal-300 dark:border-teal-500/35'
                : 'text-theme-text-muted hover:text-theme-text hover:bg-theme-btn-bg border border-transparent hover:scale-105 active:scale-95'
            }`}
            title="Workspace"
          >
            <BookmarkIcon className="w-5 h-5 stroke-[2] dark:stroke-[1.75]" />
          </button>

          <button
            onClick={() => handleTabClick('settings')}
            className={`p-2.5 rounded-xl transition-all cursor-pointer flex items-center justify-center h-10 w-10 ${
              sidebarOpen && activeTab === 'settings'
                ? 'bg-blue-600 text-white shadow-md shadow-blue-600/20 border border-blue-600 dark:bg-teal-500/15 dark:text-teal-300 dark:border-teal-500/35'
                : 'text-theme-text-muted hover:text-theme-text hover:bg-theme-btn-bg border border-transparent hover:scale-105 active:scale-95'
            }`}
            title="Settings"
          >
            <Settings className="w-5 h-5 stroke-[2] dark:stroke-[1.75]" />
          </button>

          <div className="h-px bg-theme-border/50 w-7 my-1.5" />

          <button
            onClick={() => setTheme((prev) => prev === 'light' ? 'dark' : prev === 'dark' ? 'high-contrast' : 'light')}
            className="p-2.5 rounded-xl text-theme-text-muted hover:text-theme-text hover:bg-theme-btn-bg border border-transparent transition-all cursor-pointer h-10 w-10 flex items-center justify-center hover:scale-105 active:scale-95"
            title="Switch Theme"
          >
            {theme === 'light' ? <Sun className="w-5 h-5 stroke-[2]" /> : <Moon className="w-5 h-5 stroke-[2]" />}
          </button>
        </div>

        {/* Floating Map Controls - Top Right */}
        <div
          className={`absolute top-4 ${rightClassForOffset(infoPanelOpen)} z-20 flex flex-col gap-2 font-sans items-end pointer-events-auto ${isResizingRight ? '' : 'transition-all duration-300'}`}
          style={infoPanelOpen ? { right: `${rightPanelWidth + 24}px` } : undefined}
        >
          <button
            onClick={() => showToast('Sign in feature is coming soon.', 'info')}
            className="p-2.5 rounded-xl bg-theme-panel backdrop-blur-xl border border-theme-border hover:border-stone-800 text-stone-950 dark:text-teal-300 shadow-premium transition-all cursor-pointer h-10 w-10 flex items-center justify-center hover:scale-105 active:scale-95 shrink-0"
            title="Guest Profile"
          >
            <User className="w-5 h-5 text-stone-900 dark:text-teal-400 stroke-[2] dark:stroke-[1.75]" />
          </button>

          <button
            onClick={handleHomeReset}
            className="p-2.5 rounded-xl bg-theme-panel backdrop-blur-xl border border-theme-border hover:border-stone-800 text-stone-900 hover:text-stone-950 dark:text-theme-text dark:hover:text-teal-300 shadow-premium transition-all cursor-pointer flex items-center justify-center h-10 w-10 hover:scale-105 active:scale-95"
            title="Home Reset"
          >
            <Home className="w-5 h-5 stroke-[2] dark:stroke-[1.75]" />
          </button>

          <button
            onClick={handleZoomIn}
            className="p-2.5 rounded-xl bg-theme-panel backdrop-blur-xl border border-theme-border hover:border-stone-800 text-stone-900 hover:text-stone-950 dark:text-theme-text dark:hover:text-teal-300 shadow-premium transition-all cursor-pointer flex items-center justify-center h-10 w-10 hover:scale-105 active:scale-95"
            title="Zoom In"
          >
            <Plus className="w-5 h-5 stroke-[2] dark:stroke-[1.75]" />
          </button>

          <button
            onClick={handleZoomOut}
            className="p-2.5 rounded-xl bg-theme-panel backdrop-blur-xl border border-theme-border hover:border-stone-800 text-stone-900 hover:text-stone-950 dark:text-theme-text dark:hover:text-teal-300 shadow-premium transition-all cursor-pointer flex items-center justify-center h-10 w-10 hover:scale-105 active:scale-95"
            title="Zoom Out"
          >
            <Minus className="w-5 h-5 stroke-[2] dark:stroke-[1.75]" />
          </button>

          <div ref={basemapContainerRef} className="relative font-sans shrink-0">
            <button
              onClick={() => setIsBasemapGalleryOpen((prev) => !prev)}
              className={`p-2.5 rounded-xl bg-theme-panel backdrop-blur-xl border hover:border-stone-800 text-stone-900 hover:text-stone-950 dark:hover:text-teal-300 transition-all cursor-pointer flex items-center justify-center h-10 w-10 hover:scale-105 active:scale-95 shadow-premium ${
                isBasemapGalleryOpen ? 'border-stone-900 bg-stone-200 text-stone-950 dark:border-teal-500 dark:bg-transparent dark:text-teal-300' : 'border-theme-border'
              }`}
              title="Basemap Gallery"
            >
              <MapIcon className="w-5 h-5 text-stone-900 dark:text-teal-400 stroke-[2] dark:stroke-[1.75]" />
            </button>

            {isBasemapGalleryOpen && (
              <div className="absolute right-12 top-0 bg-theme-panel backdrop-blur-xl border border-theme-border rounded-xl shadow-premium p-1.5 z-30 flex items-center gap-1.5 animate-fade-in select-none">
                {BASEMAPS.map((bm) => {
                  const isSelected = basemap === bm.id
                  return (
                    <button
                      key={bm.id}
                      onClick={() => {
                        useGlobalStore.getState().setBasemap(bm.id)
                        scientificRenderingEngine.setBasemapStyle(bm.id)
                        eventBus.dispatch('BasemapChanged', bm.id)
                        setIsBasemapGalleryOpen(false)
                      }}
                      title={bm.name}
                      className={`flex items-center justify-center h-10 w-10 rounded-xl border cursor-pointer transition-all hover:scale-105 active:scale-95 ${
                        isSelected
                          ? 'bg-stone-900 text-white border-stone-900 shadow-sm dark:bg-teal-500/20 dark:border-teal-400 dark:text-teal-200'
                          : 'border-theme-border hover:bg-theme-btn-bg/60 text-theme-text-sec'
                      }`}
                    >
                      <span className="text-lg">{bm.icon}</span>
                    </button>
                  )
                })}
              </div>
            )}
          </div>
        </div>

        {/* Persistent edge tab toggle */}
        {!infoPanelOpen && (
          <button
            onClick={() => useGlobalStore.getState().setInfoPanelOpen(true)}
            className="absolute top-1/2 -translate-y-1/2 right-0 z-20 p-2.5 rounded-l-xl bg-theme-panel backdrop-blur-xl border border-r-0 border-theme-border/50 hover:border-stone-800 text-stone-950 dark:text-teal-300 shadow-md transition-all cursor-pointer flex items-center justify-center h-12 w-9 hover:scale-105 active:scale-95 pointer-events-auto select-none"
            title="Open Scientific Panel"
          >
            <ChevronLeft className="w-5 h-5 stroke-[2] dark:stroke-[1.75]" />
          </button>
        )}

        {/* Isolated Map Status Bar + Hover Tooltip */}
        <MapHoverOverlay mapReadyGen={mapReadyGen} />
      </div>

      {/* Floating Toast Notification Overlay */}
      {toast && (
        <div className="absolute top-4 left-1/2 -translate-x-1/2 z-50 pointer-events-auto flex items-center gap-2.5 px-4 py-2 bg-theme-panel/95 backdrop-blur-xl border border-teal-500/35 text-theme-text rounded-xl shadow-premium animate-fade-in font-sans">
          <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${toast.type === 'error' ? 'bg-red-500 animate-pulse' : toast.type === 'info' ? 'bg-sky-500 animate-pulse' : 'bg-teal-500'}`} />
          <span className="font-semibold text-[13px] leading-none">{toast.message}</span>
        </div>
      )}
    </div>
  )
}

const rightClassForOffset = (isOpen: boolean) => {
  return isOpen ? 'right-[calc(384px+24px)]' : 'right-4'
}
