import { Coordinate, SearchProvider, SearchResultItem } from '../types'
import { logger } from '../utils/logger'

const MAX_SEARCH_CACHE = 50
const searchCache = new Map<string, SearchResultItem[]>()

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

    const boundsKey = bounds ? bounds.flat().join(',') : 'global'
    const cacheKey = `${trimmed.toLowerCase()}|${boundsKey}`
    const cached = searchCache.get(cacheKey)
    if (cached) return cached

    try {
      let url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(trimmed)}&format=json&limit=6&addressdetails=1`
      if (bounds) {
        // bounds: [[west, south], [east, north]]
        const [[west, south], [east, north]] = bounds
        url += `&viewbox=${west},${north},${east},${south}&bounded=1`
      }

      const response = await fetch(url, {
        signal,
        headers: {
          'Accept': 'application/json',
          'User-Agent': 'Global-Soil-Explorer-WebGIS'
        }
      })
      if (!response.ok) {
        throw new Error(`Nominatim response error: ${response.statusText}`)
      }
      const data = await response.json()
      if (!Array.isArray(data)) return []

      const results: SearchResultItem[] = data.map((item: any, idx: number) => {
        const address = item.address || {}
        // Resolve a short, clean label
        const city = address.city || address.town || address.village || address.suburb || ''
        const state = address.state || ''
        const country = address.country || ''
        const parts = [item.name || city, state, country].filter(p => p !== '')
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

      if (searchCache.size >= MAX_SEARCH_CACHE) {
        const oldestKey = searchCache.keys().next().value
        if (oldestKey !== undefined) {
          searchCache.delete(oldestKey)
        }
      }
      searchCache.set(cacheKey, results)

      return results
    } catch (e: any) {
      if (e?.name === 'AbortError') {
        return []
      }
      logger.error('Nominatim search failed:', e)
      return []
    }
  }
}

// Coordinate Parser Helper
export const parseCoordinates = (query: string): Coordinate | null => {
  const clean = query.trim().replace(/[°'"“”]/g, '') // remove degree/quote symbols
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
