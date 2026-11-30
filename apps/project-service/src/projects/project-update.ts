import {
  ExcessPrintColors,
  FitFrameArea,
  NormalizePlateLines,
} from '@app/common';
import {
  buildingModes,
  colorLimits,
  colorSlots,
  exaggerationModes,
  filamentIdMaxLength,
  filamentIdPattern,
  filamentMaterials,
  frameShapes,
  frameSizesMm,
  nozzleSizesMm,
  projectSettingLimits,
  type Bbox,
  type Filament,
  type ProjectChanges,
  type ProjectColors,
  type ProjectRecord,
} from '@app/contracts';
import { MatchFilament } from '../filaments/filament-match.js';

/**
 * A filament in a color change that cannot be used: unknown, of another
 * material, or no longer available. `slot` is `material` when the new
 * material has no available filaments at all.
 */
export class FilamentChangeError extends Error {
  constructor(
    readonly slot: string,
    readonly filamentId: string,
  ) {
    super(`Filament ${filamentId} cannot be used for ${slot}`);
    this.name = 'FilamentChangeError';
  }
}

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
 * True for a string shaped like a filament id (the catalog check comes later).
 */
function IsFilamentId(value: unknown): boolean {
  return (
    typeof value === 'string' &&
    value.length <= filamentIdMaxLength &&
    filamentIdPattern.test(value)
  );
}

/**
 * Number of color settings in a valid `colors` change, or -1 when invalid.
 * Allowed: the material, a filament id for any color slot, and the color
 * limit (4 or 7). Whether the ids exist is checked against the catalog later.
 */
function CountColorChanges(colors: unknown): number {
  if (
    !IsPlainObject(colors) ||
    !HasOnlyKeys(colors, ['material', 'filaments', 'maxColors'])
  ) {
    return -1;
  }

  const { material, filaments, maxColors } = colors;
  const materialValid =
    material === undefined ||
    (filamentMaterials as readonly unknown[]).includes(material);
  const filamentsValid =
    filaments === undefined ||
    (IsPlainObject(filaments) &&
      HasOnlyKeys(filaments, [...colorSlots]) &&
      Object.values(filaments).every(IsFilamentId));
  const limitValid =
    maxColors === undefined ||
    (colorLimits as readonly unknown[]).includes(maxColors);

  if (!materialValid || !filamentsValid || !limitValid) {
    return -1;
  }

  const filamentCount = IsPlainObject(filaments)
    ? Object.keys(filaments).length
    : 0;

  return Object.keys(colors).length - (filaments ? 1 : 0) + filamentCount;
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
      'roads',
      'print',
      'colors',
      'plate',
    ])
  ) {
    return false;
  }

  const {
    frame,
    area,
    terrain,
    route,
    buildings,
    roads,
    print,
    colors,
    plate,
  } = changes;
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
      HasOnlyKeys(buildings, ['enabled', 'mode']) &&
      (buildings.enabled === undefined ||
        typeof buildings.enabled === 'boolean') &&
      (buildings.mode === undefined ||
        (buildingModes as readonly unknown[]).includes(buildings.mode));

    if (!validBuildings) {
      return false;
    }

    leafCount += Object.keys(buildings).length;
  }

  if (roads !== undefined) {
    const validRoads =
      IsPlainObject(roads) &&
      HasOnlyKeys(roads, ['enabled']) &&
      (roads.enabled === undefined || typeof roads.enabled === 'boolean');

    if (!validRoads) {
      return false;
    }

    leafCount += Object.keys(roads).length;
  }

  if (print !== undefined) {
    const validPrint =
      IsPlainObject(print) &&
      HasOnlyKeys(print, ['nozzleMm']) &&
      (print.nozzleMm === undefined ||
        (nozzleSizesMm as readonly unknown[]).includes(print.nozzleMm));

    if (!validPrint) {
      return false;
    }

    leafCount += Object.keys(print).length;
  }

  if (colors !== undefined) {
    const colorCount = CountColorChanges(colors);

    if (colorCount < 0) {
      return false;
    }

    leafCount += colorCount;
  }

  // Nameplate lines: strings only, at most 2 of at most 200 characters (the
  // limits of the shape and size are checked after the merge)
  if (plate !== undefined) {
    const validPlate =
      IsPlainObject(plate) &&
      HasOnlyKeys(plate, ['lines']) &&
      (plate.lines === undefined ||
        (Array.isArray(plate.lines) &&
          plate.lines.length <= projectSettingLimits.maxPlateLines &&
          plate.lines.every(
            (line) =>
              typeof line === 'string' &&
              line.length <= projectSettingLimits.maxPlateLineChars,
          )));

    if (!validPlate) {
      return false;
    }

    leafCount += Object.keys(plate).length;
  }

  return leafCount > 0;
}

/**
 * Merge color changes against the catalog.
 * - A material change moves every slot that was not sent to the matching
 *   available filament of the new material (same name, else nearest color).
 *   Equal filaments map to equal matches, so the color count cannot grow.
 * - A slot that was sent must name a catalog filament of the resulting
 *   material that is available, or the slot's current filament.
 * Throws FilamentChangeError otherwise.
 */
export function ApplyColorChanges(
  colors: ProjectColors,
  changes: ProjectChanges['colors'],
  catalog: ReadonlyMap<string, Filament>,
): ProjectColors {
  if (!changes) {
    return colors;
  }

  const material = changes.material ?? colors.material;
  const filaments = { ...colors.filaments };

  if (material !== colors.material) {
    const candidates = [...catalog.values()].filter(
      (filament) =>
        filament.material === material && filament.available !== false,
    );

    for (const slot of colorSlots) {
      if (changes.filaments?.[slot] !== undefined) {
        continue;
      }

      const current = catalog.get(filaments[slot]);
      const match = current
        ? MatchFilament(current, candidates)
        : (candidates[0] ?? null);

      if (!match) {
        throw new FilamentChangeError('material', material);
      }

      filaments[slot] = match.id;
    }
  }

  for (const slot of colorSlots) {
    const id = changes.filaments?.[slot];

    if (id === undefined) {
      continue;
    }

    const filament = catalog.get(id);
    const usable =
      filament !== undefined &&
      filament.material === material &&
      (filament.available !== false || id === colors.filaments[slot]);

    if (!usable) {
      throw new FilamentChangeError(slot, id);
    }

    filaments[slot] = id;
  }

  return {
    material,
    filaments,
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
 * config hash. The buildings and roads toggles, the nozzle, the colors and
 * the nameplate text never refit the area. Nameplate lines are stored without
 * empty lines at the end; their limits are checked by the caller.
 * Color changes are checked against the catalog (see `ApplyColorChanges`).
 */
export function ApplyProjectChanges(
  project: ProjectRecord,
  routeBbox: Bbox,
  changes: ProjectChanges,
  now: string,
  catalog: ReadonlyMap<string, Filament>,
): ProjectRecord {
  const frame = { ...project.frame, ...changes.frame };
  const terrain = { ...project.terrain, ...changes.terrain };
  const buildings = { ...project.buildings, ...changes.buildings };
  const roads = { ...project.roads, ...changes.roads };
  const print = { ...project.print, ...changes.print };
  const colors = ApplyColorChanges(project.colors, changes.colors, catalog);
  const plate =
    changes.plate?.lines === undefined
      ? project.plate
      : { lines: NormalizePlateLines(changes.plate.lines) };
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
    roads,
    print,
    colors,
    plate,
    area,
    updatedAt: now,
  };
}
