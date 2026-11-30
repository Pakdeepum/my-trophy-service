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
 * OSM road classes (`highway=*`), most important first: the 5 major classes,
 * then the minor classes (`roadLimits.minorClasses`), which print only on
 * small areas. `_link` roads are left out.
 */
export const roadClasses = [
  'motorway',
  'trunk',
  'primary',
  'secondary',
  'tertiary',
  'unclassified',
  'residential',
] as const;

export type RoadClass = (typeof roadClasses)[number];

/**
 * Whether a road layer has the minor roads:
 * - `included`: the area is small enough and they are not too dense.
 * - `tooCoarse`: the area is too wide (more than
 *   `roadLimits.minorMaxMetersPerMm`), so they were not asked for.
 * - `tooDense`: they would cover more than `roadLimits.minorMaxCoverage` of
 *   the outline, so they were all dropped.
 */
export const minorRoadStatuses = ['included', 'tooCoarse', 'tooDense'] as const;

export type MinorRoadStatus = (typeof minorRoadStatuses)[number];

/**
 * OSM waterway classes (`waterway=*`) printed into the water region, most
 * important first. Only streams with a `name` are asked for; ditches and
 * drains are left out.
 */
export const waterwayClasses = ['river', 'canal', 'stream'] as const;

export type WaterwayClass = (typeof waterwayClasses)[number];

/**
 * OSM water areas (`natural=water` with one of these `water=*` values)
 * printed into the water region. Ponds, reservoirs, wastewater and water
 * without a `water` tag are left out.
 */
export const waterAreaTypes = ['moat', 'river', 'canal', 'lake'] as const;

export type WaterAreaType = (typeof waterAreaTypes)[number];

/**
 * How buildings print, per project:
 * - `landmarks`: at most 50 of the most prominent buildings, enlarged to a
 *   printable size and placed away from the route, roads and water.
 * - `cityBlocks`: every printable building (merged into blocks from D6 on).
 */
export const buildingModes = ['landmarks', 'cityBlocks'] as const;

export type BuildingMode = (typeof buildingModes)[number];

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
 * Nozzle sizes (mm) a project can print with, per project (default 0.4).
 * The nozzle sets the narrowest parts that stand up from the terrain
 * (buildings and landmark models) and the landmark model size
 * (`nozzleProfiles`).
 */
export const nozzleSizesMm = [0.4, 0.2] as const;

export type NozzleMm = (typeof nozzleSizesMm)[number];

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
 * terrain types, the route, the buildings, the roads, the base, and the
 * nameplate and its letters. The base and the nameplate are printed
 * separately, so they never count toward the color limit.
 */
export const colorSlots = [
  ...terrainTypes,
  'route',
  'buildings',
  'roads',
  'base',
  'plate',
  'plateText',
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
  // Nameplate text: at most 2 lines; a rough cap per line (the real limit
  // depends on the shape and size, `PlateLineLimits`)
  maxPlateLines: 2,
  maxPlateLineChars: 200,
} as const;

/**
 * Vertical exaggeration modes.
 */
export const exaggerationModes = ['auto', 'manual'] as const;

export type ExaggerationMode = (typeof exaggerationModes)[number];
