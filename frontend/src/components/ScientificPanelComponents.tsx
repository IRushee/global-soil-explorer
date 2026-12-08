import React, { useEffect, useId, useMemo, useState } from 'react'
import { SoilObservation, Coordinate, SoilProfile, SoilLayer, SoilProperty } from '../types'
import { ChevronDown, ChevronRight, ArrowLeftRight, Pin, PinOff, Triangle } from 'lucide-react'
import { useGlobalStore } from '../store'
import { formatCoordinatePair, formatDepthInterval } from '../utils/formatters'
import { reverseGeocodeLocation, ReversePlaceInfo } from '../services/search'
import {
  computeProfileAnalytics,
  computeWeightedIntervalSummary,
} from '../utils/soilIndices'
import {
  matchUsdaPolygonId,
  projectTexturePoint,
  USDA_TEXTURE_ZONES,
  zonePolygonPoints,
} from '../utils/textureTriangle'

// Reusable Collapsible Section Wrapper
interface CollapsibleSectionProps {
  title: string
  sessionKey: string
  defaultCollapsed?: boolean
  children: React.ReactNode
}

/** Accessible collapsible flat section band persisting collapse state in sessionStorage. */
export const CollapsibleSection: React.FC<CollapsibleSectionProps> = React.memo(({
  title,
  sessionKey,
  defaultCollapsed = false,
  children
}) => {
  const contentId = useId()
  const [collapsed, setCollapsed] = useState(() => {
    const saved = sessionStorage.getItem(sessionKey)
    return saved !== null ? saved === 'true' : defaultCollapsed
  })

  const toggleCollapse = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation()
    setCollapsed((prev) => {
      const next = !prev
      sessionStorage.setItem(sessionKey, String(next))
      return next
    })
  }

  return (
    <div
      className={`border-b border-theme-border-sec last:border-b-0 px-3.5 transition-colors duration-200 flex flex-col ${
        collapsed ? 'py-2.5 gap-0' : 'py-3 gap-2'
      }`}
    >
      <h2 className="m-0">
        <button
          type="button"
          onClick={toggleCollapse}
          aria-expanded={!collapsed}
          aria-controls={contentId}
          className="w-full flex items-center justify-between cursor-pointer select-none group py-0.5 text-left rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
        >
          <span className="text-[12px] font-black text-theme-text-muted uppercase tracking-wider block group-hover:text-theme-text transition-colors">
            {title}
          </span>
          <span
            aria-hidden="true"
            className="p-0.5 rounded text-theme-text-muted group-hover:text-theme-text transition-colors flex items-center justify-center shrink-0"
          >
            {collapsed ? (
              <ChevronRight className="w-4 h-4 stroke-[2] text-stone-900 dark:text-slate-200 transition-transform" />
            ) : (
              <ChevronDown className="w-4 h-4 stroke-[2] text-stone-900 dark:text-slate-200 transition-transform" />
            )}
          </span>
        </button>
      </h2>

      <div
        id={contentId}
        aria-hidden={collapsed}
        className={`grid transition-[grid-template-rows,opacity] duration-250 ease-out ${
          collapsed ? 'grid-rows-[0fr] opacity-0 pointer-events-none' : 'grid-rows-[1fr] opacity-100'
        }`}
      >
        <div className="overflow-hidden">{children}</div>
      </div>
    </div>
  )
})
CollapsibleSection.displayName = 'CollapsibleSection'

const KOPPEN_LABELS: Record<string, string> = {
  A: 'Tropical',
  B: 'Arid',
  C: 'Temperate',
  D: 'Cold',
  E: 'Polar',
}

function formatKoppenDisplay(raw?: string | null): string | null {
  if (!raw) return null
  const trimmed = raw.trim()
  const label = KOPPEN_LABELS[trimmed.toUpperCase()]
  return label ? `${trimmed.toUpperCase()} — ${label}` : trimmed
}

function formatTerminalDepth(cm: number, units: 'cm' | 'in'): string {
  return units === 'in' ? `${(cm / 2.54).toFixed(1)} in` : `${cm} cm`
}

function MetaRow({ label, value, mono = false }: { label: string; value?: string | number | null; mono?: boolean }) {
  if (value === null || value === undefined || value === '') return null
  return (
    <div className="flex justify-between items-center gap-3 py-0.5 text-[12.5px]">
      <span className="text-theme-text-muted text-[11.5px] uppercase font-bold tracking-wider shrink-0">{label}</span>
      <span className={`${mono ? 'font-mono' : 'font-semibold'} text-theme-text text-right`}>{value}</span>
    </div>
  )
}

function formatComponentShare(share?: number | null): number | null {
  if (share === null || share === undefined) return null
  return share <= 1 ? Math.round(share * 100) : Math.round(share)
}

// 1. ObservationSummary (unified Site Overview + Mapping Unit Components)
interface ObservationSummaryProps {
  observation: SoilObservation
  selectedCoordinate: Coordinate
  datasetId: string
  profiles?: SoilProfile[]
  activeProfileIndex?: number
  onProfileChange?: (index: number) => void
}

