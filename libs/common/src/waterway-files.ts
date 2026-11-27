import { storageAreas } from './storage.service.js';

/**
 * Stored waterway layer path: `waterways/layers/<layerId>.geojson`.
 */
export const waterwayLayerPathPattern =
  /^waterways\/layers\/[0-9a-f]{32}\.geojson$/;

/**
 * Storage path of a printable waterway layer.
 */
export function WaterwayLayerPath(layerId: string): string {
  return `${storageAreas.waterways}/layers/${layerId}.geojson`;
}

/**
 * Storage path of the cached OSM data of one waterways-only Overpass query.
 */
export function OsmWaterwayCachePath(queryId: string): string {
  return `${storageAreas.waterways}/osm/${queryId}.json`;
}
