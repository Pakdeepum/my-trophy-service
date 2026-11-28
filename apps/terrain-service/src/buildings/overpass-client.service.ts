import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RpcException } from '@nestjs/microservices';
import { StorageService } from '@app/common';
import type { StoredOsmData } from '@app/contracts';
import {
  ParseFamePlaces,
  ParseOverpassBuildings,
  ParseOverpassRoads,
  ParseOverpassWaterAreas,
  ParseOverpassWaterways,
  type OverpassResponse,
} from './osm-parser.js';
import type { OverpassQuery } from './overpass-query.js';

const defaultUrl = 'https://overpass-api.de/api/interpreter';

// Total budget for one download, retry included. The public server can queue
// a request for 30-45 s before it answers.
const defaultTimeoutMs = 60000;
const minAttemptMs = 5000;
const defaultCacheDays = 30;
const defaultMinIntervalMs = 1000;
const defaultRetryDelayMs = 2000;
const maxRetryAfterMs = 5000;
const maxResponseBytes = 64 * 1024 * 1024;
// 502 is what the public server answers when its queue is full
const retryStatuses = new Set([429, 502, 503, 504]);
const failedRemarkPattern = /runtime error|timed out|out of memory/i;
const dayMs = 24 * 60 * 60 * 1000;

/**
 * Result of one download attempt: data, or a reason plus whether to retry.
 */
type AttemptResult =
  | { ok: true; response: OverpassResponse }
  | { ok: false; reason: string; retryAfterMs: number | null };

/**
 * True for an aborted fetch or body read (AbortSignal.timeout).
 */
function IsTimeout(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === 'TimeoutError' || error.name === 'AbortError')
  );
}

/**
 * Overpass gave no usable answer, retry included. Each caller turns it into
 * its own error code (BUILDINGS_UNAVAILABLE, ROADS_UNAVAILABLE,
 * WATERWAYS_UNAVAILABLE).
 */
export class OverpassUnavailableError extends Error {
  constructor(readonly reason: string) {
    super(`Overpass gave no answer: ${reason}`);
    this.name = 'OverpassUnavailableError';
  }
}

/**
 * Wait for a number of milliseconds.
 */
function Sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Read a number from config, or the default when missing or not a number.
 */
export function ConfigNumber(
  configService: ConfigService,
  key: string,
  fallback: number,
): number {
  const raw = configService.get<string>(key);

  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return fallback;
  }

  const value = Number(raw);

  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

/**
 * Loads OSM buildings, roads and waterways from the Overpass API with a disk
 * cache (the query's `cachePath`: `buildings/osm/<queryId>.json`,
 * `roads/osm/<queryId>.json` or `waterways/osm/<queryId>.json`).
 *
 * Fair use: one request at a time per process, at least `minIntervalMs`
 * between starts, one shared download per query, cache for `cacheDays`, and
 * the stale copy when a refetch fails.
 */
@Injectable()
export class OverpassClientService {
  private readonly logger = new Logger(OverpassClientService.name);
  private readonly inFlight = new Map<string, Promise<StoredOsmData>>();
  private readonly url: string;
  private readonly timeoutMs: number;
  private readonly cacheMs: number;
  private readonly minIntervalMs: number;
  private readonly retryDelayMs: number;
  private queue: Promise<void> = Promise.resolve();
  private lastStartAt = 0;

  constructor(
    private readonly storageService: StorageService,
    configService: ConfigService,
  ) {
    this.url = configService.get<string>('OVERPASS_URL') || defaultUrl;
    this.timeoutMs = ConfigNumber(
      configService,
      'OVERPASS_TIMEOUT_MS',
      defaultTimeoutMs,
    );
    this.cacheMs =
      ConfigNumber(configService, 'BUILDINGS_CACHE_DAYS', defaultCacheDays) *
      dayMs;
    this.minIntervalMs = ConfigNumber(
      configService,
      'OVERPASS_MIN_INTERVAL_MS',
      defaultMinIntervalMs,
    );
    this.retryDelayMs = ConfigNumber(
      configService,
      'OVERPASS_RETRY_DELAY_MS',
      defaultRetryDelayMs,
    );
  }

