import type { ModelRecord } from '@app/contracts';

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
}
