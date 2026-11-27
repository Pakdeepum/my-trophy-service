import type { ManifoldToplevel } from 'manifold-3d';
import { BuildFrameOutlineMm } from '@app/common';
import { frameShapes } from '@app/contracts';
import { CountBadEdges } from '../export/mesh-check.js';
import {
  EncodeBinaryStl,
  ParseBinaryStlIndexed,
} from '../export/stl-writer.js';
import type { HeightGrid } from '../grid/grid-reader.js';
import { LoadManifold } from '../manifold/manifold.service.js';
import { BuildTerrainSolid } from './terrain-solid.js';
import { ComputeVerticalScale } from './vertical-scale.js';

/**
 * 101 x 101 grid over 1000 m with a smooth hill (200 m to 300 m).
 */
function HillGrid(): HeightGrid {
  const cols = 101;
  const rows = 101;
  const cellMeters = 10;
  const heights = new Float32Array(cols * rows);

  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const dx = (col - 50) / 50;
      const dy = (row - 50) / 50;

      heights[row * cols + col] =
        200 + 100 * Math.exp(-3 * (dx * dx + dy * dy));
    }
  }

  return {
    heights,
    cols,
    rows,
    cellMeters,
    originX: -500,
    originY: -500,
    minHeight: Math.min(...heights),
    maxHeight: Math.max(...heights),
  };
}

/**
 * Vertical scale for the hill grid at 100 mm over 1000 m.
 */
function HillScale(grid: HeightGrid) {
  return ComputeVerticalScale({
    minHeight: grid.minHeight,
    maxHeight: grid.maxHeight,
    sizeMm: 100,
    sizeMeters: 1000,
    terrain: {
      exaggerationMode: 'auto',
      exaggeration: 1,
      targetReliefMm: 20,
      minThicknessMm: 5.5,
      cellMm: 1,
    },
  });
}

describe('BuildTerrainSolid', () => {
  let wasm: ManifoldToplevel;

  beforeAll(async () => {
    wasm = await LoadManifold();
  });

  it.each(frameShapes)(
    '%s: valid solid matching the outline bounds',
    (shape) => {
      const grid = HillGrid();
      const outline = BuildFrameOutlineMm(shape, 100);
      const solid = BuildTerrainSolid(wasm, grid, HillScale(grid), outline, 1);
      const { min, max } = solid.boundingBox;
      const ys = outline.map((point) => point[1]);

      expect(min[0]).toBeCloseTo(-50, 2);
      expect(max[0]).toBeCloseTo(50, 2);
      expect(min[1]).toBeCloseTo(Math.min(...ys), 2);
      expect(max[1]).toBeCloseTo(Math.max(...ys), 2);
      expect(min[2]).toBeCloseTo(0, 5);
      expect(CountBadEdges(solid.triVerts, solid.numVert)).toBe(0);
    },
  );

  it('rejects a clockwise outline', () => {
    const grid = HillGrid();
    const clockwise = [...BuildFrameOutlineMm('square', 100)].reverse();

    expect(() =>
      BuildTerrainSolid(wasm, grid, HillScale(grid), clockwise, 1),
    ).toThrow();
  });

  it('builds a valid 100 mm square that survives an STL round trip', () => {
    const grid = HillGrid();
    const solid = BuildTerrainSolid(
      wasm,
      grid,
      HillScale(grid),
      BuildFrameOutlineMm('square', 100),
      1,
    );
    const { max } = solid.boundingBox;

    expect(Math.abs(max[2] - 25.5)).toBeLessThan(0.1);
    expect(CountBadEdges(solid.triVerts, solid.numVert)).toBe(0);
    expect(solid.triangleCount).toBeLessThan(1_000_000);

    const parsed = ParseBinaryStlIndexed(
      EncodeBinaryStl(solid.vertProperties, solid.triVerts, solid.numProp),
    );
    const reloaded = new wasm.Manifold(
      new wasm.Mesh({
        numProp: 3,
        vertProperties: parsed.vertProperties,
        triVerts: parsed.triVerts,
      }),
    );

    try {
      expect(reloaded.status()).toBe('NoError');
      expect(reloaded.genus()).toBe(0);
      expect(reloaded.volume()).toBeCloseTo(solid.volume, 0);
    } finally {
      reloaded.delete();
    }
  });
});
