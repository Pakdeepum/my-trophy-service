import type { LonLat } from '@app/contracts';
import {
  BboxSizeMeters,
  ComputeBbox,
  HaversineMeters,
  SimplifyDouglasPeucker,
} from './geo.js';

describe('geo', () => {
  it('measures 1 degree of longitude at the equator', () => {
    expect(HaversineMeters([0, 0], [1, 0])).toBeCloseTo(111195, -1);
  });

  it('computes a bbox and its size', () => {
    const bbox = ComputeBbox([
      [99, 18],
      [99.01, 18.02],
      [98.99, 18.01],
    ]);
    const size = BboxSizeMeters(bbox);

    expect(bbox).toEqual([98.99, 18, 99.01, 18.02]);
    expect(size.heightMeters).toBeCloseTo(2224, -1);
    expect(size.widthMeters).toBeGreaterThan(2000);
  });

  it('removes collinear points and keeps the endpoints', () => {
    const line: LonLat[] = [
      [99, 18],
      [99.001, 18],
      [99.002, 18],
      [99.003, 18],
    ];

    expect(SimplifyDouglasPeucker(line, 1)).toEqual([
      [99, 18],
      [99.003, 18],
    ]);
  });

  it('keeps a corner farther than the tolerance', () => {
    const line: LonLat[] = [
      [99, 18],
      [99.001, 18.001],
      [99.002, 18],
    ];

    expect(SimplifyDouglasPeucker(line, 5)).toHaveLength(3);
  });
});
