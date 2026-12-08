import maplibregl from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import { MapRenderer, MapRendererEvent, MapOptions, OverlayLayer, BasemapDefinition } from '../types'
import { MapError } from '../utils/errors'
import { logger } from '../utils/logger'
import { configService } from '../services/config'

export const BASEMAPS: BasemapDefinition[] = [
  {
    id: 'esri',
    name: 'ESRI',
    type: 'raster',
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    tileSize: 256,
    minZoom: 0,
    maxZoom: 19,
    attribution: 'Tiles &copy; Esri &mdash; Source: Esri, i-cubed, USDA, USGS, AEX, GeoEye, Getmapping, Aerogrid, IGN, IGP, UPR-EGP, and the GIS User Community',
    maxZoomAdvertised: 19,
    maxZoomObserved: 19,
    providerLimitations: 'Esri World Imagery reaches zoom 18–19 in covered areas and automatically upscales the nearest available ancestor tile via smart:// wherever a "Map data not yet available" placeholder appears.',
  },
  {
    id: 'osm',
    name: 'OSM',
    type: 'raster',
    url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    tileSize: 256,
    minZoom: 0,
    maxZoom: 19,
    attribution: '&copy; OpenStreetMap contributors',
    maxZoomAdvertised: 19,
    maxZoomObserved: 19,
    providerLimitations: 'OpenStreetMap provides HTTP/2 vector-derived street raster tile coverage up to zoom 19. Zooming past zoom 19 triggers client-side overzooming seamlessly.',
  },
  {
    id: 'google',
    name: 'Google',
    type: 'raster',
    url: 'https://mt0.google.com/vt/lyrs=s&x={x}&y={y}&z={z}',
    tileSize: 256,
    minZoom: 0,
    maxZoom: 19,
    attribution: 'Imagery &copy; Google',
    maxZoomAdvertised: 19,
    maxZoomObserved: 19,
    providerLimitations: 'Google Satellite sharded across mt0–mt3 up to zoom 19 in covered land areas with automatic parent-quadrant upscaling on 404 ocean/remote tiles; unauthenticated /vt/ bursts throttle around ~2s/tile.',
  },
]

const VECTOR_LABEL_BASEMAPS = new Set(['esri', 'google'])
const VECTOR_LABEL_SOURCE_ID = 'labels-vector-tiles'
const VECTOR_LABEL_LAYER_IDS = [
  'labels-boundary-state',
  'labels-boundary-country',
  'labels-water',
  'labels-places-minor',
  'labels-places-state',
  'labels-places-city',
  'labels-places-capital',
  'labels-places-country',
] as const

const LABEL_NAME_FIELD: any = [
  'coalesce',
  ['get', 'name:en'],
  ['get', 'name_en'],
  ['get', 'name:latin'],
  ['get', 'name'],
]

function buildVectorLabelLayers(visible: boolean): any[] {
  const visibility = visible ? 'visible' : 'none'
  const halo = 'rgba(8, 13, 24, 0.88)'
  return [
    {
      id: 'labels-boundary-state',
      type: 'line',
      source: VECTOR_LABEL_SOURCE_ID,
      'source-layer': 'boundary',
      minzoom: 4,
      filter: [
        'all',
        ['>=', ['get', 'admin_level'], 3],
        ['<=', ['get', 'admin_level'], 4],
        ['!=', ['get', 'maritime'], 1],
      ],
      layout: { visibility, 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': 'rgba(255, 255, 255, 0.36)',
        'line-dasharray': [2, 2],
        'line-width': ['interpolate', ['linear'], ['zoom'], 4, 0.6, 10, 1.2],
      },
    },
    {
      id: 'labels-boundary-country',
      type: 'line',
      source: VECTOR_LABEL_SOURCE_ID,
      'source-layer': 'boundary',
      minzoom: 0,
      filter: [
        'all',
        ['==', ['get', 'admin_level'], 2],
        ['!=', ['get', 'maritime'], 1],
      ],
      layout: { visibility, 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': 'rgba(255, 255, 255, 0.72)',
        'line-width': ['interpolate', ['linear'], ['zoom'], 1, 0.7, 6, 1.3, 12, 2],
      },
    },
    {
      id: 'labels-water',
      type: 'symbol',
      source: VECTOR_LABEL_SOURCE_ID,
      'source-layer': 'water_name',
      minzoom: 1,
      filter: ['match', ['geometry-type'], ['Point', 'MultiPoint'], true, false],
      layout: {
        visibility,
        'text-field': LABEL_NAME_FIELD,
        'text-font': ['Noto Sans Italic'],
        'text-letter-spacing': 0.14,
        'text-max-width': 7,
        'text-size': ['interpolate', ['linear'], ['zoom'], 1, 10, 6, 13],
      },
      paint: {
        'text-color': '#bae6fd',
        'text-halo-color': 'rgba(6, 20, 36, 0.85)',
        'text-halo-width': 1.2,
      },
    },
    {
      id: 'labels-places-minor',
      type: 'symbol',
      source: VECTOR_LABEL_SOURCE_ID,
      'source-layer': 'place',
      minzoom: 7,
      filter: ['in', ['get', 'class'], ['literal', ['town', 'village', 'suburb']]],
      layout: {
        visibility,
        'text-field': LABEL_NAME_FIELD,
        'text-font': ['Noto Sans Regular'],
        'text-max-width': 8,
        'text-padding': 6,
        'text-size': ['interpolate', ['linear'], ['zoom'], 7, 10.5, 13, 13.5],
      },
      paint: {
        'text-color': '#f1f5f9',
        'text-halo-color': halo,
        'text-halo-width': 1.3,
        'text-halo-blur': 0.4,
      },
    },
    {
      id: 'labels-places-state',
      type: 'symbol',
      source: VECTOR_LABEL_SOURCE_ID,
      'source-layer': 'place',
      minzoom: 4,
      maxzoom: 9,
      filter: ['==', ['get', 'class'], 'state'],
      layout: {
        visibility,
        'text-field': LABEL_NAME_FIELD,
        'text-font': ['Noto Sans Italic'],
        'text-transform': 'uppercase',
        'text-letter-spacing': 0.16,
        'text-max-width': 8,
        'text-padding': 8,
        'text-size': ['interpolate', ['linear'], ['zoom'], 4, 10, 8, 13],
      },
      paint: {
        'text-color': 'rgba(226, 232, 240, 0.9)',
        'text-halo-color': halo,
        'text-halo-width': 1.3,
        'text-halo-blur': 0.5,
      },
    },
    {
      id: 'labels-places-city',
      type: 'symbol',
      source: VECTOR_LABEL_SOURCE_ID,
      'source-layer': 'place',
      minzoom: 3,
      filter: ['all', ['==', ['get', 'class'], 'city'], ['!=', ['get', 'capital'], 2]],
      layout: {
        visibility,
        'text-field': LABEL_NAME_FIELD,
        'text-font': ['Noto Sans Regular'],
        'text-max-width': 8,
        'text-padding': 6,
        'text-size': ['interpolate', ['linear'], ['zoom'], 3, 10.5, 7, 13, 12, 16.5],
      },
      paint: {
        'text-color': '#ffffff',
        'text-halo-color': halo,
        'text-halo-width': 1.5,
        'text-halo-blur': 0.4,
      },
    },
    {
      id: 'labels-places-capital',
      type: 'symbol',
      source: VECTOR_LABEL_SOURCE_ID,
      'source-layer': 'place',
      minzoom: 2,
      filter: ['all', ['==', ['get', 'class'], 'city'], ['==', ['get', 'capital'], 2]],
      layout: {
        visibility,
        'text-field': LABEL_NAME_FIELD,
        'text-font': ['Noto Sans Bold'],
        'text-max-width': 8,
        'text-padding': 6,
        'text-size': ['interpolate', ['linear'], ['zoom'], 2, 11, 7, 14.5, 12, 18],
      },
      paint: {
        'text-color': '#ffffff',
        'text-halo-color': halo,
        'text-halo-width': 1.7,
        'text-halo-blur': 0.4,
      },
    },
    {
      id: 'labels-places-country',
      type: 'symbol',
      source: VECTOR_LABEL_SOURCE_ID,
      'source-layer': 'place',
      minzoom: 1,
      maxzoom: 8,
      filter: ['==', ['get', 'class'], 'country'],
      layout: {
        visibility,
        'text-field': LABEL_NAME_FIELD,
        'text-font': ['Noto Sans Bold'],
        'text-transform': 'uppercase',
        'text-letter-spacing': 0.1,
        'text-max-width': 7,
        'text-padding': 6,
        'text-size': ['interpolate', ['linear'], ['zoom'], 1, 10, 4, 13.5, 7, 15.5],
      },
      paint: {
        'text-color': '#ffffff',
        'text-halo-color': halo,
        'text-halo-width': 1.6,
        'text-halo-blur': 0.4,
      },
    },
  ]
}

