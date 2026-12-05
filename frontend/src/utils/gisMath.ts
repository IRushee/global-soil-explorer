import { Coordinate } from '../types'

const EARTH_RADIUS_KM = 6371.0088
const DEG_TO_RAD = Math.PI / 180
const RAD_TO_DEG = 180 / Math.PI

/** Geodesic distance in kilometers along a WGS84 sphere (Haversine formula). */
export function haversineKm(a: Coordinate, b: Coordinate): number {
  const lat1 = a.latitude * DEG_TO_RAD
  const lat2 = b.latitude * DEG_TO_RAD
  const dLat = (b.latitude - a.latitude) * DEG_TO_RAD
  const dLon = (b.longitude - a.longitude) * DEG_TO_RAD
  const sinLat = Math.sin(dLat / 2)
  const sinLon = Math.sin(dLon / 2)
  const h = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLon * sinLon
  return 2 * EARTH_RADIUS_KM * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)))
}

/** Total polyline geodesic length in kilometers across ordered vertices. */
export function polylineLengthKm(points: Coordinate[]): number {
  if (points.length < 2) return 0
  let total = 0
  for (let i = 1; i < points.length; i++) {
    total += haversineKm(points[i - 1], points[i])
  }
  return total
}

/** Initial forward azimuth bearing in degrees [0, 360) from coordinate A to B. */
export function bearingDeg(a: Coordinate, b: Coordinate): number {
  const lat1 = a.latitude * DEG_TO_RAD
  const lat2 = b.latitude * DEG_TO_RAD
  const dLon = (b.longitude - a.longitude) * DEG_TO_RAD
  const y = Math.sin(dLon) * Math.cos(lat2)
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon)
  return ((Math.atan2(y, x) * RAD_TO_DEG) + 360) % 360
}

/** Spherical geodesic polygon area in square meters (Chamberlain-Duquette ring integral). */
export function sphericalPolygonAreaSqM(ring: Coordinate[]): number {
  if (ring.length < 3) return 0
  const closed =
    ring[0].latitude === ring[ring.length - 1].latitude &&
    ring[0].longitude === ring[ring.length - 1].longitude
      ? ring
      : [...ring, ring[0]]

  const earthRadiusM = EARTH_RADIUS_KM * 1000
  let total = 0
  for (let i = 0; i < closed.length - 1; i++) {
    const p1 = closed[i]
    const p2 = closed[i + 1]
    const lon1 = p1.longitude * DEG_TO_RAD
    const lon2 = p2.longitude * DEG_TO_RAD
    const lat1 = p1.latitude * DEG_TO_RAD
    const lat2 = p2.latitude * DEG_TO_RAD
    total += (lon2 - lon1) * (2 + Math.sin(lat1) + Math.sin(lat2))
  }
  return Math.abs((total * earthRadiusM * earthRadiusM) / 2)
}

/** Sample count evenly spaced stations (endpoints included) along a multi-vertex polyline. */
export function sampleLinePoints(points: Coordinate[], count = 8): Array<Coordinate & { distanceKm: number }> {
  if (points.length === 0) return []
  if (points.length === 1 || count <= 1) {
    return [{ latitude: points[0].latitude, longitude: points[0].longitude, distanceKm: 0 }]
  }

  const cumulativeKm: number[] = [0]
  for (let i = 1; i < points.length; i++) {
    cumulativeKm.push(cumulativeKm[i - 1] + haversineKm(points[i - 1], points[i]))
  }
  const totalKm = cumulativeKm[cumulativeKm.length - 1]
  if (totalKm === 0) {
    return [{ latitude: points[0].latitude, longitude: points[0].longitude, distanceKm: 0 }]
  }

  const samples: Array<Coordinate & { distanceKm: number }> = []
  for (let i = 0; i < count; i++) {
    const targetKm = (totalKm * i) / (count - 1)
    let segIdx = 0
    while (segIdx < cumulativeKm.length - 2 && cumulativeKm[segIdx + 1] < targetKm) {
      segIdx++
    }
    const segStartKm = cumulativeKm[segIdx]
    const segLenKm = cumulativeKm[segIdx + 1] - segStartKm
    const t = segLenKm > 0 ? Math.min(1, Math.max(0, (targetKm - segStartKm) / segLenKm)) : 0
    const a = points[segIdx]
    const b = points[segIdx + 1]
    samples.push({
      latitude: Number((a.latitude + (b.latitude - a.latitude) * t).toFixed(5)),
      longitude: Number((a.longitude + (b.longitude - a.longitude) * t).toFixed(5)),
      distanceKm: Number(targetKm.toFixed(2)),
    })
  }
  return samples
}

/** Ray-casting point-in-polygon check against an outer ring of coordinates. */
export function pointInPolygon(point: Coordinate, ring: Coordinate[]): boolean {
  if (ring.length < 3) return false
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i].longitude
    const yi = ring[i].latitude
    const xj = ring[j].longitude
    const yj = ring[j].latitude
    const intersect =
      yi > point.latitude !== yj > point.latitude &&
      point.longitude < ((xj - xi) * (point.latitude - yi)) / (yj - yi || 1e-12) + xi
    if (intersect) inside = !inside
  }
  return inside
}

/** Generate up to maxSamples regularly spaced interior grid coordinates inside a polygon ring. */
export function samplePolygonGrid(ring: Coordinate[], maxSamples = 16): Coordinate[] {
  if (ring.length < 3) return []
  let minLat = 90
  let maxLat = -90
  let minLon = 180
  let maxLon = -180
  for (const pt of ring) {
    if (pt.latitude < minLat) minLat = pt.latitude
    if (pt.latitude > maxLat) maxLat = pt.latitude
    if (pt.longitude < minLon) minLon = pt.longitude
    if (pt.longitude > maxLon) maxLon = pt.longitude
  }

  const gridSide = Math.max(2, Math.min(6, Math.ceil(Math.sqrt(maxSamples * 1.4))))
  const candidates: Coordinate[] = []
  for (let r = 0; r < gridSide; r++) {
    const lat = minLat + ((r + 0.5) / gridSide) * (maxLat - minLat)
    for (let c = 0; c < gridSide; c++) {
      const lon = minLon + ((c + 0.5) / gridSide) * (maxLon - minLon)
      const pt = { latitude: Number(lat.toFixed(5)), longitude: Number(lon.toFixed(5)) }
      if (pointInPolygon(pt, ring)) {
        candidates.push(pt)
      }
    }
  }

  if (candidates.length === 0) {
    // Fallback to centroid when polygon is thin or triangular between grid cell centers
    const latAvg = ring.reduce((acc, p) => acc + p.latitude, 0) / ring.length
    const lonAvg = ring.reduce((acc, p) => acc + p.longitude, 0) / ring.length
    return [{ latitude: Number(latAvg.toFixed(5)), longitude: Number(lonAvg.toFixed(5)) }]
  }
  return candidates.slice(0, maxSamples)
}

/** Expand 2 opposite corners into a 4-vertex closed rectangle ring. */
export function expandBoxCorners(vertices: Coordinate[]): Coordinate[] {
  if (vertices.length < 2) return vertices
  const [a, b] = vertices
  return [
    { latitude: a.latitude, longitude: a.longitude },
    { latitude: a.latitude, longitude: b.longitude },
    { latitude: b.latitude, longitude: b.longitude },
    { latitude: b.latitude, longitude: a.longitude },
  ]
}
