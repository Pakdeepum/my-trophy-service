import { LocalMetersToLonLat } from '@app/common';
import type {
  BuildingLayerArea,
  LonLat,
  OsmRoad,
  RoadClass,
  StoredOsmData,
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
    version: 2,
    queryId: 'q'.repeat(32),
    bbox: [98, 18, 99, 19],
    minPerimeterM: null,
    roadClasses: ['motorway', 'primary', 'tertiary'],
    fetchedAt: '2026-11-27T00:00:00.000Z',
    buildings: [],
    roads,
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
      { osmId: 'way/2', roadClass: 'motorway' },
      { osmId: 'way/1', roadClass: 'tertiary' },
    ]);
    expect(layer.meta).toMatchObject({
      keptCount: 2,
      droppedShortCount: 1,
      droppedLimitCount: 0,
      roadClasses: ['motorway', 'primary', 'tertiary'],
    });

    // The crossing road ends on the outline (x = +-1000 m)
    const [start] = layer.features[1].geometry.coordinates;
    const edge = LocalMetersToLonLat([-1000, 0], center);

    expect(start[0]).toBeCloseTo(edge[0], 6);
  });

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
