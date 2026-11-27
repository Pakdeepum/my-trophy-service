import type { FrameShape } from './domain.js';
import type { ModelFileFormat, ModelFileRole } from './generation.js';
import type {
  ProjectArea,
  ProjectFrame,
  ProjectTerrainSettings,
} from './project.types.js';
import type { BuildGridResult } from './terrain.types.js';

/**
 * One generated file. `path` is relative to the storage root.
 */
export interface ModelFile {
  role: ModelFileRole;
  format: ModelFileFormat;
  path: string;
  bytes: number;
}

/**
 * Facts about a generated model.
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
}

export type ModelStatus = 'ready' | 'failed';

/**
 * One row of `db/models.json`.
 */
export interface ModelRecord {
  id: string;
  projectId: string;
  configHash: string;
  files: ModelFile[];
  triangleCount: number;
  stats: ModelStats;
  status: ModelStatus;
  error?: string;
  createdAt: string;
}

/**
 * Project settings model-service needs.
 */
export interface ModelProjectConfig {
  projectId: string;
  area: ProjectArea;
  frame: ProjectFrame;
  terrain: ProjectTerrainSettings;
}

/**
 * TCP payload of `modelPatterns.generate`.
 */
export interface GenerateModelPayload {
  modelId: string;
  project: ModelProjectConfig;
  grid: BuildGridResult;
}

/**
 * TCP result of `modelPatterns.generate`.
 */
export interface GenerateModelResult {
  modelId: string;
  files: ModelFile[];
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
