import { FitFrameArea } from '@app/common';
import {
  exaggerationModes,
  frameShapes,
  frameSizesMm,
  projectSettingLimits,
  type Bbox,
  type ProjectChanges,
  type ProjectRecord,
} from '@app/contracts';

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
 * Validate PATCH changes received over TCP (mirrors the gateway DTO).
 * At least one setting must be present.
 */
export function ValidateProjectChanges(
  changes: unknown,
): changes is ProjectChanges {
  if (
    !IsPlainObject(changes) ||
    !HasOnlyKeys(changes, ['frame', 'area', 'terrain', 'route', 'buildings'])
  ) {
    return false;
  }

  const { frame, area, terrain, route, buildings } = changes;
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

  return leafCount > 0;
}

/**
 * Apply changes to a project. The area is fitted again from the route bbox
 * when the shape or the padding changes; a size-only change keeps the area.
 * The route width is stored rounded to 0.1 mm so no float noise reaches the
 * config hash. The buildings toggle never refits the area.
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
    area,
    updatedAt: now,
  };
}