/** Normalize current or legacy basemap IDs onto the active ['esri', 'osm', 'google'] catalog. */
export function normalizeBasemapId(basemap?: string | null): 'esri' | 'osm' | 'google' {
  if (basemap === 'google') return 'google'
  if (basemap === 'osm' || basemap === 'streets' || basemap === 'light' || basemap === 'dark') return 'osm'
  return 'esri'
}

/** Expand single upstream tile hostnames into multi-origin shards for faster parallel streaming. */
export function expandBasemapTileUrls(rawUrl: string): string[] {
  if (rawUrl.includes('mt0.google.com/')) {
    return ['mt0', 'mt1', 'mt2', 'mt3'].map((sub) => rawUrl.replace('mt0.google.com/', `${sub}.google.com/`))
  }
  if (rawUrl.includes('server.arcgisonline.com/')) {
    return [rawUrl, rawUrl.replace('server.arcgisonline.com/', 'services.arcgisonline.com/')]
  }
  return [rawUrl]
}

/** Extract Z/X/Y tile coordinates from supported ESRI REST or Google /vt URLs. */
export function parseTileCoords(url: string): { z: number; x: number; y: number } | null {
  const esriMatch = url.match(/\/tile\/(\d+)\/(\d+)\/(\d+)/)
  if (esriMatch) {
    return { z: Number(esriMatch[1]), y: Number(esriMatch[2]), x: Number(esriMatch[3]) }
  }
  const googleMatch = url.match(/[?&]x=(\d+)&y=(\d+)&z=(\d+)/)
  if (googleMatch) {
    return { x: Number(googleMatch[1]), y: Number(googleMatch[2]), z: Number(googleMatch[3]) }
  }
  return null
}

/** Rewrite tile coordinates inside an ESRI REST or Google /vt URL cleanly. */
export function replaceTileCoords(url: string, z: number, x: number, y: number): string {
  if (/\/tile\/\d+\/\d+\/\d+/.test(url)) {
    return url.replace(/\/tile\/\d+\/\d+\/\d+/, `/tile/${z}/${y}/${x}`)
  }
  return url.replace(/([?&])x=\d+&y=\d+&z=\d+/, `$1x=${x}&y=${y}&z=${z}`)
}

/** Detect Esri's exact static 2,521-byte "Map data not yet available" JPEG placeholder. */
export function isEsriPlaceholderBytes(buffer: ArrayBuffer): boolean {
  if (buffer.byteLength !== 2521) return false
  const bytes = new Uint8Array(buffer)
  return bytes[1200] === 222 && bytes[1201] === 24 && bytes[1202] === 230 && bytes[1203] === 246
}

const smartParentTileCache = new Map<string, Promise<ArrayBuffer | null>>()
let smartProtocolRegistered = false

async function fetchValidTileBuffer(url: string): Promise<ArrayBuffer | null> {
  try {
    const res = await fetch(url, { mode: 'cors' })
    if (!res.ok) return null
    const buf = await res.arrayBuffer()
    if (url.includes('arcgisonline.com/') && isEsriPlaceholderBytes(buf)) {
      return null
    }
    return buf
  } catch {
    return null
  }
}

function getCachedAncestorTile(url: string): Promise<ArrayBuffer | null> {
  const cached = smartParentTileCache.get(url)
  if (cached) return cached
  const p = fetchValidTileBuffer(url).then((buf) => {
    if (!buf) smartParentTileCache.delete(url)
    return buf
  })
  smartParentTileCache.set(url, p)
  if (smartParentTileCache.size > 24) {
    const oldest = smartParentTileCache.keys().next().value
    if (oldest !== undefined) smartParentTileCache.delete(oldest)
  }
  return p
}

