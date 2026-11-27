import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RpcException } from '@nestjs/microservices';
import { deflateSync, inflateSync } from 'fflate';
import { fromUrl, type GeoTIFF, type GeoTIFFImage } from 'geotiff';
import { CreateRpcError, StorageService, storageAreas } from '@app/common';
import { apiErrorCodes } from '@app/contracts';
import { MapWithConcurrency } from '../tiles/concurrency.js';
import {
  BlockSize,
  type BlockRef,
  type LoadedBlocks,
} from './class-resample.js';
import { WorldCoverTileName, worldCoverBlockSize } from './worldcover-tiles.js';

const defaultUrlTemplate =
  'https://esa-worldcover.s3.eu-central-1.amazonaws.com/v200/2021/map/ESA_WorldCover_10m_2021_v200_{tile}_Map.tif';
const defaultTimeoutMs = 20000;
const defaultConcurrency = 4;
const cacheRoot = `${storageAreas.tileCache}/worldcover/v200`;

/**
 * Blocks read for one class grid and how many came from the disk cache.
 */
export interface BlockLoadResult {
  blocks: LoadedBlocks;
  cachedCount: number;
}

/**
 * Reads ESA WorldCover blocks (HTTP range requests on the public COGs) with
 * a disk cache: `tile-cache/worldcover/v200/<tile>/<width>/<bx>_<by>.bin`
 * (deflated bytes). A tile that does not exist (open ocean, HTTP 404) gets a
 * `<tile>.missing` marker and reads as no data. Opened files are kept in
 * memory, and parallel requests for one block share one read. Errors raise
 * LANDCOVER_UNAVAILABLE.
 */
@Injectable()
export class WorldCoverSourceService {
  private readonly logger = new Logger(WorldCoverSourceService.name);
  private readonly urlTemplate: string;
  private readonly timeoutMs: number;
  private readonly concurrency: number;
  private readonly tiffs = new Map<string, Promise<GeoTIFF>>();
  private readonly images = new Map<string, Promise<GeoTIFFImage>>();
  private readonly presentTiles = new Set<string>();
  private readonly inFlight = new Map<string, Promise<Uint8Array | null>>();

  constructor(
    private readonly storageService: StorageService,
    configService: ConfigService,
  ) {
    this.urlTemplate =
      configService.get<string>('WORLDCOVER_URL') ?? defaultUrlTemplate;
    this.timeoutMs = Number(
      configService.get<string>('WORLDCOVER_TIMEOUT_MS') ?? defaultTimeoutMs,
    );
    this.concurrency = Number(
      configService.get<string>('WORLDCOVER_CONCURRENCY') ?? defaultConcurrency,
    );
  }

