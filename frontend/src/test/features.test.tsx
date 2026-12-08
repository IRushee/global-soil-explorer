import '@testing-library/jest-dom/vitest'
import { describe, test, expect, vi, beforeEach } from 'vitest'
import { isChunkLoadError } from '../utils/lazyRetry'
import { USDA_TEXTURE_ZONES, matchUsdaPolygonId, projectTexturePoint } from '../utils/textureTriangle'
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { isSameCoordinate, useGlobalStore } from '../store'
import {
  AcknowledgementsPage,
  ContributionsPage,
  HistoryPage,
  PrivacyPage,
  SecurityPage,
} from '../layouts/InfoPages'
import { PluginProvider } from '../providers/PluginProvider'
import { studyAreaRegistry } from '../services/studyArea'
import { apiClient } from '../api/client'
import { FloatingLayerLegend } from '../components/FloatingLayerLegend'
import { LayerLegendPanel } from '../components/LayerLegendPanel'
import { ZonalStatsCard } from '../components/ZonalStatsCard'
import { SearchBox } from '../components/SearchAndNavigation'
import {
  BASEMAPS,
  expandBasemapTileUrls,
  isEsriPlaceholderBytes,
  MapLibreRenderer,
  normalizeBasemapId,
  parseTileCoords,
  replaceTileCoords,
} from '../map/wrapper'
import { FastPlaceSearchProvider, matchBuiltinLocations, parseCoordinates, reverseGeocodeLocation } from '../services/search'
import { SoilDepthProfileChart, SiteComparisonCard, ObservationSummary, LayerList } from '../components/ScientificPanelComponents'
import { MeasureDrawPanel } from '../components/MeasureDrawPanel'
import { SoilAnalysisPanel } from '../components/SoilAnalysisPanel'
import { DataConnectPanel } from '../components/DataConnectPanel'
import { haversineKm, polylineLengthKm, sampleLinePoints, samplePolygonGrid, sphericalPolygonAreaSqM } from '../utils/gisMath'
import { observationToKml, parseGisText, parseGpsCsv, recordsToCsv, shapesToGeoJson, shapesToKml, shapeToWkt } from '../utils/gisFormats'
import {
  computeLegendStopPosition,
  computeProfileAnalytics,
  computeSocStockTHA,
  computeWeightedIntervalSummary,
  resolveObservationOverlayValue,
} from '../utils/soilIndices'
import {
  computeDrawerWidths,
  copyTextToClipboard,
  formatCoordinatePair,
  formatDepthInterval,
  observationToCsv,
  observationToGeoJson,
  formatObservationCitation,
} from '../utils/formatters'
import { SoilObservation, OverlayLayer } from '../types'

const SAMPLE_OBS: SoilObservation = {
  coordinate: { latitude: 28.6139, longitude: 77.209 },
  environmental_context: { koppen_climate: 'BSh - Hot semi-arid' },
  metadata: {
    source: 'HWSD v2.0',
    dataset_version: '2.0',
    library: 'WRB 2022',
    coverage_description: 'National survey',
    reference_identifiers: [['SMU_ID', '12345']],
    codes: { coverage: 1 },
  },
  profiles: [
    {
      sequence_index: 1,
      composition_share: 80,
      classification: {
        taxonomy_standard: 'WRB2',
        class_name: 'Fluvisols',
        codes: { class_symbol: 'FL', wrb2_code: 'FLc' },
      },
      hydrologic_context: {
        drainage_description: 'Well drained',
        codes: { drainage: 'W' },
      },
      land_limitations: {
        root_depth_description: 'Deep (>100 cm)',
        codes: { root_depth: 1 },
      },
      layers: [
        {
          top_depth_cm: 0,
          bottom_depth_cm: 20,
          properties: [],
          texture: {
            usda_texture_description: 'Loam',
            soter_texture_description: 'Medium',
            codes: { usda_texture: 9, soter_texture: 'M' },
          },
          measurements: {
            physical: { sand: 42, silt: 38, clay: 20, bulk_density: 1.38, coarse_fragments: 4 },
            chemical: { ph: 7.4, organic_carbon: 0.9, total_nitrogen: 0.85, cec_soil: 16, base_saturation: 88, electrical_conductivity: 0.6 },
            hydraulic: { available_water_capacity: 150 },
          },
        },
        {
          top_depth_cm: 20,
          bottom_depth_cm: 40,
          properties: [],
          texture: { usda_texture_description: 'Clay loam', codes: { usda_texture: 5 } },
          measurements: {
            physical: { sand: 34, silt: 36, clay: 30, bulk_density: 1.44, coarse_fragments: 5 },
            chemical: { ph: 7.8, organic_carbon: 0.5, total_nitrogen: 0.45, cec_soil: 18, base_saturation: 92, electrical_conductivity: 0.9 },
            hydraulic: {},
          },
        },
      ],
    },
  ],
}

const COMPARE_OBS: SoilObservation = {
  ...SAMPLE_OBS,
  coordinate: { latitude: 48.8566, longitude: 2.3522 },
  profiles: [
    {
      ...SAMPLE_OBS.profiles[0],
      classification: {
        taxonomy_standard: 'WRB2',
        class_name: 'Luvisols',
        codes: { class_symbol: 'LV', wrb2_code: 'LVh' },
      },
      layers: [
        {
          top_depth_cm: 0,
          bottom_depth_cm: 20,
          properties: [],
          texture: { usda_texture_description: 'Silt loam', codes: { usda_texture: 7 } },
          measurements: {
            physical: { sand: 20, silt: 58, clay: 22, bulk_density: 1.3 },
            chemical: { ph: 6.4, organic_carbon: 1.9, cec_soil: 19, base_saturation: 74 },
            hydraulic: { available_water_capacity: 175 },
          },
        },
      ],
    },
  ],
}

