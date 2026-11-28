import { LocalMetersToLonLat } from '@app/common';
import type {
  BuildingLayerArea,
  LonLat,
  OsmWaterArea,
  OsmWaterway,
  StoredOsmData,
  WaterAreaType,
  WaterwayClass,
} from '@app/contracts';
import {
  BuildWaterwayLayer,
  ComputeWaterwayLayerId,
} from './waterway-layer.js';

const area: BuildingLayerArea = {
  centerLat: 18.7895,
  centerLon: 98.9875,
  sizeMeters: 2000,
  shape: 'square',
  sizeMm: 100,
};
const center: LonLat = [area.centerLon, area.centerLat];

/**
 * Straight waterway along y (local meters), from x0 to x1.
 */
function Waterway(
  id: number,
  waterwayClass: WaterwayClass,
  y: number,
  x0: number,
  x1: number,
): OsmWaterway {
  return {
    osmId: `way/${id}`,
    waterwayClass,
    coordinates: [
      LocalMetersToLonLat([x0, y], center),
      LocalMetersToLonLat([x1, y], center),
    ],
  };
}

/**
 * Closed square ring (local meters) around (x, y), counter-clockwise unless
 * `clockwise`.
 */
function SquareRing(
  x: number,
  y: number,
  half: number,
  clockwise = false,
): LonLat[] {
  const corners: Array<[number, number]> = [
    [x - half, y - half],
    [x + half, y - half],
    [x + half, y + half],
    [x - half, y + half],
  ];
  const ordered = clockwise ? corners.reverse() : corners;
  const ring = ordered.map((point) => LocalMetersToLonLat(point, center));

  return [...ring, ring[0]];
}

/**
 * Square water area (local meters), with an optional square island.
 */
function WaterArea(
  id: number,
  waterType: WaterAreaType,
  x: number,
  y: number,
  half: number,
  islandHalf?: number,
): OsmWaterArea {
  const rings = [SquareRing(x, y, half)];

  if (islandHalf) {
    rings.push(SquareRing(x, y, islandHalf, true));
  }

  return { osmId: `way/${id}`, waterType, rings };
}

/**
 * Stored OSM data with the given waterways and water areas.
 */
function Osm(
  waterways: OsmWaterway[],
  waterAreas: OsmWaterArea[] = [],
): StoredOsmData {
  return {
    version: 5,
    queryId: 'q'.repeat(32),
    bbox: [98, 18, 99, 19],
    minPerimeterM: null,
    roadClasses: [],
    waterwayClasses: ['river', 'canal'],
    waterAreaTypes: [],
    fetchedAt: '2026-11-28T00:00:00.000Z',
    buildings: [],
    roads: [],
    waterways,
    waterAreas,
    famePlaces: [],
  };
}

describe('BuildWaterwayLayer', () => {
  it('clips to the outline, drops short pieces and other classes, rivers first', () => {
    const layer = BuildWaterwayLayer({
      layerId: 'a',
      area,
      osm: Osm([
        Waterway(1, 'canal', 0, -1500, 1500),
        Waterway(2, 'river', 300, -500, 500),
        // 20 m long = 1 mm at 100 mm over 2 km: too short
        Waterway(3, 'river', -300, 0, 20),
      ]),
      waterwayClasses: ['river', 'canal'],
      waterAreaTypes: [],
    });

    expect(layer.features.map((feature) => feature.properties)).toEqual([
      { osmId: 'way/2', waterwayClass: 'river' },
      { osmId: 'way/1', waterwayClass: 'canal' },
    ]);
    expect(layer.meta).toMatchObject({
      version: 2,
      fetchedAt: '2026-11-28T00:00:00.000Z',
      waterwayClasses: ['river', 'canal'],
      keptCount: 2,
      droppedShortCount: 1,
      droppedLimitCount: 0,
    });

    // The canal ends on the outline (x = +-1000 m)
    const [start] = layer.features[1].geometry.coordinates;
    const edge = LocalMetersToLonLat([-1000, 0], center);

    expect(start[0]).toBeCloseTo(edge[0], 6);
  });

  it('keeps only the asked classes', () => {
    const layer = BuildWaterwayLayer({
      layerId: 'a',
      area,
      osm: Osm([
        Waterway(1, 'canal', 0, -500, 500),
        Waterway(2, 'river', 300, -500, 500),
      ]),
      waterwayClasses: ['river'],
      waterAreaTypes: [],
    });

    expect(layer.features.map((feature) => feature.properties.osmId)).toEqual([
      'way/2',
    ]);
  });

  it('is empty without OSM data', () => {
    const layer = BuildWaterwayLayer({
      layerId: 'a',
      area: { ...area, sizeMeters: 90_000 },
      osm: null,
      waterwayClasses: [],
      waterAreaTypes: [],
    });

    expect(layer.features).toEqual([]);
    expect(layer.meta).toMatchObject({
      fetchedAt: null,
      waterwayClasses: [],
      keptCount: 0,
    });
  });
});

