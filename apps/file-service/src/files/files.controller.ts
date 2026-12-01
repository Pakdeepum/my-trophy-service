import { Controller } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  filePatterns,
  type DeleteFileResult,
  type DeleteModelHistoryResult,
  type DocsFileRecord,
  type ListFilesResult,
  type MigrateLocalFileResult,
  type MoveModelToHistoryResult,
  type PresignedUpload,
  type PresignedUrl,
  type ResolvedFileKey,
} from '@app/contracts';
import { FileMigrationService } from './file-migration.service.js';
import { FilesService } from './files.service.js';

/**
 * TCP handlers for R2 files and the `docs_*` tables. Payloads are checked
 * in the services (`file-payload-validation.ts`).
 */
@Controller()
export class FilesController {
  constructor(
    private readonly filesService: FilesService,
    private readonly fileMigrationService: FileMigrationService,
  ) {}

  /**
   * One page of the objects under a prefix.
   */
  @MessagePattern(filePatterns.list)
  List(@Payload() payload: unknown): Promise<ListFilesResult> {
    return this.filesService.List(payload);
  }

  /**
   * Where a file of a type and name goes.
   */
  @MessagePattern(filePatterns.resolveKey)
  ResolveKey(@Payload() payload: unknown): Promise<ResolvedFileKey> {
    return this.filesService.ResolveKey(payload);
  }

  /**
   * A presigned download URL.
   */
  @MessagePattern(filePatterns.presignDownload)
  PresignDownload(@Payload() payload: unknown): Promise<PresignedUrl> {
    return this.filesService.PresignDownload(payload);
  }

  /**
   * A presigned upload URL for a new file.
   */
  @MessagePattern(filePatterns.presignUpload)
  PresignUpload(@Payload() payload: unknown): Promise<PresignedUpload> {
    return this.filesService.PresignUpload(payload);
  }

  /**
   * Register an object that is in the bucket.
   */
  @MessagePattern(filePatterns.register)
  Register(@Payload() payload: unknown): Promise<DocsFileRecord> {
    return this.filesService.Register(payload);
  }

  /**
   * A registered file by id.
   */
  @MessagePattern(filePatterns.findById)
  FindById(@Payload() payload: unknown): Promise<DocsFileRecord> {
    return this.filesService.FindById(payload);
  }

  /**
   * Delete an object and its row.
   */
  @MessagePattern(filePatterns.delete)
  Delete(@Payload() payload: unknown): Promise<DeleteFileResult> {
    return this.filesService.Delete(payload);
  }

  /**
   * Move a model's files to the history folder.
   */
  @MessagePattern(filePatterns.moveModelToHistory)
  MoveModelToHistory(
    @Payload() payload: unknown,
  ): Promise<MoveModelToHistoryResult> {
    return this.filesService.MoveModelToHistory(payload);
  }

  /**
   * Delete a model's files in the history folder.
   */
  @MessagePattern(filePatterns.deleteModelHistory)
  DeleteModelHistory(
    @Payload() payload: unknown,
  ): Promise<DeleteModelHistoryResult> {
    return this.filesService.DeleteModelHistory(payload);
  }

  /**
   * Upload and register one local file (data migration).
   */
  @MessagePattern(filePatterns.migrateLocal)
  MigrateLocal(@Payload() payload: unknown): Promise<MigrateLocalFileResult> {
    return this.fileMigrationService.MigrateLocal(payload);
  }
}