async function cropAncestorQuadrant(
  parentBuf: ArrayBuffer,
  dx: number,
  dy: number,
  tilesPerSide: number
): Promise<ArrayBuffer> {
  if (typeof createImageBitmap !== 'function') return parentBuf
  const bitmap = await createImageBitmap(new Blob([parentBuf], { type: 'image/jpeg' }))
  try {
    const sw = bitmap.width / tilesPerSide
    const sh = bitmap.height / tilesPerSide
    const sx = dx * sw
    const sy = dy * sh
    if (typeof OffscreenCanvas !== 'undefined') {
      const canvas = new OffscreenCanvas(256, 256)
      const ctx = canvas.getContext('2d')
      if (ctx) {
        ctx.imageSmoothingEnabled = true
        ctx.imageSmoothingQuality = 'high'
        ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, 256, 256)
        const out = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.9 })
        return await out.arrayBuffer()
      }
    } else if (typeof document !== 'undefined') {
      const canvas = document.createElement('canvas')
      canvas.width = 256
      canvas.height = 256
      const ctx = canvas.getContext('2d')
      if (ctx) {
        ctx.imageSmoothingEnabled = true
        ctx.imageSmoothingQuality = 'high'
        ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, 256, 256)
        const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/jpeg', 0.9))
        if (blob) return await blob.arrayBuffer()
      }
    }
    return parentBuf
  } finally {
    bitmap.close?.()
  }
}

function ensureSmartTileProtocol(): void {
  if (smartProtocolRegistered || typeof maplibregl.addProtocol !== 'function') return
  smartProtocolRegistered = true
  maplibregl.addProtocol('smart', async (params, abortController) => {
    const targetUrl = params.url.slice('smart://'.length)
    const coords = parseTileCoords(targetUrl)

    // Fast path below z=14 where global satellite coverage is always native
    if (!coords || coords.z < 14) {
      const res = await fetch(targetUrl, { mode: 'cors', signal: abortController.signal })
      if (!res.ok) throw new Error(`Tile fetch failed (${res.status})`)
      return { data: await res.arrayBuffer() }
    }

    const res = await fetch(targetUrl, { mode: 'cors', signal: abortController.signal })
    if (res.ok) {
      const buf = await res.arrayBuffer()
      if (!targetUrl.includes('arcgisonline.com/') || !isEsriPlaceholderBytes(buf)) {
        return { data: buf }
      }
    }

    // Dynamically walk up up to 6 zoom levels to crop nearest valid ancestor tile
    const minFallbackZ = Math.max(8, coords.z - 6)
    for (let pz = coords.z - 1; pz >= minFallbackZ; pz--) {
      if (abortController.signal.aborted) {
        throw new DOMException('Aborted', 'AbortError')
      }
      const delta = coords.z - pz
      const px = coords.x >> delta
      const py = coords.y >> delta
      const parentUrl = replaceTileCoords(targetUrl, pz, px, py)
      const parentBuf = await getCachedAncestorTile(parentUrl)
      if (parentBuf) {
        if (abortController.signal.aborted) {
          throw new DOMException('Aborted', 'AbortError')
        }
        const tilesPerSide = 1 << delta
        const dx = coords.x - (px << delta)
        const dy = coords.y - (py << delta)
        return { data: await cropAncestorQuadrant(parentBuf, dx, dy, tilesPerSide) }
      }
    }

    throw new Error(`No basemap imagery available near z=${coords.z}`)
  })
}

const buildCombinedStyle = (basemaps: BasemapDefinition[], activeId: string) => {
  const sources: Record<string, any> = {}
  const layers: any[] = [
    {
      id: 'basemap-bg',
      type: 'background',
      paint: {
        'background-color': activeId === 'osm' ? '#aad3df' : '#0b1829',
      },
    },
  ]

  basemaps.forEach((basemap) => {
    const rawTiles = expandBasemapTileUrls(basemap.url)
    const tiles =
      basemap.id === 'esri' || basemap.id === 'google'
        ? rawTiles.map((u) => `smart://${u}`)
        : rawTiles

    // Low-zoom world pyramid stays pinned in GPU memory (z<=3) across all zooms so superfast zooms never show blank boxes
    sources[`${basemap.id}-base-tiles`] = {
      type: basemap.type,
      tiles: rawTiles,
      tileSize: basemap.tileSize,
      maxzoom: 3,
      attribution: basemap.attribution,
    }
    layers.push({
      id: `${basemap.id}-base-layer`,
      type: basemap.type,
      source: `${basemap.id}-base-tiles`,
      minzoom: basemap.minZoom,
      layout: {
        visibility: basemap.id === activeId ? 'visible' : 'none',
      },
      paint: {
        'raster-fade-duration': 0,
      },
    })

    sources[`${basemap.id}-tiles`] = {
      type: basemap.type,
      tiles,
      tileSize: basemap.tileSize,
      maxzoom: basemap.maxZoom,
      attribution: basemap.attribution,
    }

    layers.push({
      id: `${basemap.id}-layer`,
      type: basemap.type,
      source: `${basemap.id}-tiles`,
      minzoom: basemap.minZoom,
      layout: {
        visibility: basemap.id === activeId ? 'visible' : 'none',
      },
      paint: {
        'raster-fade-duration': 100,
      },
    })
  })

  sources[VECTOR_LABEL_SOURCE_ID] = {
    type: 'vector',
    url: 'https://tiles.openfreemap.org/planet',
  }
  layers.push(...buildVectorLabelLayers(VECTOR_LABEL_BASEMAPS.has(activeId)))

  return {
    version: 8,
    glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
    sources,
    layers,
  }
}

const BASEMAP_STYLES: Record<string, any> = BASEMAPS.reduce((acc, basemap) => {
  acc[basemap.id] = buildCombinedStyle(BASEMAPS, basemap.id)
  return acc
}, {} as Record<string, any>)

function createMockGridGeoJSON(bounds: [[number, number], [number, number]], styleRule: any) {
  const [[west, south], [east, north]] = bounds
  const dx = (east - west) / 12
  const dy = (north - south) / 12
  const features = []

  // Resolve possible values to match style stops/categories
  let possibleValues: any[] = [0, 50, 100]
  if (styleRule) {
    if (styleRule.type === 'continuous' && styleRule.colorRamp.stops) {
      possibleValues = styleRule.colorRamp.stops
    } else if (styleRule.type === 'categorical' && styleRule.colorRamp.values) {
      possibleValues = styleRule.colorRamp.values
    }
  }

  let id = 0
  for (let i = 0; i < 12; i++) {
    for (let j = 0; j < 12; j++) {
      const w = west + i * dx
      const e = w + dx
      const s = south + j * dy
      const n = s + dy

      // Determine a pseudo-random value index that remains stable for coordinates
      const valIdx = Math.abs(i * 3 + j * 7) % possibleValues.length
      const val = possibleValues[valIdx]

      features.push({
        type: 'Feature',
        id: id++,
        geometry: {
          type: 'Polygon',
          coordinates: [[
            [w, s],
            [e, s],
            [e, n],
            [w, n],
            [w, s]
          ]]
        },
        properties: {
          [styleRule?.property || 'value']: val
        }
      })
    }
  }
  return {
    type: 'FeatureCollection',
    features
  }
}

