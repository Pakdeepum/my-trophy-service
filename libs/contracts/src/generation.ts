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
} as const;

/**
 * Roles of generated model files: the body, the route, or one terrain color part.
 */
export const modelFileRoles = [
  'body',
  'route',
  'terrain',
  'water',
  'snow',
  'vegetation',
] as const;

export type ModelFileRole = (typeof modelFileRoles)[number];

/**
 * Formats of generated model files.
 */
export const modelFileFormats = ['stl'] as const;

export type ModelFileFormat = (typeof modelFileFormats)[number];
