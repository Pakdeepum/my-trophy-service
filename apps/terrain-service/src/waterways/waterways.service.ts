import { Injectable, Logger } from '@nestjs/common';
import { CreateRpcError, StorageService, WaterwayLayerPath } from '@app/common';
import {
  apiErrorCodes,
  buildingLimits,
  type BuildingLayerArea,
  type BuildWaterwaysPayload,
  type StoredOsmData,
  type WaterwayLayer,
  type WaterwayLayerRef,
} from '@app/contracts';
import { ValidateBuildingsPayload } from '../buildings/buildings.service.js';
import {
  OverpassClientService,
  OverpassUnavailableError,
} from '../buildings/overpass-client.service.js';
import {
  BuildOverpassQuery,
  BuildRoadsOverpassQuery,
  BuildWaterwaysOverpassQuery,
  WaterAskFor,
  type OverpassQuery,
  type WaterAsk,
} from '../buildings/overpass-query.js';
import {
  BuildWaterwayLayer,
  ComputeWaterwayLayerId,
  waterwayLayerVersion,
} from './waterway-layer.js';

/**
 * Validate the TCP payload and keep only the known fields. Throws INVALID_PAYLOAD.
 */
export function ValidateWaterwaysPayload(payload: BuildWaterwaysPayload): {
  area: BuildingLayerArea;
  withBuildings: boolean;
  withRoads: boolean;
} {
  const area = ValidateBuildingsPayload(payload);

  if (
    typeof payload.withBuildings !== 'boolean' ||
    typeof payload.withRoads !== 'boolean'
  ) {
    throw CreateRpcError(
      apiErrorCodes.invalidPayload,
      'Invalid waterways payload',
    );
  }

  return {
    area,
    withBuildings: payload.withBuildings,
    withRoads: payload.withRoads,
  };
}

/**
 * Overpass query the waterways of an area come from, so a generation makes
 * one request: the buildings query when buildings are on and the area gets
 * buildings, else the roads-only query when roads are on, else a
 * waterways-only query. All three ask for the waterways.
 */
export function WaterwaysQueryFor(
  area: BuildingLayerArea,
  withBuildings: boolean,
  withRoads: boolean,
): OverpassQuery {
  if (withBuildings && area.sizeMeters <= buildingLimits.maxAreaMeters) {
    return BuildOverpassQuery(area);
  }

  return withRoads
    ? BuildRoadsOverpassQuery(area)
    : BuildWaterwaysOverpassQuery(area);
}

/**
 * Builds the printable waterway layer (OSM rivers and canals) of an area and
 * stores it as `waterways/layers/<layerId>.geojson`; model-service reads
 * that file.
 */
@Injectable()
export class WaterwaysService {
  private readonly logger = new Logger(WaterwaysService.name);
  private readonly inFlight = new Map<string, Promise<WaterwayLayerRef>>();

  constructor(
    private readonly storageService: StorageService,
    private readonly overpassClientService: OverpassClientService,
  ) {}

  /**
   * Build (or reuse) the waterway layer of an area. An area too wide for
   * every class and area type gets an empty layer without asking OSM. Throws
   * WATERWAYS_UNAVAILABLE when Overpass gives no answer and nothing is
   * cached.
   */
  async BuildWaterways(
    payload: BuildWaterwaysPayload,
  ): Promise<WaterwayLayerRef> {
    const { area, withBuildings, withRoads } =
      ValidateWaterwaysPayload(payload);

    const ask = WaterAskFor(area);

    if (ask.waterways.length === 0 && ask.areas.length === 0) {
      return this.EnsureLayer(area, null, ask);
    }

    const query = WaterwaysQueryFor(area, withBuildings, withRoads);
    let osm: StoredOsmData;

    try {
      osm = await this.overpassClientService.GetOsm(query);
    } catch (error) {
      if (error instanceof OverpassUnavailableError) {
        throw CreateRpcError(
          apiErrorCodes.waterwaysUnavailable,
          `OSM waterways could not be downloaded: ${error.reason}`,
          { reason: error.reason },
        );
      }

      throw error;
    }

    return this.EnsureLayer(area, osm, {
      waterways: query.waterwayClasses,
      areas: query.waterAreaTypes,
    });
  }

  /**
   * Reuse the stored layer for these inputs, or build and store it.
   * Parallel calls for the same layer share one build.
   */
  private EnsureLayer(
    area: BuildingLayerArea,
    osm: StoredOsmData | null,
    ask: WaterAsk,
  ): Promise<WaterwayLayerRef> {
    const layerId = ComputeWaterwayLayerId(area, osm, ask.waterways, ask.areas);
    const existing = this.inFlight.get(layerId);

    if (existing) {
      return existing;
    }

    const task = this.LoadOrBuild(layerId, area, osm, ask).finally(() => {
      this.inFlight.delete(layerId);
    });

    this.inFlight.set(layerId, task);

    return task;
  }

  /**
   * Stored layer when it parses and matches, else build and write it.
   */
  private async LoadOrBuild(
    layerId: string,
    area: BuildingLayerArea,
    osm: StoredOsmData | null,
    ask: WaterAsk,
  ): Promise<WaterwayLayerRef> {
    const path = WaterwayLayerPath(layerId);
    const stored = await this.ReadLayer(path, layerId);

    if (stored) {
      return this.ToRef(stored, path, true);
    }

    const startedAt = Date.now();
    const layer = BuildWaterwayLayer({
      layerId,
      area,
      osm,
      waterwayClasses: ask.waterways,
      waterAreaTypes: ask.areas,
    });

    await this.storageService.WriteFile(path, JSON.stringify(layer));
    this.logger.log(
      `Waterways ${layerId}: classes [${ask.waterways.join(', ')}], areas [${ask.areas.join(', ')}], kept ${layer.meta.keptCount} (${layer.meta.areaCount} areas), short ${layer.meta.droppedShortCount}, small ${layer.meta.droppedSmallCount}, over limit ${layer.meta.droppedLimitCount} in ${Date.now() - startedAt} ms`,
    );

    return this.ToRef(layer, path, false);
  }

  /**
   * Read a stored layer. A damaged or mismatched file is rebuilt.
   */
  private async ReadLayer(
    path: string,
    layerId: string,
  ): Promise<WaterwayLayer | null> {
    if (!(await this.storageService.Stat(path))) {
      return null;
    }

    try {
      const layer = JSON.parse(
        (await this.storageService.ReadFile(path)).toString('utf8'),
      ) as WaterwayLayer;
      const valid =
        layer.type === 'FeatureCollection' &&
        Array.isArray(layer.features) &&
        layer.meta?.version === waterwayLayerVersion &&
        layer.meta.layerId === layerId &&
        layer.meta.keptCount === layer.features.length;

      return valid ? layer : null;
    } catch {
      this.logger.warn(`Damaged waterway layer ${path}; building it again`);

      return null;
    }
  }

  /**
   * TCP result from a layer.
   */
  private ToRef(
    layer: WaterwayLayer,
    path: string,
    cached: boolean,
  ): WaterwayLayerRef {
    return {
      layerId: layer.meta.layerId,
      path,
      count: layer.features.length,
      cached,
    };
  }
}
