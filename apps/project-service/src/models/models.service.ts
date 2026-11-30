import { Inject, Injectable } from '@nestjs/common';
import { CreateRpcError, IsModelFileCombo, ModelFilePath } from '@app/common';
import {
  apiErrorCodes,
  modelBaseRole,
  modelPartRoles,
  type ModelBase,
  type ModelFile,
  type ModelIdPayload,
  type ModelPart,
  type ModelRecord,
  type ProjectModelsPayload,
  type ProjectRecord,
  type SaveModelPayload,
} from '@app/contracts';
import type { Repository } from '../persistence/repository.js';
import { repositoryTokens } from '../persistence/repository-tokens.js';

const uuidV4Pattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const hexColorPattern = /^#[0-9a-f]{6}$/i;
const maxPartNameChars = 300;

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
      parts: payload.parts,
      ...(payload.base ? { base: payload.base } : {}),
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
    const valid =
      typeof payload?.id === 'string' &&
      uuidV4Pattern.test(payload.id) &&
      typeof payload.projectId === 'string' &&
      typeof payload.configHash === 'string' &&
      typeof payload.triangleCount === 'number' &&
      typeof payload.stats === 'object' &&
      payload.stats !== null &&
      this.FilesValid(payload.id, payload.files) &&
      this.PartsValid(payload.parts, payload.files) &&
      this.BaseValid(payload.base, payload.files);

    if (!valid) {
      throw CreateRpcError(
        apiErrorCodes.invalidPayload,
        'Invalid model save payload',
      );
    }
  }

  /**
   * Files must be a non-empty list of allowed role/format pairs, each stored
   * at `models/<id>/<role>.<format>`, with no role/format listed twice.
   */
  private FilesValid(modelId: string, files: unknown): files is ModelFile[] {
    if (!Array.isArray(files) || files.length === 0) {
      return false;
    }

    const list = files as ModelFile[];
    const keys = new Set(list.map((file) => `${file?.role}.${file?.format}`));

    return (
      keys.size === list.length &&
      list.every(
        (file) =>
          IsModelFileCombo(file?.role, file?.format) &&
          file.path === ModelFilePath(modelId, file.role, file.format) &&
          typeof file.bytes === 'number',
      )
    );
  }

  /**
   * Parts must be a non-empty list with unique part roles, a hex color, and a
   * matching `<role>.stl` file. `members` is optional; when set it lists
   * unique part roles and starts with the part's own role. `name` (from
   * nameplate N5 on) is optional; when set it is a string of 1 to 300
   * characters.
   */
  private PartsValid(parts: unknown, files: ModelFile[]): parts is ModelPart[] {
    if (!Array.isArray(parts) || parts.length === 0) {
      return false;
    }

    const list = parts as ModelPart[];
    const partRoles: readonly unknown[] = modelPartRoles;
    const roles = new Set(list.map((part) => part?.role));
    const MembersValid = (part: ModelPart): boolean =>
      part.members === undefined ||
      (Array.isArray(part.members) &&
        part.members[0] === part.role &&
        new Set(part.members).size === part.members.length &&
        part.members.every((member) => partRoles.includes(member)));

    return (
      roles.size === list.length &&
      list.every(
        (part) =>
          partRoles.includes(part?.role) &&
          MembersValid(part) &&
          (part.name === undefined ||
            (typeof part.name === 'string' &&
              part.name.length > 0 &&
              part.name.length <= maxPartNameChars)) &&
          typeof part.color === 'string' &&
          hexColorPattern.test(part.color) &&
          typeof part.triangleCount === 'number' &&
          typeof part.volumeMm3 === 'number' &&
          files.some(
            (file) => file.role === part.role && file.format === 'stl',
          ),
      )
    );
  }

  /**
   * The base (from P6 on) and `base.stl` come together: with neither, the
   * record is valid (older flow); with a base, every number must be finite
   * and positive and `base.stl` must be listed; a `base.stl` without base
   * facts is rejected.
   */
  private BaseValid(base: unknown, files: ModelFile[]): boolean {
    const hasFile = files.some(
      (file) => file.role === modelBaseRole && file.format === 'stl',
    );

    if (base === undefined) {
      return !hasFile;
    }

    if (typeof base !== 'object' || base === null || !hasFile) {
      return false;
    }

    const facts = base as Partial<Record<keyof ModelBase, unknown>>;
    const keys: (keyof ModelBase)[] = [
      'widthMm',
      'depthMm',
      'heightMm',
      'pocketFloorMm',
      'triangleCount',
      'volumeMm3',
    ];

    return keys.every((key) => {
      const value = facts[key];

      return typeof value === 'number' && Number.isFinite(value) && value > 0;
    });
  }
}
