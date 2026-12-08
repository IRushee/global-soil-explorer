import { SoilLayer, SoilObservation, SoilProfile } from '../types'

export interface SoilConstraintFlag {
  id: string
  label: string
  severity: 'warn' | 'info'
  detail: string
}

export interface ProfileAnalyticsSummary {
  socStock30CmTHA: number | null
  socStockProfileTHA: number | null
  profileDepthCm: number | null
  constraints: SoilConstraintFlag[]
}

function getNum(val: unknown): number | null {
  return typeof val === 'number' && Number.isFinite(val) ? val : null
}

/**
 * Compute Soil Organic Carbon stock (t C/ha) using standard FAO GSOC formula:
 * SOC_stock = sum((OC% / 100) * BD(g/cm3) * thickness(cm) * (1 - CF%/100) * 100)
 * over the [0, maxDepthCm] depth interval. Uses 0% coarse fragments if unreported.
 */
export function computeSocStockTHA(layers: SoilLayer[], maxDepthCm = 200): number | null {
  if (!layers || layers.length === 0) return null
  let total = 0
  let contributed = false

  for (const layer of layers) {
    if (layer.top_depth_cm >= maxDepthCm) continue
    const clippedBottom = Math.min(layer.bottom_depth_cm, maxDepthCm)
    const thicknessCm = clippedBottom - layer.top_depth_cm
    if (thicknessCm <= 0) continue

    const oc = getNum(layer.measurements?.chemical?.organic_carbon)
    const bd =
      getNum(layer.measurements?.physical?.bulk_density) ??
      getNum(layer.measurements?.physical?.ref_bulk_density)
    if (oc === null || bd === null || oc < 0 || bd <= 0) continue

    const cf = Math.min(100, Math.max(0, getNum(layer.measurements?.physical?.coarse_fragments) ?? 0))
    // (oc/100) * bd(t/m3) * (thickness/100 m) * (1 - cf/100) * 10000 m2/ha = oc * bd * thickness * (1 - cf/100)
    total += oc * bd * thicknessCm * (1 - cf / 100)
    contributed = true
  }

  return contributed ? Number(total.toFixed(1)) : null
}

/** Derive deterministic soil health/engineering constraints strictly from observed HWSD horizon values. */
export function computeProfileAnalytics(profile?: SoilProfile | null): ProfileAnalyticsSummary {
  const layers = profile?.layers || []
  if (layers.length === 0) {
    return { socStock30CmTHA: null, socStockProfileTHA: null, profileDepthCm: null, constraints: [] }
  }

  const top = layers[0]
  const profileDepthCm = layers[layers.length - 1].bottom_depth_cm
  const socStock30CmTHA = computeSocStockTHA(layers, 30)
  const socStockProfileTHA = computeSocStockTHA(layers, 200)

  const constraints: SoilConstraintFlag[] = []
  const ph = getNum(top.measurements?.chemical?.ph)
  const ec = getNum(top.measurements?.chemical?.electrical_conductivity)
  const esp = getNum(top.measurements?.chemical?.esp)
  const awc = getNum(top.measurements?.hydraulic?.available_water_capacity)
  const clay = getNum(top.measurements?.physical?.clay)

  if (ph !== null && ph < 5.5) {
    constraints.push({ id: 'acidic', label: 'Acidic Topsoil', severity: 'warn', detail: `pH ${ph.toFixed(1)} (< 5.5)` })
  } else if (ph !== null && ph > 8.2) {
    constraints.push({ id: 'alkaline', label: 'Strongly Alkaline', severity: 'warn', detail: `pH ${ph.toFixed(1)} (> 8.2)` })
  }
  if (ec !== null && ec >= 4) {
    constraints.push({ id: 'saline', label: 'Saline Risk', severity: 'warn', detail: `EC ${ec.toFixed(1)} dS/m (>= 4)` })
  }
  if (esp !== null && esp >= 15) {
    constraints.push({ id: 'sodic', label: 'Sodic Soil', severity: 'warn', detail: `ESP ${esp.toFixed(1)}% (>= 15%)` })
  }
  if (profileDepthCm < 50) {
    constraints.push({ id: 'shallow', label: 'Shallow Profile', severity: 'warn', detail: `${profileDepthCm} cm rootable depth` })
  }
  if (awc !== null && awc < 100) {
    constraints.push({ id: 'low-awc', label: 'Low AWC', severity: 'info', detail: `${Math.round(awc)} mm/m (< 100 mm)` })
  }
  if (clay !== null && clay >= 45) {
    constraints.push({ id: 'heavy-clay', label: 'High Clay', severity: 'info', detail: `${clay.toFixed(0)}% clay topsoil` })
  }

  return { socStock30CmTHA, socStockProfileTHA, profileDepthCm, constraints }
}

