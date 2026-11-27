import type { StorageService } from '@app/common';
import { LocalMetersToLonLat } from '@app/common';
import type {
  LonLat,
  ProjectArea,
  ProjectFrame,
  RoadLayer,
  RoadLayerRef,
} from '@app/contracts';
import { ReadRoadLayer } from './road-layer-reader.js';

const area: ProjectArea = {
  centerLat: 18.7895,
  centerLon: 98.9875,
  sizeMeters: 2000,
  paddingPct: 10,
};
const frame: ProjectFrame = { shape: 'square', sizeMm: 100 };
const origin: LonLat = [area.centerLon, area.centerLat];
const layerId = 'b'.repeat(32);
const ref: RoadLayerRef = {
  layerId,
  path: `roads/layers/${layerId}.geojson`,
  count: 1,
  cached: true,
};

/**
 * Stored layer with one residential road for the test area.
 */
function Layer(): RoadLayer {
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
        properties: { osmId: 'way/1', roadClass: 'residential', bridge: true },
      },
    ],
    meta: {
      version: 3,
      layerId,
      fetchedAt: '2026-11-27T00:00:00.000Z',
      area: {
        centerLat: area.centerLat,
        centerLon: area.centerLon,
        sizeMeters: area.sizeMeters,
        shape: frame.shape,
        sizeMm: frame.sizeMm,
      },
      roadClasses: ['tertiary', 'residential'],
      minorRoads: 'included',
      minorCoverage: 0.004,
      keptCount: 1,
      droppedShortCount: 0,
      droppedLimitCount: 0,
      attribution: 'Road data © OpenStreetMap contributors (ODbL)',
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

describe('ReadRoadLayer', () => {
  it('reads a layer with minor roads and its status', async () => {
    const layer = await ReadRoadLayer(Storage(Layer()), ref, { area, frame });

    expect(layer.features[0].properties.roadClass).toBe('residential');
    expect(layer.features[0].properties.bridge).toBe(true);
    expect(layer.meta.minorRoads).toBe('included');
  });

  it('rejects a version 2 layer, an unknown minor-road status and a missing bridge flag', async () => {
    const old = Layer() as unknown as { meta: Record<string, unknown> };
    const unknown = Layer() as unknown as { meta: Record<string, unknown> };
    const noBridge = Layer();

    old.meta.version = 2;
    unknown.meta.minorRoads = 'maybe';
    delete (noBridge.features[0].properties as { bridge?: boolean }).bridge;

    await expect(
      ReadRoadLayer(Storage(noBridge), ref, { area, frame }),
    ).rejects.toMatchObject({ error: { code: 'MODEL_FAILED' } });

    await expect(
      ReadRoadLayer(Storage(old), ref, { area, frame }),
    ).rejects.toMatchObject({ error: { code: 'MODEL_FAILED' } });
    await expect(
      ReadRoadLayer(Storage(unknown), ref, { area, frame }),
    ).rejects.toMatchObject({ error: { code: 'MODEL_FAILED' } });
  });
});
