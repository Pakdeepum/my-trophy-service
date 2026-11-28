import type { BuildingLayerArea } from './building.types.js';
import type { WaterAreaType, WaterwayClass } from './domain.js';
import type {
  LineStringGeometry,
  LonLat,
  PolygonGeometry,
} from './geo.types.js';

/**
 * One OSM waterway way before clipping and filtering. `osmId` is `way/<id>`.
 * Waterways in a tunnel or culvert are left out.
 */
export interface OsmWaterway {
  osmId: string;
  waterwayClass: WaterwayClass;
  coordinates: LonLat[];
}

/**
 * One OSM water area before clipping and filtering (`natural=water`). Rings
 * are closed [lon, lat] rings: outer counter-clockwise first, then holes
 * clockwise. `osmId` is `way/<id>` or `relation/<id>`; a relation with
 * several outer rings gives several areas with the same id.
 */
export interface OsmWaterArea {
  osmId: string;
  waterType: WaterAreaType;
  rings: LonLat[][];
}

/**
 * One printable waterway piece inside the frame outline (GeoJSON LineString
 * Feature). A way that leaves and enters the outline gives several pieces
 * with the same id.
 */
export interface WaterwayFeature {
  type: 'Feature';
  geometry: LineStringGeometry;
  properties: {
    osmId: string;
    waterwayClass: WaterwayClass;
  };
}

/**
 * One printable water area inside the frame outline (GeoJSON Polygon
 * Feature). Outer ring counter-clockwise, holes clockwise, rings closed.
 */
export interface WaterAreaFeature {
  type: 'Feature';
  geometry: PolygonGeometry;
  properties: {
    osmId: string;
    waterType: WaterAreaType;
  };
}

/**
 * Facts about a waterway layer.
 * - `waterwayClasses` / `waterAreaTypes`: what was asked for (none on an
 *   area too wide; then nothing was downloaded and `fetchedAt` is null).
 * - `keptCount`: features in the layer (lines and areas).
 * - `areaCount`: the water area features among them.
 * - `droppedShortCount`: line pieces shorter than `waterwayLimits.minLengthMm`.
 * - `droppedSmallCount`: areas smaller than `waterwayLimits.minAreaMm2`.
 * - `droppedLimitCount`: lines and areas left out by the vertex caps.
 */
export interface WaterwayLayerMeta {
  version: 2;
  layerId: string;
  fetchedAt: string | null;
  area: BuildingLayerArea;
  waterwayClasses: WaterwayClass[];
  waterAreaTypes: WaterAreaType[];
  keptCount: number;
  areaCount: number;
  droppedShortCount: number;
  droppedSmallCount: number;
  droppedLimitCount: number;
  attribution: string;
}

/**
 * Printable waterway layer, stored as `waterways/layers/<layerId>.geojson`:
 * LineString features (rivers, canals, named streams) and Polygon features
 * (water areas). model-service adds them to the water region. `meta` is a
 * GeoJSON foreign member.
 */
export interface WaterwayLayer {
  type: 'FeatureCollection';
  features: Array<WaterwayFeature | WaterAreaFeature>;
  meta: WaterwayLayerMeta;
}

/**
 * TCP payload of `terrainPatterns.buildWaterways`. The waterways come from
 * the Overpass query the area already makes: the buildings query (buildings
 * on), else the roads-only query (roads on), else a waterways-only query.
 */
export type BuildWaterwaysPayload = BuildingLayerArea & {
  withBuildings: boolean;
  withRoads: boolean;
};

/**
 * TCP result of `terrainPatterns.buildWaterways`. Only the path, never the
 * features.
 */
export interface WaterwayLayerRef {
  layerId: string;
  path: string;
  count: number;
  cached: boolean;
}