const HORIZON_MAP: Record<string, number> = { D1: 0, D2: 1, D3: 2, D4: 3, D5: 4, D6: 5, D7: 6 }

export interface WeightedIntervalSummary {
  maxDepthCm: number
  ph: number | null
  oc: number | null
  sand: number | null
  silt: number | null
  clay: number | null
  bd: number | null
  cec: number | null
}

/**
 * Compute thickness-weighted agronomic means over [0, maxDepthCm] (e.g. 0-30 cm topsoil,
 * 0-100 cm root zone), clipping partial horizons cleanly across D1..D7 boundaries.
 */
export function computeWeightedIntervalSummary(
  layers: SoilLayer[],
  maxDepthCm: number
): WeightedIntervalSummary {
  const empty: WeightedIntervalSummary = {
    maxDepthCm,
    ph: null,
    oc: null,
    sand: null,
    silt: null,
    clay: null,
    bd: null,
    cec: null,
  }
  if (!layers || layers.length === 0 || maxDepthCm <= 0) return empty

  type MetricKey = keyof Omit<WeightedIntervalSummary, 'maxDepthCm'>
  const acc: Record<MetricKey, { sum: number; w: number }> = {
    ph: { sum: 0, w: 0 },
    oc: { sum: 0, w: 0 },
    sand: { sum: 0, w: 0 },
    silt: { sum: 0, w: 0 },
    clay: { sum: 0, w: 0 },
    bd: { sum: 0, w: 0 },
    cec: { sum: 0, w: 0 },
  }

  for (const layer of layers) {
    if (layer.top_depth_cm >= maxDepthCm) continue
    const thickness = Math.min(layer.bottom_depth_cm, maxDepthCm) - layer.top_depth_cm
    if (thickness <= 0) continue

    const vals: Record<MetricKey, number | null> = {
      ph: getNum(layer.measurements?.chemical?.ph),
      oc: getNum(layer.measurements?.chemical?.organic_carbon),
      sand: getNum(layer.measurements?.physical?.sand),
      silt: getNum(layer.measurements?.physical?.silt),
      clay: getNum(layer.measurements?.physical?.clay),
      bd:
        getNum(layer.measurements?.physical?.bulk_density) ??
        getNum(layer.measurements?.physical?.ref_bulk_density),
      cec: getNum(layer.measurements?.chemical?.cec_soil),
    }

    ;(Object.keys(vals) as MetricKey[]).forEach((key) => {
      const v = vals[key]
      if (v !== null) {
        acc[key].sum += v * thickness
        acc[key].w += thickness
      }
    })
  }

  const finish = (key: MetricKey, digits: number): number | null => {
    const { sum, w } = acc[key]
    return w > 0 ? Number((sum / w).toFixed(digits)) : null
  }

  return {
    maxDepthCm,
    ph: finish('ph', 2),
    oc: finish('oc', 2),
    sand: finish('sand', 1),
    silt: finish('silt', 1),
    clay: finish('clay', 1),
    bd: finish('bd', 2),
    cec: finish('cec', 1),
  }
}

/**
 * Interpolate a numeric value into 0..100% along evenly spaced CSS gradient color stops.
 * Matches MapLibre `interpolate` breaks used in `makeContinuousLayer`.
 */
export function computeLegendStopPosition(value: number, stops: number[]): number | null {
  if (!Number.isFinite(value) || !stops || stops.length < 2) return null
  if (value <= stops[0]) return 0
  const last = stops.length - 1
  if (value >= stops[last]) return 100

  for (let i = 0; i < last; i++) {
    const a = stops[i]
    const b = stops[i + 1]
    if (value >= a && value <= b) {
      const frac = b > a ? (value - a) / (b - a) : 0
      return Number((((i + frac) / last) * 100).toFixed(2))
    }
  }
  return null
}

