import { Coordinate, MapToolMode, SoilObservation } from '../types'
import { expandBoxCorners } from './gisMath'

export type GisShape =
  | { kind: 'point'; name?: string; coordinates: [Coordinate] }
  | { kind: 'line'; name?: string; coordinates: Coordinate[] }
  | { kind: 'polygon'; name?: string; coordinates: Coordinate[] }

function escapeXml(val: string): string {
  return val
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function escapeCsvCell(val: unknown): string {
  if (val === null || val === undefined) return ''
  const raw = String(val)
  const safe =
    typeof val !== 'number' && /^[=+\-@\t\r]/.test(raw) && !/^-?\d+(?:\.\d+)?$/.test(raw)
      ? `'${raw}`
      : raw
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}

/** Serialize shapes as a standard GeoJSON FeatureCollection string. */
export function shapesToGeoJson(shapes: GisShape[], extraProps: Record<string, unknown> = {}): string {
  const features = shapes.map((s) => {
    if (s.kind === 'point') {
      const p = s.coordinates[0]
      return {
        type: 'Feature',
        properties: { name: s.name || 'Point', ...extraProps },
        geometry: { type: 'Point', coordinates: [p.longitude, p.latitude] },
      }
    }
    if (s.kind === 'line') {
      return {
        type: 'Feature',
        properties: { name: s.name || 'Transect', ...extraProps },
        geometry: {
          type: 'LineString',
          coordinates: s.coordinates.map((c) => [c.longitude, c.latitude]),
        },
      }
    }
    const ring = s.coordinates.map((c) => [c.longitude, c.latitude])
    if (
      ring.length >= 3 &&
      (ring[0][0] !== ring[ring.length - 1][0] || ring[0][1] !== ring[ring.length - 1][1])
    ) {
      ring.push([...ring[0]])
    }
    return {
      type: 'Feature',
      properties: { name: s.name || 'AOI Polygon', ...extraProps },
      geometry: { type: 'Polygon', coordinates: [ring] },
    }
  })

  return JSON.stringify({ type: 'FeatureCollection', features }, null, 2)
}

/** Serialize shapes or a SoilObservation to Google Earth KML 2.2 XML. */
export function shapesToKml(shapes: GisShape[], documentName = 'Global Soil Explorer Export'): string {
  const placemarks = shapes
    .map((s, idx) => {
      const name = escapeXml(s.name || `${s.kind.toUpperCase()} ${idx + 1}`)
      if (s.kind === 'point') {
        const p = s.coordinates[0]
        return `    <Placemark><name>${name}</name><Point><coordinates>${p.longitude},${p.latitude},0</coordinates></Point></Placemark>`
      }
      if (s.kind === 'line') {
        const coords = s.coordinates.map((c) => `${c.longitude},${c.latitude},0`).join(' ')
        return `    <Placemark><name>${name}</name><LineString><tessellate>1</tessellate><coordinates>${coords}</coordinates></LineString></Placemark>`
      }
      const closed =
        s.coordinates.length >= 3 &&
        (s.coordinates[0].latitude !== s.coordinates[s.coordinates.length - 1].latitude ||
          s.coordinates[0].longitude !== s.coordinates[s.coordinates.length - 1].longitude)
          ? [...s.coordinates, s.coordinates[0]]
          : s.coordinates
      const coords = closed.map((c) => `${c.longitude},${c.latitude},0`).join(' ')
      return `    <Placemark><name>${name}</name><Polygon><outerBoundaryIs><LinearRing><coordinates>${coords}</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark>`
    })
    .join('\n')

  return `<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2">\n  <Document>\n    <name>${escapeXml(documentName)}</name>\n${placemarks}\n  </Document>\n</kml>`
}

/** Convert a SoilObservation point (plus metadata description) to KML 2.2. */
export function observationToKml(obs: SoilObservation): string {
  const dominant = obs.profiles?.[0]
  const wrb = dominant
    ? `${dominant.classification.class_name} (${dominant.classification.codes.class_symbol})`
    : 'Soil Site'
  return shapesToKml(
    [{ kind: 'point', name: wrb, coordinates: [obs.coordinate] }],
    `HWSD v2.0 — ${obs.coordinate.latitude.toFixed(4)}, ${obs.coordinate.longitude.toFixed(4)}`
  )
}

/** Convert a GisShape into Well-Known Text (WKT). */
export function shapeToWkt(shape: GisShape): string {
  if (shape.kind === 'point') {
    const p = shape.coordinates[0]
    return `POINT (${p.longitude} ${p.latitude})`
  }
  if (shape.kind === 'line') {
    const pts = shape.coordinates.map((c) => `${c.longitude} ${c.latitude}`).join(', ')
    return `LINESTRING (${pts})`
  }
  const closed =
    shape.coordinates.length >= 3 &&
    (shape.coordinates[0].latitude !== shape.coordinates[shape.coordinates.length - 1].latitude ||
      shape.coordinates[0].longitude !== shape.coordinates[shape.coordinates.length - 1].longitude)
      ? [...shape.coordinates, shape.coordinates[0]]
      : shape.coordinates
  const pts = closed.map((c) => `${c.longitude} ${c.latitude}`).join(', ')
  return `POLYGON ((${pts}))`
}

function toCoordPair(pair: unknown): Coordinate | null {
  if (!Array.isArray(pair) || pair.length < 2) return null
  const lon = Number(pair[0])
  const lat = Number(pair[1])
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
    return null
  }
  return { latitude: lat, longitude: lon }
}

