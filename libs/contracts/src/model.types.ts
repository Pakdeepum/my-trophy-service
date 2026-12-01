import type { BuildingLayerRef } from './building.types.js';
import type { RoadLayerRef } from './road.types.js';
import type { WaterwayLayerRef } from './waterway.types.js';
import type { FrameShape, MinorRoadStatus } from './domain.js';
import type { Filament } from './filament.types.js';
import type {
  ModelFileFormat,
  ModelFileRole,
  ModelPartRole,
  PlateFileName,
} from './generation.js';
import type {
  ProjectArea,
  ProjectBuildingSettings,
  ProjectColors,
  ProjectFrame,
  ProjectRoadSettings,
  ProjectRouteSettings,
  ProjectTerrainSettings,
  RouteFileRef,
  SlotPalette,
} from './project.types.js';
import type { BuildGridResult } from './terrain.types.js';

/**
 * One generated file. `path` is its R2 key (`Model/Current/<projectId>/
 * <modelId>/<role>.<format>`, or under `Model/History/` once a newer model
 * replaced it) and `fileId` its `docs_file` row (step 5c; before, `path` was
 * relative to the storage root).
 */
export interface ModelFile {
  role: ModelFileRole;
  format: ModelFileFormat;
  path: string;
  fileId: string;
  bytes: number;
}

/**
 * One printable part of a model (one filament). Its STL is the
 * `<role>.stl` file of the model. `members` (from P5.3 on) lists every role printed
 * in this part, in `modelPartOrder`; `role` is the first of them. `name`
 * (from nameplate N5 on) is the part name in the 3MF, e.g.
 * `Green + Urban - Bambu Lab PLA Basic Beige (10201)`.
 */
export interface ModelPart {
  role: ModelPartRole;
  members?: ModelPartRole[];
  name?: string;
  color: string;
  triangleCount: number;
  volumeMm3: number;
}

/**
 * The base tray of a model (from P6 on): printed separately, no color. Its
 * STL is the `base.stl` file of the model. The terrain piece sits in its pocket with
 * its bottom `pocketFloorMm` above the base bottom.
 */
export interface ModelBase {
  widthMm: number;
  depthMm: number;
  heightMm: number;
  pocketFloorMm: number;
  triangleCount: number;
  volumeMm3: number;
}

/**
 * Facts about a generated model. Route fields exist from P4 on.
 * `buildingCount` is set only when buildings were on, `roadCount` and
 * `minorRoads` (from D2 on) only when roads were on (a road count of 0 means
 * none printed). `waterwayCount` (from D3 on) is the number of OSM river,
 * canal and stream pieces printed in the water region, `waterAreaCount` the
 * number of OSM water areas (moats, rivers, canals, lakes).
 * `landmarkModelCount` (from D7 on, buildings on) is the number of uploaded
 * landmark models printed.
 */
export interface ModelStats {
  shape: FrameShape;
  sizeMm: number;
  widthMm: number;
  depthMm: number;
  cellMm: number;
  exaggeration: number;
  reliefMm: number;
  heightMm: number;
  minElevationM: number;
  maxElevationM: number;
  elapsedMs: number;
  routeLengthMm?: number;
  routePointCount?: number;
  buildingCount?: number;
  roadCount?: number;
  minorRoads?: MinorRoadStatus;
  waterwayCount?: number;
  waterAreaCount?: number;
  landmarkModelCount?: number;
  // From pipeline 20 on: over `generationLimits.warnTriangles` (the UI shows a notice)
  manyTriangles?: boolean;
}

/**
 * `expired`: the files were removed (the old models of the data move, later
 * the cleanup job, scaling-plan 4.8); the record has no files and a
 * download is 410 `MODEL_EXPIRED`.
 */
export type ModelStatus = 'ready' | 'failed' | 'expired';

/**
 * One model (`trn_model` with its parts and files; was a row of
 * `db/models.json`). `parts` exists from P4 on, `base` from P6 on.
 */
export interface ModelRecord {
  id: string;
  projectId: string;
  configHash: string;
  files: ModelFile[];
  parts?: ModelPart[];
  base?: ModelBase;
  triangleCount: number;
  stats: ModelStats;
  status: ModelStatus;
  error?: string;
  createdAt: string;
}

/**
 * Rows of the generation checklist, in display order:
 * - `map`: the height and class grid plus the route file
 * - `buildings`: the building layer (only while buildings are on)
 * - `roadsAndWater`: the road and waterway layers (while roads are on)
 * - `water`: the waterway layer alone (while roads are off)
 * - `file`: the mesh parts and the saved model record
 */
export const generationSteps = [
  'map',
  'buildings',
  'roadsAndWater',
  'water',
  'file',
] as const;

