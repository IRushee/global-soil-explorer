import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { lazyWithRetry } from '../utils/lazyRetry'
import { Link } from 'react-router-dom'
import { useShallow } from 'zustand/react/shallow'
import { isSameCoordinate, useGlobalStore } from '../store'
import { useTheme } from '../providers/ThemeProvider'
import { scientificRenderingEngine } from '../map/renderingEngine'
import { normalizeBasemapId } from '../map/wrapper'
import { studyAreaRegistry } from '../services/studyArea'
import { logger } from '../utils/logger'
import { abortActiveObservationRequest, loadSoilObservationForCoordinate, soilApi } from '../api/client'
import { configService } from '../services/config'
import { Coordinate, SoilObservation, Command } from '../types'
import { eventBus } from '../utils/eventBus'
import { commandManager } from '../utils/commandBus'
import {
  computeDrawerWidths,
  copyTextToClipboard,
  formatCoordinatePair,
  formatObservationCitation,
  observationToCsv,
  observationToGeoJson,
} from '../utils/formatters'
import { observationToKml, shapesToGeoJson } from '../utils/gisFormats'
import { polylineLengthKm, sphericalPolygonAreaSqM, expandBoxCorners } from '../utils/gisMath'
import { SearchBox } from '../components/SearchAndNavigation'
import { BrandLogo } from '../components/BrandLogo'
import { MapHoverOverlay } from '../components/MapHoverOverlay'
import { FloatingLayerLegend } from '../components/FloatingLayerLegend'
import {
  Database,
  Bookmark as BookmarkIcon,
  Settings,
  Sun,
  Moon,
  Contrast,
  Plus,
  Minus,
  Home,
  ChevronRight,
  ChevronLeft,
  ChevronDown,
  Trash2,
  HelpCircle,
  Map as MapIcon,
  X,
  Copy,
  Share2,
  Download,
  Pin,
  PinOff,
  Undo2,
  Redo2,
  Compass,
  FileText,
  Globe,
  Layers,
  Check,
  LocateFixed,
  Printer,
  Tag,
  Ruler,
  BarChart3,
  Upload,
} from 'lucide-react'

const ObservationSummary = lazyWithRetry(() =>
  import('../components/ScientificPanelComponents').then((m) => ({ default: m.ObservationSummary }))
)
const LayerList = lazyWithRetry(() =>
  import('../components/ScientificPanelComponents').then((m) => ({ default: m.LayerList }))
)
const ClassificationCard = lazyWithRetry(() =>
  import('../components/ScientificPanelComponents').then((m) => ({ default: m.ClassificationCard }))
)
const SiteComparisonCard = lazyWithRetry(() =>
  import('../components/ScientificPanelComponents').then((m) => ({ default: m.SiteComparisonCard }))
)
const BookmarksPanel = lazyWithRetry(() =>
  import('../components/BookmarksPanel').then((m) => ({ default: m.BookmarksPanel }))
)
const LayerLegendPanel = lazyWithRetry(() =>
  import('../components/LayerLegendPanel').then((m) => ({ default: m.LayerLegendPanel }))
)
const MeasureDrawPanel = lazyWithRetry(() =>
  import('../components/MeasureDrawPanel').then((m) => ({ default: m.MeasureDrawPanel }))
)
const SoilAnalysisPanel = lazyWithRetry(() =>
  import('../components/SoilAnalysisPanel').then((m) => ({ default: m.SoilAnalysisPanel }))
)
const DataConnectPanel = lazyWithRetry(() =>
  import('../components/DataConnectPanel').then((m) => ({ default: m.DataConnectPanel }))
)

// Basemap Metadata
const BASEMAPS: Array<{
  id: string
  name: string
  desc: string
  Icon: React.ComponentType<{ className?: string }>
}> = [
  { id: 'esri', name: 'ESRI', desc: 'World Imagery', Icon: Layers },
  { id: 'osm', name: 'OSM', desc: 'OpenStreetMap', Icon: MapIcon },
  { id: 'google', name: 'Google', desc: 'Satellite', Icon: Globe },
]

const HORIZON_IDS = ['D1', 'D2', 'D3', 'D4', 'D5', 'D6', 'D7'] as const

const BENCHMARK_SITES: Array<{
  id: string
  name: string
  region: string
  soilHint: string
  coordinate: Coordinate
  zoom: number
}> = [
  {
    id: 'delhi',
    name: 'Indo-Gangetic Plain',
    region: 'Delhi, India',
    soilHint: 'Alluvial Fluvisol / Cambisol',
    coordinate: { latitude: 28.6139, longitude: 77.209 },
    zoom: 9,
  },
  {
    id: 'paris',
    name: 'Paris Basin',
    region: 'Île-de-France, France',
    soilHint: 'Loessic Luvisol',
    coordinate: { latitude: 48.8566, longitude: 2.3522 },
    zoom: 9,
  },
  {
    id: 'amazon',
    name: 'Central Amazonia',
    region: 'Manaus, Brazil',
    soilHint: 'Tropical Ferralsol / Acrisol',
    coordinate: { latitude: -3.119, longitude: -60.0217 },
    zoom: 8,
  },
  {
    id: 'sahel',
    name: 'Sahel Savanna',
    region: 'Niamey, Niger',
    soilHint: 'Arid Arenosol / Lixisol',
    coordinate: { latitude: 13.5116, longitude: 2.1254 },
    zoom: 8,
  },
]

interface SavedView {
  id: string
  name: string
  center: [number, number]
  zoom: number
  basemap: string
  visibleLayers: string[]
}

function withHorizonParam(sourceUrl: string, horizon: string): string {
  if (!sourceUrl || !sourceUrl.includes('/tiles/')) return sourceUrl
  const [base, query] = sourceUrl.split('?')
  const params = new URLSearchParams(query || '')
  params.set('horizon', horizon)
  return `${base}?${params.toString()}`
}

function resolveTileUrl(sourceUrl: string, horizon: string, depthDependent?: boolean): string {
  const config = configService.get()
  const resolved =
    sourceUrl && sourceUrl.startsWith('/') && !sourceUrl.startsWith('//')
      ? `${config.apiBaseUrl}${sourceUrl}`
      : sourceUrl
  if (depthDependent === false) return resolved
  return withHorizonParam(resolved, horizon)
}

function triggerFileDownload(content: string, filename: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  URL.revokeObjectURL(url)
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!target || !(target instanceof HTMLElement)) return false
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable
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

interface DrawingToolHudProps {
  isMobile: boolean
  sidebarOpen: boolean
  infoPanelOpen: boolean
  effectiveLeftWidth: number
  effectiveRightWidth: number
}

/** Isolated HUD subscribing to drawing vertices without re-rendering AppShell on every click. */
const DrawingToolHud: React.FC<DrawingToolHudProps> = React.memo(({
  isMobile,
  sidebarOpen,
  infoPanelOpen,
  effectiveLeftWidth,
  effectiveRightWidth,
}) => {
  const { mapToolMode, toolVertices, setToolVertices } = useGlobalStore(
    useShallow((s) => ({
      mapToolMode: s.mapToolMode,
      toolVertices: s.toolVertices,
      setToolVertices: s.setToolVertices,
    }))
  )

  if (mapToolMode === 'inspect') return null

  return (
    <div
      style={
        isMobile
          ? { left: '12px', right: '44px' }
          : {
              left: `${sidebarOpen ? effectiveLeftWidth + 92 : 16}px`,
              right: `${infoPanelOpen ? effectiveRightWidth + 24 : 16}px`,
            }
      }
      className={`print-hide absolute bottom-3 md:bottom-4 z-30 pointer-events-none justify-center ${
        isMobile && (infoPanelOpen || sidebarOpen) ? 'hidden' : 'flex'
      }`}
    >
      <div
        role="region"
        aria-label="Active Drawing Tool HUD"
        className="pointer-events-auto flex items-center gap-1.5 sm:gap-2 px-2.5 sm:px-3 py-1.5 bg-theme-panel backdrop-blur-sm border border-teal-500/40 rounded-full shadow-premium text-[11px] sm:text-[11.5px] font-sans select-none max-w-full"
      >
        <span className="w-2 h-2 rounded-full bg-teal-500 animate-pulse shrink-0" />
        <span className="font-bold text-theme-text">
          {mapToolMode === 'aoi-box'
            ? 'Box AOI'
            : mapToolMode === 'measure-area'
              ? 'Area'
              : mapToolMode === 'measure-line'
                ? 'Distance'
                : 'Transect A→B'}
        </span>
        <span className="font-mono tabular-nums text-theme-text-muted">
          {mapToolMode === 'aoi-box' && toolVertices.length >= 2
            ? `${(sphericalPolygonAreaSqM(expandBoxCorners(toolVertices)) / 1e6).toFixed(2)} km²`
            : mapToolMode === 'measure-area' && toolVertices.length >= 3
              ? `${(sphericalPolygonAreaSqM(toolVertices) / 10000).toFixed(1)} ha`
              : toolVertices.length >= 2
                ? `${polylineLengthKm(toolVertices).toFixed(2)} km`
                : `${toolVertices.length} pt${toolVertices.length === 1 ? '' : 's'}`}
        </span>
        {toolVertices.length > 0 && (
          <>
            <button
              type="button"
              onClick={() => setToolVertices(toolVertices.slice(0, -1))}
              className="px-1.5 py-0.5 rounded-full bg-theme-btn-bg border border-theme-btn-border text-[10.5px] font-semibold cursor-pointer hover:text-theme-text"
            >
              Undo
            </button>
            <button
              type="button"
              onClick={() => {
                useGlobalStore.getState().clearToolVertices()
                scientificRenderingEngine.setToolsGeoJson({ type: 'FeatureCollection', features: [] })
              }}
              className="px-1.5 py-0.5 rounded-full bg-theme-btn-bg border border-theme-btn-border text-[10.5px] font-semibold cursor-pointer hover:text-theme-text"
            >
              Clear
            </button>
          </>
        )}
        <button
          type="button"
          onClick={() => useGlobalStore.getState().setMapToolMode('inspect')}
          className="px-2 py-0.5 rounded-full bg-stone-900 text-white dark:bg-teal-500/25 dark:text-teal-200 text-[10.5px] font-bold cursor-pointer"
        >
          Done
        </button>
      </div>
    </div>
  )
})
DrawingToolHud.displayName = 'DrawingToolHud'

