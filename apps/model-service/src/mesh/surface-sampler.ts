import { SampleBilinear } from '@app/common';
import type { HeightGrid } from '../grid/grid-reader.js';
import { TopZ, type VerticalScale } from './vertical-scale.js';

/**
 * Terrain top height (mm) at a model position (mm).
 */
export type SurfaceSampler = (xMm: number, yMm: number) => number;

/**
 * Build the sampler shared by the body and every part cut into its surface,
 * so they all use the same height math. Positions outside the grid are
 * clamped to its edge.
 */
export function CreateSurfaceSampler(
  grid: HeightGrid,
  scale: VerticalScale,
): SurfaceSampler {
  return (xMm, yMm) => {
    const col = (xMm / scale.scaleMmPerMeter - grid.originX) / grid.cellMeters;
    const row = (yMm / scale.scaleMmPerMeter - grid.originY) / grid.cellMeters;

    return TopZ(
      scale,
      SampleBilinear(grid.heights, grid.cols, grid.rows, col, row),
    );
  };
}
