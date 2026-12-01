import {
  buildingLayerPathPattern,
  CreateRpcError,
  landmarkModelPathPattern,
  StorageService,
  ToLocalMeters,
  type PlanePoint,
} from '@app/common';
import {
  apiErrorCodes,
  buildingHeights,
  buildingLimits,
  landmarkModelLimits,
  nozzleSizesMm,
  type BuildingFeature,
  type BuildingKind,
  type BuildingLayer,
  type BuildingLayerRef,
  type LandmarkModelPlacement,
  type LonLat,
  type NozzleMm,
  type ProjectArea,
  type ProjectBuildingSettings,
  type ProjectFrame,
  type ProjectRoadSettings,
  type ProjectRouteSettings,
} from '@app/contracts';

const layerIdPattern = /^[0-9a-f]{32}$/;
const nozzles: readonly unknown[] = nozzleSizesMm;
const areaTolerance = 1e-9;
const buildingKinds: readonly unknown[] = [
  'landmark',
  'block',
  'tower',
  'model',
] satisfies BuildingKind[];
const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * One building on the model: open rings in mm (outer counter-clockwise first,
 * then holes clockwise), its real height in meters and its kind (blocks get
 * terraced roofs). Landmark models are not buildings here
 * (`ProjectLandmarkModelsMm`).
 */
export interface BuildingMm {
  rings: PlanePoint[][];
  heightM: number;
  kind: Exclude<BuildingKind, 'model'>;
}

/**
 * One landmark model on the model: its id and STL, its rotation, the
 * center it stands on and its footprint pieces (open rings in mm, outer
 * counter-clockwise first, holes clockwise), all in model coordinates.
 */
