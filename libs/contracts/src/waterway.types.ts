import type { BuildingLayerArea } from './building.types.js';
import type { WaterwayClass } from './domain.js';
import type { LineStringGeometry, LonLat } from './geo.types.js';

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
 * Facts about a waterway layer.
 * - `waterwayClasses`: the classes asked for (none on an area too wide for
 *   any class; then nothing was downloaded and `fetchedAt` is null).
 * - `keptCount`: features in the layer.
 * - `droppedShortCount`: pieces shorter than `waterwayLimits.minLengthMm`.
 * - `droppedLimitCount`: pieces left out by the vertex cap.
 */
export interface WaterwayLayerMeta {
  version: 1;
  layerId: string;
  fetchedAt: string | null;
  area: BuildingLayerArea;
  waterwayClasses: WaterwayClass[];
  keptCount: number;
  droppedShortCount: number;
  droppedLimitCount: number;
  attribution: string;
}

/**
 * Printable waterway layer, stored as `waterways/layers/<layerId>.geojson`.
 * model-service adds it to the water region. `meta` is a GeoJSON foreign
 * member.
 */
export interface WaterwayLayer {
  type: 'FeatureCollection';
  features: WaterwayFeature[];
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
