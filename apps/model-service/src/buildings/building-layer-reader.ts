import {
  buildingLayerPathPattern,
  CreateRpcError,
  StorageService,
  ToLocalMeters,
  type PlanePoint,
} from '@app/common';
import {
  apiErrorCodes,
  buildingHeights,
  buildingLimits,
  type BuildingFeature,
  type BuildingLayer,
  type BuildingLayerRef,
  type LonLat,
  type ProjectArea,
  type ProjectBuildingSettings,
  type ProjectFrame,
  type ProjectRoadSettings,
  type ProjectRouteSettings,
} from '@app/contracts';

const layerIdPattern = /^[0-9a-f]{32}$/;
const areaTolerance = 1e-9;

/**
 * One building on the model: open rings in mm (outer counter-clockwise first,
 * then holes clockwise) and its real height in meters.
 */
export interface BuildingMm {
  rings: PlanePoint[][];
  heightM: number;
}

/**
 * True for a [lon, lat] pair of finite numbers in range.
 */
function IsLonLat(value: unknown): value is LonLat {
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
 * True for a stored building feature: a Polygon of closed [lon, lat] rings
 * (at least 4 points each), a height in (0, maxHeightM] and a known `kind`.
 */
function IsBuildingFeature(value: unknown): value is BuildingFeature {
  const feature = value as BuildingFeature | undefined;
  const heightM = feature?.properties?.heightM;

  return (
    feature?.type === 'Feature' &&
    feature.geometry?.type === 'Polygon' &&
    Array.isArray(feature.geometry.coordinates) &&
    feature.geometry.coordinates.length > 0 &&
    feature.geometry.coordinates.every(
      (ring) => Array.isArray(ring) && ring.length >= 4 && ring.every(IsLonLat),
    ) &&
    typeof heightM === 'number' &&
    heightM > 0 &&
    heightM <= buildingHeights.maxHeightM &&
    (feature.properties.kind === 'landmark' ||
      feature.properties.kind === 'building')
  );
}

/**
 * True when a building layer reference came from `terrain.buildBuildings`.
 */
export function IsBuildingLayerRef(ref: unknown): ref is BuildingLayerRef {
  const value = ref as BuildingLayerRef | undefined;

  return (
    typeof value?.layerId === 'string' &&
    layerIdPattern.test(value.layerId) &&
    typeof value.path === 'string' &&
    buildingLayerPathPattern.test(value.path) &&
    Number.isInteger(value.count) &&
    value.count >= 0 &&
    value.count <= buildingLimits.maxBuildings
  );
}

/**
 * Read the building layer written by terrain-service. Checks the version (2),
 * the id, the count, that it was built for this project's area, shape, size
 * and building mode (in landmarks mode also its route width and roads
 * toggle, which the landmarks avoided), and every feature. Throws
 * INVALID_PAYLOAD for a bad reference and MODEL_FAILED for a bad file.
 */
export async function ReadBuildingLayer(
  storageService: StorageService,
  ref: BuildingLayerRef,
  project: {
    area: ProjectArea;
    frame: ProjectFrame;
    buildings: ProjectBuildingSettings;
    route: ProjectRouteSettings;
    roads: ProjectRoadSettings;
  },
): Promise<BuildingFeature[]> {
  if (!IsBuildingLayerRef(ref)) {
    throw CreateRpcError(
      apiErrorCodes.invalidPayload,
      'Invalid building layer reference',
    );
  }

  let layer: BuildingLayer;

  try {
    layer = JSON.parse(
      (await storageService.ReadFile(ref.path)).toString('utf8'),
    ) as BuildingLayer;
  } catch {
    throw CreateRpcError(
      apiErrorCodes.modelFailed,
      `Building layer ${ref.path} cannot be read`,
    );
  }

  const { area, frame } = project;
  const meta = layer?.meta;
  const landmarksMatch =
    meta?.mode !== 'landmarks' ||
    (meta.routeWidthMm === project.route.widthMm &&
      meta.withRoads === project.roads.enabled);
  const valid =
    layer?.type === 'FeatureCollection' &&
    meta?.version === 2 &&
    meta.mode === project.buildings.mode &&
    landmarksMatch &&
    meta.layerId === ref.layerId &&
    Array.isArray(layer.features) &&
    layer.features.length === ref.count &&
    Math.abs(meta.area.centerLat - area.centerLat) < areaTolerance &&
    Math.abs(meta.area.centerLon - area.centerLon) < areaTolerance &&
    meta.area.sizeMeters === area.sizeMeters &&
    meta.area.shape === frame.shape &&
    meta.area.sizeMm === frame.sizeMm &&
    layer.features.every(IsBuildingFeature);

  if (!valid) {
    throw CreateRpcError(
      apiErrorCodes.modelFailed,
      `Building layer ${ref.path} is not valid for this project`,
    );
  }

  return layer.features;
}

/**
 * Project building footprints to model coordinates (mm, centered on the area
 * center, x east, y north), the same frame as the outline, the grid and the
 * route. Rings come back open (the closing point is dropped).
 */
export function ProjectBuildingsMm(
  features: BuildingFeature[],
  area: ProjectArea,
  scaleMmPerMeter: number,
): BuildingMm[] {
  const origin: LonLat = [area.centerLon, area.centerLat];

  return features.map((feature) => ({
    heightM: feature.properties.heightM,
    rings: feature.geometry.coordinates.map((ring) =>
      ToLocalMeters(ring.slice(0, -1), origin).map(
        ([x, y]): PlanePoint => [x * scaleMmPerMeter, y * scaleMmPerMeter],
      ),
    ),
  }));
}
