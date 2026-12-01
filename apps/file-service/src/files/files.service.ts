import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { RpcException } from '@nestjs/microservices';
import {
  AttachmentDisposition,
  BuildObjectKey,
  BuildObjectPrefix,
  CreateRpcError,
  ObjectStorageService,
  SwapKeyPrefix,
} from '@app/common';
import {
  apiErrorCodes,
  type DeleteFileResult,
  type DeleteModelHistoryResult,
  type DocsFileRecord,
  type ListFilesResult,
  type MoveModelToHistoryResult,
  type ObjectKeyVars,
  type PresignedUpload,
  type PresignedUrl,
  type ResolvedFileKey,
} from '@app/contracts';
import { DocsRepository, type DocsTypeRoute } from './docs-repository.js';
import {
  CheckDeleteModelHistoryPayload,
  CheckDeletePayload,
  CheckFileIdPayload,
  CheckListPayload,
  CheckMoveModelPayload,
  CheckPresignDownloadPayload,
  CheckPresignUploadPayload,
  CheckRegisterPayload,
  CheckResolveKeyPayload,
} from './file-payload-validation.js';

// Any model file type gives the folder and sub path of a model's files
// (`{projectId}/{modelId}/` in MODEL_CURRENT)
const modelFolderTypeCode = 'MODEL_3MF';

/**
 * R2 files and their `docs_file` rows: list, keys, presigned URLs,
 * register, delete and the move of a model to history
 * (`docs/database-spec.md` section 3).
 */
@Injectable()
export class FilesService {
  private readonly logger = new Logger(FilesService.name);

  constructor(
    private readonly docsRepository: DocsRepository,
    private readonly objectStorage: ObjectStorageService,
  ) {}

  /**
   * One page of the objects under a prefix inside a known folder.
   */
  async List(payload: unknown): Promise<ListFilesResult> {
    const { prefix, continuationToken, maxKeys } = CheckListPayload(payload);

    await this.CheckUnderFolder(prefix);

    return this.Storage('list', () =>
      this.objectStorage.ListObjects(prefix, continuationToken, maxKeys),
    );
  }

  /**
   * Where a file of a type and name goes.
   */
  async ResolveKey(payload: unknown): Promise<ResolvedFileKey> {
    const { docsTypeCode, vars, fileName } = CheckResolveKeyPayload(payload);
    const route = await this.RequireRoute(docsTypeCode);

    return {
      key: this.BuildKey(route, vars, fileName),
      docsTypeCode,
      folderCode: route.folderCode,
    };
  }

  /**
   * A presigned download URL of a registered file (by id) or of an object
   * in a known folder (by key). A missing object is `NOT_FOUND`.
   */
  async PresignDownload(payload: unknown): Promise<PresignedUrl> {
    const checked = CheckPresignDownloadPayload(payload);
    let key: string;
    let contentType: string | undefined;

    if (checked.fileId) {
      const file = await this.RequireFile(checked.fileId);

      key = file.key;
      contentType = (await this.RequireRoute(file.docsTypeCode)).contentType;
    } else {
      key = checked.key ?? '';
      await this.CheckUnderFolder(key);

      const info = await this.Storage('head', () =>
        this.objectStorage.HeadObject(key),
      );

      if (!info) {
        throw CreateRpcError(apiErrorCodes.notFound, `No object ${key}`);
      }

      contentType = info.contentType ?? undefined;
    }

    const contentDisposition = checked.downloadName
      ? AttachmentDisposition(
          checked.downloadName,
          checked.asciiDownloadName ?? checked.downloadName,
        )
      : undefined;

    return this.Storage('presign', () =>
      this.objectStorage.PresignGet(key, { contentDisposition, contentType }),
    );
  }

  /**
   * A presigned upload URL for a new file of a type. The name is
   * `<uuid>.<file_type>` unless one is given (with that extension).
   */
  async PresignUpload(payload: unknown): Promise<PresignedUpload> {
    const { docsTypeCode, vars, fileName } = CheckPresignUploadPayload(payload);
    const route = await this.RequireRoute(docsTypeCode);
    const name = fileName ?? `${randomUUID()}.${route.fileType}`;

    this.CheckExtension(route, name);

    const key = this.BuildKey(route, vars, name);
    const signed = await this.Storage('presign', () =>
      this.objectStorage.PresignPut(key, route.contentType),
    );

    return {
      ...signed,
      key,
      contentType: route.contentType,
      maxBytes: route.maxBytes,
    };
  }