export type GenerationStep = (typeof generationSteps)[number];

export type GenerationStepStatus = 'pending' | 'running' | 'done' | 'failed';

/**
 * One row of the generation checklist.
 */
export interface GenerationStepState {
  name: GenerationStep;
  status: GenerationStepStatus;
}

/**
 * Body of `GET /api/projects/:id/models/progress`. `running` is false and
 * `steps` empty when no generation runs for the project. `steps` is also
 * empty in the first moments of a run, before the project is read.
 */
export interface GenerationProgress {
  running: boolean;
  steps: GenerationStepState[];
}

/**
 * Project settings model-service needs. `palette` is the catalog filament of
 * each color slot (part colors and part names come from it).
 */
export interface ModelProjectConfig {
  projectId: string;
  area: ProjectArea;
  frame: ProjectFrame;
  terrain: ProjectTerrainSettings;
  route: ProjectRouteSettings;
  buildings: ProjectBuildingSettings;
  roads: ProjectRoadSettings;
  colors: ProjectColors;
  palette: SlotPalette;
}

/**
 * TCP payload of `modelPatterns.generate`. `buildings` is the building layer
 * when buildings are on, else null; `roads` likewise for the roads.
 * `waterways` is always there (rivers print in every model).
 */
export interface GenerateModelPayload {
  modelId: string;
  project: ModelProjectConfig;
  grid: BuildGridResult;
  route: RouteFileRef;
  buildings: BuildingLayerRef | null;
  roads: RoadLayerRef | null;
  waterways: WaterwayLayerRef;
}

/**
 * TCP result of `modelPatterns.generate`.
 */
export interface GenerateModelResult {
  modelId: string;
  files: ModelFile[];
  parts: ModelPart[];
  base: ModelBase;
  triangleCount: number;
  stats: ModelStats;
}

/**
 * TCP payload of `modelRecordPatterns.save`.
 */
export interface SaveModelPayload {
  id: string;
  projectId: string;
  configHash: string;
  files: ModelFile[];
  parts: ModelPart[];
  base?: ModelBase;
  triangleCount: number;
  stats: ModelStats;
}

/**
 * TCP payload of `modelRecordPatterns.findByProject`.
 */
export interface ProjectModelsPayload {
  projectId: string;
}

/**
 * TCP payload of `modelRecordPatterns.findById`.
 */
export interface ModelIdPayload {
  id: string;
}

/**
 * A nameplate as model-service builds it (nameplate N5): the frame it sits
 * on, the text lines, and the filaments of the plate and the letters (part
 * colors and names).
 */
export interface PlateSpec {
  shape: FrameShape;
  sizeMm: number;
  lines: string[];
  plate: Filament;
  plateText: Filament;
}

/**
 * TCP payload of `modelPatterns.buildPlate`.
 */
export interface BuildPlatePayload {
  projectId: string;
  plate: PlateSpec;
}

/**
 * TCP result of `modelPatterns.buildPlate`: the R2 key of every nameplate
 * file (`Model/Current/<projectId>/plate/<key>-<file>`).
 */
export interface BuildPlateResult {
  files: Record<PlateFileName, string>;
}

/**
 * Files built at download: `zip` is the stored STL ZIP plus the nameplate
 * STLs, `glb` the assembled scene for Blender.
 */
export const modelBundleKinds = ['zip', 'glb'] as const;

export type ModelBundleKind = (typeof modelBundleKinds)[number];

/**
 * One terrain part of a model in the GLB: its STL role, node name and color.
 */
export interface BundlePart {
  role: ModelPartRole;
  name: string;
  color: string;
}

/**
 * TCP payload of `modelPatterns.bundle`.
 * - `downloadStem`: `mytrophy-<project name>` (`DownloadStem`); ZIP entries
 *   and the GLB scene are named with it.
 * - `zip` renames the stored entries and adds the nameplate STLs when
 *   `plate` is set.
 * - `glb` needs `base` (the body bottom sits on `pocketFloorMm`, the plate
 *   on `heightMm`) and uses `parts` and `plate` when set.
 * - `files`: the stored files of the model (R2 keys, all in one folder of
 *   the model, `Current` or `History`); the built file goes in that folder.
 */
export interface ModelBundlePayload {
  modelId: string;
  projectId: string;
  kind: ModelBundleKind;
  downloadStem: string;
  parts: BundlePart[];
  base: { pocketFloorMm: number; heightMm: number; filament: Filament } | null;
  plate: PlateSpec | null;
  files: ModelFile[];
}

/**
 * TCP result of `modelPatterns.bundle`: the R2 key of the built file and
 * its size.
 */
export interface ModelBundleResult {
  path: string;
  bytes: number;
}
