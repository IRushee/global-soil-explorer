import React, { useEffect } from 'react'
import { rendererRegistry, searchProvidersRegistry, overlayLayersRegistry } from '../plugins/registry'
import { scientificRenderingEngine } from '../map/renderingEngine'
import { logger } from '../utils/logger'
import { NominatimSearchProvider } from '../services/search'
import { OverlayLayer } from '../types'
import { useGlobalStore } from '../store'

const ALL_STUDY_AREAS = ['world', 'india', 'europe']

interface BaseLayerInput {
  id: string
  title: string
  description: string
  category: 'physical' | 'chemical' | 'taxonomy'
  property: string
  units: string
  legendTitle: string
  colors: string[]
  labels: string[]
  depthDependent: boolean
  visible?: boolean
  scientificMetadata: Record<string, string>
}

function makeContinuousLayer(
  input: BaseLayerInput & { stops: number[] }
): OverlayLayer {
  return {
    id: input.id,
    title: input.title,
    description: input.description,
    dataset: 'HWSD v2.0',
    category: input.category,
    renderer: 'maplibre',
    type: 'vector',
    geometryType: 'fill',
    sourceUrl: `/tiles/world/${input.id}/{z}/{x}/{y}.mvt`,
    visible: input.visible ?? false,
    opacity: 0.75,
    minZoom: 0,
    maxZoom: 18,
    queryable: true,
    downloadable: true,
    exportable: true,
    cachePolicy: { maxAgeSeconds: 3600, persist: true },
    refreshPolicy: 'never',
    dependencies: [],
    units: input.units,
    depthDependent: input.depthDependent,
    supportedStudyAreas: ALL_STUDY_AREAS,
    legend: {
      type: 'continuous',
      title: input.legendTitle,
      unit: input.units,
      colors: input.colors,
      labels: input.labels,
      values: input.stops,
    },
    styleRule: {
      type: 'continuous',
      property: input.property,
      colorRamp: {
        colors: input.colors,
        stops: input.stops,
      },
    },
    scientificMetadata: input.scientificMetadata,
  }
}

