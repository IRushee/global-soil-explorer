import React, { useCallback, useEffect, useState } from 'react'
import { BarChart3, Loader2 } from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import { apiClient } from '../api/client'
import { useGlobalStore } from '../store'

const STUDY_AREA_OPTIONS = [
  { id: 'world', label: 'Global HWSD Grid' },
  { id: 'india', label: 'India Regional Grid' },
  { id: 'europe', label: 'Central Europe Region' },
] as const

const SOIL_PROPERTY_OPTIONS = [
  { id: 'ph', label: 'Soil pH (H₂O)', unit: 'pH' },
  { id: 'organic_carbon', label: 'Organic Carbon', unit: '%' },
  { id: 'sand', label: 'Sand Fraction', unit: '%' },
  { id: 'silt', label: 'Silt Fraction', unit: '%' },
  { id: 'clay', label: 'Clay Fraction', unit: '%' },
  { id: 'cec_soil', label: 'CEC Soil', unit: 'cmol/kg' },
  { id: 'base_saturation', label: 'Base Saturation', unit: '%' },
  { id: 'bulk_density', label: 'Bulk Density', unit: 'g/cm³' },
  { id: 'available_water_capacity', label: 'Available Water Capacity', unit: 'mm' },
] as const

const HORIZON_OPTIONS = ['D1', 'D2', 'D3', 'D4', 'D5', 'D6', 'D7'] as const

interface ZonalStatsResult {
  study_area_id: string
  property_name: string
  depth_layer: string
  count: number
  mean: number | null
  min: number | null
  max: number | null
  std_dev: number | null
  dominant_soil_class: string | null
}

/**
 * Computes and displays regional zonal soil statistics via POST /study-area/zonal-statistics.
 */
