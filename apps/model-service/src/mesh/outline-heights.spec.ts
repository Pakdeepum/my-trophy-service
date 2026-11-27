import { BuildFrameOutlineMm } from '@app/common';
import type { HeightGrid } from '../grid/grid-reader.js';
import { ComputeOutlineHeightRange } from './outline-heights.js';

/**
 * Flat 101 x 101 grid over 1000 m (100 m) with a 500 m peak in the north-east corner.
 */
function CornerPeakGrid(): HeightGrid {
  const cols = 101;
  const rows = 101;
  const heights = new Float32Array(cols * rows).fill(100);

  heights[rows * cols - 1] = 500;

  return {
    heights,
    cols,
    rows,
    cellMeters: 10,
    originX: -500,
    originY: -500,
    minHeight: 100,
    maxHeight: 500,
  };
}

describe('ComputeOutlineHeightRange', () => {
  it('ignores a corner peak outside a circle', () => {
    const range = ComputeOutlineHeightRange(
      CornerPeakGrid(),
      BuildFrameOutlineMm('circle', 100),
      0.1,
      1.5,
    );

    expect(range).toEqual({ minHeight: 100, maxHeight: 100 });
  });

  it('includes the corner peak inside a square', () => {
    const range = ComputeOutlineHeightRange(
      CornerPeakGrid(),
      BuildFrameOutlineMm('square', 100),
      0.1,
      1.5,
    );

    expect(range).toEqual({ minHeight: 100, maxHeight: 500 });
  });
});
