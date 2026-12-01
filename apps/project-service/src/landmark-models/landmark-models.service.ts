import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { CreateRpcError, FileClientService } from '@app/common';
import {
  apiErrorCodes,
  type CreateLandmarkModelPayload,
  type LandmarkModelIdPayload,
  type LandmarkModelRecord,
  type UpdateLandmarkModelPayload,
} from '@app/contracts';
import { RunSerialized } from '../persistence/json-file-io.js';
import type { Repository } from '../persistence/repository.js';
import { repositoryTokens } from '../persistence/repository-tokens.js';
import {
  LandmarkModelFieldError,
  ValidateLandmarkModelChanges,
  ValidateLandmarkModelFields,
  ValidateLandmarkModelFile,
} from './landmark-model-validation.js';

/**
 * Run a check; a field error becomes INVALID_PAYLOAD.
 */
function Checked<T>(Check: () => T): T {
  try {
    return Check();
  } catch (error) {
    if (error instanceof LandmarkModelFieldError) {
      throw CreateRpcError(apiErrorCodes.invalidPayload, error.message);
    }

    throw error;
  }
}

/**
 * Landmark models: user-uploaded STL files that print in place of one OSM
 * building. The gateway uploads the file to R2, registers it and has it
 * checked; this service keeps the records (`mst_landmark_model`) and has
 * file-service delete a file when its record is deleted or gets a new one.
 */
@Injectable()
export class LandmarkModelsService {
  private readonly logger = new Logger(LandmarkModelsService.name);

  constructor(
    @Inject(repositoryTokens.landmarkModel)
    private readonly landmarkModelRepository: Repository<LandmarkModelRecord>,
    private readonly fileClientService: FileClientService,
  ) {}

  /**
   * Save a new landmark model.
   */
  async Create(
    payload: CreateLandmarkModelPayload,
  ): Promise<LandmarkModelRecord> {
    const fields = Checked(() => ValidateLandmarkModelFields(payload));
    const file = Checked(() => ValidateLandmarkModelFile(payload?.file));
    const now = new Date().toISOString();

    return this.landmarkModelRepository.Create({
      id: randomUUID(),
      ...fields,
      file,
      createdAt: now,
      updatedAt: now,
    });
  }

  /**
   * Every landmark model, newest first.
   */
  async FindAll(): Promise<LandmarkModelRecord[]> {
    const records = await this.landmarkModelRepository.FindAll();

    return records.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  /**
   * One landmark model. Throws NOT_FOUND.
   */
  async FindById(
    payload: LandmarkModelIdPayload,
  ): Promise<LandmarkModelRecord> {
    const id = typeof payload?.id === 'string' ? payload.id : '';
    const record = id ? await this.landmarkModelRepository.FindById(id) : null;

    if (!record) {
      throw CreateRpcError(
        apiErrorCodes.notFound,
        `Landmark model ${id} not found`,
      );
    }

    return record;
  }

  /**
   * Change the fields and, optionally, the file of a landmark model. The old
   * file is removed after the record is saved. Updates of one model run one
   * at a time.
   */
  Update(payload: UpdateLandmarkModelPayload): Promise<LandmarkModelRecord> {
    const changes = Checked(() =>
      ValidateLandmarkModelChanges(payload?.changes),
    );
    const file =
      payload?.file === undefined
        ? undefined
        : Checked(() => ValidateLandmarkModelFile(payload.file));

    return RunSerialized(`landmarkModel:${String(payload?.id)}`, async () => {
      const record = await this.FindById(payload);
      const saved = await this.landmarkModelRepository.Update(record.id, {
        ...changes,
        ...(file ? { file } : {}),
        updatedAt: new Date().toISOString(),
      });

      if (!saved) {
        throw CreateRpcError(
          apiErrorCodes.notFound,
          `Landmark model ${record.id} not found`,
        );
      }

      if (file && file.storedPath !== record.file.storedPath) {
        await this.RemoveFile(record.file.storedPath);
      }

      return saved;
    });
  }

  /**
   * Delete a landmark model and its file. Throws NOT_FOUND.
   */
  Delete(payload: LandmarkModelIdPayload): Promise<LandmarkModelRecord> {
    return RunSerialized(`landmarkModel:${String(payload?.id)}`, async () => {
      const record = await this.FindById(payload);

      await this.landmarkModelRepository.Delete(record.id);
      await this.RemoveFile(record.file.storedPath);

      return record;
    });
  }

  /**
   * Delete a model file (the R2 object and its `docs_file` row). A failure
   * is logged only: the record is already saved, and a left-over file harms
   * nothing.
   */
  private async RemoveFile(key: string): Promise<void> {
    await this.fileClientService.DeleteByKey(key).catch((error: unknown) => {
      this.logger.error(
        `Removing landmark model file ${key} failed`,
        error instanceof Error ? error.stack : JSON.stringify(error),
      );
    });
  }
}
