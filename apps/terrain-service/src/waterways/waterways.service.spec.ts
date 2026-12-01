import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { ConfigService } from '@nestjs/config';
import {
  LocalMetersToLonLat,
  ManifoldService,
  StorageService,
  type ObjectStorageService,
} from '@app/common';
import type {
  BuildWaterwaysPayload,
  LonLat,
  WaterwayLayer,
} from '@app/contracts';
import { BuildingsService } from '../buildings/buildings.service.js';
import { OverpassClientService } from '../buildings/overpass-client.service.js';
import { WikidataClientService } from '../buildings/wikidata-client.service.js';
import { RoadsService } from '../roads/roads.service.js';
import { WaterwaysService } from './waterways.service.js';

const payload: BuildWaterwaysPayload = {
  centerLat: 18.7895,
  centerLon: 98.9875,
  sizeMeters: 1600,
  shape: 'square',
  sizeMm: 100,
  withBuildings: true,
  withRoads: true,
};
const center: LonLat = [payload.centerLon, payload.centerLat];

/**
 * Overpass geometry of local points (meters around the center).
 */
function Geometry(points: Array<[number, number]>) {
  return points.map((point) => {
    const [lon, lat] = LocalMetersToLonLat(point, center);

    return { lat, lon };
  });
}

/**
 * Overpass answer with one building, one primary road, one canal across
 * the area and one stream (left out).
 */
function OverpassAnswer(): string {
  return JSON.stringify({
    elements: [
      {
        type: 'way',
        id: 7,
        tags: { building: 'yes' },
        geometry: Geometry([
          [-15, -15],
          [15, -15],
          [15, 15],
          [-15, 15],
          [-15, -15],
        ]),
      },
      {
        type: 'way',
        id: 8,
        tags: { highway: 'primary' },
        geometry: Geometry([
          [-1000, 100],
          [1000, 100],
        ]),
      },
      {
        type: 'way',
        id: 9,
        tags: { waterway: 'canal' },
        geometry: Geometry([
          [-1000, -200],
          [1000, -200],
        ]),
      },
      {
        type: 'way',
        id: 10,
        tags: { waterway: 'stream' },
        geometry: Geometry([
          [-1000, 300],
          [1000, 300],
        ]),
      },
    ],
  });
}

/**
 * The query text of one fetch call.
 */
function QueryText(call: unknown): string {
  const [, init] = call as [string, RequestInit];

  return new URLSearchParams(init.body as string).get('data') ?? '';
}

describe('WaterwaysService', () => {
  let tempDir: string;
  let storageService: StorageService;
  let fetchMock: ReturnType<typeof vi.fn>;
  let buildings: BuildingsService;
  let roads: RoadsService;
  let waterways: WaterwaysService;

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), 'mytrophy-waterways-'));

    const settings: Record<string, string> = {
      STORAGE_DIR: tempDir,
      OVERPASS_MIN_INTERVAL_MS: '0',
      OVERPASS_RETRY_DELAY_MS: '0',
    };
    const configService = {
      get: (key: string) => settings[key],
    } as unknown as ConfigService;
    const client = new OverpassClientService(
      new StorageService(configService),
      configService,
    );

    storageService = new StorageService(configService);
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const manifoldService = new ManifoldService();

    await manifoldService.onModuleInit();
    buildings = new BuildingsService(
      storageService,
      client,
      new WikidataClientService(storageService, configService),
      manifoldService,

      // R2 stand-in: objects are files under the temp storage root
      {
        GetObjectOrNull: (key: string) =>
          storageService.ReadFile(key).catch(() => null),
      } as unknown as ObjectStorageService,
    );
    roads = new RoadsService(storageService, client);
    waterways = new WaterwaysService(storageService, client);
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await rm(tempDir, { recursive: true, force: true });
  });

  it('shares one request with the buildings and the roads', async () => {
    // City blocks avoid the route, so its file must exist
    await storageService.WriteFile(
      'Model/Current/00000000-0000-4000-8000-000000000001/route.json',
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

    fetchMock.mockImplementation(() =>
      Promise.resolve(new Response(OverpassAnswer(), { status: 200 })),
    );

    const [, roadRef, waterwayRef] = await Promise.all([
      buildings.BuildBuildings({
        ...payload,
        mode: 'cityBlocks',
        nozzleMm: 0.4,
        withRoads: true,
        landmarkModels: [],
        route: {
          path: 'Model/Current/00000000-0000-4000-8000-000000000001/route.json',
          pointCount: 2,
        },
        routeWidthMm: 1.2,
      }),
      roads.BuildRoads(payload),
      waterways.BuildWaterways(payload),
    ]);
    const layer = JSON.parse(
      (await storageService.ReadFile(waterwayRef.path)).toString('utf8'),
    ) as WaterwayLayer;

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(roadRef.count).toBe(1);
    expect(waterwayRef).toMatchObject({ count: 1, cached: false });
    expect(waterwayRef.path).toMatch(
      /^waterways\/layers\/[0-9a-f]{32}\.geojson$/,
    );
    expect(layer.features[0].properties).toEqual({
      osmId: 'way/9',
      waterwayClass: 'canal',
    });
  });

  it('shares the roads-only query when buildings are off', async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve(new Response(OverpassAnswer(), { status: 200 })),
    );

    const off = { ...payload, withBuildings: false };
    const [, ref] = await Promise.all([
      roads.BuildRoads(off),
      waterways.BuildWaterways(off),
    ]);
    const query = QueryText(fetchMock.mock.calls[0]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(query).toContain('highway');
    expect(query).toContain('waterway');
    expect(query).not.toContain('building');
    expect(ref.count).toBe(1);
  });

  it('asks a waterways-only query when buildings and roads are off', async () => {
    fetchMock.mockResolvedValue(
      new Response(OverpassAnswer(), { status: 200 }),
    );

    const off = { ...payload, withBuildings: false, withRoads: false };
    const ref = await waterways.BuildWaterways(off);
    const query = QueryText(fetchMock.mock.calls[0]);
    const again = await waterways.BuildWaterways(off);

    expect(query).toContain('waterway');
    expect(query).not.toContain('highway');
    expect(query).not.toContain('building');
    expect(ref.count).toBe(1);
    expect(again).toMatchObject({ layerId: ref.layerId, cached: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('makes no request for an area too wide for any waterway', async () => {
    const ref = await waterways.BuildWaterways({
      ...payload,
      sizeMeters: 90_000,
      withBuildings: false,
      withRoads: false,
    });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(ref.count).toBe(0);
  });

  it('fails with WATERWAYS_UNAVAILABLE when Overpass gives no answer', async () => {
    fetchMock.mockResolvedValue(new Response('bad query', { status: 400 }));

    await expect(waterways.BuildWaterways(payload)).rejects.toMatchObject({
      error: { code: 'WATERWAYS_UNAVAILABLE' },
    });
  });

  it('rejects a payload without withRoads', async () => {
    await expect(
      waterways.BuildWaterways({ ...payload, withRoads: 'yes' as never }),
    ).rejects.toMatchObject({ error: { code: 'INVALID_PAYLOAD' } });
  });
});
