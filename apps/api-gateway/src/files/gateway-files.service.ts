import { createHash } from 'node:crypto';
import type { Readable } from 'node:stream';
import {
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  StreamableFile,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { ObjectStorageService } from '@app/common';
import {
  apiErrorCodes,
  filePatterns,
  serviceClients,
  type DeleteFilePayload,
  type DeleteFileResult,
  type DocsFileRecord,
  type ObjectKeyVars,
  type RegisterFilePayload,
  type ResolvedFileKey,
  type ResolveFileKeyPayload,
} from '@app/contracts';
import { CreateApiError } from '../rpc/rpc-error-mapper.js';
import { rpcTimeouts, SendRpc } from '../rpc/send-rpc.js';

/**
 * An upload to put in R2 and register.
 */
export interface FileUpload {
  docsTypeCode: string;
  vars: ObjectKeyVars;
  fileName: string;
  contentType: string;
  body: Buffer;
  originalName: string;
}

/**
 * How to send a stored object: its content type and, for a download, the
 * `Content-Disposition`.
 */
export interface StreamOptions {
  type: string;
  disposition?: string;
}

/**
 * True when an error is the gateway timeout (the other service may still
 * finish and keep a reference to the uploaded file).
 */
export function IsTimeout(error: unknown): boolean {
  return (
    error instanceof HttpException &&
    error.getStatus() === HttpStatus.GATEWAY_TIMEOUT
  );
}

/**
 * The gateway's file work: uploads to R2 registered through file-service,
 * cleanup of uploads, and streams of stored objects. R2 failures become 503
 * `STORAGE_UNAVAILABLE`.
 */
@Injectable()
export class GatewayFilesService {
  private readonly logger = new Logger(GatewayFilesService.name);

  constructor(
    @Inject(serviceClients.file) private readonly fileClient: ClientProxy,
    private readonly objectStorage: ObjectStorageService,
  ) {}

  /**
   * Where a file of this type and name goes (folder + sub path + name).
   */
  ResolveKey(payload: ResolveFileKeyPayload): Promise<ResolvedFileKey> {
    return SendRpc<ResolvedFileKey, ResolveFileKeyPayload>(
      this.fileClient,
      filePatterns.resolveKey,
      payload,
    );
  }

  /**
   * Put an upload in R2 under its type's key and register it with its
   * SHA-256 (file-service checks the size limit). The object is deleted
   * again when the register step fails.
   */
  async Upload(upload: FileUpload): Promise<DocsFileRecord> {
    const { key } = await this.ResolveKey({
      docsTypeCode: upload.docsTypeCode,
      vars: upload.vars,
      fileName: upload.fileName,
    });

    try {
      await this.Storage(() =>
        this.objectStorage.PutObject(key, upload.body, upload.contentType),
      );

      return await SendRpc<DocsFileRecord, RegisterFilePayload>(
        this.fileClient,
        filePatterns.register,
        {
          docsTypeCode: upload.docsTypeCode,
          key,
          originalName: upload.originalName,
          checksum: createHash('sha256').update(upload.body).digest('hex'),
        },
        rpcTimeouts.upload,
      );
    } catch (error) {
      await this.Remove({ key });
      throw error;
    }
  }

  /**
   * Delete a file (the object and its row) through file-service; a failure
   * is logged only.
   */
  async Remove(payload: DeleteFilePayload): Promise<void> {
    await SendRpc<DeleteFileResult, DeleteFilePayload>(
      this.fileClient,
      filePatterns.delete,
      payload,
    ).catch((error: unknown) => {
      this.logger.error(
        `Cleanup of ${payload.key ?? payload.fileId} failed`,
        error instanceof Error ? error.stack : String(error),
      );
    });
  }

  /**
   * Stream an object from R2. A missing object is 404 before any headers
   * are sent.
   */
  async Stream(key: string, options: StreamOptions): Promise<StreamableFile> {
    const info = await this.Storage(() => this.objectStorage.HeadObject(key));

    if (!info) {
      throw CreateApiError(
        HttpStatus.NOT_FOUND,
        apiErrorCodes.notFound,
        'File not found',
      );
    }

    const stream: Readable = await this.Storage(() =>
      this.objectStorage.GetObjectStream(key),
    );

    return new StreamableFile(stream, {
      type: options.type,
      length: info.bytes,
      ...(options.disposition ? { disposition: options.disposition } : {}),
    });
  }

  /**
   * Run an R2 call; a failure becomes 503 `STORAGE_UNAVAILABLE`.
   */
  private async Storage<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      this.logger.warn(
        `R2 call failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      throw CreateApiError(
        HttpStatus.SERVICE_UNAVAILABLE,
        apiErrorCodes.storageUnavailable,
        'File storage is unavailable',
      );
    }
  }
}
