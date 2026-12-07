import {
  BuildFrameOutlineMm,
  LoadManifold,
  LocalMetersToLonLat,
  type PlanePoint,
} from '@app/common';
import type {
  BuildingLayerArea,
  LandmarkModelRef,
  LonLat,
  OsmBuilding,
  OsmFamePlace,
  StoredOsmData,
} from '@app/contracts';
import type { ManifoldToplevel } from 'manifold-3d';
import { RingArea } from './footprint-geometry.js';
import {
  ModelsInOutline,
  PlaceLandmarkModels,
  PointMm,
  WithoutReplacedBuildings,
} from './landmark-models.js';

const center: LonLat = [98.9875, 18.7895];
const area: BuildingLayerArea = {
  centerLat: center[1],
  centerLon: center[0],
  sizeMeters: 500,
  shape: 'square',
  sizeMm: 100,
};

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
 * A landmark model ref at local meters (x, y) around the center.
 */
function Ref(
  id: number,
  x: number,
  y: number,
  extra: Partial<LandmarkModelRef> = {},
): LandmarkModelRef {
  const hex = String(id).padStart(12, '0');

  return {
    id: `00000000-0000-4000-8000-${hex}`,
    osmId: `way/${id}`,
    wikidata: null,
    point: LocalMetersToLonLat([x, y], center),
    rotationDeg: 0,
    storedPath: `Base/landmark-models/00000000-0000-4000-8000-${hex}.stl`,
    createdAt: `2026-11-28T00:00:0${id % 10}.000Z`,
    ...extra,
  };
}

/**
 * Closed counter-clockwise square ring of `side` meters centered at local (x, y).
 */
function SquareRing(x: number, y: number, side: number): LonLat[] {
  const half = side / 2;
  const ring = [
    [x - half, y - half],
    [x + half, y - half],
    [x + half, y + half],
    [x - half, y + half],
  ].map((corner) => LocalMetersToLonLat(corner as [number, number], center));

  ring.push(ring[0]);

  return ring;
}

/**
 * OSM data with some buildings and fame places.
 */
function Osm(
  buildings: OsmBuilding[],
  famePlaces: OsmFamePlace[] = [],
): StoredOsmData {
  return {
    version: 5,
    queryId: 'q'.repeat(32),
    bbox: [98, 18, 99, 19],
    minPerimeterM: 0,
    roadClasses: [],
    waterwayClasses: [],
    waterAreaTypes: [],
    fetchedAt: '2026-11-28T00:00:00.000Z',
    buildings,
    roads: [],
    waterways: [],
    waterAreas: [],
    famePlaces,
  };
}

/**
 * A square building of `side` meters at local (x, y).
 */
function Building(id: number, x: number, y: number, side = 10): OsmBuilding {
  return {
    osmId: `way/${id}`,
    rings: [SquareRing(x, y, side)],
    heightM: 9,
    heightSource: 'levels',
    tags: {},
  };
}

/**
 * Total area of placed footprint pieces (outer rings minus holes), mm².
 */
function PiecesArea(pieces: PlanePoint[][][]): number {
  return pieces.reduce(
    (sum, rings) =>
      sum + rings.reduce((inner, ring) => inner + RingArea(ring), 0),
    0,
  );
}

describe('ModelsInOutline', () => {
  it('keeps models inside the outline, oldest first', () => {
    const refs = [Ref(3, 10, 0), Ref(1, -20, 5), Ref(2, 2000, 0)];

    expect(ModelsInOutline(refs, area).map((ref) => ref.osmId)).toEqual([
      'way/1',
      'way/3',
    ]);
  });
});

describe('WithoutReplacedBuildings', () => {
  it('drops the replaced buildings and the fame places the models take', () => {
    const osm = Osm(
      [Building(1, 0, 0), Building(5, 50, 0), Building(6, 100, 100)],
      [
        {
          osmId: 'way/90',
          kind: 'area',
          point: null,
          rings: [SquareRing(0, 0, 60)],
          tags: { name: 'Temple' },
        },
        {
          osmId: 'node/91',
          kind: 'node',
          point: LocalMetersToLonLat([100, 100], center),
          rings: null,
          tags: { wikidata: 'Q7' },
        },
        {
          osmId: 'node/92',
          kind: 'node',
          point: LocalMetersToLonLat([-150, -150], center),
          rings: null,
          tags: { wikidata: 'Q9' },
        },
      ],
    );
    const result = WithoutReplacedBuildings(osm, [
      Ref(1, 0, 0),
      // osmId gone from OSM: the building that holds the point is replaced
      Ref(77, 50, 0),
      Ref(78, -150, -150, { wikidata: 'Q9' }),
    ]);

    expect(result.buildings.map((building) => building.osmId)).toEqual([
      'way/6',
    ]);
    expect(result.famePlaces.map((place) => place.osmId)).toEqual(['node/91']);
  });

  it('replaces a building only when a model on a point stands in it', () => {
    const osm = Osm(
      [Building(1, 0, 0), Building(5, 50, 0)],
      [
        {
          osmId: 'way/90',
          kind: 'area',
          point: null,
          rings: [SquareRing(100, 0, 40)],
          tags: { name: 'Square' },
        },
      ],
    );
    const result = WithoutReplacedBuildings(osm, [
      // On a point inside way/1: it replaces that building
      Ref(1, 2, 2, { osmId: null }),
      // On open ground inside the square: no building, the square goes
      Ref(2, 100, 0, { osmId: null }),
    ]);

    expect(result.buildings.map((building) => building.osmId)).toEqual([
      'way/5',
    ]);
    expect(result.famePlaces).toEqual([]);
  });
});

