import { Injectable, Logger } from '@nestjs/common';
import {
  BuildingLayerPath,
  CreateRpcError,
  IsRouteFileRef,
  landmarkModelPathPattern,
  ManifoldService,
  ObjectStorageService,
  ProjectRouteMm,
  ReadStoredRoute,
  StorageService,
} from '@app/common';
import {
  apiErrorCodes,
  buildingLimits,
  buildingModes,
  frameShapes,
  frameSizesMm,
  nozzleSizesMm,
  projectSettingLimits,
  type BuildBuildingsPayload,
  type BuildingLayer,
  type BuildingLayerArea,
  type BuildingLayerRef,
  type BuildingMode,
  type LandmarkModelRef,
  type NozzleMm,
  type RouteFileRef,
  type StoredOsmData,
} from '@app/contracts';
import {
  BuildBuildingLayer,
  buildingLayerVersion,
  ComputeBuildingLayerId,
  PrepareLandmarkCandidates,
  type BuildingLayerInput,
  type CityBlockLayerKey,
  type LandmarkLayerKey,
} from './building-layer.js';
import {
  ModelsInOutline,
  WithoutReplacedBuildings,
  type LandmarkModelInput,
} from './landmark-models.js';
import { WikidataIdsToAsk } from './landmark-score.js';
import {
  OverpassClientService,
  OverpassUnavailableError,
} from './overpass-client.service.js';
import { BuildOverpassQuery } from './overpass-query.js';
import { WikidataClientService } from './wikidata-client.service.js';

const maxSizeMeters = 200_000;
const maxLandmarkModelRefs = 1000;
const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const osmIdPattern = /^(way|relation)\/[1-9][0-9]{0,15}$/;
const qidPattern = /^Q[1-9][0-9]{0,11}$/;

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
 * A validated buildings request: the area, the mode, the nozzle, what the
 * buildings avoid (the route file and width; the roads toggle for
 * landmarks) and the landmark models near the area.
 */
export interface BuildingsRequest {
  area: BuildingLayerArea;
  mode: BuildingMode;
  nozzleMm: NozzleMm;
  withRoads: boolean;
  route: RouteFileRef;
  routeWidthMm: number;
  landmarkModels: LandmarkModelRef[];
}

/**
 * A clean copy of a landmark model ref, or null when a field is invalid.
 */
function ToLandmarkModelRef(value: unknown): LandmarkModelRef | null {
  const ref = value as Partial<Record<keyof LandmarkModelRef, unknown>>;
  const point = ref?.point;
  const valid =
    typeof ref === 'object' &&
    ref !== null &&
    typeof ref.id === 'string' &&
    uuidPattern.test(ref.id) &&
    (ref.osmId === null ||
      (typeof ref.osmId === 'string' && osmIdPattern.test(ref.osmId))) &&
    (ref.wikidata === null ||
      (typeof ref.wikidata === 'string' && qidPattern.test(ref.wikidata))) &&
    Array.isArray(point) &&
    point.length === 2 &&
    InRange(point[0], -180, 180) &&
    InRange(point[1], -85, 85) &&
    InRange(ref.rotationDeg, 0, 359) &&
    Number.isInteger(ref.rotationDeg) &&
    typeof ref.storedPath === 'string' &&
    landmarkModelPathPattern.test(ref.storedPath) &&
    typeof ref.createdAt === 'string';

  if (!valid) {
    return null;
  }

  return {
    id: ref.id as string,
    osmId: ref.osmId as string | null,
    wikidata: ref.wikidata as string | null,
    point: [point[0] as number, point[1] as number],
    rotationDeg: ref.rotationDeg as number,
    storedPath: ref.storedPath as string,
    createdAt: ref.createdAt as string,
  };
}

/**
 * Validate the area fields of a layer payload (buildings, roads, waterways)
 * and keep only them. Throws INVALID_PAYLOAD.
 */
