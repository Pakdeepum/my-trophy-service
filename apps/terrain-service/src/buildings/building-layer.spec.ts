import {
  LoadManifold,
  LocalMetersToLonLat,
  ToLocalMeters,
  type PlanePoint,
} from '@app/common';
import type {
  BuildingLayerArea,
  LandmarkModelRef,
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
 * Binary STL of an axis-aligned box (model units).
 */
function BoxStl(
  wasm: ManifoldToplevel,
  sx: number,
  sy: number,
  sz: number,
): Uint8Array {
  const box = wasm.Manifold.cube([sx, sy, sz]);
  const mesh = box.getMesh();
  const count = mesh.triVerts.length / 3;
  const bytes = new Uint8Array(84 + count * 50);
  const view = new DataView(bytes.buffer);

  view.setUint32(80, count, true);

  for (let tri = 0; tri < count; tri++) {
    for (let corner = 0; corner < 3; corner++) {
      const vert = mesh.triVerts[tri * 3 + corner];

      for (let axis = 0; axis < 3; axis++) {
        view.setFloat32(
          84 + tri * 50 + 12 + corner * 12 + axis * 4,
          mesh.vertProperties[vert * mesh.numProp + axis],
          true,
        );
      }
    }
  }

  box.delete();

  return bytes;
}

/**
 * A landmark model ref at the test center.
 */
const modelRef: LandmarkModelRef = {
  id: '00000000-0000-4000-8000-000000000001',
  osmId: 'way/1',
  wikidata: 'Q1454288',
  point: center,
  rotationDeg: 0,
  storedPath: 'Base/landmark-models/00000000-0000-4000-8000-000000000001.stl',
  createdAt: '2026-11-28T00:00:00.000Z',
};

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
    nozzleMm: 0.4,
    osm,
    skippedReason: null,
    landmarks: null,
    cityBlocks: { wasm, routeMm, routeWidthMm: 0.8 },
    landmarkModels: [],
  };
}