describe('BuildWaterwayLayer water areas', () => {
  it('clips areas to the outline, keeps islands, drops small areas, largest first', () => {
    // 20 m per mm: a 40 m square is 4 mm², a 20 m square 1 mm²
    const layer = BuildWaterwayLayer({
      layerId: 'a',
      area,
      osm: Osm(
        [Waterway(1, 'river', 0, -500, 500)],
        [
          // Moat 200 m square with a 100 m island
          WaterArea(2, 'moat', -300, 300, 100, 50),
          // Lake across the east edge (x = 1000 m): half inside
          WaterArea(3, 'lake', 1000, -300, 200),
          // Too small: 1 mm²
          WaterArea(4, 'canal', 300, 300, 10),
          // Type not asked for
          WaterArea(5, 'river', 0, -600, 100),
          // Outside the outline
          WaterArea(6, 'lake', 3000, 0, 100),
        ],
      ),
      waterwayClasses: ['river'],
      waterAreaTypes: ['moat', 'canal', 'lake'],
    });
    const areas = layer.features.filter(
      (feature) => feature.geometry.type === 'Polygon',
    );

    expect(layer.features[0].geometry.type).toBe('LineString');
    expect(areas.map((feature) => feature.properties)).toEqual([
      { osmId: 'way/3', waterType: 'lake' },
      { osmId: 'way/2', waterType: 'moat' },
    ]);
    expect(layer.meta).toMatchObject({
      version: 2,
      waterAreaTypes: ['moat', 'canal', 'lake'],
      keptCount: 3,
      areaCount: 2,
      droppedSmallCount: 1,
      droppedLimitCount: 0,
    });

    // The moat keeps its island (a second, clockwise ring); rings are closed
    const moat = areas[1].geometry.coordinates as LonLat[][];

    expect(moat).toHaveLength(2);
    expect(moat[0][0]).toEqual(moat[0][moat[0].length - 1]);

    // The lake ends on the outline (x = 1000 m)
    const lake = areas[0].geometry.coordinates as LonLat[][];
    const edge = LocalMetersToLonLat([1000, 0], center);

    expect(Math.max(...lake[0].map((point) => point[0]))).toBeCloseTo(
      edge[0],
      6,
    );
  });

  it('fills an island smaller than 2 mm²', () => {
    const layer = BuildWaterwayLayer({
      layerId: 'a',
      area,
      osm: Osm([], [WaterArea(2, 'lake', 0, 0, 100, 10)]),
      waterwayClasses: [],
      waterAreaTypes: ['lake'],
    });

    expect(layer.features[0].geometry.coordinates).toHaveLength(1);
  });
});

describe('ComputeWaterwayLayerId', () => {
  it('changes with the OSM fetch, the classes and the area types', () => {
    const osm = { queryId: 'q'.repeat(32), fetchedAt: '2026-11-28T00:00:00Z' };
    const id = ComputeWaterwayLayerId(area, osm, ['river', 'canal'], ['moat']);

    expect(id).toMatch(/^[0-9a-f]{32}$/);
    expect(ComputeWaterwayLayerId(area, osm, ['river'], ['moat'])).not.toBe(id);
    expect(ComputeWaterwayLayerId(area, osm, ['river', 'canal'], [])).not.toBe(
      id,
    );
    expect(
      ComputeWaterwayLayerId(
        area,
        { ...osm, fetchedAt: '2026-11-29T00:00:00Z' },
        ['river', 'canal'],
        ['moat'],
      ),
    ).not.toBe(id);
    expect(ComputeWaterwayLayerId(area, null, [], [])).toMatch(
      /^[0-9a-f]{32}$/,
    );
  });
});
