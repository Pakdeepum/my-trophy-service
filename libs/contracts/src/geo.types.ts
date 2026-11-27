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