  /**
   * Register an object that is already in the bucket as a `docs_file` row.
   * The key must sit in the type's folder with the type's extension. An
   * object over the type's `max_bytes` is deleted and refused
   * (`INVALID_FILE`, reason `tooLarge`). Registering the same key again
   * returns the row that is there.
   */
  async Register(payload: unknown): Promise<DocsFileRecord> {
    const checked = CheckRegisterPayload(payload);
    const route = await this.RequireRoute(checked.docsTypeCode);

    this.CheckExtension(route, checked.key);

    if (!checked.key.startsWith(route.folderPath)) {
      throw CreateRpcError(
        apiErrorCodes.invalidPayload,
        `${checked.key} is not in folder ${route.folderPath}`,
      );
    }

    const existing = await this.docsRepository.FindFileByKey(checked.key);

    if (existing) {
      if (checked.checksum && checked.checksum !== existing.checksum) {
        throw CreateRpcError(
          apiErrorCodes.invalidPayload,
          `${checked.key} is registered with another checksum`,
        );
      }

      return existing;
    }

    const info = await this.Storage('head', () =>
      this.objectStorage.HeadObject(checked.key),
    );

    if (!info) {
      throw CreateRpcError(apiErrorCodes.notFound, `No object ${checked.key}`);
    }

    if (route.maxBytes !== null && info.bytes > route.maxBytes) {
      await this.Storage('delete', () =>
        this.objectStorage.DeleteObject(checked.key),
      );
      throw CreateRpcError(apiErrorCodes.invalidFile, 'The file is too large', {
        reason: 'tooLarge',
        bytes: info.bytes,
        maxBytes: route.maxBytes,
      });
    }

    const checksum =
      checked.checksum ??
      (await this.Storage('read', () =>
        this.objectStorage.HashObject(checked.key),
      ));

    return this.docsRepository.InsertFile({
      route,
      key: checked.key,
      originalName: checked.originalName ?? null,
      bytes: info.bytes,
      checksum,
    });
  }

  /**
   * A registered file by id.
   */
  async FindById(payload: unknown): Promise<DocsFileRecord> {
    return this.RequireFile(CheckFileIdPayload(payload).fileId);
  }

  /**
   * Delete an object, and its `docs_file` row when it has one (soft
   * delete). The object goes first: when the row update fails, a retry
   * still finds the row.
   */
  async Delete(payload: unknown): Promise<DeleteFileResult> {
    const checked = CheckDeletePayload(payload);
    let file: DocsFileRecord | null;
    let key: string;

    if (checked.fileId) {
      file = await this.RequireFile(checked.fileId);
      key = file.key;
    } else {
      key = checked.key ?? '';
      await this.CheckUnderFolder(key);
      file = await this.docsRepository.FindFileByKey(key);
    }

    await this.Storage('delete', () => this.objectStorage.DeleteObject(key));

    if (file) {
      await this.docsRepository.SoftDeleteFile(file.id);
    }

    return { key, fileId: file?.id ?? null };
  }

  /**
   * Move every object of a model from `Model/Current/<projectId>/<modelId>/`
   * to the history folder, and its `docs_file` rows with them (new key and
   * folder, `history_date` now). R2 has no move: each object is copied,
   * then the rows change, then the old objects are deleted. Every step can
   * run again, so a failed move is finished by calling it again.
   */
  async MoveModelToHistory(
    payload: unknown,
  ): Promise<MoveModelToHistoryResult> {
    const vars = CheckMoveModelPayload(payload);
    const route = await this.RequireRoute(modelFolderTypeCode);

    if (!route.historyFolderId || !route.historyFolderPath) {
      throw CreateRpcError(
        apiErrorCodes.invalidPayload,
        `Folder ${route.folderCode} has no history folder`,
      );
    }

    const fromPrefix = BuildObjectPrefix(
      route.folderPath,
      route.subPathPattern,
      vars,
    );
    const toPrefix = BuildObjectPrefix(
      route.historyFolderPath,
      route.subPathPattern,
      vars,
    );
    const objects = await this.Storage('list', () =>
      this.objectStorage.ListAllObjects(fromPrefix),
    );

    for (const object of objects) {
      await this.Storage('copy', () =>
        this.objectStorage.CopyObject(
          object.key,
          SwapKeyPrefix(object.key, fromPrefix, toPrefix),
        ),
      );
    }

    const fileCount = await this.docsRepository.MoveFilesToFolder(
      fromPrefix,
      toPrefix,
      route.historyFolderId,
    );

    await this.Storage('delete', () =>
      this.objectStorage.DeleteObjects(objects.map((object) => object.key)),
    );
    this.logger.log(
      `Moved ${objects.length} object(s), ${fileCount} file row(s) from ${fromPrefix} to ${toPrefix}`,
    );

    return { fromPrefix, toPrefix, objectCount: objects.length, fileCount };
  }

