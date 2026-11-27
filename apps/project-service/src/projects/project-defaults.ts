import { CountPrintColors, FitFrameArea } from '@app/common';
import {
  colorLimits,
  hexColorPattern,
  type Bbox,
  type ColorLimit,
  type ProjectColors,
  type ProjectRecord,
  type TerrainColors,
} from '@app/contracts';

/**
 * Input for building a new project record with default settings.
 */
export interface DefaultProjectInput {
  id: string;
  name: string;
  gpxFileId: string;
  bbox: Bbox;
  now: string;
}

const defaultPaddingPct = 10;
const defaultRouteWidthMm = 0.8;

// New projects start with buildings off; rows stored before the toggle existed read as on
const defaultBuildingsEnabled = false;
const legacyBuildingsEnabled = true;

const defaultColorLimit: ColorLimit = 4;
const defaultBaseColor = '#3a3a3a';
const defaultRouteColor = '#d32f2f';
const defaultBuildingColor = '#e0e0e0';
const defaultLandColor = '#c9b38f';
const defaultWaterColor = '#4a90d9';

/**
 * Default terrain colors: every land type uses the land color and water is
 * blue. A new project then prints 3 colors (land, water, route), and turning
 * buildings on adds a 4th, so it stays within the 4-color limit.
 */
function DefaultTerrainColors(): TerrainColors {
  return {
    terrain: defaultLandColor,
    water: defaultWaterColor,
    forest: defaultLandColor,
    green: defaultLandColor,
    urban: defaultLandColor,
    snow: defaultLandColor,
  };
}

/**
 * A stored `#rrggbb` color in lowercase, or undefined when it is missing or invalid.
 */
function PickColor(value: unknown): string | undefined {
  return typeof value === 'string' && hexColorPattern.test(value)
    ? value.toLowerCase()
    : undefined;
}

/**
 * Terrain colors of a stored row in the six-type set. Stored colors are kept.
 * The old `vegetation` color goes to both `forest` and `green`. A missing land
 * type uses the row's terrain color (the old fallback rule), and a missing
 * water color the default blue.
 */
function MigrateTerrainColors(
  stored: Record<string, unknown> | undefined,
): TerrainColors {
  const terrain = PickColor(stored?.terrain) ?? defaultLandColor;
  const vegetation = PickColor(stored?.vegetation);

  return {
    terrain,
    water: PickColor(stored?.water) ?? defaultWaterColor,
    forest: PickColor(stored?.forest) ?? vegetation ?? terrain,
    green: PickColor(stored?.green) ?? vegetation ?? terrain,
    urban: PickColor(stored?.urban) ?? terrain,
    snow: PickColor(stored?.snow) ?? terrain,
  };
}

/**
 * Build a new project with default settings. The area auto-fits the route
 * bbox plus padding. Buildings start off.
 */
export function BuildDefaultProject(input: DefaultProjectInput): ProjectRecord {
  return {
    id: input.id,
    name: input.name,
    gpxFileId: input.gpxFileId,
    area: FitFrameArea({
      bbox: input.bbox,
      shape: 'square',
      paddingPct: defaultPaddingPct,
    }),
    frame: { shape: 'square', sizeMm: 100 },
    terrain: {
      exaggerationMode: 'auto',
      exaggeration: 1,
      targetReliefMm: 20,
      minThicknessMm: 5.5,
      cellMm: 0.4,
    },
    route: { widthMm: defaultRouteWidthMm, heightMm: 0.8 },
    buildings: { enabled: defaultBuildingsEnabled },
    colors: {
      baseColor: defaultBaseColor,
      routeColor: defaultRouteColor,
      buildingColor: defaultBuildingColor,
      terrainColors: DefaultTerrainColors(),
      maxColors: defaultColorLimit,
    },
    createdAt: input.now,
    updatedAt: input.now,
  };
}

/**
 * Fill settings added after a project was stored, so old rows read like new
 * ones: the buildings toggle (on for old rows), the building color, the six
 * terrain colors and the color limit (4). A water color added here falls back
 * to the terrain color when it would push the row over its limit. Nothing is
 * written back here; the next update stores the result.
 */
export function WithProjectDefaults(project: ProjectRecord): ProjectRecord {
  const stored = project as Omit<ProjectRecord, 'buildings' | 'colors'> & {
    buildings?: { enabled?: unknown };
    colors?: {
      baseColor?: unknown;
      routeColor?: unknown;
      buildingColor?: unknown;
      terrainColors?: Record<string, unknown>;
      maxColors?: unknown;
    };
  };
  const storedColors = stored.colors;
  const buildings = {
    enabled:
      typeof stored.buildings?.enabled === 'boolean'
        ? stored.buildings.enabled
        : legacyBuildingsEnabled,
  };
  const colors: ProjectColors = {
    baseColor: PickColor(storedColors?.baseColor) ?? defaultBaseColor,
    routeColor: PickColor(storedColors?.routeColor) ?? defaultRouteColor,
    buildingColor:
      PickColor(storedColors?.buildingColor) ?? defaultBuildingColor,
    terrainColors: MigrateTerrainColors(storedColors?.terrainColors),
    maxColors: (colorLimits as readonly unknown[]).includes(
      storedColors?.maxColors,
    )
      ? (storedColors?.maxColors as ColorLimit)
      : defaultColorLimit,
  };
  const waterAdded = PickColor(storedColors?.terrainColors?.water) === undefined;

  // A default water color must not push an old row over its limit
  if (waterAdded && CountPrintColors({ buildings, colors }) > colors.maxColors) {
    colors.terrainColors.water = colors.terrainColors.terrain;
  }

  return { ...project, buildings, colors };
}