export interface LandmarkModelMm {
  id: string;
  storedPath: string;
  rotationDeg: number;
  centerMm: PlanePoint;
  pieces: PlanePoint[][][];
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
 * True for the print facts of a landmark model feature: a model id, a
 * stored STL path, a positive scale, a whole rotation 0–359, a center and a
 * height up to `maxHeightMm`.
 */
function IsModelPlacement(value: unknown): value is LandmarkModelPlacement {
  const model = value as Partial<LandmarkModelPlacement> | undefined;

  return (
    typeof model?.id === 'string' &&
    uuidPattern.test(model.id) &&
    typeof model.storedPath === 'string' &&
    landmarkModelPathPattern.test(model.storedPath) &&
    typeof model.scale === 'number' &&
    Number.isFinite(model.scale) &&
    model.scale > 0 &&
    Number.isInteger(model.rotationDeg) &&
    (model.rotationDeg as number) >= 0 &&
    (model.rotationDeg as number) <= 359 &&
    IsLonLat(model.center) &&
    typeof model.heightMm === 'number' &&
    model.heightMm > 0 &&
    model.heightMm <= landmarkModelLimits.maxHeightMm + 1e-6
  );
}

/**
 * True for a stored building feature: a Polygon of closed [lon, lat] rings
 * (at least 4 points each), a positive height and a known `kind`.
 * A building's height is at most `maxHeightM`. A `model` feature carries
 * valid print facts instead: its `heightM` is the printed height on the
 * ground scale, so a wide area gives more than `maxHeightM` (for example
 * 15.8 mm on 11.6 km at 150 mm is 1224 m), and the print uses `heightMm`.
 */
function IsBuildingFeature(value: unknown): value is BuildingFeature {
  const feature = value as BuildingFeature | undefined;
  const heightM = feature?.properties?.heightM;
  const isModel = feature?.properties?.kind === 'model';

  return (
    feature?.type === 'Feature' &&
    feature.geometry?.type === 'Polygon' &&
    Array.isArray(feature.geometry.coordinates) &&
    feature.geometry.coordinates.length > 0 &&
    feature.geometry.coordinates.every(
      (ring) => Array.isArray(ring) && ring.length >= 4 && ring.every(IsLonLat),
    ) &&
    typeof heightM === 'number' &&
    Number.isFinite(heightM) &&
    heightM > 0 &&
    buildingKinds.includes(feature.properties.kind) &&
    (isModel
      ? IsModelPlacement(feature.properties.model)
      : heightM <= buildingHeights.maxHeightM)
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
    value.count <= buildingLimits.maxBuildings + landmarkModelLimits.maxPerLayer
  );
}

/**
 * The features of a building layer and the nozzle it was built for (the
 * solids use the same `nozzleProfiles` limits).
 */
export interface BuildingLayerContent {
  features: BuildingFeature[];
  nozzleMm: NozzleMm;
}

/**
 * Read the building layer written by terrain-service. Checks the version (5),
 * the id, the count, that it was built for this project's area, shape, size,
 * building mode and route width (both modes avoid the route; landmarks also
 * the roads while on, so their roads toggle must match), a known nozzle, and
 * every feature. A layer skipped for its size has no route width. Throws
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
): Promise<BuildingLayerContent> {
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
  const routeMatch =
    meta?.skippedReason !== null || meta.routeWidthMm === project.route.widthMm;
  const landmarksMatch =
    meta?.mode !== 'landmarks' ||
    meta.skippedReason !== null ||
    meta.withRoads === project.roads.enabled;
  const valid =
    layer?.type === 'FeatureCollection' &&
    meta?.version === 5 &&
    meta.mode === project.buildings.mode &&
    nozzles.includes(meta.nozzleMm) &&
    routeMatch &&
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

  return { features: layer.features, nozzleMm: meta.nozzleMm };
}

/**
 * Closed [lon, lat] rings to open rings in model coordinates (mm).
 */
function RingsMm(
  rings: LonLat[][],
  origin: LonLat,
  scaleMmPerMeter: number,
): PlanePoint[][] {
  return rings.map((ring) =>
    ToLocalMeters(ring.slice(0, -1), origin).map(([x, y]): PlanePoint => [
      x * scaleMmPerMeter,
      y * scaleMmPerMeter,
    ]),
  );
}

/**
 * Project building footprints to model coordinates (mm, centered on the area
 * center, x east, y north), the same frame as the outline, the grid and the
 * route. Rings come back open (the closing point is dropped). Landmark
 * model features are left out (`ProjectLandmarkModelsMm`).
 */
export function ProjectBuildingsMm(
  features: BuildingFeature[],
  area: ProjectArea,
  scaleMmPerMeter: number,
): BuildingMm[] {
  const origin: LonLat = [area.centerLon, area.centerLat];
  const buildings: BuildingMm[] = [];

  for (const feature of features) {
    const { kind } = feature.properties;

    if (kind !== 'model') {
      buildings.push({
        heightM: feature.properties.heightM,
        kind,
        rings: RingsMm(feature.geometry.coordinates, origin, scaleMmPerMeter),
      });
    }
  }

  return buildings;
}

/**
 * The landmark models of a layer in model coordinates: one per model id,
 * with the footprint pieces of all its features (a cut model has several).
 */
export function ProjectLandmarkModelsMm(
  features: BuildingFeature[],
  area: ProjectArea,
  scaleMmPerMeter: number,
): LandmarkModelMm[] {
  const origin: LonLat = [area.centerLon, area.centerLat];
  const byId = new Map<string, LandmarkModelMm>();

  for (const feature of features) {
    const model = feature.properties.model;

    if (feature.properties.kind !== 'model' || !model) {
      continue;
    }

    const rings = RingsMm(
      feature.geometry.coordinates,
      origin,
      scaleMmPerMeter,
    );
    const known = byId.get(model.id);

    if (known) {
      known.pieces.push(rings);
      continue;
    }

    const [cx, cy] = ToLocalMeters([model.center], origin)[0];

    byId.set(model.id, {
      id: model.id,
      storedPath: model.storedPath,
      rotationDeg: model.rotationDeg,
      centerMm: [cx * scaleMmPerMeter, cy * scaleMmPerMeter],
      pieces: [rings],
    });
  }

  return [...byId.values()];
}