  /**
   * Delete a model's folder in the history folder
   * (`Model/History/<projectId>/<modelId>/`): every object in it (also the
   * bundles built at download, which have no row), then its `docs_file`
   * rows (soft delete). Only the history folder can be reached this way, so
   * the files of a current model are never touched. Calling it again
   * finishes a delete that failed halfway.
   */
  async DeleteModelHistory(
    payload: unknown,
  ): Promise<DeleteModelHistoryResult> {
    const vars = CheckDeleteModelHistoryPayload(payload);
    const route = await this.RequireRoute(modelFolderTypeCode);

    if (!route.historyFolderPath) {
      throw CreateRpcError(
        apiErrorCodes.invalidPayload,
        `Folder ${route.folderCode} has no history folder`,
      );
    }

    const prefix = BuildObjectPrefix(
      route.historyFolderPath,
      route.subPathPattern,
      vars,
    );
    const objects = await this.Storage('list', () =>
      this.objectStorage.ListAllObjects(prefix),
    );
    const bytes = objects.reduce((sum, object) => sum + object.bytes, 0);

    await this.Storage('delete', () =>
      this.objectStorage.DeleteObjects(objects.map((object) => object.key)),
    );

    const fileCount = await this.docsRepository.SoftDeleteFilesUnder(prefix);

    this.logger.log(
      `Deleted ${objects.length} object(s) (${bytes} bytes), ${fileCount} file row(s) under ${prefix}`,
    );

    return { prefix, objectCount: objects.length, bytes, fileCount };
  }

  /**
   * The route of a type code, or `INVALID_PAYLOAD` when it is unknown.
   */
  async RequireRoute(typeCode: string): Promise<DocsTypeRoute> {
    const route = await this.docsRepository.FindRoute(typeCode);

    if (!route) {
      throw CreateRpcError(
        apiErrorCodes.invalidPayload,
        `Unknown file type ${typeCode}`,
      );
    }

    return route;
  }

  /**
   * The key of a file of a route, or `INVALID_PAYLOAD` when the variables
   * or the name do not fit.
   */
  BuildKey(
    route: DocsTypeRoute,
    vars: ObjectKeyVars,
    fileName: string,
  ): string {
    try {
      return BuildObjectKey(
        route.folderPath,
        route.subPathPattern,
        vars,
        fileName,
      );
    } catch (error) {
      throw CreateRpcError(
        apiErrorCodes.invalidPayload,
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  /**
   * Run a storage call; an SDK error becomes `STORAGE_UNAVAILABLE`.
   */
  async Storage<T>(action: string, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof RpcException) {
        throw error;
      }

      const message = error instanceof Error ? error.message : String(error);

      this.logger.warn(`R2 ${action} failed: ${message}`);
      throw CreateRpcError(
        apiErrorCodes.storageUnavailable,
        `File storage ${action} failed`,
        { reason: message },
      );
    }
  }

  /**
   * A registered file, or `NOT_FOUND`.
   */
  private async RequireFile(fileId: string): Promise<DocsFileRecord> {
    const file = await this.docsRepository.FindFileById(fileId);

    if (!file) {
      throw CreateRpcError(apiErrorCodes.notFound, `No file ${fileId}`);
    }

    return file;
  }

  /**
   * `INVALID_PAYLOAD` unless a key or prefix sits inside a known folder.
   */
  private async CheckUnderFolder(key: string): Promise<void> {
    const folders = await this.docsRepository.FindFolders();

    if (!folders.some((folder) => key.startsWith(folder.path))) {
      throw CreateRpcError(
        apiErrorCodes.invalidPayload,
        `${key} is not in a known folder`,
      );
    }
  }

  /**
   * `INVALID_PAYLOAD` unless a name or key ends with the type's extension.
   */
  private CheckExtension(route: DocsTypeRoute, name: string): void {
    if (!name.endsWith(`.${route.fileType}`)) {
      throw CreateRpcError(
        apiErrorCodes.invalidPayload,
        `A ${route.typeCode} file must end with .${route.fileType}`,
      );
    }
  }
}
