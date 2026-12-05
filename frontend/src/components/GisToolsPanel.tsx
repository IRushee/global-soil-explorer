import React, { useCallback, useMemo, useRef, useState } from 'react'
import {
  Ruler,
  Pentagon,
  Square,
  GitCommitHorizontal,
  MousePointerClick,
  Upload,
  Download,
  Copy,
  Trash2,
  Undo2,
  Loader2,
  Code2,
} from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import { useGlobalStore } from '../store'
import { Coordinate, MapToolMode, SoilObservation } from '../types'
import { soilApi } from '../api/client'
import { scientificRenderingEngine } from '../map/renderingEngine'
import { configService } from '../services/config'
import {
  bearingDeg,
  polylineLengthKm,
  sampleLinePoints,
  samplePolygonGrid,
  sphericalPolygonAreaSqM,
} from '../utils/gisMath'
import {
  CsvCoordinateRow,
  downloadTextFile,
  GisShape,
  parseGisText,
  parseGpsCsv,
  recordsToCsv,
  shapesToGeoJson,
  shapesToKml,
  shapeToWkt,
} from '../utils/gisFormats'
import { computeSocStockTHA } from '../utils/soilIndices'

const HORIZON_INDEX_MAP: Record<string, number> = { D1: 0, D2: 1, D3: 2, D4: 3, D5: 4, D6: 5, D7: 6 }

const MODE_BUTTONS: Array<{
  id: MapToolMode
  label: string
  hint: string
  Icon: React.ComponentType<{ className?: string }>
}> = [
  { id: 'inspect', label: 'Inspect', hint: 'Click map for soil profile', Icon: MousePointerClick },
  { id: 'measure-line', label: 'Distance', hint: 'Click 2+ points to measure', Icon: Ruler },
  { id: 'measure-area', label: 'Area', hint: 'Click 3+ vertices for area', Icon: Pentagon },
  { id: 'transect', label: 'Transect', hint: 'Draw line to profile soil A→B', Icon: GitCommitHorizontal },
  { id: 'aoi-box', label: 'Box AOI', hint: 'Click 2 opposite corners', Icon: Square },
]

interface TransectSampleRow {
  station: number
  distanceKm: number
  latitude: number
  longitude: number
  wrb: string
  ph: number | null
  oc: number | null
  clay: number | null
  awc: number | null
  soc30: number | null
}

function expandBoxCorners(vertices: Coordinate[]): Coordinate[] {
  if (vertices.length < 2) return vertices
  const a = vertices[0]
  const b = vertices[1]
  return [
    { latitude: a.latitude, longitude: a.longitude },
    { latitude: a.latitude, longitude: b.longitude },
    { latitude: b.latitude, longitude: b.longitude },
    { latitude: b.latitude, longitude: a.longitude },
  ]
}

function extractObsSummary(obs: SoilObservation | null, horizonIdx: number) {
  const dom = obs?.profiles?.[0]
  const layers = dom?.layers || []
  const layer = layers[horizonIdx] || layers[0]
  return {
    smuId:
      obs?.metadata?.reference_identifiers?.find(([k]) => k === 'SMU_ID' || k === 'HWSD2_SMU_ID')?.[1] ?? '',
    wrb: dom?.classification?.class_name || 'NoData / Water',
    texture: layer?.texture?.usda_texture_description || '',
    ph: layer?.measurements?.chemical?.ph ?? null,
    oc: layer?.measurements?.chemical?.organic_carbon ?? null,
    clay: layer?.measurements?.physical?.clay ?? null,
    sand: layer?.measurements?.physical?.sand ?? null,
    bd: layer?.measurements?.physical?.bulk_density ?? null,
    awc: layer?.measurements?.hydraulic?.available_water_capacity ?? null,
    soc30: computeSocStockTHA(layers, 30),
  }
}

