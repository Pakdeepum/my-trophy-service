import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { StorageService, wikidataSitelinksPath } from '@app/common';
import { ConfigNumber } from './overpass-client.service.js';

const defaultUrl = 'https://www.wikidata.org/w/api.php';
const defaultTimeoutMs = 15000;
const defaultCacheDays = 30;
const idsPerRequest = 50;
const dayMs = 24 * 60 * 60 * 1000;
const cacheVersion = 1;
const qidPattern = /^Q[1-9][0-9]{0,11}$/;

/**
 * One cached sitelink count.
 */
interface SitelinkEntry {
  count: number;
  fetchedAt: string;
}

/**
 * The sitelink cache file (`wikidata/sitelinks.json`).
 */
interface SitelinkCacheFile {
  version: typeof cacheVersion;
  entries: Record<string, SitelinkEntry>;
}

/**
 * Sitelink counts of some Wikidata ids. `complete` is false when at least
 * one asked id has no count, fresh or stale (Wikidata could not be reached).
 */
export interface SitelinkCounts {
  counts: Map<string, number>;
  complete: boolean;
}

/**
 * Part of a `wbgetentities` answer this client reads.
 */
interface EntitiesResponse {
  entities?: Record<
    string,
    { missing?: string; sitelinks?: Record<string, unknown> }
  >;
}

/**
 * True for a Wikidata item id (`Q` and digits).
 */
export function IsWikidataId(value: unknown): value is string {
  return typeof value === 'string' && qidPattern.test(value);
}

/**
 * Number of Wikipedia language editions of an entity: sitelinks whose key
 * ends in `wiki`, except `commonswiki` (Wikimedia Commons is not a
 * Wikipedia).
 */
export function CountWikipediaSitelinks(
  sitelinks: Record<string, unknown> | undefined,
): number {
  return Object.keys(sitelinks ?? {}).filter(
    (key) => key.endsWith('wiki') && key !== 'commonswiki',
  ).length;
}

/**
 * Reads how many Wikipedia editions describe a Wikidata item (its fame for
 * the landmarks mode), with a disk cache shared by every building layer.
 * - `wbgetentities` with `props=sitelinks`, 50 ids per request, one request
 *   at a time per process; all requests of one call share `timeoutMs`.
 * - Counts are kept for `BUILDINGS_CACHE_DAYS`; a stale count is used when
 *   a refetch fails. A missing entity counts 0.
 * - A generic User-Agent, no personal data.
 */
@Injectable()
export class WikidataClientService {
  private readonly logger = new Logger(WikidataClientService.name);
  private readonly url: string;
  private readonly timeoutMs: number;
  private readonly cacheMs: number;
  private queue: Promise<unknown> = Promise.resolve();
  private cache: SitelinkCacheFile | null = null;

  constructor(
    private readonly storageService: StorageService,
    configService: ConfigService,
  ) {
    this.url = configService.get<string>('WIKIDATA_URL') || defaultUrl;
    this.timeoutMs = ConfigNumber(
      configService,
      'WIKIDATA_TIMEOUT_MS',
      defaultTimeoutMs,
    );
    this.cacheMs =
      ConfigNumber(configService, 'BUILDINGS_CACHE_DAYS', defaultCacheDays) *
      dayMs;
  }

  /**
   * Sitelink counts of the given ids (invalid ids are ignored): fresh cache
   * entries, else downloaded. Calls run one at a time, so parallel layers
   * share the cache instead of asking twice.
   */
  GetSitelinks(ids: readonly string[]): Promise<SitelinkCounts> {
    const wanted = [...new Set(ids.filter(IsWikidataId))].sort();
    const task = this.queue.then(() => this.Load(wanted));

    this.queue = task.catch(() => undefined);

    return task;
  }

  /**
   * Download the missing and stale ids, store the cache, and read every
   * wanted id from it.
   */
  private async Load(wanted: string[]): Promise<SitelinkCounts> {
    const cache = await this.ReadCache();
    const now = Date.now();
    const toFetch = wanted.filter((id) => {
      const entry = cache.entries[id];

      return !entry || now - Date.parse(entry.fetchedAt) >= this.cacheMs;
    });

    if (toFetch.length > 0) {
      const fetched = await this.Download(toFetch);

      if (fetched.size > 0) {
        const fetchedAt = new Date().toISOString();

        for (const [id, count] of fetched) {
          cache.entries[id] = { count, fetchedAt };
        }

        await this.storageService.WriteFile(
          wikidataSitelinksPath,
          JSON.stringify(cache),
        );
      }
    }

    const counts = new Map<string, number>();

    for (const id of wanted) {
      const entry = cache.entries[id];

      if (entry) {
        counts.set(id, entry.count);
      }
    }

    return { counts, complete: counts.size === wanted.length };
  }

  /**
   * Counts of the given ids, 50 per request, within one time budget. Stops
   * at the first failed request and returns what it has (the caller falls
   * back to the cache, then to the tags).
   */
  private async Download(ids: string[]): Promise<Map<string, number>> {
    const deadline = Date.now() + this.timeoutMs;
    const counts = new Map<string, number>();

    for (let start = 0; start < ids.length; start += idsPerRequest) {
      const batch = ids.slice(start, start + idsPerRequest);
      const leftMs = deadline - Date.now();

      if (leftMs <= 0) {
        this.logger.warn(
          `Wikidata: out of time after ${counts.size} of ${ids.length} ids`,
        );
        break;
      }

      try {
        const query = new URLSearchParams({
          action: 'wbgetentities',
          format: 'json',
          props: 'sitelinks',
          ids: batch.join('|'),
        });
        const response = await fetch(`${this.url}?${query.toString()}`, {
          signal: AbortSignal.timeout(leftMs),
          headers: {
            'User-Agent': 'MyTrophy-POC/0.1 (OSM landmark ranking)',
            Accept: 'application/json',
          },
        });

        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }

        const body = (await response.json()) as EntitiesResponse;

        if (typeof body.entities !== 'object' || body.entities === null) {
          throw new Error('no entities in the answer');
        }

        // A redirected or missing id has no entity under its own key: 0
        for (const id of batch) {
          const entity = body.entities[id];

          counts.set(
            id,
            entity && entity.missing === undefined
              ? CountWikipediaSitelinks(entity.sitelinks)
              : 0,
          );
        }
      } catch (error) {
        this.logger.warn(
          `Wikidata failed after ${counts.size} of ${ids.length} ids: ${error instanceof Error ? error.message : String(error)}`,
        );
        break;
      }
    }

    return counts;
  }

  /**
   * The cache, read from disk once per process. A missing or damaged file
   * starts empty.
   */
  private async ReadCache(): Promise<SitelinkCacheFile> {
    if (this.cache) {
      return this.cache;
    }

    let cache: SitelinkCacheFile = { version: cacheVersion, entries: {} };

    if (await this.storageService.Stat(wikidataSitelinksPath)) {
      try {
        const stored = JSON.parse(
          (await this.storageService.ReadFile(wikidataSitelinksPath)).toString(
            'utf8',
          ),
        ) as SitelinkCacheFile;

        if (
          stored.version === cacheVersion &&
          typeof stored.entries === 'object' &&
          stored.entries !== null
        ) {
          cache = stored;
        }
      } catch {
        this.logger.warn('Damaged Wikidata cache; starting empty');
      }
    }

    this.cache = cache;

    return cache;
  }
}
