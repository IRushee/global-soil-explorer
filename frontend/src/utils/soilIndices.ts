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
