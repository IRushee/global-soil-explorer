import axios, { AxiosError, AxiosInstance } from 'axios'
import { Coordinate, SoilObservation } from '../types'
import { configService } from '../services/config'
import { ValidationError, RepositoryError } from '../utils/errors'
import { logger } from '../utils/logger'
import { eventBus } from '../utils/eventBus'
import { useGlobalStore } from '../store'

const config = configService.get()

export const apiClient: AxiosInstance = axios.create({
  baseURL: config.apiBaseUrl,
  timeout: 10000,
  headers: {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  },
})

export function isRequestAborted(error: unknown): boolean {
  if (axios.isCancel(error)) return true
  if (error && typeof error === 'object') {
    const err = error as { name?: string; code?: string }
    return err.name === 'AbortError' || err.name === 'CanceledError' || err.code === 'ERR_CANCELED'
  }
  return false
}

// Request Interceptor
apiClient.interceptors.request.use(
  (request) => {
    logger.debug(`HTTP Request: [${request.method?.toUpperCase()}] ${request.url}`)
    return request
  },
  (error) => {
    return Promise.reject(error)
  }
)

// Response Interceptor with error normalization
apiClient.interceptors.response.use(
  (response) => {
    logger.debug(`HTTP Response: ${response.status} for ${response.config.url}`)
    return response
  },
  (error: AxiosError<any>) => {
    if (isRequestAborted(error)) {
      return Promise.reject(error)
    }

    const status = error.response?.status
    const message = error.response?.data?.detail || error.message || 'Unknown network error'

    logger.error(`HTTP Error: ${status || 'No Status'} - ${message}`)

    if (status === 400) {
      return Promise.reject(new ValidationError(message, { status, data: error.response?.data }))
    }

    return Promise.reject(new RepositoryError(`Backend server error: ${message}`, { status }))
  }
)

// Bounded in-memory cache and in-flight deduplication for soil observations
const MAX_OBSERVATION_CACHE = 50
const observationCache = new Map<string, SoilObservation | null>()
const inflightObservations = new Map<string, Promise<SoilObservation | null>>()

function getCoordCacheKey(coords: Coordinate): string {
  return `${coords.latitude.toFixed(5)},${coords.longitude.toFixed(5)}`
}

function setCachedObservation(key: string, value: SoilObservation | null): void {
  if (observationCache.size >= MAX_OBSERVATION_CACHE) {
    const oldestKey = observationCache.keys().next().value
    if (oldestKey !== undefined) {
      observationCache.delete(oldestKey)
    }
  }
  observationCache.set(key, value)
}

let activeObservationController: AbortController | null = null

// Typed API Layer
export const soilApi = {
  async getSoilObservation(coords: Coordinate, signal?: AbortSignal): Promise<SoilObservation | null> {
    const key = getCoordCacheKey(coords)
    if (observationCache.has(key)) {
      return observationCache.get(key) ?? null
    }

    // Deduplicate identical concurrent requests only when caller did not provide an independent signal
    const existing = !signal ? inflightObservations.get(key) : undefined
    if (existing) {
      return existing
    }

    const requestPromise = (async () => {
      try {
        const response = await apiClient.get<SoilObservation>('/soil', {
          params: {
            latitude: coords.latitude,
            longitude: coords.longitude,
          },
          signal,
        })
        const result = response.status === 204 || !response.data ? null : response.data
        setCachedObservation(key, result)
        return result
      } catch (e) {
        if (!isRequestAborted(e)) {
          logger.error('Failed to get soil observation:', e)
        }
        throw e
      } finally {
        inflightObservations.delete(key)
      }
    })()

    if (!signal) {
      inflightObservations.set(key, requestPromise)
    }

    return requestPromise
  },

  async getHealth(signal?: AbortSignal): Promise<{ status: string }> {
    try {
      const response = await apiClient.get<{ status: string }>('/health', { signal })
      return response.data
    } catch (e) {
      if (!isRequestAborted(e)) {
        logger.error('Failed health check:', e)
      }
      throw e
    }
  },
}

/**
 * Loads soil observation for a coordinate while aborting any superseded in-flight request
 * and synchronizing store state + EventBus consistently.
 */
export async function loadSoilObservationForCoordinate(
  coord: Coordinate,
  options?: { closeSidebar?: boolean; errorContext?: string }
): Promise<void> {
  if (activeObservationController) {
    activeObservationController.abort()
  }
  const controller = new AbortController()
  activeObservationController = controller

  const store = useGlobalStore.getState()
  store.setInfoPanelOpen(true)
  if (options?.closeSidebar) {
    store.setSidebarOpen(false)
  }
  store.setLoading(true)
  store.setError(null)

  try {
    const obs = await soilApi.getSoilObservation(coord, controller.signal)
    if (controller.signal.aborted) return

    store.setActiveObservation(obs)
    eventBus.dispatch('ObservationLoaded', obs)
    store.setActiveProfileIndex(0)
    store.setActiveLayerIndex(obs && obs.profiles?.[0]?.layers?.length ? 0 : null)
  } catch (err: any) {
    if (isRequestAborted(err) || controller.signal.aborted) {
      return
    }
    logger.error(options?.errorContext || 'Failed to retrieve soil observation:', err)
    store.setError(err.message || 'Failed to retrieve soil observation')
    store.setActiveObservation(null)
    eventBus.dispatch('ObservationLoaded', null)
  } finally {
    if (activeObservationController === controller) {
      activeObservationController = null
      store.setLoading(false)
    }
  }
}

export function abortActiveObservationRequest(): void {
  if (activeObservationController) {
    activeObservationController.abort()
    activeObservationController = null
  }
}
