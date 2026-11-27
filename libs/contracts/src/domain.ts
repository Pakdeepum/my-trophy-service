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
export const frameSizesMm = [50, 100, 150] as const;

export type FrameSizeMm = (typeof frameSizesMm)[number];

/**
 * Terrain types that can have their own color. `terrain` is the default.
 */
export const terrainTypes = ['terrain', 'water', 'snow', 'vegetation'] as const;

export type TerrainType = (typeof terrainTypes)[number];

/**
 * Allowed ranges for user settings.
 */
export const projectSettingLimits = {
  minPaddingPct: 0,
  maxPaddingPct: 100,
  minExaggeration: 0.5,
  maxExaggeration: 20,
} as const;

/**
 * Vertical exaggeration modes.
 */
export const exaggerationModes = ['auto', 'manual'] as const;

export type ExaggerationMode = (typeof exaggerationModes)[number];