export function ValidateLayerArea(
  payload: BuildingLayerArea,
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
    throw CreateRpcError(apiErrorCodes.invalidPayload, 'Invalid layer area');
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
 * Validate the TCP payload and keep only the known fields. Throws INVALID_PAYLOAD.
 */
export function ValidateBuildingsPayload(
  payload: BuildBuildingsPayload,
): BuildingsRequest {
  const area = ValidateLayerArea(payload);
  const modes: readonly unknown[] = buildingModes;
  const nozzles: readonly unknown[] = nozzleSizesMm;
  const valid =
    modes.includes(payload.mode) &&
    nozzles.includes(payload.nozzleMm) &&
    typeof payload.withRoads === 'boolean' &&
    IsRouteFileRef(payload.route) &&
    InRange(
      payload.routeWidthMm,
      projectSettingLimits.minRouteWidthMm,
      projectSettingLimits.maxRouteWidthMm,
    );

  const models = Array.isArray(payload.landmarkModels)
    ? payload.landmarkModels.map(ToLandmarkModelRef)
    : [null];

  if (
    !valid ||
    models.length > maxLandmarkModelRefs ||
    models.some((ref) => ref === null)
  ) {
    throw CreateRpcError(
      apiErrorCodes.invalidPayload,
      'Invalid buildings payload',
    );
  }

  return {
    area,
    mode: payload.mode,
    nozzleMm: payload.nozzleMm,
    withRoads: payload.withRoads,
    route: { path: payload.route.path, pointCount: payload.route.pointCount },
    routeWidthMm: payload.routeWidthMm,
    landmarkModels: models as LandmarkModelRef[],
  };
}

/**
 * A layer to build, without its id yet (and without the STL bytes of its
 * landmark models, read only when it is built), and the mode inputs of its
 * id.
 */
type LayerRequest = Omit<BuildingLayerInput, 'layerId' | 'landmarkModels'> & {
  modeKey: LandmarkLayerKey | CityBlockLayerKey | null;
  landmarkModels: LandmarkModelRef[];
};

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
    private readonly wikidataClientService: WikidataClientService,
    private readonly manifoldService: ManifoldService,
    private readonly objectStorage: ObjectStorageService,
  ) {}

  /**
   * Build (or reuse) the building layer of an area in the requested mode,
   * sized for the requested nozzle.
   * Areas wider than `maxAreaMeters` get an empty layer without asking OSM.
   * Throws BUILDINGS_UNAVAILABLE when Overpass gives no answer and nothing is
   * cached. Both modes read the route file, which they avoid. In landmarks
   * mode the Wikidata counts are read first (a failure falls back to the
   * tags, `fame: 'tagsOnly'`), so they are part of the id.
   */
  async BuildBuildings(
    payload: BuildBuildingsPayload,
  ): Promise<BuildingLayerRef> {
    const request = ValidateBuildingsPayload(payload);
    const { area, mode, nozzleMm } = request;

    if (area.sizeMeters > buildingLimits.maxAreaMeters) {
      return this.EnsureLayer({
        area,
        mode,
        nozzleMm,
        osm: null,
        skippedReason: 'areaTooLarge',
        landmarks: null,
        cityBlocks: null,
        modeKey: null,
        landmarkModels: [],
      });
    }

    let fetched: StoredOsmData;

    try {
      fetched = await this.overpassClientService.GetOsm(
        BuildOverpassQuery(area),
      );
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

    // The buildings the landmark models replace are left out of both modes
    const landmarkModels = ModelsInOutline(request.landmarkModels, area);
    const osm = WithoutReplacedBuildings(fetched, landmarkModels);
    const coordinates = await ReadStoredRoute(
      this.objectStorage,
      request.route,
    );
    const routeMm = ProjectRouteMm(
      coordinates,
      area,
      area.sizeMm / area.sizeMeters,
    );

    if (mode === 'cityBlocks') {
      return this.EnsureLayer({
        area,
        mode,
        nozzleMm,
        osm,
        skippedReason: null,
        landmarks: null,
        cityBlocks: {
          wasm: this.manifoldService.GetToplevel(),
          routeMm,
          routeWidthMm: request.routeWidthMm,
        },
        modeKey: {
          routePath: request.route.path,
          routePointCount: request.route.pointCount,
          routeWidthMm: request.routeWidthMm,
        },
        landmarkModels,
      });
    }

    const candidates = PrepareLandmarkCandidates(area, osm);
    const ids = WikidataIdsToAsk(candidates);
    const fame =
      ids.length > 0
        ? await this.wikidataClientService.GetSitelinks(ids)
        : { counts: new Map<string, number>(), complete: true };
    const fameSource = fame.complete ? 'wikidata' : 'tagsOnly';

    return this.EnsureLayer({
      area,
      mode,
      nozzleMm,
      osm,
      skippedReason: null,
      landmarks: {
        wasm: this.manifoldService.GetToplevel(),
        routeMm,
        routeWidthMm: request.routeWidthMm,
        withRoads: request.withRoads,
        candidates,
        sitelinks: fame.counts,
        fame: fameSource,
      },
      cityBlocks: null,
      modeKey: {
        routePath: request.route.path,
        routePointCount: request.route.pointCount,
        routeWidthMm: request.routeWidthMm,
        withRoads: request.withRoads,
        fame: fameSource,
        sitelinks: [...fame.counts].sort((a, b) => a[0].localeCompare(b[0])),
      },
      landmarkModels,
    });
  }

  /**
   * Reuse the stored layer for these inputs, or build and store it.
   * Parallel calls for the same layer share one build.
   */
  private EnsureLayer(layer: LayerRequest): Promise<BuildingLayerRef> {
    const layerId = ComputeBuildingLayerId(
      layer.area,
      layer.mode,
      layer.nozzleMm,
      layer.osm,
      layer.skippedReason,
      layer.modeKey,
      layer.landmarkModels,
    );
    const existing = this.inFlight.get(layerId);

    if (existing) {
      return existing;
    }

    const task = this.LoadOrBuild(layerId, layer).finally(() => {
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
    request: LayerRequest,
  ): Promise<BuildingLayerRef> {
    const path = BuildingLayerPath(layerId);
    const stored = await this.ReadLayer(path, layerId);

    if (stored) {
      return this.ToRef(stored, path, true);
    }

    const startedAt = Date.now();
    const layer = BuildBuildingLayer({
      layerId,
      area: request.area,
      mode: request.mode,
      nozzleMm: request.nozzleMm,
      osm: request.osm,
      skippedReason: request.skippedReason,
      landmarks: request.landmarks,
      cityBlocks: request.cityBlocks,
      landmarkModels: await this.ReadLandmarkModels(request.landmarkModels),
    });
    const landmarks =
      layer.meta.landmarkCount === null
        ? `, ${layer.meta.blockCount} blocks, ${layer.meta.towerCount} towers`
        : `, ${layer.meta.landmarkCount} landmarks (fame ${layer.meta.fame})`;

    await this.storageService.WriteFile(path, JSON.stringify(layer));
    this.logger.log(
      `Buildings ${layerId} (${layer.meta.mode}, nozzle ${layer.meta.nozzleMm} mm): kept ${layer.meta.keptCount}${landmarks}, ${layer.meta.modelCount} models, small ${layer.meta.droppedSmallCount}, over limit ${layer.meta.droppedLimitCount} in ${Date.now() - startedAt} ms`,
    );

    return this.ToRef(layer, path, false);
  }

  /**
   * The STL bytes of the landmark models, from R2. A missing file (the model
   * was deleted meanwhile) is skipped with a warning.
   */
  private async ReadLandmarkModels(
    refs: readonly LandmarkModelRef[],
  ): Promise<LandmarkModelInput[]> {
    const inputs: LandmarkModelInput[] = [];

    for (const ref of refs) {
      const bytes = await this.objectStorage.GetObjectOrNull(ref.storedPath);

      if (!bytes) {
        this.logger.warn(`Landmark model file ${ref.storedPath} is missing`);
        continue;
      }

      inputs.push({ ref, bytes });
    }

    return inputs;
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