export const ZonalStatsCard: React.FC = React.memo(() => {
  const { activeStudyAreaId, activeDepthHorizon } = useGlobalStore(
    useShallow((s) => ({
      activeStudyAreaId: s.activeStudyArea.id,
      activeDepthHorizon: s.activeDepthHorizon,
    }))
  )

  const [studyAreaId, setStudyAreaId] = useState<string>(() =>
    STUDY_AREA_OPTIONS.some((a) => a.id === activeStudyAreaId) ? activeStudyAreaId : 'world'
  )
  const [propertyName, setPropertyName] = useState<string>('ph')
  const [horizon, setHorizon] = useState<string>(() => activeDepthHorizon || 'D1')
  const [isLoading, setIsLoading] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [result, setResult] = useState<ZonalStatsResult | null>(null)

  useEffect(() => {
    if (STUDY_AREA_OPTIONS.some((a) => a.id === activeStudyAreaId)) {
      setStudyAreaId(activeStudyAreaId)
    }
  }, [activeStudyAreaId])

  useEffect(() => {
    if (activeDepthHorizon) {
      setHorizon(activeDepthHorizon)
    }
  }, [activeDepthHorizon])

  const selectedPropMeta =
    SOIL_PROPERTY_OPTIONS.find((p) => p.id === propertyName) ?? SOIL_PROPERTY_OPTIONS[0]

  const handleCompute = useCallback(async () => {
    setIsLoading(true)
    setErrorMsg(null)
    try {
      const response = await apiClient.post<{ data: ZonalStatsResult }>(
        '/study-area/zonal-statistics',
        {
          study_area_id: studyAreaId,
          property_name: propertyName,
          depth_layer: horizon,
        }
      )
      setResult(response.data?.data ?? null)
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to compute regional zonal statistics.')
    } finally {
      setIsLoading(false)
    }
  }, [studyAreaId, propertyName, horizon])

  const formatStat = (val: number | null | undefined) => {
    if (val === null || val === undefined || Number.isNaN(val)) return '—'
    return Number(val).toFixed(2)
  }

  return (
    <div className="flex flex-col gap-3 p-3.5 rounded-xl border border-theme-border bg-theme-card shadow-premium text-[13px] font-sans">
      <div className="flex items-center justify-between border-b border-theme-border/40 pb-1.5">
        <div className="flex items-center gap-1.5">
          <BarChart3 className="w-4 h-4 text-teal-700 dark:text-teal-400 shrink-0" />
          <span className="font-bold text-theme-text uppercase tracking-wider text-[12px]">
            Regional Zonal Statistics
          </span>
        </div>
        <span className="text-[10px] font-mono text-theme-text-muted">HWSD v2.0</span>
      </div>

      <div className="grid grid-cols-1 gap-2">
        <div className="flex flex-col gap-1">
          <label htmlFor="zonal-study-area" className="text-[11px] font-semibold text-theme-text-muted">
            Zone / Study Area
          </label>
          <select
            id="zonal-study-area"
            value={studyAreaId}
            onChange={(e) => setStudyAreaId(e.target.value)}
            className="w-full bg-theme-btn-bg border border-theme-btn-border px-2 py-1.5 rounded-lg text-theme-text text-[12px] outline-none cursor-pointer"
          >
            {STUDY_AREA_OPTIONS.map((area) => (
              <option key={area.id} value={area.id} className="bg-theme-bg text-theme-text">
                {area.label}
              </option>
            ))}
          </select>
        </div>

        <div className="grid grid-cols-3 gap-2">
          <div className="col-span-2 flex flex-col gap-1">
            <label htmlFor="zonal-property" className="text-[11px] font-semibold text-theme-text-muted">
              Soil Property
            </label>
            <select
              id="zonal-property"
              value={propertyName}
              onChange={(e) => setPropertyName(e.target.value)}
              className="w-full bg-theme-btn-bg border border-theme-btn-border px-2 py-1.5 rounded-lg text-theme-text text-[12px] outline-none cursor-pointer"
            >
              {SOIL_PROPERTY_OPTIONS.map((prop) => (
                <option key={prop.id} value={prop.id} className="bg-theme-bg text-theme-text">
                  {prop.label}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="zonal-horizon" className="text-[11px] font-semibold text-theme-text-muted">
              Horizon
            </label>
            <select
              id="zonal-horizon"
              value={horizon}
              onChange={(e) => setHorizon(e.target.value)}
              className="w-full bg-theme-btn-bg border border-theme-btn-border px-2 py-1.5 rounded-lg text-theme-text text-[12px] font-mono outline-none cursor-pointer"
            >
              {HORIZON_OPTIONS.map((h) => (
                <option key={h} value={h} className="bg-theme-bg text-theme-text">
                  {h}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      <button
        type="button"
        onClick={handleCompute}
        disabled={isLoading}
        className="w-full py-1.5 px-3 rounded-lg bg-stone-900 text-white hover:bg-stone-800 dark:bg-teal-500/20 dark:text-teal-200 dark:border dark:border-teal-500/40 dark:hover:bg-teal-500/30 font-semibold text-[12px] transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed flex items-center justify-center gap-2"
      >
        {isLoading ? (
          <>
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
            <span>Computing Statistics...</span>
          </>
        ) : (
          <span>Compute Zonal Summary</span>
        )}
      </button>

      {errorMsg && (
        <div
          role="alert"
          className="p-2.5 rounded-lg bg-red-500/10 border border-red-500/40 text-red-800 dark:bg-red-950/30 dark:border-red-800/60 dark:text-red-300 text-[12px] leading-snug"
        >
          {errorMsg}
        </div>
      )}

      {result && !errorMsg && (
        <div className="flex flex-col gap-2 pt-2 border-t border-theme-border-sec animate-fade-in">
          <div className="flex items-center justify-between text-[11px] text-theme-text-muted">
            <span className="font-semibold uppercase tracking-wide">
              {selectedPropMeta.label} ({result.depth_layer})
            </span>
            <span className="font-mono font-bold text-theme-text">
              n = {result.count.toLocaleString()}
            </span>
          </div>

          {result.count === 0 ? (
            <p className="text-[12px] italic text-theme-text-muted">
              No valid soil grid samples found for this region and horizon.
            </p>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-1.5">
                <div className="p-2 rounded-lg bg-theme-btn-bg/50 border border-theme-border-sec">
                  <div className="text-[10px] font-bold uppercase text-theme-text-muted">Mean</div>
                  <div className="text-[13px] font-mono font-extrabold text-theme-text">
                    {formatStat(result.mean)}{' '}
                    <span className="text-[10px] font-normal text-theme-text-muted">{selectedPropMeta.unit}</span>
                  </div>
                </div>
                <div className="p-2 rounded-lg bg-theme-btn-bg/50 border border-theme-border-sec">
                  <div className="text-[10px] font-bold uppercase text-theme-text-muted">Std Dev</div>
                  <div className="text-[13px] font-mono font-extrabold text-theme-text">
                    {formatStat(result.std_dev)}{' '}
                    <span className="text-[10px] font-normal text-theme-text-muted">{selectedPropMeta.unit}</span>
                  </div>
                </div>
                <div className="p-2 rounded-lg bg-theme-btn-bg/50 border border-theme-border-sec">
                  <div className="text-[10px] font-bold uppercase text-theme-text-muted">Min</div>
                  <div className="text-[13px] font-mono font-bold text-theme-text">
                    {formatStat(result.min)}
                  </div>
                </div>
                <div className="p-2 rounded-lg bg-theme-btn-bg/50 border border-theme-border-sec">
                  <div className="text-[10px] font-bold uppercase text-theme-text-muted">Max</div>
                  <div className="text-[13px] font-mono font-bold text-theme-text">
                    {formatStat(result.max)}
                  </div>
                </div>
              </div>

              {result.dominant_soil_class && (
                <div className="p-2 rounded-lg bg-theme-btn-bg/40 border border-theme-border-sec flex items-center justify-between gap-2 text-[11px]">
                  <span className="text-theme-text-muted font-semibold shrink-0">Dominant WRB:</span>
                  <span className="font-bold text-theme-text truncate text-right" title={result.dominant_soil_class}>
                    {result.dominant_soil_class}
                  </span>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  )
})

ZonalStatsCard.displayName = 'ZonalStatsCard'
