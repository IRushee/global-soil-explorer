import React, { useMemo, useState } from 'react'
import { ArrowRight, MousePointerClick, Pentagon, Ruler, Square, Trash2, Undo2 } from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import { useGlobalStore } from '../store'
import { MapToolMode } from '../types'
import { scientificRenderingEngine } from '../map/renderingEngine'
import { copyTextToClipboard } from '../utils/formatters'
import { bearingDeg, polylineLengthKm, sphericalPolygonAreaSqM } from '../utils/gisMath'
import {
  buildActiveToolShapes,
  downloadTextFile,
  shapesToGeoJson,
  shapesToKml,
  shapeToWkt,
} from '../utils/gisFormats'

const DRAW_MODES: Array<{
  id: MapToolMode
  label: string
  hint: string
  Icon: React.ComponentType<{ className?: string }>
}> = [
  { id: 'inspect', label: 'Inspect', hint: 'Default click-to-inspect site profile', Icon: MousePointerClick },
  { id: 'measure-line', label: 'Distance', hint: 'Click 2+ vertices on map to measure distance', Icon: Ruler },
  { id: 'measure-area', label: 'Area', hint: 'Click 3+ vertices on map to measure area', Icon: Pentagon },
  { id: 'aoi-box', label: 'Box AOI', hint: 'Click 2 opposite corners to frame an area', Icon: Square },
]

interface MeasureDrawPanelProps {
  onOpenTab?: (tab: 'analyze') => void
}