function extractGeoJsonGeometry(geom: any, name?: string): GisShape[] {
  if (!geom || typeof geom !== 'object') return []
  switch (geom.type) {
    case 'Point': {
      const c = toCoordPair(geom.coordinates)
      return c ? [{ kind: 'point', name, coordinates: [c] }] : []
    }
    case 'MultiPoint': {
      const pts = (geom.coordinates || []).map(toCoordPair).filter(Boolean) as Coordinate[]
      return pts.map((pt, i) => ({ kind: 'point' as const, name: name ? `${name} #${i + 1}` : undefined, coordinates: [pt] }))
    }
    case 'LineString': {
      const pts = (geom.coordinates || []).map(toCoordPair).filter(Boolean) as Coordinate[]
      return pts.length >= 2 ? [{ kind: 'line', name, coordinates: pts }] : []
    }
    case 'Polygon': {
      const outer = (geom.coordinates?.[0] || []).map(toCoordPair).filter(Boolean) as Coordinate[]
      return outer.length >= 3 ? [{ kind: 'polygon', name, coordinates: outer }] : []
    }
    case 'MultiPolygon': {
      const poly = (geom.coordinates?.[0]?.[0] || []).map(toCoordPair).filter(Boolean) as Coordinate[]
      return poly.length >= 3 ? [{ kind: 'polygon', name, coordinates: poly }] : []
    }
    default:
      return []
  }
}

function parseKmlCoordinates(coordText: string): Coordinate[] {
  return coordText
    .trim()
    .split(/\s+/)
    .map((token) => {
      const [lonStr, latStr] = token.split(',')
      return toCoordPair([parseFloat(lonStr), parseFloat(latStr)])
    })
    .filter((c): c is Coordinate => Boolean(c))
}

/** Parse GeoJSON, KML, or WKT (POINT/LINESTRING/POLYGON) text into normalized GIS shapes. */
export function parseGisText(rawText: string): GisShape[] {
  const text = rawText.trim()
  if (!text) return []

  // 1. GeoJSON
  if (text.startsWith('{') || text.startsWith('[')) {
    try {
      const parsed = JSON.parse(text)
      if (parsed?.type === 'FeatureCollection' && Array.isArray(parsed.features)) {
        return parsed.features.flatMap((f: any) =>
          extractGeoJsonGeometry(f?.geometry, f?.properties?.name || f?.properties?.title)
        )
      }
      if (parsed?.type === 'Feature') {
        return extractGeoJsonGeometry(parsed.geometry, parsed?.properties?.name)
      }
      return extractGeoJsonGeometry(parsed)
    } catch {
      return []
    }
  }

  // 2. KML
  if (/<kml[\s>]|<Placemark[\s>]|<coordinates>/i.test(text) && typeof DOMParser !== 'undefined') {
    try {
      const doc = new DOMParser().parseFromString(text, 'application/xml')
      const placemarks = Array.from(doc.querySelectorAll('Placemark'))
      const shapes: GisShape[] = []
      const targets = placemarks.length > 0 ? placemarks : [doc.documentElement]
      for (const node of targets) {
        const name = node.querySelector('name')?.textContent?.trim() || undefined
        const coordEl = node.querySelector('coordinates')
        if (!coordEl?.textContent) continue
        const coords = parseKmlCoordinates(coordEl.textContent)
        if (coords.length === 0) continue
        if (node.querySelector('Polygon')) {
          if (coords.length >= 3) shapes.push({ kind: 'polygon', name, coordinates: coords })
        } else if (node.querySelector('LineString')) {
          if (coords.length >= 2) shapes.push({ kind: 'line', name, coordinates: coords })
        } else {
          shapes.push({ kind: 'point', name, coordinates: [coords[0]] })
        }
      }
      return shapes
    } catch {
      return []
    }
  }

  // 3. WKT
  const wktUpper = text.toUpperCase()
  const parseWktList = (inner: string): Coordinate[] =>
    inner
      .split(',')
      .map((pair) => {
        const parts = pair.trim().split(/\s+/)
        return parts.length >= 2 ? toCoordPair([parseFloat(parts[0]), parseFloat(parts[1])]) : null
      })
      .filter((c): c is Coordinate => Boolean(c))

  const pointMatch = text.match(/^POINT\s*\(\s*([^)]+)\s*\)$/i)
  if (pointMatch) {
    const pts = parseWktList(pointMatch[1])
    return pts[0] ? [{ kind: 'point', coordinates: [pts[0]] }] : []
  }

  const lineMatch = text.match(/^LINESTRING\s*\(\s*([^)]+)\s*\)$/i)
  if (lineMatch) {
    const pts = parseWktList(lineMatch[1])
    return pts.length >= 2 ? [{ kind: 'line', coordinates: pts }] : []
  }

  if (wktUpper.startsWith('POLYGON')) {
    const polyMatch = text.match(/^POLYGON\s*\(\(\s*([^)]+)\s*\)\s*(?:,\s*\([^)]+\)\s*)*\)$/i)
    if (polyMatch) {
      const pts = parseWktList(polyMatch[1])
      return pts.length >= 3 ? [{ kind: 'polygon', coordinates: pts }] : []
    }
  }

  return []
}

