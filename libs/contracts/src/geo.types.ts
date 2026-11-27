import type { FrameShape, FrameSizeMm } from './domain.js';

/**
 * GeoJSON position: [longitude, latitude].
 */
export type LonLat = [number, number];

/**
 * GeoJSON bounding box: [minLon, minLat, maxLon, maxLat].
 */
export type Bbox = [number, number, number, number];

/**
 * GeoJSON LineString geometry.
 */
export interface LineStringGeometry {
  type: 'LineString';
  coordinates: LonLat[];
}

/**
 * GeoJSON Polygon geometry (rings closed, outer ring counter-clockwise).
 */
export interface PolygonGeometry {
  type: 'Polygon';
  coordinates: LonLat[][];
}

/**
 * Frame cut outline on the map. Built from the same vertices as the mesh outline.
 */
export interface FrameOutlineFeature {
  type: 'Feature';
  bbox: Bbox;
  geometry: PolygonGeometry;
  properties: {
    shape: FrameShape;
    sizeMm: FrameSizeMm;
    widthMeters: number;
    heightMeters: number;
  };
}

/**
 * Route of a project as a GeoJSON Feature, returned by `GET /api/projects/:id/route`.
 */
export interface RouteFeature {
  type: 'Feature';
  bbox: Bbox;
  geometry: LineStringGeometry;
  properties: {
    projectId: string;
    distanceMeters: number;
    pointCount: number;
  };
}
