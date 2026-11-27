import { ExcessPrintColors, FitFrameArea } from '@app/common';
import {
  colorLimits,
  exaggerationModes,
  frameShapes,
  frameSizesMm,
  hexColorPattern,
  projectSettingLimits,
  terrainTypes,
  type Bbox,
  type ProjectChanges,
  type ProjectColors,
  type ProjectRecord,
  type TerrainColors,
} from '@app/contracts';

const colorKeys = ['baseColor', 'routeColor', 'buildingColor'] as const;

/**
 * True for a plain object (not null, not an array).
 */
function IsPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * True when an object has no keys other than the allowed ones.
 */
function HasOnlyKeys(
  value: Record<string, unknown>,
  allowed: string[],
): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

/**
 * True for a finite number inside [min, max].
 */
function InRange(value: unknown, min: number, max: number): boolean {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= min &&
    value <= max
  );
}

/**
 * True when a value is a whole multiple of a step (within float noise).
 */
function IsOnStep(value: number, step: number): boolean {
  return Math.abs(value / step - Math.round(value / step)) < 1e-9;
}

/**
 * True for a `#rrggbb` color string.
 */
function IsHexColor(value: unknown): boolean {
  return typeof value === 'string' && hexColorPattern.test(value);
}

/**
 * Number of color settings in a valid `colors` change, or -1 when invalid.
 * Allowed: base, route and building colors, any of the six terrain colors,
 * and the color limit (4 or 7).
 */
function CountColorChanges(colors: unknown): number {
  if (
    !IsPlainObject(colors) ||
    !HasOnlyKeys(colors, [...colorKeys, 'terrainColors', 'maxColors'])
  ) {
    return -1;
  }

  const { terrainColors, maxColors } = colors;
  const colorsValid = colorKeys.every(
    (key) => colors[key] === undefined || IsHexColor(colors[key]),
  );
  const terrainValid =
    terrainColors === undefined ||
    (IsPlainObject(terrainColors) &&
      HasOnlyKeys(terrainColors, [...terrainTypes]) &&
      Object.values(terrainColors).every(IsHexColor));
  const limitValid =
    maxColors === undefined ||
    (colorLimits as readonly unknown[]).includes(maxColors);

  if (!colorsValid || !terrainValid || !limitValid) {
    return -1;
  }

  const terrainCount = IsPlainObject(terrainColors)
    ? Object.keys(terrainColors).length
    : 0;

  return Object.keys(colors).length - (terrainColors ? 1 : 0) + terrainCount;
}

/**
 * Validate PATCH changes received over TCP (mirrors the gateway DTO).
 * At least one setting must be present.
 */
