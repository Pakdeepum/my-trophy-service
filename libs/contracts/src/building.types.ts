import type {
  BuildingMode,
  FrameShape,
  FrameSizeMm,
  NozzleMm,
  RoadClass,
  WaterAreaType,
  WaterwayClass,
} from './domain.js';
import type { Bbox, LonLat, PolygonGeometry } from './geo.types.js';
import type { LandmarkModelRef } from './landmark-model.types.js';
import type { RouteFileRef } from './project.types.js';
import type { OsmRoad } from './road.types.js';
import type { OsmWaterArea, OsmWaterway } from './waterway.types.js';

/**
 * Where a building height came from: the OSM `height` tag, `building:levels`
 * times the level height, the default height, or an uploaded landmark model
 * (its own proportions).
 */
export type BuildingHeightSource = 'height' | 'levels' | 'default' | 'model';

/**
 * Why a building layer is empty without asking OSM.
 */
export type BuildingSkipReason = 'areaTooLarge';

/**
 * What a building feature is: a placed landmark (landmarks mode), a block
 * of merged buildings and a tower standing on it (city blocks mode), or the
 * footprint of an uploaded landmark model (both modes).
 */
export type BuildingKind = 'landmark' | 'block' | 'tower' | 'model';

/**
 * How a landmark model prints (on a `model` feature): the model id and its
 * STL, the scale (mm per model unit), the rotation (clockwise degrees), the
 * center it is placed on (after any nudge) and its printed height in mm.
 */
export interface LandmarkModelPlacement {
  id: string;
  storedPath: string;
  scale: number;
  rotationDeg: number;
  center: LonLat;
  heightMm: number;
}

/**
 * One printable building footprint (GeoJSON Polygon Feature).
 * Outer ring counter-clockwise, holes clockwise, rings closed.
 * `osmId` is `way/<id>` or `relation/<id>`; a landmark cut into pieces gives
 * several features with the same id. A block or tower takes the id, height
 * and height source of the member that gives its median height. `name` and
 * `wikidata` are set on landmarks when known (their own or inherited from
 * the place around them). A `model` feature is the footprint of a landmark
 * model (its outline seen from above, cut where it gives way); `osmId` is
 * the building it replaces (`model/<id>` for a model placed on a point),
 * `model` tells how it prints, and a cut model gives several features with
 * the same model id.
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
    model?: LandmarkModelPlacement;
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
 * - `nozzleMm`: the nozzle it was built for (its `nozzleProfiles` limits;
 *   model-service builds the solids with the same limits).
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
 * - `modelCount`: landmark models placed (both modes).
 */
export interface BuildingLayerMeta {
  version: 5;
  layerId: string;
  mode: BuildingMode;
  nozzleMm: NozzleMm;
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
  modelCount: number;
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
 * mode, the nozzle (its standing-part limits), and what the buildings must
 * avoid: the route (its file and printed width) in both modes, and the roads
 * while `withRoads` (landmarks only; city blocks are always split by the
 * roads). `landmarkModels` are the uploaded models near the area (those
 * inside the outline print in place of their building).
 */
export interface BuildBuildingsPayload extends BuildingLayerArea {
  mode: BuildingMode;
  nozzleMm: NozzleMm;
  withRoads: boolean;
  route: RouteFileRef;
  routeWidthMm: number;
  landmarkModels: LandmarkModelRef[];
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
