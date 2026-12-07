import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { ConfigService } from '@nestjs/config';
import {
  LocalMetersToLonLat,
  ManifoldService,
  OsmBuildingCachePath,
  StorageService,
  type ObjectStorageService,
} from '@app/common';
import type {
  BuildBuildingsPayload,
  BuildingLayer,
  LonLat,
  StoredOsmData,
} from '@app/contracts';
import {
  BuildingsService,
  ValidateBuildingsPayload,
} from './buildings.service.js';
import { OverpassClientService } from './overpass-client.service.js';
import { BuildOverpassQuery } from './overpass-query.js';
import { WikidataClientService } from './wikidata-client.service.js';

const routePath =
  'Model/Current/00000000-0000-4000-8000-000000000001/route.json';
const payload: BuildBuildingsPayload = {
  centerLat: 18.7895,
  centerLon: 98.9875,
  sizeMeters: 1600,
  shape: 'square',
  sizeMm: 100,
  mode: 'cityBlocks',
  nozzleMm: 0.4,
  withRoads: false,
  route: { path: routePath, pointCount: 2 },
  routeWidthMm: 1.2,
  landmarkModels: [],
};
const center: LonLat = [payload.centerLon, payload.centerLat];

/**
 * Overpass answer with one 30 m building way at the area center.
 */
function OverpassAnswer(extra: Record<string, unknown> = {}): string {
  const corners: Array<[number, number]> = [
    [-15, -15],
    [15, -15],
    [15, 15],
    [-15, 15],
    [-15, -15],
  ];

  return JSON.stringify({
    elements: [
      {
        type: 'way',
        id: 7,
        tags: { building: 'yes', height: '24' },
        geometry: corners.map((corner) => {
          const [lon, lat] = LocalMetersToLonLat(corner, center);

          return { lat, lon };
        }),
      },
    ],
    ...extra,
  });
}

/**
 * Fetch answer with a status and body.
 */
function Answer(status: number, body = OverpassAnswer()): Response {
  return new Response(body, { status });
}

