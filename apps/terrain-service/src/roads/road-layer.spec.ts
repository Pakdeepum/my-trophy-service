import { LocalMetersToLonLat } from '@app/common';
import {
  roadClasses,
  type BuildingLayerArea,
  type LonLat,
  type OsmRoad,
  type RoadClass,
  type StoredOsmData,
} from '@app/contracts';
import { BuildRoadLayer, ComputeRoadLayerId } from './road-layer.js';

const area: BuildingLayerArea = {
  centerLat: 18.79,
  centerLon: 98.98,
  sizeMeters: 2000,
  shape: 'square',
  sizeMm: 100,
};
const center: LonLat = [area.centerLon, area.centerLat];

/**
 * Straight road along y (local meters), from x0 to x1.
 */
function Road(id: number, roadClass: RoadClass, y: number, x0: number, x1: number): OsmRoad {
  return {
    osmId: `way/${id}`,
    roadClass,
    bridge: false,
    coordinates: [
      LocalMetersToLonLat([x0, y], center),
      LocalMetersToLonLat([x1, y], center),
    ],
  };
}

/**
 * Stored OSM data with the given roads.
 */
function Osm(roads: OsmRoad[]): StoredOsmData {
  return {
    version: 5,
    queryId: 'q'.repeat(32),
    bbox: [98, 18, 99, 19],
    minPerimeterM: null,
    roadClasses: ['motorway', 'primary', 'tertiary'],
    waterwayClasses: [],
    waterAreaTypes: [],
    fetchedAt: '2026-11-27T00:00:00.000Z',
    buildings: [],
    roads,
    waterways: [],
    waterAreas: [],
    famePlaces: [],
  };
}

describe('BuildRoadLayer', () => {
  it('clips to the outline, drops short pieces and other classes, sorts by class', () => {
    const layer = BuildRoadLayer({
      layerId: 'a',
      area,
      osm: Osm([
        // Crosses the whole square (1000 m half width): 2000 m inside
        Road(1, 'tertiary', 0, -1500, 1500),
        Road(2, 'motorway', 300, -500, 500),
        // 20 m long = 1 mm at 100 mm over 2 km: too short
        Road(3, 'primary', -300, 0, 20),
        // Class not asked for
        Road(4, 'trunk', 500, -500, 500),
      ]),
      roadClasses: ['motorway', 'primary', 'tertiary'],
    });

    expect(layer.features.map((feature) => feature.properties)).toEqual([
      { osmId: 'way/2', roadClass: 'motorway', bridge: false },
      { osmId: 'way/1', roadClass: 'tertiary', bridge: false },
    ]);
    expect(layer.meta).toMatchObject({
      version: 3,
      keptCount: 2,
      droppedShortCount: 1,
      droppedLimitCount: 0,
      roadClasses: ['motorway', 'primary', 'tertiary'],
      // No minor class asked for
      minorRoads: 'tooCoarse',
      minorCoverage: 0,
    });

    // The crossing road ends on the outline (x = +-1000 m)
    const [start] = layer.features[1].geometry.coordinates;
    const edge = LocalMetersToLonLat([-1000, 0], center);

    expect(start[0]).toBeCloseTo(edge[0], 6);
  });

  it('keeps the minor roads after the major ones', () => {
    const layer = BuildRoadLayer({
      layerId: 'a',
      area,
      osm: Osm([
        Road(1, 'residential', 0, -1500, 1500),
        Road(2, 'tertiary', 300, -1500, 1500),
      ]),
      roadClasses: [...roadClasses],
    });

    expect(layer.features.map((feature) => feature.properties.roadClass)).toEqual([
      'tertiary',
      'residential',
    ]);
    // 100 mm x 0.8 mm over a 100 x 100 mm square
    expect(layer.meta.minorRoads).toBe('included');
    expect(layer.meta.minorCoverage).toBeCloseTo(0.008, 4);
  });

  it.each([
    // 31 x 100 mm x 0.8 mm = 24.8 % of the square: kept
    [31, 'included', 32],
    // 32 x 100 mm x 0.8 mm = 25.6 %: every minor road dropped
    [32, 'tooDense', 1],
  ] as const)(
    '%i crossing minor roads give %s',
    (minorCount, status, keptCount) => {
      const roads = Array.from({ length: minorCount }, (_, index) =>
        Road(10 + index, 'residential', -775 + 50 * index, -1500, 1500),
      );
      const layer = BuildRoadLayer({
        layerId: 'a',
        area,
        osm: Osm([Road(1, 'primary', 990, -1500, 1500), ...roads]),
        roadClasses: [...roadClasses],
      });

      expect(layer.meta.minorRoads).toBe(status);
      expect(layer.features).toHaveLength(keptCount);
      expect(layer.features[0].properties.roadClass).toBe('primary');
    },
  );

  it('gives a new layer id for other classes or another fetch', () => {
    const osm = Osm([]);
    const first = ComputeRoadLayerId(area, osm, ['motorway']);

    expect(ComputeRoadLayerId(area, osm, ['motorway'])).toBe(first);
    expect(ComputeRoadLayerId(area, osm, ['motorway', 'trunk'])).not.toBe(first);
    expect(
      ComputeRoadLayerId(area, { ...osm, fetchedAt: '2026-11-28T00:00:00.000Z' }, [
        'motorway',
      ]),
    ).not.toBe(first);
  });
});
