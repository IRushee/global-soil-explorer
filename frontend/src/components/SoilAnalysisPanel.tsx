import React, { useMemo, useState } from 'react'
import { Download, GitCommitHorizontal, Grid3x3, Loader2, Square, Upload } from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import { useGlobalStore } from '../store'
import { apiClient, soilApi } from '../api/client'
import { sampleLinePoints, samplePolygonGrid } from '../utils/gisMath'
import { buildActiveToolShapes, downloadTextFile, recordsToCsv } from '../utils/gisFormats'
import { extractObsHorizonSummary } from '../utils/soilIndices'
import { ZonalStatsCard } from './ZonalStatsCard'

interface TransectRow {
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

interface SoilAnalysisPanelProps {
  onOpenTab?: (tab: 'measure' | 'import') => void
}

/** Dedicated Soil Analysis Panel: Soil Transect A->B, Custom AOI Sampler, and Regional Zonal Statistics. */
export const SoilAnalysisPanel: React.FC<SoilAnalysisPanelProps> = React.memo(({ onOpenTab }) => {
  const { mapToolMode, toolVertices, importedShapes, activeDepthHorizon, setMapToolMode, clearToolVertices } =
    useGlobalStore(
      useShallow((s) => ({
        mapToolMode: s.mapToolMode,
        toolVertices: s.toolVertices,
        importedShapes: s.importedShapes,
        activeDepthHorizon: s.activeDepthHorizon,
        setMapToolMode: s.setMapToolMode,
        clearToolVertices: s.clearToolVertices,
      }))
    )

  const [isSampling, setIsSampling] = useState(false)
  const [transectRows, setTransectRows] = useState<TransectRow[]>([])
  const [transectMetric, setTransectMetric] = useState<'ph' | 'oc' | 'clay'>('ph')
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

  const activeShapes = useMemo(
    () => buildActiveToolShapes(mapToolMode, toolVertices, importedShapes),
    [mapToolMode, toolVertices, importedShapes]
  )
  const activeLine = useMemo(() => activeShapes.find((s) => s.kind === 'line'), [activeShapes])
  const activePoly = useMemo(() => activeShapes.find((s) => s.kind === 'polygon'), [activeShapes])

  const fetchUniqueGridObservations = async <T extends { latitude: number; longitude: number }>(pts: T[]) => {
    const uniqueByKey = new Map<string, Promise<Awaited<ReturnType<typeof soilApi.getSoilObservation>>>>()
    return Promise.all(
      pts.map((pt) => {
        const key = `${pt.latitude.toFixed(4)},${pt.longitude.toFixed(4)}`
        let pending = uniqueByKey.get(key)
        if (!pending) {
          pending = soilApi.getSoilObservation({ latitude: pt.latitude, longitude: pt.longitude }).catch(() => null)
          uniqueByKey.set(key, pending)
        }
        return pending
      })
    )
  }

  const handleRunTransect = async () => {
    if (!activeLine || activeLine.coordinates.length < 2) return
    setIsSampling(true)
    try {
      const stations = sampleLinePoints(activeLine.coordinates, 8)
      const obsList = await fetchUniqueGridObservations(stations)
      setTransectRows(
        stations.map((st, idx) => {
          const s = extractObsHorizonSummary(obsList[idx], activeDepthHorizon)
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
      )
    } finally {
      setIsSampling(false)
    }
  }

  const handleRunAoi = async () => {
    if (!activePoly || activePoly.coordinates.length < 3) return
    setIsSampling(true)
    try {
      const polyVertices = activePoly.coordinates.map(
        (c) => [c.latitude, c.longitude] as [number, number]
      )
      // Prefer authoritative backend PolygonStudyArea (.bilz + SQL zonal stats)
      try {
        const [phRes, ocRes, clayRes] = await Promise.all(
          (['ph', 'organic_carbon', 'clay'] as const).map((prop) =>
            apiClient.post<{
              data: {
                count: number
                mean: number | null
                min: number | null
                max: number | null
                std_dev: number | null
                dominant_soil_class: string | null
              }
            }>('/study-area/zonal-statistics', {
              polygon_coordinates: polyVertices,
              property_name: prop,
              depth_layer: activeDepthHorizon,
            })
          )
        )
        const ph = phRes.data?.data
        const oc = ocRes.data?.data
        const clay = clayRes.data?.data
        const maxCount = Math.max(ph?.count ?? 0, oc?.count ?? 0, clay?.count ?? 0)
        if (maxCount > 0 || ph?.dominant_soil_class) {
          setAoiSummary({
            sampled: maxCount,
            validSoil: maxCount,
            meanPh: ph?.mean !== null && ph?.mean !== undefined ? Number(ph.mean.toFixed(2)) : null,
            meanOc: oc?.mean !== null && oc?.mean !== undefined ? Number(oc.mean.toFixed(2)) : null,
            meanClay:
              clay?.mean !== null && clay?.mean !== undefined ? Number(clay.mean.toFixed(2)) : null,
            meanSoc30: null,
            dominantWrb: ph?.dominant_soil_class || 'NoData / Water',
            csvRows: [
              {
                horizon: activeDepthHorizon,
                polygon_vertices: polyVertices.length,
                observations: maxCount,
                mean_ph: ph?.mean ?? '',
                mean_organic_carbon_pct: oc?.mean ?? '',
                mean_clay_pct: clay?.mean ?? '',
                dominant_wrb: ph?.dominant_soil_class ?? '',
              },
            ],
          })
          return
        }
      } catch {
        // Fallback cleanly to client grid sampling when offline or mocked
      }

      const pts = samplePolygonGrid(activePoly.coordinates, 12)
      const obsList = await fetchUniqueGridObservations(pts)
      const summaries = pts.map((pt, idx) => ({ pt, ...extractObsHorizonSummary(obsList[idx], activeDepthHorizon) }))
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
      setIsSampling(false)
    }
  }

  const transectChartPts = useMemo(() => {
    if (transectRows.length < 2) return null
    const nums = transectRows
      .map((r) => r[transectMetric])
      .filter((v): v is number => v !== null && Number.isFinite(v))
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
        return {
          x: 12 + (r.distanceKm / maxDist) * 216,
          y: val === null ? null : 58 - ((val - min) / span) * 44,
          station: r.station,
        }
      }),
    }
  }, [transectRows, transectMetric])

  return (
    <div className="flex flex-col gap-3 select-none font-sans text-[12px]">
      {/* 1. Soil Transect Profiler */}
      <div className="p-2.5 rounded-xl border border-theme-border bg-theme-card flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2 border-b border-theme-border-sec pb-1.5">
          <span className="flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wider text-theme-text">
            <GitCommitHorizontal className="w-3.5 h-3.5 text-teal-700 dark:text-teal-400" />
            <span>Soil Transect ({activeDepthHorizon})</span>
          </span>
          {transectRows.length > 0 && (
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
          )}
        </div>

        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            onClick={() => {
              setMapToolMode('transect')
              clearToolVertices()
            }}
            className={`px-2.5 py-1 rounded-lg border text-[11px] font-bold cursor-pointer ${
              mapToolMode === 'transect'
                ? 'bg-stone-900 text-white border-stone-900 dark:bg-teal-500/25 dark:border-teal-400 dark:text-teal-200'
                : 'bg-theme-btn-bg border-theme-btn-border text-theme-text'
            }`}
          >
            {mapToolMode === 'transect' ? 'Drawing A→B...' : 'Draw Transect Line'}
          </button>
          {activeLine && (
            <button
              type="button"
              disabled={isSampling}
              onClick={() => void handleRunTransect()}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-stone-900 text-white dark:bg-teal-500/25 dark:text-teal-200 text-[11px] font-bold cursor-pointer disabled:opacity-50"
            >
              {isSampling && <Loader2 className="w-3 h-3 animate-spin" />}
              Sample Transect (8 pts)
            </button>
          )}
        </div>

        {transectRows.length > 0 && (
          <>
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
            {transectChartPts && (
              <svg viewBox="0 0 240 72" className="w-full h-20 bg-theme-bg/50 rounded-lg border border-theme-border-sec">
                <polyline
                  fill="none"
                  stroke="#0d9488"
                  strokeWidth="2"
                  points={transectChartPts.coords
                    .filter((c): c is { x: number; y: number; station: number } => c.y !== null)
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
            )}
          </>
        )}
      </div>

      {/* 2. Custom AOI Grid Sampler */}
      <div className="p-2.5 rounded-xl border border-theme-border bg-theme-card flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2 border-b border-theme-border-sec pb-1.5">
          <span className="flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wider text-theme-text">
            <Grid3x3 className="w-3.5 h-3.5 text-teal-700 dark:text-teal-400" />
            <span>Custom AOI Soil Sampler</span>
          </span>
          {aoiSummary && (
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
          )}
        </div>

        {activePoly ? (
          <button
            type="button"
            disabled={isSampling}
            onClick={() => void handleRunAoi()}
            className="w-full py-1.5 px-3 rounded-lg bg-stone-900 text-white dark:bg-teal-500/20 dark:text-teal-200 dark:border dark:border-teal-500/40 font-semibold text-[11.5px] cursor-pointer disabled:opacity-50"
          >
            {isSampling ? 'Sampling AOI...' : `Analyze Active Polygon (${activeDepthHorizon})`}
          </button>
        ) : (
          <div className="grid grid-cols-1 @[240px]:grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() => {
                setMapToolMode('aoi-box')
                clearToolVertices()
                onOpenTab?.('measure')
              }}
              className="inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-lg bg-theme-btn-bg border border-theme-btn-border text-[11px] font-bold text-theme-text hover:border-teal-500/40 cursor-pointer whitespace-nowrap"
            >
              <Square className="w-3 h-3 shrink-0" />
              <span>Draw Box AOI</span>
            </button>
            {onOpenTab && (
              <button
                type="button"
                onClick={() => onOpenTab('import')}
                className="inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-lg bg-theme-btn-bg border border-theme-btn-border text-[11px] font-bold text-theme-text hover:border-teal-500/40 cursor-pointer whitespace-nowrap"
              >
                <Upload className="w-3 h-3 shrink-0" />
                <span>Import Shape</span>
              </button>
            )}
          </div>
        )}

        {aoiSummary && (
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
            <div className="p-1.5 rounded bg-theme-btn-bg/50 border border-theme-border-sec col-span-2 flex justify-between">
              <span className="font-sans text-theme-text-muted">SOC (0–30 cm):</span>
              <span className="font-bold text-theme-text">
                {aoiSummary.meanSoc30 !== null ? `${aoiSummary.meanSoc30} t C/ha` : '—'}
              </span>
            </div>
            <div className="col-span-2 text-[11px] font-sans text-theme-text-muted leading-snug" title={aoiSummary.dominantWrb}>
              Dominant ({aoiSummary.validSoil}/{aoiSummary.sampled}):{' '}
              <strong className="text-theme-text">{aoiSummary.dominantWrb}</strong>
            </div>
          </div>
        )}
      </div>

      {/* 3. Regional Zonal Statistics (moved cleanly from Explorer) */}
      <ZonalStatsCard />
    </div>
  )
})
SoilAnalysisPanel.displayName = 'SoilAnalysisPanel'
