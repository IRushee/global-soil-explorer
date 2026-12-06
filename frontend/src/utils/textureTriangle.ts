/** Canonical 12-class USDA soil texture triangle geometry in ternary (sand, silt, clay) coordinates. */

export interface TexturePoint {
  x: number
  y: number
}

export interface UsdaTextureZone {
  id: string
  code: string
  /** Ternary vertices as [sand%, silt%, clay%] summing to 100. */
  vertices: ReadonlyArray<readonly [number, number, number]>
  /** Visual centroid in [sand%, silt%, clay%] for placing compact code labels. */
  labelCenter: readonly [number, number, number]
}

export const TRIANGLE_BOUNDS = {
  clayTop: { x: 130, y: 18 },
  sandLeft: { x: 26, y: 194 },
  siltRight: { x: 234, y: 194 },
} as const

/** Canonical NRCS / USDA Soil Survey Manual textural class boundaries. */
export const USDA_TEXTURE_ZONES: readonly UsdaTextureZone[] = [
  {
    id: 'Clay',
    code: 'C',
    vertices: [[0, 0, 100], [45, 0, 55], [45, 15, 40], [20, 40, 40], [0, 40, 60]],
    labelCenter: [21, 19, 60],
  },
  {
    id: 'Silty clay',
    code: 'SiC',
    vertices: [[0, 40, 60], [20, 40, 40], [0, 60, 40]],
    labelCenter: [7, 46, 47],
  },
  {
    id: 'Sandy clay',
    code: 'SC',
    vertices: [[45, 0, 55], [65, 0, 35], [45, 20, 35]],
    labelCenter: [52, 6, 42],
  },
  {
    id: 'Silty clay loam',
    code: 'SiCL',
    vertices: [[0, 60, 40], [20, 40, 40], [20, 53, 27], [0, 73, 27]],
    labelCenter: [10, 57, 33],
  },
  {
    id: 'Clay loam',
    code: 'CL',
    vertices: [[20, 40, 40], [45, 15, 40], [45, 28, 27], [20, 53, 27]],
    labelCenter: [33, 34, 33],
  },
  {
    id: 'Sandy clay loam',
    code: 'SCL',
    vertices: [[45, 20, 35], [65, 0, 35], [80, 0, 20], [52, 28, 20], [45, 28, 27]],
    labelCenter: [60, 14, 26],
  },
  {
    id: 'Silt',
    code: 'Si',
    vertices: [[0, 100, 0], [20, 80, 0], [8, 80, 12], [0, 88, 12]],
    labelCenter: [7, 88, 5],
  },
  {
    id: 'Silt loam',
    code: 'SiL',
    vertices: [[0, 88, 12], [8, 80, 12], [20, 80, 0], [50, 50, 0], [23, 50, 27], [0, 73, 27]],
    labelCenter: [21, 65, 14],
  },
  {
    id: 'Loam',
    code: 'L',
    vertices: [[23, 50, 27], [45, 28, 27], [52, 28, 20], [52, 41, 7], [43, 50, 7]],
    labelCenter: [41, 41, 18],
  },
  {
    id: 'Sandy loam',
    code: 'SL',
    vertices: [[85, 0, 15], [80, 0, 20], [52, 28, 20], [52, 41, 7], [43, 50, 7], [50, 50, 0], [70, 30, 0]],
    labelCenter: [65, 25, 10],
  },
  {
    id: 'Loamy sand',
    code: 'LS',
    vertices: [[85, 15, 0], [70, 30, 0], [85, 0, 15], [90, 0, 10]],
    labelCenter: [82, 12, 6],
  },
  {
    id: 'Sand',
    code: 'S',
    vertices: [[100, 0, 0], [85, 15, 0], [90, 0, 10]],
    labelCenter: [92, 5, 3],
  },
]

/** Project (sand, silt, clay) percentages into SVG coordinates inside TRIANGLE_BOUNDS. */
export function projectTexturePoint(sand: number, silt: number, clay: number): TexturePoint | null {
  const sum = sand + silt + clay
  if (sum <= 0) return null
  const sa = sand / sum
  const si = silt / sum
  const cl = clay / sum
  const { sandLeft, siltRight, clayTop } = TRIANGLE_BOUNDS
  return {
    x: Number((sa * sandLeft.x + si * siltRight.x + cl * clayTop.x).toFixed(1)),
    y: Number((sa * sandLeft.y + si * siltRight.y + cl * clayTop.y).toFixed(1)),
  }
}

/** Build SVG polygon points attribute string for a zone's ternary vertices. */
export function zonePolygonPoints(vertices: ReadonlyArray<readonly [number, number, number]>): string {
  return vertices
    .map(([sa, si, cl]) => {
      const pt = projectTexturePoint(sa, si, cl)
      return pt ? `${pt.x},${pt.y}` : ''
    })
    .filter(Boolean)
    .join(' ')
}

/** Map HWSD USDA texture descriptions (including Clay light/heavy) onto the 12 USDA polygon IDs. */
export function matchUsdaPolygonId(usdaDescription?: string | null): string | null {
  if (!usdaDescription) return null
  const normalized = usdaDescription.trim().toLowerCase()
  if (normalized === 'clay (heavy)' || normalized === 'clay (light)' || normalized === 'clay') {
    return 'Clay'
  }
  const match = USDA_TEXTURE_ZONES.find((z) => z.id.toLowerCase() === normalized)
  return match ? match.id : null
}
