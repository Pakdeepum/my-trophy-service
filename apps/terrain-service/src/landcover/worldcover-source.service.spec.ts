import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { ConfigService } from '@nestjs/config';
import { StorageService } from '@app/common';
import { BlockKey, type BlockRef } from './class-resample.js';
import { WorldCoverSourceService } from './worldcover-source.service.js';

/**
 * Source with the network replaced: tiles in `missing` answer 404, every
 * other read returns pixels of value 80 (water).
 */
class FakeWorldCoverSource extends WorldCoverSourceService {
  probes = 0;
  reads = 0;
  missing = new Set<string>();
  failReads = false;

  /**
   * Fake HEAD: false for a missing tile.
   */
  protected override ProbeTile(url: string): Promise<boolean> {
    this.probes++;

    return Promise.resolve(![...this.missing].some((tile) => url.includes(tile)));
  }

  /**
   * Fake window read, slowed a little so parallel calls overlap.
   */
  protected override async ReadWindow(
    _url: string,
    _width: number,
    window: [number, number, number, number],
  ): Promise<Uint8Array> {
    this.reads++;
    await new Promise((resolve) => setTimeout(resolve, 5));

    if (this.failReads) {
      throw new Error('socket hang up');
    }

    const [x0, y0, x1, y1] = window;

    return new Uint8Array((x1 - x0) * (y1 - y0)).fill(80);
  }
}

/**
 * A block reference.
 */
function Ref(latIndex: number, lonIndex: number, bx: number, by: number): BlockRef {
  return { key: BlockKey(latIndex, lonIndex, bx, by), latIndex, lonIndex, bx, by };
}

describe('WorldCoverSourceService', () => {
  let tempDir: string;
  let source: FakeWorldCoverSource;

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), 'mytrophy-worldcover-'));

    const configService = {
      get: (key: string) => (key === 'STORAGE_DIR' ? tempDir : undefined),
    } as unknown as ConfigService;

    source = new FakeWorldCoverSource(new StorageService(configService), configService);
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it('reads blocks, cuts edge blocks and caches them on disk', async () => {
    const edge = Ref(6, 32, 1, 1);
    const first = await source.LoadBlocks([edge], 1125);
    const second = await source.LoadBlocks([edge], 1125);

    expect(first.blocks.get(edge.key)?.length).toBe(101 * 101);
    expect(first.cachedCount).toBe(0);
    expect(second.cachedCount).toBe(1);
    expect(second.blocks.get(edge.key)?.[0]).toBe(80);
    expect(source.reads).toBe(1);
  });

  it('shares one read between parallel requests for a block', async () => {
    const block = Ref(6, 32, 0, 0);

    await Promise.all([
      source.LoadBlocks([block], 2250),
      source.LoadBlocks([block], 2250),
    ]);

    expect(source.reads).toBe(1);
  });

  it('reads a missing tile as no data and remembers it', async () => {
    source.missing.add('N06E099');

    const block = Ref(2, 33, 0, 0);
    const first = await source.LoadBlocks([block], 2250);
    const again = new FakeWorldCoverSource(
      new StorageService({
        get: (key: string) => (key === 'STORAGE_DIR' ? tempDir : undefined),
      } as unknown as ConfigService),
      { get: () => undefined } as unknown as ConfigService,
    );
    const second = await again.LoadBlocks([block], 2250);

    expect(first.blocks.get(block.key)).toBeNull();
    expect(second.blocks.get(block.key)).toBeNull();
    expect(source.probes).toBe(1);
    expect(again.probes).toBe(0);
    expect(source.reads + again.reads).toBe(0);
  });

  it('turns read errors into LANDCOVER_UNAVAILABLE', async () => {
    source.failReads = true;

    await expect(
      source.LoadBlocks([Ref(6, 32, 0, 0)], 2250),
    ).rejects.toMatchObject({ error: { code: 'LANDCOVER_UNAVAILABLE' } });
  });
});