export function ValidateProjectChanges(
  changes: unknown,
): changes is ProjectChanges {
  if (
    !IsPlainObject(changes) ||
    !HasOnlyKeys(changes, [
      'frame',
      'area',
      'terrain',
      'route',
      'buildings',
      'colors',
    ])
  ) {
    return false;
  }

  const { frame, area, terrain, route, buildings, colors } = changes;
  let leafCount = 0;

  if (frame !== undefined) {
    if (!IsPlainObject(frame) || !HasOnlyKeys(frame, ['shape', 'sizeMm'])) {
      return false;
    }

    if (
      frame.shape !== undefined &&
      !(frameShapes as readonly unknown[]).includes(frame.shape)
    ) {
      return false;
    }

    if (
      frame.sizeMm !== undefined &&
      !(frameSizesMm as readonly unknown[]).includes(frame.sizeMm)
    ) {
      return false;
    }

    leafCount += Object.keys(frame).length;
  }

  if (area !== undefined) {
    const validArea =
      IsPlainObject(area) &&
      HasOnlyKeys(area, ['paddingPct']) &&
      (area.paddingPct === undefined ||
        (Number.isInteger(area.paddingPct) &&
          InRange(
            area.paddingPct,
            projectSettingLimits.minPaddingPct,
            projectSettingLimits.maxPaddingPct,
          )));

    if (!validArea) {
      return false;
    }

    leafCount += Object.keys(area).length;
  }

  if (terrain !== undefined) {
    const validTerrain =
      IsPlainObject(terrain) &&
      HasOnlyKeys(terrain, ['exaggerationMode', 'exaggeration']) &&
      (terrain.exaggerationMode === undefined ||
        (exaggerationModes as readonly unknown[]).includes(
          terrain.exaggerationMode,
        )) &&
      (terrain.exaggeration === undefined ||
        InRange(
          terrain.exaggeration,
          projectSettingLimits.minExaggeration,
          projectSettingLimits.maxExaggeration,
        ));

    if (!validTerrain) {
      return false;
    }

    leafCount += Object.keys(terrain).length;
  }

  if (route !== undefined) {
    const validRoute =
      IsPlainObject(route) &&
      HasOnlyKeys(route, ['widthMm']) &&
      (route.widthMm === undefined ||
        (InRange(
          route.widthMm,
          projectSettingLimits.minRouteWidthMm,
          projectSettingLimits.maxRouteWidthMm,
        ) &&
          IsOnStep(
            route.widthMm as number,
            projectSettingLimits.routeWidthStepMm,
          )));

    if (!validRoute) {
      return false;
    }

    leafCount += Object.keys(route).length;
  }

  if (buildings !== undefined) {
    const validBuildings =
      IsPlainObject(buildings) &&
      HasOnlyKeys(buildings, ['enabled']) &&
      (buildings.enabled === undefined ||
        typeof buildings.enabled === 'boolean');

    if (!validBuildings) {
      return false;
    }

    leafCount += Object.keys(buildings).length;
  }

  if (colors !== undefined) {
    const colorCount = CountColorChanges(colors);

    if (colorCount < 0) {
      return false;
    }

    leafCount += colorCount;
  }

  return leafCount > 0;
}

/**
 * Merge color changes. Colors are stored lowercase, so the color count and
 * the config hash do not depend on letter case.
 */
function ApplyColorChanges(
  colors: ProjectColors,
  changes: ProjectChanges['colors'],
): ProjectColors {
  if (!changes) {
    return colors;
  }

  const terrainColors: TerrainColors = { ...colors.terrainColors };

  for (const type of terrainTypes) {
    const color = changes.terrainColors?.[type];

    if (color !== undefined) {
      terrainColors[type] = color.toLowerCase();
    }
  }

  return {
    baseColor: changes.baseColor?.toLowerCase() ?? colors.baseColor,
    routeColor: changes.routeColor?.toLowerCase() ?? colors.routeColor,
    buildingColor: changes.buildingColor?.toLowerCase() ?? colors.buildingColor,
    terrainColors,
    maxColors: changes.maxColors ?? colors.maxColors,
  };
}

/**
 * True when a change pushes a project further over its color limit: more
 * colors over the limit than before. A project that is already over its
 * limit can still save other settings or reduce its colors.
 */
export function WorsensColorLimit(
  before: ProjectRecord,
  after: ProjectRecord,
): boolean {
  return ExcessPrintColors(after) > ExcessPrintColors(before);
}

/**
 * Apply changes to a project. The area is fitted again from the route bbox
 * when the shape or the padding changes; a size-only change keeps the area.
 * The route width is stored rounded to 0.1 mm so no float noise reaches the
 * config hash. The buildings toggle and the colors never refit the area.
 */
export function ApplyProjectChanges(
  project: ProjectRecord,
  routeBbox: Bbox,
  changes: ProjectChanges,
  now: string,
): ProjectRecord {
  const frame = { ...project.frame, ...changes.frame };
  const terrain = { ...project.terrain, ...changes.terrain };
  const buildings = { ...project.buildings, ...changes.buildings };
  const colors = ApplyColorChanges(project.colors, changes.colors);
  const route =
    changes.route?.widthMm === undefined
      ? project.route
      : {
          ...project.route,
          widthMm: Math.round(changes.route.widthMm * 10) / 10,
        };
  const paddingPct = changes.area?.paddingPct ?? project.area.paddingPct;
  const refit =
    changes.frame?.shape !== undefined ||
    changes.area?.paddingPct !== undefined;
  const area = refit
    ? FitFrameArea({ bbox: routeBbox, shape: frame.shape, paddingPct })
    : project.area;

  return {
    ...project,
    frame,
    terrain,
    route,
    buildings,
    colors,
    area,
    updatedAt: now,
  };
}