export const AppShell: React.FC = () => {
  const mapContainerRef = useRef<HTMLDivElement>(null)
  const basemapContainerRef = useRef<HTMLDivElement>(null)
  const exportMenuContainerRef = useRef<HTMLDivElement>(null)
  const registeredLayerIdsRef = useRef<Set<string>>(new Set())
  const pendingUrlLayersRef = useRef<Set<string>>(new Set())
  const hasUrlLayersParamRef = useRef(false)
  const prevStudyAreaIdRef = useRef<string | null>(null)
  const prevHorizonRef = useRef<string | null>(null)
  const wasResizingRef = useRef(false)
  const [mapReadyGen, setMapReadyGen] = useState(0)

  const { theme, setTheme } = useTheme()

  const {
    isInitialized,
    sidebarOpen,
    infoPanelOpen,
    activeStudyArea,
    activeDatasetId,
    selectedCoordinate,
    activeObservation,
    pinnedObservation,
    loading,
    error,
    basemap,
    basemapLabels,
    mapProjection,
    mapToolMode,
    activeProfileIndex,
    activeLayerIndex,
    activeDepthHorizon,
    depthUnits,
    coordFormat,
    addBookmark,
    removeBookmark,
    addToolVertex,
    setToolVertices,
    setDepthUnits,
    setCoordFormat,
    setBasemapLabels,
    setMapProjection,
    setPinnedObservation,
    setActiveDepthHorizon,
  } = useGlobalStore(
    useShallow((s) => ({
      isInitialized: s.isInitialized,
      sidebarOpen: s.sidebarOpen,
      infoPanelOpen: s.infoPanelOpen,
      activeStudyArea: s.activeStudyArea,
      activeDatasetId: s.activeDatasetId,
      selectedCoordinate: s.selectedCoordinate,
      activeObservation: s.activeObservation,
      pinnedObservation: s.pinnedObservation,
      loading: s.loading,
      error: s.error,
      basemap: s.basemap,
      basemapLabels: s.basemapLabels,
      mapProjection: s.mapProjection,
      mapToolMode: s.mapToolMode,
      activeProfileIndex: s.activeProfileIndex,
      activeLayerIndex: s.activeLayerIndex,
      activeDepthHorizon: s.activeDepthHorizon,
      depthUnits: s.depthUnits,
      coordFormat: s.coordFormat,
      addBookmark: s.addBookmark,
      removeBookmark: s.removeBookmark,
      addToolVertex: s.addToolVertex,
      setToolVertices: s.setToolVertices,
      setDepthUnits: s.setDepthUnits,
      setCoordFormat: s.setCoordFormat,
      setBasemapLabels: s.setBasemapLabels,
      setMapProjection: s.setMapProjection,
      setPinnedObservation: s.setPinnedObservation,
      setActiveDepthHorizon: s.setActiveDepthHorizon,
    }))
  )

  const isCurrentBookmarked = useGlobalStore((s) => {
    const sel = s.selectedCoordinate
    if (!sel) return false
    return s.bookmarks.some((b) => isSameCoordinate(b, sel))
  })

  const [viewportWidth, setViewportWidth] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1280
  )

  useEffect(() => {
    if (typeof window === 'undefined') return
    let rafId = 0
    const updateWidth = () => {
      if (rafId) return
      rafId = window.requestAnimationFrame(() => {
        rafId = 0
        setViewportWidth(window.innerWidth)
      })
    }
    setViewportWidth(window.innerWidth)
    window.addEventListener('resize', updateWidth, { passive: true })
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId)
      window.removeEventListener('resize', updateWidth)
    }
  }, [])

  const isMobile = viewportWidth < 768
  const isCompactDrawers = viewportWidth < 1024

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

  // Command history counts for reactive Undo/Redo UI
  const [historyCounts, setHistoryCounts] = useState(() => commandManager.getHistory())
  const syncCommandHistory = useCallback(() => {
    setHistoryCounts(commandManager.getHistory())
  }, [])

  // Panel widths states (resizing specifications with sane structural floors)
  const [rightPanelWidth, setRightPanelWidth] = useState(() => {
    const saved = parseInt(localStorage.getItem('gse_right_panel_width') || '', 10)
    return Number.isFinite(saved) ? Math.max(320, Math.min(520, saved)) : 384
  })
  const [leftPanelWidth, setLeftPanelWidth] = useState(() => {
    const saved = parseInt(localStorage.getItem('gse_left_panel_width') || '', 10)
    return Number.isFinite(saved) ? Math.max(280, Math.min(500, saved)) : 320
  })
  const [isResizingLeft, setIsResizingLeft] = useState(false)
  const [isResizingRight, setIsResizingRight] = useState(false)

  // Active dock tab ("Explorer" matches the sidebar tab label)
  const [activeTab, setActiveTab] = useState<'data' | 'measure' | 'analyze' | 'import' | 'workspace' | 'settings'>(() => {
    const saved = localStorage.getItem('gse_active_tab')
    return saved === 'measure' || saved === 'analyze' || saved === 'import' || saved === 'workspace' || saved === 'settings'
      ? saved
      : 'data'
  })

  // Popover states
  const [isBasemapGalleryOpen, setIsBasemapGalleryOpen] = useState(false)
  const [isExportMenuOpen, setIsExportMenuOpen] = useState(false)

  // Saved Views inside Workspace
  const [savedViews, setSavedViews] = useState<SavedView[]>(() => {
    try {
      const saved = localStorage.getItem('gse_saved_views')
      return saved ? JSON.parse(saved) : []
    } catch {
      return []
    }
  })

  const studyAreaIds = useMemo(() => studyAreaRegistry.list(), [])

  const availableBasemaps = useMemo(
    () => BASEMAPS.filter((bm) => activeStudyArea.availableBasemaps.includes(bm.id)),
    [activeStudyArea]
  )

  const effectiveWidths = useMemo(
    () =>
      computeDrawerWidths(
        viewportWidth,
        sidebarOpen,
        infoPanelOpen,
        leftPanelWidth,
        rightPanelWidth
      ),
    [viewportWidth, sidebarOpen, infoPanelOpen, leftPanelWidth, rightPanelWidth]
  )
  const effectiveLeftWidth = effectiveWidths.leftWidth
  const effectiveRightWidth = effectiveWidths.rightWidth

  const handleRightPanelMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault()
    setIsResizingRight(true)
    const startX = e.clientX
    const startWidth = rightPanelWidth
    const maxAllowed = Math.max(
      320,
      Math.min(520, window.innerWidth - (sidebarOpen ? leftPanelWidth + 320 : 120))
    )
    let latestWidth = startWidth
    const handleMouseMove = (moveEvent: MouseEvent) => {
      latestWidth = Math.max(320, Math.min(maxAllowed, startWidth - (moveEvent.clientX - startX)))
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
  }, [rightPanelWidth, sidebarOpen, leftPanelWidth])

  const handleLeftPanelMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault()
    setIsResizingLeft(true)
    const startX = e.clientX
    const startWidth = leftPanelWidth
    const maxAllowed = Math.max(
      268,
      Math.min(500, window.innerWidth - (infoPanelOpen ? rightPanelWidth + 320 : 120))
    )
    let latestWidth = startWidth
    const handleMouseMove = (moveEvent: MouseEvent) => {
      latestWidth = Math.max(268, Math.min(maxAllowed, startWidth + (moveEvent.clientX - startX)))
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
  }, [leftPanelWidth, infoPanelOpen, rightPanelWidth])

  // Restore state from URL and localStorage on initial mount
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const urlLat = parseFloat(params.get('lat') || '')
    const urlLon = parseFloat(params.get('lon') || '')
    const urlZoom = parseFloat(params.get('zoom') || '')

    const store = useGlobalStore.getState()
    const compactViewport = typeof window !== 'undefined' && window.innerWidth < 1024

    const savedSidebarOpen = localStorage.getItem('gse_sidebar_open') === 'true'
    const savedInfoPanelOpen = localStorage.getItem('gse_info_panel_open') !== 'false'
    store.setSidebarOpen(savedSidebarOpen)
    store.setInfoPanelOpen(compactViewport && savedSidebarOpen ? false : savedInfoPanelOpen)

    const urlArea = params.get('area')
    const savedStudyAreaId = localStorage.getItem('gse_active_study_area_id')
    const initialAreaId =
      urlArea && studyAreaRegistry.has(urlArea)
        ? urlArea
        : savedStudyAreaId && studyAreaRegistry.has(savedStudyAreaId)
          ? savedStudyAreaId
          : null
    if (initialAreaId) {
      const area = studyAreaRegistry.get(initialAreaId)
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
    const urlBasemap = params.get('basemap')
    if (urlBasemap) {
      store.setBasemap(normalizeBasemapId(urlBasemap))
    } else if (savedBasemap) {
      store.setBasemap(normalizeBasemapId(savedBasemap))
    }

    const urlHorizon = params.get('horizon')?.toUpperCase()
    if (urlHorizon && HORIZON_IDS.includes(urlHorizon as (typeof HORIZON_IDS)[number])) {
      store.setActiveDepthHorizon(urlHorizon)
    }

    const urlProj = params.get('proj')
    if (urlProj === 'globe' || urlProj === 'mercator') {
      store.setMapProjection(urlProj)
    }

    const urlLayers = params.get('layers')
    if (urlLayers !== null) {
      hasUrlLayersParamRef.current = true
      pendingUrlLayersRef.current = new Set(
        urlLayers === 'none'
          ? []
          : urlLayers
              .split(',')
              .map((id) => id.trim())
              .filter(Boolean)
      )
    }

    const isValidLat = (v: number) => Number.isFinite(v) && v >= -90 && v <= 90
    const isValidLon = (v: number) => Number.isFinite(v) && v >= -180 && v <= 180

    if (isValidLat(urlLat) && isValidLon(urlLon)) {
      store.setCenter([urlLon, urlLat])
    }
    if (Number.isFinite(urlZoom) && urlZoom >= 0 && urlZoom <= 22) {
      store.setZoom(urlZoom)
    }

    const selectedLat = parseFloat(params.get('selected_lat') || '')
    const selectedLon = parseFloat(params.get('selected_lon') || '')
    const urlProfileRaw = parseInt(params.get('profile') || '', 10)
    if (isValidLat(selectedLat) && isValidLon(selectedLon)) {
      const coord = { latitude: selectedLat, longitude: selectedLon }
      store.setSelectedCoordinate(coord)
      eventBus.dispatch('CoordinateSelected', coord)
      void loadSoilObservationForCoordinate(coord, {
        closeSidebar: true,
        errorContext: 'Failed to restore soil observation from URL:',
      }).then(() => {
        if (Number.isInteger(urlProfileRaw) && urlProfileRaw > 0) {
          const latest = useGlobalStore.getState()
          const profiles = latest.activeObservation?.profiles || []
          if (profiles.length > 1) {
            const clampedProfile = Math.min(urlProfileRaw, profiles.length - 1)
            const targetLayers = profiles[clampedProfile]?.layers || []
            const horizonIdx = Math.max(0, HORIZON_IDS.indexOf(latest.activeDepthHorizon as (typeof HORIZON_IDS)[number]))
            latest.setActiveProfileIndex(clampedProfile)
            latest.setActiveLayerIndex(
              targetLayers.length > 0 ? Math.min(horizonIdx, targetLayers.length - 1) : null
            )
          }
        }
      })
    }

    return () => {
      abortActiveObservationRequest()
    }
  }, [])

  // Synchronize URL with state via store subscription (debounced, avoids AppShell re-renders on pan/zoom)
  useEffect(() => {
    let debounceTimer: ReturnType<typeof setTimeout> | null = null
    let prevSearch = window.location.search

    const syncUrl = () => {
      const {
        center,
        zoom,
        selectedCoordinate: selCoord,
        overlays,
        activeDepthHorizon: horizon,
        activeStudyArea: studyArea,
        activeProfileIndex: profIdx,
        basemap: activeBm,
        mapProjection: activeProj,
      } = useGlobalStore.getState()
      const params = new URLSearchParams()
      params.set('lat', center[1].toFixed(5))
      params.set('lon', center[0].toFixed(5))
      params.set('zoom', zoom.toFixed(1))

      if (selCoord) {
        params.set('selected_lat', selCoord.latitude.toFixed(5))
        params.set('selected_lon', selCoord.longitude.toFixed(5))
        if (profIdx > 0) {
          params.set('profile', String(profIdx))
        }
      }

      if (studyArea?.id && studyArea.id !== 'world') {
        params.set('area', studyArea.id)
      }
      if (overlays.length === 0) {
        if (hasUrlLayersParamRef.current) {
          const pendingIds = Array.from(pendingUrlLayersRef.current)
          params.set('layers', pendingIds.length > 0 ? pendingIds.join(',') : 'none')
        }
      } else {
        const visibleIds = overlays.filter((l) => l.visible).map((l) => l.id)
        params.set('layers', visibleIds.length > 0 ? visibleIds.join(',') : 'none')
      }
      if (horizon && horizon !== 'D1') {
        params.set('horizon', horizon)
      }
      if (activeBm && activeBm !== 'esri') {
        params.set('basemap', activeBm)
      }
      if (activeProj === 'globe') {
        params.set('proj', 'globe')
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
        state.selectedCoordinate !== prevState.selectedCoordinate ||
        state.overlays !== prevState.overlays ||
        state.activeDepthHorizon !== prevState.activeDepthHorizon ||
        state.activeStudyArea !== prevState.activeStudyArea ||
        state.activeProfileIndex !== prevState.activeProfileIndex ||
        state.basemap !== prevState.basemap ||
        state.mapProjection !== prevState.mapProjection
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

  // Mutually exclusive drawers on phones and tablets (< 1024px) to preserve open map space
  useEffect(() => {
    if (!isCompactDrawers) return
    const store = useGlobalStore.getState()
    if (sidebarOpen && infoPanelOpen) {
      store.setInfoPanelOpen(false)
    }
  }, [isCompactDrawers, sidebarOpen, infoPanelOpen])

  // Select & execute coordinate command helper (used by map clicks & benchmark sites)
  const selectCoordinateWithCommand = useCallback(
    async (coord: Coordinate, flyZoom?: number) => {
      const store = useGlobalStore.getState()
      if (flyZoom !== undefined) {
        scientificRenderingEngine.flyTo(coord.latitude, coord.longitude, flyZoom)
      }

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

      await commandManager.executeCommand(cmd)
      syncCommandHistory()
    },
    [syncCommandHistory]
  )

  const handleMapClick = useCallback(
    async (e: any) => {
      const store = useGlobalStore.getState()
      if (store.mapToolMode !== 'inspect') {
        const pt = {
          latitude: Number(e.coordinate.latitude.toFixed(5)),
          longitude: Number(e.coordinate.longitude.toFixed(5)),
        }
        if (store.mapToolMode === 'aoi-box' && store.toolVertices.length >= 2) {
          setToolVertices([store.toolVertices[0], pt])
        } else {
          addToolVertex(pt)
        }
        return
      }
      await selectCoordinateWithCommand(e.coordinate)
    },
    [selectCoordinateWithCommand, addToolVertex, setToolVertices]
  )

  const handleUndo = useCallback(async () => {
    const { undoCount } = commandManager.getHistory()
    if (undoCount === 0) return
    await commandManager.undo()
    syncCommandHistory()
  }, [syncCommandHistory])

  const handleRedo = useCallback(async () => {
    const { redoCount } = commandManager.getHistory()
    if (redoCount === 0) return
    await commandManager.redo()
    syncCommandHistory()
  }, [syncCommandHistory])

  const handleZoomIn = useCallback(() => {
    const z = scientificRenderingEngine.getZoom()
    if (z !== null) scientificRenderingEngine.setZoom(Math.min(z + 1, 18))
  }, [])

  const handleZoomOut = useCallback(() => {
    const z = scientificRenderingEngine.getZoom()
    const floorZoom = activeStudyArea.id === 'world' && mapProjection !== 'globe' ? 1.45 : 1
    if (z !== null) scientificRenderingEngine.setZoom(Math.max(z - 1, floorZoom))
  }, [activeStudyArea.id, mapProjection])

  // Close popovers on outside click & handle global keyboard shortcuts
  useEffect(() => {
    const handleOutsideClick = (e: MouseEvent) => {
      if (basemapContainerRef.current && !basemapContainerRef.current.contains(e.target as Node)) {
        setIsBasemapGalleryOpen(false)
      }
      if (exportMenuContainerRef.current && !exportMenuContainerRef.current.contains(e.target as Node)) {
        setIsExportMenuOpen(false)
      }
    }

    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (isBasemapGalleryOpen || isExportMenuOpen) {
          setIsBasemapGalleryOpen(false)
          setIsExportMenuOpen(false)
          return
        }
        const store = useGlobalStore.getState()
        if (store.mapToolMode !== 'inspect') {
          store.setMapToolMode('inspect')
          return
        }
        if (store.sidebarOpen) {
          store.setSidebarOpen(false)
        } else if (window.innerWidth < 1024 && store.infoPanelOpen) {
          store.setInfoPanelOpen(false)
        }
        return
      }

      if (isEditableElement(e.target)) return

      const keyLower = e.key.toLowerCase()
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && keyLower === 'z') {
        e.preventDefault()
        void handleUndo()
        return
      }
      if ((e.metaKey || e.ctrlKey) && ((e.shiftKey && keyLower === 'z') || keyLower === 'y')) {
        e.preventDefault()
        void handleRedo()
        return
      }

      if (e.metaKey || e.ctrlKey || e.altKey) return

      if (e.key === '+' || e.key === '=') {
        e.preventDefault()
        handleZoomIn()
      } else if (e.key === '-' || e.key === '_') {
        e.preventDefault()
        handleZoomOut()
      } else if (e.key === '[' || e.key === ']') {
        e.preventDefault()
        const current = useGlobalStore.getState().activeDepthHorizon
        const idx = HORIZON_IDS.indexOf(current as (typeof HORIZON_IDS)[number])
        const baseIdx = idx === -1 ? 0 : idx
        const nextIdx = e.key === '[' ? Math.max(0, baseIdx - 1) : Math.min(HORIZON_IDS.length - 1, baseIdx + 1)
        setActiveDepthHorizon(HORIZON_IDS[nextIdx])
      }
    }

    document.addEventListener('mousedown', handleOutsideClick)
    document.addEventListener('keydown', handleGlobalKeyDown)
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick)
      document.removeEventListener('keydown', handleGlobalKeyDown)
    }
  }, [isBasemapGalleryOpen, isExportMenuOpen, handleUndo, handleRedo, handleZoomIn, handleZoomOut, setActiveDepthHorizon])

  const handleSelectBasemap = useCallback((basemapId: string) => {
    useGlobalStore.getState().setBasemap(basemapId)
    scientificRenderingEngine.setBasemapStyle(basemapId)
    eventBus.dispatch('BasemapChanged', basemapId)
    setIsBasemapGalleryOpen(false)
  }, [])

  const handleToggleBasemapLabels = useCallback(() => {
    const next = !useGlobalStore.getState().basemapLabels
    setBasemapLabels(next)
    scientificRenderingEngine.setBasemapLabels(next)
  }, [setBasemapLabels])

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
          projection: initial.mapProjection,
          showBasemapLabels: initial.basemapLabels,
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
      prevHorizonRef.current = null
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

  // Manage cursor feedback & sync GIS draw overlay geometry
  useEffect(() => {
    if (isInitialized) {
      scientificRenderingEngine.setCursor(loading ? 'wait' : mapToolMode !== 'inspect' ? 'crosshair' : 'pointer')
    }
  }, [loading, mapToolMode, isInitialized])

  useEffect(() => {
    if (!isInitialized) return

    const syncDrawingGeometry = (mode: string, vertices: Coordinate[]) => {
      if (vertices.length === 0) return
      const shapes: Parameters<typeof shapesToGeoJson>[0] = []
      if (mode === 'aoi-box' && vertices.length >= 2) {
        const a = vertices[0]
        const b = vertices[1]
        shapes.push({
          kind: 'polygon',
          coordinates: [
            a,
            { latitude: a.latitude, longitude: b.longitude },
            b,
            { latitude: b.latitude, longitude: a.longitude },
          ],
        })
      } else if (mode === 'measure-area' && vertices.length >= 3) {
        shapes.push({ kind: 'polygon', coordinates: vertices })
      } else if (vertices.length >= 2) {
        shapes.push({ kind: 'line', coordinates: vertices })
      }
      vertices.forEach((v) => shapes.push({ kind: 'point', coordinates: [v] }))
      try {
        scientificRenderingEngine.setToolsGeoJson(JSON.parse(shapesToGeoJson(shapes)))
      } catch {
        // ignore invalid geojson serialization
      }
    }

    const initial = useGlobalStore.getState()
    syncDrawingGeometry(initial.mapToolMode, initial.toolVertices)

    return useGlobalStore.subscribe((state, prevState) => {
      if (state.toolVertices !== prevState.toolVertices || state.mapToolMode !== prevState.mapToolMode) {
        syncDrawingGeometry(state.mapToolMode, state.toolVertices)
      }
    })
  }, [isInitialized])

  // Keep MapLibre canvas sized cleanly across transitions without adding viewport padding
  useEffect(() => {
    if (!isInitialized) return
    scientificRenderingEngine.resize()
    const timer = setTimeout(() => {
      scientificRenderingEngine.resize()
    }, 310)
    return () => clearTimeout(timer)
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
      const store = useGlobalStore.getState()
      const horizon = store.activeDepthHorizon
      const pendingUrl = pendingUrlLayersRef.current
      let resolvedLayers = layers

      if (hasUrlLayersParamRef.current && layers.length > 0) {
        let changed = false
        resolvedLayers = layers.map((l) => {
          const targetVisible = pendingUrl.has(l.id)
          if (l.visible !== targetVisible) {
            changed = true
            return { ...l, visible: targetVisible }
          }
          return l
        })
        hasUrlLayersParamRef.current = false
        pendingUrl.clear()
        if (changed) {
          store.setOverlays(resolvedLayers)
        }
      }

      let addedAny = false
      resolvedLayers.forEach((layer) => {
        if (registeredLayerIdsRef.current.has(layer.id)) {
          if (layer.visible && !scientificRenderingEngine.hasMapLayer(layer.id)) {
            try {
              scientificRenderingEngine.updateLayer(layer.id, { visible: true, opacity: layer.opacity })
              addedAny = true
            } catch (err) {
              logger.warn(`Failed to re-materialize layer ${layer.id}:`, err)
            }
          }
          return
        }
        try {
          const resolvedLayer = {
            ...layer,
            sourceUrl: resolveTileUrl(layer.sourceUrl, horizon, layer.depthDependent),
          }
          scientificRenderingEngine.addLayer(resolvedLayer)
          registeredLayerIdsRef.current.add(layer.id)
          addedAny = true
        } catch (err) {
          logger.warn(`Failed to sync layer ${layer.id}:`, err)
        }
      })
      if (addedAny) {
        scientificRenderingEngine.setLayerOrder(resolvedLayers.map((l) => l.id))
      }
    }

    syncNewLayers(useGlobalStore.getState().overlays)

    return useGlobalStore.subscribe((state, prevState) => {
      if (state.overlays !== prevState.overlays) {
        syncNewLayers(state.overlays)
      }
    })
  }, [isInitialized])

  // Synchronize ?horizon=D1..D7 onto depth-dependent vector tile layers when activeDepthHorizon changes
  useEffect(() => {
    if (!isInitialized) return
    if (prevHorizonRef.current === null) {
      prevHorizonRef.current = activeDepthHorizon
      return
    }
    if (prevHorizonRef.current === activeDepthHorizon) return
    prevHorizonRef.current = activeDepthHorizon

    const store = useGlobalStore.getState()
    let changed = false
    const updatedOverlays = store.overlays.map((layer) => {
      if (layer.depthDependent === false || !layer.sourceUrl || !layer.sourceUrl.includes('/tiles/')) {
        return layer
      }
      const nextRelativeUrl = withHorizonParam(layer.sourceUrl, activeDepthHorizon)
      const resolvedUrl = resolveTileUrl(layer.sourceUrl, activeDepthHorizon, layer.depthDependent)
      if (nextRelativeUrl !== layer.sourceUrl) changed = true

      const isMaterialized = layer.visible || scientificRenderingEngine.hasMapLayer(layer.id)
      const isRegistered = registeredLayerIdsRef.current.has(layer.id) || isMaterialized
      if (isRegistered) {
        try {
          scientificRenderingEngine.updateLayer(layer.id, { sourceUrl: resolvedUrl })
        } catch (err) {
          logger.warn(`Failed to update horizon on layer ${layer.id}:`, err)
        }
      }
      return { ...layer, sourceUrl: nextRelativeUrl }
    })

    if (changed) {
      store.setOverlays(updatedOverlays)
    }

    // Keep inspected horizon in the right profile drawer aligned with map horizon
    const activeObs = store.activeObservation
    if (activeObs?.profiles?.length) {
      const prof = activeObs.profiles[store.activeProfileIndex] ?? activeObs.profiles[0]
      const layers = prof?.layers || []
      const hIdx = HORIZON_IDS.indexOf(activeDepthHorizon as (typeof HORIZON_IDS)[number])
      if (hIdx >= 0 && layers.length > 0) {
        const clampedIdx = Math.min(hIdx, layers.length - 1)
        if (store.activeLayerIndex !== clampedIdx) {
          store.setActiveLayerIndex(clampedIdx)
        }
      }
    }
  }, [activeDepthHorizon, isInitialized])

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

    const store = useGlobalStore.getState()
    const currentOverlays = store.overlays
    const horizon = store.activeDepthHorizon
    currentOverlays.forEach((layer) => {
      const resolvedLayer = {
        ...layer,
        sourceUrl: resolveTileUrl(layer.sourceUrl, horizon, layer.depthDependent),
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

    if (!area.availableBasemaps.includes(store.basemap)) {
      const defaultBm = area.availableBasemaps[0] || 'esri'
      store.setBasemap(defaultBm)
      scientificRenderingEngine.setBasemapStyle(defaultBm)
      eventBus.dispatch('BasemapChanged', defaultBm)
    }

    if (area.id === 'world') {
      scientificRenderingEngine.setMaxBounds(undefined as any)
      scientificRenderingEngine.setCenter(20, 0)
      scientificRenderingEngine.setZoom(area.defaultZoom)
    } else {
      scientificRenderingEngine.setMaxBounds(area.bounds)
      const lat = (area.bounds[0][1] + area.bounds[1][1]) / 2
      const lon = (area.bounds[0][0] + area.bounds[1][0]) / 2
      scientificRenderingEngine.setCenter(lat, lon)
      scientificRenderingEngine.setZoom(area.defaultZoom)
    }
  }, [])

  const handleTabClick = useCallback((tab: 'data' | 'measure' | 'analyze' | 'import' | 'workspace' | 'settings') => {
    const store = useGlobalStore.getState()
    if (store.sidebarOpen && activeTab === tab) {
      store.setSidebarOpen(false)
    } else {
      setActiveTab(tab)
      store.setSidebarOpen(true)
      if (window.innerWidth < 1024) {
        store.setInfoPanelOpen(false)
      }
    }
  }, [activeTab])

  const handleOpenLayersFromLegend = useCallback(() => {
    const store = useGlobalStore.getState()
    setActiveTab('data')
    store.setSidebarOpen(true)
    if (window.innerWidth < 1024) {
      store.setInfoPanelOpen(false)
    }
  }, [])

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
        visibleLayers: visibleLayerIds,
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

    const normalizedBm = normalizeBasemapId(view.basemap)
    store.setBasemap(normalizedBm)
    scientificRenderingEngine.setBasemapStyle(normalizedBm)
    eventBus.dispatch('BasemapChanged', normalizedBm)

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
    if (!selectedCoordinate) return
    const formatted = formatCoordinatePair(
      selectedCoordinate.latitude,
      selectedCoordinate.longitude,
      coordFormat,
      5
    )
    void copyTextToClipboard(formatted.combined).then((ok) => {
      showToast(
        ok ? `Coordinates copied: ${formatted.combined}` : 'Clipboard access unavailable in this browser',
        ok ? 'success' : 'error'
      )
    })
  }, [selectedCoordinate, coordFormat, showToast])

  const handleShareObservation = useCallback(() => {
    void copyTextToClipboard(window.location.href).then((ok) => {
      showToast(
        ok ? 'Observation link copied to clipboard' : 'Clipboard access unavailable in this browser',
        ok ? 'success' : 'error'
      )
    })
  }, [showToast])

  const handleExportFormat = useCallback(
    (format: 'csv' | 'geojson' | 'kml' | 'json' | 'citation') => {
      if (!activeObservation) return
      const latTag = activeObservation.coordinate.latitude.toFixed(4)
      const lonTag = activeObservation.coordinate.longitude.toFixed(4)
      const baseName = `hwsd_soil_${latTag}_${lonTag}`

      if (format === 'csv') {
        triggerFileDownload(observationToCsv(activeObservation), `${baseName}.csv`, 'text/csv;charset=utf-8;')
        showToast('Observation exported as CSV', 'success')
      } else if (format === 'geojson') {
        triggerFileDownload(
          observationToGeoJson(activeObservation),
          `${baseName}.geojson`,
          'application/geo+json;charset=utf-8;'
        )
        showToast('Observation exported as GeoJSON', 'success')
      } else if (format === 'kml') {
        triggerFileDownload(
          observationToKml(activeObservation),
          `${baseName}.kml`,
          'application/vnd.google-earth.kml+xml;charset=utf-8;'
        )
        showToast('Observation exported as KML', 'success')
      } else if (format === 'json') {
        triggerFileDownload(
          JSON.stringify(activeObservation, null, 2),
          `${baseName}.json`,
          'application/json;charset=utf-8;'
        )
        showToast('Observation exported as JSON', 'success')
      } else {
        const citation = formatObservationCitation(activeObservation)
        void copyTextToClipboard(citation).then((ok) => {
          showToast(
            ok ? 'Scientific citation copied to clipboard' : 'Clipboard access unavailable in this browser',
            ok ? 'success' : 'error'
          )
        })
      }
      setIsExportMenuOpen(false)
    },
    [activeObservation, showToast]
  )

  const isActiveSitePinned = useMemo(() => {
    if (!pinnedObservation || !activeObservation) return false
    return (
      Math.abs(pinnedObservation.coordinate.latitude - activeObservation.coordinate.latitude) < 1e-5 &&
      Math.abs(pinnedObservation.coordinate.longitude - activeObservation.coordinate.longitude) < 1e-5
    )
  }, [pinnedObservation, activeObservation])

  const handleTogglePinSite = useCallback(() => {
    if (!activeObservation) return
    if (isActiveSitePinned) {
      setPinnedObservation(null)
      showToast('Site A unpinned', 'info')
    } else {
      setPinnedObservation(activeObservation)
      showToast('Pinned as Site A for comparison', 'success')
    }
  }, [activeObservation, isActiveSitePinned, setPinnedObservation, showToast])

  const handleResetToGlobal = useCallback(() => {
    const worldArea = studyAreaRegistry.get('world')
    const store = useGlobalStore.getState()
    store.setActiveStudyArea(worldArea)
    eventBus.dispatch('StudyAreaChanged', worldArea)
    scientificRenderingEngine.setMaxBounds(undefined as any)
    scientificRenderingEngine.flyTo(20, 0, worldArea.defaultZoom)
  }, [])

  const handleClearSelection = useCallback(() => {
    abortActiveObservationRequest()
    scientificRenderingEngine.setSelectionMarker(null, null)
    const store = useGlobalStore.getState()
    store.setSelectedCoordinate(null)
    store.setActiveObservation(null)
    store.setError(null)
  }, [])

  const handleToggleBookmark = useCallback(() => {
    if (!selectedCoordinate) return
    if (isCurrentBookmarked) {
      const target = useGlobalStore.getState().bookmarks.find((b) => isSameCoordinate(b, selectedCoordinate))
      if (target) removeBookmark(target)
      showToast('Removed site bookmark', 'info')
    } else {
      addBookmark(selectedCoordinate)
      showToast('Saved site to Bookmarks', 'success')
    }
  }, [selectedCoordinate, isCurrentBookmarked, removeBookmark, addBookmark, showToast])

  const handleLocateMe = useCallback(() => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      showToast('Geolocation is not supported in this browser', 'error')
      return
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const coord: Coordinate = {
          latitude: Number(pos.coords.latitude.toFixed(5)),
          longitude: Number(pos.coords.longitude.toFixed(5)),
        }
        void selectCoordinateWithCommand(coord, 10)
      },
      () => {
        showToast('Unable to retrieve your current location', 'error')
      },
      { enableHighAccuracy: true, timeout: 8000 }
    )
  }, [selectCoordinateWithCommand, showToast])

  const handleHomeReset = useCallback(() => {
    const store = useGlobalStore.getState()
    if (activeStudyArea.id === 'world') {
      scientificRenderingEngine.setMaxBounds(undefined as any)
      scientificRenderingEngine.flyTo(20, 0, activeStudyArea.defaultZoom)
    } else {
      const leftPadding = sidebarOpen ? 64 + effectiveLeftWidth + 20 : 50
      const rightPadding = infoPanelOpen ? 16 + effectiveRightWidth + 20 : 50
      scientificRenderingEngine.fitBounds(activeStudyArea.bounds, {
        padding: { top: 80, bottom: 80, left: leftPadding, right: rightPadding },
        duration: 1200,
      })
    }

    abortActiveObservationRequest()
    scientificRenderingEngine.setSelectionMarker(null, null)
    store.setSelectedCoordinate(null)
    store.setActiveObservation(null)
    store.setSidebarOpen(false)
    if (!isMobile) {
      store.setInfoPanelOpen(true)
    }
  }, [activeStudyArea, sidebarOpen, effectiveLeftWidth, infoPanelOpen, effectiveRightWidth, isMobile])

  const handleProfileChange = useCallback((idx: number) => {
    const store = useGlobalStore.getState()
    const profiles = store.activeObservation?.profiles || []
    const targetLayers = profiles[idx]?.layers || []
    const horizonIdx = Math.max(
      0,
      HORIZON_IDS.indexOf(store.activeDepthHorizon as (typeof HORIZON_IDS)[number])
    )
    store.setActiveProfileIndex(idx)
    store.setActiveLayerIndex(
      targetLayers.length > 0 ? Math.min(horizonIdx, targetLayers.length - 1) : null
    )
  }, [])

  const handleLayerSelect = useCallback((idx: number | null) => {
    const store = useGlobalStore.getState()
    store.setActiveLayerIndex(idx)
    if (idx !== null && idx >= 0 && idx < HORIZON_IDS.length) {
      const targetHorizon = HORIZON_IDS[idx]
      if (store.activeDepthHorizon !== targetHorizon) {
        store.setActiveDepthHorizon(targetHorizon)
      }
    }
  }, [])

  const renderScientificProfile = () => {
    if (!selectedCoordinate) {
      return (
        <div className="flex-1 p-5 text-theme-text-sec text-[13px] flex flex-col gap-4 overflow-y-auto overscroll-contain font-sans leading-relaxed select-none">
          {/* Hero Summary */}
          <div className="flex flex-col gap-2 pb-3 border-b border-theme-border">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <BrandLogo className="w-6 h-6 shrink-0" />
                <h3 className="text-[14px] font-bold text-theme-text leading-tight">
                  Global Soil Explorer
                </h3>
              </div>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-bold bg-teal-500/15 text-teal-800 dark:text-teal-300 border border-teal-500/30 shrink-0">
                HWSD v2.0
              </span>
            </div>
            <p className="text-[11.5px] font-mono text-theme-text-muted">
              HWSD v2.0 · 30″ grid · 0–200 cm · WRB 2022 &amp; FAO-90
            </p>
          </div>

          {/* One-Click Benchmark Soil Sites & Guided Tour */}
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-1">
              <span className="text-[11px] font-bold text-theme-text-muted uppercase tracking-wider flex items-center gap-1.5 min-w-0">
                <Compass className="w-3.5 h-3.5 text-teal-700 dark:text-teal-400 shrink-0" />
                <span className="leading-tight">Benchmark Soil Sites</span>
              </span>
              <button
                type="button"
                onClick={() => void selectCoordinateWithCommand(BENCHMARK_SITES[0].coordinate, BENCHMARK_SITES[0].zoom)}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-teal-500/12 border border-teal-600/30 text-[10px] font-bold text-teal-800 dark:text-teal-300 hover:bg-teal-500/20 cursor-pointer whitespace-nowrap shrink-0"
                title={`Start 4-stop global tour at ${BENCHMARK_SITES[0].name}`}
              >
                <span>Guided Tour</span>
                <ChevronRight className="w-3 h-3" aria-hidden="true" />
              </button>
            </div>
            <div className="grid grid-cols-1 gap-1.5">
              {BENCHMARK_SITES.map((site) => (
                <button
                  key={site.id}
                  type="button"
                  onClick={() => void selectCoordinateWithCommand(site.coordinate, site.zoom)}
                  className="flex flex-col @[290px]:flex-row @[290px]:items-center justify-between gap-1 @[290px]:gap-2 p-2.5 rounded-xl bg-theme-card border border-theme-border hover:border-teal-600/50 dark:hover:border-teal-400/50 transition-colors cursor-pointer text-left group"
                >
                  <div className="min-w-0 flex-1">
                    <div className="text-[12.5px] font-bold text-theme-text group-hover:text-teal-800 dark:group-hover:text-teal-300 leading-snug">
                      {site.name}
                    </div>
                    <div className="text-[11px] text-theme-text-muted leading-snug">
                      {site.region} · {site.soilHint}
                    </div>
                  </div>
                  <span className="text-[10px] font-mono font-semibold text-theme-text-muted tabular-nums whitespace-nowrap shrink-0">
                    {formatCoordinatePair(site.coordinate.latitude, site.coordinate.longitude, coordFormat, 1).combined}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )
    }

    if (loading && !activeObservation) {
      return (
        <div className="flex-1 p-6 text-theme-text-sec text-[15px] flex flex-col items-center justify-center gap-4 font-sans">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-teal-500" />
          <p className="text-theme-text-sec font-medium">Loading soil profile...</p>
        </div>
      )
    }

    if (error && !activeObservation) {
      const displayMsg =
        error.includes('Network Error') ||
        error.includes('Failed to fetch') ||
        error.includes('ERR_CONNECTION_REFUSED') ||
        error.includes('AxiosError')
          ? 'Unable to connect to the soil dataset service. Please check your network connection or ensure the server is running.'
          : error

      return (
        <div className="flex-1 p-6 text-theme-text-sec text-[15px] flex flex-col gap-4 overflow-y-auto font-sans">
          <div
            role="alert"
            className="bg-red-500/10 border border-red-500/40 p-4 rounded-xl text-[13px] text-red-800 dark:bg-red-950/30 dark:border-red-800/60 dark:text-red-300"
          >
            <span className="font-semibold block mb-1 font-sans">Data Query Status</span>
            <p className="leading-relaxed">{displayMsg}</p>
          </div>
        </div>
      )
    }

    if (!activeObservation && !loading) {
      const formattedCoord = formatCoordinatePair(
        selectedCoordinate.latitude,
        selectedCoordinate.longitude,
        coordFormat,
        4
      )
      return (
        <div className="flex-1 p-5 text-theme-text-sec text-[13px] flex flex-col gap-4 overflow-y-auto font-sans">
          <div className="p-4 rounded-xl bg-theme-card border border-theme-border flex flex-col gap-2.5">
            <div className="flex items-center justify-between gap-2 border-b border-theme-border-sec pb-2">
              <span className="text-[12px] font-bold uppercase tracking-wider text-theme-text">
                No Soil Mapping Unit
              </span>
              <span className="text-[11px] font-mono font-semibold text-theme-text-muted">
                {formattedCoord.combined}
              </span>
            </div>
            <p className="text-[12.5px] text-theme-text-sec leading-relaxed">
              Outside mapped <strong className="text-theme-text">HWSD v2.0</strong> soil coverage (ocean, water, glacier, urban, or rock).
            </p>
            {historyCounts.undoCount > 0 && (
              <button
                type="button"
                onClick={() => void handleUndo()}
                className="mt-1 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-stone-900 text-white hover:bg-stone-800 dark:bg-teal-500/20 dark:text-teal-200 dark:border dark:border-teal-500/40 font-semibold text-[12px] transition-colors cursor-pointer self-start"
              >
                <Undo2 className="w-3.5 h-3.5" />
                <span>Back to previous location</span>
              </button>
            )}
          </div>
        </div>
      )
    }

    const obs = activeObservation || { profiles: [] }
    const profiles = obs.profiles || []
    const activeProfile = profiles[activeProfileIndex] || profiles[0]

    return (
      <div className="flex-1 text-theme-text-sec text-[14px] flex flex-col overflow-y-auto overscroll-contain select-none relative">
        {error && activeObservation && (
          <div
            role="alert"
            className="mx-3.5 mt-3 bg-red-500/10 border border-red-500/40 p-3 rounded-xl text-[13px] text-red-800 dark:bg-red-950/30 dark:border-red-800/60 dark:text-red-300"
          >
            <span className="font-semibold block font-sans">Data Refresh Alert</span>
            <p className="leading-relaxed mt-0.5">
              {error.includes('Network Error') ||
              error.includes('Failed to fetch') ||
              error.includes('ERR_CONNECTION_REFUSED') ||
              error.includes('AxiosError')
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
              profiles={profiles}
              activeProfileIndex={activeProfileIndex}
              onProfileChange={handleProfileChange}
            />
          )}

          {pinnedObservation && activeObservation && (
            <SiteComparisonCard
              pinnedObservation={pinnedObservation}
              activeObservation={activeObservation}
              onUnpin={() => {
                setPinnedObservation(null)
                showToast('Site A unpinned', 'info')
              }}
            />
          )}

          {activeProfile ? (
            <>
              <LayerList
                layers={activeProfile.layers || []}
                activeLayerIndex={activeLayerIndex}
                onLayerSelect={handleLayerSelect}
                unitProfiles={profiles}
                activeProfileIndex={activeProfileIndex}
              />

              <ClassificationCard profile={activeProfile} />
            </>
          ) : (
            !loading && <div className="px-3.5 py-3 text-[13px] text-theme-text-muted italic">No profile data available.</div>
          )}
        </Suspense>
      </div>
    )
  }

  const renderSidebarContent = () => {
    switch (activeTab) {
      case 'data': {
        return (
          <div className="flex flex-col gap-3 text-[13px] text-theme-text-sec font-sans select-none">
            {/* Compact Study Region Selector */}
            <div className="flex items-center justify-between gap-2 p-2.5 rounded-xl border border-theme-border bg-theme-card">
              <label htmlFor="study-area-select" className="text-[11.5px] font-extrabold text-theme-text uppercase tracking-wider shrink-0">
                Region
              </label>
              <select
                id="study-area-select"
                value={activeStudyArea.id}
                onChange={handleStudyAreaChange}
                className="flex-1 min-w-0 bg-theme-btn-bg border border-theme-border hover:border-teal-500/30 px-2 py-1 rounded-lg text-theme-text text-[12.5px] font-medium outline-none transition-colors cursor-pointer font-sans"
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

            {/* Layer Manager & Legends */}
            <Suspense fallback={PanelLazyFallback}>
              <LayerLegendPanel />
            </Suspense>
          </div>
        )
      }
      case 'measure':
        return (
          <Suspense fallback={PanelLazyFallback}>
            <MeasureDrawPanel onOpenTab={setActiveTab} />
          </Suspense>
        )
      case 'analyze':
        return (
          <Suspense fallback={PanelLazyFallback}>
            <SoilAnalysisPanel onOpenTab={setActiveTab} />
          </Suspense>
        )
      case 'import':
        return (
          <Suspense fallback={PanelLazyFallback}>
            <DataConnectPanel onOpenTab={setActiveTab} />
          </Suspense>
        )
      case 'workspace':
        return (
          <div className="flex flex-col gap-4 font-sans">
            <Suspense fallback={PanelLazyFallback}>
              <BookmarksPanel />
            </Suspense>

            {/* Saved Views Panel */}
            <div className="border border-theme-border bg-theme-card p-3 rounded-xl flex flex-col gap-2.5 text-[13px]">
              <div className="flex flex-wrap justify-between items-center gap-1.5 border-b border-theme-border-sec pb-1.5 select-none">
                <span className="font-semibold text-theme-text uppercase tracking-wider text-[12px]">Saved Views</span>
                <button
                  type="button"
                  onClick={handleSaveView}
                  className="text-[11.5px] px-2.5 py-1 rounded-lg bg-stone-900 text-white font-bold dark:bg-teal-500/20 dark:text-teal-300 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                >
                  Capture View
                </button>
              </div>

              {savedViews.length > 0 ? (
                <ul className="flex flex-col gap-1 max-h-48 overflow-y-auto pr-1">
                  {savedViews.map((v) => (
                    <li key={v.id} className="flex items-center justify-between gap-2 p-1.5 rounded bg-theme-btn-bg/40 border border-theme-border hover:border-theme-border/80 text-[12px]">
                      <button
                        type="button"
                        onClick={() => handleLoadView(v)}
                        className="font-medium text-theme-text-sec hover:text-theme-text leading-snug break-words flex-1 text-left cursor-pointer"
                        title={v.name}
                      >
                        {v.name}
                      </button>
                      <button
                        type="button"
                        onClick={(e) => handleDeleteView(v.id, e)}
                        className="p-0.5 text-stone-700 hover:text-red-600 dark:text-slate-300 shrink-0 cursor-pointer"
                        title="Delete View"
                        aria-label={`Delete ${v.name}`}
                      >
                        <Trash2 className="w-3.5 h-3.5 stroke-[2]" />
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="text-theme-text-muted italic text-[12px] text-center p-1 select-none">
                  No saved views yet.
                </div>
              )}
            </div>
          </div>
        )

      case 'settings':
        return (
          <div className="flex flex-col gap-3 text-[13px] text-theme-text-sec font-sans select-none">
            <div className="flex flex-col gap-2.5 p-3 border border-theme-border bg-theme-card rounded-xl">
              <span className="font-bold text-theme-text uppercase tracking-wider text-[12px] border-b border-theme-border/40 pb-1">
                Display Preferences
              </span>
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="settings-depth-units" className="text-theme-text-muted text-[12px]">
                  Depth Units
                </label>
                <div
                  id="settings-depth-units"
                  role="group"
                  aria-label="Depth Dimension Units"
                  className="flex bg-theme-btn-bg rounded-lg p-0.5 border border-theme-btn-border"
                >
                  <button
                    type="button"
                    aria-pressed={depthUnits === 'cm'}
                    onClick={() => setDepthUnits('cm')}
                    className={`px-2 py-0.5 rounded-md text-[11.5px] font-semibold transition-colors cursor-pointer ${
                      depthUnits === 'cm'
                        ? 'bg-stone-900 text-white shadow-sm dark:bg-teal-500 dark:text-slate-950'
                        : 'text-theme-text-muted hover:text-theme-text'
                    }`}
                  >
                    cm
                  </button>
                  <button
                    type="button"
                    aria-pressed={depthUnits === 'in'}
                    onClick={() => setDepthUnits('in')}
                    className={`px-2 py-0.5 rounded-md text-[11.5px] font-semibold transition-colors cursor-pointer ${
                      depthUnits === 'in'
                        ? 'bg-stone-900 text-white shadow-sm dark:bg-teal-500 dark:text-slate-950'
                        : 'text-theme-text-muted hover:text-theme-text'
                    }`}
                  >
                    in
                  </button>
                </div>
              </div>
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="settings-coord-format" className="text-theme-text-muted text-[12px]">
                  Coordinates
                </label>
                <div
                  id="settings-coord-format"
                  role="group"
                  aria-label="Coordinate Display Format"
                  className="flex bg-theme-btn-bg rounded-lg p-0.5 border border-theme-btn-border"
                >
                  <button
                    type="button"
                    aria-pressed={coordFormat === 'decimal'}
                    onClick={() => setCoordFormat('decimal')}
                    className={`px-2 py-0.5 rounded-md text-[11.5px] font-semibold transition-colors cursor-pointer ${
                      coordFormat === 'decimal'
                        ? 'bg-stone-900 text-white shadow-sm dark:bg-teal-500 dark:text-slate-950'
                        : 'text-theme-text-muted hover:text-theme-text'
                    }`}
                  >
                    Decimal
                  </button>
                  <button
                    type="button"
                    aria-pressed={coordFormat === 'dms'}
                    onClick={() => setCoordFormat('dms')}
                    className={`px-2 py-0.5 rounded-md text-[11.5px] font-semibold transition-colors cursor-pointer ${
                      coordFormat === 'dms'
                        ? 'bg-stone-900 text-white shadow-sm dark:bg-teal-500 dark:text-slate-950'
                        : 'text-theme-text-muted hover:text-theme-text'
                    }`}
                  >
                    DMS
                  </button>
                </div>
              </div>
              <div className="flex items-center justify-between gap-2 pt-1 border-t border-theme-border-sec">
                <label htmlFor="settings-place-labels" className="text-theme-text-muted text-[12px]">
                  Place Labels
                </label>
                <div
                  id="settings-place-labels"
                  role="group"
                  aria-label="Basemap Place Labels"
                  className="flex bg-theme-btn-bg rounded-lg p-0.5 border border-theme-btn-border"
                >
                  <button
                    type="button"
                    aria-pressed={basemapLabels}
                    onClick={() => {
                      if (!basemapLabels) handleToggleBasemapLabels()
                    }}
                    className={`px-2 py-0.5 rounded-md text-[11.5px] font-semibold transition-colors cursor-pointer ${
                      basemapLabels
                        ? 'bg-stone-900 text-white shadow-sm dark:bg-teal-500 dark:text-slate-950'
                        : 'text-theme-text-muted hover:text-theme-text'
                    }`}
                  >
                    On
                  </button>
                  <button
                    type="button"
                    aria-pressed={!basemapLabels}
                    onClick={() => {
                      if (basemapLabels) handleToggleBasemapLabels()
                    }}
                    className={`px-2 py-0.5 rounded-md text-[11.5px] font-semibold transition-colors cursor-pointer ${
                      !basemapLabels
                        ? 'bg-stone-900 text-white shadow-sm dark:bg-teal-500 dark:text-slate-950'
                        : 'text-theme-text-muted hover:text-theme-text'
                    }`}
                  >
                    Off
                  </button>
                </div>
              </div>
            </div>

            <details className="group border border-theme-border bg-theme-card rounded-xl p-3">
              <summary className="font-bold text-theme-text uppercase tracking-wider text-[12px] flex items-center justify-between cursor-pointer list-none">
                <span className="flex items-center gap-1.5">
                  <HelpCircle className="w-3.5 h-3.5 text-stone-900 dark:text-teal-400 stroke-[2]" />
                  <span>Keyboard Shortcuts</span>
                </span>
                <ChevronRight className="w-3.5 h-3.5 text-theme-text-muted transition-transform group-open:rotate-90" />
              </summary>
              <div className="flex flex-col gap-1.5 mt-2.5 pt-2 border-t border-theme-border-sec text-[12px]">
                <div className="flex justify-between items-center gap-2">
                  <span className="text-theme-text-muted min-w-0">Close Popover / Drawer:</span>
                  <kbd className="px-1.5 py-0.5 bg-theme-btn-bg border border-theme-btn-border rounded text-[11px] font-mono text-theme-text font-bold whitespace-nowrap shrink-0">
                    Esc
                  </kbd>
                </div>
                <div className="flex justify-between items-center gap-2">
                  <span className="text-theme-text-muted min-w-0">Zoom In / Out:</span>
                  <kbd className="px-1.5 py-0.5 bg-theme-btn-bg border border-theme-btn-border rounded text-[11px] font-mono text-theme-text font-bold whitespace-nowrap shrink-0">
                    + / -
                  </kbd>
                </div>
                <div className="flex justify-between items-center gap-2">
                  <span className="text-theme-text-muted min-w-0">Step Horizon (D1–D7):</span>
                  <kbd className="px-1.5 py-0.5 bg-theme-btn-bg border border-theme-btn-border rounded text-[11px] font-mono text-theme-text font-bold whitespace-nowrap shrink-0">
                    [ / ]
                  </kbd>
                </div>
                <div className="flex justify-between items-center gap-2">
                  <span className="text-theme-text-muted min-w-0">Undo / Redo Selection:</span>
                  <kbd className="px-1.5 py-0.5 bg-theme-btn-bg border border-theme-btn-border rounded text-[11px] font-mono text-theme-text font-bold whitespace-nowrap shrink-0">
                    ⌘/Ctrl+Z
                  </kbd>
                </div>
                <div className="flex justify-between items-center gap-2">
                  <span className="text-theme-text-muted min-w-0">Pan Map View:</span>
                  <kbd className="px-1.5 py-0.5 bg-theme-btn-bg border border-theme-btn-border rounded text-[11px] font-mono text-theme-text font-bold whitespace-nowrap shrink-0">
                    Arrow Keys
                  </kbd>
                </div>
              </div>
            </details>

            <details className="group border border-theme-border bg-theme-card rounded-xl p-3">
              <summary className="font-bold text-theme-text uppercase tracking-wider text-[12px] flex items-center justify-between cursor-pointer list-none">
                <span className="flex items-center gap-1.5">
                  <FileText className="w-3.5 h-3.5 text-stone-900 dark:text-teal-400 stroke-[2] shrink-0" />
                  <span>Policies, History &amp; AI Docs</span>
                </span>
                <ChevronRight className="w-3.5 h-3.5 text-theme-text-muted transition-transform group-open:rotate-90" />
              </summary>
              <div className="pt-2 mt-2.5 border-t border-theme-border-sec">
                <div className="grid grid-cols-1 @[250px]:grid-cols-2 gap-1.5 text-[11.5px]">
                  <Link
                    to="/history"
                    className="px-2 py-1.5 rounded-lg bg-theme-btn-bg border border-theme-btn-border text-theme-text hover:border-teal-500 transition-colors flex items-center justify-center text-center font-medium leading-tight"
                  >
                    History &amp; Dataset
                  </Link>
                  <Link
                    to="/privacy"
                    className="px-2 py-1.5 rounded-lg bg-theme-btn-bg border border-theme-btn-border text-theme-text hover:border-teal-500 transition-colors flex items-center justify-center text-center font-medium leading-tight"
                  >
                    Privacy Policy
                  </Link>
                  <Link
                    to="/security"
                    className="px-2 py-1.5 rounded-lg bg-theme-btn-bg border border-theme-btn-border text-theme-text hover:border-teal-500 transition-colors flex items-center justify-center text-center font-medium leading-tight"
                  >
                    Security Policy
                  </Link>
                  <Link
                    to="/acknowledgements"
                    className="px-2 py-1.5 rounded-lg bg-theme-btn-bg border border-theme-btn-border text-theme-text hover:border-teal-500 transition-colors flex items-center justify-center text-center font-medium leading-tight"
                  >
                    Credits &amp; MIT License
                  </Link>
                  <Link
                    to="/contributions"
                    className="px-2 py-1.5 rounded-lg bg-theme-btn-bg border border-theme-btn-border text-theme-text hover:border-teal-500 transition-colors flex items-center justify-center text-center font-medium leading-tight"
                  >
                    Contributions
                  </Link>
                  <a
                    href="/llms.txt"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-2 py-1.5 rounded-lg bg-theme-btn-bg border border-theme-btn-border text-theme-text hover:border-teal-500 transition-colors flex items-center justify-center text-center font-medium leading-tight"
                  >
                    AI Guide (llms.txt)
                  </a>
                </div>
                <p className="text-[11px] text-theme-text-muted leading-snug mt-2">
                  MIT Open Source · FAO HWSD v2.0 (30″ grid) · No tracking cookies
                </p>
              </div>
            </details>
          </div>
        )
      default:
        return null
    }
  }

  const nextThemeLabel =
    theme === 'light'
      ? 'Switch to Dark Theme'
      : theme === 'dark'
        ? 'Switch to High Contrast Theme'
        : 'Switch to Light Theme'

  return (
    <div
      data-right-panel-open={infoPanelOpen ? 'true' : undefined}
      style={
        !isMobile && infoPanelOpen
          ? ({ '--map-attrib-right': `${effectiveRightWidth + 20}px` } as React.CSSProperties)
          : undefined
      }
      className="relative w-screen h-dvh overflow-hidden bg-theme-bg select-none font-sans text-theme-text"
    >
      {/* 1. Scientific Rendering Engine Map Layer Container */}
      <div
        id="map-canvas-container"
        ref={mapContainerRef}
        className="absolute inset-0 w-full h-full z-0 bg-theme-bg"
      />

      {/* Left & Right Drawers */}
      <div className="absolute inset-0 pointer-events-none z-15">
        {/* Left Side Panel Drawer (aligned flush beside desktop command rail) */}
        <aside
          aria-label="Explorer Sidebar"
          aria-hidden={!sidebarOpen}
          style={
            !isMobile
              ? { width: `${effectiveLeftWidth}px` }
              : undefined
          }
          className={`@container print-hide absolute top-[60px] md:top-[68px] left-[62px] md:left-[76px] right-3 md:right-auto p-3 border border-theme-border bg-theme-panel backdrop-blur-sm rounded-2xl shadow-premium shrink-0 max-h-[calc(100dvh-7.75rem)] overflow-hidden z-15 flex flex-col will-change-transform ${
            sidebarOpen
              ? 'translate-x-0 opacity-100 pointer-events-auto visible'
              : '-translate-x-6 opacity-0 pointer-events-none invisible'
          } ${isResizingLeft ? '' : 'transition-[transform,opacity,visibility] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)]'}`}
        >
          <div
            onMouseDown={handleLeftPanelMouseDown}
            className="hidden md:block w-1.5 h-full cursor-col-resize hover:bg-stone-400/50 active:bg-stone-500 transition-colors z-20 absolute right-0 top-0 rounded-r-2xl select-none"
          />
          <div className="flex flex-col gap-2.5 flex-1 min-h-0 w-full select-none">
            <div className="flex items-center justify-between border-b border-theme-border/40 pb-2 shrink-0">
              <div className="flex items-center gap-2">
                <span className="font-extrabold text-[13px] text-theme-text uppercase tracking-wider">
                  {activeTab === 'data' && 'Explorer'}
                  {activeTab === 'measure' && 'Measure & Draw'}
                  {activeTab === 'analyze' && 'Soil Analysis'}
                  {activeTab === 'import' && 'Import & API'}
                  {activeTab === 'workspace' && 'Workspace'}
                  {activeTab === 'settings' && 'Settings'}
                </span>
              </div>
              <button
                type="button"
                onClick={() => useGlobalStore.getState().setSidebarOpen(false)}
                className="p-1 rounded-md hover:bg-theme-btn-bg text-stone-900 dark:text-slate-200 cursor-pointer transition-colors"
                title="Close Drawer"
                aria-label="Close Explorer Drawer"
              >
                <X className="w-4 h-4 stroke-[2]" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto overscroll-contain pr-0.5 min-h-0">
              {renderSidebarContent()}
            </div>
          </div>
        </aside>

        {/* Right Side Group (Scientific Info Panel - smooth GPU slide) */}
        <aside
          id="printable-soil-report"
          aria-label="Scientific Profile Panel"
          aria-hidden={!infoPanelOpen}
          style={
            !isMobile
              ? { width: `${effectiveRightWidth}px` }
              : undefined
          }
          className={`@container absolute top-[60px] md:top-4 right-3 md:right-4 left-[62px] bottom-12 md:left-auto md:bottom-auto flex flex-col border border-theme-border bg-theme-panel backdrop-blur-sm rounded-2xl shadow-premium shrink-0 md:h-[calc(100dvh-2rem)] overflow-hidden z-15 will-change-transform ${
            infoPanelOpen
              ? 'translate-x-0 opacity-100 pointer-events-auto visible'
              : 'translate-x-8 opacity-0 pointer-events-none invisible'
          } ${isResizingRight ? '' : 'transition-[transform,opacity,visibility] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)]'}`}
        >
          <div
            onMouseDown={handleRightPanelMouseDown}
            className="hidden md:block print-hide w-1.5 h-full cursor-col-resize hover:bg-stone-400/50 active:bg-stone-500 transition-colors z-20 absolute left-0 top-0 rounded-l-2xl select-none"
          />

          {/* Unified Single-Row Panel Header */}
          <div className="px-3 py-2.5 border-b border-theme-border flex items-center bg-theme-btn-bg/15 min-h-12 justify-between select-none rounded-t-2xl shrink-0 gap-1.5">
            <div className="flex items-center gap-1.5 min-w-0">
              <h2 className="font-black text-theme-text tracking-normal lg:tracking-wider text-[11.5px] @[315px]:text-[13px] lg:text-[14px] uppercase whitespace-nowrap">
                Soil Profile
              </h2>
              {selectedCoordinate && (() => {
                const tourIdx = BENCHMARK_SITES.findIndex(
                  (s) =>
                    Math.abs(s.coordinate.latitude - selectedCoordinate.latitude) < 0.05 &&
                    Math.abs(s.coordinate.longitude - selectedCoordinate.longitude) < 0.05
                )
                if (tourIdx < 0) return null
                const nextSite = BENCHMARK_SITES[(tourIdx + 1) % BENCHMARK_SITES.length]
                return (
                  <button
                    type="button"
                    onClick={() => void selectCoordinateWithCommand(nextSite.coordinate, nextSite.zoom)}
                    title={`Next Tour Stop: ${nextSite.name} (${nextSite.region})`}
                    className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md text-[10px] font-bold bg-teal-500/12 border border-teal-600/30 text-teal-800 dark:text-teal-300 hover:bg-teal-500/20 cursor-pointer whitespace-nowrap"
                  >
                    <span>{`Tour ${tourIdx + 1}/${BENCHMARK_SITES.length}`}</span>
                    <ChevronRight className="w-3 h-3" aria-hidden="true" />
                  </button>
                )
              })()}
            </div>

            <div className="print-hide flex items-center gap-1 ml-auto shrink-0">
              {activeObservation && (
                <>
                  <button
                    type="button"
                    onClick={handleToggleBookmark}
                    className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
                      isCurrentBookmarked
                        ? 'bg-teal-500/18 text-teal-800 dark:text-teal-300'
                        : 'text-theme-text-muted hover:text-theme-text hover:bg-theme-btn-bg'
                    }`}
                    title={isCurrentBookmarked ? 'Remove Bookmark' : 'Save Bookmark'}
                    aria-label={isCurrentBookmarked ? 'Remove Bookmark' : 'Save Bookmark'}
                    aria-pressed={isCurrentBookmarked}
                  >
                    <BookmarkIcon className={`w-3.5 h-3.5 ${isCurrentBookmarked ? 'fill-current' : ''}`} />
                  </button>

                  <button
                    type="button"
                    onClick={handleTogglePinSite}
                    aria-pressed={isActiveSitePinned}
                    aria-label={isActiveSitePinned ? 'Unpin Site A' : 'Pin as Site A for Comparison'}
                    className={`inline-flex items-center gap-1 px-1.5 @[340px]:px-2 py-1 rounded-lg text-[11px] font-bold border transition-colors cursor-pointer ${
                      isActiveSitePinned
                        ? 'bg-stone-900 text-white border-stone-900 dark:bg-teal-500/20 dark:text-teal-200 dark:border-teal-400/50'
                        : 'bg-theme-btn-bg border-theme-btn-border text-theme-text hover:border-teal-600/40'
                    }`}
                  >
                    {isActiveSitePinned ? (
                      <>
                        <PinOff className="w-3 h-3" />
                        <span className="hidden @[340px]:inline">Unpin</span>
                      </>
                    ) : (
                      <>
                        <Pin className="w-3 h-3" />
                        <span className="hidden @[340px]:inline">{pinnedObservation ? 'Site A' : 'Pin'}</span>
                      </>
                    )}
                  </button>

                  {/* Unified Export & Actions Menu */}
                  <div ref={exportMenuContainerRef} className="relative shrink-0">
                    <button
                      type="button"
                      onClick={() => setIsExportMenuOpen((prev) => !prev)}
                      aria-expanded={isExportMenuOpen}
                      aria-haspopup="menu"
                      aria-label="Export Observation Menu"
                      className="inline-flex items-center gap-1 px-1.5 @[340px]:px-2 py-1 rounded-lg text-[11px] font-bold bg-theme-btn-bg border border-theme-btn-border text-theme-text hover:border-teal-600/40 transition-colors cursor-pointer"
                    >
                      <Download className="w-3 h-3" />
                      <span className="hidden @[320px]:inline">Export</span>
                      <ChevronDown className="w-3 h-3" />
                    </button>

                    {isExportMenuOpen && (
                      <div
                        role="menu"
                        aria-label="Observation Export Formats"
                        className="absolute right-0 top-8 w-48 bg-theme-panel backdrop-blur-sm border border-theme-border rounded-xl shadow-premium p-1 z-30 flex flex-col gap-0.5 animate-fade-in"
                      >
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            handleCopyCoordinates()
                            setIsExportMenuOpen(false)
                          }}
                          className="w-full text-left px-2.5 py-1.5 rounded-lg text-[12px] font-semibold text-theme-text hover:bg-theme-btn-bg cursor-pointer flex items-center gap-2"
                        >
                          <Copy className="w-3.5 h-3.5 text-theme-text-muted" />
                          <span>Copy Coordinates</span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            handleShareObservation()
                            setIsExportMenuOpen(false)
                          }}
                          className="w-full text-left px-2.5 py-1.5 rounded-lg text-[12px] font-semibold text-theme-text hover:bg-theme-btn-bg cursor-pointer flex items-center gap-2"
                        >
                          <Share2 className="w-3.5 h-3.5 text-theme-text-muted" />
                          <span>Share Link</span>
                        </button>
                        <div className="h-px bg-theme-border-sec my-0.5" />
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => handleExportFormat('csv')}
                          className="w-full text-left px-2.5 py-1.5 rounded-lg text-[12px] font-semibold text-theme-text hover:bg-theme-btn-bg cursor-pointer flex items-center justify-between"
                        >
                          <span>CSV Table</span>
                          <span className="text-[10px] font-mono text-theme-text-muted">.csv</span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => handleExportFormat('geojson')}
                          className="w-full text-left px-2.5 py-1.5 rounded-lg text-[12px] font-semibold text-theme-text hover:bg-theme-btn-bg cursor-pointer flex items-center justify-between"
                        >
                          <span>GeoJSON Feature</span>
                          <span className="text-[10px] font-mono text-theme-text-muted">.geojson</span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => handleExportFormat('kml')}
                          className="w-full text-left px-2.5 py-1.5 rounded-lg text-[12px] font-semibold text-theme-text hover:bg-theme-btn-bg cursor-pointer flex items-center justify-between"
                        >
                          <span>Google Earth KML</span>
                          <span className="text-[10px] font-mono text-theme-text-muted">.kml</span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => handleExportFormat('json')}
                          className="w-full text-left px-2.5 py-1.5 rounded-lg text-[12px] font-semibold text-theme-text hover:bg-theme-btn-bg cursor-pointer flex items-center justify-between"
                        >
                          <span>Raw JSON</span>
                          <span className="text-[10px] font-mono text-theme-text-muted">.json</span>
                        </button>
                        <div className="h-px bg-theme-border-sec my-0.5" />
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => handleExportFormat('citation')}
                          className="w-full text-left px-2.5 py-1.5 rounded-lg text-[12px] font-semibold text-theme-text hover:bg-theme-btn-bg cursor-pointer flex items-center gap-1.5"
                        >
                          <FileText className="w-3.5 h-3.5 text-teal-700 dark:text-teal-400" />
                          <span>Copy Citation</span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setIsExportMenuOpen(false)
                            window.print()
                          }}
                          className="w-full text-left px-2.5 py-1.5 rounded-lg text-[12px] font-semibold text-theme-text hover:bg-theme-btn-bg cursor-pointer flex items-center gap-1.5"
                        >
                          <Printer className="w-3.5 h-3.5 text-teal-700 dark:text-teal-400" />
                          <span>Print Site Briefing</span>
                        </button>
                        {selectedCoordinate && (
                          <>
                            <div className="h-px bg-theme-border-sec my-0.5" />
                            <button
                              type="button"
                              role="menuitem"
                              onClick={() => {
                                handleClearSelection()
                                setIsExportMenuOpen(false)
                              }}
                              className="w-full text-left px-2.5 py-1.5 rounded-lg text-[12px] font-semibold text-red-700 dark:text-red-300 hover:bg-red-500/10 cursor-pointer flex items-center gap-2"
                            >
                              <X className="w-3.5 h-3.5" />
                              <span>Clear Selected Site</span>
                            </button>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                  <div className="w-px h-4 bg-theme-border/60 mx-0.5 shrink-0" />
                </>
              )}

              <button
                type="button"
                onClick={() => useGlobalStore.getState().setInfoPanelOpen(false)}
                className="p-1 rounded-lg text-stone-900 dark:text-slate-200 hover:bg-theme-btn-bg cursor-pointer transition-colors duration-200 flex items-center justify-center"
                title="Collapse Scientific Panel"
                aria-label="Collapse Scientific Panel"
                aria-expanded={infoPanelOpen}
              >
                <ChevronRight className="w-4 h-4 stroke-[2]" />
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto">
            {renderScientificProfile()}
          </div>
        </aside>
      </div>

      {/* Floating Center Controls */}
      <div className="print-hide absolute inset-0 pointer-events-none z-20">
        {/* Search Anchor (flush beside Desktop Left Rail; full top bar on Mobile) */}
        <div className="absolute top-3 md:top-4 left-3 right-3 md:right-auto md:left-[76px] z-20 flex items-center gap-2 pointer-events-auto select-none">
          <button
            type="button"
            onClick={handleHomeReset}
            title="Global Soil Explorer — Reset View"
            aria-label="Global Soil Explorer"
            className="md:hidden shrink-0 rounded-xl shadow-premium hover:scale-[1.03] active:scale-[0.98] transition-transform cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
          >
            <BrandLogo className="w-9 h-9" />
          </button>
          <div className="shadow-premium rounded-xl overflow-visible flex-1 md:flex-initial md:w-60 lg:w-72 xl:w-80 shrink-0">
            <SearchBox
              isHeader={true}
              placeholder="Search places or coordinates"
            />
          </div>
          {activeStudyArea.id !== 'world' && (
            <button
              type="button"
              onClick={handleResetToGlobal}
              className="hidden lg:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-theme-panel backdrop-blur-sm border border-theme-border text-[11px] font-bold text-theme-text hover:border-teal-500/40 shadow-premium cursor-pointer transition-colors"
              title="Exit regional lock and return to Global view"
            >
              <span>
                <span className="hidden xl:inline">Locked: </span>
                {activeStudyArea.name.replace(/\s+Regional\s+Grid|\s+Region/i, '')}
              </span>
              <span className="text-teal-700 dark:text-teal-300">· Global</span>
            </button>
          )}
        </div>

        {/* Unified Left Command Rail (Compact Self-Sized Floating Toolbar) */}
        <nav
          aria-label="Workspace Tools"
          className="absolute top-[60px] md:top-4 left-3 md:left-4 z-20 flex flex-col gap-1.5 font-sans items-center p-1.5 bg-theme-panel backdrop-blur-sm border border-theme-border rounded-2xl shadow-premium pointer-events-auto select-none w-11 md:w-12 max-h-[calc(100dvh-7.5rem)] md:max-h-[calc(100dvh-5rem)] overflow-y-auto"
        >
          <button
            type="button"
            onClick={handleHomeReset}
            title="Global Soil Explorer — Reset View"
            aria-label="Reset Globe View"
            className="hidden md:flex shrink-0 rounded-xl hover:scale-[1.04] active:scale-[0.97] transition-transform cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
          >
            <BrandLogo className="w-8 h-8" />
          </button>

          <div className="hidden md:block h-px bg-theme-border/45 w-7 my-0.5 shrink-0" />

          {/* Group 1: Explore & Analyze */}
          <div className="flex flex-col gap-1 items-center w-full shrink-0">
            <button
              type="button"
              onClick={() => handleTabClick('data')}
              aria-label="Explorer"
              aria-pressed={sidebarOpen && activeTab === 'data'}
              aria-expanded={sidebarOpen && activeTab === 'data'}
              className={`p-2 rounded-xl transition-colors cursor-pointer flex items-center justify-center h-9 w-9 ${
                sidebarOpen && activeTab === 'data'
                  ? 'bg-stone-900 text-white shadow-md border border-stone-900 dark:bg-teal-500/15 dark:text-teal-300 dark:border-teal-500/35'
                  : 'text-theme-text-muted hover:text-theme-text hover:bg-theme-btn-bg border border-transparent'
              }`}
              title="Explorer — Layers & Depth"
            >
              <Database className="w-4.5 h-4.5 stroke-[2] dark:stroke-[1.75]" />
            </button>

            <button
              type="button"
              onClick={() => handleTabClick('measure')}
              aria-label="Measure & Draw"
              aria-pressed={sidebarOpen && activeTab === 'measure'}
              aria-expanded={sidebarOpen && activeTab === 'measure'}
              className={`p-2 rounded-xl transition-colors cursor-pointer flex items-center justify-center h-9 w-9 ${
                sidebarOpen && activeTab === 'measure'
                  ? 'bg-stone-900 text-white shadow-md border border-stone-900 dark:bg-teal-500/15 dark:text-teal-300 dark:border-teal-500/35'
                  : 'text-theme-text-muted hover:text-theme-text hover:bg-theme-btn-bg border border-transparent'
              }`}
              title="Measure & Draw"
            >
              <Ruler className="w-4.5 h-4.5 stroke-[2] dark:stroke-[1.75]" />
            </button>

            <button
              type="button"
              onClick={() => handleTabClick('analyze')}
              aria-label="Soil Analysis"
              aria-pressed={sidebarOpen && activeTab === 'analyze'}
              aria-expanded={sidebarOpen && activeTab === 'analyze'}
              className={`p-2 rounded-xl transition-colors cursor-pointer flex items-center justify-center h-9 w-9 ${
                sidebarOpen && activeTab === 'analyze'
                  ? 'bg-stone-900 text-white shadow-md border border-stone-900 dark:bg-teal-500/15 dark:text-teal-300 dark:border-teal-500/35'
                  : 'text-theme-text-muted hover:text-theme-text hover:bg-theme-btn-bg border border-transparent'
              }`}
              title="Soil Analysis"
            >
              <BarChart3 className="w-4.5 h-4.5 stroke-[2] dark:stroke-[1.75]" />
            </button>
          </div>

          <div className="h-px bg-theme-border/45 w-6 shrink-0" />

          {/* Group 2: Saved Views & Data Import */}
          <div className="flex flex-col gap-1 items-center w-full shrink-0">
            <button
              type="button"
              onClick={() => handleTabClick('workspace')}
              aria-label="Workspace"
              aria-pressed={sidebarOpen && activeTab === 'workspace'}
              aria-expanded={sidebarOpen && activeTab === 'workspace'}
              className={`p-2 rounded-xl transition-colors cursor-pointer flex items-center justify-center h-9 w-9 ${
                sidebarOpen && activeTab === 'workspace'
                  ? 'bg-stone-900 text-white shadow-md border border-stone-900 dark:bg-teal-500/15 dark:text-teal-300 dark:border-teal-500/35'
                  : 'text-theme-text-muted hover:text-theme-text hover:bg-theme-btn-bg border border-transparent'
              }`}
              title="Saved Bookmarks & Views"
            >
              <BookmarkIcon className="w-4.5 h-4.5 stroke-[2] dark:stroke-[1.75]" />
            </button>

            <button
              type="button"
              onClick={() => handleTabClick('import')}
              aria-label="Import & API"
              aria-pressed={sidebarOpen && activeTab === 'import'}
              aria-expanded={sidebarOpen && activeTab === 'import'}
              className={`p-2 rounded-xl transition-colors cursor-pointer flex items-center justify-center h-9 w-9 ${
                sidebarOpen && activeTab === 'import'
                  ? 'bg-stone-900 text-white shadow-md border border-stone-900 dark:bg-teal-500/15 dark:text-teal-300 dark:border-teal-500/35'
                  : 'text-theme-text-muted hover:text-theme-text hover:bg-theme-btn-bg border border-transparent'
              }`}
              title="Import & GIS API"
            >
              <Upload className="w-4.5 h-4.5 stroke-[2] dark:stroke-[1.75]" />
            </button>
          </div>

          {/* Bottom Utility Anchors (Settings & Theme) */}
          <div className="flex flex-col gap-1 items-center w-full shrink-0 pt-1.5 border-t border-theme-border/45">
            <button
              type="button"
              onClick={() => handleTabClick('settings')}
              aria-label="Settings"
              aria-pressed={sidebarOpen && activeTab === 'settings'}
              aria-expanded={sidebarOpen && activeTab === 'settings'}
              className={`p-2 rounded-xl transition-colors cursor-pointer flex items-center justify-center h-9 w-9 ${
                sidebarOpen && activeTab === 'settings'
                  ? 'bg-stone-900 text-white shadow-md border border-stone-900 dark:bg-teal-500/15 dark:text-teal-300 dark:border-teal-500/35'
                  : 'text-theme-text-muted hover:text-theme-text hover:bg-theme-btn-bg border border-transparent'
              }`}
              title="Settings"
            >
              <Settings className="w-4.5 h-4.5 stroke-[2] dark:stroke-[1.75]" />
            </button>

            <button
              type="button"
              onClick={() =>
                setTheme((prev) =>
                  prev === 'light' ? 'dark' : prev === 'dark' ? 'high-contrast' : 'light'
                )
              }
              aria-label={nextThemeLabel}
              title={nextThemeLabel}
              className="p-2 rounded-xl text-theme-text-muted hover:text-theme-text hover:bg-theme-btn-bg border border-transparent transition-colors cursor-pointer h-9 w-9 flex items-center justify-center"
            >
              {theme === 'light' ? (
                <Sun className="w-4.5 h-4.5 stroke-[2]" />
              ) : theme === 'dark' ? (
                <Moon className="w-4.5 h-4.5 stroke-[2]" />
              ) : (
                <Contrast className="w-4.5 h-4.5 stroke-[2]" />
              )}
            </button>
          </div>
        </nav>

        {/* Top-Right Compact View & Navigation Controls (2 Horizontal Pills) */}
        <div
          className={`absolute top-[60px] md:top-4 right-3 md:right-4 z-20 ${
            isMobile && (infoPanelOpen || sidebarOpen) ? 'hidden' : 'flex'
          } items-end sm:items-center pointer-events-none ${
            isResizingRight ? '' : 'transition-[right,opacity] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)]'
          }`}
          style={!isMobile && infoPanelOpen ? { right: `${effectiveRightWidth + 24}px` } : undefined}
        >
          <div
            role="group"
            aria-label="Map View and Navigation Controls"
            className="flex flex-col sm:flex-row items-end sm:items-center gap-1.5 select-none"
          >
            {/* Pill 1: Basemap & 3D Projection */}
            <div
              ref={basemapContainerRef}
              className="relative pointer-events-auto flex items-center bg-theme-panel backdrop-blur-sm border border-theme-border rounded-xl shadow-premium h-9 divide-x divide-theme-border-sec"
            >
              <button
                type="button"
                onClick={() => setIsBasemapGalleryOpen((prev) => !prev)}
                aria-label="Basemap Gallery"
                aria-expanded={isBasemapGalleryOpen}
                className={`h-full w-9 rounded-l-xl hover:bg-theme-btn-bg text-stone-900 dark:text-teal-400 transition-colors cursor-pointer flex items-center justify-center ${
                  isBasemapGalleryOpen ? 'bg-stone-200 dark:bg-teal-500/15' : ''
                }`}
                title="Basemap Gallery & Labels"
              >
                <MapIcon className="w-4 h-4 stroke-[2] dark:stroke-[1.75]" />
              </button>

              <button
                type="button"
                onClick={() => {
                  const nextProj = mapProjection === 'globe' ? 'mercator' : 'globe'
                  setMapProjection(nextProj)
                  scientificRenderingEngine.setProjection(nextProj)
                  showToast(
                    nextProj === 'globe' ? 'Switched to 3D Globe (WGS84)' : 'Switched to Mercator (EPSG:3857)',
                    'info'
                  )
                }}
                aria-label={
                  mapProjection === 'globe'
                    ? 'Switch to Flat Mercator (EPSG:3857)'
                    : 'Switch to 3D Globe (WGS84)'
                }
                aria-pressed={mapProjection === 'globe'}
                className={`h-full w-9 rounded-r-xl hover:bg-theme-btn-bg text-stone-900 dark:text-theme-text transition-colors cursor-pointer flex items-center justify-center ${
                  mapProjection === 'globe' ? 'bg-stone-200 dark:bg-teal-500/15 dark:text-teal-300' : ''
                }`}
                title={
                  mapProjection === 'globe'
                    ? 'Projection: 3D Globe (Click for Flat EPSG:3857)'
                    : 'Projection: EPSG:3857 (Click for 3D Globe)'
                }
              >
                <Globe className="w-4 h-4 stroke-[2] dark:stroke-[1.75]" />
              </button>

              {isBasemapGalleryOpen && (
                <div
                  role="menu"
                  aria-label="Available Basemaps"
                  className="absolute right-0 top-11 w-44 bg-theme-panel backdrop-blur-sm border border-theme-border rounded-xl shadow-premium p-1.5 z-30 flex flex-col gap-1 animate-fade-in select-none"
                >
                  <span className="px-2 py-0.5 text-[10px] font-extrabold uppercase tracking-wider text-theme-text-muted">
                    Basemap
                  </span>
                  {availableBasemaps.map((bm) => {
                    const isSelected = basemap === bm.id
                    const Icon = bm.Icon
                    return (
                      <button
                        key={bm.id}
                        type="button"
                        role="menuitemradio"
                        aria-checked={isSelected}
                        aria-label={`${bm.name} Basemap`}
                        onClick={() => handleSelectBasemap(bm.id)}
                        title={`${bm.name} (${bm.desc})`}
                        className={`flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg border cursor-pointer transition-colors text-left ${
                          isSelected
                            ? 'bg-stone-900 text-white border-stone-900 shadow-sm dark:bg-teal-500/20 dark:border-teal-400 dark:text-teal-200'
                            : 'border-transparent hover:bg-theme-btn-bg text-theme-text-sec hover:text-theme-text'
                        }`}
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <Icon className="w-4 h-4 shrink-0" />
                          <span className="flex flex-col min-w-0 leading-tight">
                            <span className="text-[12px] font-bold leading-snug">{bm.name}</span>
                            <span
                              className={`text-[10px] leading-snug ${
                                isSelected ? 'text-white/75 dark:text-teal-200/75' : 'text-theme-text-muted'
                              }`}
                            >
                              {bm.desc}
                            </span>
                          </span>
                        </span>
                        {isSelected && <Check className="w-3.5 h-3.5 shrink-0" />}
                      </button>
                    )
                  })}
                  <div className="h-px bg-theme-border/40 my-0.5" />
                  <button
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={basemapLabels}
                    onClick={handleToggleBasemapLabels}
                    className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg hover:bg-theme-btn-bg text-theme-text-sec hover:text-theme-text cursor-pointer text-left text-[12px] font-semibold"
                  >
                    <span className="flex items-center gap-2">
                      <Tag className="w-3.5 h-3.5 shrink-0" />
                      <span>Place Labels</span>
                    </span>
                    <span
                      className={`text-[10px] font-mono font-bold px-1.5 py-0.5 rounded ${
                        basemapLabels
                          ? 'bg-stone-900 text-white dark:bg-teal-500/25 dark:text-teal-300'
                          : 'bg-theme-btn-bg text-theme-text-muted'
                      }`}
                    >
                      {basemapLabels ? 'ON' : 'OFF'}
                    </span>
                  </button>
                </div>
              )}
            </div>

            {/* Pill 2: Camera Navigation (-, +, Locate, Home) */}
            <div className="pointer-events-auto flex items-center bg-theme-panel backdrop-blur-sm border border-theme-border rounded-xl shadow-premium h-9 divide-x divide-theme-border-sec overflow-hidden">
              <button
                type="button"
                onClick={handleZoomOut}
                aria-label="Zoom Out"
                className="h-full w-9 hover:bg-theme-btn-bg text-stone-900 hover:text-stone-950 dark:text-theme-text dark:hover:text-teal-300 transition-colors cursor-pointer flex items-center justify-center"
                title="Zoom Out (-)"
              >
                <Minus className="w-4 h-4 stroke-[2] dark:stroke-[1.75]" />
              </button>

              <button
                type="button"
                onClick={handleZoomIn}
                aria-label="Zoom In"
                className="h-full w-9 hover:bg-theme-btn-bg text-stone-900 hover:text-stone-950 dark:text-theme-text dark:hover:text-teal-300 transition-colors cursor-pointer flex items-center justify-center"
                title="Zoom In (+)"
              >
                <Plus className="w-4 h-4 stroke-[2] dark:stroke-[1.75]" />
              </button>

              <button
                type="button"
                onClick={handleLocateMe}
                aria-label="Locate My Position"
                className="h-full w-9 hover:bg-theme-btn-bg text-stone-900 hover:text-stone-950 dark:text-theme-text dark:hover:text-teal-300 transition-colors cursor-pointer flex items-center justify-center"
                title="Inspect My Location"
              >
                <LocateFixed className="w-4 h-4 stroke-[2] dark:stroke-[1.75]" />
              </button>

              <button
                type="button"
                onClick={handleHomeReset}
                aria-label="Reset Map View"
                className="h-full w-9 hover:bg-theme-btn-bg text-stone-900 hover:text-stone-950 dark:text-theme-text dark:hover:text-teal-300 transition-colors cursor-pointer flex items-center justify-center"
                title="Home Reset"
              >
                <Home className="w-4 h-4 stroke-[2] dark:stroke-[1.75]" />
              </button>
            </div>
          </div>
        </div>

        {/* Bottom-Right Floating Layer Legend Anchor */}
        <div
          className={`absolute bottom-10 right-3 md:right-4 z-20 ${
            isMobile && (infoPanelOpen || sidebarOpen) ? 'hidden' : 'flex'
          } items-end pointer-events-none ${
            isResizingRight ? '' : 'transition-[right,opacity] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)]'
          }`}
          style={!isMobile && infoPanelOpen ? { right: `${effectiveRightWidth + 24}px` } : undefined}
        >
          <FloatingLayerLegend
            embeddedInDock={true}
            hideCollapsedPill={activeTab === 'data'}
            onOpenLayers={handleOpenLayersFromLegend}
            hiddenOnMobile={infoPanelOpen || sidebarOpen}
          />
        </div>

        {/* Persistent edge tab toggle (hidden on mobile while left sheet spans full width) */}
        {!infoPanelOpen && !(isMobile && sidebarOpen) && (
          <button
            type="button"
            onClick={() => {
              const store = useGlobalStore.getState()
              if (window.innerWidth < 1024) {
                store.setSidebarOpen(false)
              }
              store.setInfoPanelOpen(true)
            }}
            aria-label="Open Scientific Profile Panel"
            aria-expanded={infoPanelOpen}
            className="absolute top-1/2 -translate-y-1/2 right-0 z-20 p-2.5 rounded-l-xl bg-theme-panel backdrop-blur-sm border border-r-0 border-theme-border hover:border-stone-800 text-stone-950 dark:text-teal-300 shadow-md transition-colors cursor-pointer flex items-center justify-center h-12 w-9 pointer-events-auto select-none"
            title="Open Scientific Panel"
          >
            <ChevronLeft className="w-5 h-5 stroke-[2] dark:stroke-[1.75]" />
          </button>
        )}

        {/* Isolated Map Status Bar + Hover Tooltip */}
        <MapHoverOverlay mapReadyGen={mapReadyGen} />
      </div>

      {/* Floating Active Drawing HUD Pill: centered in unoccluded map canvas; hidden under mobile sheets */}
      <DrawingToolHud
        isMobile={isMobile}
        sidebarOpen={sidebarOpen}
        infoPanelOpen={infoPanelOpen}
        effectiveLeftWidth={effectiveLeftWidth}
        effectiveRightWidth={effectiveRightWidth}
      />

      {/* Floating Toast Notification Overlay */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="print-hide absolute top-4 left-1/2 -translate-x-1/2 z-50 pointer-events-auto flex items-center gap-2.5 px-4 py-2 bg-theme-panel backdrop-blur-sm border border-teal-500/35 text-theme-text rounded-xl shadow-premium animate-fade-in font-sans"
        >
          <span
            className={`w-1.5 h-1.5 rounded-full shrink-0 ${
              toast.type === 'error'
                ? 'bg-red-500 animate-pulse'
                : toast.type === 'info'
                  ? 'bg-sky-500 animate-pulse'
                  : 'bg-teal-500'
            }`}
          />
          <span className="font-semibold text-[13px] leading-none">{toast.message}</span>
        </div>
      )}
    </div>
  )
}
