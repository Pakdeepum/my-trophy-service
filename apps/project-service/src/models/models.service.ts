import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  CreateRpcError,
  FileClientService,
  IsModelFileCombo,
  IsModelFileKey,
  IsUuid,
} from '@app/common';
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
  type SaveModelPayload,
} from '@app/contracts';
import type { ModelRepository } from '../persistence/model-repository.js';
import type { ProjectRepository } from '../persistence/project-repository.js';
import { repositoryTokens } from '../persistence/repository-tokens.js';

const uuidV4Pattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const hexColorPattern = /^#[0-9a-f]{6}$/i;
const maxPartNameChars = 300;

/**
 * Model records: save after generation (then move the project's older
 * models to history), list per project, get one.
 */
@Injectable()
export class ModelsService {
  private readonly logger = new Logger(ModelsService.name);

  // Projects whose older models are being moved now (one move at a time)
  private readonly moving = new Set<string>();

  constructor(
    @Inject(repositoryTokens.model)
    private readonly modelRepository: ModelRepository,
    @Inject(repositoryTokens.project)
    private readonly projectRepository: ProjectRepository,
    private readonly fileClientService: FileClientService,
  ) {}

  /**
   * Save a generated model. Checks ids, file roles/formats, keys and file
   * ids. After the save, the project's older models move from
   * `Model/Current/` to `Model/History/` in the background (a failed move is
   * logged and tried again at the next save).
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

    await this.modelRepository.Create(record);
    void this.MoveOlderToHistory(record.projectId, record.id);

    return record;
  }

  /**
   * Models of a project, newest first. Throws NOT_FOUND for an unknown project.
   */
  async FindByProject(payload: ProjectModelsPayload): Promise<ModelRecord[]> {
    await this.RequireProject(payload?.projectId);

    return this.modelRepository.FindByProject(payload.projectId);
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
   * Move every other model of the project that still has files in
   * `Model/Current/` to history, one after another. Never throws: failures
   * are logged, and the next save of the project tries again. A project
   * already moving is skipped (the running move picks up the rest next
   * time).
   */
  async MoveOlderToHistory(
    projectId: string,
    newestModelId: string,
  ): Promise<void> {
    if (this.moving.has(projectId)) {
      return;
    }

    this.moving.add(projectId);

    try {
      const ids = await this.modelRepository.FindIdsInCurrent(
        projectId,
        newestModelId,
      );

      for (const modelId of ids) {
        try {
          const moved = await this.fileClientService.MoveModelToHistory({
            projectId,
            modelId,
          });

          this.logger.log(
            `Model ${modelId} moved to history: ${moved.objectCount} object(s), ${moved.fileCount} file row(s)`,
          );
        } catch (error) {
          this.logger.error(
            `Move of model ${modelId} to history failed; tried again at the next save`,
            error instanceof Error ? error.stack : JSON.stringify(error),
          );
        }
      }
    } catch (error) {
      this.logger.error(
        `Finding the older models of project ${projectId} failed`,
        error instanceof Error ? error.stack : JSON.stringify(error),
      );
    } finally {
      this.moving.delete(projectId);
    }
  }

  /**
   * Throw NOT_FOUND when the project does not exist.
   */
  private async RequireProject(projectId: unknown): Promise<void> {
    const exists =
      typeof projectId === 'string' &&
      (await this.projectRepository.Exists(projectId));

    if (!exists) {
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
      IsUuid(payload.projectId) &&
      typeof payload.configHash === 'string' &&
      typeof payload.triangleCount === 'number' &&
      typeof payload.stats === 'object' &&
      payload.stats !== null &&
      this.FilesValid(payload.projectId, payload.id, payload.files) &&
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
   * Files must be a non-empty list of allowed role/format pairs, each a
   * registered file (`fileId`) whose key is `<role>.<format>` in the
   * model's folder in `Model/Current/`, with no role/format listed twice.
   */
  private FilesValid(
    projectId: string,
    modelId: string,
    files: unknown,
  ): files is ModelFile[] {
    if (!Array.isArray(files) || files.length === 0) {
      return false;
    }

    const list = files as ModelFile[];
    const keys = new Set(list.map((file) => `${file?.role}.${file?.format}`));
    const folder = `Model/Current/${projectId}/${modelId}/`;

    return (
      keys.size === list.length &&
      list.every(
        (file) =>
          IsModelFileCombo(file?.role, file?.format) &&
          IsModelFileKey(file.path, projectId, modelId) &&
          file.path === `${folder}${file.role}.${file.format}` &&
          IsUuid(file.fileId) &&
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
