import { SoilObservation } from '../types'

/** Clamp side drawer widths on tablet and narrow desktop viewports so the center map canvas stays usable. */
export function computeDrawerWidths(
  viewportWidth: number,
  leftOpen: boolean,
  rightOpen: boolean,
  leftPreferred: number,
  rightPreferred: number
): { leftWidth: number; rightWidth: number } {
  const minLeft = 268
  const minRight = 300
  if (viewportWidth < 1024) {
    return {
      leftWidth: Math.min(leftPreferred, Math.max(minLeft, viewportWidth - 96)),
      rightWidth: Math.min(rightPreferred, Math.max(minRight, Math.min(340, viewportWidth - 88))),
    }
  }
  if (!leftOpen || !rightOpen) {
    return {
      leftWidth: Math.min(leftPreferred, Math.max(minLeft, viewportWidth - 96)),
      rightWidth: Math.min(rightPreferred, Math.max(minRight, viewportWidth - 88)),
    }
  }
  const budget = Math.max(568, viewportWidth - 320)
  const total = leftPreferred + rightPreferred
  if (total <= budget) {
    return { leftWidth: leftPreferred, rightWidth: rightPreferred }
  }
  const scale = budget / total
  const leftWidth = Math.max(minLeft, Math.floor(leftPreferred * scale))
  const rightWidth = Math.max(minRight, budget - leftWidth)
  return { leftWidth, rightWidth }
}

/** Safely copy text to clipboard without leaving an unhandled Promise rejection when denied. */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
    return false
  }
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}

/** Format signed latitude/longitude cleanly as signed decimals or hemisphere-aware DMS. */
export function formatCoordinatePair(
  latitude: number,
  longitude: number,
  format: 'decimal' | 'dms' = 'decimal',
  precision = 4
): { latText: string; lonText: string; combined: string } {
  if (format === 'dms') {
    const toDms = (deg: number, pos: string, neg: string) => {
      const dir = deg >= 0 ? pos : neg
      const abs = Math.abs(deg)
      const d = Math.floor(abs)
      const mFloat = (abs - d) * 60
      const m = Math.floor(mFloat)
      const s = ((mFloat - m) * 60).toFixed(1)
      return `${d}°${String(m).padStart(2, '0')}'${s}"${dir}`
    }
    const latText = toDms(latitude, 'N', 'S')
    const lonText = toDms(longitude, 'E', 'W')
    return { latText, lonText, combined: `${latText}, ${lonText}` }
  }

  const latDir = latitude >= 0 ? 'N' : 'S'
  const lonDir = longitude >= 0 ? 'E' : 'W'
  const latText = `${Math.abs(latitude).toFixed(precision)}°${latDir}`
  const lonText = `${Math.abs(longitude).toFixed(precision)}°${lonDir}`
  return {
    latText,
    lonText,
    combined: `${latitude.toFixed(precision)}, ${longitude.toFixed(precision)}`,
  }
}

/** Convert depth boundaries from centimeters to cm or inches for display. */
export function formatDepthInterval(
  topCm: number,
  bottomCm: number,
  units: 'cm' | 'in' = 'cm'
): string {
  if (units === 'in') {
    const topIn = (topCm / 2.54).toFixed(1)
    const botIn = (bottomCm / 2.54).toFixed(1)
    return `${topIn}–${botIn} in`
  }
  return `${topCm}–${bottomCm} cm`
}

