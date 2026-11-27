import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { ConfigService } from '@nestjs/config';
import { StorageService } from '@app/common';
import type { BuildGridPayload } from '@app/contracts';
import { tileSize } from '../tiles/tile-math.js';
import type {
  TileHeights,
  TileSourceService,
} from '../tiles/tile-source.service.js';
import { GridBuilderService } from './grid-builder.service.js';

const payload: BuildGridPayload = {
  centerLat: 18.7895,
  centerLon: 98.9875,
  widthMeters: 1621,
  heightMeters: 1621,
  cellMeters: 6.5,
  withLandCover: false,
};

describe('GridBuilderService', () => {
  let tempDir: string;
  let storageService: StorageService;
  let tileCalls: number;
  let tileHeight: number;
  let builder: GridBuilderService;

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), 'mytrophy-grid-'));
    tileCalls = 0;
    tileHeight = 300;

    const configService = {
      get: (key: string) => (key === 'STORAGE_DIR' ? tempDir : undefined),
    } as unknown as ConfigService;
    const tileSource = {
      GetTileHeights: (): Promise<TileHeights> => {
        tileCalls++;

        return Promise.resolve({
          heights: new Float32Array(tileSize * tileSize).fill(tileHeight),
          fromCache: false,
        });
      },
    } as unknown as TileSourceService;

    storageService = new StorageService(configService);
    builder = new GridBuilderService(storageService, tileSource, configService);
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it('builds a grid file with header and stats', async () => {
    const result = await builder.BuildGrid(payload);
    const info = await storageService.Stat(result.heightPath);

    expect(result.cached).toBe(false);
    expect(result.cols).toBe(251);
    expect(result.rows).toBe(251);
    expect(info?.bytes).toBe(251 * 251 * 4);
    expect(result.stats.minHeight).toBe(300);
    expect(result.stats.maxHeight).toBe(300);
    expect(result.stats.zoom).toBe(15);
    expect(tileCalls).toBe(result.stats.tileCount);
  });

  it('reuses a cached grid', async () => {
    await builder.BuildGrid(payload);

    const callsAfterFirst = tileCalls;
    const second = await builder.BuildGrid(payload);

    expect(second.cached).toBe(true);
    expect(tileCalls).toBe(callsAfterFirst);
  });

  it('clamps heights below sea level', async () => {
    tileHeight = -20;

    const result = await builder.BuildGrid(payload);

    expect(result.stats.minHeight).toBe(0);
    expect(result.stats.clampedCellCount).toBe(251 * 251);
  });

  it('rejects land cover requests and bad numbers', async () => {
    await expect(
      builder.BuildGrid({ ...payload, withLandCover: true }),
    ).rejects.toMatchObject({ error: { code: 'INVALID_PAYLOAD' } });
    await expect(
      builder.BuildGrid({ ...payload, cellMeters: Number.NaN }),
    ).rejects.toMatchObject({ error: { code: 'INVALID_PAYLOAD' } });
  });
});