describe('PlaceLandmarkModels', () => {
  let wasm: ManifoldToplevel;

  beforeAll(async () => {
    wasm = await LoadManifold();
  });

  it('places a model on its point, nudged off the route', () => {
    const outlineMm = BuildFrameOutlineMm(area.shape, area.sizeMm);
    const free = PlaceLandmarkModels(
      wasm,
      [{ ref: Ref(1, 0, 0), bytes: BoxStl(wasm, 60, 40, 30) }],
      { area, outlineMm, routeMm: [], routeWidthMm: 0.8, nozzleMm: 0.4 },
    );
    const nudged = PlaceLandmarkModels(
      wasm,
      [{ ref: Ref(1, 0, 0), bytes: BoxStl(wasm, 60, 40, 30) }],
      {
        area,
        outlineMm,
        routeMm: [
          [-40, 0],
          [40, 0],
        ],
        routeWidthMm: 0.8,
        nozzleMm: 0.4,
      },
    );

    expect(free.placed).toHaveLength(1);
    expect(free.placed[0].centerMm[0]).toBeCloseTo(0, 6);
    expect(free.placed[0].scale).toBeCloseTo(12 / 60, 9);
    expect(free.placed[0].heightMm).toBeCloseTo(6, 6);
    expect(PiecesArea(free.placed[0].pieces)).toBeCloseTo(12 * 8, 2);
    expect(free.obstacle?.area()).toBeGreaterThan(12 * 8);

    // The route + 0.4 mm covers |y| < 0.8; the 8 mm deep model moves off it
    expect(Math.abs(nudged.placed[0].centerMm[1])).toBeGreaterThanOrEqual(
      0.8 + 4 - 1e-6,
    );
    expect(PiecesArea(nudged.placed[0].pieces)).toBeCloseTo(12 * 8, 2);

    free.obstacle?.delete();
    nudged.obstacle?.delete();
  });

  it('sizes a model for the 0.2 mm nozzle', () => {
    const outlineMm = BuildFrameOutlineMm(area.shape, area.sizeMm);
    const fine = PlaceLandmarkModels(
      wasm,
      [{ ref: Ref(1, 0, 0), bytes: BoxStl(wasm, 60, 40, 30) }],
      { area, outlineMm, routeMm: [], routeWidthMm: 0.8, nozzleMm: 0.2 },
    );

    expect(fine.placed[0].scale).toBeCloseTo(10.4 / 60, 9);
    expect(PiecesArea(fine.placed[0].pieces)).toBeCloseTo(
      10.4 * ((40 * 10.4) / 60),
      2,
    );

    fine.obstacle?.delete();
  });

  it('cuts a model that finds no free spot, and skips a bad file', () => {
    const outlineMm = BuildFrameOutlineMm(area.shape, area.sizeMm);

    // A serpentine route: passes every 3 mm from y = -15 to 15 mm
    const routeMm: PlanePoint[] = [];

    for (let row = 0; row <= 10; row++) {
      const y = -15 + row * 3;
      const [from, to] = row % 2 === 0 ? [-45, 45] : [45, -45];

      routeMm.push([from, y], [to, y]);
    }

    const result = PlaceLandmarkModels(
      wasm,
      [
        { ref: Ref(1, 0, 0), bytes: BoxStl(wasm, 60, 40, 30) },
        { ref: Ref(2, 50, 50), bytes: new Uint8Array([1, 2, 3]) },
      ],
      { area, outlineMm, routeMm, routeWidthMm: 0.8, nozzleMm: 0.4 },
    );
    const [model] = result.placed;

    expect(result.placed).toHaveLength(1);
    expect(result.failedCount).toBe(1);
    expect(model.centerMm).toEqual(PointMm(model.ref.point, area));
    expect(model.pieces.length).toBeGreaterThanOrEqual(2);
    expect(PiecesArea(model.pieces)).toBeLessThan(12 * 8 * 0.6);

    result.obstacle?.delete();
  });
});
