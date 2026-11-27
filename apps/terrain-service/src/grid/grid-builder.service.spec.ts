import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { ConfigService } from '@nestjs/config';
import { StorageService } from '@app/common';
import { terrainTypes, type BuildGridPayload } from '@app/contracts';
import type { BlockRef } from '../landcover/class-resample.js';
import type { WorldCoverSourceService } from '../landcover/worldcover-source.service.js';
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
  let landCoverCalls: number;
  let builder: GridBuilderService;

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), 'mytrophy-grid-'));
    tileCalls = 0;
    tileHeight = 300;
    landCoverCalls = 0;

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

    // Every land-cover block is WorldCover class 10 (forest)
    const worldCover = {
      LoadBlocks: (blocks: BlockRef[]) => {
        landCoverCalls++;

        return Promise.resolve({
          blocks: new Map(
            blocks.map((block) => [
              block.key,
              new Uint8Array(1024 * 1024).fill(10),
            ]),
          ),
          cachedCount: 0,
        });
      },
    } as unknown as WorldCoverSourceService;

    storageService = new StorageService(configService);
    builder = new GridBuilderService(
      storageService,
      tileSource,
      worldCover,
      configService,
    );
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

  it('has no class grid without land cover', async () => {
    const result = await builder.BuildGrid(payload);

    expect(result.classPath).toBeNull();
    expect(landCoverCalls).toBe(0);
  });

  it('writes a class grid with land cover and reuses it', async () => {
    const result = await builder.BuildGrid({ ...payload, withLandCover: true });
    const classes = await storageService.ReadFile(result.classPath as string);
    const second = await builder.BuildGrid({ ...payload, withLandCover: true });

    expect(result.classPath).toBe(`grids/${result.gridId}.lc1.u8`);
    expect(classes.length).toBe(251 * 251);
    expect(new Set(classes)).toEqual(new Set([terrainTypes.indexOf('forest')]));
    expect(second.classPath).toBe(result.classPath);
    expect(landCoverCalls).toBe(1);
  });

  it('rejects bad numbers and a non-boolean land-cover flag', async () => {
    await expect(
      builder.BuildGrid({ ...payload, cellMeters: Number.NaN }),
    ).rejects.toMatchObject({ error: { code: 'INVALID_PAYLOAD' } });
    await expect(
      builder.BuildGrid({ ...payload, withLandCover: 'yes' as never }),
    ).rejects.toMatchObject({ error: { code: 'INVALID_PAYLOAD' } });
  });
});
