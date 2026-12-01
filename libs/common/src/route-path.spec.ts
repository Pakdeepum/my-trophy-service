import type { LonLat, ProjectArea } from '@app/contracts';
import { PathLengthMm, ProjectRouteMm, ReadStoredRoute } from './route-path.js';

const area: ProjectArea = {
  centerLat: 18.79,
  centerLon: 98.98,
  sizeMeters: 1000,
  paddingPct: 10,
};
const routePath =
  'Model/Current/0b6e3b4a-1111-4222-8333-944455556666/route.json';

/**
 * R2 stub that returns fixed content (null: no object; an Error: R2 fails).
 */
function StorageWith(content: string | null | Error): {
  GetObjectOrNull: () => Promise<Buffer | null>;
} {
  return {
    GetObjectOrNull: () =>
      content instanceof Error
        ? Promise.reject(content)
        : Promise.resolve(content === null ? null : Buffer.from(content)),
  };
}

describe('ProjectRouteMm', () => {
  it('puts the area center at 0, 0 with x east and y north', () => {
    const points = ProjectRouteMm(
      [
        [area.centerLon, area.centerLat],
        [area.centerLon + 0.001, area.centerLat + 0.001],
      ],
      area,
      0.1,
    );

    expect(points[0][0]).toBeCloseTo(0, 6);
    expect(points[0][1]).toBeCloseTo(0, 6);
    expect(points[1][0]).toBeGreaterThan(10);
    expect(points[1][1]).toBeGreaterThan(10);
  });

  it('drops collinear and duplicate points', () => {
    const line: LonLat[] = [];

    for (let index = 0; index <= 20; index++) {
      line.push([area.centerLon + index * 0.0001, area.centerLat]);
      line.push([area.centerLon + index * 0.0001, area.centerLat]);
    }

    expect(ProjectRouteMm(line, area, 0.1)).toHaveLength(2);
    expect(ProjectRouteMm([], area, 0.1)).toEqual([]);
  });
});

describe('PathLengthMm', () => {
  it('sums segment lengths', () => {
    expect(
      PathLengthMm([
        [0, 0],
        [3, 4],
        [3, 10],
      ]),
    ).toBe(11);
    expect(PathLengthMm([[1, 1]])).toBe(0);
  });
});

describe('ReadStoredRoute', () => {
  const coordinates: LonLat[] = [
    [98.98, 18.79],
    [98.99, 18.8],
  ];
  const valid = JSON.stringify({
    version: 1,
    gpxFileId: 'x',
    pointCount: 2,
    coordinates,
  });

  it('reads a valid route file', async () => {
    await expect(
      ReadStoredRoute(StorageWith(valid), { path: routePath, pointCount: 2 }),
    ).resolves.toEqual(coordinates);
  });

  it('rejects a bad reference with INVALID_PAYLOAD', async () => {
    await expect(
      ReadStoredRoute(StorageWith(valid), {
        path: '../routes/x.json',
        pointCount: 2,
      }),
    ).rejects.toMatchObject({ error: { code: 'INVALID_PAYLOAD' } });
  });

  it('maps an R2 failure to STORAGE_UNAVAILABLE', async () => {
    await expect(
      ReadStoredRoute(StorageWith(new Error('timeout')), {
        path: routePath,
        pointCount: 2,
      }),
    ).rejects.toMatchObject({
      error: { code: 'STORAGE_UNAVAILABLE', details: { reason: 'timeout' } },
    });
  });

  it('rejects a missing or bad file with MODEL_FAILED', async () => {
    const badFiles = [
      null,
      'not json',
      valid.replace('"pointCount":2', '"pointCount":3'),
      JSON.stringify({
        version: 1,
        pointCount: 2,
        coordinates: [
          [0, 0],
          [500, 0],
        ],
      }),
    ];

    for (const content of badFiles) {
      await expect(
        ReadStoredRoute(StorageWith(content), {
          path: routePath,
          pointCount: 2,
        }),
      ).rejects.toMatchObject({ error: { code: 'MODEL_FAILED' } });
    }
  });
});
