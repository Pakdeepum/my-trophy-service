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
import type { BuildRoadsPayload, LonLat, RoadLayer } from '@app/contracts';
import { BuildingsService } from '../buildings/buildings.service.js';
import { OverpassClientService } from '../buildings/overpass-client.service.js';
import { WikidataClientService } from '../buildings/wikidata-client.service.js';
import { RoadsService } from './roads.service.js';

const payload: BuildRoadsPayload = {
  centerLat: 18.7895,
  centerLon: 98.9875,
  sizeMeters: 1600,
  shape: 'square',
  sizeMm: 100,
  withBuildings: true,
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
 * Overpass answer with one building, one primary road across the area and
 * one motorway link (left out).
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
        tags: { highway: 'motorway_link' },
        geometry: Geometry([
          [-500, -100],
          [500, -100],
        ]),
      },
    ],
  });
}

describe('RoadsService', () => {
  let tempDir: string;
  let storageService: StorageService;
  let fetchMock: ReturnType<typeof vi.fn>;
  let buildings: BuildingsService;
  let roads: RoadsService;

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), 'mytrophy-roads-'));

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
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await rm(tempDir, { recursive: true, force: true });
  });

  it('takes the roads from the buildings query (one request for both)', async () => {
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

    const [buildingRef, roadRef] = await Promise.all([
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
    ]);
    const layer = JSON.parse(
      (await storageService.ReadFile(roadRef.path)).toString('utf8'),
    ) as RoadLayer;

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(buildingRef.count).toBe(1);
    expect(roadRef).toMatchObject({ count: 1, cached: false });
    expect(roadRef.path).toMatch(/^roads\/layers\/[0-9a-f]{32}\.geojson$/);
    expect(layer.features[0].properties).toEqual({
      osmId: 'way/8',
      roadClass: 'primary',
      bridge: false,
    });
  });

  it('asks a roads-only query when buildings are off', async () => {
    fetchMock.mockResolvedValue(
      new Response(OverpassAnswer(), { status: 200 }),
    );

    const ref = await roads.BuildRoads({ ...payload, withBuildings: false });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const query = new URLSearchParams(init.body as string).get('data') ?? '';
    const again = await roads.BuildRoads({ ...payload, withBuildings: false });

    expect(query).toContain('highway');
    expect(query).not.toContain('building');
    expect(ref.count).toBe(1);
    expect(again).toMatchObject({ layerId: ref.layerId, cached: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('fails with ROADS_UNAVAILABLE when Overpass gives no answer', async () => {
    fetchMock.mockResolvedValue(new Response('bad query', { status: 400 }));

    await expect(roads.BuildRoads(payload)).rejects.toMatchObject({
      error: { code: 'ROADS_UNAVAILABLE' },
    });
  });

  it('rejects a payload without withBuildings', async () => {
    await expect(
      roads.BuildRoads({ ...payload, withBuildings: 'yes' as never }),
    ).rejects.toMatchObject({ error: { code: 'INVALID_PAYLOAD' } });
  });
});
