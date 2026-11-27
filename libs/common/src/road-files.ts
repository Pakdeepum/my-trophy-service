import { storageAreas } from './storage.service.js';

/**
 * Stored road layer path: `roads/layers/<layerId>.geojson`.
 */
export const roadLayerPathPattern = /^roads\/layers\/[0-9a-f]{32}\.geojson$/;

/**
 * Storage path of a printable road layer.
 */
export function RoadLayerPath(layerId: string): string {
  return `${storageAreas.roads}/layers/${layerId}.geojson`;
}

/**
 * Storage path of the cached OSM data of one roads-only Overpass query.
 */
export function OsmRoadCachePath(queryId: string): string {
  return `${storageAreas.roads}/osm/${queryId}.json`;
}
