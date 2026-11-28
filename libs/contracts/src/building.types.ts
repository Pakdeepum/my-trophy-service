import type {
  BuildingMode,
  FrameShape,
  FrameSizeMm,
  RoadClass,
  WaterAreaType,
  WaterwayClass,
} from './domain.js';
import type { Bbox, LonLat, PolygonGeometry } from './geo.types.js';
import type { RouteFileRef } from './project.types.js';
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
 * What a building feature is: a placed landmark (landmarks mode), or a
 * block of merged buildings and a tower standing on it (city blocks mode).
 */
export type BuildingKind = 'landmark' | 'block' | 'tower';

/**
 * One printable building footprint (GeoJSON Polygon Feature).
 * Outer ring counter-clockwise, holes clockwise, rings closed.
 * `osmId` is `way/<id>` or `relation/<id>`; a landmark cut into pieces gives
 * several features with the same id. A block or tower takes the id, height
 * and height source of the member that gives its median height. `name` and
 * `wikidata` are set on landmarks when known (their own or inherited from
 * the place around them).
 */
export interface BuildingFeature {
  type: 'Feature';
  geometry: PolygonGeometry;
  properties: {
    osmId: string;
    heightM: number;
    heightSource: BuildingHeightSource;
    kind: BuildingKind;
    name?: string;
    wikidata?: string;
  };
}

/**
 * Where the fame of the landmarks came from: Wikidata sitelink counts for
 * every asked id, or the tags only for some of them (Wikidata could not be
 * reached and nothing was cached).
 */
export type LandmarkFameSource = 'wikidata' | 'tagsOnly';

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
 * - `mode`: the building mode it was built for.
 * - `keptCount`: features in the layer.
 * - `droppedSmallCount`: city-block pieces below the floor (landmarks
 *   enlarge small buildings instead).
 * - `droppedLimitCount`: features left out by the count or vertex cap, or
 *   landmark candidates that found no place.
 * - `fetchedAt`: when the OSM data was downloaded (null when skipped).
 * - `routeWidthMm`: the route width the features avoided (null when skipped).
 * - Landmarks only (null in city blocks mode): `withRoads` the landmarks
 *   avoided, `fame`, and `landmarkCount` (placed buildings; a cut landmark
 *   can give several features).
 * - City blocks only (null in landmarks mode): `blockCount` and
 *   `towerCount`.
 */
export interface BuildingLayerMeta {
  version: 3;
  layerId: string;
  mode: BuildingMode;
  fetchedAt: string | null;
  area: BuildingLayerArea;
  keptCount: number;
  droppedSmallCount: number;
  droppedLimitCount: number;
  skippedReason: BuildingSkipReason | null;
  routeWidthMm: number | null;
  withRoads: boolean | null;
  fame: LandmarkFameSource | null;
  landmarkCount: number | null;
  blockCount: number | null;
  towerCount: number | null;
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
 * TCP payload of `terrainPatterns.buildBuildings`: the area, the building
 * mode, and what the buildings must avoid: the route (its file and printed
 * width) in both modes, and the roads while `withRoads` (landmarks only;
 * city blocks are always split by the roads).
 */
export interface BuildBuildingsPayload extends BuildingLayerArea {
  mode: BuildingMode;
  withRoads: boolean;
  route: RouteFileRef;
  routeWidthMm: number;
}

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
 * A named place around buildings that can make one of them a landmark: a
 * node with a `wikidata` tag, or an area (a temple's grounds, a museum
 * site) with `wikidata`, or with a `name` and a place-of-worship, historic
 * or tourism tag. `tags` keeps only name, wikidata, amenity, historic and
 * tourism. Areas have closed rings like buildings; nodes have a point.
 */
export interface OsmFamePlace {
  osmId: string;
  kind: 'node' | 'area';
  point: LonLat | null;
  rings: LonLat[][] | null;
  tags: Record<string, string>;
}

/**
 * Cached result of one Overpass query:
 * - `buildings/osm/<queryId>.json`: a buildings query. It also asks for the
 *   roads, the waterways, the water areas and the fame places, so they need
 *   no second request.
 * - `roads/osm/<queryId>.json`: a roads-only query (it also asks for the
 *   waterways and the water areas). `minPerimeterM` is null, `buildings`
 *   and `famePlaces` empty.
 * - `waterways/osm/<queryId>.json`: a waterways-only query (waterways and
 *   water areas). `buildings`, `roads` and `famePlaces` are empty.
 */
export interface StoredOsmData {
  version: 5;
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
  famePlaces: OsmFamePlace[];
}