function resolveTileUrl(rawUrl: string): string {
  const config = configService.get()
  const base = rawUrl.startsWith('http')
    ? rawUrl
    : `${config.apiBaseUrl}${rawUrl.startsWith('/') ? '' : '/'}${rawUrl}`
  if (base.includes('.mvt') && !/[?&]v=3\b/.test(base)) {
    return `${base}${base.includes('?') ? '&' : '?'}v=3`
  }
  return base
}

function getMapLibreStyleExpression(styleRule: any, fallbackColor: string = '#06b6d4'): any {
  if (!styleRule) return fallbackColor

  if (styleRule.type === 'continuous') {
    const colors = styleRule.colorRamp.colors
    const stops = styleRule.colorRamp.stops || []
    if (stops.length > 0 && colors.length > 0) {
      return [
        'case',
        ['has', styleRule.property],
        [
          'interpolate',
          ['linear'],
          ['get', styleRule.property],
          ...stops.flatMap((stop: number, idx: number) => [
            stop,
            colors[idx] || fallbackColor
          ])
        ],
        'rgba(0,0,0,0)'
      ]
    }
  }

  if (styleRule.type === 'categorical') {
    const colors = styleRule.colorRamp.colors
    const values = styleRule.colorRamp.values || []
    if (values.length > 0 && colors.length > 0) {
      return [
        'case',
        ['has', styleRule.property],
        [
          'match',
          ['get', styleRule.property],
          ...values.flatMap((val: any, idx: number) => [
            val,
            colors[idx] || fallbackColor
          ]),
          fallbackColor
        ],
        'rgba(0,0,0,0)'
      ]
    }
  }

  return fallbackColor
}

export class MapLibreRenderer implements MapRenderer {
  private mapInstance: maplibregl.Map | null = null
  private selectionMarker: maplibregl.Marker | null = null
  private isMapReady = false
  private queue: (() => void)[] = []
  private addedLayers: Map<string, OverlayLayer> = new Map()
  private layerOrder: string[] = []
  private projection: 'globe' | 'mercator' = 'mercator'
  private activeBasemap: string = 'esri'
  private basemapLabels: boolean = true
  private basemapSwitchToken = 0
  private basemapSwitchTimer: ReturnType<typeof setTimeout> | null = null
  private layerFilters: Map<string, any[] | null> = new Map()
  private revealRafs: Map<string, number> = new Map()
  private toolsGeoJson: any = { type: 'FeatureCollection', features: [] }
  private eventListeners: Map<string, Map<(e: any) => void, (e: any) => void>> = new Map()

  private getMercatorMinZoom(): number {
    const h = this.mapInstance?.getContainer?.()?.clientHeight || window.innerHeight || 768
    return Math.max(1.45, Math.log2(Math.max(h, 512) / 512) + 0.25)
  }

