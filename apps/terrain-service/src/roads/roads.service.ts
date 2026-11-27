import { Injectable, Logger } from '@nestjs/common';
import { CreateRpcError, RoadLayerPath, StorageService } from '@app/common';
import {
  apiErrorCodes,
  buildingLimits,
  type BuildingLayerArea,
  type BuildRoadsPayload,
  type RoadLayer,
  type RoadLayerRef,
  type StoredOsmData,
} from '@app/contracts';
import { ValidateBuildingsPayload } from '../buildings/buildings.service.js';
import {
  OverpassClientService,
  OverpassUnavailableError,
} from '../buildings/overpass-client.service.js';
import {
  BuildOverpassQuery,
  BuildRoadsOverpassQuery,
  type OverpassQuery,
} from '../buildings/overpass-query.js';
import {
  BuildRoadLayer,
  ComputeRoadLayerId,
  roadLayerVersion,
} from './road-layer.js';

/**
 * Validate the TCP payload and keep only the known fields. Throws INVALID_PAYLOAD.
 */
export function ValidateRoadsPayload(payload: BuildRoadsPayload): {
  area: BuildingLayerArea;
  withBuildings: boolean;
} {
  const area = ValidateBuildingsPayload(payload);

  if (typeof payload.withBuildings !== 'boolean') {
    throw CreateRpcError(apiErrorCodes.invalidPayload, 'Invalid roads payload');
  }

  return { area, withBuildings: payload.withBuildings };
}

/**
 * Overpass query the roads of an area come from: the buildings query when
 * buildings are on and the area gets buildings (it also asks for the roads,
 * and the map has usually loaded it), else a roads-only query.
 */
export function RoadsQueryFor(
  area: BuildingLayerArea,
  withBuildings: boolean,
): OverpassQuery {
  return withBuildings && area.sizeMeters <= buildingLimits.maxAreaMeters
    ? BuildOverpassQuery(area)
    : BuildRoadsOverpassQuery(area);
}

/**
 * Builds the printable road layer of an area and stores it as
 * `roads/layers/<layerId>.geojson`; model-service reads that file.
 */
@Injectable()
export class RoadsService {
  private readonly logger = new Logger(RoadsService.name);
  private readonly inFlight = new Map<string, Promise<RoadLayerRef>>();

  constructor(
    private readonly storageService: StorageService,
    private readonly overpassClientService: OverpassClientService,
  ) {}

  /**
   * Build (or reuse) the road layer of an area. Throws ROADS_UNAVAILABLE when
   * Overpass gives no answer and nothing is cached.
   */
  async BuildRoads(payload: BuildRoadsPayload): Promise<RoadLayerRef> {
    const { area, withBuildings } = ValidateRoadsPayload(payload);
    const query = RoadsQueryFor(area, withBuildings);
    let osm: StoredOsmData;

    try {
      osm = await this.overpassClientService.GetOsm(query);
    } catch (error) {
      if (error instanceof OverpassUnavailableError) {
        throw CreateRpcError(
          apiErrorCodes.roadsUnavailable,
          `OSM roads could not be downloaded: ${error.reason}`,
          { reason: error.reason },
        );
      }

      throw error;
    }

    return this.EnsureLayer(area, osm, query);
  }

  /**
   * Reuse the stored layer for these inputs, or build and store it.
   * Parallel calls for the same layer share one build.
   */
  private EnsureLayer(
    area: BuildingLayerArea,
    osm: StoredOsmData,
    query: OverpassQuery,
  ): Promise<RoadLayerRef> {
    const layerId = ComputeRoadLayerId(area, osm, query.roadClasses);
    const existing = this.inFlight.get(layerId);

    if (existing) {
      return existing;
    }

    const task = this.LoadOrBuild(layerId, area, osm, query).finally(() => {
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
    osm: StoredOsmData,
    query: OverpassQuery,
  ): Promise<RoadLayerRef> {
    const path = RoadLayerPath(layerId);
    const stored = await this.ReadLayer(path, layerId);

    if (stored) {
      return this.ToRef(stored, path, true);
    }

    const startedAt = Date.now();
    const layer = BuildRoadLayer({
      layerId,
      area,
      osm,
      roadClasses: query.roadClasses,
    });

    await this.storageService.WriteFile(path, JSON.stringify(layer));
    this.logger.log(
      `Roads ${layerId}: kept ${layer.meta.keptCount}, short ${layer.meta.droppedShortCount}, over limit ${layer.meta.droppedLimitCount}, minor ${layer.meta.minorRoads} (coverage ${layer.meta.minorCoverage}) in ${Date.now() - startedAt} ms`,
    );

    return this.ToRef(layer, path, false);
  }

  /**
   * Read a stored layer. A damaged or mismatched file is rebuilt.
   */
  private async ReadLayer(
    path: string,
    layerId: string,
  ): Promise<RoadLayer | null> {
    if (!(await this.storageService.Stat(path))) {
      return null;
    }

    try {
      const layer = JSON.parse(
        (await this.storageService.ReadFile(path)).toString('utf8'),
      ) as RoadLayer;
      const valid =
        layer.type === 'FeatureCollection' &&
        Array.isArray(layer.features) &&
        layer.meta?.version === roadLayerVersion &&
        layer.meta.layerId === layerId &&
        layer.meta.keptCount === layer.features.length;

      return valid ? layer : null;
    } catch {
      this.logger.warn(`Damaged road layer ${path}; building it again`);

      return null;
    }
  }

  /**
   * TCP result from a layer.
   */
  private ToRef(layer: RoadLayer, path: string, cached: boolean): RoadLayerRef {
    return {
      layerId: layer.meta.layerId,
      path,
      count: layer.features.length,
      cached,
    };
  }
}
