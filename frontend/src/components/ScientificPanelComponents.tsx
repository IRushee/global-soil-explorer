import React from 'react'
import { SoilObservation, Coordinate, SoilProfile, SoilLayer } from '../types'
import { ChevronDown, ChevronRight } from 'lucide-react'

// Reusable Collapsible Section Wrapper
interface CollapsibleSectionProps {
  title: string
  sessionKey: string
  children: React.ReactNode
}

export const CollapsibleSection: React.FC<CollapsibleSectionProps> = ({
  title,
  sessionKey,
  children
}) => {
  const [collapsed, setCollapsed] = React.useState(() => {
    return sessionStorage.getItem(sessionKey) === 'true'
  })

  const toggleCollapse = (e: React.MouseEvent) => {
    e.stopPropagation()
    const newVal = !collapsed
    setCollapsed(newVal)
    sessionStorage.setItem(sessionKey, String(newVal))
  }

  return (
    <div 
      className={`bg-theme-card border border-theme-border rounded-xl transition-all duration-200 hover-float flex flex-col ${
        collapsed ? 'p-2 px-3 gap-0' : 'p-3 gap-2.5 shadow-premium'
      }`}
    >
      {/* Standardized Header - Height reduced when collapsed, title clearly visible */}
      <div 
        onClick={toggleCollapse}
        className="flex items-center justify-between cursor-pointer select-none group py-0.5"
      >
        <h2 className="text-[12px] font-black text-theme-text-muted uppercase tracking-wider block group-hover:text-theme-text transition-colors">
          {title}
        </h2>
        <span className="p-0.5 rounded text-theme-text-muted group-hover:text-theme-text transition-colors flex items-center justify-center shrink-0">
          {collapsed ? (
            <ChevronRight className="w-4 h-4 stroke-[2] text-stone-900 dark:text-slate-200 transition-transform" />
          ) : (
            <ChevronDown className="w-4 h-4 stroke-[2] text-stone-900 dark:text-slate-200 transition-transform" />
          )}
        </span>
      </div>

      {/* Content Area with smooth transition */}
      <div className={`transition-all duration-200 ${collapsed ? 'max-h-0 overflow-hidden opacity-0' : 'max-h-[1500px] opacity-100'}`}>
        {children}
      </div>
    </div>
  )
}

// 1. ObservationSummary
interface ObservationSummaryProps {
  observation: SoilObservation
  selectedCoordinate: Coordinate
  datasetId: string
}

