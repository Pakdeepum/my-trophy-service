import type { StorageService } from '@app/common';
import { LocalMetersToLonLat, ToLocalMeters } from '@app/common';
import type {
  BuildingLayer,
  BuildingLayerRef,
  BuildingMode,
  LonLat,
  ProjectArea,
  ProjectBuildingSettings,
  ProjectFrame,
} from '@app/contracts';
import {
  IsBuildingLayerRef,
  ProjectBuildingsMm,
  ProjectLandmarkModelsMm,
  ReadBuildingLayer,
} from './building-layer-reader.js';

const modelId = '00000000-0000-4000-8000-000000000001';

/**
 * A layer with one block and one landmark model in two pieces.
 */
function LayerWithModel(): BuildingLayer {
  const layer = Layer();
  const model = {
    id: modelId,
    storedPath: `Base/landmark-models/${modelId}.stl`,
    scale: 0.1,
    rotationDeg: 30,
    center: LocalMetersToLonLat([-100, 0], origin),
    heightMm: 6,
  };

  for (const x of [-120, -80]) {
    layer.features.push({
      type: 'Feature',
      geometry: { type: 'Polygon', coordinates: [Square(x, 0)] },
      properties: {
        osmId: 'way/9',
        heightM: 120,
        heightSource: 'model',
        kind: 'model',
        model,
      },
    });
  }

  layer.meta.keptCount = 3;
  layer.meta.modelCount = 1;

  return layer;
}

const area: ProjectArea = {
  centerLat: 18.7895,
  centerLon: 98.9875,
  sizeMeters: 2000,
  paddingPct: 10,
};
const frame: ProjectFrame = { shape: 'square', sizeMm: 100 };
const origin: LonLat = [area.centerLon, area.centerLat];
const layerId = 'a'.repeat(32);
const ref: BuildingLayerRef = {
  layerId,
  path: `buildings/layers/${layerId}.geojson`,
  count: 1,
  cached: true,
  skippedReason: null,
};

/**
 * Closed ring of a 40 m square at local (x, y).
 */
function Square(x: number, y: number): LonLat[] {
  const corners: Array<[number, number]> = [
    [x - 20, y - 20],
    [x + 20, y - 20],
    [x + 20, y + 20],
    [x - 20, y + 20],
  ];
  const ring = corners.map((corner) => LocalMetersToLonLat(corner, origin));

  ring.push(ring[0]);

  return ring;
}

/**
 * Stored layer with one building for the test area.
 */
function Layer(): BuildingLayer {
  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        geometry: { type: 'Polygon', coordinates: [Square(100, 50)] },
        properties: {
          osmId: 'way/1',
          heightM: 12,
          heightSource: 'levels',
          kind: 'block',
        },
      },
    ],
    meta: {
      version: 5,
      layerId,
      mode: 'cityBlocks',
      nozzleMm: 0.4,
      fetchedAt: '2026-11-27T00:00:00.000Z',
      area: {
        centerLat: area.centerLat,
        centerLon: area.centerLon,
        sizeMeters: area.sizeMeters,
        shape: frame.shape,
        sizeMm: frame.sizeMm,
      },
      keptCount: 1,
      droppedSmallCount: 0,
      droppedLimitCount: 0,
      skippedReason: null,
      routeWidthMm: 1.2,
      withRoads: null,
      fame: null,
      landmarkCount: null,
      blockCount: 1,
      towerCount: 0,
      modelCount: 0,
      attribution: 'Building data © OpenStreetMap contributors (ODbL)',
    },
  };
}

/**
 * The project settings the reader checks: city blocks, a 1.2 mm route,
 * roads off, unless changed.
 */
function Settings(
  changes: Partial<{
    area: ProjectArea;
    frame: ProjectFrame;
    buildings: ProjectBuildingSettings;
  }> = {},
) {
  return {
    area,
    frame,
    buildings: { enabled: true, mode: 'cityBlocks' as BuildingMode },
    route: { widthMm: 1.2 },
    roads: { enabled: false },
    ...changes,
  };
}

/**
 * Storage stub that returns one file.
 */
