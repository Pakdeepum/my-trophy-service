import { LoadManifold, LocalMetersToLonLat, type PlanePoint } from '@app/common';
import type {
  BuildingLayerArea,
  LonLat,
  OsmBuilding,
  StoredOsmData,
} from '@app/contracts';
import type { ManifoldToplevel } from 'manifold-3d';
import {
  BuildBuildingLayer,
  buildingAttribution,
  ComputeBuildingLayerId,
  type BuildingLayerInput,
} from './building-layer.js';

const center: LonLat = [98.9875, 18.7895];

/**
 * Closed counter-clockwise square ring of `side` meters centered at local (x, y).
 */
function SquareRing(x: number, y: number, side: number): LonLat[] {
  const half = side / 2;
  const corners: Array<[number, number]> = [
    [x - half, y - half],
    [x + half, y - half],
    [x + half, y + half],
    [x - half, y + half],
  ];
  const ring = corners.map((corner) => LocalMetersToLonLat(corner, center));

  ring.push(ring[0]);

  return ring;
}

/**
 * OSM building with a square footprint and optional square hole.
 */
function Building(
  id: number,
  x: number,
  y: number,
  side: number,
  holeSide?: number,
): OsmBuilding {
  const rings = [SquareRing(x, y, side)];

  if (holeSide) {
    rings.push(SquareRing(x, y, holeSide).reverse());
  }

  return {
    osmId: `way/${id}`,
    rings,
    heightM: 9,
    heightSource: 'levels',
    tags: {},
  };
}

/**
 * Area around the test center.
 */
function Area(sizeMeters: number, sizeMm: 100 | 150 | 200): BuildingLayerArea {
  return {
    centerLat: center[1],
    centerLon: center[0],
    sizeMeters,
    shape: 'square',
    sizeMm,
  };
}

/**
 * Stored OSM data with the given buildings.
 */
function Osm(buildings: OsmBuilding[]): StoredOsmData {
  return {
    version: 5,
    queryId: 'q'.repeat(32),
    bbox: [98, 18, 99, 19],
    minPerimeterM: 0,
    roadClasses: [],
    waterwayClasses: [],
    waterAreaTypes: [],
    fetchedAt: '2026-11-27T00:00:00.000Z',
    buildings,
    roads: [],
    waterways: [],
    waterAreas: [],
    famePlaces: [],
  };
}

/**
 * City-blocks input of an area with the given OSM data (no route unless one
 * is given, in mm).
 */
function BlocksInput(
  wasm: ManifoldToplevel,
  area: BuildingLayerArea,
  osm: StoredOsmData | null,
  routeMm: PlanePoint[] = [],
): BuildingLayerInput {
  return {
    layerId: 'a',
    area,
    mode: 'cityBlocks',
    osm,
    skippedReason: null,
    landmarks: null,
    cityBlocks: { wasm, routeMm, routeWidthMm: 0.8 },
  };
}