export const ObservationSummary: React.FC<ObservationSummaryProps> = ({
  observation,
  selectedCoordinate,
  datasetId,
}) => {
  const profileCount = observation.profiles?.length || 0
  const metadata = observation.metadata
  const coverage = metadata?.coverage_description || 'Global Coverage'
  const version = metadata?.dataset_version || 'v2.0'
  const source = metadata?.source || 'HWSD'
  const library = metadata?.library
  const coverageCode = metadata?.codes?.coverage

  const formatLatitude = (lat: number) => {
    const suffix = lat >= 0 ? 'N' : 'S'
    return `${Math.abs(lat).toFixed(6)}° ${suffix}`
  }

  const formatLongitude = (lon: number) => {
    const suffix = lon >= 0 ? 'E' : 'W'
    return `${Math.abs(lon).toFixed(6)}° ${suffix}`
  }

  return (
    <CollapsibleSection title="Observation & Dataset Info" sessionKey="gse_collapse_obs">
      <div className="flex flex-col gap-3.5 mt-1">
        {/* Coordinates Row */}
        <div className="flex gap-4 items-center">
          <div className="flex-1">
            <span className="text-[12px] text-theme-text-muted font-extrabold uppercase tracking-wider block mb-0.5">Latitude</span>
            <span className="font-mono text-[13px] font-bold text-theme-text">{formatLatitude(selectedCoordinate.latitude)}</span>
          </div>
          <div className="flex-1 border-l border-theme-border pl-4">
            <span className="text-[12px] text-theme-text-muted font-extrabold uppercase tracking-wider block mb-0.5">Longitude</span>
            <span className="font-mono text-[13px] font-bold text-theme-text">{formatLongitude(selectedCoordinate.longitude)}</span>
          </div>
        </div>

        {/* Dataset Info List */}
        <div className="flex flex-col gap-1.5 text-[13px] pt-2 border-t border-theme-border">
          <div className="flex justify-between items-center py-0.5">
            <span className="text-theme-text-muted text-[12px] uppercase font-bold tracking-wider">Dataset</span>
            <span className="font-bold text-theme-text uppercase text-[13px]">{datasetId.replace('_', ' ')} (v{version})</span>
          </div>
          {library && (
            <div className="flex justify-between items-center py-0.5">
              <span className="text-theme-text-muted text-[12px] uppercase font-bold tracking-wider">Methodology</span>
              <span className="font-semibold text-theme-text text-[13px]">{library}</span>
            </div>
          )}
          <div className="flex justify-between items-center py-0.5">
            <span className="text-theme-text-muted text-[12px] uppercase font-bold tracking-wider">Source</span>
            <span className="font-semibold text-theme-text italic text-[13px]">{source}</span>
          </div>
          <div className="flex justify-between items-center py-0.5">
            <span className="text-theme-text-muted text-[12px] uppercase font-bold tracking-wider">Profiles Found</span>
            <span className="font-bold text-theme-text text-[13px]">{profileCount} {profileCount === 1 ? 'profile' : 'profiles'}</span>
          </div>
        </div>

        {/* Dynamic Scientific Metadata Tags */}
        <div className="flex flex-col gap-1.5 pt-1">
          <div className="flex items-center justify-between text-[12px]">
            <span className="font-bold text-slate-800 dark:text-theme-text-muted uppercase tracking-wider">Coverage Region</span>
            <span className="font-extrabold text-slate-900 dark:text-theme-text">{coverage}</span>
          </div>
          {library && (
            <div className="flex items-center justify-between text-[12px]">
              <span className="font-bold text-slate-800 dark:text-theme-text-muted uppercase tracking-wider">Taxonomic Library</span>
              <span className="font-extrabold text-slate-900 dark:text-theme-text">{library}</span>
            </div>
          )}
          {coverageCode && (
            <div className="flex items-center justify-between text-[12px]">
              <span className="font-bold text-slate-800 dark:text-theme-text-muted uppercase tracking-wider">Spatial Coverage Code</span>
              <span className="font-mono font-black text-slate-900 dark:text-theme-text">{coverageCode}</span>
            </div>
          )}

          {/* Reference Identifiers */}
          {metadata?.reference_identifiers && metadata.reference_identifiers.length > 0 && (
            <div className="flex flex-col gap-1 mt-1">
              <span className="text-[12px] font-bold text-slate-800 dark:text-theme-text-muted uppercase tracking-wider">Reference Keys</span>
              <div className="flex flex-wrap gap-1">
                {metadata.reference_identifiers.map(([key, val], idx) => (
                  <div key={idx} className="px-1.5 py-0.5 bg-slate-100 dark:bg-theme-btn-bg border border-slate-200 dark:border-theme-border rounded-lg text-[12px] font-mono flex gap-1 items-center select-all">
                    <span className="text-slate-800 dark:text-theme-text-muted text-[12px] uppercase font-sans font-extrabold">{key}:</span>
                    <span className="text-slate-900 dark:text-teal-300 font-bold">{val}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </CollapsibleSection>
  )
}

// 2. ProfileSelector
interface ProfileSelectorProps {
  profiles: SoilProfile[]
  activeIndex: number
  onChange: (index: number) => void
}

export const ProfileSelector: React.FC<ProfileSelectorProps> = ({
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
                onClick={() => onChange(idx)}
                className={`relative flex items-center justify-between px-3 py-2 rounded-lg transition-all duration-200 cursor-pointer overflow-hidden group hover:scale-[1.01] active:scale-[0.99] ${
                  isActive
                    ? 'bg-slate-900 text-white font-extrabold border border-slate-900 shadow-md dark:bg-teal-500/25 dark:text-teal-200 dark:border-teal-400'
                    : 'bg-theme-card border border-theme-border text-theme-btn-text hover:text-theme-text hover:bg-theme-btn-bg/70'
                }`}
              >
                {/* Background Composition Share Bar */}
                {shareVal !== null && (
                  <div
                    style={{ width: `${shareVal}%` }}
                    className={`absolute left-0 top-0 bottom-0 pointer-events-none transition-all duration-300 opacity-15 ${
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
}

// 3. ScientificPropertyTable
interface ScientificPropertyTableProps {
  layer: SoilLayer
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
  bs: {
    label: 'Base Saturation',
    definition: 'The percentage of the soil exchange complex occupied by basic nutrients (Ca, Mg, K, Na) instead of acidic ions (H, Al).',
    significance: 'High base saturation (>50%) indicates highly fertile, non-acidic soil with abundant nutrients for plants.',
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

export const ScientificPropertyTable: React.FC<ScientificPropertyTableProps> = ({ layer }) => {
  const [selectedProp, setSelectedProp] = React.useState<string | null>(null)

  const getPropertyValue = (layer: any, path: string[], fallbackName: string): { value: number | null; unit: string } => {
    let current = layer
    for (const key of path) {
      if (current && typeof current === 'object') {
        current = current[key]
      } else {
        current = undefined
        break
      }
    }
    if (current !== undefined && current !== null) {
      const unit = layer.properties?.find((p: any) => p.property_type.toLowerCase() === fallbackName.toLowerCase())?.unit || ''
      return { value: current as number, unit }
    }
    const prop = layer.properties?.find((p: any) => p.property_type.toLowerCase() === fallbackName.toLowerCase())
    if (prop) {
      return { value: prop.value, unit: prop.unit }
    }
    return { value: null, unit: '' }
  }

  // Physical Properties
  const sand = getPropertyValue(layer, ['measurements', 'physical', 'sand'], 'sand')
  const silt = getPropertyValue(layer, ['measurements', 'physical', 'silt'], 'silt')
  const clay = getPropertyValue(layer, ['measurements', 'physical', 'clay'], 'clay')
  const coarse = getPropertyValue(layer, ['measurements', 'physical', 'coarse_fragments'], 'coarse_fragments')
  const bd = getPropertyValue(layer, ['measurements', 'physical', 'bulk_density'], 'bulk_density')
  const rbd = getPropertyValue(layer, ['measurements', 'physical', 'ref_bulk_density'], 'ref_bulk_density')

  // Chemical Properties
  const ph = getPropertyValue(layer, ['measurements', 'chemical', 'ph'], 'ph')
  const oc = getPropertyValue(layer, ['measurements', 'chemical', 'organic_carbon'], 'organic_carbon')
  const tn = getPropertyValue(layer, ['measurements', 'chemical', 'total_nitrogen'], 'total_nitrogen')
  const cn = getPropertyValue(layer, ['measurements', 'chemical', 'cn_ratio'], 'cn_ratio')
  const cecSoil = getPropertyValue(layer, ['measurements', 'chemical', 'cec_soil'], 'cec_soil')
  const cecClay = getPropertyValue(layer, ['measurements', 'chemical', 'cec_clay'], 'cec_clay')
  const bs = getPropertyValue(layer, ['measurements', 'chemical', 'base_saturation'], 'base_saturation')
  const ec = getPropertyValue(layer, ['measurements', 'chemical', 'electrical_conductivity'], 'electrical_conductivity')
  const caco3 = getPropertyValue(layer, ['measurements', 'chemical', 'calcium_carbonate'], 'calcium_carbonate')
  const gypsum = getPropertyValue(layer, ['measurements', 'chemical', 'gypsum'], 'gypsum')

  // Hydraulic Properties
  const awc = getPropertyValue(layer, ['measurements', 'hydraulic', 'available_water_capacity'], 'available_water_capacity')

  const formatVal = (v: number | null, unit: string) => {
    if (v === null) return 'N/A'
    return `${v.toFixed(2)}${unit ? ' ' + unit : ''}`
  }

  const rows: {
    key: string
    label: string
    value: number | null
    unit: string
    formatter?: (v: number | null, u: string) => string
  }[] = [
    { key: 'bd', label: 'Bulk Density', value: bd.value, unit: bd.unit || 'g/cm³' },
    { key: 'rbd', label: 'Reference Bulk Density', value: rbd.value, unit: rbd.unit || 'g/cm³' },
    { key: 'coarse', label: 'Coarse Fragments', value: coarse.value, unit: coarse.unit || '%' },
    { key: 'awc', label: 'Available Water Capacity', value: awc.value, unit: awc.unit || '%' },
    { key: 'ph', label: 'pH (H₂O)', value: ph.value, unit: '', formatter: (v: number | null, _u: string) => v !== null ? v.toFixed(2) : 'N/A' },
    { key: 'oc', label: 'Organic Carbon', value: oc.value, unit: oc.unit || '%' },
    { key: 'tn', label: 'Total Nitrogen', value: tn.value, unit: tn.unit || '%' },
    { key: 'cn', label: 'C/N Ratio', value: cn.value, unit: cn.unit },
    { key: 'cecSoil', label: 'CEC Soil', value: cecSoil.value, unit: cecSoil.unit || 'cmol/kg' },
    { key: 'cecClay', label: 'CEC Clay', value: cecClay.value, unit: cecClay.unit || 'cmol/kg' },
    { key: 'bs', label: 'Base Saturation', value: bs.value, unit: bs.unit || '%' },
    { key: 'ec', label: 'Electrical Conductivity (EC)', value: ec.value, unit: ec.unit || 'dS/m' },
    { key: 'caco3', label: 'Calcium Carbonate', value: caco3.value, unit: caco3.unit || '%' },
    { key: 'gypsum', label: 'Gypsum', value: gypsum.value, unit: gypsum.unit || '%' },
  ]

  return (
    <div className="flex flex-col gap-3 select-none mt-1">
      {/* Texture Display */}
      {(sand.value !== null || silt.value !== null || clay.value !== null) && (
        <div className="flex flex-col gap-1 pb-1.5 border-b border-theme-border-sec">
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
          <div className="flex justify-between text-[12px] font-mono text-theme-text-muted">
            <span
              onClick={() => setSelectedProp(selectedProp === 'sand' ? null : 'sand')}
              className={`flex items-center gap-1.5 px-1 py-0.5 rounded cursor-pointer hover:bg-theme-btn-bg/50 transition-colors ${
                selectedProp === 'sand' ? 'bg-amber-500/10 text-amber-500 font-bold' : ''
              }`}
            >
              <span className="w-1.5 h-1.5 rounded-full bg-amber-500 inline-block"></span>
              Sand: {sand.value !== null ? `${sand.value.toFixed(1)}%` : 'N/A'}
            </span>
            <span
              onClick={() => setSelectedProp(selectedProp === 'silt' ? null : 'silt')}
              className={`flex items-center gap-1.5 px-1 py-0.5 rounded cursor-pointer hover:bg-theme-btn-bg/50 transition-colors ${
                selectedProp === 'silt' ? 'bg-slate-400/10 text-slate-650 dark:text-slate-300 font-bold' : ''
              }`}
            >
              <span className="w-1.5 h-1.5 rounded-full bg-slate-400 inline-block"></span>
              Silt: {silt.value !== null ? `${silt.value.toFixed(1)}%` : 'N/A'}
            </span>
            <span
              onClick={() => setSelectedProp(selectedProp === 'clay' ? null : 'clay')}
              className={`flex items-center gap-1.5 px-1 py-0.5 rounded cursor-pointer hover:bg-theme-btn-bg/50 transition-colors ${
                selectedProp === 'clay' ? 'bg-red-500/10 text-red-500 font-bold' : ''
              }`}
            >
              <span className="w-1.5 h-1.5 rounded-full bg-red-500 inline-block"></span>
              Clay: {clay.value !== null ? `${clay.value.toFixed(1)}%` : 'N/A'}
            </span>
          </div>
        </div>
      )}

      {/* Tight single column parameters list */}
      <div className="flex flex-col gap-1 text-[13px] leading-relaxed">
        {rows.map((row) => {
          const isSelected = selectedProp === row.key
          return (
            <div
              key={row.key}
              onClick={() => setSelectedProp(isSelected ? null : row.key)}
              className={`flex justify-between cursor-pointer hover:bg-theme-btn-bg/50 px-2 py-1 rounded transition-all ${
                isSelected
                  ? 'bg-slate-900 text-white font-extrabold border-l-4 border-teal-400 shadow-sm dark:bg-teal-500/25 dark:text-teal-200 dark:border-l-4 dark:border-teal-400'
                  : 'text-theme-text-sec'
              }`}
              title={`Click to explain ${row.label}`}
            >
              <span className={isSelected ? 'text-white font-extrabold dark:text-teal-200' : 'text-theme-text-muted font-semibold'}>
                {row.label}
              </span>
              <span className={`font-mono font-bold ${isSelected ? 'text-white dark:text-teal-200' : 'text-theme-text'}`}>
                {row.formatter ? row.formatter(row.value, row.unit) : formatVal(row.value, row.unit)}
              </span>
            </div>
          )
        })}
      </div>

      {/* Interactive Glossary Detail Card - Shaded background removed, matching normal layout styling */}
      {selectedProp && PROPERTY_DEFINITIONS[selectedProp] ? (
        <div className="mt-1.5 p-3 border border-theme-border rounded-xl bg-theme-bg/20 text-[13px] leading-relaxed transition-all duration-200 shadow-premium">
          <div className="flex justify-between items-center mb-1 border-b border-theme-border pb-0.5">
            <span className="font-extrabold text-slate-900 dark:text-teal-300 text-[12px] uppercase tracking-wider">
              {PROPERTY_DEFINITIONS[selectedProp].label}
            </span>
            <button
              onClick={() => setSelectedProp(null)}
              className="text-[12px] text-theme-text-muted hover:text-theme-text cursor-pointer font-bold"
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
      ) : (
        <div className="mt-0.5 text-center text-[13px] text-theme-text-muted italic select-none">
          💡 Tip: Click any row or texture label to view its scientific explanation.
        </div>
      )}
    </div>
  )
}

// 4. LayerList
interface LayerListProps {
  layers: SoilLayer[]
  activeLayerIndex: number | null
  onLayerSelect: (index: number | null) => void
}

export const LayerList: React.FC<LayerListProps> = ({
  layers,
  activeLayerIndex,
  onLayerSelect,
}) => {
  if (!layers || layers.length === 0) {
    return (
      <div className="bg-theme-card border border-theme-border p-3.5 rounded-xl select-none text-[13px] text-theme-text-muted italic">
        No depth layers available.
      </div>
    )
  }

  const selectedLayer = activeLayerIndex !== null ? layers[activeLayerIndex] : null

  return (
    <CollapsibleSection title="Soil Profile & Depth Horizons" sessionKey="gse_collapse_layers">
      <div className="flex flex-col gap-3 mt-1.5">
        {/* Depth Horizon Single-Row Selector */}
        <div className="flex flex-col gap-1.5">
          <div className="flex justify-between items-center">
            <span className="text-[12px] font-black text-theme-text-muted uppercase tracking-wider block">
              Select Horizon Depth
            </span>
            <span className="text-[11px] font-mono text-slate-900 dark:text-teal-300 font-extrabold uppercase tracking-wider">
              {layers.length} Horizons
            </span>
          </div>
          <div className="flex flex-wrap justify-center items-center gap-1.5 w-full">
            {layers.map((layer: SoilLayer, idx: number) => {
              const isActive = idx === activeLayerIndex
              return (
                <button
                  key={idx}
                  onClick={() => onLayerSelect(isActive ? null : idx)}
                  className={`py-1.5 px-2.5 rounded-lg border text-center transition-all duration-200 cursor-pointer select-none font-mono text-[12px] whitespace-nowrap hover:scale-[1.02] active:scale-[0.98] ${
                    isActive
                      ? 'bg-slate-900 text-white border-slate-900 font-extrabold shadow-md ring-1 ring-slate-900 dark:bg-teal-500/25 dark:border-teal-400 dark:text-teal-200 dark:ring-teal-400/50'
                      : 'bg-theme-btn-bg border-theme-border text-theme-text hover:text-slate-900 dark:hover:text-teal-300 hover:bg-theme-btn-bg/80 font-semibold'
                  }`}
                  title={`Horizon ${layer.top_depth_cm} to ${layer.bottom_depth_cm} cm`}
                >
                  {layer.top_depth_cm}-{layer.bottom_depth_cm} <span className="text-[10px] font-sans font-normal opacity-85">cm</span>
                </button>
              )
            })}
          </div>
        </div>

        {/* Property Table */}
        {selectedLayer ? (
          <div className="transition-all duration-200 ease-in-out">
            <ScientificPropertyTable layer={selectedLayer} />
          </div>
        ) : (
          <div className="text-center py-5 border border-dashed border-theme-border rounded-xl text-[12px] text-theme-text-muted italic bg-theme-panel/40 select-none">
            👆 Select a depth button above to explore scientific measurements.
          </div>
        )}
      </div>
    </CollapsibleSection>
  )
}

// 5. ClassificationCard
interface ClassificationCardProps {
  profile: SoilProfile
}

export const ClassificationCard: React.FC<ClassificationCardProps> = ({ profile }) => {
  const classification = profile.classification
  const hydro = profile.hydrologic_context
  const limitations = profile.land_limitations

  return (
    <CollapsibleSection title="Soil Classification & Context" sessionKey="gse_collapse_class">
      <div className="flex flex-col gap-3 mt-1.5">
        {/* Taxonomy Section */}
        <div className="flex flex-col gap-3">
          {/* Main Taxonomic Name and Symbol Code with prominent emphasis */}
          <div className="flex items-start justify-between gap-3 pb-1.5 border-b border-theme-border-sec">
            <div className="flex flex-col gap-0.5">
              <span className="text-[12px] text-theme-text-muted font-bold uppercase tracking-wider">Taxonomic Name</span>
              <div className="text-theme-text font-black text-[13px] select-all leading-normal">{classification.class_name}</div>
            </div>
            {classification.codes.class_symbol && (
              <div className="flex flex-col items-end gap-0.5">
                <span className="text-[12px] text-theme-text-muted font-bold uppercase tracking-wider">Symbol</span>
                <span className="px-2 py-0.5 bg-slate-100 dark:bg-teal-500/10 text-slate-900 dark:text-teal-300 font-mono font-bold text-[12px] rounded-lg border border-slate-300 dark:border-teal-500/25">{classification.codes.class_symbol}</span>
              </div>
            )}
          </div>

          {/* Sub-standards Justified list */}
          <div className="flex flex-col gap-1.5 text-[13px]">
            {classification.taxonomy_standard && (
              <div className="flex justify-between items-center py-0.5">
                <span className="text-theme-text-muted text-[12px] uppercase font-bold tracking-wider">Standard</span>
                <span className="font-semibold text-theme-text text-right">{classification.taxonomy_standard}</span>
              </div>
            )}
            {classification.wrb4_name && (
              <div className="flex justify-between items-center py-0.5">
                <span className="text-theme-text-muted text-[12px] uppercase font-bold tracking-wider">WRB 2022 (4th Ed)</span>
                <span className="font-semibold text-theme-text text-right">{classification.wrb4_name}</span>
              </div>
            )}
            {classification.wrb2_name && (
              <div className="flex justify-between items-center py-0.5">
                <span className="text-theme-text-muted text-[12px] uppercase font-bold tracking-wider">WRB 2006 (2nd Ed)</span>
                <span className="font-semibold text-theme-text text-right">{classification.wrb2_name}</span>
              </div>
            )}
            {classification.fao90_name && (
              <div className="flex justify-between items-center py-0.5">
                <span className="text-theme-text-muted text-[12px] uppercase font-bold tracking-wider">FAO 1990</span>
                <span className="font-semibold text-theme-text text-right">{classification.fao90_name}</span>
              </div>
            )}
            {classification.wrb_phase_name && (
              <div className="flex justify-between items-center py-0.5">
                <span className="text-theme-text-muted text-[12px] uppercase font-bold tracking-wider">WRB Phase</span>
                <span className="font-semibold text-theme-text text-right">{classification.wrb_phase_name}</span>
              </div>
            )}
          </div>
        </div>

        {/* Hydrology Section */}
        {hydro && (
          <div className="flex flex-col gap-1.5 pt-2 border-t border-theme-border-sec">
            <h3 className="text-[12px] text-theme-text-muted font-extrabold uppercase tracking-wider mb-0.5">Hydrologic Context</h3>
            <div className="flex flex-col gap-1 text-[13px]">
              {hydro.drainage_description && (
                <div className="flex justify-between items-center py-0.5">
                  <span className="text-theme-text-muted text-[12px] uppercase font-bold tracking-wider">Drainage Class</span>
                  <span className="font-semibold text-theme-text text-right">{hydro.drainage_description}</span>
                </div>
              )}
              {hydro.water_regime_description && (
                <div className="flex justify-between items-center py-0.5">
                  <span className="text-theme-text-muted text-[12px] uppercase font-bold tracking-wider">Water Regime</span>
                  <span className="font-semibold text-theme-text text-right">{hydro.water_regime_description}</span>
                </div>
              )}
              {hydro.impermeable_layer_description && (
                <div className="flex justify-between items-center py-0.5">
                  <span className="text-theme-text-muted text-[12px] uppercase font-bold tracking-wider">Impermeable Horizon</span>
                  <span className="font-semibold text-theme-text text-right">{hydro.impermeable_layer_description}</span>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Land Limitations Section */}
        {limitations && (
          <div className="flex flex-col gap-1.5 pt-2 border-t border-theme-border-sec">
            <h3 className="text-[12px] text-theme-text-muted font-extrabold uppercase tracking-wider mb-0.5">Limiting Factors</h3>
            <div className="flex flex-col gap-1 text-[13px]">
              {limitations.root_depth_description && (
                <div className="flex justify-between items-center py-0.5">
                  <span className="text-theme-text-muted text-[12px] uppercase font-bold tracking-wider">Root Depth Limit</span>
                  <span className="font-semibold text-theme-text text-right">{limitations.root_depth_description}</span>
                </div>
              )}
              {limitations.root_obstacles_description && (
                <div className="flex justify-between items-center py-0.5">
                  <span className="text-theme-text-muted text-[12px] uppercase font-bold tracking-wider">Root Obstacles</span>
                  <span className="font-semibold text-theme-text text-right">{limitations.root_obstacles_description}</span>
                </div>
              )}
              {limitations.phase1_description && (
                <div className="flex justify-between items-center py-0.5">
                  <span className="text-theme-text-muted text-[12px] uppercase font-bold tracking-wider">Phase 1</span>
                  <span className="font-semibold text-theme-text text-right">{limitations.phase1_description}</span>
                </div>
              )}
              {limitations.phase2_description && (
                <div className="flex justify-between items-center py-0.5">
                  <span className="text-theme-text-muted text-[12px] uppercase font-bold tracking-wider">Phase 2</span>
                  <span className="font-semibold text-theme-text text-right">{limitations.phase2_description}</span>
                </div>
              )}
              {limitations.additional_property_description && (
                <div className="flex justify-between items-center py-0.5">
                  <span className="text-theme-text-muted text-[12px] uppercase font-bold tracking-wider">Additional limitation</span>
                  <span className="font-semibold text-theme-text text-right">{limitations.additional_property_description}</span>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </CollapsibleSection>
  )
}
