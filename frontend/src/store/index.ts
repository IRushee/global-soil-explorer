import { create } from 'zustand'
import { Coordinate, SoilObservation, StudyArea, OverlayLayer, MapToolMode } from '../types'
import type { CsvCoordinateRow, GisShape } from '../utils/gisFormats'
import { configService } from '../services/config'
import { studyAreaRegistry } from '../services/studyArea'

// Slices State Interfaces
export interface ApplicationSlice {
  isInitialized: boolean
  setInitialized: (val: boolean) => void
}

export interface LayerValueFilter {
  min: number | null
  max: number | null
}

export interface MapSlice {
  center: [number, number]
  zoom: number
  basemap: string
  basemapLabels: boolean
  mapProjection: 'globe' | 'mercator'
  overlays: OverlayLayer[]
  mapToolMode: MapToolMode
  toolVertices: Coordinate[]
  importedShapes: GisShape[]
  importedCsvPoints: CsvCoordinateRow[]
  layerValueFilters: Record<string, LayerValueFilter>
  setCenter: (center: [number, number]) => void
  setZoom: (zoom: number) => void
  setBasemap: (basemap: string) => void
  setBasemapLabels: (visible: boolean) => void
  setMapProjection: (projection: 'globe' | 'mercator') => void
  setOverlays: (overlays: OverlayLayer[]) => void
  setMapToolMode: (mode: MapToolMode) => void
  setToolVertices: (vertices: Coordinate[]) => void
  addToolVertex: (vertex: Coordinate) => void
  clearToolVertices: () => void
  setImportedShapes: (shapes: GisShape[]) => void
  setImportedCsvPoints: (rows: CsvCoordinateRow[]) => void
  setLayerValueFilter: (layerId: string, min: number | null, max: number | null) => void
}

export interface SelectionSlice {
  selectedCoordinate: Coordinate | null
  activeObservation: SoilObservation | null
  pinnedObservation: SoilObservation | null
  loading: boolean
  error: string | null
  activeProfileIndex: number
  activeLayerIndex: number | null
  setSelectedCoordinate: (coord: Coordinate | null) => void
  setActiveObservation: (obs: SoilObservation | null) => void
  setPinnedObservation: (obs: SoilObservation | null) => void
  setLoading: (loading: boolean) => void
  setError: (error: string | null) => void
  setActiveProfileIndex: (index: number) => void
  setActiveLayerIndex: (index: number | null) => void
}

export interface LayoutSlice {
  sidebarOpen: boolean
  infoPanelOpen: boolean
  activePanelTab: 'summary' | 'profiles' | 'charts' | 'export'
  toggleSidebar: () => void
  setSidebarOpen: (open: boolean) => void
  setInfoPanelOpen: (open: boolean) => void
  setActivePanelTab: (tab: 'summary' | 'profiles' | 'charts' | 'export') => void
}

export interface ConfigurationSlice {
  activeStudyArea: StudyArea
  activeDatasetId: string
  activeRendererId: string
  activeDepthHorizon: string
  depthUnits: 'cm' | 'in'
  coordFormat: 'decimal' | 'dms'
  setActiveStudyArea: (studyArea: StudyArea) => void
  setActiveDatasetId: (datasetId: string) => void
  setActiveRendererId: (rendererId: string) => void
  setActiveDepthHorizon: (horizon: string) => void
  setDepthUnits: (units: 'cm' | 'in') => void
  setCoordFormat: (format: 'decimal' | 'dms') => void
}

export interface Bookmark extends Coordinate {
  id: string
  name: string
}

export interface WorkspaceSlice {
  workspaceId: string
  bookmarks: Coordinate[]
  savedProjects: any[]
  history: Coordinate[]
  addBookmark: (coord: Coordinate) => void
  removeBookmark: (coord: Coordinate) => void
  renameBookmark: (coord: Coordinate, newName: string) => void
  addHistory: (coord: Coordinate) => void
  clearHistory: () => void
}

export interface FeatureFlagsSlice {
  flags: Record<string, boolean>
  setFlag: (flag: string, enabled: boolean) => void
}

