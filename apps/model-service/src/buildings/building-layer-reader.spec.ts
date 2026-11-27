import type { StorageService } from '@app/common';
import { LocalMetersToLonLat, ToLocalMeters } from '@app/common';
import type {
  BuildingLayer,
  BuildingLayerRef,
  LonLat,
  ProjectArea,
  ProjectFrame,
} from '@app/contracts';
import {
  IsBuildingLayerRef,
  ProjectBuildingsMm,
  ReadBuildingLayer,
} from './building-layer-reader.js';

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
        properties: { osmId: 'way/1', heightM: 12, heightSource: 'levels' },
      },
    ],
    meta: {
      version: 1,
      layerId,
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
      attribution: 'Building data © OpenStreetMap contributors (ODbL)',
    },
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
    expect(IsBuildingLayerRef({ ...ref, path: 'models/x/body.stl' })).toBe(false);
    expect(IsBuildingLayerRef({ ...ref, count: -1 })).toBe(false);
    expect(IsBuildingLayerRef(null)).toBe(false);
  });
});

describe('ReadBuildingLayer', () => {
  it('reads a layer built for this project', async () => {
    const features = await ReadBuildingLayer(Storage(Layer()), ref, {
      area,
      frame,
    });

    expect(features).toHaveLength(1);
  });

  it('rejects a layer for another area, size or count', async () => {
    const layer = Layer();

    await expect(
      ReadBuildingLayer(Storage(layer), ref, {
        area: { ...area, sizeMeters: 2100 },
        frame,
      }),
    ).rejects.toMatchObject({ error: { code: 'MODEL_FAILED' } });
    await expect(
      ReadBuildingLayer(Storage(layer), ref, {
        area,
        frame: { ...frame, sizeMm: 150 },
      }),
    ).rejects.toMatchObject({ error: { code: 'MODEL_FAILED' } });
    await expect(
      ReadBuildingLayer(Storage(layer), { ...ref, count: 2 }, { area, frame }),
    ).rejects.toMatchObject({ error: { code: 'MODEL_FAILED' } });
    await expect(
      ReadBuildingLayer(Storage(layer), { ...ref, path: '../x' }, { area, frame }),
    ).rejects.toMatchObject({ error: { code: 'INVALID_PAYLOAD' } });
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
