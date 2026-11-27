import {
  CreateRpcError,
  roadLayerPathPattern,
  StorageService,
  ToLocalMeters,
  type PlanePoint,
} from '@app/common';
import {
  apiErrorCodes,
  minorRoadStatuses,
  roadClasses,
  roadLimits,
  type LonLat,
  type ProjectArea,
  type ProjectFrame,
  type RoadClass,
  type RoadFeature,
  type RoadLayer,
  type RoadLayerRef,
} from '@app/contracts';

const layerIdPattern = /^[0-9a-f]{32}$/;
const areaTolerance = 1e-9;

/**
 * One road piece on the model: its class, whether it is a bridge, and its
 * points in mm.
 */
export interface RoadMm {
  roadClass: RoadClass;
  bridge: boolean;
  points: PlanePoint[];
}

/**
 * True for a [lon, lat] pair of finite numbers in range.
 */
export function IsLonLat(value: unknown): value is LonLat {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    typeof value[0] === 'number' &&
    typeof value[1] === 'number' &&
    Number.isFinite(value[0]) &&
    Number.isFinite(value[1]) &&
    Math.abs(value[0]) <= 180 &&
    Math.abs(value[1]) <= 90
  );
}

/**
 * True for a stored road feature: a LineString of at least 2 [lon, lat]
 * points, a known class and a bridge flag.
 */
function IsRoadFeature(value: unknown): value is RoadFeature {
  const feature = value as RoadFeature | undefined;
  const classes: readonly unknown[] = roadClasses;

  return (
    feature?.type === 'Feature' &&
    feature.geometry?.type === 'LineString' &&
    Array.isArray(feature.geometry.coordinates) &&
    feature.geometry.coordinates.length >= 2 &&
    feature.geometry.coordinates.every(IsLonLat) &&
    classes.includes(feature.properties?.roadClass) &&
    typeof feature.properties.bridge === 'boolean'
  );
}

/**
 * True when a road layer reference came from `terrain.buildRoads`.
 */
export function IsRoadLayerRef(ref: unknown): ref is RoadLayerRef {
  const value = ref as RoadLayerRef | undefined;

  return (
    typeof value?.layerId === 'string' &&
    layerIdPattern.test(value.layerId) &&
    typeof value.path === 'string' &&
    roadLayerPathPattern.test(value.path) &&
    Number.isInteger(value.count) &&
    value.count >= 0 &&
    value.count <= roadLimits.maxTotalVertices
  );
}

/**
 * Read the road layer written by terrain-service. Checks the version, the
 * id, the count, the minor-road status, that it was built for this
 * project's area, shape and size, and every feature. Throws INVALID_PAYLOAD
 * for a bad reference and MODEL_FAILED for a bad file.
 */
export async function ReadRoadLayer(
  storageService: StorageService,
  ref: RoadLayerRef,
  project: { area: ProjectArea; frame: ProjectFrame },
): Promise<RoadLayer> {
  if (!IsRoadLayerRef(ref)) {
    throw CreateRpcError(
      apiErrorCodes.invalidPayload,
      'Invalid road layer reference',
    );
  }

  let layer: RoadLayer;

  try {
    layer = JSON.parse(
      (await storageService.ReadFile(ref.path)).toString('utf8'),
    ) as RoadLayer;
  } catch {
    throw CreateRpcError(
      apiErrorCodes.modelFailed,
      `Road layer ${ref.path} cannot be read`,
    );
  }

  const { area, frame } = project;
  const meta = layer?.meta;
  const statuses: readonly unknown[] = minorRoadStatuses;
  const valid =
    layer?.type === 'FeatureCollection' &&
    meta?.version === 3 &&
    meta.layerId === ref.layerId &&
    statuses.includes(meta.minorRoads) &&
    Array.isArray(layer.features) &&
    layer.features.length === ref.count &&
    Math.abs(meta.area.centerLat - area.centerLat) < areaTolerance &&
    Math.abs(meta.area.centerLon - area.centerLon) < areaTolerance &&
    meta.area.sizeMeters === area.sizeMeters &&
    meta.area.shape === frame.shape &&
    meta.area.sizeMm === frame.sizeMm &&
    layer.features.every(IsRoadFeature);

  if (!valid) {
    throw CreateRpcError(
      apiErrorCodes.modelFailed,
      `Road layer ${ref.path} is not valid for this project`,
    );
  }

  return layer;
}

/**
 * Project road pieces to model coordinates (mm, centered on the area center,
 * x east, y north), the same frame as the outline, the grid and the route.
 */
export function ProjectRoadsMm(
  features: RoadFeature[],
  area: ProjectArea,
  scaleMmPerMeter: number,
): RoadMm[] {
  const origin: LonLat = [area.centerLon, area.centerLat];

  return features.map((feature) => ({
    roadClass: feature.properties.roadClass,
    bridge: feature.properties.bridge,
    points: ToLocalMeters(feature.geometry.coordinates, origin).map(
      ([x, y]): PlanePoint => [x * scaleMmPerMeter, y * scaleMmPerMeter],
    ),
  }));
}