/** Resolve the active site's value for any registered HWSD overlay at the current horizon. */
export function resolveObservationOverlayValue(
  obs: SoilObservation | null,
  layerId: string,
  horizonId: string,
  profileIndex = 0
): { numericValue: number | null; display: string | null; categoryMatch?: string | null } {
  if (!obs || !obs.profiles || obs.profiles.length === 0) {
    return { numericValue: null, display: null }
  }
  const prof = obs.profiles[profileIndex] ?? obs.profiles[0]
  const layers = prof?.layers || []
  const idx = HORIZON_MAP[horizonId] ?? 0
  const layer = layers[idx] ?? layers[0]

  const continuousGetters: Record<string, () => [number | null, string]> = {
    hwsd_sand: () => [getNum(layer?.measurements?.physical?.sand), '%'],
    hwsd_silt: () => [getNum(layer?.measurements?.physical?.silt), '%'],
    hwsd_clay: () => [getNum(layer?.measurements?.physical?.clay), '%'],
    hwsd_bd: () => [getNum(layer?.measurements?.physical?.bulk_density), ' g/cm³'],
    hwsd_coarse: () => [getNum(layer?.measurements?.physical?.coarse_fragments), '%'],
    hwsd_awc: () => [getNum(layer?.measurements?.hydraulic?.available_water_capacity), ' mm'],
    hwsd_ph: () => [getNum(layer?.measurements?.chemical?.ph), ''],
    hwsd_oc: () => [getNum(layer?.measurements?.chemical?.organic_carbon), '%'],
    hwsd_total_n: () => [getNum(layer?.measurements?.chemical?.total_nitrogen), ' g/kg'],
    hwsd_cec: () => [getNum(layer?.measurements?.chemical?.cec_soil), ' cmolc/kg'],
    hwsd_bs: () => [getNum(layer?.measurements?.chemical?.base_saturation), '%'],
    hwsd_ec: () => [getNum(layer?.measurements?.chemical?.electrical_conductivity), ' dS/m'],
    hwsd_caco3: () => [getNum(layer?.measurements?.chemical?.calcium_carbonate), '%'],
    hwsd_gypsum: () => [getNum(layer?.measurements?.chemical?.gypsum), '%'],
    hwsd_esp: () => [getNum(layer?.measurements?.chemical?.esp), '%'],
    hwsd_share: () => [getNum(prof?.composition_share), '%'],
  }

  const getter = continuousGetters[layerId]
  if (getter) {
    const [val, unit] = getter()
    if (val === null) return { numericValue: null, display: null }
    const formatted = Number.isInteger(val) ? `${val}${unit}` : `${val.toFixed(1)}${unit}`
    return { numericValue: val, display: formatted }
  }

  switch (layerId) {
    case 'hwsd_texture_usda': {
      const code = getNum(layer?.texture?.codes?.usda_texture)
      const label = layer?.texture?.usda_texture_description ?? null
      return { numericValue: code, display: label, categoryMatch: label }
    }
    case 'hwsd_texture': {
      const label = layer?.texture?.usda_texture_description ?? null
      return { numericValue: null, display: label, categoryMatch: label }
    }
    case 'hwsd_wrb': {
      const wrb = prof?.classification?.wrb2_name || prof?.classification?.class_name || null
      return { numericValue: null, display: wrb, categoryMatch: wrb }
    }
    case 'hwsd_drainage': {
      const dr = prof?.hydrologic_context?.drainage_description ?? null
      return { numericValue: null, display: dr, categoryMatch: dr }
    }
    case 'hwsd_root_depth': {
      const code = getNum(prof?.land_limitations?.codes?.root_depth)
      const desc = prof?.land_limitations?.root_depth_description ?? null
      return { numericValue: code, display: desc, categoryMatch: desc }
    }
    case 'hwsd_koppen': {
      const koppen = obs.environmental_context?.koppen_climate ?? null
      return { numericValue: null, display: koppen, categoryMatch: koppen }
    }
    default:
      return { numericValue: null, display: null }
  }
}

/** Extract flat key metrics for a SoilObservation at the requested horizon ID (D1..D7). */
export function extractObsHorizonSummary(obs: SoilObservation | null, horizonId: string) {
  const dom = obs?.profiles?.[0]
  const layers = dom?.layers || []
  const idx = HORIZON_MAP[horizonId] ?? 0
  const layer = layers[idx] || layers[0]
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
