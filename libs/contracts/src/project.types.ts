import type {
  BuildingMode,
  ColorLimit,
  ColorSlot,
  ExaggerationMode,
  FilamentMaterial,
  FrameShape,
  FrameSizeMm,
  NozzleMm,
} from './domain.js';
import type { Filament } from './filament.types.js';
import type { Bbox, FrameOutlineFeature, LonLat } from './geo.types.js';
import type { LandmarkModelRef } from './landmark-model.types.js';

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
 * Raised route ribbon settings. The height is not a setting
 * (`routeGeometry.heightMm`).
 */
export interface ProjectRouteSettings {
  widthMm: number;
}

/**
 * OSM buildings settings. When enabled, buildings are drawn on the map and
 * printed as their own color part, in the given mode (`buildingModes`).
 */
export interface ProjectBuildingSettings {
  enabled: boolean;
  mode: BuildingMode;
}

/**
 * OSM major road settings. When enabled, major roads print as a flush color
 * inlay in the terrain surface (their own color part).
 */
export interface ProjectRoadSettings {
  enabled: boolean;
}

/**
 * Printer settings: the nozzle size, which sets the narrowest parts that
 * stand up from the terrain (buildings and landmark models) and the
 * landmark model size (`nozzleProfiles`).
 */
export interface ProjectPrintSettings {
  nozzleMm: NozzleMm;
}

/**
 * Nameplate text: one entry per line, line 0 next to the terrain. No lines
 * means no plate. Lines may be over the limit after a shape or size change;
 * the text is kept and the project view marks it (`plateFits`).
 */
export interface ProjectPlateSettings {
  lines: string[];
}

/**
 * Filament id per color slot. Slots with the same filament print as one part.
 */
export type SlotFilaments = Record<ColorSlot, string>;

/**
 * Colors of the model: one material, a catalog filament per slot, and
 * `maxColors`, the cap on distinct print filaments (the six terrain slots,
 * the route, and the buildings and the roads while on; the base is printed
 * separately).
 */
export interface ProjectColors {
  material: FilamentMaterial;
  filaments: SlotFilaments;
  maxColors: ColorLimit;
}

/**
 * Color changes (PATCH). Slots can be changed one at a time. A material
 * change moves slots that were not sent to matching filaments of the new
 * material.
 */
export interface ProjectColorChanges {
  material?: FilamentMaterial;
  filaments?: Partial<SlotFilaments>;
  maxColors?: ColorLimit;
}

/**
 * Catalog filament of each slot, looked up when the project is read.
 */
export type SlotPalette = Record<ColorSlot, Filament>;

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
  buildings: ProjectBuildingSettings;
  roads: ProjectRoadSettings;
  print: ProjectPrintSettings;
  colors: ProjectColors;
  plate: ProjectPlateSettings;
  createdAt: string;
  updatedAt: string;
}

/**
 * Where the route points came from in the GPX file.
 */
export type GpxSource = 'track' | 'route';

/**
 * The GPX upload of a project (`trn_gpx_file` with its `docs_file` row).
 * `fileId` and `objectKey` point to the file in R2; `originalName` and
 * `bytes` come from `docs_file`. `routePath` is simplified for display.
 */
export interface GpxFileRecord {
  id: string;
  projectId: string;
  fileId: string;
  objectKey: string;
  originalName: string;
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
 * A GPX upload without its route points (project reads that do not need
 * them).
 */
export type GpxFileSummary = Omit<GpxFileRecord, 'routePath'>;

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
 * Project as returned to the frontend. `frameOutline` is the cut outline on
 * the map, `palette` the catalog filament of each color slot, and
 * `configHash` the hash a model of the current settings gets.
 * `landmarkModels` are the landmark models whose point lies in the
 * outline's bbox (the building layer keeps those inside the outline).
 * `plateLimits` holds the most characters of each nameplate line for the
 * current shape and size (its length is the number of lines), and
 * `plateFits` is false when the stored text no longer fits them.
 */
export type ProjectView = ProjectRecord & {
  routeSummary: RouteSummary;
  frameOutline: FrameOutlineFeature;
  palette: SlotPalette;
  configHash: string;
  landmarkModels: LandmarkModelRef[];
  plateLimits: number[];
  plateFits: boolean;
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
  buildings?: Partial<ProjectBuildingSettings>;
  roads?: Partial<ProjectRoadSettings>;
  print?: Partial<ProjectPrintSettings>;
  colors?: ProjectColorChanges;
  plate?: Partial<ProjectPlateSettings>;
}

/**
 * TCP payload of `projectPatterns.update`.
 */
export interface UpdateProjectPayload {
  id: string;
  changes: ProjectChanges;
}

/**
 * TCP payload of `projectPatterns.create`. The gateway picked `projectId`,
 * uploaded the GPX file to R2 under it and registered it (`fileId`, a
 * `docs_file` row of type `GPX`).
 */
export interface CreateProjectPayload {
  projectId: string;
  fileId: string;
  name?: string;
}

/**
 * TCP payload for patterns that take a project id.
 */
export interface ProjectIdPayload {
  id: string;
}

/**
 * Route file written to R2 for terrain-service and model-service
 * (`Model/Current/<projectId>/route.json`).
 */
export interface StoredRouteFile {
  version: 1;
  gpxFileId: string;
  pointCount: number;
  coordinates: LonLat[];
}

/**
 * TCP result of `projectPatterns.exportRoute`: the R2 key of the route file
 * (`path`) and its point count.
 */
export interface RouteFileRef {
  path: string;
  pointCount: number;
}
