import {
  terrainTypes,
  type ColorSlot,
  type ProjectBuildingSettings,
  type ProjectColors,
} from '@app/contracts';

/**
 * Settings that decide which filaments a print needs.
 */
export interface PrintColorInput {
  buildings: ProjectBuildingSettings;
  colors: ProjectColors;
}

/**
 * Color slots that are printed with the model: the six terrain types (counted
 * even when a type is not in the area, so the count does not depend on the
 * data), the route, and the buildings while they are on. The base is printed
 * separately and never counts.
 */
export function PrintSlots(buildings: ProjectBuildingSettings): ColorSlot[] {
  const slots: ColorSlot[] = [...terrainTypes, 'route'];

  if (buildings.enabled) {
    slots.push('buildings');
  }

  return slots;
}

/**
 * Distinct filament ids the print needs, in slot order.
 */
export function PrintFilaments(project: PrintColorInput): string[] {
  return [
    ...new Set(
      PrintSlots(project.buildings).map((slot) => project.colors.filaments[slot]),
    ),
  ];
}

/**
 * Number of distinct print filaments (one printer slot each).
 */
export function CountPrintColors(project: PrintColorInput): number {
  return PrintFilaments(project).length;
}

/**
 * True when some terrain type prints with a filament other than the `terrain`
 * one, so the model needs the land-cover class grid.
 */
export function NeedsLandCover(colors: ProjectColors): boolean {
  return terrainTypes.some(
    (type) => colors.filaments[type] !== colors.filaments.terrain,
  );
}

/**
 * How many filaments a project is over its limit (0 when within it).
 */
export function ExcessPrintColors(project: PrintColorInput): number {
  return Math.max(0, CountPrintColors(project) - project.colors.maxColors);
}
