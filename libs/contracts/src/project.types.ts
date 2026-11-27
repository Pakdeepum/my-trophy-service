import type {
  ExaggerationMode,
  FrameShape,
  FrameSizeMm,
  TerrainType,
} from './domain.js';
import type { Bbox, FrameOutlineFeature, LonLat } from './geo.types.js';

/**
 * Area of the map covered by the terrain piece.
 */
export interface ProjectArea {
  centerLat: number;
  centerLon: number;
  sizeMeters: number;
  paddingPct: number;
}

/**
 * Frame outline and size of the terrain piece.
 */
export interface ProjectFrame {
  shape: FrameShape;
  sizeMm: FrameSizeMm;
}

/**
 * Terrain mesh settings.
 */
export interface ProjectTerrainSettings {
  exaggerationMode: ExaggerationMode;
  exaggeration: number;
  targetReliefMm: number;
  minThicknessMm: number;
  cellMm: number;
}

/**
 * Raised route ribbon settings.
 */
export interface ProjectRouteSettings {
  widthMm: number;
  heightMm: number;
}

/**
 * Color per terrain type. `terrain` is required; a missing type falls back to it.
 */
export type TerrainColors = { terrain: string } & Partial<
  Record<Exclude<TerrainType, 'terrain'>, string>
>;

/**
 * Colors of the model. Base color is for the preview only.
 */
export interface ProjectColors {
  baseColor: string;
  routeColor: string;
  terrainColors: TerrainColors;
}

/**
 * One row of `db/projects.json`.
 */
export interface ProjectRecord {
  id: string;
  name: string;
  gpxFileId: string;
  area: ProjectArea;
  frame: ProjectFrame;
  terrain: ProjectTerrainSettings;
  route: ProjectRouteSettings;
  colors: ProjectColors;
  createdAt: string;
  updatedAt: string;
}

/**
 * Where the route points came from in the GPX file.
 */
export type GpxSource = 'track' | 'route';

/**
 * One row of `db/gpx-files.json`. `routePath` is simplified for display.
 */
export interface GpxFileRecord {
  id: string;
  projectId: string;
  originalName: string;
  storedPath: string;
  bytes: number;
  source: GpxSource;
  segmentCount: number;
  pointCount: number;
  skippedPoints: number;
  distanceMeters: number;
  bbox: Bbox;
  routePath: LonLat[];
  uploadedAt: string;
}

/**
 * Short summary of the uploaded route, shown in lists and headers.
 */
export interface RouteSummary {
  originalName: string;
  pointCount: number;
  distanceMeters: number;
  bbox: Bbox;
  source: GpxSource;
}

/**
 * Project as returned to the frontend. `frameOutline` is the cut outline on the map.
 */
export type ProjectView = ProjectRecord & {
  routeSummary: RouteSummary;
  frameOutline: FrameOutlineFeature;
};

/**
 * Settings the user can change (PATCH /api/projects/:id). All fields optional.
 */
export interface ProjectChanges {
  frame?: Partial<ProjectFrame>;
  area?: { paddingPct?: number };
  terrain?: Partial<
    Pick<ProjectTerrainSettings, 'exaggerationMode' | 'exaggeration'>
  >;
  route?: Partial<Pick<ProjectRouteSettings, 'widthMm'>>;
}

/**
 * TCP payload of `projectPatterns.update`.
 */
export interface UpdateProjectPayload {
  id: string;
  changes: ProjectChanges;
}

/**
 * TCP payload of `projectPatterns.create`. The GPX file is already in storage.
 */
export interface CreateProjectPayload {
  name?: string;
  originalName: string;
  storedPath: string;
  bytes: number;
}

/**
 * TCP payload for patterns that take a project id.
 */
export interface ProjectIdPayload {
  id: string;
}

/**
 * Route file written to storage for model-service (`routes/<gpxFileId>.json`).
 */
export interface StoredRouteFile {
  version: 1;
  gpxFileId: string;
  pointCount: number;
  coordinates: LonLat[];
}

/**
 * TCP result of `projectPatterns.exportRoute`: where the route file is.
 */
export interface RouteFileRef {
  path: string;
  pointCount: number;
}