/** Displays coordinates, resolved place/country, Köppen climate, SMU reference, and unit switcher. */
export const ObservationSummary: React.FC<ObservationSummaryProps> = React.memo(({
  observation,
  selectedCoordinate,
  datasetId: _datasetId,
  profiles,
  activeProfileIndex = 0,
  onProfileChange,
}) => {
  const coordFormat = useGlobalStore((s) => s.coordFormat)
  const [placeInfo, setPlaceInfo] = useState<ReversePlaceInfo | null>(null)
  const { latText, lonText } = useMemo(
    () => formatCoordinatePair(selectedCoordinate.latitude, selectedCoordinate.longitude, coordFormat, 5),
    [selectedCoordinate.latitude, selectedCoordinate.longitude, coordFormat]
  )

  useEffect(() => {
    const controller = new AbortController()
    setPlaceInfo(null)
    void reverseGeocodeLocation(
      selectedCoordinate.latitude,
      selectedCoordinate.longitude,
      controller.signal
    ).then((info) => {
      if (!controller.signal.aborted && info) {
        setPlaceInfo(info)
      }
    })
    return () => controller.abort()
  }, [selectedCoordinate.latitude, selectedCoordinate.longitude])

  const unitProfiles = profiles ?? observation.profiles ?? []
  const metadata = observation.metadata
  const koppenDisplay = formatKoppenDisplay(observation.environmental_context?.koppen_climate)
  const analytics = useMemo(
    () => computeProfileAnalytics(unitProfiles[activeProfileIndex] ?? unitProfiles[0]),
    [unitProfiles, activeProfileIndex]
  )

  const uniqueRefs = useMemo(() => {
    const refs = metadata?.reference_identifiers || []
    const seen = new Set<string>()
    return refs.filter(([k, val]) => {
      const normalized = `${k === 'HWSD2_SMU_ID' ? 'SMU_ID' : k}:${val}`
      if (seen.has(normalized)) return false
      seen.add(normalized)
      return true
    })
  }, [metadata?.reference_identifiers])

  return (
    <CollapsibleSection title="Site Overview & Soil Units" sessionKey="gse_collapse_obs">
      <div className="flex flex-col gap-3 mt-1">
        {/* Calm Typographic Location & Metadata Summary */}
        <div className="flex flex-col gap-1">
          <div className="flex items-baseline justify-between gap-2">
            <div className="flex items-baseline gap-1.5 min-w-0 flex-wrap">
              <span className="text-[14px] font-bold text-theme-text leading-snug">
                {placeInfo?.place || placeInfo?.region || `${latText}, ${lonText}`}
              </span>
              {placeInfo?.country && (
                <span className="text-[12px] font-medium text-theme-text-muted shrink-0">
                  {placeInfo.country}
                </span>
              )}
            </div>
            {uniqueRefs.length > 0 && (
              <span
                className="text-[11px] font-mono font-semibold text-theme-text-muted select-all shrink-0 whitespace-nowrap"
                title={uniqueRefs.map(([k, v]) => `${k}: ${v}`).join(' · ')}
              >
                {uniqueRefs[0][0]} <span>{uniqueRefs[0][1]}</span>
              </span>
            )}
          </div>
          <div className="text-[11.5px] font-mono text-theme-text-muted flex flex-wrap items-center gap-x-2 gap-y-0.5 leading-snug">
            {(placeInfo?.place || placeInfo?.region) && <span>{latText}, {lonText}</span>}
            {koppenDisplay && <span>{koppenDisplay}</span>}
            {analytics.socStock30CmTHA !== null && (
              <span
                className="text-teal-800 dark:text-teal-300 font-semibold"
                title={
                  analytics.socStockProfileTHA !== null
                    ? `FAO GSOC stock — 0–30 cm: ${analytics.socStock30CmTHA} t C/ha | Full profile (${analytics.profileDepthCm} cm): ${analytics.socStockProfileTHA} t C/ha`
                    : 'FAO GSOC organic carbon stock (0–30 cm)'
                }
              >
                SOC {analytics.socStock30CmTHA} t C/ha
              </span>
            )}
            {analytics.constraints.map((flag) => (
              <span
                key={flag.id}
                title={flag.detail}
                className={
                  flag.severity === 'warn'
                    ? 'text-amber-700 dark:text-amber-300 font-sans font-semibold'
                    : 'font-sans'
                }
              >
                {flag.label}
              </span>
            ))}
          </div>
        </div>

        {unitProfiles.length > 0 && (
          <div className="flex flex-col gap-1.5 pt-2 border-t border-theme-border-sec">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-extrabold text-theme-text-muted uppercase tracking-wider">
                {unitProfiles.length > 1 ? `Soil Unit Components (${unitProfiles.length})` : 'Dominant Soil Unit'}
              </span>
              {(() => {
                const domShare = formatComponentShare(unitProfiles[0]?.composition_share)
                if (domShare === null) return null
                const isMixed = unitProfiles.length > 1 || domShare < 65
                return (
                  <span
                    className={`text-[10px] font-mono font-bold px-1.5 py-0.5 rounded ${
                      isMixed
                        ? 'bg-amber-500/12 text-amber-800 dark:text-amber-300'
                        : 'bg-teal-500/12 text-teal-800 dark:text-teal-300'
                    }`}
                    title={
                      isMixed
                        ? `Map tiles display dominant SEQUENCE=1 component (${domShare}%); ${unitProfiles.length} components exist in this SMU.`
                        : 'Dominant component represents this mapping unit cleanly.'
                    }
                  >
                    {isMixed ? `${domShare}% dominant · mixed` : `${domShare}% pure SMU`}
                  </span>
                )
              })()}
            </div>
            <div className="flex flex-col gap-1.5">
              {unitProfiles.map((profile, idx) => {
                const shareVal = formatComponentShare(profile.composition_share)
                const isActive = idx === activeProfileIndex
                const interactive = Boolean(onProfileChange) && unitProfiles.length > 1
                const Wrapper = interactive ? 'button' : 'div'
                return (
                  <Wrapper
                    key={idx}
                    {...(interactive
                      ? {
                          type: 'button' as const,
                          'aria-pressed': isActive,
                          onClick: () => onProfileChange?.(idx),
                        }
                      : {})}
                    className={`relative flex items-center justify-between px-2.5 py-1.5 rounded-lg border text-left transition-colors overflow-hidden ${
                      interactive ? 'cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500' : ''
                    } ${
                      isActive
                        ? 'bg-stone-900 text-white border-stone-900 shadow-sm dark:bg-teal-500/20 dark:text-teal-200 dark:border-teal-400/60'
                        : 'bg-theme-btn-bg/50 border-theme-border text-theme-btn-text hover:bg-theme-btn-bg'
                    }`}
                  >
                    {shareVal !== null && (
                      <div
                        style={{ width: `${shareVal}%` }}
                        className={`absolute left-0 top-0 bottom-0 pointer-events-none opacity-15 ${
                          isActive ? 'bg-teal-400' : 'bg-stone-400 dark:bg-slate-400'
                        }`}
                      />
                    )}
                    <div className="flex items-center gap-2 z-10 min-w-0">
                      <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${isActive ? 'bg-teal-400' : 'bg-stone-400/60 dark:bg-slate-400/50'}`} />
                      <span className="text-[12.5px] font-bold leading-snug">{profile.classification.class_name}</span>
                      {profile.classification.codes.class_symbol && (
                        <span className={`text-[10.5px] font-mono font-bold px-1.5 py-0.2 rounded shrink-0 ${
                          isActive ? 'bg-white/15 text-white dark:bg-teal-400/20 dark:text-teal-200' : 'bg-theme-btn-bg text-theme-text-muted'
                        }`}>
                          {profile.classification.codes.class_symbol}
                        </span>
                      )}
                    </div>
                    {shareVal !== null && (
                      <span className={`text-[11.5px] font-mono font-extrabold z-10 ml-2 shrink-0 ${
                        isActive ? 'text-white dark:text-teal-200' : 'text-theme-text-muted'
                      }`}>
                        {shareVal}%
                      </span>
                    )}
                  </Wrapper>
                )
              })}
            </div>
          </div>
        )}
      </div>
    </CollapsibleSection>
  )
})
ObservationSummary.displayName = 'ObservationSummary'

// 2. ProfileSelector
interface ProfileSelectorProps {
  profiles: SoilProfile[]
  activeIndex: number
  onChange: (index: number) => void
}

/** Switches between soil components within a mapping unit. */
export const ProfileSelector: React.FC<ProfileSelectorProps> = React.memo(({
  profiles,
  activeIndex,
  onChange,
}) => {
  if (!profiles || profiles.length <= 1) return null

  return (
    <CollapsibleSection title="Mapping Unit Components" sessionKey="gse_collapse_muc">
      <div className="flex flex-col gap-2 p-1.5 rounded-xl bg-theme-btn-bg/35 border border-theme-border">
        <div className="flex flex-col gap-1.5">
          {profiles.map((profile, idx) => {
            const shareVal = profile.composition_share !== null && profile.composition_share !== undefined
              ? (profile.composition_share <= 1 ? Math.round(profile.composition_share * 100) : Math.round(profile.composition_share))
              : null
            const shareStr = shareVal !== null ? `${shareVal}%` : ''
            const name = profile.classification.class_name
            const isActive = idx === activeIndex

            return (
              <button
                key={idx}
                type="button"
                aria-pressed={isActive}
                onClick={() => onChange(idx)}
                className={`relative flex items-center justify-between px-3 py-2 rounded-lg transition-[transform,background-color,border-color,color] duration-200 cursor-pointer overflow-hidden group hover:scale-[1.01] active:scale-[0.99] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 ${
                  isActive
                    ? 'bg-slate-900 text-white font-extrabold border border-slate-900 shadow-md dark:bg-teal-500/25 dark:text-teal-200 dark:border-teal-400'
                    : 'bg-theme-card border border-theme-border text-theme-btn-text hover:text-theme-text hover:bg-theme-btn-bg/70'
                }`}
              >
                {shareVal !== null && (
                  <div
                    style={{ width: `${shareVal}%` }}
                    className={`absolute left-0 top-0 bottom-0 pointer-events-none transition-[width,background-color] duration-300 opacity-15 ${
                      isActive ? 'bg-teal-400' : 'bg-slate-400'
                    }`}
                  />
                )}
                <div className="flex items-center gap-2 z-10">
                  <span className={`w-2 h-2 rounded-full ${isActive ? 'bg-teal-400 animate-pulse' : 'bg-slate-400/50'}`} />
                  <span className="text-[13px] font-bold tracking-tight">{name}</span>
                </div>
                {shareStr && (
                  <span className={`text-[12px] font-mono font-black z-10 px-2 py-0.5 rounded-md ${
                    isActive ? 'bg-slate-800 text-white dark:bg-teal-400/20 dark:text-teal-200' : 'bg-theme-btn-bg text-theme-text-muted'
                  }`}>
                    {shareStr}
                  </span>
                )}
              </button>
            )
          })}
        </div>
      </div>
    </CollapsibleSection>
  )
})
ProfileSelector.displayName = 'ProfileSelector'

// 3. ScientificPropertyTable
interface ScientificPropertyTableProps {
  layer: SoilLayer
  layers?: SoilLayer[]
  activeLayerIndex?: number | null
  onLayerSelect?: (index: number) => void
  unitProfiles?: SoilProfile[]
  activeProfileIndex?: number
}

export const PROPERTY_DEFINITIONS: Record<
  string,
  { label: string; definition: string; significance: string }
> = {
  sand: {
    label: 'Sand Fraction (0.05 - 2.0 mm)',
    definition: 'Coarse mineral particles. Sand creates large pores, allowing rapid water drainage and air circulation, but holds very little water or nutrients.',
    significance: 'High sand makes soil easy to till but dry and prone to nutrient leaching.',
  },
  silt: {
    label: 'Silt Fraction (0.002 - 0.05 mm)',
    definition: 'Medium-sized mineral particles that feel like flour. Silt holds moderate water and nutrients and is highly susceptible to water erosion.',
    significance: 'Silt provides good structure and moisture retention, but can compact easily, reducing air flow.',
  },
  clay: {
    label: 'Clay Fraction (< 0.002 mm)',
    definition: 'Microscopic mineral particles with vast surface areas and negative electrical charges that bind water and essential plant nutrients.',
    significance: 'High clay gives soil high nutrient and water capacity, but makes it sticky when wet and hard/cracked when dry, restricting root growth.',
  },
  bd: {
    label: 'Bulk Density',
    definition: 'The mass of dry soil divided by its total volume (including pore space).',
    significance: 'High bulk density (>1.6 g/cm³) indicates soil compaction, which restricts root growth, water movement, and oxygen availability.',
  },
  rbd: {
    label: 'Reference Bulk Density',
    definition: 'A standardized baseline bulk density for the soil type, used for comparison and to calculate stocks (e.g. soil carbon stocks).',
    significance: 'Used by researchers to evaluate compaction levels and estimate total nutrient weights per hectare.',
  },
  coarse: {
    label: 'Coarse Fragments',
    definition: 'Rock, gravel, and stones larger than 2 mm in diameter in the soil layer.',
    significance: 'High coarse fragments reduce the volume of active, fine soil. This limits the total amount of water and nutrients the soil can store.',
  },
  awc: {
    label: 'Available Water Capacity (AWC)',
    definition: 'The maximum amount of water a soil can store that is actually available for plants to absorb.',
    significance: 'High AWC acts as a buffer, allowing crops to survive longer periods without rain or irrigation.',
  },
  ph: {
    label: 'pH (H₂O)',
    definition: 'A measure of the acidity or alkalinity of the soil in water.',
    significance: 'Controls nutrient availability. Most crops prefer pH 6.0 to 7.5. Acidic soils (<5.5) can lock nutrients and cause aluminum toxicity; alkaline soils (>8.0) can lock phosphorus and iron.',
  },
  oc: {
    label: 'Organic Carbon',
    definition: 'The carbon contained within decomposed plant residues, animal waste, and soil microbes.',
    significance: 'The core indicator of soil fertility. It improves water holding, holds soil aggregates together, and feeds beneficial soil microbes.',
  },
  tn: {
    label: 'Total Nitrogen',
    definition: 'The sum of all nitrogen forms (organic and inorganic) present in the soil.',
    significance: 'A primary nutrient crucial for leaf growth, protein synthesis, and photosynthesis. Most nitrogen is stored in organic matter.',
  },
  cn: {
    label: 'C/N Ratio',
    definition: 'The ratio of organic carbon to nitrogen in the soil.',
    significance: 'Indicates how fast organic matter decomposes. A ratio of 10-12 is ideal. Ratios >20 slow down decomposition and temporarily lock up nitrogen; ratios <10 release nitrogen rapidly.',
  },
  cecSoil: {
    label: 'Cation Exchange Capacity (CEC) Soil',
    definition: 'A measure of how many positively charged nutrients (cations like Calcium, Magnesium, Potassium) the soil can hold and exchange.',
    significance: "The soil's 'nutrient reservoir'. Soils with high CEC can retain more nutrients and resist acidification.",
  },
  cecClay: {
    label: 'CEC Clay',
    definition: 'The cation exchange capacity specifically of the clay mineral portion of the soil.',
    significance: 'Helps identify clay mineral types. High CEC clays swell and shrink; low CEC clays are stable but less fertile.',
  },
  effectiveCec: {
    label: 'Effective CEC (ECEC)',
    definition: 'The sum of exchangeable bases plus exchangeable acidity measured at the actual soil pH.',
    significance: 'Represents realistic cation retention in acidic and weathered tropical soils better than buffered CEC.',
  },
  teb: {
    label: 'Total Exchangeable Bases (TEB)',
    definition: 'The combined concentration of exchangeable basic cations (Ca²⁺, Mg²⁺, K⁺, Na⁺) bound to soil colloids.',
    significance: 'Directly reflects mineral nutrient reserves available to plant roots.',
  },
  bs: {
    label: 'Base Saturation',
    definition: 'The percentage of the soil exchange complex occupied by basic nutrients (Ca, Mg, K, Na) instead of acidic ions (H, Al).',
    significance: 'High base saturation (>50%) indicates highly fertile, non-acidic soil with abundant nutrients for plants.',
  },
  alSat: {
    label: 'Aluminum Saturation',
    definition: 'The percentage of effective cation exchange capacity (ECEC) occupied by exchangeable aluminum (Al³⁺).',
    significance: 'Values >30–60% cause aluminum toxicity in sensitive crops, stunting root elongation in strongly acidic soils.',
  },
  esp: {
    label: 'Exchangeable Sodium Percentage (ESP)',
    definition: 'The proportion of the soil cation exchange capacity occupied by sodium ions (Na⁺).',
    significance: 'High ESP (>15%) indicates sodic soil where clay disperses, sealing pores and severely degrading drainage and structure.',
  },
  ec: {
    label: 'Electrical Conductivity (EC)',
    definition: 'A measure of how easily electricity passes through a soil-water solution, reflecting salt content.',
    significance: 'Indicates salinity. High salinity (>2-4 dS/m) makes it hard for plant roots to draw water, reducing crop yields.',
  },
  caco3: {
    label: 'Calcium Carbonate (CaCO₃)',
    definition: 'The lime content of the soil.',
    significance: 'Helps neutralize acid. High CaCO₃ can keep pH alkaline (~8.2) and lock up key nutrients like phosphorus and iron.',
  },
  gypsum: {
    label: 'Gypsum (CaSO₄·2H₂O)',
    definition: 'A moderately soluble calcium sulfate mineral common in arid regions.',
    significance: 'Improves structure in sodic/compacted soils. However, extreme levels (>15%) can cause soil instability or sinkholes and limit roots.',
  },
}

const formatVal = (v: number | null, unit: string) => {
  if (v === null) return 'N/A'
  return `${v.toFixed(2)}${unit ? ' ' + unit : ''}`
}

const formatPh = (v: number | null) => (v !== null ? v.toFixed(2) : 'N/A')

const DISPLAY_UNITS: Record<string, string> = {
  g_cm3: 'g/cm³',
  percent: '%',
}

function normalizeDisplayUnit(unit?: string): string {
  if (!unit) return ''
  return DISPLAY_UNITS[unit] ?? unit
}

function extractLayerValue(
  layer: SoilLayer,
  sectionKey: 'physical' | 'chemical' | 'hydraulic',
  field: string
): { value: number | null; unit: string } {
  const section = layer.measurements?.[sectionKey] as Record<string, any> | undefined
  const directVal = section?.[field]
  const prop = layer.properties?.find((p: SoilProperty) => p.property_type.toLowerCase() === field)
  if (directVal !== undefined && directVal !== null) {
    return { value: directVal as number, unit: normalizeDisplayUnit(prop?.unit) }
  }
  if (prop) {
    return { value: prop.value, unit: normalizeDisplayUnit(prop.unit) }
  }
  return { value: null, unit: '' }
}

/** Interactive texture bar, physical/chemical/hydraulic property table, and glossary card. */
export const ScientificPropertyTable: React.FC<ScientificPropertyTableProps> = React.memo(({
  layer,
  layers,
  activeLayerIndex,
  onLayerSelect,
  unitProfiles,
  activeProfileIndex = 0,
}) => {
  const [selectedProp, setSelectedProp] = useState<string | null>(null)
  const [showAllProps, setShowAllProps] = useState(false)
  const [showTriangle, setShowTriangle] = useState(true)

  const { sand, silt, clay, rows } = useMemo(() => {
    const sandVal = extractLayerValue(layer, 'physical', 'sand')
    const siltVal = extractLayerValue(layer, 'physical', 'silt')
    const clayVal = extractLayerValue(layer, 'physical', 'clay')
    const coarse = extractLayerValue(layer, 'physical', 'coarse_fragments')
    const bd = extractLayerValue(layer, 'physical', 'bulk_density')
    const rbd = extractLayerValue(layer, 'physical', 'ref_bulk_density')

    const ph = extractLayerValue(layer, 'chemical', 'ph')
    const oc = extractLayerValue(layer, 'chemical', 'organic_carbon')
    const tn = extractLayerValue(layer, 'chemical', 'total_nitrogen')
    const cn = extractLayerValue(layer, 'chemical', 'cn_ratio')
    const cecSoil = extractLayerValue(layer, 'chemical', 'cec_soil')
    const cecClay = extractLayerValue(layer, 'chemical', 'cec_clay')
    const effectiveCec = extractLayerValue(layer, 'chemical', 'effective_cec')
    const teb = extractLayerValue(layer, 'chemical', 'teb')
    const bs = extractLayerValue(layer, 'chemical', 'base_saturation')
    const alSat = extractLayerValue(layer, 'chemical', 'aluminum_saturation')
    const esp = extractLayerValue(layer, 'chemical', 'esp')
    const ec = extractLayerValue(layer, 'chemical', 'electrical_conductivity')
    const caco3 = extractLayerValue(layer, 'chemical', 'calcium_carbonate')
    const gypsum = extractLayerValue(layer, 'chemical', 'gypsum')

    const awc = extractLayerValue(layer, 'hydraulic', 'available_water_capacity')

    const tableRows: {
      key: string
      label: string
      value: number | null
      unit: string
      formatter?: (v: number | null, u: string) => string
    }[] = [
      { key: 'bd', label: 'Bulk Density', value: bd.value, unit: bd.unit || 'g/cm³' },
      { key: 'rbd', label: 'Reference Bulk Density', value: rbd.value, unit: rbd.unit || 'g/cm³' },
      { key: 'coarse', label: 'Coarse Fragments', value: coarse.value, unit: coarse.unit || '%' },
      { key: 'awc', label: 'Available Water Capacity', value: awc.value, unit: awc.unit || 'mm', formatter: (v, u) => (v !== null ? `${Math.round(v)}${u ? ' ' + u : ''}` : 'N/A') },
      { key: 'ph', label: 'pH (H₂O)', value: ph.value, unit: '', formatter: formatPh },
      { key: 'oc', label: 'Organic Carbon', value: oc.value, unit: oc.unit || '%' },
      { key: 'tn', label: 'Total Nitrogen', value: tn.value, unit: tn.unit || 'g/kg' },
      { key: 'cn', label: 'C/N Ratio', value: cn.value, unit: cn.unit },
      { key: 'cecSoil', label: 'CEC Soil', value: cecSoil.value, unit: cecSoil.unit || 'cmolc/kg' },
      { key: 'cecClay', label: 'CEC Clay', value: cecClay.value, unit: cecClay.unit || 'cmolc/kg' },
      { key: 'effectiveCec', label: 'Effective CEC', value: effectiveCec.value, unit: effectiveCec.unit || 'cmolc/kg' },
      { key: 'teb', label: 'Total Exchangeable Bases', value: teb.value, unit: teb.unit || 'cmolc/kg' },
      { key: 'bs', label: 'Base Saturation', value: bs.value, unit: bs.unit || '%' },
      { key: 'alSat', label: 'Aluminum Saturation', value: alSat.value, unit: alSat.unit || '% ECEC' },
      { key: 'esp', label: 'Exchangeable Sodium (ESP)', value: esp.value, unit: esp.unit || '%' },
      { key: 'ec', label: 'Electrical Conductivity (EC)', value: ec.value, unit: ec.unit || 'dS/m' },
      { key: 'caco3', label: 'Calcium Carbonate', value: caco3.value, unit: caco3.unit || '%' },
      { key: 'gypsum', label: 'Gypsum', value: gypsum.value, unit: gypsum.unit || '%' },
    ]

    return { sand: sandVal, silt: siltVal, clay: clayVal, rows: tableRows }
  }, [layer])

  const usdaTexture = layer.texture?.usda_texture_description
  const soterTexture = layer.texture?.soter_texture_description
  const hasTexturePercentages = sand.value !== null || silt.value !== null || clay.value !== null
  const canPlotTriangle = sand.value !== null && silt.value !== null && clay.value !== null
  const triangleDot = useMemo(() => {
    if (!canPlotTriangle) return null
    return projectTexturePoint(sand.value!, silt.value!, clay.value!)
  }, [canPlotTriangle, sand.value, silt.value, clay.value])

  const activeZoneId = useMemo(() => matchUsdaPolygonId(usdaTexture), [usdaTexture])

  const horizonDistribution = useMemo(() => {
    const sourceLayers = layers && layers.length > 0 ? layers : [layer]
    return sourceLayers
      .map((l, idx) => {
        const sa = extractLayerValue(l, 'physical', 'sand').value
        const si = extractLayerValue(l, 'physical', 'silt').value
        const cl = extractLayerValue(l, 'physical', 'clay').value
        if (sa === null || si === null || cl === null) return null
        const pt = projectTexturePoint(sa, si, cl)
        if (!pt) return null
        return {
          index: idx,
          label: `D${idx + 1}`,
          depth: `${l.top_depth_cm}–${l.bottom_depth_cm} cm`,
          usda: l.texture?.usda_texture_description || '',
          sa,
          si,
          cl,
          x: pt.x,
          y: pt.y,
          isActive: activeLayerIndex !== undefined && activeLayerIndex !== null ? idx === activeLayerIndex : l === layer,
        }
      })
      .filter((item): item is NonNullable<typeof item> => item !== null)
  }, [layers, layer, activeLayerIndex])

  const componentSpread = useMemo(() => {
    if (!unitProfiles || unitProfiles.length <= 1) return []
    const hIdx = activeLayerIndex ?? 0
    return unitProfiles
      .map((prof, idx) => {
        if (idx === activeProfileIndex) return null
        const targetLayer = prof.layers?.[hIdx] ?? prof.layers?.[0]
        if (!targetLayer) return null
        const sa = extractLayerValue(targetLayer, 'physical', 'sand').value
        const si = extractLayerValue(targetLayer, 'physical', 'silt').value
        const cl = extractLayerValue(targetLayer, 'physical', 'clay').value
        if (sa === null || si === null || cl === null) return null
        const pt = projectTexturePoint(sa, si, cl)
        if (!pt) return null
        const share = formatComponentShare(prof.composition_share)
        return {
          idx,
          name: prof.classification?.class_name || `Component ${idx + 1}`,
          share,
          usda: targetLayer.texture?.usda_texture_description || '',
          sa,
          si,
          cl,
          x: pt.x,
          y: pt.y,
        }
      })
      .filter((item): item is NonNullable<typeof item> => item !== null)
      .slice(0, 4)
  }, [unitProfiles, activeProfileIndex, activeLayerIndex])

  const zonePolygons = useMemo(
    () =>
      USDA_TEXTURE_ZONES.map((zone) => ({
        ...zone,
        points: zonePolygonPoints(zone.vertices),
        labelPos: projectTexturePoint(...zone.labelCenter),
      })),
    []
  )

  return (
    <div className="flex flex-col gap-3 select-none mt-1">
      {/* Compact Inline Texture Summary + Plot Toggle */}
      {(usdaTexture || soterTexture || hasTexturePercentages) && (
        <div className="flex flex-col gap-1.5 pb-1.5 border-b border-theme-border-sec">
          {(usdaTexture || soterTexture || canPlotTriangle) && (
            <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[11.5px]">
              <div className="min-w-0 text-theme-text">
                {usdaTexture && <span className="font-bold">USDA: {usdaTexture}</span>}
                {soterTexture && (
                  <span className="text-theme-text-muted">
                    {usdaTexture ? ' · ' : ''}SOTER: {soterTexture}
                  </span>
                )}
              </div>
              {canPlotTriangle && (
                <button
                  type="button"
                  onClick={() => setShowTriangle((prev) => !prev)}
                  aria-pressed={showTriangle}
                  className="inline-flex items-center gap-1 text-[11px] font-bold text-teal-700 dark:text-teal-300 hover:underline cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Triangle className="w-3 h-3" aria-hidden="true" />
                  <span>{showTriangle ? 'Hide' : 'Triangle'}</span>
                </button>
              )}
            </div>
          )}

          {showTriangle && triangleDot && (
            <div className="flex flex-col items-center gap-1 my-1">
              <svg
                viewBox="0 0 260 214"
                className="w-full max-w-[244px] self-center text-theme-text"
                aria-label="USDA Soil Texture Triangle Plot"
              >
                {/* Outer ternary frame */}
                <polygon
                  points="130,18 26,194 234,194"
                  fill="currentColor"
                  fillOpacity="0.025"
                  stroke="currentColor"
                  strokeOpacity="0.4"
                  strokeWidth="1.2"
                />

                {/* 12 canonical USDA texture class regions */}
                {zonePolygons.map((zone) => {
                  const isActive = zone.id === activeZoneId
                  return (
                    <g key={zone.id}>
                      <polygon
                        points={zone.points}
                        fill={isActive ? '#0d9488' : 'none'}
                        fillOpacity={isActive ? 0.16 : 0}
                        stroke={isActive ? '#0d9488' : 'currentColor'}
                        strokeOpacity={isActive ? 0.72 : 0.22}
                        strokeWidth={isActive ? 1.15 : 0.65}
                      >
                        <title>{zone.id}</title>
                      </polygon>
                      {zone.labelPos && (
                        <text
                          x={zone.labelPos.x}
                          y={zone.labelPos.y + 2}
                          textAnchor="middle"
                          fontSize="6.5"
                          fontWeight={isActive ? '800' : '600'}
                          fill="currentColor"
                          fillOpacity={isActive ? 0.95 : 0.45}
                          className="pointer-events-none select-none"
                        >
                          {zone.code}
                        </text>
                      )}
                    </g>
                  )
                })}

                {/* Vertex Labels */}
                <text x="130" y="11" textAnchor="middle" fontSize="8" fill="currentColor" fontWeight="700">
                  100% Clay
                </text>
                <text x="22" y="207" textAnchor="start" fontSize="8" fill="currentColor" fontWeight="700">
                  100% Sand
                </text>
                <text x="238" y="207" textAnchor="end" fontSize="8" fill="currentColor" fontWeight="700">
                  100% Silt
                </text>

                {/* Depth horizon distribution path (D1 -> D7) */}
                {horizonDistribution.length > 1 && (
                  <polyline
                    points={horizonDistribution.map((h) => `${h.x},${h.y}`).join(' ')}
                    fill="none"
                    stroke="#0d9488"
                    strokeOpacity="0.5"
                    strokeWidth="1.2"
                    strokeDasharray="2.5 2"
                  />
                )}

                {/* Non-active horizon markers (clickable to switch horizon) */}
                {horizonDistribution
                  .filter((h) => !h.isActive)
                  .map((h) => (
                    <circle
                      key={`horizon-dot-${h.index}`}
                      cx={h.x}
                      cy={h.y}
                      r="2.6"
                      fill="#0f766e"
                      fillOpacity="0.55"
                      stroke="#ffffff"
                      strokeWidth="0.8"
                      className={onLayerSelect ? 'cursor-pointer hover:opacity-100' : undefined}
                      onClick={() => onLayerSelect?.(h.index)}
                    >
                      <title>{`${h.label} (${h.depth}): ${h.usda || 'Texture'} · ${h.sa.toFixed(0)}% Sa / ${h.si.toFixed(0)}% Si / ${h.cl.toFixed(0)}% Cl`}</title>
                    </circle>
                  ))}

                {/* Secondary SMU component spread at the active horizon */}
                {componentSpread.map((comp) => (
                  <circle
                    key={`comp-dot-${comp.idx}`}
                    cx={comp.x}
                    cy={comp.y}
                    r={comp.share !== null && comp.share >= 25 ? 3.5 : 2.8}
                    fill="#d97706"
                    fillOpacity={comp.share !== null ? Math.min(0.85, Math.max(0.35, comp.share / 60)) : 0.6}
                    stroke="#ffffff"
                    strokeWidth="0.9"
                  >
                    <title>
                      {`${comp.name}${comp.share !== null ? ` (${comp.share}%)` : ''}: ${comp.usda || 'Texture'} · ${comp.sa.toFixed(0)}% Sa / ${comp.si.toFixed(0)}% Si / ${comp.cl.toFixed(0)}% Cl`}
                    </title>
                  </circle>
                ))}

                {/* Active horizon marker rendered on top */}
                {(() => {
                  const activePt = horizonDistribution.find((h) => h.isActive)
                  const ax = activePt ? activePt.x : triangleDot.x
                  const ay = activePt ? activePt.y : triangleDot.y
                  return (
                    <circle cx={ax} cy={ay} r="4.8" fill="#0d9488" stroke="#ffffff" strokeWidth="1.5">
                      <title>
                        {activePt
                          ? `${activePt.label} (${activePt.depth}): ${activePt.sa.toFixed(1)}% Sand, ${activePt.si.toFixed(1)}% Silt, ${activePt.cl.toFixed(1)}% Clay`
                          : `${sand.value?.toFixed(1)}% Sand, ${silt.value?.toFixed(1)}% Silt, ${clay.value?.toFixed(1)}% Clay`}
                      </title>
                    </circle>
                  )
                })()}
              </svg>
              {(horizonDistribution.length > 1 || activeZoneId || componentSpread.length > 0) && (
                <div className="text-[10px] text-theme-text-muted text-center leading-tight">
                  {(horizonDistribution.find((h) => h.isActive)?.label || 'Horizon')}
                  {activeZoneId ? ` in ${activeZoneId}` : ''}
                  {horizonDistribution.length > 1 ? ` · ${horizonDistribution.length}-horizon path` : ''}
                  {componentSpread.length > 0 ? ` · ${componentSpread.length} minor SMU ${componentSpread.length === 1 ? 'component' : 'components'} (amber)` : ''}
                </div>
              )}
            </div>
          )}

          {hasTexturePercentages && (
            <>
              <div className="flex w-full h-1.5 rounded-full overflow-hidden bg-theme-btn-bg border border-theme-btn-border">
                {sand.value !== null && (
                  <div style={{ width: `${sand.value}%` }} className="bg-amber-500/80 h-full" title={`Sand: ${sand.value}%`} />
                )}
                {silt.value !== null && (
                  <div style={{ width: `${silt.value}%` }} className="bg-slate-400/80 h-full" title={`Silt: ${silt.value}%`} />
                )}
                {clay.value !== null && (
                  <div style={{ width: `${clay.value}%` }} className="bg-red-500/80 h-full" title={`Clay: ${clay.value}%`} />
                )}
              </div>
              <div className="grid grid-cols-3 gap-0.5 @[310px]:gap-1 text-[10px] @[310px]:text-[11px] font-mono text-theme-text-muted">
                <button
                  type="button"
                  aria-pressed={selectedProp === 'sand'}
                  aria-label={`Explain Sand fraction (${sand.value !== null ? `${sand.value.toFixed(1)}%` : 'N/A'})`}
                  onClick={() => setSelectedProp(selectedProp === 'sand' ? null : 'sand')}
                  className={`flex items-center justify-center gap-0.5 @[310px]:gap-1 px-0.5 py-0.5 rounded whitespace-nowrap cursor-pointer hover:bg-theme-btn-bg/50 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 ${
                    selectedProp === 'sand' ? 'bg-amber-500/15 text-amber-800 dark:text-amber-400 font-bold' : 'text-theme-text-muted'
                  }`}
                >
                  <span className="w-1.5 h-1.5 rounded-full bg-amber-500 inline-block shrink-0" aria-hidden="true"></span>
                  <span>Sand: {sand.value !== null ? `${sand.value.toFixed(1)}%` : 'N/A'}</span>
                </button>
                <button
                  type="button"
                  aria-pressed={selectedProp === 'silt'}
                  aria-label={`Explain Silt fraction (${silt.value !== null ? `${silt.value.toFixed(1)}%` : 'N/A'})`}
                  onClick={() => setSelectedProp(selectedProp === 'silt' ? null : 'silt')}
                  className={`flex items-center justify-center gap-0.5 @[310px]:gap-1 px-0.5 py-0.5 rounded whitespace-nowrap cursor-pointer hover:bg-theme-btn-bg/50 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 ${
                    selectedProp === 'silt' ? 'bg-slate-400/15 text-slate-700 dark:text-slate-300 font-bold' : 'text-theme-text-muted'
                  }`}
                >
                  <span className="w-1.5 h-1.5 rounded-full bg-slate-400 inline-block shrink-0" aria-hidden="true"></span>
                  <span>Silt: {silt.value !== null ? `${silt.value.toFixed(1)}%` : 'N/A'}</span>
                </button>
                <button
                  type="button"
                  aria-pressed={selectedProp === 'clay'}
                  aria-label={`Explain Clay fraction (${clay.value !== null ? `${clay.value.toFixed(1)}%` : 'N/A'})`}
                  onClick={() => setSelectedProp(selectedProp === 'clay' ? null : 'clay')}
                  className={`flex items-center justify-center gap-0.5 @[310px]:gap-1 px-0.5 py-0.5 rounded whitespace-nowrap cursor-pointer hover:bg-theme-btn-bg/50 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 ${
                    selectedProp === 'clay' ? 'bg-red-500/15 text-red-700 dark:text-red-400 font-bold' : 'text-theme-text-muted'
                  }`}
                >
                  <span className="w-1.5 h-1.5 rounded-full bg-red-500 inline-block shrink-0" aria-hidden="true"></span>
                  <span>Clay: {clay.value !== null ? `${clay.value.toFixed(1)}%` : 'N/A'}</span>
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {/* Tight single column parameters list */}
      <div className="flex flex-col gap-1 text-[13px] leading-relaxed">
        {rows
          .filter((row, idx) => {
            if (showAllProps || selectedProp === row.key) return true
            return idx === 0 || idx === 3 || idx === 4 || idx === 5 || idx === 6
          })
          .map((row) => {
          const isSelected = selectedProp === row.key
          const displayValue = row.formatter ? row.formatter(row.value, row.unit) : formatVal(row.value, row.unit)
          return (
            <button
              key={row.key}
              type="button"
              aria-pressed={isSelected}
              aria-label={`${row.label}: ${displayValue}. Click for scientific definition.`}
              onClick={() => setSelectedProp(isSelected ? null : row.key)}
              className={`w-full flex justify-between items-center gap-2 text-left cursor-pointer hover:bg-theme-btn-bg/50 px-2 py-1 rounded transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 ${
                isSelected
                  ? 'bg-slate-900 text-white font-extrabold border-l-4 border-teal-400 shadow-sm dark:bg-teal-500/25 dark:text-teal-200 dark:border-l-4 dark:border-teal-400'
                  : 'text-theme-text-sec'
              }`}
              title={`Click to explain ${row.label}`}
            >
              <span className={`min-w-0 ${isSelected ? 'text-white font-extrabold dark:text-teal-200' : 'text-theme-text-muted font-semibold'}`}>
                {row.label}
              </span>
              <span className={`font-mono tabular-nums font-bold whitespace-nowrap shrink-0 ${isSelected ? 'text-white dark:text-teal-200' : 'text-theme-text'}`}>
                {displayValue}
              </span>
            </button>
          )
        })}
        {rows.length > 7 && (
          <button
            type="button"
            onClick={() => setShowAllProps((prev) => !prev)}
            className="mt-0.5 self-start text-[11px] font-bold text-teal-800 dark:text-teal-300 hover:underline px-2 py-0.5 cursor-pointer"
          >
            {showAllProps ? 'Show core properties' : `Show all ${rows.length} properties`}
          </button>
        )}
      </div>

      {/* Interactive Glossary Detail Card */}
      {selectedProp && PROPERTY_DEFINITIONS[selectedProp] && (
        <div className="mt-1.5 p-3 border border-theme-border rounded-xl bg-theme-bg/20 text-[13px] leading-relaxed transition-colors duration-200 shadow-premium">
          <div className="flex justify-between items-center mb-1 border-b border-theme-border pb-0.5">
            <span className="font-extrabold text-slate-900 dark:text-teal-300 text-[12px] uppercase tracking-wider">
              {PROPERTY_DEFINITIONS[selectedProp].label}
            </span>
            <button
              type="button"
              aria-label="Close property explanation"
              onClick={() => setSelectedProp(null)}
              className="text-[12px] text-theme-text-muted hover:text-theme-text cursor-pointer font-bold rounded px-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
            >
              Close
            </button>
          </div>
          <p className="text-theme-text-sec font-medium mb-1.5 leading-relaxed">
            {PROPERTY_DEFINITIONS[selectedProp].definition}
          </p>
          <div className="text-theme-text-muted text-[12px] leading-relaxed font-semibold">
            <span className="text-slate-900 dark:text-teal-300 font-extrabold tracking-wider text-[13px] uppercase mr-1 inline-block">
              Significance:
            </span>
            {PROPERTY_DEFINITIONS[selectedProp].significance}
          </div>
        </div>
      )}
    </div>
  )
})
ScientificPropertyTable.displayName = 'ScientificPropertyTable'

// 4. LayerList (unified Horizon Table + Embedded Depth Chart)
interface LayerListProps {
  layers: SoilLayer[]
  activeLayerIndex: number | null
  onLayerSelect: (index: number | null) => void
  unitProfiles?: SoilProfile[]
  activeProfileIndex?: number
}

/** Unified depth horizon card combining horizon measurements, snapshot KPIs, and depth profile chart. */
export const LayerList: React.FC<LayerListProps> = React.memo(({
  layers,
  activeLayerIndex,
  onLayerSelect,
  unitProfiles,
  activeProfileIndex = 0,
}) => {
  const depthUnits = useGlobalStore((s) => s.depthUnits)
  const [horizonView, setHorizonView] = useState<'table' | 'chart'>('table')

  const weightedIntervals = useMemo(() => {
    if (!layers || layers.length === 0) return []
    return [30, 100]
      .map((maxCm) => computeWeightedIntervalSummary(layers, maxCm))
      .filter((s) => s.ph !== null || s.oc !== null || s.clay !== null || s.cec !== null)
  }, [layers])

  const gridTemplateColumns = useMemo(() => {
    if (!layers || layers.length === 0) return '1fr'
    return layers
      .map((l) => {
        const span = Math.max(10, l.bottom_depth_cm - l.top_depth_cm)
        return `${Math.min(1.8, Math.max(1, span / 20)).toFixed(2)}fr`
      })
      .join(' ')
  }, [layers])

  if (!layers || layers.length === 0) {
    return (
      <div className="bg-theme-card border border-theme-border p-3.5 rounded-xl select-none text-[13px] text-theme-text-muted italic">
        No depth layers available.
      </div>
    )
  }

  const selectedLayer = activeLayerIndex !== null ? layers[activeLayerIndex] : null
  const terminalDepthCm = layers[layers.length - 1].bottom_depth_cm
  const isShallowProfile = terminalDepthCm < 200

  return (
    <CollapsibleSection title="Depth Horizons" sessionKey="gse_collapse_layers">
      <div className="flex flex-col gap-3 mt-1">
        {/* Concise 2-State Switcher: Info | Depth Graph */}
        <div className="grid grid-cols-2 p-0.5 rounded-lg bg-theme-btn-bg border border-theme-border w-full" role="tablist" aria-label="Horizon view mode">
          <button
            type="button"
            role="tab"
            aria-selected={horizonView === 'table'}
            aria-label="Info"
            onClick={() => setHorizonView('table')}
            className={`py-1 rounded-md text-[12px] font-bold text-center transition-colors cursor-pointer ${
              horizonView === 'table'
                ? 'bg-stone-900 text-white shadow-sm dark:bg-teal-500/25 dark:text-teal-200'
                : 'text-theme-text-muted hover:text-theme-text'
            }`}
          >
            Info
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={horizonView === 'chart'}
            aria-label="Depth Graph"
            onClick={() => setHorizonView('chart')}
            className={`py-1 rounded-md text-[12px] font-bold text-center transition-colors cursor-pointer ${
              horizonView === 'chart'
                ? 'bg-stone-900 text-white shadow-sm dark:bg-teal-500/25 dark:text-teal-200'
                : 'text-theme-text-muted hover:text-theme-text'
            }`}
          >
            Depth Graph
          </button>
        </div>

        {/* Single-Row Proportional Horizon Bar (D1–D7) + Selected Interval Caption */}
        <div className="flex flex-col gap-1.5 w-full">
          <div
            style={{ gridTemplateColumns }}
            className="grid gap-1 bg-theme-btn-bg p-1 rounded-xl border border-theme-border w-full"
          >
            {layers.map((layer: SoilLayer, idx: number) => {
              const isActive = idx === activeLayerIndex
              const intervalLabel = formatDepthInterval(layer.top_depth_cm, layer.bottom_depth_cm, depthUnits)
              const compactRange = intervalLabel.replace(/\s*(cm|in)$/i, '')
              return (
                <button
                  key={idx}
                  type="button"
                  aria-pressed={isActive}
                  aria-label={`Horizon D${idx + 1}: ${intervalLabel}`}
                  onClick={() => onLayerSelect(isActive ? null : idx)}
                  className={`w-full min-w-0 py-1 px-0.5 rounded-lg border flex flex-col items-center justify-center gap-0.5 transition-colors duration-150 cursor-pointer select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 ${
                    isActive
                      ? 'bg-stone-900 text-white border-stone-900 font-extrabold shadow-sm dark:bg-teal-500/25 dark:border-teal-400 dark:text-teal-200'
                      : 'border-transparent text-theme-text-muted hover:text-theme-text hover:bg-theme-card/60 font-semibold'
                  }`}
                  title={`Horizon D${idx + 1}: ${intervalLabel}`}
                >
                  <span className="font-mono text-[11px] font-extrabold leading-none">{`D${idx + 1}`}</span>
                  <span className="hidden @[340px]:block font-mono text-[8.5px] opacity-80 leading-none tracking-tight whitespace-nowrap">
                    {compactRange}
                  </span>
                </button>
              )
            })}
          </div>
          {selectedLayer && (
            <div className="flex items-center justify-between px-1.5 text-[11px] font-mono text-theme-text-muted">
              <span className="font-semibold uppercase tracking-wider text-[10px]">
                Selected Horizon (D{(activeLayerIndex ?? 0) + 1})
              </span>
              <span className="font-bold text-theme-text tabular-nums">
                {formatDepthInterval(selectedLayer.top_depth_cm, selectedLayer.bottom_depth_cm, depthUnits)}
              </span>
            </div>
          )}
        </div>

        {weightedIntervals.length > 0 && (
          <div className="grid grid-cols-1 gap-1 px-2.5 py-2 rounded-xl bg-theme-btn-bg/45 border border-theme-border-sec text-[11px] tabular-nums">
            <div className="flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-theme-text-muted">
              <span>Thickness-Weighted Intervals</span>
              <span className="font-mono font-normal">Topsoil &amp; Root Zone</span>
            </div>
            {weightedIntervals.map((summary) => (
              <div
                key={summary.maxDepthCm}
                className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 font-mono text-[10.5px]"
              >
                <span className="font-bold text-teal-800 dark:text-teal-300">
                  {formatDepthInterval(0, summary.maxDepthCm, depthUnits)}
                </span>
                <span className="text-theme-text-sec flex flex-wrap gap-x-2">
                  {summary.ph !== null && <span>pH {summary.ph.toFixed(1)}</span>}
                  {summary.oc !== null && <span>OC {summary.oc.toFixed(1)}%</span>}
                  {summary.clay !== null && <span>Clay {summary.clay.toFixed(0)}%</span>}
                  {summary.cec !== null && <span>CEC {summary.cec.toFixed(0)}</span>}
                </span>
              </div>
            ))}
          </div>
        )}

        {isShallowProfile && (
          <div className="px-2.5 py-1 rounded-lg bg-amber-500/10 border border-amber-500/25 text-amber-900 dark:text-amber-300 text-[11px] font-semibold text-center">
            Profile terminates at {formatTerminalDepth(terminalDepthCm, depthUnits)} (shallow / bedrock limit)
          </div>
        )}

        {horizonView === 'chart' ? (
          <SoilDepthProfileChart
            layers={layers}
            activeLayerIndex={activeLayerIndex}
            onSelectLayer={(idx) => onLayerSelect(idx)}
            embedded
          />
        ) : selectedLayer ? (
          <ScientificPropertyTable
            layer={selectedLayer}
            layers={layers}
            activeLayerIndex={activeLayerIndex}
            onLayerSelect={(idx) => onLayerSelect(idx)}
            unitProfiles={unitProfiles}
            activeProfileIndex={activeProfileIndex}
          />
        ) : (
          <div className="text-center py-5 border border-dashed border-theme-border rounded-xl text-[12px] text-theme-text-muted italic bg-theme-panel/40 select-none">
            Select a depth horizon above to inspect measurements.
          </div>
        )}
      </div>
    </CollapsibleSection>
  )
})
LayerList.displayName = 'LayerList'

// 5. ClassificationCard
interface ClassificationCardProps {
  profile: SoilProfile
}

/** Displays deduplicated soil taxonomy standards, hydrologic context, and land limitations. */
export const ClassificationCard: React.FC<ClassificationCardProps> = React.memo(({ profile }) => {
  const classification = profile.classification
  const hydro = profile.hydrologic_context
  const limitations = profile.land_limitations

  const formatWithCode = (name?: string | null, code?: string | null) => {
    if (!name && !code) return null
    if (name && code && !name.includes(code)) return `${name} (${code})`
    return name || code
  }

  const taxonomyRows = [
    classification.wrb4_name && classification.wrb4_name !== classification.class_name
      ? { label: 'WRB 2022 (4th Ed)', value: formatWithCode(classification.wrb4_name, classification.codes.wrb4_code) }
      : { label: 'WRB 2022 Code', value: classification.codes.wrb4_code },
    { label: 'WRB 2006 (2nd Ed)', value: formatWithCode(classification.wrb2_name, classification.codes.wrb2_code) },
    { label: 'FAO 1990', value: formatWithCode(classification.fao90_name, classification.codes.fao90_code) },
    { label: 'WRB Phase', value: formatWithCode(classification.wrb_phase_name, classification.codes.wrb_phase_code) },
    { label: 'Dominant Group', value: classification.codes.dominant_group_code },
    { label: 'National Class', value: classification.national_classification },
  ].filter((r): r is { label: string; value: string } => Boolean(r.value))

  const hydroRows = [
    { label: 'Drainage Class', value: hydro?.drainage_description },
    { label: 'Water Regime', value: hydro?.water_regime_description },
    { label: 'Impermeable Horizon', value: hydro?.impermeable_layer_description },
  ].filter((r) => Boolean(r.value))

  const limitRows = [
    { label: 'Root Depth Limit', value: limitations?.root_depth_description },
    { label: 'Root Obstacles', value: limitations?.root_obstacles_description },
    { label: 'Phase 1', value: limitations?.phase1_description },
    { label: 'Phase 2', value: limitations?.phase2_description },
    { label: 'Additional Limitation', value: limitations?.additional_property_description },
  ].filter((r) => Boolean(r.value))

  return (
    <CollapsibleSection title="Classification, Hydrology & Limits" sessionKey="gse_collapse_class" defaultCollapsed={true}>
      <div className="flex flex-col gap-3 mt-1">
        <div className="flex items-start justify-between gap-3 pb-1.5 border-b border-theme-border-sec">
          <div className="flex flex-col gap-0.5">
            <span className="text-[11px] text-theme-text-muted font-bold uppercase tracking-wider">
              {classification.taxonomy_standard || 'Taxonomy'}
            </span>
            <div className="text-theme-text font-extrabold text-[13.5px] select-all leading-snug">
              {classification.class_name}
            </div>
          </div>
          {classification.codes.class_symbol && (
            <span className="px-2 py-0.5 bg-theme-btn-bg text-theme-text font-mono font-bold text-[12px] rounded-lg border border-theme-border shrink-0">
              {classification.codes.class_symbol}
            </span>
          )}
        </div>

        {taxonomyRows.length > 0 && (
          <div className="flex flex-col gap-1">
            {taxonomyRows.map((row) => (
              <MetaRow key={row.label} label={row.label} value={row.value} />
            ))}
          </div>
        )}

        {hydroRows.length > 0 && (
          <div className="flex flex-col gap-1 pt-2 border-t border-theme-border-sec">
            <h3 className="text-[11px] text-theme-text-muted font-extrabold uppercase tracking-wider mb-0.5">
              Hydrologic Context
            </h3>
            {hydroRows.map((row) => (
              <MetaRow key={row.label} label={row.label} value={row.value} />
            ))}
          </div>
        )}

        {limitRows.length > 0 && (
          <div className="flex flex-col gap-1 pt-2 border-t border-theme-border-sec">
            <h3 className="text-[11px] text-theme-text-muted font-extrabold uppercase tracking-wider mb-0.5">
              Limiting Factors
            </h3>
            {limitRows.map((row) => (
              <MetaRow key={row.label} label={row.label} value={row.value} />
            ))}
          </div>
        )}
      </div>
    </CollapsibleSection>
  )
})
ClassificationCard.displayName = 'ClassificationCard'

// 6. SoilDepthProfileChart
export type ProfileChartPropertyKey =
  | 'organic_carbon'
  | 'ph'
  | 'clay'
  | 'sand'
  | 'cec_soil'
  | 'total_nitrogen'
  | 'electrical_conductivity'
  | 'bulk_density'

interface ProfileChartMetric {
  key: ProfileChartPropertyKey
  label: string
  shortLabel: string
  unit: string
  section: 'physical' | 'chemical'
  color: string
}

const PROFILE_CHART_METRICS: ProfileChartMetric[] = [
  { key: 'organic_carbon', label: 'Organic Carbon %', shortLabel: 'OC', unit: '%', section: 'chemical', color: '#0d9488' },
  { key: 'ph', label: 'Soil pH', shortLabel: 'pH', unit: '', section: 'chemical', color: '#2563eb' },
  { key: 'clay', label: 'Clay %', shortLabel: 'Clay', unit: '%', section: 'physical', color: '#dc2626' },
  { key: 'sand', label: 'Sand %', shortLabel: 'Sand', unit: '%', section: 'physical', color: '#d97706' },
  { key: 'cec_soil', label: 'CEC', shortLabel: 'CEC', unit: 'cmolc/kg', section: 'chemical', color: '#7c3aed' },
  { key: 'total_nitrogen', label: 'Total N', shortLabel: 'N', unit: 'g/kg', section: 'chemical', color: '#16a34a' },
  { key: 'electrical_conductivity', label: 'EC dS/m', shortLabel: 'EC', unit: 'dS/m', section: 'chemical', color: '#db2777' },
  { key: 'bulk_density', label: 'Bulk Density', shortLabel: 'BD', unit: 'g/cm³', section: 'physical', color: '#475569' },
]

const STRATIGRAPHIC_FILLS = [
  '#5c4033',
  '#6f4e37',
  '#825c3d',
  '#966d48',
  '#a87f54',
  '#b8926a',
  '#c7a67f',
]

export interface SoilDepthProfileChartProps {
  layers: SoilLayer[]
  activeLayerIndex?: number | null
  onSelectLayer: (index: number) => void
  embedded?: boolean
}

/** Pure-SVG interactive stratigraphic column (D1-D7) and depth property trend chart. */
export const SoilDepthProfileChart: React.FC<SoilDepthProfileChartProps> = React.memo(({
  layers,
  activeLayerIndex = null,
  onSelectLayer,
  embedded = false,
}) => {
  const [selectedMetricKey, setSelectedMetricKey] = useState<ProfileChartPropertyKey>('organic_carbon')
  const depthUnits = useGlobalStore((s) => s.depthUnits)
  const selectId = useId()

  const metric = useMemo(
    () => PROFILE_CHART_METRICS.find((m) => m.key === selectedMetricKey) || PROFILE_CHART_METRICS[0],
    [selectedMetricKey]
  )

  const chartData = useMemo(() => {
    if (!layers || layers.length === 0) {
      return { maxDepth: 200, minVal: 0, maxVal: 1, points: [] as { idx: number; label: string; top: number; bottom: number; value: number | null }[] }
    }

    const maxDepth = Math.max(200, ...layers.map((l) => l.bottom_depth_cm))
    const points = layers.map((layer, idx) => {
      const { value } = extractLayerValue(layer, metric.section, metric.key)
      return {
        idx,
        label: `D${idx + 1}`,
        top: layer.top_depth_cm,
        bottom: layer.bottom_depth_cm,
        value,
      }
    })

    const numericValues = points.map((p) => p.value).filter((v): v is number => v !== null)
    let minVal = 0
    let maxVal = 1
    if (numericValues.length > 0) {
      const rawMin = Math.min(...numericValues)
      const rawMax = Math.max(...numericValues)
      if (metric.key === 'ph') {
        minVal = Math.max(0, Math.floor(rawMin - 0.5))
        maxVal = Math.min(14, Math.ceil(rawMax + 0.5))
      } else {
        minVal = 0
        maxVal = rawMax > 0 ? rawMax * 1.1 : 1
      }
      if (maxVal <= minVal) maxVal = minVal + 1
    }

    return { maxDepth, minVal, maxVal, points }
  }, [layers, metric])

  if (!layers || layers.length === 0) {
    return (
      <CollapsibleSection title="Depth Profile Visualization" sessionKey="gse_collapse_depth_chart">
        <div className="py-4 text-center text-[12px] text-theme-text-muted italic">
          No depth horizons available for profile chart.
        </div>
      </CollapsibleSection>
    )
  }

  const svgWidth = 340
  const svgHeight = 232
  const topPad = 18
  const bottomPad = 14
  const plotHeight = svgHeight - topPad - bottomPad
  const colX = 42
  const colWidth = 46
  const chartX = 104
  const chartWidth = 192

  const depthToY = (cm: number) => topPad + (cm / chartData.maxDepth) * plotHeight
  const valToX = (val: number) => {
    const ratio = Math.max(0, Math.min(1, (val - chartData.minVal) / (chartData.maxVal - chartData.minVal)))
    return chartX + ratio * chartWidth
  }

  const validLinePoints = chartData.points
    .filter((p): p is typeof p & { value: number } => p.value !== null)
    .map((p) => {
      const midY = depthToY((p.top + p.bottom) / 2)
      const x = valToX(p.value)
      return `${x.toFixed(1)},${midY.toFixed(1)}`
    })
    .join(' ')

  const depthTicks = [0, 50, 100, 150, 200].filter((t) => t <= chartData.maxDepth)
  const activePoint = activeLayerIndex !== null ? chartData.points[activeLayerIndex] : null
  const terminalDepthCm = layers[layers.length - 1].bottom_depth_cm
  const isShallowProfile = terminalDepthCm < 200

  const content = (
    <div className="flex flex-col gap-2.5 mt-1">
        {/* Property Metric Selector */}
        <div className="flex items-center justify-between gap-2">
          <label htmlFor={selectId} className="text-[11px] font-bold uppercase tracking-wider text-theme-text-muted shrink-0">
            Property Trend
          </label>
          <select
            id={selectId}
            value={selectedMetricKey}
            onChange={(e) => setSelectedMetricKey(e.target.value as ProfileChartPropertyKey)}
            className="bg-theme-btn-bg border border-theme-border rounded-lg px-2 py-1 text-[12px] font-semibold text-theme-text outline-none focus-visible:ring-2 focus-visible:ring-teal-500 cursor-pointer"
          >
            {PROFILE_CHART_METRICS.map((m) => (
              <option key={m.key} value={m.key} className="bg-theme-bg text-theme-text">
                {m.label}
              </option>
            ))}
          </select>
        </div>

        {/* Pure SVG Stratigraphic Column + Trend Chart */}
        <div className="rounded-xl border border-theme-border bg-theme-panel/40 p-2">
          <svg
            viewBox={`0 0 ${svgWidth} ${svgHeight}`}
            role="img"
            aria-label={`Soil depth profile chart showing ${metric.label} across ${layers.length} horizons`}
            className="w-full h-auto select-none overflow-visible"
          >
            {/* Axis Headers */}
            <text x={colX + colWidth / 2} y={11} textAnchor="middle" className="fill-current text-theme-text-muted text-[9px] font-bold uppercase">
              Horizon
            </text>
            <text x={chartX} y={11} textAnchor="start" className="fill-current text-theme-text-muted text-[9px] font-mono">
              {chartData.minVal.toFixed(metric.key === 'ph' ? 1 : 0)}
            </text>
            <text x={chartX + chartWidth / 2} y={11} textAnchor="middle" className="fill-current text-theme-text-muted text-[9px] font-bold">
              {metric.shortLabel}{metric.unit ? ` (${metric.unit})` : ''}
            </text>
            <text x={chartX + chartWidth} y={11} textAnchor="end" className="fill-current text-theme-text-muted text-[9px] font-mono">
              {chartData.maxVal.toFixed(metric.key === 'ph' ? 1 : 1)}
            </text>

            {/* Horizontal Depth Grid Lines & Ticks */}
            {depthTicks.map((tickCm) => {
              const y = depthToY(tickCm)
              const tickLabel = depthUnits === 'in' ? `${(tickCm / 2.54).toFixed(0)}"` : `${tickCm}`
              return (
                <g key={tickCm}>
                  <line
                    x1={colX - 4}
                    y1={y}
                    x2={chartX + chartWidth}
                    y2={y}
                    stroke="currentColor"
                    strokeOpacity={0.12}
                    strokeDasharray="2 2"
                  />
                  <text
                    x={colX - 7}
                    y={y + 3}
                    textAnchor="end"
                    className="fill-current text-theme-text-muted text-[9px] font-mono"
                  >
                    {tickLabel}
                  </text>
                </g>
              )
            })}

            {/* Stratigraphic Horizon Blocks + Trend Bars */}
            {chartData.points.map((pt) => {
              const yTop = depthToY(pt.top)
              const yBot = depthToY(pt.bottom)
              const h = Math.max(4, yBot - yTop)
              const isActive = pt.idx === activeLayerIndex
              const fill = STRATIGRAPHIC_FILLS[pt.idx % STRATIGRAPHIC_FILLS.length]
              const intervalText = formatDepthInterval(pt.top, pt.bottom, depthUnits)
              const valText = pt.value !== null ? `${pt.value.toFixed(2)}${metric.unit ? ` ${metric.unit}` : ''}` : 'N/A'

              const barEndX = pt.value !== null ? valToX(pt.value) : chartX
              const barW = Math.max(0, barEndX - chartX)

              const handleKeyDown = (e: React.KeyboardEvent) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  onSelectLayer(pt.idx)
                }
              }

              return (
                <g
                  key={pt.idx}
                  role="button"
                  tabIndex={0}
                  aria-pressed={isActive}
                  aria-label={`Select ${pt.label} (${intervalText}), ${metric.label}: ${valText}`}
                  onClick={() => onSelectLayer(pt.idx)}
                  onKeyDown={handleKeyDown}
                  className="cursor-pointer focus:outline-none"
                >
                  {/* Stratigraphic column segment */}
                  <rect
                    x={colX}
                    y={yTop + 0.5}
                    width={colWidth}
                    height={Math.max(3, h - 1)}
                    rx={2}
                    fill={fill}
                    fillOpacity={isActive ? 1 : 0.82}
                    stroke={isActive ? '#14b8a6' : 'rgba(255,255,255,0.35)'}
                    strokeWidth={isActive ? 2 : 0.8}
                  />
                  {h >= 12 && (
                    <text
                      x={colX + colWidth / 2}
                      y={yTop + h / 2 + 3}
                      textAnchor="middle"
                      fill="#ffffff"
                      className="text-[9px] font-mono font-bold pointer-events-none"
                    >
                      {pt.label}
                    </text>
                  )}

                  {/* Clickable trend band background */}
                  <rect
                    x={chartX}
                    y={yTop + 0.5}
                    width={chartWidth}
                    height={Math.max(3, h - 1)}
                    rx={2}
                    fill={isActive ? metric.color : 'transparent'}
                    fillOpacity={isActive ? 0.12 : 0}
                  />

                  {/* Property trend bar */}
                  {pt.value !== null && (
                    <rect
                      x={chartX}
                      y={yTop + h * 0.22}
                      width={Math.max(2, barW)}
                      height={Math.max(3, h * 0.56)}
                      rx={2}
                      fill={metric.color}
                      fillOpacity={isActive ? 0.85 : 0.35}
                    />
                  )}

                  {/* Value readout on right */}
                  <text
                    x={chartX + chartWidth + 6}
                    y={yTop + h / 2 + 3}
                    textAnchor="start"
                    className={`fill-current text-[9px] font-mono ${
                      isActive ? 'text-teal-700 dark:text-teal-300 font-bold' : 'text-theme-text-muted'
                    }`}
                  >
                    {pt.value !== null ? pt.value.toFixed(metric.key === 'ph' || metric.key === 'bulk_density' ? 2 : 1) : '—'}
                  </text>
                </g>
              )
            })}

            {/* Trend Curve Polyline & Nodes */}
            {validLinePoints && (
              <polyline
                fill="none"
                stroke={metric.color}
                strokeWidth={2}
                strokeLinejoin="round"
                strokeLinecap="round"
                points={validLinePoints}
                className="pointer-events-none"
              />
            )}
            {chartData.points.map((pt) => {
              if (pt.value === null) return null
              const cx = valToX(pt.value)
              const cy = depthToY((pt.top + pt.bottom) / 2)
              const isActive = pt.idx === activeLayerIndex
              return (
                <circle
                  key={`pt-${pt.idx}`}
                  cx={cx}
                  cy={cy}
                  r={isActive ? 4 : 2.8}
                  fill={isActive ? '#ffffff' : metric.color}
                  stroke={metric.color}
                  strokeWidth={isActive ? 2 : 1}
                  className="pointer-events-none"
                />
              )
            })}
          </svg>
        </div>

        {/* Active Horizon Readout */}
        <div className="flex items-center justify-between text-[11px] px-1 text-theme-text-muted">
          <span>
            {activePoint ? (
              <>
                <strong className="text-theme-text">{activePoint.label}</strong> (
                {formatDepthInterval(activePoint.top, activePoint.bottom, depthUnits)})
              </>
            ) : (
              'Click any horizon bar to inspect'
            )}
          </span>
          {activePoint && (
            <span className="font-mono font-bold text-theme-text">
              {activePoint.value !== null
                ? `${activePoint.value.toFixed(2)}${metric.unit ? ` ${metric.unit}` : ''}`
                : 'N/A'}
            </span>
          )}
        </div>

        {isShallowProfile && !embedded && (
          <div className="px-2.5 py-1 rounded-lg bg-amber-500/10 border border-amber-500/25 text-amber-900 dark:text-amber-300 text-[11px] font-semibold text-center">
            Profile terminates at {formatTerminalDepth(terminalDepthCm, depthUnits)} (shallow / bedrock limit)
          </div>
        )}
    </div>
  )

  if (embedded) return content

  return (
    <CollapsibleSection title="Depth Profile Visualization" sessionKey="gse_collapse_depth_chart">
      {content}
    </CollapsibleSection>
  )
})
SoilDepthProfileChart.displayName = 'SoilDepthProfileChart'

// 7. SiteComparisonCard
export interface SiteComparisonCardProps {
  pinnedObservation?: SoilObservation | null
  activeObservation?: SoilObservation | null
  onSwap?: () => void
  onUnpin?: () => void
  onPinActive?: () => void
}

function formatSignedDelta(delta: number, decimals = 2): string {
  if (Math.abs(delta) < 1e-9) return '0.00'
  const sign = delta > 0 ? '+' : ''
  return `${sign}${delta.toFixed(decimals)}`
}

/** Side-by-side comparison of pinned Site A vs active Site B across key soil metrics. */
export const SiteComparisonCard: React.FC<SiteComparisonCardProps> = React.memo(({
  pinnedObservation: propPinned,
  activeObservation: propActive,
  onSwap,
  onUnpin,
  onPinActive,
}) => {
  const [horizonIdx, setHorizonIdx] = useState<0 | 1>(0)

  const storePinned = useGlobalStore((s) => s.pinnedObservation)
  const storeActive = useGlobalStore((s) => s.activeObservation)
  const setPinnedObservation = useGlobalStore((s) => s.setPinnedObservation)
  const setActiveObservation = useGlobalStore((s) => s.setActiveObservation)
  const setSelectedCoordinate = useGlobalStore((s) => s.setSelectedCoordinate)
  const coordFormat = useGlobalStore((s) => s.coordFormat)

  const siteA = propPinned !== undefined ? propPinned : storePinned
  const siteB = propActive !== undefined ? propActive : storeActive

  const handlePinActive = () => {
    if (onPinActive) {
      onPinActive()
      return
    }
    if (siteB) {
      setPinnedObservation(siteB)
    }
  }

  const handleUnpin = () => {
    if (onUnpin) {
      onUnpin()
      return
    }
    setPinnedObservation(null)
  }

  const handleSwap = () => {
    if (onSwap) {
      onSwap()
      return
    }
    if (siteA && siteB) {
      setPinnedObservation(siteB)
      setActiveObservation(siteA)
      setSelectedCoordinate(siteA.coordinate)
    }
  }

  const isSameCoordinate = Boolean(
    siteA &&
      siteB &&
      Math.abs(siteA.coordinate.latitude - siteB.coordinate.latitude) < 1e-6 &&
      Math.abs(siteA.coordinate.longitude - siteB.coordinate.longitude) < 1e-6
  )

  const profileA = siteA?.profiles?.[0]
  const profileB = siteB?.profiles?.[0]
  const layerA = profileA?.layers?.[horizonIdx] ?? profileA?.layers?.[0]
  const layerB = profileB?.layers?.[horizonIdx] ?? profileB?.layers?.[0]
  const hasSubsoil = Boolean((profileA?.layers?.length ?? 0) > 1 || (profileB?.layers?.length ?? 0) > 1)

  const coordAStr = siteA
    ? formatCoordinatePair(siteA.coordinate.latitude, siteA.coordinate.longitude, coordFormat, 3).combined
    : ''
  const coordBStr = siteB
    ? formatCoordinatePair(siteB.coordinate.latitude, siteB.coordinate.longitude, coordFormat, 3).combined
    : ''

  if (!siteA) {
    return (
      <CollapsibleSection title="Site-to-Site Comparison" sessionKey="gse_collapse_compare">
        <div className="flex flex-col items-center gap-2.5 py-3 px-2 text-center border border-dashed border-theme-border rounded-xl bg-theme-panel/40">
          <p className="text-[12px] text-theme-text-muted leading-relaxed">
            Pin a site as <strong className="text-theme-text">Site A</strong>, then click another map coordinate to compare soil metrics side by side.
          </p>
          {siteB && (
            <button
              type="button"
              onClick={handlePinActive}
              aria-label="Pin current site as Site A for comparison"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 text-white dark:bg-teal-500/25 dark:text-teal-200 border border-slate-900 dark:border-teal-400 text-[12px] font-bold cursor-pointer hover:opacity-90 transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
            >
              <Pin className="w-3.5 h-3.5" aria-hidden="true" />
              Pin Active Site (Site A)
            </button>
          )}
        </div>
      </CollapsibleSection>
    )
  }

  if (!siteB || isSameCoordinate) {
    return (
      <CollapsibleSection title="Site-to-Site Comparison" sessionKey="gse_collapse_compare">
        <div className="flex flex-col gap-2.5 py-2.5 px-3 border border-dashed border-theme-border rounded-xl bg-theme-panel/40">
          <div className="flex items-center justify-between gap-2">
            <div className="flex flex-col">
              <span className="text-[11px] font-extrabold uppercase tracking-wider text-teal-700 dark:text-teal-300">
                Site A Pinned
              </span>
              <span className="text-[12px] font-bold text-theme-text leading-snug">
                {profileA?.classification.class_name || 'Soil Site'}
              </span>
              <span className="text-[11px] font-mono text-theme-text-muted">{coordAStr}</span>
            </div>
            <button
              type="button"
              onClick={handleUnpin}
              aria-label="Unpin Site A"
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-theme-btn-bg border border-theme-border text-[11px] font-semibold text-theme-text-muted hover:text-theme-text cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
            >
              <PinOff className="w-3.5 h-3.5" aria-hidden="true" />
              Unpin
            </button>
          </div>
          <p className="text-[12px] text-theme-text-muted italic">
            Select another location on the map to compare against Site A.
          </p>
        </div>
      </CollapsibleSection>
    )
  }

  const numMetric = (
    label: string,
    valA: number | null | undefined,
    valB: number | null | undefined,
    unit = '',
    decimals = 2
  ) => {
    const aOk = valA !== null && valA !== undefined
    const bOk = valB !== null && valB !== undefined
    const delta = aOk && bOk ? valB - valA : null
    return {
      label,
      aText: aOk ? `${valA.toFixed(decimals)}${unit ? ` ${unit}` : ''}` : 'N/A',
      bText: bOk ? `${valB.toFixed(decimals)}${unit ? ` ${unit}` : ''}` : 'N/A',
      deltaText: delta !== null ? formatSignedDelta(delta, decimals) : '—',
      deltaSign: delta === null ? 0 : delta > 0 ? 1 : delta < 0 ? -1 : 0,
    }
  }

  const sandA = layerA?.measurements?.physical?.sand ?? null
  const clayA = layerA?.measurements?.physical?.clay ?? null
  const sandB = layerB?.measurements?.physical?.sand ?? null
  const clayB = layerB?.measurements?.physical?.clay ?? null

  const sandClayRow = {
    label: 'Sand / Clay',
    aText: sandA !== null || clayA !== null ? `${sandA !== null ? sandA.toFixed(0) : '—'}% / ${clayA !== null ? clayA.toFixed(0) : '—'}%` : 'N/A',
    bText: sandB !== null || clayB !== null ? `${sandB !== null ? sandB.toFixed(0) : '—'}% / ${clayB !== null ? clayB.toFixed(0) : '—'}%` : 'N/A',
    deltaText:
      sandA !== null && sandB !== null && clayA !== null && clayB !== null
        ? `${formatSignedDelta(sandB - sandA, 0)} / ${formatSignedDelta(clayB - clayA, 0)}`
        : '—',
    deltaSign: 0,
  }

  const awcA =
    layerA?.measurements?.hydraulic?.available_water_capacity ??
    profileA?.layers?.[0]?.measurements?.hydraulic?.available_water_capacity
  const awcB =
    layerB?.measurements?.hydraulic?.available_water_capacity ??
    profileB?.layers?.[0]?.measurements?.hydraulic?.available_water_capacity
  const awcLabel = horizonIdx === 1 ? 'AWC (Rootable)' : 'AWC'

  const rows = [
    {
      label: 'WRB Class',
      aText: profileA?.classification.class_name || 'N/A',
      bText: profileB?.classification.class_name || 'N/A',
      deltaText: '—',
      deltaSign: 0,
    },
    {
      label: 'Texture',
      aText: layerA?.texture?.usda_texture_description || 'N/A',
      bText: layerB?.texture?.usda_texture_description || 'N/A',
      deltaText: '—',
      deltaSign: 0,
    },
    numMetric('pH', layerA?.measurements?.chemical?.ph, layerB?.measurements?.chemical?.ph, '', 2),
    numMetric('Organic Carbon', layerA?.measurements?.chemical?.organic_carbon, layerB?.measurements?.chemical?.organic_carbon, '%', 2),
    sandClayRow,
    numMetric('CEC', layerA?.measurements?.chemical?.cec_soil, layerB?.measurements?.chemical?.cec_soil, 'cmolc/kg', 1),
    numMetric('Base Saturation', layerA?.measurements?.chemical?.base_saturation, layerB?.measurements?.chemical?.base_saturation, '%', 0),
    numMetric(awcLabel, awcA, awcB, 'mm', 0),
    {
      label: 'Drainage',
      aText: profileA?.hydrologic_context?.drainage_description || 'N/A',
      bText: profileB?.hydrologic_context?.drainage_description || 'N/A',
      deltaText: '—',
      deltaSign: 0,
    },
    {
      label: 'Root Depth',
      aText: profileA?.land_limitations?.root_depth_description || 'N/A',
      bText: profileB?.land_limitations?.root_depth_description || 'N/A',
      deltaText: '—',
      deltaSign: 0,
    },
  ]

  return (
    <CollapsibleSection title="Site-to-Site Comparison" sessionKey="gse_collapse_compare">
      <div className="flex flex-col gap-2.5 mt-1">
        {/* Controls Header */}
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          {hasSubsoil ? (
            <div className="flex bg-theme-btn-bg rounded-lg p-0.5 border border-theme-btn-border">
              <button
                type="button"
                aria-pressed={horizonIdx === 0}
                onClick={() => setHorizonIdx(0)}
                className={`px-2 py-0.5 rounded-md text-[11px] font-bold cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 ${
                  horizonIdx === 0 ? 'bg-slate-900 text-white dark:bg-teal-500/25 dark:text-teal-200' : 'text-theme-text-muted'
                }`}
              >
                Topsoil (D1)
              </button>
              <button
                type="button"
                aria-pressed={horizonIdx === 1}
                onClick={() => setHorizonIdx(1)}
                className={`px-2 py-0.5 rounded-md text-[11px] font-bold cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 ${
                  horizonIdx === 1 ? 'bg-slate-900 text-white dark:bg-teal-500/25 dark:text-teal-200' : 'text-theme-text-muted'
                }`}
              >
                Subsoil (D2)
              </button>
            </div>
          ) : (
            <span className="text-[11px] font-bold uppercase tracking-wider text-theme-text-muted">
              Topsoil (D1)
            </span>
          )}

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleSwap}
              aria-label="Swap Site A and Site B"
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-theme-btn-bg border border-theme-border text-[11px] font-semibold text-theme-text hover:border-teal-500/40 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
            >
              <ArrowLeftRight className="w-3 h-3" aria-hidden="true" />
              Swap
            </button>
            <button
              type="button"
              onClick={handleUnpin}
              aria-label="Unpin Site A"
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-theme-btn-bg border border-theme-border text-[11px] font-semibold text-theme-text-muted hover:text-red-600 dark:hover:text-red-400 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
            >
              <PinOff className="w-3 h-3" aria-hidden="true" />
              Unpin
            </button>
          </div>
        </div>

        {/* Comparison Table */}
        <div className="overflow-x-auto rounded-lg border border-theme-border">
          <table className="w-full text-left border-collapse text-[11px]">
            <thead>
              <tr className="bg-theme-btn-bg/70 border-b border-theme-border text-theme-text-muted">
                <th className="py-1.5 px-2 font-bold uppercase tracking-wider">Metric</th>
                <th className="py-1.5 px-2 font-bold">
                  <span className="block text-teal-700 dark:text-teal-300">Site A</span>
                  <span className="font-mono text-[10px] font-normal">{coordAStr}</span>
                </th>
                <th className="py-1.5 px-2 font-bold">
                  <span className="block text-sky-700 dark:text-sky-300">Site B</span>
                  <span className="font-mono text-[10px] font-normal">{coordBStr}</span>
                </th>
                <th className="py-1.5 px-2 font-bold text-right">Δ (B−A)</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.label} className="border-b border-theme-border-sec last:border-none">
                  <td className="py-1.5 px-1.5 font-semibold text-theme-text-muted">{row.label}</td>
                  <td className="py-1.5 px-1.5 font-mono text-theme-text">{row.aText}</td>
                  <td className="py-1.5 px-1.5 font-mono text-theme-text">{row.bText}</td>
                  <td
                    className={`py-1.5 px-1.5 font-mono font-bold text-right whitespace-nowrap ${
                      row.deltaSign > 0
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : row.deltaSign < 0
                        ? 'text-amber-700 dark:text-amber-400'
                        : 'text-theme-text-muted'
                    }`}
                  >
                    {row.deltaText}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </CollapsibleSection>
  )
})
SiteComparisonCard.displayName = 'SiteComparisonCard'