  /**
   * OSM data of a query: fresh cache, else download. Parallel calls for the
   * same query share one download (the buildings, roads and waterways of one
   * area).
   * Throws OverpassUnavailableError when there is no answer and no cache.
   */
  GetOsm(query: OverpassQuery): Promise<StoredOsmData> {
    const existing = this.inFlight.get(query.queryId);

    if (existing) {
      return existing;
    }

    const task = this.Load(query).finally(() => {
      this.inFlight.delete(query.queryId);
    });

    this.inFlight.set(query.queryId, task);

    return task;
  }

  /**
   * Fresh cache hit, or download, parse and cache. A failed download falls
   * back to a stale cache copy when there is one.
   */
  private async Load(query: OverpassQuery): Promise<StoredOsmData> {
    const cachePath = query.cachePath;
    const cached = await this.ReadCache(cachePath, query);

    if (cached && Date.now() - Date.parse(cached.fetchedAt) < this.cacheMs) {
      return cached;
    }

    let response: OverpassResponse;

    try {
      response = await this.Schedule(() => this.Download(query));
    } catch (error) {
      if (cached) {
        this.logger.warn(
          `Overpass failed for ${query.queryId}; using cache from ${cached.fetchedAt}`,
        );

        return cached;
      }

      throw error;
    }

    const buildingsQuery = query.minPerimeterM !== null;
    const stored: StoredOsmData = {
      version: 5,
      queryId: query.queryId,
      bbox: query.bbox,
      minPerimeterM: query.minPerimeterM,
      roadClasses: query.roadClasses,
      waterwayClasses: query.waterwayClasses,
      waterAreaTypes: query.waterAreaTypes,
      fetchedAt: new Date().toISOString(),
      buildings: buildingsQuery ? ParseOverpassBuildings(response) : [],
      roads: ParseOverpassRoads(response, query.roadClasses),
      waterways: ParseOverpassWaterways(response, query.waterwayClasses),
      waterAreas: ParseOverpassWaterAreas(response, query.waterAreaTypes),
      famePlaces: buildingsQuery ? ParseFamePlaces(response) : [],
    };

    await this.storageService.WriteFile(cachePath, JSON.stringify(stored));
    this.logger.log(
      `Overpass ${query.queryId}: ${stored.buildings.length} buildings, ${stored.roads.length} roads, ${stored.waterways.length} waterways, ${stored.waterAreas.length} water areas, ${stored.famePlaces.length} fame places`,
    );

    return stored;
  }

  /**
   * Read a cached query result. A damaged or mismatched file counts as a miss.
   */
  private async ReadCache(
    cachePath: string,
    query: OverpassQuery,
  ): Promise<StoredOsmData | null> {
    if (!(await this.storageService.Stat(cachePath))) {
      return null;
    }

    try {
      const stored = JSON.parse(
        (await this.storageService.ReadFile(cachePath)).toString('utf8'),
      ) as StoredOsmData;
      const valid =
        stored.version === 5 &&
        stored.queryId === query.queryId &&
        Array.isArray(stored.buildings) &&
        Array.isArray(stored.roads) &&
        Array.isArray(stored.waterways) &&
        Array.isArray(stored.waterAreas) &&
        Array.isArray(stored.famePlaces) &&
        Number.isFinite(Date.parse(stored.fetchedAt));

      return valid ? stored : null;
    } catch {
      this.logger.warn(`Damaged OSM cache ${cachePath}; ignoring it`);

      return null;
    }
  }

  /**
   * Run Overpass requests one at a time, with at least `minIntervalMs`
   * between starts.
   */
  private Schedule<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(async () => {
      const waitMs = this.lastStartAt + this.minIntervalMs - Date.now();

      if (waitMs > 0) {
        await Sleep(waitMs);
      }

      this.lastStartAt = Date.now();

      return task();
    });

    this.queue = run.then(
      () => undefined,
      () => undefined,
    );