function Storage(content: unknown): StorageService {
  return {
    ReadFile: () => Promise.resolve(Buffer.from(JSON.stringify(content))),
  } as unknown as StorageService;
}

describe('IsBuildingLayerRef', () => {
  it('accepts a terrain-service reference and rejects other paths', () => {
    expect(IsBuildingLayerRef(ref)).toBe(true);
    expect(IsBuildingLayerRef({ ...ref, path: 'models/x/body.stl' })).toBe(
      false,
    );
    expect(IsBuildingLayerRef({ ...ref, count: -1 })).toBe(false);
    expect(IsBuildingLayerRef(null)).toBe(false);
  });
});

describe('ReadBuildingLayer', () => {
  it('reads a layer built for this project, with its nozzle', async () => {
    const { features, nozzleMm } = await ReadBuildingLayer(
      Storage(Layer()),
      ref,
      Settings(),
    );

    expect(features).toHaveLength(1);
    expect(nozzleMm).toBe(0.4);
  });

  it('rejects a layer of an older version or an unknown nozzle', async () => {
    const older = Layer();
    const unknown = Layer();

    (older.meta as { version: number }).version = 4;
    (unknown.meta as { nozzleMm: number }).nozzleMm = 0.6;

    await expect(
      ReadBuildingLayer(Storage(older), ref, Settings()),
    ).rejects.toMatchObject({ error: { code: 'MODEL_FAILED' } });
    await expect(
      ReadBuildingLayer(Storage(unknown), ref, Settings()),
    ).rejects.toMatchObject({ error: { code: 'MODEL_FAILED' } });
  });

  it('checks the route width of city blocks, except on a skipped layer', async () => {
    const skipped = Layer();

    skipped.features = [];
    skipped.meta.keptCount = 0;
    skipped.meta.skippedReason = 'areaTooLarge';
    skipped.meta.routeWidthMm = null;

    await expect(
      ReadBuildingLayer(Storage(Layer()), ref, {
        ...Settings(),
        route: { widthMm: 0.8 },
      }),
    ).rejects.toMatchObject({ error: { code: 'MODEL_FAILED' } });
    await expect(
      ReadBuildingLayer(Storage(skipped), { ...ref, count: 0 }, Settings()),
    ).resolves.toHaveProperty('features.length', 0);
  });

  it('accepts blocks and towers and rejects an unknown kind', async () => {
    const layer = Layer();

    layer.features.push({
      ...layer.features[0],
      properties: { ...layer.features[0].properties, kind: 'tower' },
    });
    layer.meta.keptCount = 2;

    await expect(
      ReadBuildingLayer(Storage(layer), { ...ref, count: 2 }, Settings()),
    ).resolves.toHaveProperty('features.length', 2);

    layer.features[1].properties.kind = 'building' as never;

    await expect(
      ReadBuildingLayer(Storage(layer), { ...ref, count: 2 }, Settings()),
    ).rejects.toMatchObject({ error: { code: 'MODEL_FAILED' } });
  });

  it('checks the mode, and in landmarks mode the route width and roads', async () => {
    const landmarks = Layer();

    landmarks.meta.mode = 'landmarks';
    landmarks.meta.routeWidthMm = 1.2;
    landmarks.meta.withRoads = false;
    landmarks.features[0].properties.kind = 'landmark';

    const settings = Settings({
      buildings: { enabled: true, mode: 'landmarks' },
    });

    await expect(
      ReadBuildingLayer(Storage(landmarks), ref, settings),
    ).resolves.toHaveProperty('features.length', 1);
    await expect(
      ReadBuildingLayer(Storage(landmarks), ref, {
        ...settings,
        route: { widthMm: 0.8 },
      }),
    ).rejects.toMatchObject({ error: { code: 'MODEL_FAILED' } });
    await expect(
      ReadBuildingLayer(Storage(landmarks), ref, {
        ...settings,
        roads: { enabled: true },
      }),
    ).rejects.toMatchObject({ error: { code: 'MODEL_FAILED' } });
    await expect(
      ReadBuildingLayer(Storage(Layer()), ref, settings),
    ).rejects.toMatchObject({ error: { code: 'MODEL_FAILED' } });
  });

  it('rejects a layer for another area, size or count', async () => {
    const layer = Layer();

    await expect(
      ReadBuildingLayer(
        Storage(layer),
        ref,
        Settings({ area: { ...area, sizeMeters: 2100 } }),
      ),
    ).rejects.toMatchObject({ error: { code: 'MODEL_FAILED' } });
    await expect(
      ReadBuildingLayer(
        Storage(layer),
        ref,
        Settings({ frame: { ...frame, sizeMm: 150 } }),
      ),
    ).rejects.toMatchObject({ error: { code: 'MODEL_FAILED' } });
    await expect(
      ReadBuildingLayer(Storage(layer), { ...ref, count: 2 }, Settings()),
    ).rejects.toMatchObject({ error: { code: 'MODEL_FAILED' } });
    await expect(
      ReadBuildingLayer(Storage(layer), { ...ref, path: '../x' }, Settings()),
    ).rejects.toMatchObject({ error: { code: 'INVALID_PAYLOAD' } });
  });
});

