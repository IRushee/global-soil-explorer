import { MapOptions, MapRendererEvent, OverlayLayer, RenderingStyle, ScientificLegend } from '../types'
import { mapRenderer } from './wrapper'
import { logger } from '../utils/logger'

export class ScientificRenderingEngine {
  private activeLayers: Map<string, OverlayLayer> = new Map()
  private layerOrder: string[] = []
  private initialized: boolean = false

  initialize(containerId: string, options: MapOptions): void {
    if (this.initialized) {
      logger.warn('Rendering engine already initialized')
      return
    }
    logger.info(`Initializing scientific rendering engine on container: ${containerId}`)
    mapRenderer.initialize(containerId, options)
    this.initialized = true

    // Re-apply any registered layers on map load
    this.activeLayers.forEach((layer) => {
      mapRenderer.addLayer(layer)
    })
    if (this.layerOrder.length > 0) {
      mapRenderer.setLayerOrder(this.layerOrder)
    }
  }

  destroy(): void {
    if (!this.initialized) return
    logger.info('Destroying scientific rendering engine')
    mapRenderer.destroy()
    this.activeLayers.clear()
    this.layerOrder = []
    this.initialized = false
  }

  resize(): void {
    if (this.initialized) {
      mapRenderer.resize()
    }
  }

  setCenter(lat: number, lon: number): void {
    if (this.initialized) {
      mapRenderer.setCenter(lat, lon)
    }
  }

  setZoom(zoom: number): void {
    if (this.initialized) {
      mapRenderer.setZoom(zoom)
    }
  }

  setMaxBounds(bounds: [[number, number], [number, number]]): void {
    if (this.initialized) {
      mapRenderer.setMaxBounds(bounds)
    }
  }

  getCenter(): [number, number] | null {
    return this.initialized ? mapRenderer.getCenter() : null
  }

  getZoom(): number | null {
    return this.initialized ? mapRenderer.getZoom() : null
  }

  flyTo(lat: number, lon: number, zoom?: number): void {
    if (this.initialized) {
      mapRenderer.flyTo(lat, lon, zoom)
    }
  }

  fitBounds(bounds: [[number, number], [number, number]], options?: any): void {
    if (this.initialized) {
      mapRenderer.fitBounds(bounds, options)
    }
  }

  setSelectionMarker(lat: number | null, lon: number | null): void {
    if (this.initialized) {
      mapRenderer.setSelectionMarker(lat, lon)
    }
  }

  setCursor(cursorType: string): void {
    if (this.initialized) {
      mapRenderer.setCursor(cursorType)
    }
  }

  on(event: MapRendererEvent, handler: (e: any) => void): void {
    mapRenderer.on(event, handler)
  }

  off(event: MapRendererEvent, handler: (e: any) => void): void {
    mapRenderer.off(event, handler)
  }

  hasMapLayer(layerId: string): boolean {
    return this.initialized ? Boolean(mapRenderer.hasMapLayer?.(layerId)) : false
  }

  setBasemapStyle(basemap: string): void {
    if (this.initialized) {
      mapRenderer.setBasemapStyle(basemap)
    }
  }

  setBasemapLabels(visible: boolean): void {
    if (this.initialized) {
      mapRenderer.setBasemapLabels?.(visible)
    }
  }

  setProjection(projection: 'globe' | 'mercator'): void {
    if (this.initialized) {
      mapRenderer.setProjection?.(projection)
    }
  }

  // --- Layer Management & Lifecycle API ---

  registerLayer(layer: OverlayLayer): void {
    if (this.activeLayers.has(layer.id)) {
      logger.warn(`Layer ${layer.id} is already registered.`)
      return
    }
    logger.info(`Registering scientific layer: ${layer.id}`)
    this.activeLayers.set(layer.id, layer)

    if (this.initialized) {
      mapRenderer.addLayer(layer)
    }
  }

  unregisterLayer(layerId: string): void {
    if (!this.activeLayers.has(layerId)) return
    logger.info(`Unregistering scientific layer: ${layerId}`)
    this.activeLayers.delete(layerId)

    if (this.initialized) {
      mapRenderer.removeLayer(layerId)
    }
  }

  addLayer(layer: OverlayLayer): void {
    this.registerLayer(layer)
  }

  updateLayer(layerId: string, updates: Partial<OverlayLayer>): void {
    const layer = this.activeLayers.get(layerId)
    if (!layer) return

    if (updates.visible !== undefined) {
      this.setLayerVisibility(layerId, updates.visible)
    }
    if (updates.opacity !== undefined) {
      this.setLayerOpacity(layerId, updates.opacity)
    }
    if (updates.styleRule !== undefined) {
      this.setLayerStyle(layerId, updates.styleRule)
    }
    if (updates.sourceUrl !== undefined) {
      layer.sourceUrl = updates.sourceUrl
      if (this.initialized) {
        mapRenderer.updateLayer(layerId, { sourceUrl: updates.sourceUrl })
      }
    }
  }

  removeLayer(layerId: string): void {
    this.unregisterLayer(layerId)
  }

  setLayerVisibility(layerId: string, visible: boolean): void {
    const layer = this.activeLayers.get(layerId)
    if (!layer) return

    layer.visible = visible
    if (this.initialized) {
      mapRenderer.updateLayer(layerId, { visible })
    }
  }

  setLayerOpacity(layerId: string, opacity: number): void {
    const layer = this.activeLayers.get(layerId)
    if (!layer) return

    layer.opacity = opacity
    if (this.initialized) {
      mapRenderer.updateLayer(layerId, { opacity })
    }
  }

  setLayerStyle(layerId: string, styleRule: RenderingStyle): void {
    const layer = this.activeLayers.get(layerId)
    if (!layer) return

    layer.styleRule = styleRule
    if (this.initialized) {
      mapRenderer.updateLayer(layerId, { styleRule })
    }
  }

  setLayerOrder(layersOrder: string[]): void {
    this.layerOrder = [...layersOrder]
    if (this.initialized) {
      mapRenderer.setLayerOrder(layersOrder)
    }
  }

  // --- Dynamic Scientific Legends API ---

  getLayerLegend(layerId: string): ScientificLegend | null {
    const layer = this.activeLayers.get(layerId)
    return layer ? layer.legend : null
  }

  queryRenderedFeatures(point: { x: number; y: number }, layers?: string[]): any[] {
    return this.initialized ? mapRenderer.queryRenderedFeatures(point, layers) : []
  }

  setToolsGeoJson(fc: any): void {
    if (this.initialized) {
      mapRenderer.setToolsGeoJson?.(fc)
    }
  }

  setLayerValueFilter(layerId: string, property: string | null, min: number | null, max: number | null): void {
    if (this.initialized) {
      mapRenderer.setLayerValueFilter?.(layerId, property, min, max)
    }
  }

  exportRenderedLayerGeoJson(layerId: string): any | null {
    return this.initialized ? (mapRenderer.exportRenderedLayerGeoJson?.(layerId) ?? null) : null
  }
}

export const scientificRenderingEngine = new ScientificRenderingEngine()
