import { Coordinate, SearchProvider, SearchResultItem } from '../types'
import { logger } from '../utils/logger'

const MAX_SEARCH_CACHE = 100
const searchCache = new Map<string, SearchResultItem[]>()
const inflightSearches = new Map<string, Promise<SearchResultItem[]>>()

function isGlobalBounds(bounds?: [[number, number], [number, number]]): boolean {
  if (!bounds) return true
  const [[west, south], [east, north]] = bounds
  return west <= -179 && south <= -89 && east >= 179 && north >= 89
}

function setCachedSearch(key: string, results: SearchResultItem[]): void {
  if (searchCache.size >= MAX_SEARCH_CACHE) {
    const oldestKey = searchCache.keys().next().value
    if (oldestKey !== undefined) {
      searchCache.delete(oldestKey)
    }
  }
  searchCache.set(key, results)
}

const BUILTIN_PLACES: ReadonlyArray<{ label: string; lat: number; lon: number; keywords?: string }> = [
  { label: 'New Delhi, India', lat: 28.6139, lon: 77.209, keywords: 'delhi indo-gangetic' },
  { label: 'Mumbai, Maharashtra, India', lat: 19.076, lon: 72.8777 },
  { label: 'Bengaluru, Karnataka, India', lat: 12.9716, lon: 77.5946, keywords: 'bangalore' },
  { label: 'Paris, Île-de-France, France', lat: 48.8566, lon: 2.3522 },
  { label: 'London, United Kingdom', lat: 51.5072, lon: -0.1276, keywords: 'uk' },
  { label: 'Berlin, Germany', lat: 52.52, lon: 13.405 },
  { label: 'Rome, Italy (FAO HQ)', lat: 41.8832, lon: 12.4888, keywords: 'fao italy' },
  { label: 'Wageningen, Netherlands (ISRIC)', lat: 51.9692, lon: 5.6654, keywords: 'isric soilgrids' },
  { label: 'Madrid, Spain', lat: 40.4168, lon: -3.7038 },
  { label: 'Zurich, Switzerland', lat: 47.3769, lon: 8.5417 },
  { label: 'New York, United States', lat: 40.7128, lon: -74.006, keywords: 'nyc usa' },
  { label: 'Toronto, Canada', lat: 43.6532, lon: -79.3832 },
  { label: 'Mexico City, Mexico', lat: 19.4326, lon: -99.1332 },
  { label: 'São Paulo, Brazil', lat: -23.5505, lon: -46.6333, keywords: 'sao paulo' },
  { label: 'Manaus, Amazonia, Brazil', lat: -3.119, lon: -60.0217, keywords: 'amazon rainforest' },
  { label: 'Buenos Aires, Argentina', lat: -34.6037, lon: -58.3816 },
  { label: 'Cairo, Egypt', lat: 30.0444, lon: 31.2357 },
  { label: 'Nairobi, Kenya', lat: -1.2921, lon: 36.8219 },
  { label: 'Lagos, Nigeria', lat: 6.5244, lon: 3.3792 },
  { label: 'Beijing, China', lat: 39.9042, lon: 116.4074 },
  { label: 'Tokyo, Japan', lat: 35.6762, lon: 139.6503 },
  { label: 'Seoul, South Korea', lat: 37.5665, lon: 126.978 },
  { label: 'Singapore', lat: 1.3521, lon: 103.8198 },
  { label: 'Jakarta, Indonesia', lat: -6.2088, lon: 106.8456 },
  { label: 'Bangkok, Thailand', lat: 13.7563, lon: 100.5018 },
  { label: 'Sydney, Australia', lat: -33.8688, lon: 151.2093 },
]

/** Synchronously match built-in global cities & soil reference sites for 0 ms suggestions. */
export function matchBuiltinLocations(query: string): SearchResultItem[] {
  const q = query.trim().toLowerCase()
  if (q.length < 2) return []
  const matches: SearchResultItem[] = []
  for (let i = 0; i < BUILTIN_PLACES.length; i++) {
    const place = BUILTIN_PLACES[i]
    const labelLower = place.label.toLowerCase()
    const kwLower = place.keywords || ''
    if (labelLower.includes(q) || kwLower.includes(q)) {
      const starts = labelLower.startsWith(q)
      matches.push({
        id: `builtin-${i}`,
        label: place.label,
        category: 'location',
        coordinate: { lat: place.lat, lon: place.lon },
        score: starts ? 1.15 : 0.95,
      })
    }
  }
  return matches.slice(0, 5)
}

