import type { ModelRecord } from '@app/contracts';

/**
 * A `ready` model whose files all sit in `Model/History/` since before a
 * cutoff (the cleanup job deletes them).
 */
export interface HistoryModel {
  id: string;
  projectId: string;

  // Registered files and their bytes (the bundles built at download have
  // no rows, so they are not counted)
  fileCount: number;
  bytes: number;

  // The newest history date of its files (ISO)
  movedAt: string;
}

/**
 * Data access for generated models.
 */
export interface ModelRepository {
  /**
   * The models of a project, newest first.
   */
  FindByProject(projectId: string): Promise<ModelRecord[]>;

  /**
   * One model, or null.
   */
  FindById(id: string): Promise<ModelRecord | null>;

  /**
   * Store a new model with its parts and files together (all or nothing).
   * Its files must be registered (`fileId`).
   */
  Create(record: ModelRecord): Promise<void>;

  /**
   * Ids of the project's other models that still have files in
   * `Model/Current/` (to move to history).
   */
  FindIdsInCurrent(projectId: string, exceptModelId: string): Promise<string[]>;

  /**
   * `ready` models whose files all moved to `Model/History/` before
   * `cutoff`. The newest `ready` model of a project is never one of them.
   */
  FindHistoryOlderThan(cutoff: Date): Promise<HistoryModel[]>;

  /**
   * Mark a model `expired` and soft delete its file rows, together.
   */
  Expire(id: string): Promise<void>;
}
