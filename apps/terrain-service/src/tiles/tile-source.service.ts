import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RpcException } from '@nestjs/microservices';
import { CreateRpcError, StorageService, storageAreas } from '@app/common';
import { apiErrorCodes } from '@app/contracts';
import { DecodeTerrariumPng } from './terrarium.js';

const defaultTileUrl =
  'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
const defaultTimeoutMs = 15000;
const downloadAttempts = 2;

/**
 * Decoded heights of one tile and whether they came from the disk cache.
 */
export interface TileHeights {
  heights: Float32Array;
  fromCache: boolean;
}

/**
 * Loads Terrarium elevation tiles: disk cache first (`tile-cache/terrarium/z/x/y.png`),
 * then download with timeout and one retry. Parallel requests for the same tile share one download.
 */
@Injectable()
export class TileSourceService {
  private readonly logger = new Logger(TileSourceService.name);
  private readonly inFlight = new Map<string, Promise<TileHeights>>();
  private readonly urlTemplate: string;
  private readonly timeoutMs: number;

  constructor(
    private readonly storageService: StorageService,
    configService: ConfigService,
  ) {
    this.urlTemplate =
      configService.get<string>('TERRAIN_TILE_URL') ?? defaultTileUrl;
    this.timeoutMs = Number(
      configService.get<string>('TERRAIN_TILE_TIMEOUT_MS') ?? defaultTimeoutMs,
    );
  }

  /**
   * Heights of tile z/x/y.
   */
  GetTileHeights(z: number, x: number, y: number): Promise<TileHeights> {
    const key = `${z}/${x}/${y}`;
    const existing = this.inFlight.get(key);

    if (existing) {
      return existing;
    }

    const task = this.LoadTile(z, x, y).finally(() => {
      this.inFlight.delete(key);
    });

    this.inFlight.set(key, task);

    return task;
  }

  /**
   * Cache hit, or download, decode and cache.
   * Decoding before caching keeps error pages out of the cache.
   */
  private async LoadTile(
    z: number,
    x: number,
    y: number,
  ): Promise<TileHeights> {
    const cachePath = `${storageAreas.tileCache}/terrarium/${z}/${x}/${y}.png`;
    const cached = await this.ReadCached(cachePath);

    if (cached) {
      return { heights: cached, fromCache: true };
    }

    const buffer = await this.Download(z, x, y);
    let heights: Float32Array;

    try {
      heights = DecodeTerrariumPng(buffer);
    } catch (error) {
      throw CreateRpcError(
        apiErrorCodes.terrainUnavailable,
        `Tile ${z}/${x}/${y} is not a valid Terrarium PNG`,
        { z, x, y, reason: error instanceof Error ? error.message : 'decode' },
      );
    }

    await this.storageService.WriteFile(cachePath, buffer);

    return { heights, fromCache: false };
  }

  /**
   * Decode a cached tile. A damaged cache file is deleted and treated as a miss.
   */
  private async ReadCached(cachePath: string): Promise<Float32Array | null> {
    const info = await this.storageService.Stat(cachePath);

    if (!info) {
      return null;
    }

    try {
      return DecodeTerrariumPng(await this.storageService.ReadFile(cachePath));
    } catch {
      this.logger.warn(`Damaged cached tile ${cachePath}; downloading again`);
      await this.storageService.Remove(cachePath);

      return null;
    }
  }

  /**
   * Download a tile. Retries once on network errors and HTTP 5xx.
   */
  private async Download(z: number, x: number, y: number): Promise<Buffer> {
    const url = this.urlTemplate
      .replace('{z}', String(z))
      .replace('{x}', String(x))
      .replace('{y}', String(y));
    let lastReason = 'unknown error';

    for (let attempt = 1; attempt <= downloadAttempts; attempt++) {
      try {
        const response = await fetch(url, {
          signal: AbortSignal.timeout(this.timeoutMs),
          headers: { 'User-Agent': 'MyTrophy-POC' },
        });

        if (response.ok) {
          return Buffer.from(await response.arrayBuffer());
        }

        lastReason = `HTTP ${response.status}`;

        // Client errors will not change on retry
        if (response.status < 500) {
          break;
        }
      } catch (error) {
        if (error instanceof RpcException) {
          throw error;
        }

        lastReason = error instanceof Error ? error.message : String(error);
      }
    }

    throw CreateRpcError(
      apiErrorCodes.terrainUnavailable,
      `Elevation tile ${z}/${x}/${y} could not be downloaded: ${lastReason}`,
      { z, x, y },
    );
  }
}
