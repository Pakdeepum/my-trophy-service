import type { StorageService } from '@app/common';
import type { BuildGridResult } from '@app/contracts';
import { IsClassGridRef, ReadClassGrid } from './class-grid-reader.js';

const gridId = '0123456789abcdef0123456789abcdef';

/**
 * Grid result pointing at a class file.
 */
function GridResult(classPath: string | null): BuildGridResult {
  return {
    gridId,
    cols: 2,
    rows: 2,
    cellMeters: 1,
    originX: 0,
    originY: 0,
    headerPath: `grids/${gridId}.json`,
    heightPath: `grids/${gridId}.f32`,
    classPath,
    stats: {
      minHeight: 0,
      maxHeight: 1,
      meanHeight: 0.5,
      zoom: 12,
      tileCount: 1,
      cachedTileCount: 0,
      clampedCellCount: 0,
    },
    cached: false,
  };
}

/**
 * Storage that returns the given bytes for every read.
 */
function StorageWith(bytes: number[]): StorageService {
  return {
    ReadFile: () => Promise.resolve(Buffer.from(bytes)),
  } as unknown as StorageService;
}

describe('ReadClassGrid', () => {
  it('reads one class per node', async () => {
    const classes = await ReadClassGrid(
      StorageWith([0, 1, 5, 255]),
      GridResult(`grids/${gridId}.lc1.u8`),
      4,
    );

    expect([...classes]).toEqual([0, 1, 5, 255]);
  });

  it('rejects another path, a wrong size and unknown classes', async () => {
    expect(IsClassGridRef(GridResult(null))).toBe(false);
    expect(IsClassGridRef(GridResult('grids/other.lc1.u8'))).toBe(false);
    await expect(
      ReadClassGrid(StorageWith([0]), GridResult(null), 1),
    ).rejects.toMatchObject({ error: { code: 'INVALID_PAYLOAD' } });
    await expect(
      ReadClassGrid(StorageWith([0, 1]), GridResult(`grids/${gridId}.lc1.u8`), 4),
    ).rejects.toMatchObject({ error: { code: 'MODEL_FAILED' } });
    await expect(
      ReadClassGrid(StorageWith([0, 1, 2, 9]), GridResult(`grids/${gridId}.lc1.u8`), 4),
    ).rejects.toMatchObject({ error: { code: 'MODEL_FAILED' } });
  });
});
