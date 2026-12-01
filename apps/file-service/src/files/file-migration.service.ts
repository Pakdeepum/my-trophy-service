import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Injectable, Logger } from '@nestjs/common';
import { RpcException } from '@nestjs/microservices';
import {
  CreateRpcError,
  IsErrnoCode,
  ObjectStorageService,
  StorageService,
} from '@app/common';
import {
  apiErrorCodes,
  type DocsFileRecord,
  type FileMigrationStatus,
  type MigrateLocalFileResult,
} from '@app/contracts';
import { DocsRepository } from './docs-repository.js';
import { CheckMigrateLocalPayload } from './file-payload-validation.js';
import { FilesService } from './files.service.js';

/**
 * Moves local files under `STORAGE_DIR` to R2 (`docs/database-spec.md`
 * section 8). Each file is uploaded with its type's content type,
 * registered in `docs_file`, and logged in `logs_file_migration`, also when
 * it fails. It can run again: a key already registered with the same
 * checksum is skipped (and uploaded again only when the object is missing).
 */
@Injectable()
export class FileMigrationService {
  private readonly logger = new Logger(FileMigrationService.name);

  constructor(
    private readonly filesService: FilesService,
    private readonly docsRepository: DocsRepository,
    private readonly objectStorage: ObjectStorageService,
    private readonly storageService: StorageService,
  ) {}

  /**
   * Upload and register one local file.
   */
  async MigrateLocal(payload: unknown): Promise<MigrateLocalFileResult> {
    const checked = CheckMigrateLocalPayload(payload);
    let key: string | null = null;
    let checksum: string | null = null;
    let bytes: number | null = null;

    try {
      const route = await this.filesService.RequireRoute(checked.docsTypeCode);
      const buffer = await this.ReadLocal(checked.sourcePath);

      key = this.filesService.BuildKey(route, checked.vars, checked.fileName);
      checksum = createHash('sha256').update(buffer).digest('hex');
      bytes = buffer.length;

      const objectKey = key;
      const existing = await this.docsRepository.FindFileByKey(objectKey);
      let status: FileMigrationStatus = 'skipped';
      let file: DocsFileRecord;

      if (existing) {
        if (existing.checksum !== checksum) {
          throw CreateRpcError(
            apiErrorCodes.invalidPayload,
            `${objectKey} is registered with another checksum`,
          );
        }

        const info = await this.filesService.Storage('head', () =>
          this.objectStorage.HeadObject(objectKey),
        );

        // The row is there but the object is not (or is cut short): upload it again
        if (!info || info.bytes !== buffer.length) {
          await this.filesService.Storage('upload', () =>
            this.objectStorage.PutObject(objectKey, buffer, route.contentType),
          );
          status = 'uploaded';
        }

        file = existing;
      } else {
        await this.filesService.Storage('upload', () =>
          this.objectStorage.PutObject(objectKey, buffer, route.contentType),
        );
        file = await this.docsRepository.InsertFile({
          route,
          key: objectKey,
          originalName: checked.originalName ?? null,
          bytes: buffer.length,
          checksum,
        });
        status = 'uploaded';
      }

      await this.docsRepository.InsertMigrationLog({
        runId: checked.runId,
        sourcePath: checked.sourcePath,
        fileId: file.id,
        key: objectKey,
        bytes,
        checksum,
        status,
        errorMessage: null,
      });

      return { status, file };
    } catch (error) {
      await this.LogFailure(checked.runId, checked.sourcePath, error, {
        key,
        bytes,
        checksum,
      });

      if (error instanceof RpcException) {
        throw error;
      }

      throw CreateRpcError(
        apiErrorCodes.invalidPayload,
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  /**
   * Read a file under `STORAGE_DIR`. An unsafe path is `INVALID_PAYLOAD`,
   * a missing file `NOT_FOUND`.
   */
  private async ReadLocal(sourcePath: string): Promise<Buffer> {
    let absolutePath: string;

    try {
      absolutePath = this.storageService.ResolvePath(sourcePath);
    } catch (error) {
      throw CreateRpcError(
        apiErrorCodes.invalidPayload,
        error instanceof Error ? error.message : String(error),
      );
    }

    try {
      return await readFile(absolutePath);
    } catch (error) {
      if (IsErrnoCode(error, 'ENOENT')) {
        throw CreateRpcError(
          apiErrorCodes.notFound,
          `No local file ${sourcePath}`,
        );
      }

      throw error;
    }
  }

  /**
   * Write a `failed` row; a failure to log is only logged here, so the
   * original error reaches the caller.
   */
  private async LogFailure(
    runId: string,
    sourcePath: string,
    error: unknown,
    known: {
      key: string | null;
      bytes: number | null;
      checksum: string | null;
    },
  ): Promise<void> {
    const message =
      error instanceof RpcException
        ? JSON.stringify(error.getError())
        : error instanceof Error
          ? error.message
          : String(error);

    try {
      await this.docsRepository.InsertMigrationLog({
        runId,
        sourcePath,
        fileId: null,
        key: known.key,
        bytes: known.bytes,
        checksum: known.checksum,
        status: 'failed',
        errorMessage: message.slice(0, 2000),
      });
    } catch (logError) {
      this.logger.error(
        `Could not log the failed migration of ${sourcePath}: ${logError instanceof Error ? logError.message : String(logError)}`,
      );
    }
  }
}
