import { createHash } from 'node:crypto';
import {
  generationLimits,
  type ProjectArea,
  type ProjectFrame,
  type ProjectTerrainSettings,
} from '@app/contracts';

/**
 * Bump when the mesh pipeline changes output for the same settings.
 */
export const modelPipelineVersion = 1;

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
 * `minCellMm` and `maxCellsPerSide` (100 mm keeps 0.4 mm; 150 mm uses 0.5 mm).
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
 * Short stable hash of the settings that affect the generated model.
 */
export function ComputeModelConfigHash(project: {
  area: ProjectArea;
  frame: ProjectFrame;
  terrain: ProjectTerrainSettings;
}): string {
  const { area, frame, terrain } = project;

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
  });

  return createHash('sha256').update(canonical).digest('hex').slice(0, 16);
}
