import {
  CreateRpcError,
  StorageService,
  ToLocalMeters,
  waterwayLayerPathPattern,
  type PlanePoint,
} from '@app/common';
import {
  apiErrorCodes,
  waterAreaTypes,
  waterwayClasses,
  waterwayLimits,
  type LonLat,
  type ProjectArea,
  type ProjectFrame,
  type WaterAreaFeature,
  type WaterAreaType,
  type WaterwayClass,
  type WaterwayFeature,
  type WaterwayLayer,
  type WaterwayLayerRef,
} from '@app/contracts';
import type { CrossSection, ManifoldToplevel } from 'manifold-3d';
import { BuildLineFootprint } from '../roads/road-footprint.js';
import { IsLonLat } from '../roads/road-layer-reader.js';

const layerIdPattern = /^[0-9a-f]{32}$/;
const areaTolerance = 1e-9;

/**
 * One waterway piece on the model: its class and its points in mm.
 */
export interface WaterwayMm {
  waterwayClass: WaterwayClass;
  points: PlanePoint[];
}

/**
 * One water area on the model: its type and its rings in mm (outer
 * counter-clockwise, holes clockwise, open rings).
 */
export interface WaterAreaMm {
  waterType: WaterAreaType;
  rings: PlanePoint[][];
}

/**
 * True for a stored waterway feature: a LineString of at least 2 [lon, lat]
 * points and a known class.
 */
export function IsWaterwayFeature(value: unknown): value is WaterwayFeature {
  const feature = value as WaterwayFeature | undefined;
  const classes: readonly unknown[] = waterwayClasses;

  return (
    feature?.type === 'Feature' &&
    feature.geometry?.type === 'LineString' &&
    Array.isArray(feature.geometry.coordinates) &&
    feature.geometry.coordinates.length >= 2 &&
    feature.geometry.coordinates.every(IsLonLat) &&
    classes.includes(feature.properties?.waterwayClass)
  );
}

/**
 * True for a stored water area feature: a Polygon of closed rings of at
 * least 4 [lon, lat] points and a known type.
 */
export function IsWaterAreaFeature(value: unknown): value is WaterAreaFeature {
  const feature = value as WaterAreaFeature | undefined;
  const types: readonly unknown[] = waterAreaTypes;

  return (
    feature?.type === 'Feature' &&
    feature.geometry?.type === 'Polygon' &&
    Array.isArray(feature.geometry.coordinates) &&
    feature.geometry.coordinates.length >= 1 &&
    feature.geometry.coordinates.every(
      (ring) =>
        Array.isArray(ring) &&
        ring.length >= 4 &&
        ring.every(IsLonLat) &&
        ring[0][0] === ring[ring.length - 1][0] &&
        ring[0][1] === ring[ring.length - 1][1],
    ) &&
    types.includes(feature.properties?.waterType)
  );
}

/**
 * True when a waterway layer reference came from `terrain.buildWaterways`.
 */
export function IsWaterwayLayerRef(ref: unknown): ref is WaterwayLayerRef {
  const value = ref as WaterwayLayerRef | undefined;

  return (
    typeof value?.layerId === 'string' &&
    layerIdPattern.test(value.layerId) &&
    typeof value.path === 'string' &&
    waterwayLayerPathPattern.test(value.path) &&
    Number.isInteger(value.count) &&
    value.count >= 0 &&
    value.count <=
      waterwayLimits.maxTotalVertices + waterwayLimits.maxAreaVertices
  );
}

/**
 * Read the waterway layer written by terrain-service. Checks the version,
 * the id, the count, that it was built for this project's area, shape and
 * size, and every feature. Throws INVALID_PAYLOAD for a bad reference and
 * MODEL_FAILED for a bad file.
 */
