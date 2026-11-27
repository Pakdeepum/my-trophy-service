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
 * ESA WorldCover class -> terrain type. Valid classes not listed (60 bare,
 * and any new class) map to `terrain`; class 0 is no data.
 */
export const worldCoverTypeByClass: Readonly<Record<number, TerrainType>> = {
  10: 'forest',
  20: 'green',
  30: 'green',
  40: 'green',
  50: 'urban',
  60: 'terrain',
  70: 'snow',
  80: 'water',
  90: 'green',
  95: 'forest',
  100: 'green',
};

/**
 * Class grid value for "no land-cover data" (open sea, or a missing
 * WorldCover tile). Other values are indexes into `terrainTypes`.
 */
export const landCoverNoData = 255;

/**
 * OSM major road classes (`highway=*`), most important first. `_link` roads
 * are left out.
 */
export const roadClasses = [
  'motorway',
  'trunk',
  'primary',
  'secondary',
  'tertiary',
] as const;

export type RoadClass = (typeof roadClasses)[number];

/**
 * Tie-break order of terrain types (higher wins): water first, then snow,
 * urban, forest, green, and the default terrain last. Used when WorldCover is
 * resampled and when color regions are cleaned up.
 */
export const terrainTypePriority: Readonly<Record<TerrainType, number>> = {
  water: 5,
  snow: 4,
  urban: 3,
  forest: 2,
  green: 1,
  terrain: 0,
};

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
 * Filament materials. A print uses one material, because PLA and PETG bond
 * poorly to each other.
 */
export const filamentMaterials = ['pla', 'petg'] as const;

export type FilamentMaterial = (typeof filamentMaterials)[number];

/**
 * Color slots of a project, each set to one catalog filament: the six
 * terrain types, the route, the buildings, the roads and the base. The base
 * is printed separately, so it never counts toward the color limit.
 */
export const colorSlots = [
  ...terrainTypes,
  'route',
  'buildings',
  'roads',
  'base',
] as const;

export type ColorSlot = (typeof colorSlots)[number];

/**
 * Filament id: a kebab-case slug `<brand>-<group>-<color>`, at most
 * `filamentIdMaxLength` characters. An id never changes once used.
 */
export const filamentIdPattern = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export const filamentIdMaxLength = 64;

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
