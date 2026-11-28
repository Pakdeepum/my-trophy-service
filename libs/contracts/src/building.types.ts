import type {
  FrameShape,
  FrameSizeMm,
  RoadClass,
  WaterAreaType,
  WaterwayClass,
} from './domain.js';
import type { Bbox, LonLat, PolygonGeometry } from './geo.types.js';
import type { OsmRoad } from './road.types.js';
import type { OsmWaterArea, OsmWaterway } from './waterway.types.js';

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
 * rings: outer counter-clockwise first, then holes clockwise. `tags` keeps
 * only the OSM tags that tell how prominent a building is (name, wikidata,
 * historic, tourism and so on), for the landmarks mode.
 */
export interface OsmBuilding {
  osmId: string;
  rings: LonLat[][];
  heightM: number;
  heightSource: BuildingHeightSource;
  tags: Record<string, string>;
}

/**
 * Cached result of one Overpass query:
 * - `buildings/osm/<queryId>.json`: a buildings query. It also asks for the
 *   roads, the waterways and the water areas, so they need no second
 *   request.
 * - `roads/osm/<queryId>.json`: a roads-only query (it also asks for the
 *   waterways and the water areas). `minPerimeterM` is null and `buildings`
 *   empty.
 * - `waterways/osm/<queryId>.json`: a waterways-only query (waterways and
 *   water areas). `buildings` and `roads` are empty.
 */
export interface StoredOsmData {
  version: 4;
  queryId: string;
  bbox: Bbox;
  minPerimeterM: number | null;
  roadClasses: RoadClass[];
  waterwayClasses: WaterwayClass[];
  waterAreaTypes: WaterAreaType[];
  fetchedAt: string;
  buildings: OsmBuilding[];
  roads: OsmRoad[];
  waterways: OsmWaterway[];
  waterAreas: OsmWaterArea[];
}
