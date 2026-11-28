import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import {
  CreateRpcError,
  NearbyBuildingsPath,
  StorageService,
} from '@app/common';
import {
  apiErrorCodes,
  placeSearchLanguages,
  placeSearchLimits,
  type BuildingsNearPayload,
  type LonLat,
  type NearbyBuildings,
  type NearbyBuildingsRef,
  type PlaceSearchResult,
  type SearchPlacesPayload,
  type StoredOsmData,
} from '@app/contracts';
import {
  OverpassClientService,
  OverpassUnavailableError,
} from '../buildings/overpass-client.service.js';
import { BuildNearbyBuildingsQuery } from '../buildings/overpass-query.js';
import { WikidataClientService } from '../buildings/wikidata-client.service.js';
import { BuildNearbyBuildings } from './nearby-buildings.js';

// 1: osmId, height, name, wikidata, place name and wikidata
const nearbyVersion = 1;

/**
 * A [lon, lat] point, or null.
 */
function ToPoint(value: unknown): LonLat | null {
  const valid =
    Array.isArray(value) &&
    value.length === 2 &&
    typeof value[0] === 'number' &&
    typeof value[1] === 'number' &&
    Number.isFinite(value[0]) &&
    Number.isFinite(value[1]) &&
    Math.abs(value[0]) <= 180 &&
    Math.abs(value[1]) <= 85;

  return valid ? [value[0] as number, value[1] as number] : null;
}

/**
 * Lookups for the landmark model picker: places by name or QID (Wikidata)
 * and the OSM buildings near a point (Overpass).
 */
@Injectable()
export class PlacesService {
  private readonly logger = new Logger(PlacesService.name);

  constructor(
    private readonly storageService: StorageService,
    private readonly overpassClientService: OverpassClientService,
    private readonly wikidataClientService: WikidataClientService,
  ) {}

  /**
   * Wikidata items for a name or a QID. Throws INVALID_PAYLOAD for a bad
   * query or language, UPSTREAM_ERROR when Wikidata cannot be reached.
   */
  async SearchPlaces(
    payload: SearchPlacesPayload,
  ): Promise<PlaceSearchResult[]> {
    const query =
      typeof payload?.query === 'string' ? payload.query.trim() : '';
    const language = payload?.language;

    if (
      query.length < placeSearchLimits.minQueryLength ||
      query.length > placeSearchLimits.maxQueryLength
    ) {
      throw CreateRpcError(
        apiErrorCodes.invalidPayload,
        `query must be ${placeSearchLimits.minQueryLength} to ${placeSearchLimits.maxQueryLength} characters`,
      );
    }

    if (!placeSearchLanguages.includes(language)) {
      throw CreateRpcError(
        apiErrorCodes.invalidPayload,
        `language must be one of ${placeSearchLanguages.join(', ')}`,
      );
    }

    try {
      return await this.wikidataClientService.SearchPlaces(query, language);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);

      this.logger.warn(`Place search failed: ${message}`);
      throw CreateRpcError(
        apiErrorCodes.upstream,
        `Wikidata could not be reached: ${message}`,
      );
    }
  }

  /**
   * The OSM buildings near a point, written to
   * `buildings/nearby/<fileId>.geojson` (the id hashes the query and its
   * fetch time, so a refetch writes a new file). Throws INVALID_PAYLOAD for
   * a bad point, BUILDINGS_UNAVAILABLE when Overpass gives no answer and
   * nothing is cached.
   */
  async BuildingsNear(
    payload: BuildingsNearPayload,
  ): Promise<NearbyBuildingsRef> {
    const point = ToPoint(payload?.point);

    if (!point) {
      throw CreateRpcError(
        apiErrorCodes.invalidPayload,
        'point must be [lon, lat]',
      );
    }

    const query = BuildNearbyBuildingsQuery(point);
    let osm: StoredOsmData;

    try {
      osm = await this.overpassClientService.GetOsm(query);
    } catch (error) {
      if (error instanceof OverpassUnavailableError) {
        throw CreateRpcError(
          apiErrorCodes.buildingsUnavailable,
          `OSM buildings could not be downloaded: ${error.reason}`,
          { reason: error.reason },
        );
      }

      throw error;
    }

    const fileId = createHash('sha256')
      .update(JSON.stringify([nearbyVersion, osm.queryId, osm.fetchedAt]))
      .digest('hex')
      .slice(0, 32);
    const path = NearbyBuildingsPath(fileId);

    if (await this.storageService.Stat(path)) {
      const stored = JSON.parse(
        (await this.storageService.ReadFile(path)).toString('utf8'),
      ) as NearbyBuildings;

      return { path, count: stored.features.length };
    }

    const nearby = BuildNearbyBuildings(osm);

    await this.storageService.WriteFile(path, JSON.stringify(nearby));

    return { path, count: nearby.features.length };
  }
}