describe('BuildingsService', () => {
  let tempDir: string;
  let storageService: StorageService;
  let fetchMock: ReturnType<typeof vi.fn>;
  let service: BuildingsService;
  const manifoldService = new ManifoldService();

  beforeAll(async () => {
    await manifoldService.onModuleInit();
  });

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), 'mytrophy-buildings-'));

    const settings: Record<string, string> = {
      STORAGE_DIR: tempDir,
      OVERPASS_MIN_INTERVAL_MS: '0',
      OVERPASS_RETRY_DELAY_MS: '0',
    };
    const configService = {
      get: (key: string) => settings[key],
    } as unknown as ConfigService;

    storageService = new StorageService(configService);
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    service = new BuildingsService(
      storageService,
      new OverpassClientService(storageService, configService),
      new WikidataClientService(storageService, configService),
      manifoldService,

      // R2 stand-in: objects are files under the temp storage root
      {
        GetObjectOrNull: (key: string) =>
          storageService.ReadFile(key).catch(() => null),
      } as unknown as ObjectStorageService,
    );

    // A route 300 m north of the building, west to east
    await storageService.WriteFile(
      routePath,
      JSON.stringify({
        version: 1,
        gpxFileId: '00000000-0000-4000-8000-000000000001',
        pointCount: 2,
        coordinates: [
          LocalMetersToLonLat([-600, 300], center),
          LocalMetersToLonLat([600, 300], center),
        ],
      }),
    );
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await rm(tempDir, { recursive: true, force: true });
  });

  it('posts a bbox query (S,W,N,E) with the perimeter filter and writes the layer', async () => {
    fetchMock.mockResolvedValueOnce(Answer(200));

    const ref = await service.BuildBuildings(payload);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const query = new URLSearchParams(init.body as string).get('data') ?? '';
    const layer = JSON.parse(
      (await storageService.ReadFile(ref.path)).toString('utf8'),
    ) as BuildingLayer;
    const [west, south, east, north] = BuildOverpassQuery(payload).bbox;

    expect(url).toBe('https://overpass-api.de/api/interpreter');
    expect(init.method).toBe('POST');
    expect(south).toBeLessThan(payload.centerLat);
    expect(north).toBeGreaterThan(payload.centerLat);
    expect(west).toBeLessThan(payload.centerLon);
    expect(east).toBeGreaterThan(payload.centerLon);
    expect(query).toContain(`(${south},${west},${north},${east})`);
    expect(query).toContain('(if: length() >= 10)');
    expect(ref).toMatchObject({ count: 1, cached: false, skippedReason: null });
    expect(ref.path).toMatch(/^buildings\/layers\/[0-9a-f]{32}\.geojson$/);
    expect(layer.meta).toMatchObject({
      version: 6,
      mode: 'cityBlocks',
      nozzleMm: 0.4,
      routeWidthMm: 1.2,
      modelCount: 0,
      blockCount: 1,
      towerCount: 0,
      landmarkCount: null,
    });
    expect(layer.features[0].properties).toEqual({
      osmId: 'way/7',
      heightM: 24,
      heightSource: 'height',
      kind: 'block',
    });
  });

  it('builds a new city-block layer when the route width changes', async () => {
    fetchMock.mockResolvedValue(Answer(200));

    const first = await service.BuildBuildings(payload);
    const second = await service.BuildBuildings({
      ...payload,
      routeWidthMm: 0.8,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(second.layerId).not.toBe(first.layerId);
  });

  it('places a landmark enlarged to 2 mm in landmarks mode', async () => {
    fetchMock.mockResolvedValueOnce(Answer(200));

    const ref = await service.BuildBuildings({ ...payload, mode: 'landmarks' });
    const layer = JSON.parse(
      (await storageService.ReadFile(ref.path)).toString('utf8'),
    ) as BuildingLayer;
    const ring = layer.features[0].geometry.coordinates[0];
    const xs = ring.map(([lon]) => lon);

    // No Wikidata id in the answer: only Overpass is asked
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(layer.meta).toMatchObject({
      mode: 'landmarks',
      landmarkCount: 1,
      fame: 'wikidata',
      routeWidthMm: 1.2,
      withRoads: false,
    });
    expect(layer.features[0].properties.kind).toBe('landmark');
    // 30 m is 1.875 mm at this scale: stretched to 2 mm (32 m) on one axis
    expect(
      (Math.max(...xs) - Math.min(...xs)) *
        111320 *
        Math.cos((center[1] * Math.PI) / 180),
    ).toBeGreaterThan(29);
  });

  it('reuses the cache and shares parallel calls', async () => {
    fetchMock.mockResolvedValue(Answer(200));

    const [first, second] = await Promise.all([
      service.BuildBuildings(payload),
      service.BuildBuildings(payload),
    ]);
    const third = await service.BuildBuildings(payload);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(second.layerId).toBe(first.layerId);
    expect(third).toMatchObject({ layerId: first.layerId, cached: true });
  });

  it('retries once after 429', async () => {
    fetchMock
      .mockResolvedValueOnce(Answer(429, 'busy'))
      .mockResolvedValueOnce(Answer(200));

    const ref = await service.BuildBuildings(payload);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(ref.count).toBe(1);
  });

  it('does not retry a 400', async () => {
    fetchMock.mockResolvedValue(Answer(400, 'bad query'));

    await expect(service.BuildBuildings(payload)).rejects.toMatchObject({
      error: { code: 'BUILDINGS_UNAVAILABLE' },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not retry a timeout', async () => {
    fetchMock.mockRejectedValue(
      new DOMException(
        'The operation was aborted due to timeout',
        'TimeoutError',
      ),
    );

    await expect(service.BuildBuildings(payload)).rejects.toMatchObject({
      error: {
        code: 'BUILDINGS_UNAVAILABLE',
        message: expect.stringContaining('timed out'),
      },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('never caches an answer that stopped early', async () => {
    fetchMock
      .mockResolvedValueOnce(
        Answer(
          200,
          OverpassAnswer({ remark: 'runtime error: Query timed out' }),
        ),
      )
      .mockResolvedValueOnce(Answer(200));

    await expect(service.BuildBuildings(payload)).rejects.toMatchObject({
      error: { code: 'BUILDINGS_UNAVAILABLE' },
    });

    const ref = await service.BuildBuildings(payload);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(ref.count).toBe(1);
  });

  it('uses a stale cache when the refetch fails', async () => {
    const query = BuildOverpassQuery(payload);
    const stale: StoredOsmData = {
      version: 5,
      queryId: query.queryId,
      bbox: query.bbox,
      minPerimeterM: query.minPerimeterM,
      roadClasses: query.roadClasses,
      waterwayClasses: query.waterwayClasses,
      waterAreaTypes: query.waterAreaTypes,
      fetchedAt: '2000-01-01T00:00:00.000Z',
      buildings: [],
      roads: [],
      waterways: [],
      waterAreas: [],
      famePlaces: [],
    };

    await storageService.WriteFile(
      OsmBuildingCachePath(query.queryId),
      JSON.stringify(stale),
    );
    fetchMock.mockResolvedValue(Answer(503, 'down'));

    const ref = await service.BuildBuildings(payload);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(ref.count).toBe(0);
  });

  it('skips areas over the limit without asking OSM', async () => {
    const ref = await service.BuildBuildings({ ...payload, sizeMeters: 50000 });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(ref).toMatchObject({ count: 0, skippedReason: 'areaTooLarge' });
  });

  it('accepts a landmark model placed on a point (no osmId)', () => {
    const ref = {
      id: '00000000-0000-4000-8000-000000000009',
      osmId: null,
      wikidata: null,
      point: center,
      rotationDeg: 0,
      storedPath:
        'Base/landmark-models/00000000-0000-4000-8000-000000000009.stl',
      createdAt: '2026-11-28T00:00:00.000Z',
    };

    expect(
      ValidateBuildingsPayload({ ...payload, landmarkModels: [ref] })
        .landmarkModels,
    ).toEqual([ref]);
    expect(() =>
      ValidateBuildingsPayload({
        ...payload,
        landmarkModels: [{ ...ref, osmId: 'node/1' }],
      }),
    ).toThrow();
  });

  it('rejects a bad payload', async () => {
    await expect(
      service.BuildBuildings({ ...payload, sizeMm: 50 as never }),
    ).rejects.toMatchObject({ error: { code: 'INVALID_PAYLOAD' } });
    await expect(
      service.BuildBuildings({
        ...payload,
        landmarkModels: [{ id: 'x' } as never],
      }),
    ).rejects.toMatchObject({ error: { code: 'INVALID_PAYLOAD' } });
  });

  it('prints a landmark model in place of its building', async () => {
    const storedPath =
      'Base/landmark-models/00000000-0000-4000-8000-000000000009.stl';
    const box = manifoldService.GetToplevel().Manifold.cube([20, 20, 30]);
    const mesh = box.getMesh();
    const count = mesh.triVerts.length / 3;
    const bytes = Buffer.alloc(84 + count * 50);

    bytes.writeUInt32LE(count, 80);

    for (let tri = 0; tri < count; tri++) {
      for (let corner = 0; corner < 3; corner++) {
        const vert = mesh.triVerts[tri * 3 + corner];

        for (let axis = 0; axis < 3; axis++) {
          bytes.writeFloatLE(
            mesh.vertProperties[vert * mesh.numProp + axis],
            84 + tri * 50 + 12 + corner * 12 + axis * 4,
          );
        }
      }
    }

    box.delete();
    await storageService.WriteFile(storedPath, bytes);
    fetchMock.mockResolvedValueOnce(Answer(200));

    const ref = await service.BuildBuildings({
      ...payload,
      landmarkModels: [
        {
          id: '00000000-0000-4000-8000-000000000009',
          osmId: 'way/7',
          wikidata: null,
          point: center,
          rotationDeg: 0,
          storedPath,
          createdAt: '2026-11-28T00:00:00.000Z',
        },
      ],
    });
    const layer = JSON.parse(
      (await storageService.ReadFile(ref.path)).toString('utf8'),
    ) as BuildingLayer;

    expect(layer.meta.modelCount).toBe(1);
    expect(layer.features.map((feature) => feature.properties.kind)).toEqual([
      'model',
    ]);
    expect(layer.features[0].properties.osmId).toBe('way/7');
  });
});