export async function ReadWaterwayLayer(
  storageService: StorageService,
  ref: WaterwayLayerRef,
  project: { area: ProjectArea; frame: ProjectFrame },
): Promise<WaterwayLayer> {
  if (!IsWaterwayLayerRef(ref)) {
    throw CreateRpcError(
      apiErrorCodes.invalidPayload,
      'Invalid waterway layer reference',
    );
  }

  let layer: WaterwayLayer;

  try {
    layer = JSON.parse(
      (await storageService.ReadFile(ref.path)).toString('utf8'),
    ) as WaterwayLayer;
  } catch {
    throw CreateRpcError(
      apiErrorCodes.modelFailed,
      `Waterway layer ${ref.path} cannot be read`,
    );
  }

  const { area, frame } = project;
  const meta = layer?.meta;
  const valid =
    layer?.type === 'FeatureCollection' &&
    meta?.version === 2 &&
    meta.layerId === ref.layerId &&
    Array.isArray(layer.features) &&
    layer.features.length === ref.count &&
    Math.abs(meta.area.centerLat - area.centerLat) < areaTolerance &&
    Math.abs(meta.area.centerLon - area.centerLon) < areaTolerance &&
    meta.area.sizeMeters === area.sizeMeters &&
    meta.area.shape === frame.shape &&
    meta.area.sizeMm === frame.sizeMm &&
    layer.features.every(
      (feature) => IsWaterwayFeature(feature) || IsWaterAreaFeature(feature),
    );

  if (!valid) {
    throw CreateRpcError(
      apiErrorCodes.modelFailed,
      `Waterway layer ${ref.path} is not valid for this project`,
    );
  }

  return layer;
}

/**
 * Project the waterway (line) features of a layer to model coordinates (mm,
 * centered on the area center, x east, y north), the same frame as the
 * outline and the roads.
 */
export function ProjectWaterwaysMm(
  features: WaterwayLayer['features'],
  area: ProjectArea,
  scaleMmPerMeter: number,
): WaterwayMm[] {
  const origin: LonLat = [area.centerLon, area.centerLat];

  return features.filter(IsWaterwayFeature).map((feature) => ({
    waterwayClass: feature.properties.waterwayClass,
    points: ToLocalMeters(feature.geometry.coordinates, origin).map(
      ([x, y]): PlanePoint => [x * scaleMmPerMeter, y * scaleMmPerMeter],
    ),
  }));
}

/**
 * Project the water area (Polygon) features of a layer to model coordinates
 * (mm), as open rings with the orientation kept.
 */
export function ProjectWaterAreasMm(
  features: WaterwayLayer['features'],
  area: ProjectArea,
  scaleMmPerMeter: number,
): WaterAreaMm[] {
  const origin: LonLat = [area.centerLon, area.centerLat];

  return features.filter(IsWaterAreaFeature).map((feature) => ({
    waterType: feature.properties.waterType,
    rings: feature.geometry.coordinates.map((ring) =>
      ToLocalMeters(ring.slice(0, -1), origin).map(([x, y]): PlanePoint => [
        x * scaleMmPerMeter,
        y * scaleMmPerMeter,
      ]),
    ),
  }));
}

/**
 * 2D region of the water areas (mm), or null when there is none. All rings
 * go into one Positive fill (outer rings counter-clockwise, holes
 * clockwise), so overlapping areas join and holes stay open; then clipped to
 * the outline. Returns a live CrossSection the caller must delete.
 */
export function BuildWaterAreaSection(
  wasm: ManifoldToplevel,
  areas: WaterAreaMm[],
  outlineMm: PlanePoint[],
): CrossSection | null {
  const rings = areas.flatMap((item) => item.rings);

  if (rings.length === 0) {
    return null;
  }

  const filled = wasm.CrossSection.ofPolygons(rings, 'Positive');
  const outline = wasm.CrossSection.ofPolygons([outlineMm]);

  try {
    const clipped = filled.intersect(outline);

    if (clipped.isEmpty()) {
      clipped.delete();

      return null;
    }

    return clipped;
  } finally {
    filled.delete();
    outline.delete();
  }
}

/**
 * 2D footprint of the waterways (mm) at the width of each class
 * (`BuildLineFootprint`), or null when nothing printable is left. It is
 * added to the water region. Returns a live CrossSection the caller must
 * delete.
 */
export function BuildWaterwayFootprint(
  wasm: ManifoldToplevel,
  waterways: WaterwayMm[],
  outlineMm: PlanePoint[],
): CrossSection | null {
  return BuildLineFootprint(
    wasm,
    waterways.map((waterway) => ({
      points: waterway.points,
      widthMm: waterwayLimits.widthMm[waterway.waterwayClass],
    })),
    outlineMm,
    Math.min(...Object.values(waterwayLimits.widthMm)),
  );
}