describe('BuildBuildingLayer (city blocks)', () => {
  let wasm: ManifoldToplevel;

  beforeAll(async () => {
    wasm = await LoadManifold();
  });

  it('merges buildings less than 0.8 mm apart and keeps a far one apart', () => {
    // 500 m at 100 mm: 1 mm is 5 m; gaps of 3 m (0.6 mm) and 20 m (4 mm)
    const layer = BuildBuildingLayer(
      BlocksInput(
        wasm,
        Area(500, 100),
        Osm([Building(1, 0, 0, 10), Building(2, 13, 0, 10), Building(3, 43, 0, 10)]),
      ),
    );

    expect(layer.meta).toMatchObject({
      version: 3,
      mode: 'cityBlocks',
      keptCount: 2,
      blockCount: 2,
      towerCount: 0,
      routeWidthMm: 0.8,
      landmarkCount: null,
      withRoads: null,
    });
    expect(layer.features.every((feature) => feature.properties.kind === 'block')).toBe(true);
  });

  it('enlarges a piece above the floor and drops one below it', () => {
    // 2 km at 100 mm: 12 m is 0.6 mm (enlarged), 4 m is 0.2 mm (dropped)
    const area = Area(2000, 100);
    const layer = BuildBuildingLayer(
      BlocksInput(wasm, area, Osm([Building(1, 0, 0, 12), Building(2, 300, 0, 4)])),
    );
    const lons = layer.features[0].geometry.coordinates[0].map((point) => point[0]);
    const widthM =
      (Math.max(...lons) - Math.min(...lons)) *
      111320 *
      Math.cos((center[1] * Math.PI) / 180);

    expect(layer.features).toHaveLength(1);
    expect(layer.meta.droppedSmallCount).toBe(1);
    // At least 0.82 mm (16.4 m) wide and 1 mm² (20 m x 20 m) large
    expect(widthM).toBeGreaterThan(19);
  });

  it('splits a block along the route', () => {
    // A 60 m building (12 mm) with the route across its middle
    const layer = BuildBuildingLayer(
      BlocksInput(wasm, Area(500, 100), Osm([Building(1, 0, 0, 60)]), [
        [-20, 0],
        [20, 0],
      ]),
    );

    expect(layer.meta.blockCount).toBe(2);
  });

  it('raises a member much taller than the plinth as a tower', () => {
    const tall = { ...Building(3, 20, 0, 10), heightM: 60 };
    const layer = BuildBuildingLayer(
      BlocksInput(
        wasm,
        Area(500, 100),
        Osm([Building(1, 0, 0, 10), Building(2, 10, 0, 10), tall]),
      ),
    );
    const block = layer.features.find((feature) => feature.properties.kind === 'block');
    const tower = layer.features.find((feature) => feature.properties.kind === 'tower');

    expect(layer.meta).toMatchObject({ blockCount: 1, towerCount: 1 });
    expect(block?.properties.heightM).toBe(9);
    expect(tower?.properties).toMatchObject({ osmId: 'way/3', heightM: 60 });
  });

  it('caps the count and keeps the largest first', () => {
    const buildings: OsmBuilding[] = [];
    let id = 1;

    // 1 km at 200 mm: 6 m houses (1.2 mm) 8 m (1.6 mm) apart stay apart
    for (let row = 0; row < 71; row++) {
      for (let col = 0; col < 71; col++) {
        buildings.push(
          Building(id++, -490 + col * 14, -490 + row * 14, row === 70 && col === 70 ? 8 : 6),
        );
      }
    }

    const layer = BuildBuildingLayer(BlocksInput(wasm, Area(1000, 200), Osm(buildings)));

    expect(layer.features).toHaveLength(5000);
    expect(layer.meta.keptCount).toBe(5000);
    expect(layer.meta.droppedLimitCount).toBe(41);
    expect(layer.features[0].properties.osmId).toBe(`way/${71 * 71}`);
  });

  it('writes the area, attribution and an empty skipped layer', () => {
    const layer = BuildBuildingLayer({
      layerId: 'f',
      area: Area(20000, 150),
      osm: null,
      skippedReason: 'areaTooLarge',
      mode: 'cityBlocks',
      landmarks: null,
      cityBlocks: null,
    });

    expect(layer.features).toEqual([]);
    expect(layer.meta).toMatchObject({
      version: 3,
      mode: 'cityBlocks',
      layerId: 'f',
      fetchedAt: null,
      skippedReason: 'areaTooLarge',
      routeWidthMm: null,
      attribution: buildingAttribution,
      area: { sizeMeters: 20000, sizeMm: 150, shape: 'square' },
    });
  });
});

describe('ComputeBuildingLayerId', () => {
  it('is stable and changes with the OSM fetch, the area and the mode', () => {
    const area = Area(500, 100);
    const osm = Osm([]);
    const Id = (
      changedArea = area,
      changedOsm = osm,
      mode: 'landmarks' | 'cityBlocks' = 'cityBlocks',
    ) => ComputeBuildingLayerId(changedArea, mode, changedOsm, null, null);
    const id = Id();

    expect(id).toMatch(/^[0-9a-f]{32}$/);
    expect(Id()).toBe(id);
    expect(Id(area, { ...osm, fetchedAt: 'later' })).not.toBe(id);
    expect(Id(Area(500, 150))).not.toBe(id);
    expect(Id(area, osm, 'landmarks')).not.toBe(id);
  });

  it('changes with the landmark inputs in landmarks mode', () => {
    const area = Area(500, 100);
    const osm = Osm([]);
    const key = {
      routePath: 'routes/x.json',
      routePointCount: 10,
      routeWidthMm: 0.8,
      withRoads: false,
      fame: 'wikidata' as const,
      sitelinks: [['Q1', 3]] as Array<[string, number]>,
    };
    const id = ComputeBuildingLayerId(area, 'landmarks', osm, null, key);

    expect(
      ComputeBuildingLayerId(area, 'landmarks', osm, null, {
        ...key,
        routeWidthMm: 1.2,
      }),
    ).not.toBe(id);
    expect(
      ComputeBuildingLayerId(area, 'landmarks', osm, null, {
        ...key,
        fame: 'tagsOnly',
      }),
    ).not.toBe(id);
  });

  it('changes with the route in city blocks mode', () => {
    const area = Area(500, 100);
    const osm = Osm([]);
    const key = { routePath: 'routes/x.json', routePointCount: 10, routeWidthMm: 0.8 };
    const id = ComputeBuildingLayerId(area, 'cityBlocks', osm, null, key);

    expect(
      ComputeBuildingLayerId(area, 'cityBlocks', osm, null, { ...key, routeWidthMm: 1.2 }),
    ).not.toBe(id);
    expect(
      ComputeBuildingLayerId(area, 'cityBlocks', osm, null, { ...key, routePath: 'routes/y.json' }),
    ).not.toBe(id);
  });
});
