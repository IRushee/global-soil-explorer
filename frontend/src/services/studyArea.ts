import { StudyArea } from '../types'
import { ExtensionRegistry } from '../plugins/registry'
import { logger } from '../utils/logger'

export const studyAreaRegistry = new ExtensionRegistry<string, StudyArea>()

// Default Study Areas Registration
const worldStudyArea: StudyArea = {
  id: 'world',
  name: 'Global HWSD Grid',
  projection: 'EPSG:3857',
  bounds: [
    [-180, -90],
    [180, 90],
  ],
  availableDatasets: ['hwsd_v2'],
  defaultZoom: 2.15,
  maxZoom: 18,
  availableBasemaps: ['satellite', 'terrain', 'streets', 'light', 'dark'],
  tileEndpoint: '/tiles/world/{z}/{x}/{y}.mvt',
  apiEndpoint: '/v1/soil',
  plugins: [],
  capabilities: {
    supportsProfiles: true,
    supportsLayers: true,
    supportsTexture: true,
    supportsChemistry: true,
    supportsHydrology: true,
    supportsRaster: true,
    supportsVectorTiles: true,
    supportsOffline: true,
    supportsSearch: true,
    supportsExport: true,
  },
}

const indiaStudyArea: StudyArea = {
  id: 'india',
  name: 'India Regional Grid',
  projection: 'EPSG:3857',
  bounds: [
    [68.1, 6.7],
    [97.4, 35.5],
  ],
  availableDatasets: ['hwsd'],
  defaultZoom: 5,
  maxZoom: 16,
  availableBasemaps: ['satellite', 'terrain', 'streets', 'light', 'dark'],
  tileEndpoint: '/tiles/world/{z}/{x}/{y}.mvt',
  apiEndpoint: '/v1/soil',
  plugins: [],
  capabilities: {
    supportsProfiles: true,
    supportsLayers: true,
    supportsTexture: true,
    supportsChemistry: true,
    supportsHydrology: true,
    supportsRaster: true,
    supportsVectorTiles: true,
    supportsOffline: true,
    supportsSearch: true,
    supportsExport: true,
  },
}

const europeStudyArea: StudyArea = {
  id: 'europe',
  name: 'Central Europe Region',
  projection: 'EPSG:3857',
  bounds: [
    [-10, 35],
    [30, 70],
  ],
  availableDatasets: ['hwsd'],
  defaultZoom: 4,
  maxZoom: 18,
  availableBasemaps: ['satellite', 'terrain', 'streets', 'light', 'dark'],
  tileEndpoint: '/tiles/world/{z}/{x}/{y}.mvt',
  apiEndpoint: '/v1/soil',
  plugins: [],
  capabilities: {
    supportsProfiles: true,
    supportsLayers: true,
    supportsTexture: true,
    supportsChemistry: true,
    supportsHydrology: true,
    supportsRaster: true,
    supportsVectorTiles: true,
    supportsOffline: true,
    supportsSearch: true,
    supportsExport: true,
  },
}

try {
  studyAreaRegistry.register('world', worldStudyArea)
  studyAreaRegistry.register('india', indiaStudyArea)
  studyAreaRegistry.register('europe', europeStudyArea)
  logger.info('Registered default study areas (world, india, europe)')
} catch (e) {
  logger.error('Failed to register default study areas:', e)
}