// OpenStreetMap Nominatim Search Provider Implementation
export class NominatimSearchProvider implements SearchProvider {
  id = 'nominatim'
  name = 'OpenStreetMap Nominatim'

  async search(
    query: string,
    bounds?: [[number, number], [number, number]],
    signal?: AbortSignal
  ): Promise<SearchResultItem[]> {
    const trimmed = query?.trim() || ''
    if (trimmed.length < 2) return []

    const useBounds = bounds && !isGlobalBounds(bounds)
    const boundsKey = useBounds ? bounds.flat().join(',') : 'global'
    const cacheKey = `nominatim|${trimmed.toLowerCase()}|${boundsKey}`
    const cached = searchCache.get(cacheKey)
    if (cached) return cached

    const run = async (): Promise<SearchResultItem[]> => {
      try {
        let url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(trimmed)}&format=json&limit=6&addressdetails=1`
        if (useBounds && bounds) {
          // Bias results toward active region without hard-excluding out-of-region searches
          const [[west, south], [east, north]] = bounds
          url += `&viewbox=${west},${north},${east},${south}`
        }

        const response = await fetch(url, {
          signal,
          headers: {
            Accept: 'application/json',
          },
        })
        if (!response.ok) {
          throw new Error(`Nominatim response error: ${response.statusText}`)
        }
        const data = await response.json()
        if (!Array.isArray(data)) return []

        const results: SearchResultItem[] = data.map((item: any, idx: number) => {
          const address = item.address || {}
          const city = address.city || address.town || address.village || address.suburb || ''
          const state = address.state || ''
          const country = address.country || ''
          const parts = [item.name || city, state, country].filter((p) => p !== '')
          const label = parts.length > 0 ? parts.join(', ') : item.display_name

          return {
            id: `nominatim-${item.place_id || idx}`,
            label,
            category: 'location',
            coordinate: {
              lat: parseFloat(item.lat),
              lon: parseFloat(item.lon),
            },
            score: 1.0 - idx * 0.1,
          }
        })

        setCachedSearch(cacheKey, results)
        return results
      } catch (e: any) {
        if (e?.name === 'AbortError') {
          return []
        }
        logger.error('Nominatim search failed:', e)
        return []
      }
    }

    if (!signal) {
      const existing = inflightSearches.get(cacheKey)
      if (existing) return existing
      const p = run().finally(() => inflightSearches.delete(cacheKey))
      inflightSearches.set(cacheKey, p)
      return p
    }
    return run()
  }
}

/** Fast CORS-friendly OSM Photon provider with automatic Nominatim fallback. */
export class FastPlaceSearchProvider implements SearchProvider {
  id = 'fast-place'
  name = 'Photon & Nominatim Geocoder'
  private nominatim = new NominatimSearchProvider()

  async search(
    query: string,
    bounds?: [[number, number], [number, number]],
    signal?: AbortSignal
  ): Promise<SearchResultItem[]> {
    const trimmed = query?.trim() || ''
    if (trimmed.length < 2) return []

    const useBounds = bounds && !isGlobalBounds(bounds)
    const boundsKey = useBounds ? bounds.flat().join(',') : 'global'
    const cacheKey = `fast|${trimmed.toLowerCase()}|${boundsKey}`
    const cached = searchCache.get(cacheKey)
    if (cached) return cached

    try {
      let url = `https://photon.komoot.io/api/?q=${encodeURIComponent(trimmed)}&limit=6&lang=en`
      if (useBounds && bounds) {
        const [[west, south], [east, north]] = bounds
        const centerLat = (south + north) / 2
        const centerLon = (west + east) / 2
        url += `&lat=${centerLat.toFixed(3)}&lon=${centerLon.toFixed(3)}`
      }

      const response = await fetch(url, {
        signal,
        headers: { Accept: 'application/json' },
      })
      if (response.ok) {
        const geo = await response.json()
        const features = Array.isArray(geo?.features) ? geo.features : []
        const mapped: SearchResultItem[] = features
          .map((feat: any, idx: number) => {
            const coords = feat?.geometry?.coordinates
            if (!Array.isArray(coords) || coords.length < 2) return null
            const p = feat?.properties || {}
            const parts = [p.name, p.city !== p.name ? p.city : '', p.state, p.country].filter(Boolean)
            const label = parts.length > 0 ? parts.join(', ') : `${coords[1]}, ${coords[0]}`
            return {
              id: `photon-${p.osm_id || idx}`,
              label,
              category: 'location' as const,
              coordinate: { lat: Number(coords[1]), lon: Number(coords[0]) },
              score: 1.05 - idx * 0.08,
            }
          })
          .filter((r: SearchResultItem | null): r is SearchResultItem =>
            Boolean(r && Number.isFinite(r.coordinate.lat) && Number.isFinite(r.coordinate.lon))
          )

        if (mapped.length > 0) {
          setCachedSearch(cacheKey, mapped)
          return mapped
        }
      }
    } catch (e: any) {
      if (e?.name === 'AbortError') return []
      logger.warn('Photon geocoder failed, falling back to Nominatim:', e)
    }

    if (signal?.aborted) return []
    const fallback = await this.nominatim.search(trimmed, bounds, signal)
    if (fallback.length > 0) {
      setCachedSearch(cacheKey, fallback)
    }
    return fallback
  }
}