  /**
   * Load blocks of one level. All reads share one time budget
   * (`WORLDCOVER_TIMEOUT_MS`).
   */
  async LoadBlocks(
    blocks: BlockRef[],
    width: number,
  ): Promise<BlockLoadResult> {
    const signal = AbortSignal.timeout(this.timeoutMs);
    let cachedCount = 0;

    try {
      const loaded = await MapWithConcurrency(
        blocks,
        this.concurrency,
        async (block) => {
          const cachePath = this.BlockCachePath(block, width);

          if (await this.storageService.Stat(cachePath)) {
            const cached = await this.ReadCachedBlock(cachePath, block, width);

            if (cached) {
              cachedCount++;

              return cached;
            }
          }

          return this.SharedRead(block, width, signal);
        },
      );

      return {
        blocks: new Map(blocks.map((block, i) => [block.key, loaded[i]])),
        cachedCount,
      };
    } catch (error) {
      if (error instanceof RpcException) {
        throw error;
      }

      throw CreateRpcError(
        apiErrorCodes.landCoverUnavailable,
        `Land cover could not be loaded: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /**
   * Check whether a tile exists (HEAD). True when it does, false on HTTP 404.
   * Other answers throw. Overridden in specs.
   */
  protected async ProbeTile(url: string, signal: AbortSignal): Promise<boolean> {
    const response = await fetch(url, {
      method: 'HEAD',
      signal,
      headers: { 'User-Agent': 'MyTrophy-POC' },
    });

    if (response.status === 404) {
      return false;
    }

    if (!response.ok) {
      throw new Error(`HTTP ${response.status} for ${url}`);
    }

    return true;
  }

  /**
   * Read a window of the overview with the given width (band 1, uint8).
   * Overridden in specs.
   */
  protected async ReadWindow(
    url: string,
    width: number,
    window: [number, number, number, number],
    signal: AbortSignal,
  ): Promise<Uint8Array> {
    const image = await this.OpenImage(url, width, signal);
    const raster = await image.readRasters({
      window,
      samples: [0],
      interleave: true,
      signal,
    });

    return raster instanceof Uint8Array
      ? raster
      : Uint8Array.from(raster as ArrayLike<number>);
  }

  /**
   * One read per block at a time; later callers wait for the same read.
   */
  private SharedRead(
    block: BlockRef,
    width: number,
    signal: AbortSignal,
  ): Promise<Uint8Array | null> {
    const key = `${width}/${block.key}`;
    const existing = this.inFlight.get(key);

    if (existing) {
      return existing;
    }

    const task = this.ReadBlock(block, width, signal).finally(() => {
      this.inFlight.delete(key);
    });

    this.inFlight.set(key, task);

    return task;
  }

  /**
   * Download a block and cache it; null when its tile does not exist.
   */
  private async ReadBlock(
    block: BlockRef,
    width: number,
    signal: AbortSignal,
  ): Promise<Uint8Array | null> {
    const tile = WorldCoverTileName(block.latIndex, block.lonIndex);

    if (!(await this.TileExists(tile, signal))) {
      return null;
    }

    const { blockWidth, blockHeight } = BlockSize(width, block.bx, block.by);
    const x0 = block.bx * worldCoverBlockSize;
    const y0 = block.by * worldCoverBlockSize;
    const data = await this.ReadWindow(
      this.TileUrl(tile),
      width,
      [x0, y0, x0 + blockWidth, y0 + blockHeight],
      signal,
    );

    if (data.length !== blockWidth * blockHeight) {
      throw new Error(`Block ${block.key} has ${data.length} pixels`);
    }

    await this.storageService.WriteFile(
      this.BlockCachePath(block, width),
      deflateSync(data, { level: 6 }),
    );

    return data;
  }

  /**
   * True when a tile exists. A missing tile is remembered on disk.
   */
  private async TileExists(tile: string, signal: AbortSignal): Promise<boolean> {
    if (this.presentTiles.has(tile)) {
      return true;
    }

    const markerPath = `${cacheRoot}/${tile}.missing`;

    if (await this.storageService.Stat(markerPath)) {
      return false;
    }

    const exists = await this.ProbeTile(this.TileUrl(tile), signal);

    if (exists) {
      this.presentTiles.add(tile);
    } else {
      await this.storageService.WriteFile(markerPath, '');
      this.logger.log(`WorldCover tile ${tile} does not exist (no data)`);
    }

    return exists;
  }

  /**
   * The overview image with the given width. The file and the image are
   * opened once and kept; a failed open is forgotten so it can be retried.
   */
  private OpenImage(
    url: string,
    width: number,
    signal: AbortSignal,
  ): Promise<GeoTIFFImage> {
    const key = `${url}#${width}`;
    const existing = this.images.get(key);

    if (existing) {
      return existing;
    }

    const task = (async () => {
      const tiff = await this.OpenTiff(url, signal);
      const count = await tiff.getImageCount();

      for (let index = 0; index < count; index++) {
        const image = await tiff.getImage(index);

        if (image.getWidth() === width) {
          return image;
        }
      }

      throw new Error(`No overview ${width} px wide in ${url}`);
    })();

    this.images.set(key, task);
    task.catch(() => this.images.delete(key));

    return task;
  }

  /**
   * Open a remote COG once and keep it.
   */
  private OpenTiff(url: string, signal: AbortSignal): Promise<GeoTIFF> {
    const existing = this.tiffs.get(url);

    if (existing) {
      return existing;
    }

    const task = fromUrl(url, {}, signal);

    this.tiffs.set(url, task);
    task.catch(() => this.tiffs.delete(url));

    return task;
  }

  /**
   * A cached block, or null when the file is damaged (it is then removed).
   */
  private async ReadCachedBlock(
    cachePath: string,
    block: BlockRef,
    width: number,
  ): Promise<Uint8Array | null> {
    const { blockWidth, blockHeight } = BlockSize(width, block.bx, block.by);

    try {
      const data = inflateSync(await this.storageService.ReadFile(cachePath));

      if (data.length === blockWidth * blockHeight) {
        return data;
      }
    } catch {
      // Damaged file: removed below and read again
    }

    this.logger.warn(`Damaged cached block ${cachePath}; reading again`);
    await this.storageService.Remove(cachePath);

    return null;
  }

  /**
   * Cache path of a block.
   */
  private BlockCachePath(block: BlockRef, width: number): string {
    const tile = WorldCoverTileName(block.latIndex, block.lonIndex);

    return `${cacheRoot}/${tile}/${width}/${block.bx}_${block.by}.bin`;
  }

  /**
   * URL of a tile's COG.
   */
  private TileUrl(tile: string): string {
    return this.urlTemplate.replace('{tile}', tile);
  }
}
