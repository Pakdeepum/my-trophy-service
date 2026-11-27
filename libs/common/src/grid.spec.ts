import { LocalMetersToLonLat, ToLocalMeters } from './geo.js';
import { GridPaths, SampleBilinear } from './grid.js';

describe('SampleBilinear', () => {
  // 3 x 2 grid, row-major: row 0 = [0, 1, 2], row 1 = [10, 11, 12]
  const values = [0, 1, 2, 10, 11, 12];

  it('returns exact values at nodes', () => {
    expect(SampleBilinear(values, 3, 2, 0, 0)).toBe(0);
    expect(SampleBilinear(values, 3, 2, 2, 1)).toBe(12);
  });

  it('interpolates between nodes', () => {
    expect(SampleBilinear(values, 3, 2, 0.5, 0)).toBeCloseTo(0.5);
    expect(SampleBilinear(values, 3, 2, 0.5, 0.5)).toBeCloseTo(5.5);
  });

  it('clamps outside the grid', () => {
    expect(SampleBilinear(values, 3, 2, -5, -5)).toBe(0);
    expect(SampleBilinear(values, 3, 2, 9, 9)).toBe(12);
  });
});

describe('LocalMetersToLonLat', () => {
  it('inverts ToLocalMeters', () => {
    const origin: [number, number] = [98.98, 18.79];
    const [local] = ToLocalMeters([[98.99, 18.8]], origin);
    const [lon, lat] = LocalMetersToLonLat(local, origin);

    expect(lon).toBeCloseTo(98.99, 9);
    expect(lat).toBeCloseTo(18.8, 9);
  });
});

describe('GridPaths', () => {
  it('builds header and height paths', () => {
    expect(GridPaths('a'.repeat(32))).toEqual({
      headerPath: `grids/${'a'.repeat(32)}.json`,
      heightPath: `grids/${'a'.repeat(32)}.f32`,
    });
  });
});