function dmsToDecimal(deg: number, min: number, sec: number, dir?: string): number {
  const abs = Math.abs(deg) + Math.abs(min) / 60 + Math.abs(sec) / 3600
  const sign = dir && (dir.toUpperCase() === 'S' || dir.toUpperCase() === 'W') ? -1 : deg < 0 ? -1 : 1
  return sign * abs
}

// Coordinate Parser Helper (Decimal, N/S/E/W, full DMS, WKT POINT, Google/Apple Map URLs)
export const parseCoordinates = (query: string): Coordinate | null => {
  const trimmed = query.trim()
  if (!trimmed) return null

  // 1. WKT POINT(lon lat)
  const wktPoint = trimmed.match(/^POINT\s*\(\s*([+-]?\d+(?:\.\d+)?)\s+([+-]?\d+(?:\.\d+)?)\s*\)$/i)
  if (wktPoint) {
    const lon = parseFloat(wktPoint[1])
    const lat = parseFloat(wktPoint[2])
    if (lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180) {
      return { latitude: lat, longitude: lon }
    }
  }

  // 2. Google Maps / Apple Maps / OSM URLs (@lat,lon or ?q=lat,lon or ll=lat,lon)
  if (/^https?:\/\//i.test(trimmed)) {
    const urlMatch = trimmed.match(/(?:@|[?&](?:q|ll|query|center)=)([+-]?\d+(?:\.\d+)?)[,\s]+([+-]?\d+(?:\.\d+)?)/i)
    if (urlMatch) {
      const lat = parseFloat(urlMatch[1])
      const lon = parseFloat(urlMatch[2])
      if (lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180) {
        return { latitude: lat, longitude: lon }
      }
    }
  }

  // 3. Full DMS tokens: e.g. 28°36'50"N 77°12'32"E or 28d 36m 50s N, 77d 12m 32s E
  const dmsRegex = /([+-]?\d+(?:\.\d+)?)\s*(?:°|d)\s*(\d+(?:\.\d+)?)?\s*(?:'|′|m)?\s*(\d+(?:\.\d+)?)?\s*(?:"|″|s)?\s*([NSnsEWew])?/g
  const dmsMatches = [...trimmed.matchAll(dmsRegex)].filter((m) => m[2] !== undefined || /[NSnsEWew]/.test(m[0]) || m[0].includes('°'))
  if (dmsMatches.length === 2 && (dmsMatches[0][2] !== undefined || dmsMatches[1][2] !== undefined)) {
    let lat = dmsToDecimal(parseFloat(dmsMatches[0][1]), parseFloat(dmsMatches[0][2] || '0'), parseFloat(dmsMatches[0][3] || '0'), dmsMatches[0][4])
    let lon = dmsToDecimal(parseFloat(dmsMatches[1][1]), parseFloat(dmsMatches[1][2] || '0'), parseFloat(dmsMatches[1][3] || '0'), dmsMatches[1][4])
    const d0 = dmsMatches[0][4]?.toUpperCase()
    const d1 = dmsMatches[1][4]?.toUpperCase()
    if ((d0 === 'E' || d0 === 'W') && (d1 === 'N' || d1 === 'S')) {
      ;[lat, lon] = [lon, lat]
    }
    if (lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180) {
      return { latitude: lat, longitude: lon }
    }
  }

  const clean = trimmed.replace(/[°'"“”]/g, '') // remove degree/quote symbols
  // Match decimal numbers optionally followed by N/S/E/W direction suffixes
  const numRegex = /([+-]?\d+(?:\.\d+)?)\s*([NSnsEWew]?)/g
  const matches = [...clean.matchAll(numRegex)]
  
  if (matches.length === 2) {
    let latVal = parseFloat(matches[0][1])
    const latDir = matches[0][2].toUpperCase()
    let lonVal = parseFloat(matches[1][1])
    const lonDir = matches[1][2].toUpperCase()
    
    // Apply sign depending on compass direction suffix
    if (latDir === 'S') latVal = -Math.abs(latVal)
    if (latDir === 'N') latVal = Math.abs(latVal)
    if (lonDir === 'W') lonVal = -Math.abs(lonVal)
    if (lonDir === 'E') lonVal = Math.abs(lonVal)
    
    // Check for prefix compass direction if no suffix was matched
    if (!latDir) {
      const matchPrefix = clean.match(/([NSns])\s*[+-]?\d+(?:\.\d+)?/)
      if (matchPrefix) {
        const prefix = matchPrefix[1].toUpperCase()
        if (prefix === 'S') latVal = -Math.abs(latVal)
      }
    }
    if (!lonDir) {
      const matchPrefix = clean.match(/([EWew])\s*[+-]?\d+(?:\.\d+)?/)
      if (matchPrefix) {
        const prefix = matchPrefix[1].toUpperCase()
        if (prefix === 'W') lonVal = -Math.abs(lonVal)
      }
    }
    
    // Latitude standard is [-90, 90], Longitude standard is [-180, 180].
    // If the input was swapped (longitude first), auto-correct.
    let lat = latVal
    let lon = lonVal
    if ((lat < -90 || lat > 90) && (lon >= -90 && lon <= 90)) {
      lat = lonVal
      lon = latVal
    }
    
    if (lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180) {
      return { latitude: lat, longitude: lon }
    }
  }
  return null
}

export interface ReversePlaceInfo {
  place?: string
  region?: string
  country?: string
  summary: string
}

const reverseCache = new Map<string, ReversePlaceInfo | null>()
const inflightReverse = new Map<string, Promise<ReversePlaceInfo | null>>()

/** Reverse-geocode coordinates via Komoot Photon to surface place, state, and country context. */
export async function reverseGeocodeLocation(
  lat: number,
  lon: number,
  signal?: AbortSignal
): Promise<ReversePlaceInfo | null> {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || typeof fetch !== 'function') {
    return null
  }
  const cacheKey = `${lat.toFixed(2)},${lon.toFixed(2)}`
  if (reverseCache.has(cacheKey)) {
    return reverseCache.get(cacheKey) ?? null
  }

  const existing = !signal ? inflightReverse.get(cacheKey) : undefined
  if (existing) {
    return existing
  }

  const run = async (): Promise<ReversePlaceInfo | null> => {
    try {
      const url = `https://photon.komoot.io/reverse?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}&lang=en`
      const response = await fetch(url, {
        signal,
        headers: { Accept: 'application/json' },
      })
      if (!response?.ok) return null

      const geo = await response.json()
      const props = geo?.features?.[0]?.properties
      if (!props) {
        if (reverseCache.size >= MAX_SEARCH_CACHE) {
          const oldest = reverseCache.keys().next().value
          if (oldest !== undefined) reverseCache.delete(oldest)
        }
        reverseCache.set(cacheKey, null)
        return null
      }

      const place = [props.name, props.city !== props.name ? props.city : '', props.county]
        .filter((v, i, arr) => Boolean(v) && arr.indexOf(v) === i)
        .slice(0, 2)
        .join(', ')
      const region = props.state || undefined
      const country = props.country || undefined
      const summaryParts = [place, region && region !== place ? region : undefined, country].filter(Boolean)
      const info: ReversePlaceInfo | null =
        summaryParts.length > 0
          ? {
              place: place || undefined,
              region,
              country,
              summary: summaryParts.join(', '),
            }
          : null

      if (reverseCache.size >= MAX_SEARCH_CACHE) {
        const oldest = reverseCache.keys().next().value
        if (oldest !== undefined) reverseCache.delete(oldest)
      }
      reverseCache.set(cacheKey, info)
      return info
    } catch {
      return null
    } finally {
      inflightReverse.delete(cacheKey)
    }
  }

  const pending = run()
  if (!signal) {
    inflightReverse.set(cacheKey, pending)
  }
  return pending
}
