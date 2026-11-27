import {
  terrainTypes,
  type ProjectBuildingSettings,
  type ProjectColors,
} from '@app/contracts';

/**
 * Settings that decide which colors a print needs.
 */
export interface PrintColorInput {
  buildings: ProjectBuildingSettings;
  colors: ProjectColors;
}

/**
 * Distinct print colors of a project, lowercase, in first-seen order: the six
 * terrain colors (counted even when a type is not in the area, so the count
 * does not depend on the data), the route, and the buildings while they are
 * on. The base color is preview only and does not count.
 */
export function PrintColors(project: PrintColorInput): string[] {
  const { colors } = project;
  const all = [
    ...terrainTypes.map((type) => colors.terrainColors[type]),
    colors.routeColor,
  ];

  if (project.buildings.enabled) {
    all.push(colors.buildingColor);
  }

  return [...new Set(all.map((color) => color.toLowerCase()))];
}

/**
 * Number of distinct print colors (one filament each).
 */
export function CountPrintColors(project: PrintColorInput): number {
  return PrintColors(project).length;
}

/**
 * How many colors a project is over its limit (0 when within it).
 */
export function ExcessPrintColors(project: PrintColorInput): number {
  return Math.max(0, CountPrintColors(project) - project.colors.maxColors);
}
