import { roadClasses, type BuildingLayerArea } from '@app/contracts';
import {
  BuildOverpassQuery,
  BuildOverpassQueryText,
  BuildRoadsOverpassQuery,
  IncludesMinorRoads,
  MinPerimeterBucket,
  RoadClassesFor,
  SnapBbox,
  WaterAreaTypesFor,
  WaterwayClassesFor,
  BuildNearbyBuildingsQuery,
  BuildWaterwaysOverpassQuery,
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
    [1600, 100, 10],
    [5000, 100, 40],
    [10000, 150, 40],
    [40000, 100, 320],
    [40000, 200, 160],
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
    const text = BuildOverpassQueryText(
      [100.315, 13.57, 100.685, 13.93],
      0,
      [],
      { waterways: [], areas: [] },
    );

    expect(text).toContain('(13.57,100.315,13.93,100.685)');
    expect(text).not.toContain('length()');
    expect(text).not.toContain('highway');
    expect(text).not.toContain('waterway');
  });

  it('asks the buildings query for the fame places, which are not buildings', () => {
    const text = BuildOverpassQueryText([100, 13, 101, 14], 20, [], {
      waterways: [],
      areas: [],
    });

    expect(text).toContain('node["wikidata"](13,100,14,101);');
    expect(text).toContain(
      'way["wikidata"][!"building"](13,100,14,101)(if: is_closed());',
    );
    expect(text).toContain(
      'relation["name"]["amenity"="place_of_worship"][!"building"]["type"="multipolygon"](13,100,14,101);',
    );
  });

  it('asks for the road classes without tunnels, and for no buildings without a perimeter', () => {
    const text = BuildOverpassQueryText(
      [100, 13, 101, 14],
      null,
      ['motorway', 'trunk'],
      { waterways: [], areas: [] },
    );

    expect(text).toContain(
      'way["highway"~"^(motorway|trunk)$"]["tunnel"!~"^(yes|culvert)$"](13,100,14,101);',
    );
    expect(text).not.toContain('building');
  });

  it('asks for the waterway classes without culverts, streams only with a name', () => {
    const text = BuildOverpassQueryText([100, 13, 101, 14], null, [], {
      waterways: ['river', 'canal', 'stream'],
      areas: [],
    });

    expect(text).toContain(
      'way["waterway"~"^(river|canal)$"]["tunnel"!~"^(yes|culvert)$"](13,100,14,101);',
    );
    expect(text).toContain(
      'way["waterway"="stream"]["name"]["tunnel"!~"^(yes|culvert)$"](13,100,14,101);',
    );
    expect(text).not.toContain('highway');
    expect(text).not.toContain('natural');
  });

  it('asks for the water area ways and multipolygons of the given types', () => {
    const text = BuildOverpassQueryText([100, 13, 101, 14], null, [], {
      waterways: [],
      areas: ['moat', 'lake'],
    });

    expect(text).toContain(
      'way["natural"="water"]["water"~"^(moat|lake)$"](13,100,14,101);',
    );
    expect(text).toContain(
      'relation["natural"="water"]["water"~"^(moat|lake)$"]["type"="multipolygon"](13,100,14,101);',
    );
    expect(text).not.toContain('waterway');
  });
});

describe('WaterAreaTypesFor', () => {
  it.each([
    [40000, 100, ['moat', 'river', 'canal', 'lake']],
    [80000, 200, ['moat', 'river', 'canal', 'lake']],
    [40001, 100, []],
  ] as const)('%i m at %i mm gives %j', (sizeMeters, sizeMm, types) => {
    expect(WaterAreaTypesFor(Area(sizeMeters, sizeMm))).toEqual(types);
  });
});

describe('WaterwayClassesFor', () => {
  it.each([
    // 100 m/mm or less: rivers, canals and named streams
    [10000, 100, ['river', 'canal', 'stream']],
    [20000, 200, ['river', 'canal', 'stream']],
    // Up to 400 m/mm: rivers only
    [10001, 100, ['river']],
    [40000, 100, ['river']],
    [80000, 200, ['river']],
    // Wider: none
    [40001, 100, []],
    [60001, 150, []],
  ] as const)('%i m at %i mm gives %j', (sizeMeters, sizeMm, classes) => {
    expect(WaterwayClassesFor(Area(sizeMeters, sizeMm))).toEqual(classes);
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
  ] as const)(
    '%i m at %i mm includes minor roads: %s',
    (sizeMeters, sizeMm, minor) => {
      const area = Area(sizeMeters, sizeMm);

      expect(IncludesMinorRoads(area)).toBe(minor);
      expect(RoadClassesFor(area)).toEqual(minor ? [...roadClasses] : major);
    },
  );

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
    expect(query.waterwayClasses).toEqual(['river', 'canal', 'stream']);
    expect(query.waterAreaTypes).toEqual(['moat', 'river', 'canal', 'lake']);
    expect(query.text).toContain('waterway');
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
    expect(small.waterwayClasses).toEqual(['river', 'canal', 'stream']);
    expect(large.waterwayClasses).toEqual([]);
    expect(large.waterAreaTypes).toEqual([]);
  });

  it('asks only for waterways, cached apart', () => {
    const query = BuildWaterwaysOverpassQuery(Area(20000, 100));

    expect(query.minPerimeterM).toBeNull();
    expect(query.roadClasses).toEqual([]);
    expect(query.waterwayClasses).toEqual(['river']);
    expect(query.text).not.toContain('highway');
    expect(query.text).not.toContain('building');
    expect(query.text).toContain('way["waterway"~"^(river)$"]');
    expect(query.cachePath).toBe(`waterways/osm/${query.queryId}.json`);
  });
});

describe('BuildNearbyBuildingsQuery', () => {
  it('asks for every building and the fame places around a point', () => {
    const query = BuildNearbyBuildingsQuery([98.9865, 18.7869]);

    expect(query.minPerimeterM).toBe(0);
    expect(query.roadClasses).toEqual([]);
    expect(query.waterwayClasses).toEqual([]);
    expect(query.waterAreaTypes).toEqual([]);
    expect(query.cachePath).toBe(`buildings/osm/${query.queryId}.json`);
    expect(query.bbox[0]).toBeLessThan(98.9865 - 0.0014);
    expect(query.bbox[3]).toBeGreaterThan(18.7869 + 0.0013);
    expect(query.text).not.toContain('length()');
    expect(query.text).toContain('node["wikidata"]');
    expect(query.text).not.toContain('highway');
  });
});
