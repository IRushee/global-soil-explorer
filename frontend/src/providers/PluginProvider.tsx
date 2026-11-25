import React, { useEffect } from 'react'
import { rendererRegistry, searchProvidersRegistry, overlayLayersRegistry } from '../plugins/registry'
import { scientificRenderingEngine } from '../map/renderingEngine'
import { logger } from '../utils/logger'
import { NominatimSearchProvider } from '../services/search'
import { OverlayLayer } from '../types'
import { useGlobalStore } from '../store'

export const PluginProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  useEffect(() => {
    try {
      // Register MapLibre GL Renderer wrapper automatically on application load
      if (!rendererRegistry.has('maplibre')) {
        rendererRegistry.register('maplibre', scientificRenderingEngine as any)
        logger.info('Auto-registered MapLibre GL Renderer in the Renderer Registry')
      }

      // Register Nominatim search provider automatically on application load
      if (!searchProvidersRegistry.has('nominatim')) {
        searchProvidersRegistry.register('nominatim', new NominatimSearchProvider())
        logger.info('Auto-registered Nominatim Search Provider in the Search Providers Registry')
      }

      // Register Thematic Soil Layers
      const thematicLayers: OverlayLayer[] = [
        {
          id: 'hwsd_texture',
          title: 'Soil Texture (USDA)',
          description: 'Distribution of sand, silt, and clay fractions.',
          dataset: 'HWSD v2.0',
          category: 'physical',
          renderer: 'maplibre',
          type: 'vector',
          geometryType: 'fill',
          sourceUrl: '/tiles/world/hwsd_texture/{z}/{x}/{y}.mvt',
          visible: false,
          opacity: 0.75,
          minZoom: 0,
          maxZoom: 18,
          queryable: true,
          downloadable: true,
          exportable: true,
          cachePolicy: { maxAgeSeconds: 3600, persist: true },
          refreshPolicy: 'never',
          dependencies: [],
          units: 'Class',
          supportedStudyAreas: ['world', 'india'],
          legend: { 
            type: 'categorical', 
            title: 'Soil Texture Class', 
            unit: 'Class', 
            colors: ['#f59e0b', '#ca8a04', '#713f12'], 
            labels: ['Sandy', 'Loamy', 'Clayey'],
            values: [1, 2, 3]
          },
          styleRule: {
            type: 'categorical',
            property: 'texture_class',
            colorRamp: {
              colors: ['#f59e0b', '#ca8a04', '#713f12'],
              values: [1, 2, 3]
            }
          },
          scientificMetadata: {
            classificationStandard: 'USDA',
            description: 'Reflects structural properties of soil mapping unit components.'
          }
        },
        {
          id: 'hwsd_ph',
          title: 'Soil pH (H₂O)',
          description: 'Topsoil pH measurement (acidity/alkalinity).',
          dataset: 'HWSD v2.0',
          category: 'chemical',
          renderer: 'maplibre',
          type: 'vector',
          geometryType: 'fill',
          sourceUrl: '/tiles/world/hwsd_ph/{z}/{x}/{y}.mvt',
          visible: false,
          opacity: 0.75,
          minZoom: 0,
          maxZoom: 18,
          queryable: true,
          downloadable: true,
          exportable: true,
          cachePolicy: { maxAgeSeconds: 3600, persist: true },
          refreshPolicy: 'never',
          dependencies: [],
          units: 'pH',
          supportedStudyAreas: ['world', 'india'],
          legend: { 
            type: 'continuous', 
            title: 'pH Scale', 
            unit: 'pH', 
            colors: ['#ef4444', '#f59e0b', '#eab308', '#10b981', '#a855f7'], 
            labels: ['4.0', '5.5', '7.0', '8.0', '9.0'],
            values: [4.0, 5.5, 7.0, 8.0, 9.0]
          },
          styleRule: {
            type: 'continuous',
            property: 'ph',
            colorRamp: {
              colors: ['#ef4444', '#f59e0b', '#eab308', '#10b981', '#a855f7'],
              stops: [4.0, 5.5, 7.0, 8.0, 9.0]
            }
          },
          scientificMetadata: {
            description: 'Direct measurement of soil acidity/alkalinity.'
          }
        },
        {
          id: 'hwsd_oc',
          title: 'Organic Carbon',
          description: 'Organic carbon density in topsoil (0-30 cm).',
          dataset: 'HWSD v2.0',
          category: 'chemical',
          renderer: 'maplibre',
          type: 'vector',
          geometryType: 'fill',
          sourceUrl: '/tiles/world/hwsd_oc/{z}/{x}/{y}.mvt',
          visible: false,
          opacity: 0.75,
          minZoom: 0,
          maxZoom: 18,
          queryable: true,
          downloadable: true,
          exportable: true,
          cachePolicy: { maxAgeSeconds: 3600, persist: true },
          refreshPolicy: 'never',
          dependencies: [],
          units: '%',
          supportedStudyAreas: ['world', 'india'],
          legend: { 
            type: 'continuous', 
            title: 'Organic Carbon', 
            unit: '%', 
            colors: ['#fef08a', '#ca8a04', '#713f12'], 
            labels: ['0%', '2.5%', '>5%'],
            values: [0, 2.5, 5]
          },
          styleRule: {
            type: 'continuous',
            property: 'organic_carbon',
            colorRamp: {
              colors: ['#fef08a', '#ca8a04', '#713f12'],
              stops: [0, 2.5, 5]
            }
          },
          scientificMetadata: {
            description: 'Key indicator of soil fertility and carbon sequestration capability.'
          }
        },
        {
          id: 'hwsd_bd',
          title: 'Bulk Density',
          description: 'Reference bulk density of soil layer.',
          dataset: 'HWSD v2.0',
          category: 'physical',
          renderer: 'maplibre',
          type: 'vector',
          geometryType: 'fill',
          sourceUrl: '/tiles/world/hwsd_bd/{z}/{x}/{y}.mvt',
          visible: false,
          opacity: 0.75,
          minZoom: 0,
          maxZoom: 18,
          queryable: true,
          downloadable: true,
          exportable: true,
          cachePolicy: { maxAgeSeconds: 3600, persist: true },
          refreshPolicy: 'never',
          dependencies: [],
          units: 'g/cm³',
          supportedStudyAreas: ['world', 'india'],
          legend: { 
            type: 'continuous', 
            title: 'Bulk Density', 
            unit: 'g/cm³', 
            colors: ['#eff6ff', '#60a5fa', '#1e3a8a'], 
            labels: ['0.8', '1.3', '1.8'],
            values: [0.8, 1.3, 1.8]
          },
          styleRule: {
            type: 'continuous',
            property: 'bulk_density',
            colorRamp: {
              colors: ['#eff6ff', '#60a5fa', '#1e3a8a'],
              stops: [0.8, 1.3, 1.8]
            }
          }
        },
        {
          id: 'hwsd_coarse',
          title: 'Coarse Fragments',
          description: 'Percentage of gravels and stones in soil layer.',
          dataset: 'HWSD v2.0',
          category: 'physical',
          renderer: 'maplibre',
          type: 'vector',
          geometryType: 'fill',
          sourceUrl: '/tiles/world/hwsd_coarse/{z}/{x}/{y}.mvt',
          visible: false,
          opacity: 0.75,
          minZoom: 0,
          maxZoom: 18,
          queryable: true,
          downloadable: true,
          exportable: true,
          cachePolicy: { maxAgeSeconds: 3600, persist: true },
          refreshPolicy: 'never',
          dependencies: [],
          units: '%',
          supportedStudyAreas: ['world', 'india'],
          legend: { 
            type: 'continuous', 
            title: 'Coarse Fragments', 
            unit: '%', 
            colors: ['#fff7ed', '#ffedd5', '#fed7aa', '#fdbb2d', '#ea580c'], 
            labels: ['0%', '20%', '40%', '60%', '>80%'],
            values: [0, 20, 40, 60, 80]
          },
          styleRule: {
            type: 'continuous',
            property: 'coarse_fragments',
            colorRamp: {
              colors: ['#fff7ed', '#ffedd5', '#fed7aa', '#fdbb2d', '#ea580c'],
              stops: [0, 20, 40, 60, 80]
            }
          }
        },
        {
          id: 'hwsd_cec',
          title: 'Cation Exchange Capacity (CEC)',
          description: 'Soil nutrient holding capacity.',
          dataset: 'HWSD v2.0',
          category: 'chemical',
          renderer: 'maplibre',
          type: 'vector',
          geometryType: 'fill',
          sourceUrl: '/tiles/world/hwsd_cec/{z}/{x}/{y}.mvt',
          visible: false,
          opacity: 0.75,
          minZoom: 0,
          maxZoom: 18,
          queryable: true,
          downloadable: true,
          exportable: true,
          cachePolicy: { maxAgeSeconds: 3600, persist: true },
          refreshPolicy: 'never',
          dependencies: [],
          units: 'cmol/kg',
          supportedStudyAreas: ['world', 'india'],
          legend: { 
            type: 'continuous', 
            title: 'CEC Soil', 
            unit: 'cmol/kg', 
            colors: ['#f3e8ff', '#c084fc', '#581c87'], 
            labels: ['0', '24', '>48'],
            values: [0, 24, 48]
          },
          styleRule: {
            type: 'continuous',
            property: 'cec_soil',
            colorRamp: {
              colors: ['#f3e8ff', '#c084fc', '#581c87'],
              stops: [0, 24, 48]
            }
          }
        },
        {
          id: 'hwsd_bs',
          title: 'Base Saturation',
          description: 'Percentage of CEC occupied by basic cations.',
          dataset: 'HWSD v2.0',
          category: 'chemical',
          renderer: 'maplibre',
          type: 'vector',
          geometryType: 'fill',
          sourceUrl: '/tiles/world/hwsd_bs/{z}/{x}/{y}.mvt',
          visible: false,
          opacity: 0.75,
          minZoom: 0,
          maxZoom: 18,
          queryable: true,
          downloadable: true,
          exportable: true,
          cachePolicy: { maxAgeSeconds: 3600, persist: true },
          refreshPolicy: 'never',
          dependencies: [],
          units: '%',
          supportedStudyAreas: ['world', 'india'],
          legend: { 
            type: 'continuous', 
            title: 'Base Saturation', 
            unit: '%', 
            colors: ['#ecfdf5', '#34d399', '#065f46'], 
            labels: ['0%', '50%', '100%'],
            values: [0, 50, 100]
          },
          styleRule: {
            type: 'continuous',
            property: 'base_saturation',
            colorRamp: {
              colors: ['#ecfdf5', '#34d399', '#065f46'],
              stops: [0, 50, 100]
            }
          }
        },
        {
          id: 'hwsd_drainage',
          title: 'Soil Drainage Class',
          description: 'Natural drainage rate and soil wetness.',
          dataset: 'HWSD v2.0',
          category: 'taxonomy',
          renderer: 'maplibre',
          type: 'vector',
          geometryType: 'fill',
          sourceUrl: '/tiles/world/hwsd_drainage/{z}/{x}/{y}.mvt',
          visible: false,
          opacity: 0.75,
          minZoom: 0,
          maxZoom: 18,
          queryable: true,
          downloadable: true,
          exportable: true,
          cachePolicy: { maxAgeSeconds: 3600, persist: true },
          refreshPolicy: 'never',
          dependencies: [],
          units: 'Class',
          supportedStudyAreas: ['world', 'india'],
          legend: { 
            type: 'categorical', 
            title: 'Drainage Class', 
            unit: 'Class', 
            colors: ['#fee2e2', '#bfdbfe', '#2563eb'], 
            labels: ['Poorly', 'Moderately', 'Well'],
            values: [1, 2, 3]
          },
          styleRule: {
            type: 'categorical',
            property: 'drainage_class',
            colorRamp: {
              colors: ['#fee2e2', '#bfdbfe', '#2563eb'],
              values: [1, 2, 3]
            }
          }
        },
        {
          id: 'hwsd_wrb',
          title: 'WRB Soil Reference Groups',
          description: 'World Reference Base classification map.',
          dataset: 'HWSD v2.0',
          category: 'taxonomy',
          renderer: 'maplibre',
          type: 'vector',
          geometryType: 'fill',
          sourceUrl: '/tiles/world/hwsd_wrb/{z}/{x}/{y}.mvt',
          visible: false,
          opacity: 0.75,
          minZoom: 0,
          maxZoom: 18,
          queryable: true,
          downloadable: true,
          exportable: true,
          cachePolicy: { maxAgeSeconds: 3600, persist: true },
          refreshPolicy: 'never',
          dependencies: [],
          units: 'Group',
          supportedStudyAreas: ['world', 'india'],
          legend: { 
            type: 'categorical', 
            title: 'WRB Reference Group', 
            unit: 'Group', 
            colors: ['#f59e0b', '#854d0e', '#38bdf8'], 
            labels: ['Luvisol', 'Cambisol', 'Fluvisol'],
            values: [1, 2, 3]
          },
          styleRule: {
            type: 'categorical',
            property: 'wrb_group',
            colorRamp: {
              colors: ['#f59e0b', '#854d0e', '#38bdf8'],
              values: [1, 2, 3]
            }
          }
        }
      ]

      thematicLayers.forEach(layer => {
        if (!overlayLayersRegistry.has(layer.id)) {
          overlayLayersRegistry.register(layer.id, layer)
        }
      })

      // Sync registered layers to global Zustand store
      const registeredLayers = overlayLayersRegistry.list().map(id => overlayLayersRegistry.get(id))
      useGlobalStore.getState().setOverlays(registeredLayers)

    } catch (e) {
      logger.error('Failed to initialize plugins registry:', e)
    }
  }, [])

  return <>{children}</>
}