export interface CsvCoordinateRow {
  latitude: number
  longitude: number
  label?: string
}

/** Parse CSV/TSV text containing lat/latitude and lon/lng/longitude columns. */
export function parseGpsCsv(csvText: string): CsvCoordinateRow[] {
  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  if (lines.length < 2) return []

  const delim = lines[0].includes('\t') ? '\t' : ','
  const headers = lines[0].split(delim).map((h) => h.trim().toLowerCase().replace(/^["']|["']$/g, ''))
  const latIdx = headers.findIndex((h) => h === 'lat' || h === 'latitude' || h === 'y')
  const lonIdx = headers.findIndex((h) => h === 'lon' || h === 'lng' || h === 'longitude' || h === 'x')
  if (latIdx === -1 || lonIdx === -1) return []

  const labelIdx = headers.findIndex((h) =>
    ['name', 'site', 'site_id', 'id', 'label', 'sample', 'sample_id'].includes(h)
  )

  const out: CsvCoordinateRow[] = []
  for (let i = 1; i < lines.length; i++) {
    const cells = lines[i].split(delim).map((c) => c.trim().replace(/^["']|["']$/g, ''))
    const lat = Number(cells[latIdx])
    const lon = Number(cells[lonIdx])
    if (Number.isFinite(lat) && Number.isFinite(lon) && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180) {
      out.push({
        latitude: lat,
        longitude: lon,
        label: labelIdx !== -1 ? cells[labelIdx] || undefined : undefined,
      })
    }
  }
  return out
}

/** Trigger browser download for a generated text/XML/CSV/GeoJSON file. */
export function downloadTextFile(content: string, filename: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
}

/** Build normalized active shapes from interactive vertices or imported shapes. */
export function buildActiveToolShapes(
  mode: MapToolMode,
  vertices: Coordinate[],
  imported: GisShape[]
): GisShape[] {
  if (vertices.length === 0) return imported
  if (mode === 'aoi-box' && vertices.length >= 2) {
    return [{ kind: 'polygon', name: 'Box AOI', coordinates: expandBoxCorners(vertices) }]
  }
  if (mode === 'measure-area' && vertices.length >= 3) {
    return [{ kind: 'polygon', name: 'Measured Area', coordinates: vertices }]
  }
  if (vertices.length >= 2) {
    return [
      {
        kind: 'line',
        name: mode === 'transect' ? 'Soil Transect' : 'Measured Line',
        coordinates: vertices,
      },
    ]
  }
  return [{ kind: 'point', name: 'Vertex 1', coordinates: [vertices[0]] }]
}

/** Export generic tabular rows (transect / enriched batch GPS) to formula-safe CSV. */
export function recordsToCsv(headers: string[], rows: Array<Record<string, unknown>>): string {
  const headerLine = headers.map(escapeCsvCell).join(',')
  const body = rows.map((row) => headers.map((h) => escapeCsvCell(row[h])).join(','))
  return [headerLine, ...body].join('\n')
}