describe('BuildBuildingLayer (city blocks)', () => {
  let wasm: ManifoldToplevel;

  beforeAll(async () => {
    wasm = await LoadManifold();
  });

  it('merges buildings closer than the nozzle minimum and keeps a far one apart', () => {
    // 500 m at 100 mm: 1 mm is 5 m; gaps of 3 m (0.6 mm) and 20 m (4 mm)
    const osm = Osm([
      Building(1, 0, 0, 10),
      Building(2, 13, 0, 10),
      Building(3, 43, 0, 10),
    ]);
    const layer = BuildBuildingLayer(BlocksInput(wasm, Area(500, 100), osm));

    // The 0.2 mm nozzle merges only gaps under 0.5 mm, so all three stay apart
    const fine = BuildBuildingLayer({
      ...BlocksInput(wasm, Area(500, 100), osm),
      nozzleMm: 0.2,
    });

    expect(fine.meta).toMatchObject({ nozzleMm: 0.2, blockCount: 3 });
    expect(layer.meta).toMatchObject({
      version: 6,
      nozzleMm: 0.4,
      mode: 'cityBlocks',
      keptCount: 2,
      modelCount: 0,
      blockCount: 2,
      towerCount: 0,
      routeWidthMm: 0.8,
      landmarkCount: null,
      withRoads: null,
    });
    expect(
      layer.features.every((feature) => feature.properties.kind === 'block'),
    ).toBe(true);
  });

  it('enlarges a piece above the floor and drops one below it', () => {
    // 2 km at 100 mm: 12 m is 0.6 mm (enlarged), 4 m is 0.2 mm (dropped)
    const area = Area(2000, 100);
    const layer = BuildBuildingLayer(
      BlocksInput(
        wasm,
        area,
        Osm([Building(1, 0, 0, 12), Building(2, 300, 0, 4)]),
      ),
    );
    const lons = layer.features[0].geometry.coordinates[0].map(
      (point) => point[0],
    );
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
    const block = layer.features.find(
      (feature) => feature.properties.kind === 'block',
    );
    const tower = layer.features.find(
      (feature) => feature.properties.kind === 'tower',
    );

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
          Building(
            id++,
            -490 + col * 14,
            -490 + row * 14,
            row === 70 && col === 70 ? 8 : 6,
          ),
        );
      }
    }

    const layer = BuildBuildingLayer(
      BlocksInput(wasm, Area(1000, 200), Osm(buildings)),
    );

    expect(layer.features).toHaveLength(5000);
    expect(layer.meta.keptCount).toBe(5000);
    expect(layer.meta.droppedLimitCount).toBe(41);
    expect(layer.features[0].properties.osmId).toBe(`way/${71 * 71}`);
  });

  it('puts a landmark model first and makes the blocks give way to it', () => {
    // The 60 x 40 unit model prints 12 x 8 mm (60 x 40 m); way/2 reaches
    // into it, way/3 stands far away
    const layer = BuildBuildingLayer({
      ...BlocksInput(
        wasm,
        Area(500, 100),
        Osm([Building(2, 32, 0, 10), Building(3, 60, 0, 10)]),
      ),
      landmarkModels: [{ ref: modelRef, bytes: BoxStl(wasm, 60, 40, 30) }],
    });
    const [model, ...blocks] = layer.features;
    const near = blocks.find((block) => block.properties.osmId === 'way/2');
    const nearXs = (near?.geometry.coordinates[0] ?? []).map(
      (point) => ToLocalMeters([point], center)[0][0],
    );

    expect(layer.meta.modelCount).toBe(1);
    expect(model.properties).toMatchObject({
      osmId: 'way/1',
      kind: 'model',
      heightSource: 'model',
      wikidata: 'Q1454288',
      model: {
        id: modelRef.id,
        storedPath: modelRef.storedPath,
        rotationDeg: 0,
        center,
      },
    });
    expect(model.properties.model?.heightMm).toBeCloseTo(6, 6);
    expect(blocks.map((block) => block.properties.osmId).sort()).toEqual([
      'way/2',
      'way/3',
    ]);

    // Model edge at 30 m plus the 0.4 mm (2 m) clearance
    expect(Math.min(...nearXs)).toBeGreaterThan(32 - 0.1);
  });

  it('names the feature of a model placed on a point after the model', () => {
    const layer = BuildBuildingLayer({
      ...BlocksInput(wasm, Area(500, 100), Osm([Building(3, 60, 0, 10)])),
      landmarkModels: [
        {
          ref: { ...modelRef, osmId: null },
          bytes: BoxStl(wasm, 60, 40, 30),
        },
      ],
    });

    expect(layer.meta.modelCount).toBe(1);
    expect(layer.features[0].properties).toMatchObject({
      osmId: `model/${modelRef.id}`,
      kind: 'model',
    });
  });

  it('writes the area, attribution and an empty skipped layer', () => {
    const layer = BuildBuildingLayer({
      layerId: 'f',
      area: Area(20000, 150),
      osm: null,
      skippedReason: 'areaTooLarge',
      mode: 'cityBlocks',
      nozzleMm: 0.2,
      landmarks: null,
      cityBlocks: null,
      landmarkModels: [],
    });

    expect(layer.features).toEqual([]);
    expect(layer.meta).toMatchObject({
      version: 6,
      modelCount: 0,
      mode: 'cityBlocks',
      nozzleMm: 0.2,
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
  it('is stable and changes with the OSM fetch, the area, the mode and the nozzle', () => {
    const area = Area(500, 100);
    const osm = Osm([]);
    const Id = (
      changedArea = area,
      changedOsm = osm,
      mode: 'landmarks' | 'cityBlocks' = 'cityBlocks',
      nozzleMm: 0.4 | 0.2 = 0.4,
    ) =>
      ComputeBuildingLayerId(
        changedArea,
        mode,
        nozzleMm,
        changedOsm,
        null,
        null,
        [],
      );
    const id = Id();

    expect(id).toMatch(/^[0-9a-f]{32}$/);
    expect(Id()).toBe(id);
    expect(Id(area, { ...osm, fetchedAt: 'later' })).not.toBe(id);
    expect(Id(Area(500, 150))).not.toBe(id);
    expect(Id(area, osm, 'landmarks')).not.toBe(id);
    expect(Id(area, osm, 'cityBlocks', 0.2)).not.toBe(id);
    expect(
      ComputeBuildingLayerId(area, 'cityBlocks', 0.4, osm, null, null, [
        modelRef,
      ]),
    ).not.toBe(id);
    expect(
      ComputeBuildingLayerId(area, 'cityBlocks', 0.4, osm, null, null, [
        { ...modelRef, rotationDeg: 90 },
      ]),
    ).not.toBe(
      ComputeBuildingLayerId(area, 'cityBlocks', 0.4, osm, null, null, [
        modelRef,
      ]),
    );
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
    const id = ComputeBuildingLayerId(
      area,
      'landmarks',
      0.4,
      osm,
      null,
      key,
      [],
    );

    expect(
      ComputeBuildingLayerId(
        area,
        'landmarks',
        0.4,
        osm,
        null,
        {
          ...key,
          routeWidthMm: 1.2,
        },
        [],
      ),
    ).not.toBe(id);
    expect(
      ComputeBuildingLayerId(
        area,
        'landmarks',
        0.4,
        osm,
        null,
        {
          ...key,
          fame: 'tagsOnly',
        },
        [],
      ),
    ).not.toBe(id);
  });

  it('changes with the route in city blocks mode', () => {
    const area = Area(500, 100);
    const osm = Osm([]);
    const key = {
      routePath: 'routes/x.json',
      routePointCount: 10,
      routeWidthMm: 0.8,
    };
    const id = ComputeBuildingLayerId(
      area,
      'cityBlocks',
      0.4,
      osm,
      null,
      key,
      [],
    );

    expect(
      ComputeBuildingLayerId(
        area,
        'cityBlocks',
        0.4,
        osm,
        null,
        { ...key, routeWidthMm: 1.2 },
        [],
      ),
    ).not.toBe(id);
    expect(
      ComputeBuildingLayerId(
        area,
        'cityBlocks',
        0.4,
        osm,
        null,
        { ...key, routePath: 'routes/y.json' },
        [],
      ),
    ).not.toBe(id);
  });
});
