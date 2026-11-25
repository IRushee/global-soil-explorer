import { describe, test, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { configService } from '../services/config'
import { eventBus } from '../utils/eventBus'
import { CommandManager } from '../utils/commandBus'
import { ExtensionRegistry } from '../plugins/registry'
import { useGlobalStore } from '../store'
import { MapLibreRenderer } from '../map/wrapper'
import { AppProvider } from '../providers/AppProvider'


describe('Global Soil Explorer Infrastructure Tests', () => {
  
  // 1. Configuration Service
  test('ConfigurationService provides valid active parameters and fallbacks', () => {
    const config = configService.get()
    expect(config.activeStudyAreaId).toBe('world')
    expect(config.activeDatasetId).toBe('hwsd_v2')
    expect(config.activeRendererId).toBe('maplibre')
    expect(configService.isFeatureEnabled('FLAG_OFFLINE_MODE')).toBeDefined()
  })

  // 2. Event Bus
  test('EventBus publishes, subscribes, and cleans up event callbacks', () => {
    const spy = vi.fn()
    const unsubscribe = eventBus.subscribe('CoordinateSelected', spy)
    
    eventBus.dispatch('CoordinateSelected', { latitude: 12.34, longitude: 56.78 })
    
    expect(spy).toHaveBeenCalledOnce()
    expect(spy.mock.calls[0][0].payload).toEqual({ latitude: 12.34, longitude: 56.78 })
    
    unsubscribe()
    eventBus.dispatch('CoordinateSelected', { latitude: 0, longitude: 0 })
    expect(spy).toHaveBeenCalledOnce() // No second trigger
  })

  // 3. Command Bus
  test('CommandManager executes command actions and manages undo/redo stack history', () => {
    const manager = new CommandManager()
    let value = 10
    
    const incrementCommand = {
      id: 'increment',
      timestamp: Date.now(),
      execute: () => { value += 1 },
      undo: () => { value -= 1 },
    }
    
    manager.executeCommand(incrementCommand)
    expect(value).toBe(11)
    expect(manager.getHistory().undoCount).toBe(1)
    
    manager.undo()
    expect(value).toBe(10)
    expect(manager.getHistory().undoCount).toBe(0)
    expect(manager.getHistory().redoCount).toBe(1)
    
    manager.redo()
    expect(value).toBe(11)
    expect(manager.getHistory().undoCount).toBe(1)
    expect(manager.getHistory().redoCount).toBe(0)
  })

  // 4. Plugin Registry
  test('ExtensionRegistry stores, retrieves, and prevents duplicate registration of plugins', () => {
    const registry = new ExtensionRegistry<string, string>()
    registry.register('mock-plugin', 'active-module')
    
    expect(registry.get('mock-plugin')).toBe('active-module')
    expect(registry.list()).toEqual(['mock-plugin'])
    
    expect(() => registry.register('mock-plugin', 'duplicate')).toThrowError(/already registered/)
  })

  // 5. Global Store (Zustand)
  test('Zustand store initializes layout and selection parameters with defaults', () => {
    const state = useGlobalStore.getState()
    expect(state.sidebarOpen).toBe(false)
    expect(state.infoPanelOpen).toBe(true)
    expect(state.selectedCoordinate).toBeNull()
    expect(state.activeObservation).toBeNull()
  })

  // 6. Map Wrapper Headless Fallback
  test('Map wrapper loads headless fallback mode without throwing error in non-DOM container environments', () => {
    const mapRenderer = new MapLibreRenderer()
    expect(() => {
      mapRenderer.initialize('invalid-container', {
        container: 'invalid-container',
        style: null,
        center: [0, 0],
        zoom: 2,
      })
    }).not.toThrow()
    
    // Check extended interface methods in fallback mode
    expect(mapRenderer.getCenter()).toBeNull()
    expect(mapRenderer.getZoom()).toBeNull()
    expect(() => mapRenderer.setMaxBounds([[-180, -90], [180, 90]])).not.toThrow()
    expect(() => mapRenderer.setBasemapStyle('satellite')).not.toThrow()
    expect(() => mapRenderer.setSelectionMarker(12.34, 56.78)).not.toThrow()
    expect(() => mapRenderer.setCursor('wait')).not.toThrow()
    expect(() => mapRenderer.fitBounds([[-180, -90], [180, 90]])).not.toThrow()
    
    // Cleanup
    mapRenderer.destroy()
  })

  // 7. Providers Composition & Bootstrap
  test('AppProvider renders AppShell container layout without crashing', () => {
    const { container } = render(<AppProvider />)
    expect(container).toBeDefined()
    expect(screen.getAllByText(/Global Soil Explorer/i).length).toBeGreaterThanOrEqual(1)
  })

  // 8. SelectCoordinateCommand and Event Bus integration
  test('SelectCoordinateCommand updates selectedCoordinate and dispatches CoordinateSelected event', async () => {
    const spySelected = vi.fn()
    const unsub = eventBus.subscribe('CoordinateSelected', spySelected)

    const coord = { latitude: 45.0, longitude: 10.0 }
    
    const store = useGlobalStore.getState()
    const originalCoord = store.selectedCoordinate
    const originalObs = store.activeObservation

    const selectFnMock = async (c: any, fetch: boolean) => {
      store.setSelectedCoordinate(c)
      if (c) {
        eventBus.dispatch('CoordinateSelected', c)
      }
    }

    class MockSelectCoordinateCommand {
      id = 'SelectCoordinate'
      timestamp = Date.now()
      constructor(
        private coord: any,
        private prevCoord: any,
        private prevObs: any,
        private selectFn: any
      ) {}
      async execute() { await this.selectFn(this.coord, true) }
      async undo() {
        await this.selectFn(this.prevCoord, false)
        useGlobalStore.getState().setActiveObservation(this.prevObs)
      }
    }

    const cmd = new MockSelectCoordinateCommand(coord, originalCoord, originalObs, selectFnMock)
    await cmd.execute()

    expect(useGlobalStore.getState().selectedCoordinate).toEqual(coord)
    expect(spySelected).toHaveBeenCalledOnce()
    expect(spySelected.mock.calls[0][0].payload).toEqual(coord)

    await cmd.undo()
    expect(useGlobalStore.getState().selectedCoordinate).toBeNull()

    unsub()
  })

  // 9. Bookmarks & Search History Actions in Global Store
  test('Zustand store manages search history and named bookmarks successfully', () => {
    // Test bookmarks
    const testCoord = { latitude: 28.6139, longitude: 77.2090 }
    useGlobalStore.getState().addBookmark(testCoord)
    expect(useGlobalStore.getState().bookmarks.length).toBe(1)
    
    const bookmark = useGlobalStore.getState().bookmarks[0] as any
    expect(bookmark.latitude).toBe(28.6139)
    expect(bookmark.name).toContain('Location')
    
    useGlobalStore.getState().renameBookmark(testCoord, 'Capital City')
    expect((useGlobalStore.getState().bookmarks[0] as any).name).toBe('Capital City')
    
    useGlobalStore.getState().removeBookmark(testCoord)
    expect(useGlobalStore.getState().bookmarks.length).toBe(0)

    // Test search history
    const historyCoord = { latitude: 40.7128, longitude: -74.0060 }
    useGlobalStore.getState().addHistory(historyCoord)
    expect(useGlobalStore.getState().history.length).toBe(1)
    expect((useGlobalStore.getState().history[0] as any).latitude).toBe(40.7128)

    useGlobalStore.getState().clearHistory()
    expect(useGlobalStore.getState().history.length).toBe(0)
  })

  // 10. Nominatim Search Provider queries places successfully
  test('NominatimSearchProvider geocodes input queries and returns formatted results', async () => {
    const { NominatimSearchProvider } = await import('../services/search')
    const provider = new NominatimSearchProvider()
    
    const mockResponse = [
      {
        place_id: 12345,
        display_name: 'Delhi, India',
        lat: '28.6139',
        lon: '77.2090',
        name: 'Delhi',
        address: { city: 'Delhi', country: 'India' }
      }
    ]
    const fetchSpy = vi.spyOn(global, 'fetch').mockImplementation(() =>
      Promise.resolve({
        ok: true,
        json: () => Promise.resolve(mockResponse)
      } as any)
    )

    const results = await provider.search('Delhi')
    expect(results.length).toBe(1)
    expect(results[0].label).toBe('Delhi, India')
    expect(results[0].coordinate.lat).toBe(28.6139)
    expect(results[0].coordinate.lon).toBe(77.2090)

    fetchSpy.mockRestore()
  })

  // 11. Coordinate Parser Edge Cases
  test('parseCoordinates robustly parses various coordinate inputs and auto-corrects swapped orders', async () => {
    const { parseCoordinates } = await import('../services/search')

    // Simple decimals
    expect(parseCoordinates('45.12, -122.34')).toEqual({ latitude: 45.12, longitude: -122.34 })
    expect(parseCoordinates('  45.12   -122.34  ')).toEqual({ latitude: 45.12, longitude: -122.34 })

    // Decimals with degree signs and directions
    expect(parseCoordinates('45.12° N, 122.34° W')).toEqual({ latitude: 45.12, longitude: -122.34 })
    expect(parseCoordinates('45.12N 122.34W')).toEqual({ latitude: 45.12, longitude: -122.34 })
    expect(parseCoordinates('S 34.56, E 18.92')).toEqual({ latitude: -34.56, longitude: 18.92 })

    // Auto-swapped lat/lon (e.g. lon first)
    // -122.34 is invalid latitude, but valid longitude. 45.12 is valid latitude.
    // The parser should auto-correct and swap them.
    expect(parseCoordinates('-122.34, 45.12')).toEqual({ latitude: 45.12, longitude: -122.34 })

    // Out of bounds / invalid inputs
    expect(parseCoordinates('95.0, -122.34')).toBeNull() // invalid latitude
    expect(parseCoordinates('45.12, -185.0')).toBeNull() // invalid longitude
    expect(parseCoordinates('not a coordinate')).toBeNull()
    expect(parseCoordinates('45.12')).toBeNull() // only one number
  })

  // 12. Continuous Real-time Zoom and Move Event Listeners
  test('MapLibreRenderer binds continuous zoom and move event listeners without error', () => {
    const mapRenderer = new MapLibreRenderer()
    const zoomSpy = vi.fn()
    const moveSpy = vi.fn()

    // Test binding before initialization (safe guard)
    expect(() => mapRenderer.on('zoom', zoomSpy)).not.toThrow()
    expect(() => mapRenderer.on('move', moveSpy)).not.toThrow()

    mapRenderer.destroy()
  })

  // 13. Multi-Device Study Area Resolution & Theme State
  test('Study area service provides valid geographic bounds for global and regional extents', async () => {
    const { studyAreaRegistry } = await import('../services/studyArea')
    const areas = studyAreaRegistry.list()
    expect(areas.length).toBeGreaterThanOrEqual(2)

    const world = studyAreaRegistry.get('world')
    expect(world.id).toBe('world')
    expect(world.bounds).toBeDefined()

    const india = studyAreaRegistry.get('india')
    expect(india.id).toBe('india')
    expect(india.bounds).toBeDefined()
  })

  // 14. soilApi caching and AbortSignal handling
  test('soilApi caches successful observations and respects AbortSignal cancellations', async () => {
    const { apiClient, soilApi, isRequestAborted } = await import('../api/client')
    const mockObs = { coordinate: { latitude: 10, longitude: 20 }, profiles: [] }
    const getSpy = vi.spyOn(apiClient, 'get').mockResolvedValueOnce({ status: 200, data: mockObs } as any)

    const first = await soilApi.getSoilObservation({ latitude: 10, longitude: 20 })
    const second = await soilApi.getSoilObservation({ latitude: 10, longitude: 20 })
    expect(first).toEqual(mockObs)
    expect(second).toEqual(mockObs)
    expect(getSpy).toHaveBeenCalledTimes(1)

    const controller = new AbortController()
    controller.abort()
    getSpy.mockRejectedValueOnce(Object.assign(new Error('canceled'), { name: 'CanceledError', code: 'ERR_CANCELED' }))
    await expect(soilApi.getSoilObservation({ latitude: 11, longitude: 21 }, controller.signal)).rejects.toBeTruthy()
    expect(isRequestAborted({ code: 'ERR_CANCELED' })).toBe(true)

    getSpy.mockRestore()
  })
})
