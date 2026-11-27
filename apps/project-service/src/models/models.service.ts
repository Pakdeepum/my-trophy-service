import { Inject, Injectable } from '@nestjs/common';
import { CreateRpcError } from '@app/common';
import {
  apiErrorCodes,
  modelFileFormats,
  modelFileRoles,
  type ModelIdPayload,
  type ModelRecord,
  type ProjectModelsPayload,
  type ProjectRecord,
  type SaveModelPayload,
} from '@app/contracts';
import type { Repository } from '../persistence/repository.js';
import { repositoryTokens } from '../persistence/repository-tokens.js';

const uuidV4Pattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/**
 * Model records: save after generation, list per project, get one.
 */
@Injectable()
export class ModelsService {
  constructor(
    @Inject(repositoryTokens.model)
    private readonly modelRepository: Repository<ModelRecord>,
    @Inject(repositoryTokens.project)
    private readonly projectRepository: Repository<ProjectRecord>,
  ) {}

  /**
   * Save a generated model. Checks ids, file roles/formats and paths.
   */
  async Save(payload: SaveModelPayload): Promise<ModelRecord> {
    this.ValidateSavePayload(payload);
    await this.RequireProject(payload.projectId);

    const record: ModelRecord = {
      id: payload.id,
      projectId: payload.projectId,
      configHash: payload.configHash,
      files: payload.files,
      triangleCount: payload.triangleCount,
      stats: payload.stats,
      status: 'ready',
      createdAt: new Date().toISOString(),
    };

    return this.modelRepository.Create(record);
  }

  /**
   * Models of a project, newest first. Throws NOT_FOUND for an unknown project.
   */
  async FindByProject(payload: ProjectModelsPayload): Promise<ModelRecord[]> {
    await this.RequireProject(payload?.projectId);

    const models = await this.modelRepository.FindAll({
      projectId: payload.projectId,
    });

    return models.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  /**
   * One model. Throws NOT_FOUND.
   */
  async FindById(payload: ModelIdPayload): Promise<ModelRecord> {
    const id = typeof payload?.id === 'string' ? payload.id : '';
    const model = id ? await this.modelRepository.FindById(id) : null;

    if (!model) {
      throw CreateRpcError(apiErrorCodes.notFound, `Model ${id} not found`);
    }

    return model;
  }

  /**
   * Throw NOT_FOUND when the project does not exist.
   */
  private async RequireProject(projectId: unknown): Promise<void> {
    const project =
      typeof projectId === 'string'
        ? await this.projectRepository.FindById(projectId)
        : null;

    if (!project) {
      throw CreateRpcError(
        apiErrorCodes.notFound,
        `Project ${String(projectId)} not found`,
      );
    }
  }

  /**
   * Reject payloads that did not come from the generation flow.
   */
  private ValidateSavePayload(payload: SaveModelPayload): void {
    const roles: readonly string[] = modelFileRoles;
    const formats: readonly string[] = modelFileFormats;
    const filesValid =
      Array.isArray(payload?.files) &&
      payload.files.length > 0 &&
      payload.files.every(
        (file) =>
          roles.includes(file.role) &&
          formats.includes(file.format) &&
          file.path === `models/${payload.id}/${file.role}.${file.format}` &&
          typeof file.bytes === 'number',
      );
    const valid =
      typeof payload?.id === 'string' &&
      uuidV4Pattern.test(payload.id) &&
      typeof payload.projectId === 'string' &&
      typeof payload.configHash === 'string' &&
      typeof payload.triangleCount === 'number' &&
      typeof payload.stats === 'object' &&
      payload.stats !== null &&
      filesValid;

    if (!valid) {
      throw CreateRpcError(
        apiErrorCodes.invalidPayload,
        'Invalid model save payload',
      );
    }
  }
}
