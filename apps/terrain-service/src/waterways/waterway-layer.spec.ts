import { LocalMetersToLonLat } from '@app/common';
import type {
  BuildingLayerArea,
  LonLat,
  OsmWaterway,
  StoredOsmData,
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
 * Stored OSM data with the given waterways.
 */
function Osm(waterways: OsmWaterway[]): StoredOsmData {
  return {
    version: 3,
    queryId: 'q'.repeat(32),
    bbox: [98, 18, 99, 19],
    minPerimeterM: null,
    roadClasses: [],
    waterwayClasses: ['river', 'canal'],
    fetchedAt: '2026-11-28T00:00:00.000Z',
    buildings: [],
    roads: [],
    waterways,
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
    });

    expect(layer.features.map((feature) => feature.properties)).toEqual([
      { osmId: 'way/2', waterwayClass: 'river' },
      { osmId: 'way/1', waterwayClass: 'canal' },
    ]);
    expect(layer.meta).toMatchObject({
      version: 1,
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
    });

    expect(layer.features).toEqual([]);
    expect(layer.meta).toMatchObject({
      fetchedAt: null,
      waterwayClasses: [],
      keptCount: 0,
    });
  });
});

describe('ComputeWaterwayLayerId', () => {
  it('changes with the OSM fetch and the classes', () => {
    const osm = { queryId: 'q'.repeat(32), fetchedAt: '2026-11-28T00:00:00Z' };
    const id = ComputeWaterwayLayerId(area, osm, ['river', 'canal']);

    expect(id).toMatch(/^[0-9a-f]{32}$/);
    expect(ComputeWaterwayLayerId(area, osm, ['river'])).not.toBe(id);
    expect(
      ComputeWaterwayLayerId(
        area,
        { ...osm, fetchedAt: '2026-11-29T00:00:00Z' },
        ['river', 'canal'],
      ),
    ).not.toBe(id);
    expect(ComputeWaterwayLayerId(area, null, [])).toMatch(/^[0-9a-f]{32}$/);
  });
});