  private prewarmRootTiles(basemapId: string): void {
    if (typeof fetch !== 'function') return
    const def = BASEMAPS.find((b) => b.id === basemapId)
    if (!def) return
    const roots: Array<[number, number, number]> = [
      [0, 0, 0],
      [1, 0, 0],
      [1, 0, 1],
      [1, 1, 0],
      [1, 1, 1],
    ]
    roots.forEach(([z, x, y]) => {
      const url = def.url.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y))
      fetch(url, { mode: 'cors' }).catch(() => {})
    })
  }

  private syncBasemapLabels(): void {
    if (!this.mapInstance || typeof this.mapInstance.getLayer !== 'function') return
    const shouldShow = this.basemapLabels && VECTOR_LABEL_BASEMAPS.has(this.activeBasemap)
    VECTOR_LABEL_LAYER_IDS.forEach((layerId) => {
      if (this.mapInstance!.getLayer(layerId)) {
        this.mapInstance!.setLayoutProperty(layerId, 'visibility', shouldShow ? 'visible' : 'none')
      }
    })
  }

  initialize(containerId: string, options: MapOptions): void {
    if (this.mapInstance) {
      logger.warn('Map already initialized on container:', containerId)
      return
    }

    this.projection = options.projection || 'mercator'
    this.activeBasemap = typeof options.style === 'string' && options.style
      ? normalizeBasemapId(options.style)
      : 'esri'
    this.basemapLabels = options.showBasemapLabels !== false
    logger.info(`Initializing MapLibre GL on container: ${containerId}`, options)

    // Test runner or headless fallback safety
    if (typeof window === 'undefined' || !document.getElementById(containerId)) {
      logger.warn('Container element not found or window is undefined. Map wrapper initialized in headless fallback mode.')
      return
    }

    try {
      ensureSmartTileProtocol()
      const resolvedStyle = typeof options.style === 'string'
        ? (BASEMAP_STYLES[this.activeBasemap] || BASEMAP_STYLES['esri'])
        : (options.style || BASEMAP_STYLES['esri'])

      const bounds = options.maxBounds
      const isGlobal = bounds && bounds[0][0] <= -180 && bounds[1][0] >= 180
      const containerEl = document.getElementById(containerId)
      const containerHeight = containerEl?.clientHeight || window.innerHeight || 768
      const mercatorFullHeightMinZoom = Math.max(1.45, Math.log2(Math.max(containerHeight, 512) / 512) + 0.25)
      const activeMinZoom = this.projection === 'globe' ? 1.5 : mercatorFullHeightMinZoom
      const initialZoom = Math.max(options.zoom ?? activeMinZoom, activeMinZoom)

      if (typeof maplibregl.setWorkerCount === 'function') {
        maplibregl.setWorkerCount(4)
      }
      if (typeof maplibregl.setMaxParallelImageRequests === 'function') {
        maplibregl.setMaxParallelImageRequests(24)
      }

      this.mapInstance = new maplibregl.Map({
        container: containerId,
        style: resolvedStyle,
        center: options.center,
        zoom: initialZoom,
        minZoom: isGlobal ? activeMinZoom : undefined,
        maxBounds: isGlobal ? undefined : bounds,
        renderWorldCopies: isGlobal && this.projection !== 'globe',
        attributionControl: { compact: true },
        maxTileCacheSize: 2048,
        fadeDuration: 150,
        refreshExpiredTiles: false,
        cancelPendingTileRequestsWhileZooming: false,
        crossSourceCollisions: false,
        trackResize: true,
      })

      const collapseAttribution = () => {
        const attrib = this.mapInstance?.getContainer?.()?.querySelector('.maplibregl-ctrl-attrib')
        attrib?.classList.remove('maplibregl-compact-show')
        attrib?.removeAttribute('open')
      }
      collapseAttribution()
      this.mapInstance.once?.('idle', collapseAttribution)

      this.mapInstance.on('error', (e: any) => {
        logger.warn('MapLibre runtime error:', e?.error?.message || e?.error || e)
      })

      this.mapInstance.on('load', () => {
        logger.info('MapLibre GL Map load complete')
        this.isMapReady = true
        if ((this.mapInstance?.getZoom?.() ?? 0) < 2.5) {
          this.prewarmRootTiles(this.activeBasemap)
        }
        this.flushQueue()
      })

      this.mapInstance.on('style.load', () => {
        logger.info('MapLibre GL Style load complete')
        this.isMapReady = true

        if (typeof (this.mapInstance as any)?.setProjection === 'function') {
          try {
            ;(this.mapInstance as any).setProjection({ type: this.projection })
          } catch (err) {
            logger.warn('Failed to apply projection on style.load:', err)
          }
        }

        // Re-add only visible registered layers since style changes wipe them
        this.addedLayers.forEach((layer) => {
          if (layer.visible) {
            logger.info(`Restoring layer on style load: ${layer.id}`)
            this.addLayerToMapInstance(layer)
          }
        })
        this.applyLayerOrder()
        this.syncBasemapLabels()
        this.syncToolsGeoJsonLayer()

        this.flushQueue()
      })
    } catch (e) {
      logger.error('Failed to initialize MapLibre GL Map:', e)
      throw new MapError(`Vite map wrapper load failure: ${e}`)
    }
  }

  private addLayerToMapInstance(layer: OverlayLayer): void {
    if (!this.mapInstance) return
    logger.info(`Adding layer to MapInstance: ${layer.id} (${layer.type})`)
    try {
      const sourceId = `src-${layer.id}`
      const minSourceZoom = layer.minZoom !== undefined ? layer.minZoom : 0
      const maxRasterSourceZoom = layer.maxZoom !== undefined ? Math.min(layer.maxZoom, 18) : 18
      const maxVectorSourceZoom = Math.min(layer.maxZoom ?? 9, 9)
      const rawUrl = layer.sourceUrl || ''
      const config = configService.get()
      const tileUrl = resolveTileUrl(rawUrl)

      const isOfflineMock = configService.isFeatureEnabled('FLAG_OFFLINE_MODE') && !rawUrl.startsWith('http')

      if (!this.mapInstance.getSource(sourceId)) {
        if (isOfflineMock) {
          const bounds = (window as any).gseActiveStudyAreaBounds || [[68.1, 8.0], [97.4, 35.5]]
          const geojson = createMockGridGeoJSON(bounds, layer.styleRule)
          logger.info(`Creating client-side mock GeoJSON source for layer: ${layer.id}`)
          this.mapInstance.addSource(sourceId, {
            type: 'geojson',
            data: geojson
          })
        } else if (layer.type === 'raster') {
          this.mapInstance.addSource(sourceId, {
            type: 'raster',
            tiles: [tileUrl],
            tileSize: 256,
            minzoom: minSourceZoom,
            maxzoom: maxRasterSourceZoom,
          })
        } else {
          this.mapInstance.addSource(sourceId, {
            type: 'vector',
            tiles: [tileUrl],
            scheme: 'xyz',
            minzoom: minSourceZoom,
            maxzoom: maxVectorSourceZoom,
          })
        }
      }

      if (!this.mapInstance.getLayer(layer.id)) {
        if (layer.type === 'raster') {
          this.mapInstance.addLayer({
            id: layer.id,
            type: 'raster',
            source: sourceId,
            layout: {
              visibility: layer.visible ? 'visible' : 'none'
            },
            paint: {
              'raster-opacity': layer.opacity,
              'raster-opacity-transition': { duration: 220, delay: 0 },
              'raster-fade-duration': 220
            }
          })
        } else {
          const fillColor = getMapLibreStyleExpression(layer.styleRule, layer.legend?.colors?.[0] || '#06b6d4')
          const layerConfig: any = {
            id: layer.id,
            type: 'fill',
            source: sourceId,
            layout: {
              visibility: layer.visible ? 'visible' : 'none'
            },
            paint: {
              'fill-opacity': layer.opacity,
              'fill-opacity-transition': { duration: 200, delay: 0 },
              'fill-color': fillColor,
              'fill-antialias': false
            }
          }
          if (!isOfflineMock) {
            layerConfig['source-layer'] = 'soil'
          }
          const activeFilter = this.layerFilters.get(layer.id)
          if (activeFilter) {
            layerConfig.filter = activeFilter
          }
          this.mapInstance.addLayer(layerConfig)
        }
      }
    } catch (err) {
      logger.warn(`Headless or rendering error adding layer ${layer.id} to map instance:`, err)
    }
  }

  private flushQueue(): void {
    if (!this.mapInstance || !this.isMapReady) return
    if (this.queue.length === 0) return
    logger.info(`Flushing map operation queue (${this.queue.length} operations)`)
    const currentQueue = [...this.queue]
    this.queue = []
    currentQueue.forEach((op) => {
      try {
        op()
      } catch (err) {
        logger.error('Failed to execute queued map operation:', err)
      }
    })
  }

  setCenter(lat: number, lon: number): void {
    if (!this.mapInstance) return
    if (!this.isMapReady) {
      this.queue.push(() => this.setCenter(lat, lon))
      return
    }
    this.mapInstance.setCenter([lon, lat])
  }

  setZoom(zoom: number): void {
    if (!this.mapInstance) return
    if (!this.isMapReady) {
      this.queue.push(() => this.setZoom(zoom))
      return
    }
    if (typeof (this.mapInstance as any).easeTo === 'function') {
      ;(this.mapInstance as any).easeTo({
        zoom,
        duration: 240,
        easing: (t: number) => 1 - Math.pow(1 - t, 3),
      })
    } else {
      this.mapInstance.setZoom(zoom)
    }
  }

  getCenter(): [number, number] | null {
    if (!this.mapInstance) return null
    const c = this.mapInstance.getCenter()
    return [c.lng, c.lat]
  }

  getZoom(): number | null {
    if (!this.mapInstance) return null
    return this.mapInstance.getZoom()
  }

  setMaxBounds(bounds: [[number, number], [number, number]]): void {
    if (!this.mapInstance) return
    if (!this.isMapReady) {
      this.queue.push(() => this.setMaxBounds(bounds))
      return
    }
    logger.info('Setting map max bounds:', bounds)
    this.mapInstance.setMaxBounds(bounds)
  }

  setBasemapStyle(basemap: string): void {
    const prevBasemap = this.activeBasemap
    const resolvedBasemap = normalizeBasemapId(basemap)
    this.activeBasemap = resolvedBasemap
    if (!this.mapInstance) return
    if (!this.isMapReady) {
      this.queue.push(() => this.setBasemapStyle(resolvedBasemap))
      return
    }
    logger.info(`Setting basemap style: ${resolvedBasemap}`)

    if (
      this.mapInstance.getLayer('basemap-bg') &&
      typeof this.mapInstance.setPaintProperty === 'function'
    ) {
      this.mapInstance.setPaintProperty(
        'basemap-bg',
        'background-color',
        resolvedBasemap === 'osm' ? '#aad3df' : '#0b1829'
      )
    }

    const token = ++this.basemapSwitchToken
    if (this.basemapSwitchTimer) {
      clearTimeout(this.basemapSwitchTimer)
      this.basemapSwitchTimer = null
    }

    const prevBaseId = `${prevBasemap}-base-layer`
    const prevLayerId = `${prevBasemap}-layer`
    const nextBaseId = `${resolvedBasemap}-base-layer`
    const nextLayerId = `${resolvedBasemap}-layer`
    const canKeepOldUntilIdle =
      prevBasemap !== resolvedBasemap &&
      typeof this.mapInstance.once === 'function' &&
      Boolean(this.mapInstance.getLayer(prevLayerId)) &&
      Boolean(this.mapInstance.getLayer(nextLayerId))

    BASEMAPS.forEach((bm) => {
      const layerIds = [`${bm.id}-base-layer`, `${bm.id}-layer`]
      layerIds.forEach((layerId) => {
        if (!this.mapInstance!.getLayer(layerId)) return
        if (canKeepOldUntilIdle && bm.id === prevBasemap) {
          this.mapInstance!.setLayoutProperty(layerId, 'visibility', 'visible')
        } else {
          this.mapInstance!.setLayoutProperty(
            layerId,
            'visibility',
            bm.id === resolvedBasemap ? 'visible' : 'none'
          )
        }
      })
    })

    // Ensure the incoming base pyramid & detail layer sit above the temporary outgoing fallback
    if (canKeepOldUntilIdle && typeof this.mapInstance.moveLayer === 'function') {
      const firstLabel = VECTOR_LABEL_LAYER_IDS.find((id) => this.mapInstance!.getLayer(id))
      if (this.mapInstance.getLayer(nextBaseId)) {
        this.mapInstance.moveLayer(nextBaseId, firstLabel)
      }
      this.mapInstance.moveLayer(nextLayerId, firstLabel)
    }

    this.syncBasemapLabels()
    this.applyLayerOrder()

    if (canKeepOldUntilIdle) {
      const finalizeHidePrev = () => {
        if (this.basemapSwitchToken !== token || !this.mapInstance) return
        if (this.basemapSwitchTimer) {
          clearTimeout(this.basemapSwitchTimer)
          this.basemapSwitchTimer = null
        }
        ;[prevLayerId, prevBaseId].forEach((id) => {
          if (this.mapInstance?.getLayer(id)) {
            this.mapInstance.setLayoutProperty(id, 'visibility', 'none')
          }
        })
      }
      this.mapInstance.once('idle', finalizeHidePrev)
      this.basemapSwitchTimer = setTimeout(finalizeHidePrev, 3200)
    }
  }

  setBasemapLabels(visible: boolean): void {
    this.basemapLabels = visible
    if (!this.mapInstance) return
    if (!this.isMapReady) {
      this.queue.push(() => this.setBasemapLabels(visible))
      return
    }
    this.syncBasemapLabels()
    this.applyLayerOrder()
  }

  setProjection(projection: 'globe' | 'mercator'): void {
    this.projection = projection
    if (!this.mapInstance) return
    if (!this.isMapReady) {
      this.queue.push(() => this.setProjection(projection))
      return
    }
    if (typeof (this.mapInstance as any).setProjection === 'function') {
      try {
        logger.info(`Setting map projection: ${projection}`)
        ;(this.mapInstance as any).setProjection({ type: projection })
        if (typeof (this.mapInstance as any).setRenderWorldCopies === 'function') {
          ;(this.mapInstance as any).setRenderWorldCopies(projection !== 'globe')
        }
        if (typeof (this.mapInstance as any).setMinZoom === 'function') {
          const nextMinZoom = projection === 'globe' ? 1.5 : this.getMercatorMinZoom()
          ;(this.mapInstance as any).setMinZoom(nextMinZoom)
          if (this.mapInstance.getZoom() < nextMinZoom) {
            this.setZoom(nextMinZoom)
          }
        }
      } catch (err) {
        logger.warn(`Failed to set map projection ${projection}:`, err)
      }
    }
  }

  setSelectionMarker(lat: number | null, lon: number | null): void {
    if (!this.mapInstance) return
    if (!this.isMapReady) {
      this.queue.push(() => this.setSelectionMarker(lat, lon))
      return
    }
    if (this.selectionMarker) {
      this.selectionMarker.remove()
      this.selectionMarker = null
    }
    if (lat !== null && lon !== null) {
      try {
        this.selectionMarker = new maplibregl.Marker({
          color: '#06b6d4',
        })
          .setLngLat([lon, lat])
          .addTo(this.mapInstance)
      } catch (err) {
        logger.warn('Failed to add maplibregl Marker (likely running in a headless test environment):', err)
      }
    }
  }

  flyTo(lat: number, lon: number, zoom?: number): void {
    if (!this.mapInstance) return
    if (!this.isMapReady) {
      this.queue.push(() => this.flyTo(lat, lon, zoom))
      return
    }
    logger.info(`Flying to center: [${lon}, ${lat}] at zoom: ${zoom}`)
    this.mapInstance.flyTo({
      center: [lon, lat],
      zoom: zoom !== undefined ? zoom : this.mapInstance.getZoom(),
      essential: true,
      duration: 600,
      curve: 1.05,
      easing: (t: number) => 1 - Math.pow(1 - t, 3),
    })
  }

  fitBounds(bounds: [[number, number], [number, number]], options?: any): void {
    if (!this.mapInstance) return
    if (!this.isMapReady) {
      this.queue.push(() => this.fitBounds(bounds, options))
      return
    }
    logger.info('Fitting map to bounds:', bounds)
    this.mapInstance.fitBounds(bounds, {
      padding: {
        top: 80,
        bottom: 80,
        left: 50,
        right: 50,
        ...options?.padding
      },
      duration: 900,
      maxZoom: 14,
      ...options
    })
  }

  setCursor(cursorType: string): void {
    if (!this.mapInstance) return
    const canvas = this.mapInstance.getCanvas()
    if (canvas) {
      canvas.style.cursor = cursorType
    }
  }

  private applyLayerOrder(): void {
    if (!this.mapInstance) return
    if (typeof this.mapInstance.moveLayer !== 'function' || typeof this.mapInstance.getLayer !== 'function') {
      return
    }
    // Iterate in reverse so index 0 in the UI renders on top of lower overlays and basemaps
    if (this.layerOrder.length > 0) {
      ;[...this.layerOrder].reverse().forEach((id) => {
        if (this.mapInstance!.getLayer(id)) {
          this.mapInstance!.moveLayer(id)
        }
      })
    }
    // Keep interactive GIS drawing shapes cleanly above soil overlays
    ;['gse-tools-fill', 'gse-tools-line', 'gse-tools-points'].forEach((id) => {
      if (this.mapInstance!.getLayer(id)) {
        this.mapInstance!.moveLayer(id)
      }
    })
    // Keep crisp vector boundaries & place labels above soil overlays so geographic context stays legible
    VECTOR_LABEL_LAYER_IDS.forEach((layerId) => {
      if (this.mapInstance!.getLayer(layerId)) {
        this.mapInstance!.moveLayer(layerId)
      }
    })
  }

  hasMapLayer(layerId: string): boolean {
    return Boolean(this.mapInstance?.getLayer(layerId))
  }

  addLayer(layer: OverlayLayer): void {
    this.addedLayers.set(layer.id, layer)
    // Defer creating MapLibre sources/layers until the overlay is visible
    if (!layer.visible) return
    if (!this.mapInstance) return
    if (!this.isMapReady) {
      logger.info(`Queueing addLayer: ${layer.id}`)
      this.queue.push(() => {
        const latest = this.addedLayers.get(layer.id)
        if (latest && latest.visible) {
          this.addLayerToMapInstance(latest)
          this.applyLayerOrder()
        }
      })
      return
    }
    this.addLayerToMapInstance(layer)
    this.applyLayerOrder()
  }

  updateLayer(layerId: string, updates: Partial<OverlayLayer>): void {
    const existing = this.addedLayers.get(layerId)
    const merged = existing ? { ...existing, ...updates } : undefined
    if (merged) {
      this.addedLayers.set(layerId, merged)
    }
    if (!this.mapInstance) return
    if (!this.isMapReady) {
      logger.info(`Queueing updateLayer: ${layerId}`)
      this.queue.push(() => this.updateLayer(layerId, updates))
      return
    }
    logger.info(`Updating layer: ${layerId}`, updates)
    try {
      const existingMapLayer = this.mapInstance.getLayer(layerId)
      if (!existingMapLayer) {
        if (merged && merged.visible) {
          this.addLayerToMapInstance(merged)
          this.applyLayerOrder()
        }
        return
      }

      if (updates.visible !== undefined) {
        this.cancelLayerReveal(layerId)
        if (
          updates.visible &&
          existingMapLayer.type === 'fill' &&
          typeof this.mapInstance.setPaintProperty === 'function' &&
          typeof requestAnimationFrame === 'function'
        ) {
          const targetOpacity = updates.opacity ?? merged?.opacity ?? 0.75
          this.mapInstance.setPaintProperty(layerId, 'fill-opacity', 0)
          this.mapInstance.setLayoutProperty(layerId, 'visibility', 'visible')
          const rafId = requestAnimationFrame(() => {
            this.revealRafs.delete(layerId)
            if (this.mapInstance?.getLayer(layerId)) {
              this.mapInstance.setPaintProperty(layerId, 'fill-opacity', targetOpacity)
            }
          })
          this.revealRafs.set(layerId, rafId)
        } else {
          this.mapInstance.setLayoutProperty(
            layerId,
            'visibility',
            updates.visible ? 'visible' : 'none'
          )
        }
      }
      if (updates.opacity !== undefined) {
        this.cancelLayerReveal(layerId)
        if (existingMapLayer.type === 'raster') {
          this.mapInstance.setPaintProperty(layerId, 'raster-opacity', updates.opacity)
        } else {
          this.mapInstance.setPaintProperty(layerId, 'fill-opacity', updates.opacity)
        }
      }
      if (updates.styleRule !== undefined) {
        if (existingMapLayer.type !== 'raster') {
          const fillColor = getMapLibreStyleExpression(
            updates.styleRule,
            merged?.legend?.colors?.[0] || '#06b6d4'
          )
          this.mapInstance.setPaintProperty(layerId, 'fill-color', fillColor)
        }
      }
      if (updates.sourceUrl !== undefined && merged) {
        const sourceId = `src-${layerId}`
        const rawUrl = updates.sourceUrl || ''
        const tileUrl = resolveTileUrl(rawUrl)
        const isOfflineMock = configService.isFeatureEnabled('FLAG_OFFLINE_MODE') && !rawUrl.startsWith('http')
        if (!isOfflineMock) {
          const source = typeof this.mapInstance.getSource === 'function'
            ? this.mapInstance.getSource(sourceId)
            : undefined
          if (source && typeof (source as any).setTiles === 'function') {
            ;(source as any).setTiles([tileUrl])
          } else {
            if (typeof this.mapInstance.removeLayer === 'function') {
              this.mapInstance.removeLayer(layerId)
            }
            if (source && typeof this.mapInstance.removeSource === 'function') {
              this.mapInstance.removeSource(sourceId)
            }
            this.addLayerToMapInstance(merged)
            this.applyLayerOrder()
          }
        }
      }
    } catch (err) {
      logger.warn(`Headless or rendering error updating layer ${layerId}:`, err)
    }
  }

  private cancelLayerReveal(layerId: string): void {
    const rafId = this.revealRafs.get(layerId)
    if (rafId !== undefined) {
      if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId)
      }
      this.revealRafs.delete(layerId)
    }
  }

  removeLayer(layerId: string): void {
    this.cancelLayerReveal(layerId)
    this.addedLayers.delete(layerId)
    if (!this.mapInstance) return
    if (!this.isMapReady) {
      logger.info(`Queueing removeLayer: ${layerId}`)
      this.queue.push(() => this.removeLayer(layerId))
      return
    }
    logger.info(`Removing layer: ${layerId}`)
    try {
      if (this.mapInstance.getLayer(layerId)) {
        this.mapInstance.removeLayer(layerId)
      }
      const sourceId = `src-${layerId}`
      if (this.mapInstance.getSource(sourceId)) {
        this.mapInstance.removeSource(sourceId)
      }
    } catch (err) {
      logger.warn(`Headless or rendering error removing layer ${layerId}:`, err)
    }
  }

  setLayerOrder(layersOrder: string[]): void {
    this.layerOrder = [...layersOrder]
    if (!this.mapInstance) return
    if (!this.isMapReady) {
      logger.info('Queueing setLayerOrder')
      this.queue.push(() => this.setLayerOrder(layersOrder))
      return
    }
    logger.info('Updating layer order:', layersOrder)
    try {
      this.applyLayerOrder()
    } catch (err) {
      logger.warn('Failed to reorder map layers:', err)
    }
  }

  on(event: MapRendererEvent, handler: (e: any) => void): void {
    if (!this.mapInstance) {
      logger.warn('Cannot bind map event listener: map not initialized')
      return
    }

    let listenersForEvent = this.eventListeners.get(event)
    if (!listenersForEvent) {
      listenersForEvent = new Map()
      this.eventListeners.set(event, listenersForEvent)
    }
    if (listenersForEvent.has(handler)) return

    const wrappedHandler =
      event === 'click' || event === 'mousemove'
        ? (e: any) => {
            handler({
              coordinate: {
                latitude: e.lngLat.lat,
                longitude: e.lngLat.lng,
              },
              point: e.point,
              originalEvent: e,
            })
          }
        : handler

    listenersForEvent.set(handler, wrappedHandler)
    this.mapInstance.on(event as any, wrappedHandler)
  }

  off(event: MapRendererEvent, handler: (e: any) => void): void {
    const listenersForEvent = this.eventListeners.get(event)
    const wrappedHandler = listenersForEvent?.get(handler)
    if (this.mapInstance) {
      this.mapInstance.off(event as any, wrappedHandler ?? handler)
    }
    listenersForEvent?.delete(handler)
  }

  destroy(): void {
    ++this.basemapSwitchToken
    if (this.basemapSwitchTimer) {
      clearTimeout(this.basemapSwitchTimer)
      this.basemapSwitchTimer = null
    }
    this.revealRafs.forEach((rafId) => {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId)
    })
    this.revealRafs.clear()
    if (this.selectionMarker) {
      this.selectionMarker.remove()
      this.selectionMarker = null
    }
    if (this.mapInstance) {
      logger.info('Destroying MapLibre GL Map instance')
      this.mapInstance.remove()
      this.mapInstance = null
    }
    this.eventListeners.clear()
    this.addedLayers.clear()
    this.layerOrder = []
    this.queue = []
    this.isMapReady = false
  }

  resize(): void {
    if (this.mapInstance) {
      this.mapInstance.resize()
      if (this.projection !== 'globe' && typeof (this.mapInstance as any).setMinZoom === 'function') {
        ;(this.mapInstance as any).setMinZoom(this.getMercatorMinZoom())
      }
    }
  }

  private syncToolsGeoJsonLayer(): void {
    if (!this.mapInstance || typeof this.mapInstance.getSource !== 'function') return
    try {
      const existing = this.mapInstance.getSource('gse-tools-source') as any
      if (existing && typeof existing.setData === 'function') {
        existing.setData(this.toolsGeoJson)
      } else if (typeof this.mapInstance.addSource === 'function') {
        this.mapInstance.addSource('gse-tools-source', { type: 'geojson', data: this.toolsGeoJson })
        this.mapInstance.addLayer({
          id: 'gse-tools-fill',
          type: 'fill',
          source: 'gse-tools-source',
          filter: ['==', ['geometry-type'], 'Polygon'],
          paint: { 'fill-color': '#14b8a6', 'fill-opacity': 0.18 },
        })
        this.mapInstance.addLayer({
          id: 'gse-tools-line',
          type: 'line',
          source: 'gse-tools-source',
          filter: ['any', ['==', ['geometry-type'], 'LineString'], ['==', ['geometry-type'], 'Polygon']],
          paint: { 'line-color': '#0f766e', 'line-width': 2.5, 'line-dasharray': [2, 1] },
        })
        this.mapInstance.addLayer({
          id: 'gse-tools-points',
          type: 'circle',
          source: 'gse-tools-source',
          paint: {
            'circle-radius': 5,
            'circle-color': '#14b8a6',
            'circle-stroke-width': 2,
            'circle-stroke-color': '#ffffff',
          },
        })
      }
      this.applyLayerOrder()
    } catch (err) {
      logger.warn('Failed to sync GIS tools GeoJSON layer:', err)
    }
  }

  setToolsGeoJson(fc: any): void {
    this.toolsGeoJson = fc || { type: 'FeatureCollection', features: [] }
    if (!this.mapInstance) return
    if (!this.isMapReady) {
      this.queue.push(() => this.setToolsGeoJson(this.toolsGeoJson))
      return
    }
    this.syncToolsGeoJsonLayer()
  }

  setLayerValueFilter(layerId: string, property: string | null, min: number | null, max: number | null): void {
    let expr: any[] | null = null
    if (property && (min !== null || max !== null)) {
      const clauses: any[] = ['all']
      if (min !== null && Number.isFinite(min)) clauses.push(['>=', ['to-number', ['get', property]], min])
      if (max !== null && Number.isFinite(max)) clauses.push(['<=', ['to-number', ['get', property]], max])
      expr = clauses.length > 1 ? clauses : null
    }
    this.layerFilters.set(layerId, expr)
    if (!this.mapInstance || !this.isMapReady) return
    try {
      if (this.mapInstance.getLayer(layerId) && typeof this.mapInstance.setFilter === 'function') {
        this.mapInstance.setFilter(layerId, expr as any)
      }
    } catch (err) {
      logger.warn(`Failed to apply value filter on layer ${layerId}:`, err)
    }
  }

  exportRenderedLayerGeoJson(layerId: string): any | null {
    if (!this.mapInstance || !this.mapInstance.getLayer(layerId)) return null
    try {
      const rawFeatures = this.mapInstance.queryRenderedFeatures(undefined as any, { layers: [layerId] })
      const features = rawFeatures.slice(0, 2500).map((f: any) => ({
        type: 'Feature',
        geometry: f.geometry,
        properties: { ...(f.properties || {}) },
      }))
      return { type: 'FeatureCollection', features }
    } catch (err) {
      logger.warn(`Failed to export rendered layer ${layerId}:`, err)
      return null
    }
  }

  queryRenderedFeatures(point: { x: number; y: number }, layers?: string[]): any[] {
    if (!this.mapInstance) return []
    try {
      return this.mapInstance.queryRenderedFeatures([point.x, point.y], layers ? { layers } : undefined)
    } catch (e) {
      return []
    }
  }
}

export const mapRenderer: MapRenderer = new MapLibreRenderer()