/** Lazy-loaded GIS Spatial Tools, File Import/Export, Soil Transect/AOI & QGIS Connect panel. */
export const GisToolsPanel: React.FC = React.memo(() => {
  const {
    mapToolMode,
    toolVertices,
    activeDepthHorizon,
    selectedCoordinate,
    overlays,
    setMapToolMode,
    setToolVertices,
    clearToolVertices,
  } = useGlobalStore(
    useShallow((s) => ({
      mapToolMode: s.mapToolMode,
      toolVertices: s.toolVertices,
      activeDepthHorizon: s.activeDepthHorizon,
      selectedCoordinate: s.selectedCoordinate,
      overlays: s.overlays,
      setMapToolMode: s.setMapToolMode,
      setToolVertices: s.setToolVertices,
      clearToolVertices: s.clearToolVertices,
    }))
  )

  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const [pasteInput, setPasteInput] = useState('')
  const [importShapes, setImportShapes] = useState<GisShape[]>([])
  const [csvPoints, setCsvPoints] = useState<CsvCoordinateRow[]>([])
  const [statusMessage, setStatusMessage] = useState<string | null>(null)
  const [isAnalyzing, setIsAnalyzing] = useState(false)
  const [transectRows, setTransectRows] = useState<TransectSampleRow[]>([])
  const [aoiSummary, setAoiSummary] = useState<{
    sampled: number
    validSoil: number
    meanPh: number | null
    meanOc: number | null
    meanClay: number | null
    meanSoc30: number | null
    dominantWrb: string
    csvRows: Array<Record<string, unknown>>
  } | null>(null)
  const [transectMetric, setTransectMetric] = useState<'ph' | 'oc' | 'clay'>('ph')
  const [copiedKey, setCopiedKey] = useState<string | null>(null)

  const horizonIdx = HORIZON_INDEX_MAP[activeDepthHorizon] ?? 0
  const topVisibleOverlay = overlays.find((l) => l.visible) || overlays[0]

  // Build active vector shape from toolVertices or imported shape
  const activeDrawnShapes: GisShape[] = useMemo(() => {
    if (toolVertices.length > 0) {
      if (mapToolMode === 'aoi-box' && toolVertices.length >= 2) {
        return [{ kind: 'polygon', name: 'Box AOI', coordinates: expandBoxCorners(toolVertices) }]
      }
      if (mapToolMode === 'measure-area' && toolVertices.length >= 3) {
        return [{ kind: 'polygon', name: 'Measured Area', coordinates: toolVertices }]
      }
      if (toolVertices.length >= 2) {
        return [{ kind: 'line', name: mapToolMode === 'transect' ? 'Soil Transect' : 'Measured Line', coordinates: toolVertices }]
      }
      return [{ kind: 'point', name: 'Vertex 1', coordinates: [toolVertices[0]] }]
    }
    return importShapes
  }, [toolVertices, mapToolMode, importShapes])

  const distanceKm = useMemo(() => {
    const line = activeDrawnShapes.find((s) => s.kind === 'line')
    return line ? polylineLengthKm(line.coordinates) : 0
  }, [activeDrawnShapes])

  const lastBearing = useMemo(() => {
    const line = activeDrawnShapes.find((s) => s.kind === 'line')
    if (!line || line.coordinates.length < 2) return null
    const pts = line.coordinates
    return bearingDeg(pts[pts.length - 2], pts[pts.length - 1])
  }, [activeDrawnShapes])

  const areaSqM = useMemo(() => {
    const poly = activeDrawnShapes.find((s) => s.kind === 'polygon')
    return poly ? sphericalPolygonAreaSqM(poly.coordinates) : 0
  }, [activeDrawnShapes])

  const syncShapesToMap = useCallback((shapes: GisShape[]) => {
    try {
      const fc = JSON.parse(shapesToGeoJson(shapes))
      scientificRenderingEngine.setToolsGeoJson(fc)
    } catch {
      // ignore invalid serialization
    }
  }, [])

  const handleModeSelect = (mode: MapToolMode) => {
    setMapToolMode(mode)
    clearToolVertices()
    setTransectRows([])
    setAoiSummary(null)
    setStatusMessage(null)
    if (mode === 'inspect' && importShapes.length === 0) {
      scientificRenderingEngine.setToolsGeoJson({ type: 'FeatureCollection', features: [] })
    }
  }

  const handleClearTools = () => {
    clearToolVertices()
    setImportShapes([])
    setCsvPoints([])
    setTransectRows([])
    setAoiSummary(null)
    setStatusMessage(null)
    scientificRenderingEngine.setToolsGeoJson({ type: 'FeatureCollection', features: [] })
  }

  const handleUndoVertex = () => {
    if (toolVertices.length === 0) return
    setToolVertices(toolVertices.slice(0, -1))
  }

  const handleExportShape = (fmt: 'geojson' | 'kml' | 'wkt') => {
    if (activeDrawnShapes.length === 0) return
    if (fmt === 'geojson') {
      downloadTextFile(shapesToGeoJson(activeDrawnShapes), 'gse_geometry.geojson', 'application/geo+json;charset=utf-8;')
    } else if (fmt === 'kml') {
      downloadTextFile(shapesToKml(activeDrawnShapes), 'gse_geometry.kml', 'application/vnd.google-earth.kml+xml;charset=utf-8;')
    } else {
      const wkt = activeDrawnShapes.map(shapeToWkt).join('\n')
      navigator.clipboard?.writeText(wkt)
      setStatusMessage('Copied WKT to clipboard')
    }
  }

  const handleRunTransect = async () => {
    const line = activeDrawnShapes.find((s) => s.kind === 'line')
    if (!line || line.coordinates.length < 2) return
    setIsAnalyzing(true)
    setStatusMessage(null)
    setAoiSummary(null)
    try {
      const stations = sampleLinePoints(line.coordinates, 8)
      const results = await Promise.all(
        stations.map((st) => soilApi.getSoilObservation({ latitude: st.latitude, longitude: st.longitude }).catch(() => null))
      )
      const rows: TransectSampleRow[] = stations.map((st, idx) => {
        const s = extractObsSummary(results[idx], horizonIdx)
        return {
          station: idx + 1,
          distanceKm: st.distanceKm,
          latitude: st.latitude,
          longitude: st.longitude,
          wrb: s.wrb,
          ph: s.ph,
          oc: s.oc,
          clay: s.clay,
          awc: s.awc,
          soc30: s.soc30,
        }
      })
      setTransectRows(rows)
    } finally {
      setIsAnalyzing(false)
    }
  }

  const handleRunAoiSample = async () => {
    const poly = activeDrawnShapes.find((s) => s.kind === 'polygon')
    if (!poly || poly.coordinates.length < 3) return
    setIsAnalyzing(true)
    setStatusMessage(null)
    setTransectRows([])
    try {
      const pts = samplePolygonGrid(poly.coordinates, 12)
      const obsList = await Promise.all(
        pts.map((pt) => soilApi.getSoilObservation(pt).catch(() => null))
      )
      const summaries = pts.map((pt, idx) => ({ pt, ...extractObsSummary(obsList[idx], horizonIdx) }))
      const valid = summaries.filter((s) => s.wrb !== 'NoData / Water')
      const avg = (vals: Array<number | null>) => {
        const nums = vals.filter((v): v is number => v !== null && Number.isFinite(v))
        return nums.length > 0 ? Number((nums.reduce((a, b) => a + b, 0) / nums.length).toFixed(2)) : null
      }
      const counts = new Map<string, number>()
      valid.forEach((v) => counts.set(v.wrb, (counts.get(v.wrb) || 0) + 1))
      const dominantWrb = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || 'NoData / Water'

      setAoiSummary({
        sampled: pts.length,
        validSoil: valid.length,
        meanPh: avg(valid.map((v) => v.ph)),
        meanOc: avg(valid.map((v) => v.oc)),
        meanClay: avg(valid.map((v) => v.clay)),
        meanSoc30: avg(valid.map((v) => v.soc30)),
        dominantWrb,
        csvRows: summaries.map((s, idx) => ({
          sample: idx + 1,
          latitude: s.pt.latitude,
          longitude: s.pt.longitude,
          horizon: activeDepthHorizon,
          smu_id: s.smuId,
          wrb_class: s.wrb,
          usda_texture: s.texture,
          ph_h2o: s.ph,
          organic_carbon_pct: s.oc,
          clay_pct: s.clay,
          sand_pct: s.sand,
          bulk_density_g_cm3: s.bd,
          awc_mm: s.awc,
          soc_stock_0_30_t_ha: s.soc30,
        })),
      })
    } finally {
      setIsAnalyzing(false)
    }
  }

  const handleParseImportText = (rawText: string) => {
    const text = rawText.trim()
    if (!text) return
    setTransectRows([])
    setAoiSummary(null)

    const parsedShapes = parseGisText(text)
    if (parsedShapes.length > 0) {
      setCsvPoints([])
      clearToolVertices()
      setImportShapes(parsedShapes)
      syncShapesToMap(parsedShapes)
      const allPts = parsedShapes.flatMap((s) => s.coordinates)
      if (allPts.length === 1) {
        scientificRenderingEngine.flyTo(allPts[0].latitude, allPts[0].longitude, 9)
      } else if (allPts.length > 1) {
        const lons = allPts.map((p) => p.longitude)
        const lats = allPts.map((p) => p.latitude)
        scientificRenderingEngine.fitBounds([
          [Math.min(...lons), Math.min(...lats)],
          [Math.max(...lons), Math.max(...lats)],
        ])
      }
      setStatusMessage(`Loaded ${parsedShapes.length} GIS feature(s) onto map`)
      return
    }

    const csvRows = parseGpsCsv(text)
    if (csvRows.length > 0) {
      const pointShapes: GisShape[] = csvRows.slice(0, 100).map((r, i) => ({
        kind: 'point',
        name: r.label || `Site ${i + 1}`,
        coordinates: [{ latitude: r.latitude, longitude: r.longitude }],
      }))
      clearToolVertices()
      setImportShapes(pointShapes)
      setCsvPoints(csvRows.slice(0, 25))
      syncShapesToMap(pointShapes)
      const lons = csvRows.map((p) => p.longitude)
      const lats = csvRows.map((p) => p.latitude)
      scientificRenderingEngine.fitBounds([
        [Math.min(...lons), Math.min(...lats)],
        [Math.max(...lons), Math.max(...lats)],
      ])
      setStatusMessage(
        csvRows.length > 25
          ? `Plotted ${Math.min(csvRows.length, 100)} GPS points; ready to enrich first 25 rows`
          : `Plotted ${csvRows.length} GPS CSV points on map`
      )
      return
    }

    setStatusMessage('Unrecognized input. Paste GeoJSON, KML, WKT, or CSV with lat,lon columns.')
  }

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => {
      const content = typeof reader.result === 'string' ? reader.result : ''
      setPasteInput(content.slice(0, 4000))
      handleParseImportText(content)
    }
    reader.readAsText(file)
    e.target.value = ''
  }

  const handleEnrichCsv = async () => {
    if (csvPoints.length === 0) return
    setIsAnalyzing(true)
    try {
      const obsList = await Promise.all(
        csvPoints.map((pt) =>
          soilApi.getSoilObservation({ latitude: pt.latitude, longitude: pt.longitude }).catch(() => null)
        )
      )
      const rows = csvPoints.map((pt, idx) => {
        const s = extractObsSummary(obsList[idx], horizonIdx)
        return {
          site: pt.label || `Site ${idx + 1}`,
          latitude: pt.latitude,
          longitude: pt.longitude,
          horizon: activeDepthHorizon,
          smu_id: s.smuId,
          wrb_class: s.wrb,
          usda_texture: s.texture,
          ph_h2o: s.ph,
          organic_carbon_pct: s.oc,
          sand_pct: s.sand,
          clay_pct: s.clay,
          bulk_density_g_cm3: s.bd,
          awc_mm: s.awc,
          soc_stock_0_30_t_ha: s.soc30,
        }
      })
      const csv = recordsToCsv(Object.keys(rows[0]), rows)
      downloadTextFile(csv, 'hwsd_enriched_sites.csv', 'text/csv;charset=utf-8;')
      setStatusMessage(`Exported ${rows.length} enriched soil records`)
    } finally {
      setIsAnalyzing(false)
    }
  }

  // Build SVG path for transect metric chart
  const transectChartPts = useMemo(() => {
    if (transectRows.length < 2) return null
    const values = transectRows.map((r) => r[transectMetric])
    const nums = values.filter((v): v is number => v !== null && Number.isFinite(v))
    if (nums.length === 0) return null
    const min = Math.min(...nums)
    const max = Math.max(...nums)
    const span = max - min || 1
    const maxDist = transectRows[transectRows.length - 1].distanceKm || 1
    return {
      min,
      max,
      maxDist,
      coords: transectRows.map((r) => {
        const val = r[transectMetric]
        const x = 12 + (r.distanceKm / maxDist) * 216
        const y = val === null ? null : 58 - ((val - min) / span) * 44
        return { x, y, val, station: r.station }
      }),
    }
  }, [transectRows, transectMetric])

  const cfg = configService.get()
  const layerSlug = topVisibleOverlay?.id || 'hwsd_ph'
  const qgisTileUrl = `${cfg.tileBaseUrl}/world/${layerSlug}/{z}/{x}/{y}.mvt?horizon=${activeDepthHorizon}`
  const apiSampleUrl = `${cfg.apiBaseUrl}/soil?latitude=${(selectedCoordinate?.latitude ?? 28.6139).toFixed(4)}&longitude=${(selectedCoordinate?.longitude ?? 77.209).toFixed(4)}`

  const copyText = (key: string, value: string) => {
    navigator.clipboard?.writeText(value)
    setCopiedKey(key)
    setTimeout(() => setCopiedKey(null), 1500)
  }

  return (
    <div className="flex flex-col gap-3 select-none font-sans text-[12px]">
      {/* 1. Interactive Measure & Draw Tools */}
      <div className="p-2.5 rounded-xl border border-theme-border bg-theme-card flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-extrabold uppercase tracking-wider text-theme-text">
            Map Tools Mode
          </span>
          {toolVertices.length > 0 && (
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={handleUndoVertex}
                aria-label="Undo last vertex"
                className="p-1 rounded bg-theme-btn-bg border border-theme-btn-border text-theme-text-muted hover:text-theme-text cursor-pointer"
                title="Undo last vertex"
              >
                <Undo2 className="w-3 h-3" />
              </button>
              <button
                type="button"
                onClick={handleClearTools}
                aria-label="Clear map geometry"
                className="p-1 rounded bg-theme-btn-bg border border-theme-btn-border text-theme-text-muted hover:text-theme-text cursor-pointer"
                title="Clear"
              >
                <Trash2 className="w-3 h-3" />
              </button>
            </div>
          )}
        </div>

        <div role="radiogroup" aria-label="GIS Map Tool Mode" className="grid grid-cols-3 gap-1">
          {MODE_BUTTONS.map((m) => {
            const Icon = m.Icon
            const active = mapToolMode === m.id
            return (
              <button
                key={m.id}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => handleModeSelect(m.id)}
                title={m.hint}
                className={`flex items-center justify-center gap-1 py-1.5 px-1.5 rounded-lg border text-[11px] font-bold cursor-pointer transition-colors ${
                  active
                    ? 'bg-stone-900 text-white border-stone-900 dark:bg-teal-500/25 dark:border-teal-400 dark:text-teal-200'
                    : 'bg-theme-btn-bg border-theme-btn-border text-theme-text-muted hover:text-theme-text'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{m.label}</span>
              </button>
            )
          })}
        </div>

        <p className="text-[11px] text-theme-text-muted leading-snug">
          {MODE_BUTTONS.find((b) => b.id === mapToolMode)?.hint}.
          {toolVertices.length > 0 && ` (${toolVertices.length} pt${toolVertices.length > 1 ? 's' : ''})`}
        </p>

        {/* Live Measurements + Export Geometry */}
        {(distanceKm > 0 || areaSqM > 0 || activeDrawnShapes.length > 0) && (
          <div className="flex flex-col gap-2 pt-2 border-t border-theme-border-sec">
            {distanceKm > 0 && (
              <div className="flex items-center justify-between text-[11.5px] font-mono">
                <span className="text-theme-text-muted font-sans font-semibold">Length / Bearing:</span>
                <span className="font-bold text-theme-text">
                  {distanceKm < 1 ? `${Math.round(distanceKm * 1000)} m` : `${distanceKm.toFixed(2)} km`}
                  {lastBearing !== null ? ` · ${Math.round(lastBearing)}°` : ''}
                </span>
              </div>
            )}
            {areaSqM > 0 && (
              <div className="flex items-center justify-between text-[11.5px] font-mono">
                <span className="text-theme-text-muted font-sans font-semibold">Area:</span>
                <span className="font-bold text-theme-text">
                  {(areaSqM / 10000).toFixed(1)} ha ({(areaSqM / 1e6).toFixed(2)} km²)
                </span>
              </div>
            )}

            <div className="flex flex-wrap gap-1.5">
              {activeDrawnShapes.some((s) => s.kind === 'line') && (
                <button
                  type="button"
                  disabled={isAnalyzing}
                  onClick={() => void handleRunTransect()}
                  className="px-2 py-1 rounded-lg bg-stone-900 text-white dark:bg-teal-500/25 dark:text-teal-200 dark:border dark:border-teal-400/50 text-[11px] font-bold cursor-pointer disabled:opacity-50"
                >
                  {isAnalyzing ? 'Sampling...' : 'Sample Transect (8 pts)'}
                </button>
              )}
              {activeDrawnShapes.some((s) => s.kind === 'polygon') && (
                <button
                  type="button"
                  disabled={isAnalyzing}
                  onClick={() => void handleRunAoiSample()}
                  className="px-2 py-1 rounded-lg bg-stone-900 text-white dark:bg-teal-500/25 dark:text-teal-200 dark:border dark:border-teal-400/50 text-[11px] font-bold cursor-pointer disabled:opacity-50"
                >
                  {isAnalyzing ? 'Sampling...' : 'Sample AOI Soils'}
                </button>
              )}
              <button
                type="button"
                onClick={() => handleExportShape('geojson')}
                className="px-2 py-1 rounded-lg bg-theme-btn-bg border border-theme-btn-border text-[11px] font-semibold text-theme-text hover:border-teal-500/40 cursor-pointer"
              >
                GeoJSON
              </button>
              <button
                type="button"
                onClick={() => handleExportShape('kml')}
                className="px-2 py-1 rounded-lg bg-theme-btn-bg border border-theme-btn-border text-[11px] font-semibold text-theme-text hover:border-teal-500/40 cursor-pointer"
              >
                KML
              </button>
              <button
                type="button"
                onClick={() => handleExportShape('wkt')}
                className="px-2 py-1 rounded-lg bg-theme-btn-bg border border-theme-btn-border text-[11px] font-semibold text-theme-text hover:border-teal-500/40 cursor-pointer"
              >
                Copy WKT
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Soil Transect Cross-Section Result */}
      {transectRows.length > 0 && (
        <div className="p-2.5 rounded-xl border border-theme-border bg-theme-card flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-extrabold uppercase tracking-wider text-theme-text">
              Soil Transect ({activeDepthHorizon})
            </span>
            <button
              type="button"
              onClick={() =>
                downloadTextFile(
                  recordsToCsv(Object.keys(transectRows[0]), transectRows as unknown as Array<Record<string, unknown>>),
                  `soil_transect_${activeDepthHorizon}.csv`,
                  'text/csv;charset=utf-8;'
                )
              }
              className="inline-flex items-center gap-1 text-[11px] font-bold text-teal-800 dark:text-teal-300 hover:underline cursor-pointer"
            >
              <Download className="w-3 h-3" />
              CSV
            </button>
          </div>

          <div className="flex gap-1">
            {([
              ['ph', 'pH'],
              ['oc', 'OC %'],
              ['clay', 'Clay %'],
            ] as const).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setTransectMetric(key)}
                className={`px-2 py-0.5 rounded text-[10.5px] font-bold cursor-pointer ${
                  transectMetric === key
                    ? 'bg-stone-900 text-white dark:bg-teal-500/25 dark:text-teal-200'
                    : 'bg-theme-btn-bg text-theme-text-muted'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {transectChartPts ? (
            <svg viewBox="0 0 240 72" className="w-full h-20 bg-theme-bg/50 rounded-lg border border-theme-border-sec">
              <polyline
                fill="none"
                stroke="#0d9488"
                strokeWidth="2"
                points={transectChartPts.coords
                  .filter((c): c is { x: number; y: number; val: number; station: number } => c.y !== null)
                  .map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`)
                  .join(' ')}
              />
              {transectChartPts.coords.map(
                (c) =>
                  c.y !== null && (
                    <circle key={c.station} cx={c.x} cy={c.y} r="3" fill="#0f766e" stroke="#ffffff" strokeWidth="1" />
                  )
              )}
              <text x="6" y="12" fontSize="8" fill="currentColor" opacity="0.65">
                {transectChartPts.max.toFixed(1)}
              </text>
              <text x="6" y="66" fontSize="8" fill="currentColor" opacity="0.65">
                {transectChartPts.min.toFixed(1)}
              </text>
              <text x="195" y="66" fontSize="8" fill="currentColor" opacity="0.65">
                {transectChartPts.maxDist.toFixed(1)} km
              </text>
            </svg>
          ) : (
            <span className="text-[11px] text-theme-text-muted italic">No soil measurements returned along transect.</span>
          )}
        </div>
      )}

      {/* Custom AOI Sample Summary Result */}
      {aoiSummary && (
        <div className="p-2.5 rounded-xl border border-theme-border bg-theme-card flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-extrabold uppercase tracking-wider text-theme-text">
              AOI Summary ({aoiSummary.validSoil}/{aoiSummary.sampled} soil pts)
            </span>
            <button
              type="button"
              onClick={() =>
                downloadTextFile(
                  recordsToCsv(Object.keys(aoiSummary.csvRows[0]), aoiSummary.csvRows),
                  `aoi_soil_${activeDepthHorizon}.csv`,
                  'text/csv;charset=utf-8;'
                )
              }
              className="inline-flex items-center gap-1 text-[11px] font-bold text-teal-800 dark:text-teal-300 hover:underline cursor-pointer"
            >
              <Download className="w-3 h-3" />
              CSV
            </button>
          </div>
          <div className="grid grid-cols-2 gap-1.5 font-mono text-[11px]">
            <div className="p-1.5 rounded bg-theme-btn-bg/50 border border-theme-border-sec">
              <div className="text-[9.5px] font-sans text-theme-text-muted uppercase">Mean pH</div>
              <div className="font-bold text-theme-text">{aoiSummary.meanPh ?? '—'}</div>
            </div>
            <div className="p-1.5 rounded bg-theme-btn-bg/50 border border-theme-border-sec">
              <div className="text-[9.5px] font-sans text-theme-text-muted uppercase">Mean OC / Clay</div>
              <div className="font-bold text-theme-text">
                {aoiSummary.meanOc ?? '—'}% / {aoiSummary.meanClay ?? '—'}%
              </div>
            </div>
            <div className="p-1.5 rounded bg-theme-btn-bg/50 border border-theme-border-sec col-span-2 flex items-center justify-between">
              <span className="text-[10px] font-sans text-theme-text-muted">Mean 0–30cm SOC:</span>
              <span className="font-bold text-theme-text">
                {aoiSummary.meanSoc30 !== null ? `${aoiSummary.meanSoc30} t C/ha` : '—'}
              </span>
            </div>
          </div>
          <div className="text-[11px] text-theme-text-muted truncate" title={aoiSummary.dominantWrb}>
            Dominant: <strong className="text-theme-text">{aoiSummary.dominantWrb}</strong>
          </div>
        </div>
      )}

      {/* 2. Import GIS / GPS CSV */}
      <div className="p-2.5 rounded-xl border border-theme-border bg-theme-card flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-extrabold uppercase tracking-wider text-theme-text">
            Import Vector / GPS CSV
          </span>
          <input
            ref={fileInputRef}
            type="file"
            accept=".geojson,.json,.kml,.csv,.txt,.wkt"
            onChange={handleFileChange}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-theme-btn-bg border border-theme-btn-border text-[11px] font-bold text-theme-text hover:border-teal-500/40 cursor-pointer"
          >
            <Upload className="w-3 h-3" />
            Upload File
          </button>
        </div>

        <textarea
          value={pasteInput}
          onChange={(e) => setPasteInput(e.target.value)}
          rows={3}
          aria-label="Paste GeoJSON, KML, WKT, or CSV coordinates"
          placeholder="Paste GeoJSON, KML, WKT POLYGON((...)), or CSV (lat,lon)..."
          className="w-full p-2 rounded-lg bg-theme-btn-bg border border-theme-border text-[11px] font-mono text-theme-text placeholder:text-theme-text-muted outline-none focus:border-teal-500 resize-y"
        />

        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => handleParseImportText(pasteInput)}
            disabled={!pasteInput.trim()}
            className="px-2.5 py-1 rounded-lg bg-stone-900 text-white dark:bg-teal-500/25 dark:text-teal-200 text-[11px] font-bold cursor-pointer disabled:opacity-40"
          >
            Plot on Map
          </button>
          {csvPoints.length > 0 && (
            <button
              type="button"
              disabled={isAnalyzing}
              onClick={() => void handleEnrichCsv()}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-theme-btn-bg border border-teal-600/40 text-[11px] font-bold text-teal-800 dark:text-teal-300 cursor-pointer"
            >
              {isAnalyzing ? <Loader2 className="w-3 h-3 animate-spin" /> : <Download className="w-3 h-3" />}
              Enrich & Export CSV
            </button>
          )}
        </div>

        {statusMessage && <div className="text-[11px] text-teal-800 dark:text-teal-300 font-medium">{statusMessage}</div>}
      </div>

      {/* 3. QGIS & API Connect */}
      <div className="p-2.5 rounded-xl border border-theme-border bg-theme-card flex flex-col gap-2">
        <div className="flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wider text-theme-text">
          <Code2 className="w-3.5 h-3.5 text-teal-700 dark:text-teal-400" />
          <span>QGIS &amp; API Access</span>
        </div>

        <div className="flex flex-col gap-1.5 text-[11px]">
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-theme-text-muted font-semibold truncate">
              QGIS Vector Tile ({topVisibleOverlay?.title || 'Soil pH'})
            </span>
            <button
              type="button"
              onClick={() => copyText('qgis', qgisTileUrl)}
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-theme-btn-bg border border-theme-btn-border text-[10.5px] font-bold cursor-pointer shrink-0"
            >
              <Copy className="w-3 h-3" />
              {copiedKey === 'qgis' ? 'Copied' : 'Copy XYZ'}
            </button>
          </div>
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-theme-text-muted font-semibold truncate">REST Point Query (curl)</span>
            <button
              type="button"
              onClick={() => copyText('curl', `curl -s "${apiSampleUrl}"`)}
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-theme-btn-bg border border-theme-btn-border text-[10.5px] font-bold cursor-pointer shrink-0"
            >
              <Copy className="w-3 h-3" />
              {copiedKey === 'curl' ? 'Copied' : 'Copy curl'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
})
GisToolsPanel.displayName = 'GisToolsPanel'
