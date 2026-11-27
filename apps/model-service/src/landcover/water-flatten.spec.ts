import { FlattenWater } from './water-flatten.js';

describe('FlattenWater', () => {
  it('sets a nearly level water patch to its 10th percentile', () => {
    // 4 x 3 grid: water (1) in the west two columns, land elsewhere
    const labels = Uint8Array.from([1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0]);
    const heights = Float32Array.from([
      100, 101, 150, 160, 102, 103, 150, 160, 104, 105, 150, 160,
    ]);
    const count = FlattenWater(heights, { labels, cols: 4, rows: 3 }, 1, 10);

    expect(count).toBe(1);
    expect([...heights]).toEqual([
      100, 100, 150, 160, 100, 100, 150, 160, 100, 100, 150, 160,
    ]);
  });

  it('keeps a water patch that falls more than the limit', () => {
    const labels = Uint8Array.from([1, 1, 1, 1, 1]);
    const heights = Float32Array.from([100, 110, 120, 130, 140]);

    expect(FlattenWater(heights, { labels, cols: 5, rows: 1 }, 1, 10)).toBe(0);
    expect([...heights]).toEqual([100, 110, 120, 130, 140]);
  });

  it('treats separate patches on their own', () => {
    const labels = Uint8Array.from([1, 0, 1]);
    const heights = Float32Array.from([10, 50, 30]);

    expect(FlattenWater(heights, { labels, cols: 3, rows: 1 }, 1, 10)).toBe(2);
    expect([...heights]).toEqual([10, 50, 30]);
  });
});
