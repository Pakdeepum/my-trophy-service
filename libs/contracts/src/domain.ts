/**
 * Frame outline shapes the terrain piece can be cut to.
 */
export const frameShapes = [
  'pentagon',
  'square',
  'hexagon',
  'circle',
  'ellipse',
] as const;

export type FrameShape = (typeof frameShapes)[number];

/**
 * Terrain piece sizes (widest dimension, mm). Each matches a base variant.
 */
export const frameSizesMm = [100, 150, 200] as const;

export type FrameSizeMm = (typeof frameSizesMm)[number];

/**
 * Land-cover types, each with its own color. `terrain` is the default (bare
 * ground and everything not listed); `forest` is dark green (trees), `green`
 * is light green (shrubs, grass, crops, wetland, moss).
 */
export const terrainTypes = [
  'terrain',
  'water',
  'forest',
  'green',
  'urban',
  'snow',
] as const;

export type TerrainType = (typeof terrainTypes)[number];

/**
 * Selectable limits for the number of distinct print colors (filament slots).
 * 4 fits most multi-color printers; 7 is for testing.
 */
export const colorLimits = [4, 7] as const;

export type ColorLimit = (typeof colorLimits)[number];

/**
 * A color as `#rrggbb`.
 */
export const hexColorPattern = /^#[0-9a-f]{6}$/i;

/**
 * Allowed ranges for user settings.
 */
export const projectSettingLimits = {
  minPaddingPct: 0,
  maxPaddingPct: 100,
  minExaggeration: 0.5,
  maxExaggeration: 20,
  minRouteWidthMm: 0.4,
  maxRouteWidthMm: 2,
  routeWidthStepMm: 0.1,
} as const;

/**
 * Vertical exaggeration modes.
 */
export const exaggerationModes = ['auto', 'manual'] as const;

export type ExaggerationMode = (typeof exaggerationModes)[number];