describe('Global Soil Explorer Feature & Layer Upgrades', () => {
  beforeEach(() => {
    useGlobalStore.setState({
      overlays: [],
      activeDepthHorizon: 'D1',
      depthUnits: 'cm',
      coordFormat: 'decimal',
      sidebarOpen: false,
      infoPanelOpen: true,
      activeObservation: null,
      pinnedObservation: null,
    })
  })

  test('formatters accurately handle coordinates, units, CSV, GeoJSON, and citations', () => {
    expect(formatCoordinatePair(-33.8688, -122.4194, 'decimal', 2)).toEqual({
      latText: '33.87°S',
      lonText: '122.42°W',
      combined: '-33.87, -122.42',
    })
    const dms = formatCoordinatePair(28.5, -77.25, 'dms')
    expect(dms.latText).toContain('N')
    expect(dms.lonText).toContain('W')

    expect(formatDepthInterval(0, 20, 'cm')).toBe('0–20 cm')
    expect(formatDepthInterval(0, 25.4, 'in')).toBe('0.0–10.0 in')

    const csv = observationToCsv(SAMPLE_OBS)
    expect(csv).toContain('smu_id')
    expect(csv).toContain('12345')
    expect(csv).toContain('Fluvisols')

    const geojson = JSON.parse(observationToGeoJson(SAMPLE_OBS))
    expect(geojson.type).toBe('Feature')
    expect(geojson.geometry.coordinates).toEqual([77.209, 28.6139])
    expect(geojson.properties.dominant_wrb_code).toBe('FL')

    expect(formatObservationCitation(SAMPLE_OBS)).toContain('SMU_ID: 12345')
  })

  test('PluginProvider registers 23 HWSD layers and studyAreaRegistry includes europe', () => {
    render(
      <PluginProvider>
        <div>ready</div>
      </PluginProvider>
    )

    const overlays = useGlobalStore.getState().overlays
    expect(overlays.length).toBe(23)

    const ids = new Set(overlays.map((l) => l.id))
    for (const expectedId of [
      'hwsd_texture',
      'hwsd_texture_usda',
      'hwsd_sand',
      'hwsd_silt',
      'hwsd_clay',
      'hwsd_awc',
      'hwsd_ph',
      'hwsd_oc',
      'hwsd_total_n',
      'hwsd_ec',
      'hwsd_caco3',
      'hwsd_gypsum',
      'hwsd_esp',
      'hwsd_drainage',
      'hwsd_wrb',
      'hwsd_root_depth',
      'hwsd_koppen',
      'hwsd_share',
      'hwsd_mask',
    ]) {
      expect(ids.has(expectedId)).toBe(true)
    }

    const share = overlays.find((l) => l.id === 'hwsd_share')!
    expect(share.depthDependent).toBe(false)
    expect(share.sourceUrl).toBe('/tiles/world/hwsd_share/{z}/{x}/{y}.mvt')

    const mask = overlays.find((l) => l.id === 'hwsd_mask')!
    expect(mask.depthDependent).toBe(true)
    expect(mask.legend.labels.length).toBe(6)
    expect(mask.sourceUrl).toBe('/tiles/world/hwsd_mask/{z}/{x}/{y}.mvt')

    const drainage = overlays.find((l) => l.id === 'hwsd_drainage')!
    expect(drainage.legend.labels.length).toBe(7)

    const wrb = overlays.find((l) => l.id === 'hwsd_wrb')!
    expect(wrb.legend.labels.length).toBe(32)
    expect(wrb.depthDependent).toBe(false)

    expect(studyAreaRegistry.list().length).toBeGreaterThanOrEqual(3)
    expect(studyAreaRegistry.get('world').id).toBe('world')
    expect(studyAreaRegistry.get('india').id).toBe('india')
    expect(studyAreaRegistry.get('europe').id).toBe('europe')
  })

  test('FloatingLayerLegend shows topmost visible overlay, switches depth horizon, and hides overlay', () => {
    const baseLayer = (id: string, title: string, visible: boolean): OverlayLayer => ({
      id,
      title,
      description: title,
      dataset: 'HWSD v2.0',
      category: 'chemical',
      renderer: 'maplibre',
      type: 'vector',
      geometryType: 'fill',
      sourceUrl: `/tiles/world/${id}/{z}/{x}/{y}.mvt`,
      visible,
      opacity: 0.75,
      minZoom: 0,
      maxZoom: 18,
      queryable: true,
      downloadable: false,
      exportable: false,
      cachePolicy: { maxAgeSeconds: 3600, persist: true },
      refreshPolicy: 'never',
      dependencies: [],
      units: 'pH',
      supportedStudyAreas: ['world'],
      depthDependent: true,
      legend: { type: 'continuous', title, unit: 'pH', colors: ['#ef4444', '#10b981'], labels: ['4', '8'] },
      styleRule: { type: 'continuous', property: 'ph', colorRamp: { colors: ['#ef4444', '#10b981'], stops: [4, 8] } },
    })

    useGlobalStore.setState({
      overlays: [baseLayer('hwsd_ph', 'Soil pH (H₂O)', true), baseLayer('hwsd_oc', 'Organic Carbon', true)],
      sidebarOpen: false,
    })

    const openLayersSpy = vi.fn()
    render(<FloatingLayerLegend onOpenLayers={openLayersSpy} />)

    expect(screen.getByText('Soil pH (H₂O)')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Expand Layer Legend' }))
    fireEvent.click(screen.getByRole('button', { name: /Horizon D3/i }))
    expect(useGlobalStore.getState().activeDepthHorizon).toBe('D3')

    fireEvent.click(screen.getByRole('button', { name: 'Hide Soil pH (H₂O)' }))
    expect(useGlobalStore.getState().overlays[0].visible).toBe(false)
  })

  test('ZonalStatsCard posts to /study-area/zonal-statistics and displays returned metrics', async () => {
    const postSpy = vi.spyOn(apiClient, 'post').mockResolvedValueOnce({
      data: {
        data: {
          property_name: 'ph',
          depth_layer: 'D1',
          mean: 6.72,
          min: 4.5,
          max: 8.6,
          std_dev: 0.91,
          count: 412,
          dominant_soil_class: 'Cambisols',
        },
      },
    } as any)

    render(<ZonalStatsCard />)
    fireEvent.click(screen.getByRole('button', { name: /Compute Zonal Summary/i }))

    await waitFor(() => {
      expect(screen.getByText('6.72')).toBeInTheDocument()
    })
    expect(screen.getByText(/n\s*=\s*412/)).toBeInTheDocument()
    expect(screen.getByText('Cambisols')).toBeInTheDocument()
    expect(postSpy).toHaveBeenCalledWith(
      '/study-area/zonal-statistics',
      expect.objectContaining({ study_area_id: 'world', property_name: 'ph', depth_layer: 'D1' })
    )
    postSpy.mockRestore()
  })

  test('SoilDepthProfileChart selects horizons and SiteComparisonCard computes metric deltas', () => {
    const selectSpy = vi.fn()
    render(
      <SoilDepthProfileChart
        layers={SAMPLE_OBS.profiles[0].layers}
        activeLayerIndex={0}
        onSelectLayer={selectSpy}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: /20–40 cm/i }))
    expect(selectSpy).toHaveBeenCalledWith(1)
    expect(screen.getByText('Profile terminates at 40 cm (shallow / bedrock limit)')).toBeInTheDocument()

    render(<LayerList layers={SAMPLE_OBS.profiles[0].layers} activeLayerIndex={0} onLayerSelect={selectSpy} />)
    expect(screen.getAllByText('Profile terminates at 40 cm (shallow / bedrock limit)').length).toBe(2)

    render(
      <ObservationSummary
        observation={{ ...SAMPLE_OBS, environmental_context: { koppen_climate: 'C' } }}
        selectedCoordinate={SAMPLE_OBS.coordinate}
        datasetId="hwsd_v2"
      />
    )
    expect(screen.getByText('C — Temperate')).toBeInTheDocument()

    render(
      <ObservationSummary
        observation={{ ...SAMPLE_OBS, environmental_context: { koppen_climate: 'C — Temperate' } }}
        selectedCoordinate={SAMPLE_OBS.coordinate}
        datasetId="hwsd_v2"
      />
    )
    expect(screen.getAllByText('C — Temperate').length).toBe(2)

    const comparisonView = render(
      <SiteComparisonCard pinnedObservation={SAMPLE_OBS} activeObservation={COMPARE_OBS} />
    )
    expect(within(comparisonView.container).getByText(/Fluvisols/)).toBeInTheDocument()
    expect(within(comparisonView.container).getByText(/^Luvisols/)).toBeInTheDocument()
    // pH delta: 6.4 - 7.4 = -1.00
    expect(within(comparisonView.container).getByText('-1.00')).toBeInTheDocument()

    fireEvent.click(within(comparisonView.container).getByRole('button', { name: /Subsoil \(D2\)/i }))
    expect(within(comparisonView.container).getByText('AWC (Rootable)')).toBeInTheDocument()
    expect(within(comparisonView.container).getByText('150 mm')).toBeInTheDocument()
    expect(within(comparisonView.container).getByText('175 mm')).toBeInTheDocument()
  })

  test('MapLibreRenderer creates valid vector sources (no invalid tileSize: 256) and LayerLegendPanel toggles on row click', () => {
    const renderer = new MapLibreRenderer()
    const addSource = vi.fn()
    const addLayer = vi.fn()
    const mockMap = {
      getSource: vi.fn(() => undefined),
      addSource,
      getLayer: vi.fn(() => undefined),
      addLayer,
      moveLayer: vi.fn(),
      remove: vi.fn(),
    }
    ;(renderer as any).mapInstance = mockMap
    ;(renderer as any).isMapReady = true

    const vectorLayer: OverlayLayer = {
      id: 'hwsd_ph',
      title: 'Soil pH (H₂O)',
      description: 'Soil pH across horizon',
      dataset: 'HWSD v2.0',
      category: 'chemical',
      renderer: 'maplibre',
      type: 'vector',
      geometryType: 'fill',
      sourceUrl: 'https://example.com/v1/tiles/world/hwsd_ph/{z}/{x}/{y}.mvt',
      visible: true,
      opacity: 0.75,
      minZoom: 0,
      maxZoom: 18,
      queryable: true,
      downloadable: false,
      exportable: false,
      cachePolicy: { maxAgeSeconds: 3600, persist: true },
      refreshPolicy: 'never',
      dependencies: [],
      units: 'pH',
      supportedStudyAreas: ['world'],
      legend: { type: 'continuous', title: 'pH', unit: 'pH', colors: ['#ef4444', '#10b981'], labels: ['4', '8'] },
      styleRule: { type: 'continuous', property: 'ph', colorRamp: { colors: ['#ef4444', '#10b981'], stops: [4, 8] } },
    }

    renderer.addLayer(vectorLayer)
    expect(addSource).toHaveBeenCalledTimes(1)
    const sourceSpec = addSource.mock.calls[0][1]
    expect(sourceSpec.type).toBe('vector')
    expect(sourceSpec.tileSize).not.toBe(256)
    expect(addLayer.mock.calls[0][0]['source-layer']).toBe('soil')
    renderer.destroy()

    // Verify clicking layer title row toggles visibility ON immediately
    useGlobalStore.setState({ overlays: [{ ...vectorLayer, visible: false }] })
    render(<LayerLegendPanel />)
    fireEvent.click(screen.getAllByRole('button', { name: /Soil pH \(H₂O\)/i })[0])
    expect(useGlobalStore.getState().overlays[0].visible).toBe(true)
    expect(screen.getByText('Clear')).toBeInTheDocument()

    // Test multi-layer stacking reorder & Solo inside Overlay Stack (shown for 2+ visible overlays)
    act(() => {
      useGlobalStore.setState({
        overlays: [
          { ...vectorLayer, id: 'hwsd_ph', title: 'Soil pH (H₂O)', visible: true },
          { ...vectorLayer, id: 'hwsd_oc', title: 'Organic Carbon', visible: true },
        ],
      })
    })
    expect(screen.getByText(/Overlay Stack \(2\)/i)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Move Soil pH \(H₂O\) down/i }))
    expect(useGlobalStore.getState().overlays.map((l) => l.id)).toEqual(['hwsd_oc', 'hwsd_ph'])

    fireEvent.click(screen.getByRole('button', { name: /Solo Organic Carbon/i }))
    expect(useGlobalStore.getState().overlays.filter((l) => l.visible).map((l) => l.id)).toEqual(['hwsd_oc'])

    // Verify category quick-filter tabs filter sections cleanly
    fireEvent.click(screen.getByRole('button', { name: 'Physical' }))
    expect(screen.getByText('No matching layers.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Chemical' }))
    expect(screen.getByText('Organic Carbon')).toBeInTheDocument()
    expect(screen.queryByText(/Quick Start Layers/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/Filter & Export/i)).not.toBeInTheDocument()
  })

  test('MapLibreRenderer toggles Globe/Mercator projection and study areas report EPSG:3857', () => {
    expect(studyAreaRegistry.get('world').projection).toBe('EPSG:3857')
    expect(studyAreaRegistry.get('india').projection).toBe('EPSG:3857')
    expect(studyAreaRegistry.get('europe').projection).toBe('EPSG:3857')

    const renderer = new MapLibreRenderer()
    const setProjection = vi.fn()
    ;(renderer as any).mapInstance = { setProjection, remove: vi.fn() }
    ;(renderer as any).isMapReady = true

    renderer.setProjection('globe')
    expect(setProjection).toHaveBeenCalledWith({ type: 'globe' })
    renderer.setProjection('mercator')
    expect(setProjection).toHaveBeenCalledWith({ type: 'mercator' })

    // Verify the 3 fast basemaps (ESRI, OSM, Google) are registered across regions and switch visibility cleanly
    expect(BASEMAPS.map((b) => b.id)).toEqual(['esri', 'osm', 'google'])
    expect(expandBasemapTileUrls(BASEMAPS[0].url)).toEqual([
      BASEMAPS[0].url,
      BASEMAPS[0].url.replace('server.arcgisonline.com/', 'services.arcgisonline.com/'),
    ])
    expect(expandBasemapTileUrls(BASEMAPS[1].url)).toEqual([BASEMAPS[1].url])
    expect(expandBasemapTileUrls(BASEMAPS[2].url)).toEqual([
      'mt0',
      'mt1',
      'mt2',
      'mt3',
    ].map((sub) => BASEMAPS[2].url.replace('mt0.google.com/', `${sub}.google.com/`)))
    expect(normalizeBasemapId('satellite')).toBe('esri')
    expect(normalizeBasemapId('streets')).toBe('osm')
    expect(normalizeBasemapId('google')).toBe('google')
    expect(parseTileCoords('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/18/109311/187293')).toEqual({ z: 18, y: 109311, x: 187293 })
    expect(parseTileCoords('https://mt0.google.com/vt/lyrs=s&x=187880&y=108833&z=18')).toEqual({ x: 187880, y: 108833, z: 18 })
    expect(replaceTileCoords('https://mt0.google.com/vt/lyrs=s&x=10&y=20&z=18', 17, 5, 10)).toBe('https://mt0.google.com/vt/lyrs=s&x=5&y=10&z=17')
    const fakePlaceholder = new Uint8Array(2521)
    fakePlaceholder[1200] = 222
    fakePlaceholder[1201] = 24
    fakePlaceholder[1202] = 230
    fakePlaceholder[1203] = 246
    expect(isEsriPlaceholderBytes(fakePlaceholder.buffer)).toBe(true)
    expect(isEsriPlaceholderBytes(new ArrayBuffer(2135))).toBe(false)
    expect(studyAreaRegistry.get('india')?.availableBasemaps).toEqual(['esri', 'osm', 'google'])
    const setLayoutProperty = vi.fn()
    const easeTo = vi.fn()
    const flyTo = vi.fn()
    ;(renderer as any).mapInstance = {
      getLayer: vi.fn(() => true),
      setLayoutProperty,
      easeTo,
      flyTo,
      getZoom: vi.fn(() => 4),
      remove: vi.fn(),
    }
    renderer.setBasemapStyle('osm')
    expect(setLayoutProperty).toHaveBeenCalledWith('osm-layer', 'visibility', 'visible')
    expect(setLayoutProperty).toHaveBeenCalledWith('google-layer', 'visibility', 'none')
    expect(setLayoutProperty).toHaveBeenCalledWith('esri-layer', 'visibility', 'none')

    // Zero-flash basemap switching keeps previous basemap visible beneath incoming until map idle
    const idleCallbacks: Array<() => void> = []
    const once = vi.fn((ev: string, cb: () => void) => {
      if (ev === 'idle') idleCallbacks.push(cb)
    })
    ;(renderer as any).mapInstance.once = once
    ;(renderer as any).mapInstance.moveLayer = vi.fn()
    setLayoutProperty.mockClear()
    renderer.setBasemapStyle('google')
    expect(setLayoutProperty).toHaveBeenCalledWith('google-layer', 'visibility', 'visible')
    expect(setLayoutProperty).toHaveBeenCalledWith('osm-layer', 'visibility', 'visible')
    expect(idleCallbacks).toHaveLength(1)
    idleCallbacks[0]()
    expect(setLayoutProperty).toHaveBeenCalledWith('osm-layer', 'visibility', 'none')

    // Smooth camera transitions (easeTo on zoom & flyTo without pushing map edges)
    renderer.setZoom(6)
    expect(easeTo).toHaveBeenCalledWith(expect.objectContaining({ zoom: 6, duration: 240 }))
    renderer.flyTo(28.6, 77.2, 8)
    expect(flyTo).toHaveBeenCalledWith(
      expect.objectContaining({
        center: [77.2, 28.6],
        zoom: 8,
      })
    )
    renderer.destroy()
  })

  test('SearchBox shows 0ms instant matches, supports Photon/Nominatim fallback, and navigates on Enter', async () => {
    const builtin = matchBuiltinLocations('Paris')
    expect(builtin[0].label).toContain('Paris')

    const fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValueOnce({
      ok: true,
      json: () =>
        Promise.resolve({
          type: 'FeatureCollection',
          features: [
            {
              type: 'Feature',
              properties: { osm_id: 999, name: 'Pune', state: 'Maharashtra', country: 'India' },
              geometry: { type: 'Point', coordinates: [73.8567, 18.5204] },
            },
          ],
        }),
    } as any)

    const fastProvider = new FastPlaceSearchProvider()
    const puneResults = await fastProvider.search('Pune')
    expect(puneResults[0].label).toContain('Pune')
    expect(puneResults[0].coordinate).toEqual({ lat: 18.5204, lon: 73.8567 })

    // Verify immediate Enter navigation on coordinate input without waiting for network
    const getSpy = vi.spyOn(apiClient, 'get').mockResolvedValue({ status: 200, data: SAMPLE_OBS } as any)
    useGlobalStore.setState({ activeStudyArea: studyAreaRegistry.get('india') })
    render(<SearchBox isHeader={true} />)

    const input = screen.getByRole('combobox')
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: '48.8566, 2.3522' } })
    expect(screen.getByText(/Go to Coordinate: 48\.8566, 2\.3522/)).toBeInTheDocument()

    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => {
      expect(useGlobalStore.getState().selectedCoordinate).toEqual({ latitude: 48.8566, longitude: 2.3522 })
    })
    // Out-of-bounds India study area automatically expands to world
    expect(useGlobalStore.getState().activeStudyArea.id).toBe('world')

    fetchSpy.mockRestore()
    getSpy.mockRestore()
  })

  test('InfoPages render History, Privacy Policy, and Security Policy with llms.txt & security.txt links', () => {
    const { rerender } = render(
      <MemoryRouter>
        <HistoryPage />
      </MemoryRouter>
    )
    expect(screen.getByRole('heading', { name: /Project & Dataset History/i })).toBeInTheDocument()
    expect(screen.getByText(/Harmonized World Soil Database v2\.0/i)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /llms\.txt/i })).toHaveAttribute('href', '/llms.txt')

    rerender(
      <MemoryRouter>
        <PrivacyPage />
      </MemoryRouter>
    )
    expect(screen.getByRole('heading', { name: /Privacy Policy/i })).toBeInTheDocument()
    expect(screen.getByText(/localStorage/i)).toBeInTheDocument()
    expect(screen.getByText(/photon\.komoot\.io/i)).toBeInTheDocument()

    rerender(
      <MemoryRouter>
        <SecurityPage />
      </MemoryRouter>
    )
    expect(screen.getByRole('heading', { name: /Security Policy/i })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /\/\.well-known\/security\.txt/i })).toHaveAttribute(
      'href',
      '/.well-known/security.txt'
    )

    rerender(
      <MemoryRouter>
        <ContributionsPage />
      </MemoryRouter>
    )
    expect(screen.getByRole('heading', { name: /^Contributions$/i })).toBeInTheDocument()
    expect(screen.getByText(/CONTRIBUTING\.md/i)).toBeInTheDocument()

    rerender(
      <MemoryRouter>
        <AcknowledgementsPage />
      </MemoryRouter>
    )
    expect(screen.getByRole('heading', { name: /Acknowledgements & License/i })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: /MIT License/i })).toBeInTheDocument()
  })

  test('observationToCsv neutralizes spreadsheet formula injection while keeping negative numbers numeric', () => {
    const poisonedObs: SoilObservation = {
      ...SAMPLE_OBS,
      coordinate: { latitude: -3.119, longitude: -60.0217 },
      environmental_context: { koppen_climate: "=cmd|'/C calc'!A0" },
      profiles: [
        {
          ...SAMPLE_OBS.profiles[0],
          classification: {
            ...SAMPLE_OBS.profiles[0].classification,
            class_name: '+MALICIOUS',
          },
        },
      ],
    }
    const csv = observationToCsv(poisonedObs)
    expect(csv).toContain("-3.119,-60.0217")
    expect(csv).toContain("'=cmd|'/C calc'!A0")
    expect(csv).toContain("'+MALICIOUS")
  })

  test('Consolidated ObservationSummary & LayerList show country/SMU, Info/Depth Graph tabs, and centered horizons', async () => {
    const fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({
        features: [
          {
            properties: {
              name: 'New Delhi',
              state: 'Delhi',
              country: 'India',
            },
          },
        ],
      }),
    } as any)

    const profileChangeSpy = vi.fn()
    const multiObs: SoilObservation = {
      ...SAMPLE_OBS,
      metadata: {
        ...SAMPLE_OBS.metadata!,
        dataset_version: 'v2.0',
        reference_identifiers: [
          ['SMU_ID', '12345'],
          ['HWSD2_SMU_ID', '12345'],
        ],
      },
      profiles: [
        SAMPLE_OBS.profiles[0],
        {
          ...COMPARE_OBS.profiles[0],
          sequence_index: 2,
          composition_share: 20,
        },
      ],
    }

    render(
      <ObservationSummary
        observation={multiObs}
        selectedCoordinate={multiObs.coordinate}
        datasetId="hwsd_v2"
        profiles={multiObs.profiles}
        activeProfileIndex={0}
        onProfileChange={profileChangeSpy}
      />
    )
    await waitFor(() => {
      expect(screen.getByText('India')).toBeInTheDocument()
    })
    expect(screen.getByText('New Delhi')).toBeInTheDocument()
    expect(screen.getAllByText('12345').length).toBe(1)
    expect(screen.queryByText(/Coverage Region/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/Taxonomic Library/i)).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /^Luvisols/i }))
    expect(profileChangeSpy).toHaveBeenCalledWith(1)

    render(
      <LayerList
        layers={SAMPLE_OBS.profiles[0].layers}
        activeLayerIndex={0}
        onLayerSelect={vi.fn()}
      />
    )
    expect(screen.getByRole('tab', { name: 'Info' })).toBeInTheDocument()
    expect(screen.getByText('7.40')).toBeInTheDocument()
    expect(screen.getByText('150 mm')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Horizon D1/i }).parentElement?.className).toContain('grid')
    expect(screen.getByLabelText('USDA Soil Texture Triangle Plot')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Hide/i }))
    expect(screen.queryByLabelText('USDA Soil Texture Triangle Plot')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Triangle/i }))
    expect(screen.getByLabelText('USDA Soil Texture Triangle Plot')).toBeInTheDocument()

    expect(USDA_TEXTURE_ZONES).toHaveLength(12)
    expect(matchUsdaPolygonId('Clay (light)')).toBe('Clay')
    expect(matchUsdaPolygonId('Sandy loam')).toBe('Sandy loam')
    const centroidPt = projectTexturePoint(64, 20, 16)
    expect(centroidPt).not.toBeNull()
    expect(centroidPt!.x).toBeGreaterThan(26)
    expect(centroidPt!.y).toBeLessThan(194)

    fireEvent.click(screen.getByRole('tab', { name: 'Depth Graph' }))
    expect(screen.getByLabelText(/Property Trend/i)).toBeInTheDocument()
    expect(screen.getAllByText('Profile terminates at 40 cm (shallow / bedrock limit)').length).toBe(1)

    fetchSpy.mockRestore()
  })

  test('GIS math, KML/WKT/GeoJSON codecs, CSV import, and FAO SOC indices calculate accurately', () => {
    const eqDist = haversineKm({ latitude: 0, longitude: 0 }, { latitude: 0, longitude: 1 })
    expect(eqDist).toBeGreaterThan(110)
    expect(eqDist).toBeLessThan(112)

    expect(polylineLengthKm([{ latitude: 0, longitude: 0 }, { latitude: 0, longitude: 1 }, { latitude: 0, longitude: 2 }])).toBeCloseTo(eqDist * 2, 1)
    expect(sampleLinePoints([{ latitude: 0, longitude: 0 }, { latitude: 0, longitude: 1 }], 5)).toHaveLength(5)

    const square = [
      { latitude: 0, longitude: 0 },
      { latitude: 0, longitude: 0.1 },
      { latitude: 0.1, longitude: 0.1 },
      { latitude: 0.1, longitude: 0 },
    ]
    expect(sphericalPolygonAreaSqM(square)).toBeGreaterThan(1e8)
    expect(samplePolygonGrid(square, 9).length).toBeGreaterThanOrEqual(4)

    const geojson = shapesToGeoJson([{ kind: 'polygon', name: 'Plot A', coordinates: square }])
    expect(parseGisText(geojson)[0].kind).toBe('polygon')
    expect(parseGisText(shapeToWkt({ kind: 'polygon', coordinates: square }))[0].kind).toBe('polygon')
    expect(parseGisText(shapesToKml([{ kind: 'polygon', name: 'Plot KML', coordinates: square }]))[0].name).toBe('Plot KML')
    expect(observationToKml(SAMPLE_OBS)).toContain('<Point>')

    const csvRows = parseGpsCsv('site,latitude,longitude\nP1,28.6,77.2\nP2,48.8,2.3')
    expect(csvRows).toHaveLength(2)
    expect(recordsToCsv(['site'], [{ site: '=SUM(1,2)' }])).toContain("'=SUM(1,2)")

    expect(parseCoordinates(`28°36'50"N 77°12'32"E`)?.latitude).toBeCloseTo(28.6139, 3)
    expect(parseCoordinates('https://maps.google.com/?q=28.6139,77.2090')?.longitude).toBeCloseTo(77.209, 3)
    expect(parseCoordinates('POINT (77.209 28.6139)')?.latitude).toBeCloseTo(28.6139, 4)

    // Layer 0: 0-20cm OC 0.9 BD 1.38 CF 4% -> 23.8464; Layer 1: 10cm OC 0.5 BD 1.44 CF 5% -> 6.84 => 30.7 t C/ha
    const soc30 = computeSocStockTHA(SAMPLE_OBS.profiles[0].layers, 30)
    expect(soc30).toBe(30.7)
    expect(computeProfileAnalytics(SAMPLE_OBS.profiles[0]).constraints.some((c) => c.id === 'shallow')).toBe(true)
  })

  test('Separated MeasureDrawPanel, DataConnectPanel, and SoilAnalysisPanel share GIS geometry and bridge navigation', () => {
    const openTab = vi.fn()
    render(<SoilAnalysisPanel onOpenTab={openTab} />)
    fireEvent.click(screen.getByRole('button', { name: /Draw Box AOI/i }))
    expect(useGlobalStore.getState().mapToolMode).toBe('aoi-box')
    expect(openTab).toHaveBeenCalledWith('measure')

    render(<MeasureDrawPanel onOpenTab={openTab} />)
    fireEvent.click(screen.getByRole('radio', { name: 'Area' }))
    expect(useGlobalStore.getState().mapToolMode).toBe('measure-area')

    render(<DataConnectPanel onOpenTab={openTab} />)
    const input = screen.getByLabelText(/Paste GeoJSON, KML, WKT, or CSV/i)
    fireEvent.change(input, { target: { value: 'POLYGON ((0 0, 0.1 0, 0.1 0.1, 0 0.1, 0 0))' } })
    fireEvent.click(screen.getByRole('button', { name: /Plot on Map/i }))
    expect(screen.getByText(/Loaded 1 GIS feature/i)).toBeInTheDocument()
    expect(screen.getAllByText(/km²/).length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('button', { name: /^Analyze$/i }))
    expect(openTab).toHaveBeenCalledWith('analyze')
  })

  test('copyTextToClipboard safely resolves true on success and false on rejection without throwing', async () => {
    const origClipboard = navigator.clipboard
    const writeMock = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('Denied'))
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: writeMock },
      configurable: true,
    })
    expect(await copyTextToClipboard('hello')).toBe(true)
    expect(await copyTextToClipboard('blocked')).toBe(false)
    Object.defineProperty(navigator, 'clipboard', {
      value: origClipboard,
      configurable: true,
    })
  })

  test('computeDrawerWidths clamps drawers on narrow desktop and tablet viewports cleanly', () => {
    expect(computeDrawerWidths(768, true, true, 304, 384)).toEqual({ leftWidth: 304, rightWidth: 340 })
    const narrow = computeDrawerWidths(1024, true, true, 500, 520)
    expect(narrow.leftWidth + narrow.rightWidth).toBeLessThanOrEqual(704)
    expect(narrow.leftWidth).toBeGreaterThanOrEqual(268)
    expect(narrow.rightWidth).toBeGreaterThanOrEqual(300)
    expect(computeDrawerWidths(1440, true, true, 304, 384)).toEqual({ leftWidth: 304, rightWidth: 384 })
  })

  test('isChunkLoadError identifies Vite dynamic module fetch failures', () => {
    expect(
      isChunkLoadError(
        new TypeError('Failed to fetch dynamically imported module: https://gsoil.vercel.app/assets/MeasureDrawPanel-5fBTX9N8.js')
      )
    ).toBe(true)
    expect(isChunkLoadError(new Error('Network Error'))).toBe(false)
  })

  test('reverseGeocodeLocation deduplicates concurrent in-flight Photon requests', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({
        features: [{ properties: { name: 'Testville', state: 'TestState', country: 'Testland' } }],
      }),
    } as Response)

    const [a, b] = await Promise.all([
      reverseGeocodeLocation(12.34, 56.78),
      reverseGeocodeLocation(12.34, 56.78),
    ])
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(a?.country).toBe('Testland')
    expect(b?.country).toBe('Testland')
    fetchMock.mockRestore()
  })

  test('weighted intervals, legend pin interpolation, and SMU purity render cleanly', () => {
    // 0-30 cm weights 20 cm of D1 (7.4 pH) + 10 cm of D2 (7.8 pH) -> 7.53
    const weighted30 = computeWeightedIntervalSummary(SAMPLE_OBS.profiles[0].layers, 30)
    expect(weighted30.ph).toBe(7.53)
    expect(weighted30.oc).toBe(0.77)

    // Non-uniform stops [0, 1, 3, 10, 35]: value 2 is halfway in segment 1..3 -> 37.5%
    expect(computeLegendStopPosition(2, [0, 1, 3, 10, 35])).toBe(37.5)
    expect(computeLegendStopPosition(-1, [0, 1, 3, 10, 35])).toBe(0)
    expect(computeLegendStopPosition(50, [0, 1, 3, 10, 35])).toBe(100)

    const phReadout = resolveObservationOverlayValue(SAMPLE_OBS, 'hwsd_ph', 'D1')
    expect(phReadout.numericValue).toBe(7.4)
    expect(phReadout.display).toBe('7.4')

    const mixedObs: SoilObservation = {
      ...SAMPLE_OBS,
      profiles: [
        SAMPLE_OBS.profiles[0],
        {
          ...COMPARE_OBS.profiles[0],
          sequence_index: 2,
          composition_share: 20,
        },
      ],
    }

    render(
      <>
        <ObservationSummary
          observation={mixedObs}
          selectedCoordinate={mixedObs.coordinate}
          datasetId="hwsd"
          profiles={mixedObs.profiles}
          activeProfileIndex={0}
          onProfileChange={vi.fn()}
        />
        <LayerList
          layers={mixedObs.profiles[0].layers}
          activeLayerIndex={0}
          onLayerSelect={vi.fn()}
          unitProfiles={mixedObs.profiles}
          activeProfileIndex={0}
        />
      </>
    )

    expect(screen.getByText(/80% dominant/i)).toBeInTheDocument()
    expect(screen.getByText(/Thickness-Weighted Intervals/i)).toBeInTheDocument()
    expect(screen.getByText(/minor SMU component/i)).toBeInTheDocument()
  })

  test('isSameCoordinate handles bookmark tolerance and ZonalStatsCard exposes full HWSD properties', async () => {
    expect(isSameCoordinate({ latitude: 28.6139, longitude: 77.209 }, { latitude: 28.613904, longitude: 77.209004 })).toBe(true)
    expect(isSameCoordinate({ latitude: 28.6139, longitude: 77.209 }, { latitude: 28.62, longitude: 77.209 })).toBe(false)

    render(<ZonalStatsCard />)
    const select = screen.getByLabelText(/Soil Property/i)
    expect(within(select).getByRole('option', { name: 'Total Nitrogen' })).toBeInTheDocument()
    expect(within(select).getByRole('option', { name: 'Electrical Conductivity (EC)' })).toBeInTheDocument()

    const postSpy = vi.spyOn(apiClient, 'post').mockResolvedValue({
      data: {
        data: {
          study_area_id: 'custom_polygon',
          property_name: 'ph',
          depth_layer: 'D1',
          count: 16,
          mean: 6.45,
          min: 5.9,
          max: 7.1,
          std_dev: 0.3,
          dominant_soil_class: 'Luvisols',
        },
      },
    } as any)

    useGlobalStore.setState({
      mapToolMode: 'measure-area',
      toolVertices: [
        { latitude: 10, longitude: 20 },
        { latitude: 12, longitude: 20 },
        { latitude: 12, longitude: 22 },
      ],
    })
    render(<SoilAnalysisPanel />)
    fireEvent.click(screen.getByRole('button', { name: /Analyze Active Polygon/i }))

    await waitFor(() => {
      expect(screen.getAllByText(/Luvisols/i).length).toBeGreaterThan(0)
    })
    expect(postSpy).toHaveBeenCalledWith(
      '/study-area/zonal-statistics',
      expect.objectContaining({
        polygon_coordinates: [
          [10, 20],
          [12, 20],
          [12, 22],
        ],
      })
    )
    postSpy.mockRestore()
  })

  test('PluginProvider defaults hwsd_ph visible and preserves active state across re-mount', () => {
    const first = render(
      <PluginProvider>
        <div>first</div>
      </PluginProvider>
    )
    const initialOverlays = useGlobalStore.getState().overlays
    const initialPh = initialOverlays.find((l) => l.id === 'hwsd_ph')!
    expect(initialPh.visible).toBe(true)

    // Simulate user toggling hwsd_oc ON and adjusting opacity before HMR remount
    useGlobalStore.setState({
      overlays: initialOverlays.map((l) =>
        l.id === 'hwsd_oc' ? { ...l, visible: true, opacity: 0.45 } : l
      ),
    })
    first.unmount()

    render(
      <PluginProvider>
        <div>hmr-remount</div>
      </PluginProvider>
    )
    const afterHmr = useGlobalStore.getState().overlays
    expect(afterHmr.find((l) => l.id === 'hwsd_ph')?.visible).toBe(true)
    expect(afterHmr.find((l) => l.id === 'hwsd_oc')?.visible).toBe(true)
    expect(afterHmr.find((l) => l.id === 'hwsd_oc')?.opacity).toBe(0.45)
  })
})
