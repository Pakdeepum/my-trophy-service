import {
  BuildFrameOutlineMm,
  LocalMetersToLonLat,
  type StorageService,
} from '@app/common';
import type {
  LonLat,
  ProjectArea,
  ProjectFrame,
  WaterwayLayer,
  WaterwayLayerRef,
} from '@app/contracts';
import type { ManifoldToplevel } from 'manifold-3d';
import { LoadManifold } from '../manifold/manifold.service.js';
import {
  BuildWaterwayFootprint,
  ProjectWaterwaysMm,
  ReadWaterwayLayer,
} from './waterway-layer-reader.js';

const layerId = 'b'.repeat(32);
const ref: WaterwayLayerRef = {
  layerId,
  path: `waterways/layers/${layerId}.geojson`,
  count: 1,
  cached: false,
};
const area: ProjectArea = {
  centerLat: 18.79,
  centerLon: 98.98,
  sizeMeters: 2000,
  paddingPct: 10,
};
const frame: ProjectFrame = { shape: 'square', sizeMm: 100 };
const origin: LonLat = [area.centerLon, area.centerLat];

/**
 * A valid layer with one river across the area.
 */
function Layer(): WaterwayLayer {
  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        geometry: {
          type: 'LineString',
          coordinates: [
            LocalMetersToLonLat([-500, 0], origin),
            LocalMetersToLonLat([500, 0], origin),
          ],
        },
        properties: { osmId: 'way/1', waterwayClass: 'river' },
      },
    ],
    meta: {
      version: 1,
      layerId,
      fetchedAt: '2026-11-28T00:00:00.000Z',
      area: {
        centerLat: area.centerLat,
        centerLon: area.centerLon,
        sizeMeters: area.sizeMeters,
        shape: frame.shape,
        sizeMm: frame.sizeMm,
      },
      waterwayClasses: ['river', 'canal'],
      keptCount: 1,
      droppedShortCount: 0,
      droppedLimitCount: 0,
      attribution: 'Waterway data © OpenStreetMap contributors (ODbL)',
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

describe('ReadWaterwayLayer', () => {
  it('reads a layer and projects it to mm', async () => {
    const layer = await ReadWaterwayLayer(Storage(Layer()), ref, {
      area,
      frame,
    });
    const [river] = ProjectWaterwaysMm(layer.features, area, 100 / 2000);

    expect(river.waterwayClass).toBe('river');
    expect(river.points[0][0]).toBeCloseTo(-25, 3);
    expect(river.points[1][0]).toBeCloseTo(25, 3);
  });

  it('rejects another version, an unknown class and another area', async () => {
    const old = Layer() as unknown as { meta: Record<string, unknown> };
    const stream = Layer();
    const moved = Layer();

    old.meta.version = 2;
    (stream.features[0].properties as { waterwayClass: string }).waterwayClass =
      'stream';
    moved.meta.area.sizeMeters = 3000;

    for (const layer of [old, stream, moved]) {
      await expect(
        ReadWaterwayLayer(Storage(layer), ref, { area, frame }),
      ).rejects.toMatchObject({ error: { code: 'MODEL_FAILED' } });
    }
  });

  it('rejects a reference outside the waterway layers', async () => {
    await expect(
      ReadWaterwayLayer(
        Storage(Layer()),
        { ...ref, path: `roads/layers/${layerId}.geojson` },
        { area, frame },
      ),
    ).rejects.toMatchObject({ error: { code: 'INVALID_PAYLOAD' } });
  });
});

describe('BuildWaterwayFootprint', () => {
  let wasm: ManifoldToplevel;
  const square = BuildFrameOutlineMm('square', 100);

  beforeAll(async () => {
    wasm = await LoadManifold();
  });

  it('strokes rivers 1 mm and canals 0.8 mm wide', () => {
    const footprint = BuildWaterwayFootprint(
      wasm,
      [
        {
          waterwayClass: 'river',
          points: [
            [-20, 0],
            [20, 0],
          ],
        },
        {
          waterwayClass: 'canal',
          points: [
            [-20, 10],
            [20, 10],
          ],
        },
      ],
      square,
    );

    try {
      expect(footprint?.numContour()).toBe(2);
      expect(footprint?.area()).toBeCloseTo(
        40 * 1 + Math.PI * 0.25 + 40 * 0.8 + Math.PI * 0.16,
        0,
      );
    } finally {
      footprint?.delete();
    }
  });

  it('returns null without waterways', () => {
    expect(BuildWaterwayFootprint(wasm, [], square)).toBeNull();
  });
});
