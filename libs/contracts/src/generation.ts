/**
 * Limits for terrain grids and model generation.
 */
export const generationLimits = {
  minCellMm: 0.2,
  maxCellsPerSide: 300,
  maxGridCells: 1_000_000,
  maxTiles: 64,
  maxTriangles: 1_000_000,
  minThicknessMm: 5.5,
  simplifyToleranceMm: 0.02,
  maxTileZoom: 15,
  maxAutoExaggeration: 10,

  // Two 0.4 mm nozzle widths: gaps narrower than this are filled, and it caps
  // the size of edge pieces the route cleanup removes. Not the route width.
  minFeatureMm: 0.8,

  // Hairline gap between parts. Export rounds coordinates (3MF 4 decimals,
  // STL float32), so faces that touch exactly would overlap after export;
  // the gap keeps parts disjoint and is far below print resolution.
  partGapMm: 0.001,
} as const;

/**
 * Route ribbon geometry.
 * - `simplifyMm`: Douglas-Peucker tolerance on the model, mm.
 * - `embedMm`: how deep the ribbon sits below the terrain surface.
 * - `circleSegments`: segments of each round cap and offset corner.
 * - `edgeOvershootMm`: the ribbon is built this far past the outline, then trimmed flush.
 * - `minStepMm`: consecutive points closer than this are dropped.
 * - `maxPoints`: upper bound of stored route points.
 * - `openWidthRatio`: the opening removes pieces narrower than
 *   min(minFeatureMm, openWidthRatio x width), so it never erases the ribbon.
 */
export const routeGeometry = {
  simplifyMm: 0.2,
  embedMm: 0.6,
  circleSegments: 16,
  edgeOvershootMm: 0.1,
  minStepMm: 0.01,
  maxPoints: 5000,
  openWidthRatio: 0.8,
} as const;

/**
 * Building heights from OSM tags.
 * - `defaultHeightM`: used when a building has neither `height` nor `building:levels`.
 * - `levelHeightM`: height of one `building:levels` level.
 * - `maxHeightM` / `maxLevels`: larger tag values are treated as invalid.
 */
export const buildingHeights = {
  defaultHeightM: 6,
  levelHeightM: 3,
  maxHeightM: 1000,
  maxLevels: 200,
} as const;

/**
 * Limits of the printable building layer.
 * - `minWidthMm` / `minAreaMm2`: smaller footprints (and holes) cannot print and are dropped (holes are filled).
 * - `simplifyMm`: Douglas-Peucker tolerance on footprints, mm at print scale.
 * - `maxBuildings` / `maxTotalVertices`: the largest buildings are kept up to these caps.
 * - `maxAreaMeters`: above this `sizeMeters`, buildings are skipped and the layer is empty.
 */
export const buildingLimits = {
  minWidthMm: 0.8,
  minAreaMm2: 1,
  simplifyMm: 0.05,
  maxBuildings: 5000,
  maxTotalVertices: 60_000,
  maxAreaMeters: 40_000,
} as const;

/**
 * Building solids on the model.
 * - `embedMm`: the flat bottom sits this far below the lowest ground under the footprint.
 * - `minRoofClearanceMm`: the roof is at least this far above the highest ground
 *   under the footprint, so uphill buildings on steep slopes stay visible.
 * - `maxPrintHeightMm`: taller buildings are clamped to this height above the ground.
 */
export const buildingGeometry = {
  embedMm: 0.6,
  minRoofClearanceMm: 0.4,
  maxPrintHeightMm: 20,
} as const;

/**
 * Roles of model parts: the body (the `terrain` type), the route, the
 * buildings, or one other terrain type.
 */
export const modelPartRoles = [
  'body',
  'route',
  'buildings',
  'water',
  'forest',
  'green',
  'urban',
  'snow',
] as const;

export type ModelPartRole = (typeof modelPartRoles)[number];

/**
 * Roles of files that bundle all parts: `model` (3MF) and `parts` (STL ZIP).
 */
export const modelBundleRoles = ['model', 'parts'] as const;

export type ModelBundleRole = (typeof modelBundleRoles)[number];

/**
 * Roles of generated model files.
 */
export const modelFileRoles = [...modelPartRoles, ...modelBundleRoles] as const;

export type ModelFileRole = (typeof modelFileRoles)[number];

/**
 * Formats of generated model files.
 */
export const modelFileFormats = ['stl', '3mf', 'zip'] as const;

export type ModelFileFormat = (typeof modelFileFormats)[number];

/**
 * HTTP content type per model file format.
 */
export const modelFileContentTypes: Record<ModelFileFormat, string> = {
  stl: 'model/stl',
  '3mf': 'model/3mf',
  zip: 'application/zip',
};