function makeCategoricalLayer(
  input: BaseLayerInput & { values: number[] }
): OverlayLayer {
  return {
    id: input.id,
    title: input.title,
    description: input.description,
    dataset: 'HWSD v2.0',
    category: input.category,
    renderer: 'maplibre',
    type: 'vector',
    geometryType: 'fill',
    sourceUrl: `/tiles/world/${input.id}/{z}/{x}/{y}.mvt`,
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
    units: input.units,
    depthDependent: input.depthDependent,
    supportedStudyAreas: ALL_STUDY_AREAS,
    legend: {
      type: 'categorical',
      title: input.legendTitle,
      unit: input.units,
      colors: input.colors,
      labels: input.labels,
      values: input.values,
    },
    styleRule: {
      type: 'categorical',
      property: input.property,
      colorRamp: {
        colors: input.colors,
        values: input.values,
      },
    },
    scientificMetadata: input.scientificMetadata,
  }
}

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

      // Register 23 HWSD v2.0 Thematic Soil Layers
      const thematicLayers: OverlayLayer[] = [
        // --- Physical Soil Layers ---
        makeCategoricalLayer({
          id: 'hwsd_texture',
          title: 'Soil Texture (Grouped)',
          description: 'Grouped texture classes (Sandy, Loamy, Clayey).',
          category: 'physical',
          property: 'texture_class',
          units: 'Class',
          legendTitle: 'Grouped Texture Class',
          colors: ['#f59e0b', '#ca8a04', '#713f12'],
          labels: ['Sandy', 'Loamy', 'Clayey'],
          values: [1, 2, 3],
          depthDependent: true,
          scientificMetadata: {
            classificationStandard: 'USDA (Grouped)',
            sourceColumn: 'TEXTURE_USDA',
            depthBasis: 'Horizon-dependent (D1–D7)',
            description: 'Reflects grouped structural properties of soil mapping unit components.',
          },
        }),
        makeCategoricalLayer({
          id: 'hwsd_texture_usda',
          title: 'Soil Texture (USDA)',
          description: 'Detailed 13-class USDA soil texture classification.',
          category: 'physical',
          property: 'usda_texture',
          units: 'Class',
          legendTitle: 'USDA Texture Class',
          colors: [
            '#5c2d16',
            '#7c3f23',
            '#9a4f2b',
            '#8d6e63',
            '#b07144',
            '#6b8e4e',
            '#8fb36b',
            '#c65d3b',
            '#c9973e',
            '#d98245',
            '#e5b85c',
            '#f2d07a',
            '#fbe6a2',
          ],
          labels: [
            'Clay (heavy)',
            'Silty clay',
            'Clay (light)',
            'Silty clay loam',
            'Clay loam',
            'Silt',
            'Silt loam',
            'Sandy clay',
            'Loam',
            'Sandy clay loam',
            'Sandy loam',
            'Loamy sand',
            'Sand',
          ],
          values: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13],
          depthDependent: true,
          scientificMetadata: {
            classificationStandard: 'USDA (D_TEXTURE_USDA)',
            sourceColumn: 'TEXTURE_USDA',
            depthBasis: 'Horizon-dependent (D1–D7)',
            description: '13 USDA textural classes derived from sand, silt, and clay fractions.',
          },
        }),
        makeContinuousLayer({
          id: 'hwsd_sand',
          title: 'Sand Content',
          description: 'Mass fraction of sand particles (0.05–2.0 mm).',
          category: 'physical',
          property: 'sand_pct',
          units: '%',
          legendTitle: 'Sand Content',
          colors: ['#fef9c3', '#fde047', '#f59e0b', '#d97706', '#92400e'],
          labels: ['5%', '25%', '50%', '75%', '95%'],
          stops: [5, 25, 50, 75, 95],
          depthDependent: true,
          scientificMetadata: {
            classificationStandard: 'USDA Particle Size',
            sourceColumn: 'SAND',
            depthBasis: 'Horizon-dependent (D1–D7)',
            description: 'Percentage by weight of sand-sized mineral particles (50–2000 µm).',
          },
        }),
        makeContinuousLayer({
          id: 'hwsd_silt',
          title: 'Silt Content',
          description: 'Mass fraction of silt particles (0.002–0.05 mm).',
          category: 'physical',
          property: 'silt_pct',
          units: '%',
          legendTitle: 'Silt Content',
          colors: ['#f0fdf4', '#bbf7d0', '#4ade80', '#16a34a', '#14532d'],
          labels: ['5%', '18%', '32%', '48%', '67%'],
          stops: [5, 18, 32, 48, 67],
          depthDependent: true,
          scientificMetadata: {
            classificationStandard: 'USDA Particle Size',
            sourceColumn: 'SILT',
            depthBasis: 'Horizon-dependent (D1–D7)',
            description: 'Percentage by weight of silt-sized mineral particles (2–50 µm).',
          },
        }),
        makeContinuousLayer({
          id: 'hwsd_clay',
          title: 'Clay Content',
          description: 'Mass fraction of clay particles (<0.002 mm).',
          category: 'physical',
          property: 'clay_pct',
          units: '%',
          legendTitle: 'Clay Content',
          colors: ['#fff1f2', '#fda4af', '#f43f5e', '#be123c', '#881337'],
          labels: ['2%', '18%', '35%', '52%', '≥72%'],
          stops: [2, 18, 35, 52, 72],
          depthDependent: true,
          scientificMetadata: {
            classificationStandard: 'USDA Particle Size',
            sourceColumn: 'CLAY',
            depthBasis: 'Horizon-dependent (D1–D7)',
            description: 'Percentage by weight of clay-sized mineral particles (<2 µm).',
          },
        }),
        makeContinuousLayer({
          id: 'hwsd_bd',
          title: 'Bulk Density',
          description: 'Soil bulk density (g/cm³)',
          category: 'physical',
          property: 'bulk_density',
          units: 'g/cm³',
          legendTitle: 'Bulk Density',
          colors: ['#eff6ff', '#93c5fd', '#3b82f6', '#1d4ed8', '#1e3a8a'],
          labels: ['0.2', '0.8', '1.2', '1.5', '1.85'],
          stops: [0.2, 0.8, 1.2, 1.5, 1.85],
          depthDependent: true,
          scientificMetadata: {
            classificationStandard: 'HWSD v2.0',
            sourceColumn: 'BULK',
            depthBasis: 'Horizon-dependent (D1–D7)',
            description: 'Oven-dry mass of soil per unit bulk volume including pore space.',
          },
        }),
        makeContinuousLayer({
          id: 'hwsd_coarse',
          title: 'Coarse Fragments',
          description: 'Volumetric percentage of gravel and stones (>2 mm).',
          category: 'physical',
          property: 'coarse_fragments',
          units: '%',
          legendTitle: 'Coarse Fragments',
          colors: ['#fff7ed', '#fed7aa', '#fb923c', '#ea580c', '#9a3412'],
          labels: ['0%', '10%', '25%', '45%', '65%'],
          stops: [0, 10, 25, 45, 65],
          depthDependent: true,
          scientificMetadata: {
            classificationStandard: 'HWSD v2.0',
            sourceColumn: 'COARSE',
            depthBasis: 'Horizon-dependent (D1–D7)',
            description: 'Volume fraction of rock and mineral fragments coarser than 2 mm.',
          },
        }),
        makeContinuousLayer({
          id: 'hwsd_awc',
          title: 'Available Water Capacity',
          description: 'Plant-available soil water storage capacity (mm).',
          category: 'physical',
          property: 'awc_mm',
          units: 'mm',
          legendTitle: 'Available Water Capacity',
          colors: ['#fef3c7', '#7dd3fc', '#0ea5e9', '#0369a1', '#0c4a6e'],
          labels: ['25', '75', '125', '175', '225'],
          stops: [25, 75, 125, 175, 225],
          depthDependent: false,
          scientificMetadata: {
            classificationStandard: 'HWSD v2.0 (D_AWC)',
            sourceColumn: 'AWC',
            depthBasis: 'Profile-level (SMU)',
            description: 'Available water storage capacity integrated across the soil profile.',
          },
        }),

        // --- Chemical Soil Layers ---
        makeContinuousLayer({
          id: 'hwsd_ph',
          title: 'Soil pH (H₂O)',
          description: 'pH across selected soil depth horizon',
          category: 'chemical',
          property: 'ph',
          units: 'pH',
          legendTitle: 'pH Scale',
          colors: ['#ef4444', '#f59e0b', '#eab308', '#10b981', '#a855f7'],
          labels: ['3.8', '5.2', '6.8', '8.0', '9.2'],
          stops: [3.8, 5.2, 6.8, 8.0, 9.2],
          depthDependent: true,
          visible: true,
          scientificMetadata: {
            classificationStandard: '1:5 H₂O',
            sourceColumn: 'PH_WATER',
            depthBasis: 'Horizon-dependent (D1–D7)',
            description: 'Direct measurement of soil acidity/alkalinity in water suspension.',
          },
        }),
        makeContinuousLayer({
          id: 'hwsd_oc',
          title: 'Organic Carbon',
          description: 'Organic carbon content (% weight)',
          category: 'chemical',
          property: 'organic_carbon',
          units: '%',
          legendTitle: 'Organic Carbon',
          colors: ['#fef9c3', '#fde047', '#ca8a04', '#854d0e', '#451a03'],
          labels: ['0%', '1%', '3%', '10%', '≥35%'],
          stops: [0, 1, 3, 10, 35],
          depthDependent: true,
          scientificMetadata: {
            classificationStandard: 'HWSD v2.0',
            sourceColumn: 'ORG_CARBON',
            depthBasis: 'Horizon-dependent (D1–D7)',
            description: 'Key indicator of soil fertility and carbon sequestration capability.',
          },
        }),
        makeContinuousLayer({
          id: 'hwsd_total_n',
          title: 'Total Nitrogen',
          description: 'Total soil nitrogen concentration (g/kg).',
          category: 'chemical',
          property: 'total_n',
          units: 'g/kg',
          legendTitle: 'Total Nitrogen',
          colors: ['#f0fdfa', '#99f6e4', '#2dd4bf', '#0d9488', '#115e59'],
          labels: ['0.1', '0.8', '2.5', '8.0', '≥20'],
          stops: [0.1, 0.8, 2.5, 8.0, 20.0],
          depthDependent: true,
          scientificMetadata: {
            classificationStandard: 'Kjeldahl / Dumas',
            sourceColumn: 'TOTAL_N',
            depthBasis: 'Horizon-dependent (D1–D7)',
            description: 'Total nitrogen concentration supporting nutrient availability.',
          },
        }),
        makeContinuousLayer({
          id: 'hwsd_cec',
          title: 'Cation Exchange Capacity (CEC)',
          description: 'Soil nutrient holding capacity (cmolc/kg).',
          category: 'chemical',
          property: 'cec_soil',
          units: 'cmolc/kg',
          legendTitle: 'CEC Soil',
          colors: ['#faf5ff', '#e9d5ff', '#c084fc', '#9333ea', '#581c87'],
          labels: ['0', '15', '35', '70', '≥120'],
          stops: [0, 15, 35, 70, 120],
          depthDependent: true,
          scientificMetadata: {
            classificationStandard: 'NH₄OAc pH 7.0',
            sourceColumn: 'CEC_SOIL',
            depthBasis: 'Horizon-dependent (D1–D7)',
            description: 'Capacity of bulk soil to retain and exchange nutrient cations.',
          },
        }),
        makeContinuousLayer({
          id: 'hwsd_bs',
          title: 'Base Saturation',
          description: 'Percentage of CEC occupied by basic cations.',
          category: 'chemical',
          property: 'base_saturation',
          units: '%',
          legendTitle: 'Base Saturation',
          colors: ['#ecfdf5', '#a7f3d0', '#34d399', '#059669', '#064e3b'],
          labels: ['0%', '25%', '50%', '75%', '100%'],
          stops: [0, 25, 50, 75, 100],
          depthDependent: true,
          scientificMetadata: {
            classificationStandard: 'HWSD v2.0',
            sourceColumn: 'BSAT',
            depthBasis: 'Horizon-dependent (D1–D7)',
            description: 'Proportion of exchange sites occupied by Ca, Mg, K, and Na.',
          },
        }),
        makeContinuousLayer({
          id: 'hwsd_ec',
          title: 'Electrical Conductivity',
          description: 'Soil salinity via electrical conductivity (dS/m).',
          category: 'chemical',
          property: 'elec_cond',
          units: 'dS/m',
          legendTitle: 'Electrical Conductivity',
          colors: ['#f8fafc', '#fde68a', '#f59e0b', '#dc2626', '#7f1d1d'],
          labels: ['0', '2', '4', '8', '≥24'],
          stops: [0, 2, 4, 8, 24],
          depthDependent: true,
          scientificMetadata: {
            classificationStandard: 'Saturated Paste (ECe)',
            sourceColumn: 'ELEC_COND',
            depthBasis: 'Horizon-dependent (D1–D7)',
            description: 'Indicator of soluble salt concentration and soil salinity stress.',
          },
        }),
        makeContinuousLayer({
          id: 'hwsd_caco3',
          title: 'Calcium Carbonate',
          description: 'Calcium carbonate equivalent content (% weight).',
          category: 'chemical',
          property: 'caco3_pct',
          units: '%',
          legendTitle: 'Calcium Carbonate',
          colors: ['#f5f5f4', '#e7e5e4', '#a8a29e', '#78716c', '#44403c'],
          labels: ['0%', '5%', '15%', '30%', '≥55%'],
          stops: [0, 5, 15, 30, 55],
          depthDependent: true,
          scientificMetadata: {
            classificationStandard: 'CaCO₃ Equivalent',
            sourceColumn: 'TCARBON_EQ',
            depthBasis: 'Horizon-dependent (D1–D7)',
            description: 'Carbonate content buffering soil pH in calcareous regions.',
          },
        }),
        makeContinuousLayer({
          id: 'hwsd_gypsum',
          title: 'Gypsum Content',
          description: 'Calcium sulfate dihydrate content (% weight).',
          category: 'chemical',
          property: 'gypsum_pct',
          units: '%',
          legendTitle: 'Gypsum Content',
          colors: ['#fdf4ff', '#f5d0fe', '#e879f9', '#c026d3', '#701a75'],
          labels: ['0%', '5%', '15%', '35%', '≥65%'],
          stops: [0, 5, 15, 35, 65],
          depthDependent: true,
          scientificMetadata: {
            classificationStandard: 'CaSO₄·2H₂O',
            sourceColumn: 'GYPSUM',
            depthBasis: 'Horizon-dependent (D1–D7)',
            description: 'Gypsum concentration characteristic of arid and gypsic soils.',
          },
        }),
        makeContinuousLayer({
          id: 'hwsd_esp',
          title: 'Exchangeable Sodium (ESP)',
          description: 'Exchangeable sodium percentage indicating sodicity.',
          category: 'chemical',
          property: 'esp_pct',
          units: '%',
          legendTitle: 'Exchangeable Sodium (ESP)',
          colors: ['#fffbeb', '#fed7aa', '#fb7185', '#e11d48', '#881337'],
          labels: ['0%', '6%', '15%', '35%', '≥80%'],
          stops: [0, 6, 15, 35, 80],
          depthDependent: true,
          scientificMetadata: {
            classificationStandard: 'Sodicity Index',
            sourceColumn: 'ESP',
            depthBasis: 'Horizon-dependent (D1–D7)',
            description: 'Percentage of exchange capacity occupied by sodium (>15% sodic).',
          },
        }),

        // --- Hydrology & Taxonomy Layers ---
        makeCategoricalLayer({
          id: 'hwsd_drainage',
          title: 'Soil Drainage Class',
          description: 'Natural drainage rate and soil wetness (7 classes).',
          category: 'taxonomy',
          property: 'drainage_class',
          units: 'Class',
          legendTitle: 'Drainage Class',
          colors: [
            '#d97706',
            '#fbbf24',
            '#14b8a6',
            '#0ea5e9',
            '#3b82f6',
            '#1d4ed8',
            '#1e3a8a',
          ],
          labels: [
            'Excessively Drained',
            'Somewhat Excessively',
            'Well Drained',
            'Moderately Well',
            'Imperfectly Drained',
            'Poorly Drained',
            'Very Poorly Drained',
          ],
          values: [1, 2, 3, 4, 5, 6, 7],
          depthDependent: false,
          scientificMetadata: {
            classificationStandard: 'FAO D_DRAINAGE',
            sourceColumn: 'DRAINAGE',
            depthBasis: 'Profile-level (SMU)',
            description: 'Seven-class natural drainage classification based on internal soil wetness.',
          },
        }),
        makeCategoricalLayer({
          id: 'hwsd_wrb',
          title: 'WRB Soil Reference Groups',
          description: 'World Reference Base classification (32 reference groups).',
          category: 'taxonomy',
          property: 'wrb_group',
          units: 'Group',
          legendTitle: 'WRB Reference Group',
          colors: [
            '#f79804',
            '#ffffbe',
            '#fe0000',
            '#f5d4a1',
            '#cf9804',
            '#914d35',
            '#fef400',
            '#febe00',
            '#4b3dac',
            '#00fefd',
            '#ff8721',
            '#d4d4d4',
            '#8083d9',
            '#fef6a4',
            '#706b66',
            '#ca937f',
            '#d1d1d1',
            '#fa8484',
            '#ffbebe',
            '#ffa77f',
            '#bd6446',
            '#f77d3a',
            '#730000',
            '#0cd900',
            '#fee3a4',
            '#fec2c2',
            '#fe00fa',
            '#f9c2fe',
            '#40c0e9',
            '#91009d',
            '#738e7f',
            '#c500ff',
          ],
          labels: [
            'Acrisols',
            'Alisols',
            'Andosols',
            'Arenosols',
            'Anthrosols',
            'Chernozems',
            'Calcisols',
            'Cambisols',
            'Cryosols',
            'Fluvisols',
            'Ferralsols',
            'Glaciers',
            'Gleysols',
            'Gypsisols',
            'Histosols',
            'Kastanozems',
            'Leptosols',
            'Luvisols',
            'Lixisols',
            'Nitisols',
            'Phaeozems',
            'Planosols',
            'Plinthosols',
            'Podzols',
            'Regosols',
            'Retisols',
            'Solonchaks',
            'Solonetz',
            'Stagnosols',
            'Technosols',
            'Umbrisols',
            'Vertisols',
          ],
          values: [
            1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 17, 18, 19, 20,
            21, 22, 23, 24, 25, 26, 27, 28, 30, 31, 32, 33, 34,
          ],
          depthDependent: false,
          scientificMetadata: {
            classificationStandard: 'IUSS WRB 2014/2022',
            sourceColumn: 'WRB2',
            depthBasis: 'Profile-level (SMU)',
            description: '32 World Reference Base soil groups with official HWSD WRB_Class colors.',
          },
        }),
        makeCategoricalLayer({
          id: 'hwsd_root_depth',
          title: 'Effective Root Depth',
          description: 'Depth limiting root penetration (D_ROOT_DEPTH).',
          category: 'taxonomy',
          property: 'root_depth_class',
          units: 'Class',
          legendTitle: 'Root Depth Class',
          colors: ['#15803d', '#84cc16', '#f59e0b', '#dc2626'],
          labels: [
            'Deep (> 100 cm)',
            'Moderately Deep (< 100 cm)',
            'Shallow (< 50 cm)',
            'Very Shallow (< 10 cm)',
          ],
          values: [1, 2, 3, 4],
          depthDependent: false,
          scientificMetadata: {
            classificationStandard: 'FAO D_ROOT_DEPTH',
            sourceColumn: 'ROOT_DEPTH',
            depthBasis: 'Profile-level (SMU)',
            description: 'Soil depth class before reaching root-restricting bedrock or obstacle.',
          },
        }),
        makeCategoricalLayer({
          id: 'hwsd_koppen',
          title: 'Köppen Climate Zone',
          description: 'Major Köppen-Geiger climate classification zone.',
          category: 'taxonomy',
          property: 'koppen_class',
          units: 'Zone',
          legendTitle: 'Köppen Climate Zone',
          colors: ['#16a34a', '#f59e0b', '#84cc16', '#38bdf8', '#cbd5e1'],
          labels: [
            'Tropical (A)',
            'Arid (B)',
            'Temperate (C)',
            'Cold (D)',
            'Polar (E)',
          ],
          values: [1, 2, 3, 4, 5],
          depthDependent: false,
          scientificMetadata: {
            classificationStandard: 'Köppen-Geiger (D_KOPPEN)',
            sourceColumn: 'KOPPEN',
            depthBasis: 'SMU Climate Context',
            description: 'Five primary climate zones associated with each soil mapping unit.',
          },
        }),
        makeContinuousLayer({
          id: 'hwsd_share',
          title: 'Dominant Soil Share',
          description: 'Areal percentage of the mapping unit represented by the dominant soil (SEQUENCE=1).',
          category: 'taxonomy',
          property: 'share_pct',
          units: '%',
          legendTitle: 'Dominant Soil Share',
          colors: ['#f87171', '#fb923c', '#facc15', '#4ade80', '#059669'],
          labels: ['20%', '40%', '60%', '80%', '100%'],
          stops: [20, 40, 60, 80, 100],
          depthDependent: false,
          scientificMetadata: {
            classificationStandard: 'HWSD v2.0 (SEQUENCE=1)',
            sourceColumn: 'SHARE',
            depthBasis: 'Profile-level (SMU)',
            description: 'Dominant soil component (SEQUENCE=1) share (%) within each soil mapping unit.',
          },
        }),
        makeCategoricalLayer({
          id: 'hwsd_mask',
          title: 'Non-Soil & Bedrock Mask',
          description: 'Distinguishes bedrock horizon termination from rock outcrops, dunes, water, glaciers, and urban/no-data (ocean remains unshaded).',
          category: 'taxonomy',
          property: 'mask_code',
          units: 'Mask',
          legendTitle: 'Non-Soil & Bedrock Mask',
          colors: ['#a8a29e', '#57534e', '#f59e0b', '#38bdf8', '#e2e8f0', '#94a3b8'],
          labels: [
            'Below Bedrock / Shallow Limit',
            'Rock Outcrops (LP/RK)',
            'Dunes & Shifting Sands',
            'Inland Water & Salt Flats',
            'Glaciers & Permanent Ice',
            'Urban / Disturbed / No Data',
          ],
          values: [1, 2, 3, 4, 5, 6],
          depthDependent: true,
          scientificMetadata: {
            classificationStandard: 'HWSD v2.0 Diagnostic Mask',
            sourceColumn: 'SMU_ID / LAYER',
            depthBasis: 'Horizon-dependent (D1–D7)',
            description: 'Separates ocean (outside SMU grid), bedrock termination at the selected depth, rock outcrops, dunes, inland water/salt flats, glaciers, and urban/no-data cells.',
          },
        }),
      ]

      thematicLayers.forEach((layer) => {
        if (!overlayLayersRegistry.has(layer.id)) {
          overlayLayersRegistry.register(layer.id, layer)
        }
      })

      // Sync registered layers and initial stack order, preserving active toggle/opacity across HMR
      const store = useGlobalStore.getState()
      const registeredLayers = overlayLayersRegistry.list().map((id) => overlayLayersRegistry.get(id))
      if (store.overlays.length > 0) {
        const prevById = new Map(store.overlays.map((l) => [l.id, l]))
        const orderById = new Map(store.overlays.map((l, idx) => [l.id, idx]))
        const mergedLayers = registeredLayers
          .map((layer) => {
            const prev = prevById.get(layer.id)
            return prev
              ? { ...layer, visible: prev.visible, opacity: prev.opacity, sourceUrl: prev.sourceUrl }
              : layer
          })
          .sort((a, b) => (orderById.get(a.id) ?? 999) - (orderById.get(b.id) ?? 999))
        store.setOverlays(mergedLayers)
        scientificRenderingEngine.setLayerOrder(mergedLayers.map((l) => l.id))
      } else {
        store.setOverlays(registeredLayers)
        scientificRenderingEngine.setLayerOrder(registeredLayers.map((l) => l.id))
      }
    } catch (e) {
      logger.error('Failed to initialize plugins registry:', e)
    }
  }, [])

  return <>{children}</>
}
