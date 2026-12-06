import React, { useRef, useState } from 'react'
import { ArrowRight, Code2, Copy, Download, Loader2, Trash2, Upload } from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import { useGlobalStore } from '../store'
import { soilApi } from '../api/client'
import { scientificRenderingEngine } from '../map/renderingEngine'
import { configService } from '../services/config'
import {
  downloadTextFile,
  GisShape,
  parseGisText,
  parseGpsCsv,
  recordsToCsv,
  shapesToGeoJson,
} from '../utils/gisFormats'
import { extractObsHorizonSummary } from '../utils/soilIndices'
import { copyTextToClipboard } from '../utils/formatters'

interface DataConnectPanelProps {
  onOpenTab?: (tab: 'analyze') => void
}

/** Dedicated Import Vector/CSV, Batch GPS Enrichment & QGIS/API Access panel. */
export const DataConnectPanel: React.FC<DataConnectPanelProps> = React.memo(({ onOpenTab }) => {
  const {
    importedShapes,
    importedCsvPoints,
    activeDepthHorizon,
    selectedCoordinate,
    overlays,
    clearToolVertices,
    setImportedShapes,
    setImportedCsvPoints,
  } = useGlobalStore(
    useShallow((s) => ({
      importedShapes: s.importedShapes,
      importedCsvPoints: s.importedCsvPoints,
      activeDepthHorizon: s.activeDepthHorizon,
      selectedCoordinate: s.selectedCoordinate,
      overlays: s.overlays,
      clearToolVertices: s.clearToolVertices,
      setImportedShapes: s.setImportedShapes,
      setImportedCsvPoints: s.setImportedCsvPoints,
    }))
  )

  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const [pasteInput, setPasteInput] = useState('')
  const [statusMessage, setStatusMessage] = useState<string | null>(null)
  const [isEnriching, setIsEnriching] = useState(false)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)

  const topVisibleOverlay = overlays.find((l) => l.visible) || overlays[0]

  const syncShapesToMap = (shapes: GisShape[]) => {
    try {
      scientificRenderingEngine.setToolsGeoJson(JSON.parse(shapesToGeoJson(shapes)))
    } catch {
      // ignore invalid geojson serialization
    }
  }

  const handleParseText = (rawText: string) => {
    const text = rawText.trim()
    if (!text) return

    const parsedShapes = parseGisText(text)
    if (parsedShapes.length > 0) {
      setImportedCsvPoints([])
      clearToolVertices()
      setImportedShapes(parsedShapes)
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
      setImportedShapes(pointShapes)
      setImportedCsvPoints(csvRows.slice(0, 25))
      syncShapesToMap(pointShapes)
      const lons = csvRows.map((p) => p.longitude)
      const lats = csvRows.map((p) => p.latitude)
      scientificRenderingEngine.fitBounds([
        [Math.min(...lons), Math.min(...lats)],
        [Math.max(...lons), Math.max(...lats)],
      ])
      setStatusMessage(
        csvRows.length > 25
          ? `Plotted ${Math.min(csvRows.length, 100)} GPS points (first 25 ready for CSV enrichment)`
          : `Plotted ${csvRows.length} GPS CSV points on map`
      )
      return
    }

    setStatusMessage('Unrecognized format. Paste GeoJSON, KML, WKT, or CSV with lat,lon headers.')
  }

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => {
      const content = typeof reader.result === 'string' ? reader.result : ''
      setPasteInput(content.slice(0, 4000))
      handleParseText(content)
    }
    reader.readAsText(file)
    e.target.value = ''
  }

  const handleEnrichCsv = async () => {
    if (importedCsvPoints.length === 0) return
    setIsEnriching(true)
    try {
      const obsList = await Promise.all(
        importedCsvPoints.map((pt) =>
          soilApi.getSoilObservation({ latitude: pt.latitude, longitude: pt.longitude }).catch(() => null)
        )
      )
      const rows = importedCsvPoints.map((pt, idx) => {
        const s = extractObsHorizonSummary(obsList[idx], activeDepthHorizon)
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
      downloadTextFile(recordsToCsv(Object.keys(rows[0]), rows), 'hwsd_enriched_sites.csv', 'text/csv;charset=utf-8;')
      setStatusMessage(`Exported ${rows.length} enriched soil records`)
    } finally {
      setIsEnriching(false)
    }
  }

  const handleClearImported = () => {
    setImportedShapes([])
    setImportedCsvPoints([])
    setPasteInput('')
    setStatusMessage(null)
    scientificRenderingEngine.setToolsGeoJson({ type: 'FeatureCollection', features: [] })
  }

  const cfg = configService.get()
  const layerSlug = topVisibleOverlay?.id || 'hwsd_ph'
  const qgisTileUrl = `${cfg.tileBaseUrl}/world/${layerSlug}/{z}/{x}/{y}.mvt?horizon=${activeDepthHorizon}`
  const apiSampleUrl = `${cfg.apiBaseUrl}/soil?latitude=${(selectedCoordinate?.latitude ?? 28.6139).toFixed(4)}&longitude=${(selectedCoordinate?.longitude ?? 77.209).toFixed(4)}`

  const copyText = (key: string, value: string) => {
    void copyTextToClipboard(value).then((ok) => {
      if (!ok) return
      setCopiedKey(key)
      setTimeout(() => setCopiedKey(null), 1500)
    })
  }

  return (
    <div className="flex flex-col gap-3 select-none font-sans text-[12px]">
      {/* 1. Vector / GPS CSV Import */}
      <div className="p-2.5 rounded-xl border border-theme-border bg-theme-card flex flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <span className="text-[11px] font-extrabold uppercase tracking-wider text-theme-text">
            Import Vector / GPS CSV
          </span>
          <div className="flex items-center gap-1 shrink-0">
            {importedShapes.length > 0 && (
              <button
                type="button"
                onClick={handleClearImported}
                aria-label="Clear imported shapes"
                className="p-1 rounded bg-theme-btn-bg border border-theme-btn-border text-theme-text-muted hover:text-theme-text cursor-pointer"
                title="Clear imported shapes"
              >
                <Trash2 className="w-3 h-3" />
              </button>
            )}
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
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-theme-btn-bg border border-theme-btn-border text-[11px] font-bold text-theme-text hover:border-teal-500/40 cursor-pointer whitespace-nowrap"
            >
              <Upload className="w-3 h-3 shrink-0" />
              Upload
            </button>
          </div>
        </div>

        <textarea
          value={pasteInput}
          onChange={(e) => setPasteInput(e.target.value)}
          rows={4}
          aria-label="Paste GeoJSON, KML, WKT, or CSV coordinates"
          placeholder="Paste GeoJSON, KML, WKT POLYGON((...)), or CSV (lat,lon)..."
          className="w-full p-2 rounded-lg bg-theme-btn-bg border border-theme-border text-[11px] font-mono text-theme-text placeholder:text-theme-text-muted outline-none focus:border-teal-500 resize-y"
        />

        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => handleParseText(pasteInput)}
            disabled={!pasteInput.trim()}
            className="px-2.5 py-1 rounded-lg bg-stone-900 text-white dark:bg-teal-500/25 dark:text-teal-200 border border-stone-900 dark:border-teal-400/50 text-[11px] font-bold cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
          >
            Plot on Map
          </button>
          {importedCsvPoints.length > 0 && (
            <button
              type="button"
              disabled={isEnriching}
              onClick={() => void handleEnrichCsv()}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-theme-btn-bg border border-teal-600/40 text-[11px] font-bold text-teal-800 dark:text-teal-300 cursor-pointer"
            >
              {isEnriching ? <Loader2 className="w-3 h-3 animate-spin" /> : <Download className="w-3 h-3" />}
              Enrich &amp; Export CSV
            </button>
          )}
          {onOpenTab && importedShapes.some((s) => s.kind === 'polygon' || s.kind === 'line') && (
            <button
              type="button"
              onClick={() => onOpenTab('analyze')}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-teal-500/12 border border-teal-600/35 text-[11px] font-bold text-teal-800 dark:text-teal-300 hover:bg-teal-500/20 cursor-pointer"
            >
              <span>Analyze</span>
              <ArrowRight className="w-3 h-3" />
            </button>
          )}
        </div>

        {statusMessage && <div className="text-[11px] text-teal-800 dark:text-teal-300 font-medium">{statusMessage}</div>}
      </div>

      {/* 2. QGIS & API Access */}
      <div className="p-2.5 rounded-xl border border-theme-border bg-theme-card flex flex-col gap-2">
        <div className="flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wider text-theme-text border-b border-theme-border-sec pb-1.5">
          <Code2 className="w-3.5 h-3.5 text-teal-700 dark:text-teal-400" />
          <span>QGIS &amp; REST API Connect</span>
        </div>

        <div className="flex flex-col @[270px]:flex-row @[270px]:items-center justify-between gap-1.5 text-[11px]">
          <span className="text-theme-text-muted font-semibold leading-snug min-w-0">
            QGIS MVT ({topVisibleOverlay?.title || 'Soil pH'})
          </span>
          <button
            type="button"
            onClick={() => copyText('qgis', qgisTileUrl)}
            className="inline-flex items-center justify-center gap-1 px-2 py-0.5 rounded bg-theme-btn-bg border border-theme-btn-border text-[10.5px] font-bold cursor-pointer whitespace-nowrap shrink-0"
          >
            <Copy className="w-3 h-3 shrink-0" />
            {copiedKey === 'qgis' ? 'Copied' : 'Copy XYZ'}
          </button>
        </div>

        <div className="flex flex-col @[270px]:flex-row @[270px]:items-center justify-between gap-1.5 text-[11px]">
          <span className="text-theme-text-muted font-semibold leading-snug min-w-0">REST Point Query (curl)</span>
          <button
            type="button"
            onClick={() => copyText('curl', `curl -s "${apiSampleUrl}"`)}
            className="inline-flex items-center justify-center gap-1 px-2 py-0.5 rounded bg-theme-btn-bg border border-theme-btn-border text-[10.5px] font-bold cursor-pointer whitespace-nowrap shrink-0"
          >
            <Copy className="w-3 h-3 shrink-0" />
            {copiedKey === 'curl' ? 'Copied' : 'Copy curl'}
          </button>
        </div>
      </div>
    </div>
  )
})
DataConnectPanel.displayName = 'DataConnectPanel'