// Combined Global Store State
export type GlobalStoreState = ApplicationSlice &
  MapSlice &
  SelectionSlice &
  LayoutSlice &
  ConfigurationSlice &
  WorkspaceSlice &
  FeatureFlagsSlice

const defaultStudyArea = studyAreaRegistry.get('world')
const config = configService.get()

function readStoredValue<T>(key: string, fallback: T): T {
  try {
    const raw = typeof window !== 'undefined' ? window.localStorage.getItem(key) : null
    if (!raw) return fallback
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

function readStoredString<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  try {
    const raw = typeof window !== 'undefined' ? window.localStorage.getItem(key) : null
    return raw && (allowed as readonly string[]).includes(raw) ? (raw as T) : fallback
  } catch {
    return fallback
  }
}

function writeStoredJson(key: string, value: unknown): void {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(key, JSON.stringify(value))
    }
  } catch {
    // ignore storage quota errors
  }
}

export const useGlobalStore = create<GlobalStoreState>((set) => ({
  // ApplicationSlice
  isInitialized: false,
  setInitialized: (val) => set({ isInitialized: val }),

  // MapSlice
  center: [worldStudyAreaCenterLongitude(defaultStudyArea), worldStudyAreaCenterLatitude(defaultStudyArea)],
  zoom: defaultStudyArea.defaultZoom,
  basemap: defaultStudyArea.availableBasemaps[0] || 'satellite',
  basemapLabels: readStoredString('gse_basemap_labels', ['true', 'false'] as const, 'true') === 'true',
  mapProjection: readStoredString('gse_projection', ['globe', 'mercator'] as const, 'mercator'),
  overlays: [],
  mapToolMode: 'inspect',
  toolVertices: [],
  importedShapes: [],
  importedCsvPoints: [],
  layerValueFilters: {},
  setCenter: (center) => set({ center }),
  setZoom: (zoom) => set({ zoom }),
  setBasemap: (basemap) => set({ basemap }),
  setBasemapLabels: (basemapLabels) => {
    try {
      if (typeof window !== 'undefined') window.localStorage.setItem('gse_basemap_labels', String(basemapLabels))
    } catch {
      // ignore storage errors
    }
    set({ basemapLabels })
  },
  setMapProjection: (mapProjection) => {
    try {
      if (typeof window !== 'undefined') window.localStorage.setItem('gse_projection', mapProjection)
    } catch {
      // ignore storage errors
    }
    set({ mapProjection })
  },
  setOverlays: (overlays) => set({ overlays }),
  setMapToolMode: (mapToolMode) => set({ mapToolMode }),
  setToolVertices: (toolVertices) => set({ toolVertices }),
  addToolVertex: (vertex) => set((state) => ({ toolVertices: [...state.toolVertices, vertex] })),
  clearToolVertices: () => set({ toolVertices: [] }),
  setImportedShapes: (importedShapes) => set({ importedShapes }),
  setImportedCsvPoints: (importedCsvPoints) => set({ importedCsvPoints }),
  setLayerValueFilter: (layerId, min, max) =>
    set((state) => {
      const next = { ...state.layerValueFilters }
      if (min === null && max === null) {
        delete next[layerId]
      } else {
        next[layerId] = { min, max }
      }
      return { layerValueFilters: next }
    }),

  // SelectionSlice
  selectedCoordinate: null,
  activeObservation: null,
  pinnedObservation: null,
  loading: false,
  error: null,
  activeProfileIndex: 0,
  activeLayerIndex: null,
  setSelectedCoordinate: (selectedCoordinate) => set({ selectedCoordinate }),
  setActiveObservation: (activeObservation) => set({ activeObservation }),
  setPinnedObservation: (pinnedObservation) => set({ pinnedObservation }),
  setLoading: (loading) => set({ loading }),
  setError: (error) => set({ error }),
  setActiveProfileIndex: (activeProfileIndex) => set({ activeProfileIndex }),
  setActiveLayerIndex: (activeLayerIndex) => set({ activeLayerIndex }),

  // LayoutSlice
  sidebarOpen: false,
  infoPanelOpen: true,
  activePanelTab: 'summary',
  toggleSidebar: () => set((state) => ({ sidebarOpen: !state.sidebarOpen })),
  setSidebarOpen: (sidebarOpen) => set({ sidebarOpen }),
  setInfoPanelOpen: (infoPanelOpen) => set({ infoPanelOpen }),
  setActivePanelTab: (activePanelTab) => set({ activePanelTab }),

  // ConfigurationSlice
  activeStudyArea: defaultStudyArea,
  activeDatasetId: config.activeDatasetId,
  activeRendererId: config.activeRendererId,
  activeDepthHorizon: 'D1',
  depthUnits: readStoredString('gse_units', ['cm', 'in'] as const, 'cm'),
  coordFormat: readStoredString('gse_coord_format', ['decimal', 'dms'] as const, 'decimal'),
  setActiveStudyArea: (activeStudyArea) => set({ activeStudyArea }),
  setActiveDatasetId: (activeDatasetId) => set({ activeDatasetId }),
  setActiveRendererId: (activeRendererId) => set({ activeRendererId }),
  setActiveDepthHorizon: (activeDepthHorizon) => set({ activeDepthHorizon }),
  setDepthUnits: (depthUnits) => {
    try {
      if (typeof window !== 'undefined') window.localStorage.setItem('gse_units', depthUnits)
    } catch {
      // ignore storage errors
    }
    set({ depthUnits })
  },
  setCoordFormat: (coordFormat) => {
    try {
      if (typeof window !== 'undefined') window.localStorage.setItem('gse_coord_format', coordFormat)
    } catch {
      // ignore storage errors
    }
    set({ coordFormat })
  },

  // WorkspaceSlice
  workspaceId: 'workspace_default',
  bookmarks: readStoredValue<Coordinate[]>('gse_bookmarks', []),
  savedProjects: [],
  history: readStoredValue<Coordinate[]>('gse_history', []),
  addBookmark: (coord) => set((state) => {
    const exists = state.bookmarks.some(b => b.latitude === coord.latitude && b.longitude === coord.longitude)
    if (exists) return {}

    const newBookmark: Bookmark = {
      latitude: coord.latitude,
      longitude: coord.longitude,
      id: `bookmark-${Date.now()}`,
      name: (coord as any).name || `Location (${coord.latitude.toFixed(4)}, ${coord.longitude.toFixed(4)})`
    }
    const next = [...state.bookmarks, newBookmark]
    writeStoredJson('gse_bookmarks', next)
    return { bookmarks: next }
  }),
  removeBookmark: (coord) =>
    set((state) => {
      const next = state.bookmarks.filter(
        (b) => b.latitude !== coord.latitude || b.longitude !== coord.longitude
      )
      writeStoredJson('gse_bookmarks', next)
      return { bookmarks: next }
    }),
  renameBookmark: (coord, newName) =>
    set((state) => {
      const next = state.bookmarks.map((b) => {
        if (b.latitude === coord.latitude && b.longitude === coord.longitude) {
          return { ...b, name: newName }
        }
        return b
      })
      writeStoredJson('gse_bookmarks', next)
      return { bookmarks: next }
    }),
  addHistory: (coord) => set((state) => {
    const filteredHistory = state.history.filter(h => h.latitude !== coord.latitude || h.longitude !== coord.longitude)
    const newHistoryItem = {
      latitude: coord.latitude,
      longitude: coord.longitude,
      id: `history-${Date.now()}`,
      name: (coord as any).name || `Search (${coord.latitude.toFixed(4)}, ${coord.longitude.toFixed(4)})`,
    }
    const next = [newHistoryItem, ...filteredHistory].slice(0, 50)
    writeStoredJson('gse_history', next)
    return { history: next }
  }),
  clearHistory: () => {
    writeStoredJson('gse_history', [])
    return set({ history: [] })
  },

  // FeatureFlagsSlice
  flags: { ...config.featureFlags },
  setFlag: (flag, enabled) =>
    set((state) => ({ flags: { ...state.flags, [flag]: enabled } })),
}))

// Helpers to extract coordinate centers safely
function worldStudyAreaCenterLongitude(area: StudyArea): number {
  return (area.bounds[0][0] + area.bounds[1][0]) / 2
}

function worldStudyAreaCenterLatitude(area: StudyArea): number {
  return (area.bounds[0][1] + area.bounds[1][1]) / 2
}