describe('Landmark model features', () => {
  it('reads model features and rejects bad print facts', async () => {
    const layer = LayerWithModel();

    await expect(
      ReadBuildingLayer(Storage(layer), { ...ref, count: 3 }, Settings()),
    ).resolves.toHaveProperty('features.length', 3);

    const model = layer.features[1].properties.model;

    if (model) {
      model.storedPath = 'gpx/x.gpx';
    }

    await expect(
      ReadBuildingLayer(Storage(layer), { ...ref, count: 3 }, Settings()),
    ).rejects.toMatchObject({ error: { code: 'MODEL_FAILED' } });
  });

  it('accepts a model taller than maxHeightM on the ground scale, not a building', async () => {
    const layer = LayerWithModel();

    // A wide area: 15.8 mm printed on 11.6 km at 150 mm is 1224 m on the ground
    layer.features[1].properties.heightM = 1224.26;
    layer.features[2].properties.heightM = 1224.26;

    await expect(
      ReadBuildingLayer(Storage(layer), { ...ref, count: 3 }, Settings()),
    ).resolves.toHaveProperty('features.length', 3);

    layer.features[0].properties.heightM = 1224.26;

    await expect(
      ReadBuildingLayer(Storage(layer), { ...ref, count: 3 }, Settings()),
    ).rejects.toMatchObject({ error: { code: 'MODEL_FAILED' } });
  });

  it('keeps models out of the buildings and groups their pieces', () => {
    const layer = LayerWithModel();
    const buildings = ProjectBuildingsMm(layer.features, area, 0.05);
    const models = ProjectLandmarkModelsMm(layer.features, area, 0.05);

    expect(buildings).toHaveLength(1);
    expect(models).toHaveLength(1);
    expect(models[0]).toMatchObject({
      id: modelId,
      storedPath: `Base/landmark-models/${modelId}.stl`,
      rotationDeg: 30,
    });
    expect(models[0].pieces).toHaveLength(2);
    expect(models[0].centerMm[0]).toBeCloseTo(-5, 6);
    expect(models[0].centerMm[1]).toBeCloseTo(0, 6);
  });
});

describe('ProjectBuildingsMm', () => {
  it('projects like ToLocalMeters times the scale and opens the rings', () => {
    const layer = Layer();
    const [building] = ProjectBuildingsMm(layer.features, area, 0.05);
    const ring = layer.features[0].geometry.coordinates[0];
    const expected = ToLocalMeters(ring.slice(0, -1), origin).map(([x, y]) => [
      x * 0.05,
      y * 0.05,
    ]);

    expect(building.heightM).toBe(12);
    expect(building.rings[0]).toHaveLength(4);
    building.rings[0].forEach((point, index) => {
      expect(point[0]).toBeCloseTo(expected[index][0], 9);
      expect(point[1]).toBeCloseTo(expected[index][1], 9);
    });
    expect(building.rings[0][0][0]).toBeCloseTo(4, 6);
    expect(building.rings[0][0][1]).toBeCloseTo(1.5, 6);
  });
});