/** Flatten all profiles and depth horizons of an observation into RFC 4180 CSV text. */
export function observationToCsv(obs: SoilObservation): string {
  const smuId =
    obs.metadata?.reference_identifiers?.find(([k]) => k === 'SMU_ID' || k === 'HWSD2_SMU_ID')?.[1] ?? ''
  const headers = [
    'latitude',
    'longitude',
    'smu_id',
    'koppen_climate',
    'profile_sequence',
    'composition_share_pct',
    'wrb_code',
    'wrb_class',
    'wrb4',
    'fao90',
    'drainage',
    'root_depth_class',
    'top_depth_cm',
    'bottom_depth_cm',
    'usda_texture',
    'sand_pct',
    'silt_pct',
    'clay_pct',
    'coarse_fragments_pct',
    'bulk_density_g_cm3',
    'ph_h2o',
    'organic_carbon_pct',
    'total_nitrogen_g_kg',
    'cn_ratio',
    'cec_soil_cmolc_kg',
    'effective_cec_cmolc_kg',
    'teb_cmolc_kg',
    'base_saturation_pct',
    'aluminum_saturation_pct',
    'esp_pct',
    'calcium_carbonate_pct',
    'gypsum_pct',
    'elec_cond_ds_m',
    'awc_mm',
  ]

  const escapeCsv = (val: unknown): string => {
    if (val === null || val === undefined) return ''
    const raw = String(val)
    // Neutralize spreadsheet formula injection (=, +, -, @, tab, CR) on non-numeric text cells
    const safe =
      typeof val !== 'number' && /^[=+\-@\t\r]/.test(raw) && !/^-?\d+(?:\.\d+)?$/.test(raw)
        ? `'${raw}`
        : raw
    return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
  }

  const rows: string[] = [headers.join(',')]
  for (const profile of obs.profiles || []) {
    const layers = profile.layers || []
    for (const layer of layers) {
      const m = layer.measurements
      const phys = m?.physical
      const chem = m?.chemical
      const hyd = m?.hydraulic
      rows.push(
        [
          obs.coordinate.latitude,
          obs.coordinate.longitude,
          smuId,
          obs.environmental_context?.koppen_climate ?? '',
          profile.sequence_index ?? '',
          profile.composition_share ?? '',
          profile.classification.codes.class_symbol,
          profile.classification.class_name,
          profile.classification.wrb4_name ?? '',
          profile.classification.fao90_name ?? '',
          profile.hydrologic_context?.drainage_description ?? '',
          profile.land_limitations?.root_depth_description ?? '',
          layer.top_depth_cm,
          layer.bottom_depth_cm,
          layer.texture?.usda_texture_description ?? '',
          phys?.sand ?? '',
          phys?.silt ?? '',
          phys?.clay ?? '',
          phys?.coarse_fragments ?? '',
          phys?.bulk_density ?? '',
          chem?.ph ?? '',
          chem?.organic_carbon ?? '',
          chem?.total_nitrogen ?? '',
          chem?.cn_ratio ?? '',
          chem?.cec_soil ?? '',
          chem?.effective_cec ?? '',
          chem?.teb ?? '',
          chem?.base_saturation ?? '',
          chem?.aluminum_saturation ?? '',
          chem?.esp ?? '',
          chem?.calcium_carbonate ?? '',
          chem?.gypsum ?? '',
          chem?.electrical_conductivity ?? '',
          hyd?.available_water_capacity ?? '',
        ]
          .map(escapeCsv)
          .join(',')
      )
    }
  }
  return rows.join('\n')
}

/** Convert an observation into a GeoJSON Feature at [longitude, latitude]. */
export function observationToGeoJson(obs: SoilObservation): string {
  const dominant = obs.profiles?.[0]
  return JSON.stringify(
    {
      type: 'Feature',
      geometry: {
        type: 'Point',
        coordinates: [obs.coordinate.longitude, obs.coordinate.latitude],
      },
      properties: {
        dataset: obs.metadata?.source || 'HWSD v2.0',
        dataset_version: obs.metadata?.dataset_version || '2.0',
        koppen_climate: obs.environmental_context?.koppen_climate ?? null,
        reference_identifiers: obs.metadata?.reference_identifiers ?? [],
        dominant_wrb: dominant?.classification.class_name ?? null,
        dominant_wrb_code: dominant?.classification.codes.class_symbol ?? null,
        profiles: obs.profiles,
      },
    },
    null,
    2
  )
}

/** Build a ready-to-paste scientific citation string for the active observation. */
export function formatObservationCitation(obs: SoilObservation): string {
  const smuId =
    obs.metadata?.reference_identifiers?.find(([k]) => k === 'SMU_ID' || k === 'HWSD2_SMU_ID')?.[1] ?? 'N/A'
  const dominant = obs.profiles?.[0]
  const wrb = dominant ? `${dominant.classification.class_name} (${dominant.classification.codes.class_symbol})` : 'N/A'
  return (
    `FAO & IIASA (2023). Harmonized World Soil Database v2.0 (HWSD v2.0). ` +
    `Point (${obs.coordinate.latitude.toFixed(4)}, ${obs.coordinate.longitude.toFixed(4)}), ` +
    `SMU_ID: ${smuId}, Dominant WRB: ${wrb}.`
  )
}
