import type { FrameShape, FrameSizeMm, RoadClass } from './domain.js';
import type { Bbox, LonLat, PolygonGeometry } from './geo.types.js';
import type { OsmRoad } from './road.types.js';

/**
 * Where a building height came from: the OSM `height` tag, `building:levels`
 * times the level height, or the default height.
 */
export type BuildingHeightSource = 'height' | 'levels' | 'default';

/**
 * Why a building layer is empty without asking OSM.
 */
export type BuildingSkipReason = 'areaTooLarge';

/**
 * One printable building footprint (GeoJSON Polygon Feature).
 * Outer ring counter-clockwise, holes clockwise, rings closed.
 * `osmId` is `way/<id>` or `relation/<id>`; a relation with several outer
 * rings gives several features with the same id.
 */
export interface BuildingFeature {
  type: 'Feature';
  geometry: PolygonGeometry;
  properties: {
    osmId: string;
    heightM: number;
    heightSource: BuildingHeightSource;
  };
}

/**
 * Area a building layer was built for. Same fields as the project area and frame.
 */
export interface BuildingLayerArea {
  centerLat: number;
  centerLon: number;
  sizeMeters: number;
  shape: FrameShape;
  sizeMm: FrameSizeMm;
}

/**
 * Facts about a building layer.
 * - `keptCount`: features in the layer.
 * - `droppedSmallCount`: footprints too small to print at this scale.
 * - `droppedLimitCount`: printable footprints left out by the count or vertex cap.
 * - `fetchedAt`: when the OSM data was downloaded (null when skipped).
 */
export interface BuildingLayerMeta {
  version: 1;
  layerId: string;
  fetchedAt: string | null;
  area: BuildingLayerArea;
  keptCount: number;
  droppedSmallCount: number;
  droppedLimitCount: number;
  skippedReason: BuildingSkipReason | null;
  attribution: string;
}

/**
 * Printable building layer, stored as `buildings/layers/<layerId>.geojson`.
 * The map draws this file and model-service extrudes the same file.
 * `meta` is a GeoJSON foreign member.
 */
export interface BuildingLayer {
  type: 'FeatureCollection';
  features: BuildingFeature[];
  meta: BuildingLayerMeta;
}

/**
 * TCP payload of `terrainPatterns.buildBuildings`.
 */
export type BuildBuildingsPayload = BuildingLayerArea;

/**
 * TCP result of `terrainPatterns.buildBuildings`. Only the path, never the features.
 */
export interface BuildingLayerRef {
  layerId: string;
  path: string;
  count: number;
  cached: boolean;
  skippedReason: BuildingSkipReason | null;
}

/**
 * One OSM building before clipping and filtering. Rings are closed [lon, lat]
 * rings: outer counter-clockwise first, then holes clockwise.
 */
export interface OsmBuilding {
  osmId: string;
  rings: LonLat[][];
  heightM: number;
  heightSource: BuildingHeightSource;
}

/**
 * Cached result of one Overpass query: `buildings/osm/<queryId>.json` for a
 * buildings query (it also asks for the major roads, so the roads need no
 * second request), `roads/osm/<queryId>.json` for a roads-only query.
 * `minPerimeterM` is null and `buildings` empty for a roads-only query.
 */
export interface StoredOsmData {
  version: 2;
  queryId: string;
  bbox: Bbox;
  minPerimeterM: number | null;
  roadClasses: RoadClass[];
  fetchedAt: string;
  buildings: OsmBuilding[];
  roads: OsmRoad[];
}
