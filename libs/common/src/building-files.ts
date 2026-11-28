import { storageAreas } from './storage.service.js';

/**
 * Stored building layer path: `buildings/layers/<layerId>.geojson`.
 */
export const buildingLayerPathPattern =
  /^buildings\/layers\/[0-9a-f]{32}\.geojson$/;

/**
 * Storage path of a printable building layer.
 */
export function BuildingLayerPath(layerId: string): string {
  return `${storageAreas.buildings}/layers/${layerId}.geojson`;
}

/**
 * Storage path of the cached OSM buildings of one Overpass query.
 */
export function OsmBuildingCachePath(queryId: string): string {
  return `${storageAreas.buildings}/osm/${queryId}.json`;
}

/**
 * Stored nearby buildings path: `buildings/nearby/<fileId>.geojson`.
 */
export const nearbyBuildingsPathPattern =
  /^buildings\/nearby\/[0-9a-f]{32}\.geojson$/;

/**
 * Storage path of the OSM buildings near a point (landmark model picker).
 */
export function NearbyBuildingsPath(fileId: string): string {
  return `${storageAreas.buildings}/nearby/${fileId}.geojson`;
}
