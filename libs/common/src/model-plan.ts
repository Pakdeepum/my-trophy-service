import { createHash } from 'node:crypto';
import {
  generationLimits,
  terrainTypes,
  type ProjectArea,
  type ProjectColors,
  type ProjectFrame,
  type ProjectRouteSettings,
  type ProjectTerrainSettings,
} from '@app/contracts';

/**
 * Bump when the mesh pipeline changes output for the same settings.
 * 3: route part, 3MF and STL ZIP.
 * 4: route cleanup scales with the route width; finer footprint simplify.
 */
export const modelPipelineVersion = 4;

/**
 * Grid resolution for a model: cell size in mm and in meters.
 */
export interface GridResolution {
  cellMm: number;
  scaleMmPerMeter: number;
  cellMeters: number;
}

/**
 * Pick the grid cell size. The requested `cellMm` is raised to stay within
 * `minCellMm` and `maxCellsPerSide` (100 mm keeps 0.4 mm; 150 mm uses 0.5 mm;
 * 200 mm uses 0.67 mm).
 */
export function PlanGridResolution(input: {
  sizeMm: number;
  sizeMeters: number;
  cellMm: number;
}): GridResolution {
  const cellMm = Math.max(
    input.cellMm,
    generationLimits.minCellMm,
    input.sizeMm / generationLimits.maxCellsPerSide,
  );
  const scaleMmPerMeter = input.sizeMm / input.sizeMeters;

  return { cellMm, scaleMmPerMeter, cellMeters: cellMm / scaleMmPerMeter };
}

/**
 * Short stable hash of the settings that affect the generated files.
 * Route and terrain colors count (they are written into the 3MF);
 * the base color does not (preview only).
 */
export function ComputeModelConfigHash(project: {
  area: ProjectArea;
  frame: ProjectFrame;
  terrain: ProjectTerrainSettings;
  route: ProjectRouteSettings;
  colors: ProjectColors;
}): string {
  const { area, frame, terrain, route, colors } = project;
  const terrainColors: Record<string, string | undefined> =
    colors.terrainColors;

  // Fixed key order so the hash does not depend on how the record was built
  const canonical = JSON.stringify({
    v: modelPipelineVersion,
    area: [area.centerLat, area.centerLon, area.sizeMeters, area.paddingPct],
    frame: [frame.shape, frame.sizeMm],
    terrain: [
      terrain.exaggerationMode,
      terrain.exaggeration,
      terrain.targetReliefMm,
      terrain.minThicknessMm,
      terrain.cellMm,
    ],
    route: [route.widthMm, route.heightMm],
    colors: [
      colors.routeColor.toLowerCase(),
      ...terrainTypes.map((type) => terrainColors[type]?.toLowerCase() ?? null),
    ],
  });

  return createHash('sha256').update(canonical).digest('hex').slice(0, 16);
}
