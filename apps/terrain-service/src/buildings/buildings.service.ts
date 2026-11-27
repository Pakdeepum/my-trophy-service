import { Injectable, Logger } from '@nestjs/common';
import {
  BuildingLayerPath,
  CreateRpcError,
  StorageService,
} from '@app/common';
import {
  apiErrorCodes,
  buildingLimits,
  frameShapes,
  frameSizesMm,
  type BuildBuildingsPayload,
  type BuildingLayer,
  type BuildingLayerArea,
  type BuildingLayerRef,
  type BuildingSkipReason,
  type StoredOsmData,
} from '@app/contracts';
import {
  BuildBuildingLayer,
  buildingLayerVersion,
  ComputeBuildingLayerId,
} from './building-layer.js';
import {
  OverpassClientService,
  OverpassUnavailableError,
} from './overpass-client.service.js';
import { BuildOverpassQuery } from './overpass-query.js';

const maxSizeMeters = 200_000;

/**
 * True for a finite number inside [min, max].
 */
function InRange(value: unknown, min: number, max: number): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= min &&
    value <= max
  );
}

/**
 * Validate the TCP payload and keep only the known fields. Throws INVALID_PAYLOAD.
 */
export function ValidateBuildingsPayload(
  payload: BuildBuildingsPayload,
): BuildingLayerArea {
  const shapes: readonly unknown[] = frameShapes;
  const sizes: readonly unknown[] = frameSizesMm;
  const valid =
    InRange(payload?.centerLat, -85, 85) &&
    InRange(payload.centerLon, -180, 180) &&
    InRange(payload.sizeMeters, 1, maxSizeMeters) &&
    shapes.includes(payload.shape) &&
    sizes.includes(payload.sizeMm);

  if (!valid) {
    throw CreateRpcError(
      apiErrorCodes.invalidPayload,
      'Invalid buildings payload',
    );
  }

  return {
    centerLat: payload.centerLat,
    centerLon: payload.centerLon,
    sizeMeters: payload.sizeMeters,
    shape: payload.shape,
    sizeMm: payload.sizeMm,
  };
}

/**
 * Builds the printable building layer of an area and stores it as
 * `buildings/layers/<layerId>.geojson`. The map and model-service read that
 * same file, so both show the same buildings.
 */
@Injectable()
export class BuildingsService {
  private readonly logger = new Logger(BuildingsService.name);
  private readonly inFlight = new Map<string, Promise<BuildingLayerRef>>();

  constructor(
    private readonly storageService: StorageService,
    private readonly overpassClientService: OverpassClientService,
  ) {}

  /**
   * Build (or reuse) the building layer of an area. Areas wider than
   * `maxAreaMeters` get an empty layer without asking OSM. Throws
   * BUILDINGS_UNAVAILABLE when Overpass gives no answer and nothing is cached.
   */
  async BuildBuildings(
    payload: BuildBuildingsPayload,
  ): Promise<BuildingLayerRef> {
    const area = ValidateBuildingsPayload(payload);

    if (area.sizeMeters > buildingLimits.maxAreaMeters) {
      return this.EnsureLayer(area, null, 'areaTooLarge');
    }

    let osm: StoredOsmData;

    try {
      osm = await this.overpassClientService.GetOsm(BuildOverpassQuery(area));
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

    return this.EnsureLayer(area, osm, null);
  }

  /**
   * Reuse the stored layer for these inputs, or build and store it.
   * Parallel calls for the same layer share one build.
   */
  private EnsureLayer(
    area: BuildingLayerArea,
    osm: StoredOsmData | null,
    skippedReason: BuildingSkipReason | null,
  ): Promise<BuildingLayerRef> {
    const layerId = ComputeBuildingLayerId(area, osm, skippedReason);
    const existing = this.inFlight.get(layerId);

    if (existing) {
      return existing;
    }

    const task = this.LoadOrBuild(layerId, area, osm, skippedReason).finally(
      () => {
        this.inFlight.delete(layerId);
      },
    );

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
    skippedReason: BuildingSkipReason | null,
  ): Promise<BuildingLayerRef> {
    const path = BuildingLayerPath(layerId);
    const stored = await this.ReadLayer(path, layerId);

    if (stored) {
      return this.ToRef(stored, path, true);
    }

    const startedAt = Date.now();
    const layer = BuildBuildingLayer({ layerId, area, osm, skippedReason });

    await this.storageService.WriteFile(path, JSON.stringify(layer));
    this.logger.log(
      `Buildings ${layerId}: kept ${layer.meta.keptCount}, small ${layer.meta.droppedSmallCount}, over limit ${layer.meta.droppedLimitCount} in ${Date.now() - startedAt} ms`,
    );

    return this.ToRef(layer, path, false);
  }

  /**
   * Read a stored layer. A damaged or mismatched file is rebuilt.
   */
  private async ReadLayer(
    path: string,
    layerId: string,
  ): Promise<BuildingLayer | null> {
    if (!(await this.storageService.Stat(path))) {
      return null;
    }

    try {
      const layer = JSON.parse(
        (await this.storageService.ReadFile(path)).toString('utf8'),
      ) as BuildingLayer;
      const valid =
        layer.type === 'FeatureCollection' &&
        Array.isArray(layer.features) &&
        layer.meta?.version === buildingLayerVersion &&
        layer.meta.layerId === layerId &&
        layer.meta.keptCount === layer.features.length;

      return valid ? layer : null;
    } catch {
      this.logger.warn(`Damaged building layer ${path}; building it again`);

      return null;
    }
  }

  /**
   * TCP result from a layer.
   */
  private ToRef(
    layer: BuildingLayer,
    path: string,
    cached: boolean,
  ): BuildingLayerRef {
    return {
      layerId: layer.meta.layerId,
      path,
      count: layer.features.length,
      cached,
      skippedReason: layer.meta.skippedReason,
    };
  }
}
