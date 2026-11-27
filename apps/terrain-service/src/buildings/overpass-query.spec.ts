import type { BuildingLayerArea } from '@app/contracts';
import {
  BuildOverpassQueryText,
  MinPerimeterBucket,
  SnapBbox,
} from './overpass-query.js';

/**
 * Square area of a given ground width and print size.
 */
function Area(sizeMeters: number, sizeMm: 100 | 150 | 200): BuildingLayerArea {
  return {
    centerLat: 13.75,
    centerLon: 100.5,
    sizeMeters,
    shape: 'square',
    sizeMm,
  };
}

describe('MinPerimeterBucket', () => {
  it.each([
    [1600, 100, 20],
    [5000, 100, 80],
    [10000, 150, 80],
    [40000, 100, 640],
    [40000, 200, 320],
  ] as const)('%i m at %i mm gives %i m', (sizeMeters, sizeMm, bucket) => {
    expect(MinPerimeterBucket(Area(sizeMeters, sizeMm))).toBe(bucket);
  });
});

describe('SnapBbox', () => {
  it('grows the bbox outward to the 0.0025 degree grid', () => {
    expect(SnapBbox([100.3171, 13.5712, 100.6849, 13.9301])).toEqual([
      100.315, 13.57, 100.685, 13.9325,
    ]);
  });
});

describe('BuildOverpassQueryText', () => {
  it('puts the bbox in S,W,N,E order and skips the length filter at 0', () => {
    const text = BuildOverpassQueryText([100.315, 13.57, 100.685, 13.93], 0);

    expect(text).toContain('(13.57,100.315,13.93,100.685)');
    expect(text).not.toContain('length()');
  });
});
