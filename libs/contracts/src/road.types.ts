import type { BuildingLayerArea } from './building.types.js';
import type { MinorRoadStatus, RoadClass } from './domain.js';
import type { LineStringGeometry, LonLat } from './geo.types.js';

/**
 * One OSM road way before clipping and filtering. `osmId` is `way/<id>`.
 */
export interface OsmRoad {
  osmId: string;
  roadClass: RoadClass;
  coordinates: LonLat[];
}

/**
 * One printable road piece inside the frame outline (GeoJSON LineString
 * Feature). A way that leaves and enters the outline gives several pieces
 * with the same id.
 */
export interface RoadFeature {
  type: 'Feature';
  geometry: LineStringGeometry;
  properties: {
    osmId: string;
    roadClass: RoadClass;
  };
}

/**
 * Facts about a road layer.
 * - `roadClasses`: the classes asked for (no minor classes on wide areas,
 *   only the largest above 40 km).
 * - `minorRoads`: whether the minor roads are in the layer.
 * - `minorCoverage`: share of the outline the minor pieces would cover
 *   (0 when they were not asked for).
 * - `keptCount`: features in the layer.
 * - `droppedShortCount`: pieces shorter than `roadLimits.minLengthMm`.
 * - `droppedLimitCount`: pieces left out by the vertex cap.
 */
export interface RoadLayerMeta {
  version: 2;
  layerId: string;
  fetchedAt: string;
  area: BuildingLayerArea;
  roadClasses: RoadClass[];
  minorRoads: MinorRoadStatus;
  minorCoverage: number;
  keptCount: number;
  droppedShortCount: number;
  droppedLimitCount: number;
  attribution: string;
}

/**
 * Printable road layer, stored as `roads/layers/<layerId>.geojson`.
 * model-service builds the road inlay from this file. `meta` is a GeoJSON
 * foreign member.
 */
export interface RoadLayer {
  type: 'FeatureCollection';
  features: RoadFeature[];
  meta: RoadLayerMeta;
}

/**
 * TCP payload of `terrainPatterns.buildRoads`. With `withBuildings` (and an
 * area that gets buildings) the roads come from the buildings query, which
 * the map has usually loaded already.
 */
export type BuildRoadsPayload = BuildingLayerArea & { withBuildings: boolean };

/**
 * TCP result of `terrainPatterns.buildRoads`. Only the path, never the features.
 */
export interface RoadLayerRef {
  layerId: string;
  path: string;
  count: number;
  cached: boolean;
}
