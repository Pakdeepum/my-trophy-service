import { roadClasses, type BuildingLayerArea } from '@app/contracts';
import {
  BuildOverpassQuery,
  BuildOverpassQueryText,
  BuildRoadsOverpassQuery,
  IncludesMinorRoads,
  MinPerimeterBucket,
  RoadClassesFor,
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
    const text = BuildOverpassQueryText([100.315, 13.57, 100.685, 13.93], 0, []);

    expect(text).toContain('(13.57,100.315,13.93,100.685)');
    expect(text).not.toContain('length()');
    expect(text).not.toContain('highway');
  });

  it('asks for the road classes, and for no buildings without a perimeter', () => {
    const text = BuildOverpassQueryText([100, 13, 101, 14], null, [
      'motorway',
      'trunk',
    ]);

    expect(text).toContain('way["highway"~"^(motorway|trunk)$"](13,100,14,101);');
    expect(text).not.toContain('building');
  });
});

describe('RoadClassesFor', () => {
  const major = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary'];

  it.each([
    // 50 m/mm or less: the minor roads too
    [3000, 100, true],
    [5000, 100, true],
    [7500, 150, true],
    [10000, 200, true],
    // Wider: major roads only
    [5100, 100, false],
    [10000, 100, false],
    [40000, 200, false],
  ] as const)('%i m at %i mm includes minor roads: %s', (sizeMeters, sizeMm, minor) => {
    const area = Area(sizeMeters, sizeMm);

    expect(IncludesMinorRoads(area)).toBe(minor);
    expect(RoadClassesFor(area)).toEqual(minor ? [...roadClasses] : major);
  });

  it('keeps only motorway, trunk and primary above 40 km', () => {
    expect(RoadClassesFor(Area(40000, 100))).toEqual(major);
    expect(RoadClassesFor(Area(60000, 200))).toEqual([
      'motorway',
      'trunk',
      'primary',
    ]);
  });
});

describe('BuildOverpassQuery and BuildRoadsOverpassQuery', () => {
  it('adds the road classes of the area to the buildings query', () => {
    const query = BuildOverpassQuery(Area(5000, 100));

    expect(query.roadClasses).toEqual([...roadClasses]);
    expect(query.text).toContain('residential');
    expect(query.text).toContain('["building"]');
    expect(query.cachePath).toBe(`buildings/osm/${query.queryId}.json`);
  });

  it('asks only for roads, and only the largest above 40 km', () => {
    const small = BuildRoadsOverpassQuery(Area(5000, 100));
    const large = BuildRoadsOverpassQuery(Area(60000, 100));

    expect(small.minPerimeterM).toBeNull();
    expect(small.text).not.toContain('building');
    expect(small.cachePath).toBe(`roads/osm/${small.queryId}.json`);
    expect(small.queryId).not.toBe(BuildOverpassQuery(Area(5000, 100)).queryId);
    expect(large.roadClasses).toEqual(['motorway', 'trunk', 'primary']);
  });
});
