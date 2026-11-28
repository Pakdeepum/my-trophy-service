import type { HeightGrid } from '../grid/grid-reader.js';
import {
  SmoothHeights,
  SmoothHeightsForExaggeration,
  SmoothingFootprintMeters,
  SmoothingSigmaMeters,
} from './terrain-smooth.js';

/**
 * Square test grid with heights from a function of (col, row).
 */
function MakeGrid(
  size: number,
  cellMeters: number,
  heightAt: (col: number, row: number) => number,
): HeightGrid {
  const heights = new Float32Array(size * size);

  for (let row = 0; row < size; row++) {
    for (let col = 0; col < size; col++) {
      heights[row * size + col] = heightAt(col, row);
    }
  }

  return {
    heights,
    cols: size,
    rows: size,
    cellMeters,
    originX: 0,
    originY: 0,
    minHeight: Math.min(...heights),
    maxHeight: Math.max(...heights),
  };
}

describe('SmoothingSigmaMeters', () => {
  it('adds only what the cell size does not cover', () => {
    expect(SmoothingSigmaMeters(6.5)).toBeCloseTo(Math.sqrt(3600 - 42.25));
    expect(SmoothingSigmaMeters(60)).toBe(0);
    expect(SmoothingSigmaMeters(90)).toBe(0);
    expect(SmoothingSigmaMeters(90, 150)).toBeCloseTo(120);
  });
});

describe('SmoothingFootprintMeters', () => {
  it('grows with the exaggeration above 4x, up to 150 m', () => {
    expect(SmoothingFootprintMeters(1)).toBe(60);
    expect(SmoothingFootprintMeters(4)).toBe(60);
    expect(SmoothingFootprintMeters(6)).toBeCloseTo(90);
    expect(SmoothingFootprintMeters(10)).toBeCloseTo(150);
    expect(SmoothingFootprintMeters(20)).toBe(150);
  });
});

describe('SmoothHeightsForExaggeration', () => {
  /**
   * Flat ground with a checkerboard of +-2 m noise.
   */
  const Noisy = () =>
    MakeGrid(41, 10, (col, row) => 10 + ((col + row) % 2 === 0 ? 2 : -2));

  /**
   * Height range left in the middle of a grid (away from the edges).
   */
  const MiddleRange = (grid: HeightGrid): number => {
    const values: number[] = [];

    for (let row = 15; row <= 25; row++) {
      for (let col = 15; col <= 25; col++) {
        values.push(grid.heights[row * grid.cols + col]);
      }
    }

    return Math.max(...values) - Math.min(...values);
  };

  it('keeps the base footprint for a low exaggeration', () => {
    const grid = Noisy();
    const plain = Noisy();
    const result = SmoothHeightsForExaggeration(grid, () => 3);

    SmoothHeights(plain);

    expect(result.footprintMeters).toBe(60);
    expect(result.sigmaMeters).toBeCloseTo(Math.sqrt(3600 - 100));
    expect(Array.from(grid.heights)).toEqual(Array.from(plain.heights));
  });

  it('smooths the original heights wider for a high exaggeration', () => {
    const grid = Noisy();
    const wide = Noisy();
    const seen: number[] = [];
    const result = SmoothHeightsForExaggeration(grid, (smoothed) => {
      seen.push(smoothed.maxHeight);

      return 10;
    });

    SmoothHeights(wide, 150);

    // The exaggeration was asked of the heights smoothed at 60 m
    expect(seen).toHaveLength(1);
    expect(seen[0]).toBeLessThan(12);
    expect(result.footprintMeters).toBeCloseTo(150);
    expect(result.sigmaMeters).toBeCloseTo(Math.sqrt(150 ** 2 - 100));
    expect(Array.from(grid.heights)).toEqual(Array.from(wide.heights));
    // 4 m of noise is gone (the small grid's repeated edges leave a trace)
    expect(MiddleRange(grid)).toBeLessThan(0.05);
  });
});

describe('SmoothHeights', () => {
  it('leaves wide-area grids as they are', () => {
    const grid = MakeGrid(20, 90, (col, row) => (col * 7 + row * 3) % 5);
    const before = Float32Array.from(grid.heights);

    expect(SmoothHeights(grid)).toBe(0);
    expect(grid.heights).toEqual(before);
  });

  it('removes small noise and keeps the slope', () => {
    // 0.1 m per cell slope east plus a ±2 m checkerboard, 5 m cells
    const grid = MakeGrid(
      80,
      5,
      (col, row) => 300 + col * 0.1 + ((col + row) % 2 === 0 ? 2 : -2),
    );

    expect(SmoothHeights(grid)).toBeGreaterThan(0);

    // Interior nodes, far from the edges: the plane is kept exactly
    for (const col of [30, 40, 50]) {
      const value = grid.heights[40 * 80 + col];

      expect(Math.abs(value - (300 + col * 0.1))).toBeLessThan(0.05);
    }

    expect(grid.maxHeight - grid.minHeight).toBeLessThan(10);
  });

  it('keeps sea nodes at 0 and does not pull the coast down', () => {
    const grid = MakeGrid(40, 5, (col) => (col < 20 ? 0 : 50));

    SmoothHeights(grid);

    expect(grid.heights[10 * 40 + 19]).toBe(0);
    expect(grid.heights[10 * 40 + 20]).toBeCloseTo(50);
    expect(grid.minHeight).toBe(0);
    expect(grid.maxHeight).toBeCloseTo(50);
  });
});
