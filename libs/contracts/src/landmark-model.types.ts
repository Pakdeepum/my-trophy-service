import type { Bbox, LonLat, PolygonGeometry } from './geo.types.js';

/**
 * Upload rules of landmark models (STL), shared by the gateway and the
 * frontend. The model is scaled to a fixed size on the print, so its units
 * do not matter. Z is up.
 */
export const landmarkModelUpload = {
  fieldName: 'stl',
  extension: '.stl',
  maxBytes: 30 * 1024 * 1024,
  maxTriangles: 500_000,
  maxNameLength: 120,
} as const;

/**
 * Why an uploaded STL was rejected (sent as `details.reason` with
 * `INVALID_FILE`):
 * - `notStl`: neither a binary nor an ASCII STL
 * - `empty`: no triangles, or no volume
 * - `notManifold`: not watertight, or crossing itself (no repair is tried;
 *   shells that overlap or face inward are fine, they are joined)
 * - `tooManyTriangles`: over `landmarkModelUpload.maxTriangles`
 * - `floatingParts`: after the shells are joined, a piece does not reach
 *   the model's bottom, so it would float on the print
 */
export const landmarkModelRejectReasons = [
  'notStl',
  'empty',
  'notManifold',
  'tooManyTriangles',
  'floatingParts',
] as const;

export type LandmarkModelRejectReason =
  (typeof landmarkModelRejectReasons)[number];

/**
 * Stored STL of a landmark model: `landmark-models/<uuid>.stl`. `sizeUnits`
 * is the size of its bounding box (x, y, z) in the file's own units.
 */
export interface LandmarkModelFile {
  storedPath: string;
  originalName: string;
  bytes: number;
  triangleCount: number;
  sizeUnits: [number, number, number];
}

/**
 * The editable fields of a landmark model:
 * - `name`: shown in the list
 * - `wikidata`: QID of the place, optional
 * - `osmId`: the OSM building the model replaces (`way/<id>` or
 *   `relation/<id>`), or null for a model placed on a point picked on the
 *   map (a monument that is not in the building data)
 * - `point`: the center of that building when it was picked, or the picked
 *   point, [lon, lat]; the model is centered on it, and a building whose
 *   outline holds it is replaced (also when the osmId is null or changed)
 * - `rotationDeg`: whole degrees 0–359, clockwise seen from above; at 0 the
 *   model's +Y axis faces north
 */
export interface LandmarkModelFields {
  name: string;
  wikidata: string | null;
  osmId: string | null;
  point: LonLat;
  rotationDeg: number;
}

/**
 * A user-uploaded 3D model that prints in place of one OSM building
 * (`db/landmark-models.json`).
 */
export interface LandmarkModelRecord extends LandmarkModelFields {
  id: string;
  file: LandmarkModelFile;
  createdAt: string;
  updatedAt: string;
}

/**
 * What a building layer and the config hash need of a landmark model: the
 * fields that change the print (not the name). `createdAt` orders the
 * models when two collide (the older one stays put).
 */
export interface LandmarkModelRef {
  id: string;
  osmId: string | null;
  wikidata: string | null;
  point: LonLat;
  rotationDeg: number;
  storedPath: string;
  createdAt: string;
}

/**
 * TCP payload of `landmarkModelPatterns.create`. The gateway has saved and
 * checked the file.
 */
export interface CreateLandmarkModelPayload extends LandmarkModelFields {
  file: LandmarkModelFile;
}

/**
 * TCP payload of `landmarkModelPatterns.update`: changed fields, and a new
 * file (saved and checked by the gateway) when the STL is replaced.
 * project-service removes the old file after the record is saved.
 */
export interface UpdateLandmarkModelPayload {
  id: string;
  changes: Partial<LandmarkModelFields>;
  file?: LandmarkModelFile;
}

/**
 * TCP payload of `landmarkModelPatterns.findById` and `.delete`.
 */
export interface LandmarkModelIdPayload {
  id: string;
}

/**
 * TCP payload of `modelPatterns.inspectLandmark`: a saved STL to check.
 */
export interface InspectLandmarkModelPayload {
  path: string;
}

/**
 * TCP result of `modelPatterns.inspectLandmark` for a usable STL. A rejected
 * file throws `INVALID_FILE` with `details.reason`.
 */
export interface LandmarkModelInspection {
  triangleCount: number;
  sizeUnits: [number, number, number];
}

/**
 * Languages the place search asks Wikidata in.
 */
export const placeSearchLanguages = ['th', 'en'] as const;

export type PlaceSearchLanguage = (typeof placeSearchLanguages)[number];

/**
 * Place search limits: the query length and the number of results.
 */
export const placeSearchLimits = {
  minQueryLength: 2,
  maxQueryLength: 100,
  maxResults: 10,
} as const;

/**
 * TCP payload of `terrainPatterns.searchPlaces`: a name or a QID.
 */
export interface SearchPlacesPayload {
  query: string;
  language: PlaceSearchLanguage;
}

/**
 * One Wikidata item found by the place search. `point` is its coordinate
 * location (P625), null when it has none.
 */
export interface PlaceSearchResult {
  wikidata: string;
  label: string;
  description: string | null;
  point: LonLat | null;
}

/**
 * Box around a point the nearby buildings come from, meters from the point
 * to each side, before snapping to the Overpass grid.
 */
export const nearbyBuildingsHalfSizeM = 150;

/**
 * TCP payload of `terrainPatterns.buildingsNear`.
 */
export interface BuildingsNearPayload {
  point: LonLat;
}

/**
 * One OSM building near a point, for picking the building a model
 * replaces. `placeName` and `placeWikidata` come from the named place it
 * stands in (a temple's grounds), when there is one.
 */
export interface NearbyBuildingFeature {
  type: 'Feature';
  geometry: PolygonGeometry;
  properties: {
    osmId: string;
    heightM: number;
    name?: string;
    wikidata?: string;
    placeName?: string;
    placeWikidata?: string;
  };
}

/**
 * The OSM buildings of one nearby query, stored as
 * `buildings/nearby/<fileId>.geojson`. `bbox` is the snapped box asked for.
 */
export interface NearbyBuildings {
  type: 'FeatureCollection';
  bbox: Bbox;
  features: NearbyBuildingFeature[];
  attribution: string;
}

/**
 * TCP result of `terrainPatterns.buildingsNear`. Only the path, never the
 * features.
 */
export interface NearbyBuildingsRef {
  path: string;
  count: number;
}