    return run;
  }

  /**
   * Download with one retry for HTTP 429/502/503/504 and network errors (not for
   * a timeout). A `Retry-After` over 5 s means no retry. Both attempts share
   * one `timeoutMs` budget, so the whole download never takes longer.
   */
  private async Download(query: OverpassQuery): Promise<OverpassResponse> {
    const deadline = Date.now() + this.timeoutMs;
    const first = await this.Attempt(query, this.timeoutMs);

    if (first.ok) {
      return first.response;
    }

    // The retry only gets the time left in the shared budget
    const leftMs =
      first.retryAfterMs === null
        ? 0
        : deadline - Date.now() - first.retryAfterMs;

    if (first.retryAfterMs === null || leftMs < minAttemptMs) {
      throw this.Unavailable(first.reason);
    }

    await Sleep(first.retryAfterMs);

    const second = await this.Attempt(query, leftMs);

    if (second.ok) {
      return second.response;
    }

    throw this.Unavailable(second.reason);
  }

  /**
   * One POST to Overpass with its own time limit. Checks status, size, JSON
   * and the `remark` field (Overpass answers 200 with partial data when it
   * runs out of time or memory).
   */
  private async Attempt(
    query: OverpassQuery,
    timeoutMs: number,
  ): Promise<AttemptResult> {
    let response: Response;

    try {
      response = await fetch(this.url, {
        method: 'POST',
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          'User-Agent': 'MyTrophy-POC',
          Accept: 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({ data: query.text }).toString(),
      });
    } catch (error) {
      if (error instanceof RpcException) {
        throw error;
      }

      // A timeout is not retried: a second try would likely time out too
      if (IsTimeout(error)) {
        return {
          ok: false,
          reason: `timed out after ${timeoutMs} ms`,
          retryAfterMs: null,
        };
      }

      return {
        ok: false,
        reason: error instanceof Error ? error.message : String(error),
        retryAfterMs: this.retryDelayMs,
      };
    }

    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);

      return {
        ok: false,
        reason: `HTTP ${response.status}`,
        retryAfterMs: retryStatuses.has(response.status)
          ? this.RetryDelay(response.headers.get('retry-after'))
          : null,
      };
    }

    let parsed: OverpassResponse;

    // The time limit also covers reading the body
    try {
      parsed = JSON.parse(await this.ReadLimited(response)) as OverpassResponse;
    } catch (error) {
      let reason = error instanceof Error ? error.message : 'invalid answer';

      if (IsTimeout(error)) {
        reason = `timed out after ${timeoutMs} ms`;
      }

      return { ok: false, reason, retryAfterMs: null };
    }

    if (typeof parsed !== 'object' || parsed === null) {
      return { ok: false, reason: 'answer is not JSON', retryAfterMs: null };
    }

    if (
      typeof parsed.remark === 'string' &&
      failedRemarkPattern.test(parsed.remark)
    ) {
      return {
        ok: false,
        reason: `Overpass stopped early: ${parsed.remark}`,
        retryAfterMs: null,
      };
    }

    return { ok: true, response: parsed };
  }

  /**
   * Wait before the retry: `Retry-After` seconds when 5 s or less, the default
   * delay when missing, or null (no retry) when longer.
   */
  private RetryDelay(retryAfter: string | null): number | null {
    if (retryAfter === null || retryAfter.trim() === '') {
      return this.retryDelayMs;
    }

    const seconds = Number(retryAfter);

    if (!Number.isFinite(seconds)) {
      return this.retryDelayMs;
    }

    const ms = seconds * 1000;

    return ms <= maxRetryAfterMs ? Math.max(0, ms) : null;
  }

  /**
   * Read the body as text, failing when it is larger than `maxResponseBytes`.
   */
  private async ReadLimited(response: Response): Promise<string> {
    const declared = Number(response.headers.get('content-length'));

    if (Number.isFinite(declared) && declared > maxResponseBytes) {
      await response.body?.cancel().catch(() => undefined);

      throw new Error(`answer is larger than ${maxResponseBytes} bytes`);
    }

    if (!response.body) {
      return response.text();
    }

    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;

    // Stop as soon as the size limit is passed
    for (;;) {
      const { done, value } = await reader.read();

      if (done) {
        break;
      }

      total += value.byteLength;

      if (total > maxResponseBytes) {
        await reader.cancel().catch(() => undefined);

        throw new Error(`answer is larger than ${maxResponseBytes} bytes`);
      }

      chunks.push(value);
    }

    return Buffer.concat(chunks).toString('utf8');
  }

  /**
   * Error with the last reason.
   */
  private Unavailable(reason: string): OverpassUnavailableError {
    return new OverpassUnavailableError(reason);
  }
}
