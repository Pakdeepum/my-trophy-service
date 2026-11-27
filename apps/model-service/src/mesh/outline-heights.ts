import {
  BuildOutlineHalfPlanes,
  IsInsideOutline,
  type PlanePoint,
} from '@app/common';
import type { HeightGrid } from '../grid/grid-reader.js';

/**
 * Lowest and highest terrain height (m) of grid nodes inside the outline.
 * `marginMm` grows the outline so every node a bilinear sample inside the cut
 * can use is counted (the top then never drops below the base thickness).
 * Falls back to the whole grid when no node is inside.
 */
export function ComputeOutlineHeightRange(
  grid: HeightGrid,
  outlineMm: PlanePoint[],
  scaleMmPerMeter: number,
  marginMm: number,
): { minHeight: number; maxHeight: number } {
  const planes = BuildOutlineHalfPlanes(outlineMm);
  let minHeight = Infinity;
  let maxHeight = -Infinity;

  for (let row = 0; row < grid.rows; row++) {
    const yMm = (grid.originY + row * grid.cellMeters) * scaleMmPerMeter;

    for (let col = 0; col < grid.cols; col++) {
      const xMm = (grid.originX + col * grid.cellMeters) * scaleMmPerMeter;

      if (!IsInsideOutline(planes, xMm, yMm, marginMm)) {
        continue;
      }

      const height = grid.heights[row * grid.cols + col];

      minHeight = Math.min(minHeight, height);
      maxHeight = Math.max(maxHeight, height);
    }
  }

  if (minHeight === Infinity) {
    return { minHeight: grid.minHeight, maxHeight: grid.maxHeight };
  }

  return { minHeight, maxHeight };
}