/** Dedicated Spatial Measurement & Drawing Panel (Distance, Bearing, Area, Box AOI, Vector Export). */
export const MeasureDrawPanel: React.FC<MeasureDrawPanelProps> = React.memo(({ onOpenTab }) => {
  const { mapToolMode, toolVertices, importedShapes, setMapToolMode, setToolVertices, clearToolVertices, setImportedShapes } =
    useGlobalStore(
      useShallow((s) => ({
        mapToolMode: s.mapToolMode,
        toolVertices: s.toolVertices,
        importedShapes: s.importedShapes,
        setMapToolMode: s.setMapToolMode,
        setToolVertices: s.setToolVertices,
        clearToolVertices: s.clearToolVertices,
        setImportedShapes: s.setImportedShapes,
      }))
    )

  const activeShapes = useMemo(
    () => buildActiveToolShapes(mapToolMode, toolVertices, importedShapes),
    [mapToolMode, toolVertices, importedShapes]
  )

  const distanceKm = useMemo(() => {
    const line = activeShapes.find((s) => s.kind === 'line')
    return line ? polylineLengthKm(line.coordinates) : 0
  }, [activeShapes])

  const lastBearing = useMemo(() => {
    const line = activeShapes.find((s) => s.kind === 'line')
    if (!line || line.coordinates.length < 2) return null
    const pts = line.coordinates
    return bearingDeg(pts[pts.length - 2], pts[pts.length - 1])
  }, [activeShapes])

  const areaSqM = useMemo(() => {
    const poly = activeShapes.find((s) => s.kind === 'polygon')
    return poly ? sphericalPolygonAreaSqM(poly.coordinates) : 0
  }, [activeShapes])

  const handleSelectMode = (mode: MapToolMode) => {
    setMapToolMode(mode)
    clearToolVertices()
    if (mode === 'inspect' && importedShapes.length === 0) {
      scientificRenderingEngine.setToolsGeoJson({ type: 'FeatureCollection', features: [] })
    }
  }

  const handleClear = () => {
    clearToolVertices()
    setImportedShapes([])
    scientificRenderingEngine.setToolsGeoJson({ type: 'FeatureCollection', features: [] })
  }

  const [wktStatus, setWktStatus] = useState<'idle' | 'copied' | 'failed'>('idle')

  const handleExport = (fmt: 'geojson' | 'kml' | 'wkt') => {
    if (activeShapes.length === 0) return
    if (fmt === 'geojson') {
      downloadTextFile(shapesToGeoJson(activeShapes), 'gse_geometry.geojson', 'application/geo+json;charset=utf-8;')
    } else if (fmt === 'kml') {
      downloadTextFile(shapesToKml(activeShapes), 'gse_geometry.kml', 'application/vnd.google-earth.kml+xml;charset=utf-8;')
    } else {
      void copyTextToClipboard(activeShapes.map(shapeToWkt).join('\n')).then((ok) => {
        setWktStatus(ok ? 'copied' : 'failed')
        setTimeout(() => setWktStatus('idle'), 1500)
      })
    }
  }

  return (
    <div className="flex flex-col gap-3 select-none font-sans text-[12px]">
      <div className="p-2.5 rounded-xl border border-theme-border bg-theme-card flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-extrabold uppercase tracking-wider text-theme-text">
            Draw &amp; Measure
          </span>
          {(toolVertices.length > 0 || importedShapes.length > 0) && (
            <div className="flex items-center gap-1">
              {toolVertices.length > 0 && (
                <button
                  type="button"
                  onClick={() => setToolVertices(toolVertices.slice(0, -1))}
                  aria-label="Undo last vertex"
                  className="p-1 rounded bg-theme-btn-bg border border-theme-btn-border text-theme-text-muted hover:text-theme-text cursor-pointer"
                  title="Undo last point"
                >
                  <Undo2 className="w-3 h-3" />
                </button>
              )}
              <button
                type="button"
                onClick={handleClear}
                aria-label="Clear map geometry"
                className="p-1 rounded bg-theme-btn-bg border border-theme-btn-border text-theme-text-muted hover:text-theme-text cursor-pointer"
                title="Clear drawing"
              >
                <Trash2 className="w-3 h-3" />
              </button>
            </div>
          )}
        </div>

        <div role="radiogroup" aria-label="Spatial Draw Mode" className="grid grid-cols-1 @[230px]:grid-cols-2 gap-1.5">
          {DRAW_MODES.map((m) => {
            const Icon = m.Icon
            const active = mapToolMode === m.id
            return (
              <button
                key={m.id}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => handleSelectMode(m.id)}
                className={`flex items-center gap-1.5 py-1.5 px-2.5 rounded-lg border text-[11.5px] font-bold cursor-pointer transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-stone-900 text-white border-stone-900 dark:bg-teal-500/25 dark:border-teal-400 dark:text-teal-200'
                    : 'bg-theme-btn-bg border-theme-btn-border text-theme-text-muted hover:text-theme-text'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span>{m.label}</span>
              </button>
            )
          })}
        </div>

        <p className="text-[11px] text-theme-text-muted leading-snug">
          {DRAW_MODES.find((b) => b.id === mapToolMode)?.hint || 'Click vertices on the map canvas.'}
        </p>
      </div>

      {/* Live Measurements Card */}
      {(distanceKm > 0 || areaSqM > 0) && (
        <div className="p-2.5 rounded-xl border border-theme-border bg-theme-card flex flex-col gap-2">
          <span className="text-[11px] font-extrabold uppercase tracking-wider text-theme-text border-b border-theme-border-sec pb-1">
            Geodesic Readout
          </span>
          {distanceKm > 0 && (
            <div className="flex flex-col gap-1 font-mono text-[11.5px]">
              <div className="flex justify-between">
                <span className="font-sans text-theme-text-muted font-semibold">Length:</span>
                <span className="font-bold text-theme-text">
                  {distanceKm < 1 ? `${Math.round(distanceKm * 1000)} m` : `${distanceKm.toFixed(2)} km`}
                </span>
              </div>
              {lastBearing !== null && (
                <div className="flex justify-between">
                  <span className="font-sans text-theme-text-muted font-semibold">Azimuth Bearing:</span>
                  <span className="font-bold text-theme-text">{Math.round(lastBearing)}°</span>
                </div>
              )}
            </div>
          )}
          {areaSqM > 0 && (
            <div className="flex flex-col gap-1 font-mono text-[11.5px]">
              <div className="flex justify-between gap-2">
                <span className="font-sans text-theme-text-muted font-semibold">Hectares:</span>
                <span className="font-bold text-theme-text whitespace-nowrap">{(areaSqM / 10000).toFixed(1)} ha</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="font-sans text-theme-text-muted font-semibold">Area (km²):</span>
                <span className="font-bold text-theme-text whitespace-nowrap">{(areaSqM / 1e6).toFixed(2)} km²</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="font-sans text-theme-text-muted font-semibold">Acres:</span>
                <span className="font-bold text-theme-text whitespace-nowrap">{(areaSqM / 4046.856).toFixed(1)} ac</span>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Export Drawn Geometry */}
      {activeShapes.length > 0 && (
        <div className="p-2.5 rounded-xl border border-theme-border bg-theme-card flex flex-col gap-2">
          <span className="text-[11px] font-extrabold uppercase tracking-wider text-theme-text">
            Export Geometry
          </span>
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => handleExport('geojson')}
              className="px-2.5 py-1 rounded-lg bg-theme-btn-bg border border-theme-btn-border text-[11px] font-bold text-theme-text hover:border-teal-500/40 cursor-pointer"
            >
              GeoJSON
            </button>
            <button
              type="button"
              onClick={() => handleExport('kml')}
              className="px-2.5 py-1 rounded-lg bg-theme-btn-bg border border-theme-btn-border text-[11px] font-bold text-theme-text hover:border-teal-500/40 cursor-pointer"
            >
              KML
            </button>
            <button
              type="button"
              onClick={() => handleExport('wkt')}
              className="px-2.5 py-1 rounded-lg bg-theme-btn-bg border border-theme-btn-border text-[11px] font-bold text-theme-text hover:border-teal-500/40 cursor-pointer"
            >
              {wktStatus === 'copied' ? 'Copied WKT!' : wktStatus === 'failed' ? 'Clipboard Blocked' : 'Copy WKT'}
            </button>
          </div>
          {onOpenTab && activeShapes.some((s) => s.kind === 'polygon' || s.kind === 'line') && (
            <button
              type="button"
              onClick={() => onOpenTab('analyze')}
              className="mt-0.5 inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-teal-500/12 border border-teal-600/35 text-[11px] font-bold text-teal-800 dark:text-teal-300 hover:bg-teal-500/20 transition-colors cursor-pointer"
            >
              <span>Sample Soils in Soil Analysis</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}
    </div>
  )
})
MeasureDrawPanel.displayName = 'MeasureDrawPanel'
