import { Inject, Injectable } from '@nestjs/common';
import { ClientProxy, RpcException } from '@nestjs/microservices';
import { firstValueFrom, timeout } from 'rxjs';
import {
  filePatterns,
  serviceClients,
  type DeleteFileResult,
  type DeleteFilePayload,
  type DeleteModelHistoryPayload,
  type DeleteModelHistoryResult,
  type DocsFileRecord,
  type MoveModelToHistoryPayload,
  type MoveModelToHistoryResult,
  type RegisterFilePayload,
  type ResolvedFileKey,
  type ResolveFileKeyPayload,
} from '@app/contracts';
import { IsRpcErrorPayload } from './rpc-error.js';

// A key lookup reads cached rows; a delete is one R2 call and one row update
const fileCallTimeoutMs = 30_000;

// A move copies every object of a model inside R2 (about 100 MB at most);
// a history delete lists and deletes them
const moveCallTimeoutMs = 120_000;

/**
 * Calls from a TCP service to file-service, which owns the files in R2 and
 * the `docs_*` rows. The module must register the `serviceClients.file`
 * client.
 */
@Injectable()
export class FileClientService {
  constructor(
    @Inject(serviceClients.file) private readonly fileClient: ClientProxy,
  ) {}

  /**
   * Where a file of this type and name goes (`file.resolveKey`): folder
   * path + filled sub path + file name.
   */
  ResolveKey(payload: ResolveFileKeyPayload): Promise<ResolvedFileKey> {
    return this.Send<ResolvedFileKey, ResolveFileKeyPayload>(
      filePatterns.resolveKey,
      payload,
    );
  }

  /**
   * Register an object already in R2 as a `docs_file` row (`file.register`).
   */
  Register(payload: RegisterFilePayload): Promise<DocsFileRecord> {
    return this.Send<DocsFileRecord, RegisterFilePayload>(
      filePatterns.register,
      payload,
    );
  }

  /**
   * Delete an object and its `docs_file` row (when it has one).
   */
  DeleteByKey(key: string): Promise<DeleteFileResult> {
    return this.Send<DeleteFileResult, DeleteFilePayload>(filePatterns.delete, {
      key,
    });
  }

  /**
   * Delete a registered file: its object and its `docs_file` row.
   */
  DeleteById(fileId: string): Promise<DeleteFileResult> {
    return this.Send<DeleteFileResult, DeleteFilePayload>(filePatterns.delete, {
      fileId,
    });
  }

  /**
   * Move a model's files from `Model/Current/` to `Model/History/`
   * (`file.moveModelToHistory`; calling it again finishes a half move).
   */
  MoveModelToHistory(
    payload: MoveModelToHistoryPayload,
  ): Promise<MoveModelToHistoryResult> {
    return this.Send<MoveModelToHistoryResult, MoveModelToHistoryPayload>(
      filePatterns.moveModelToHistory,
      payload,
      moveCallTimeoutMs,
    );
  }

  /**
   * Delete a model's files in `Model/History/` and soft delete their
   * `docs_file` rows (`file.deleteModelHistory`; calling it again finishes
   * a half delete).
   */
  DeleteModelHistory(
    payload: DeleteModelHistoryPayload,
  ): Promise<DeleteModelHistoryResult> {
    return this.Send<DeleteModelHistoryResult, DeleteModelHistoryPayload>(
      filePatterns.deleteModelHistory,
      payload,
      moveCallTimeoutMs,
    );
  }

  /**
   * Send one message and wait for its answer, at most `timeoutMs`. An error
   * file-service sent (`{ code, message, details }`) is thrown again as an
   * RpcException, so it reaches the gateway with its code.
   */
  private async Send<TResult, TPayload>(
    pattern: string,
    payload: TPayload,
    timeoutMs: number = fileCallTimeoutMs,
  ): Promise<TResult> {
    try {
      return await firstValueFrom(
        this.fileClient
          .send<TResult, TPayload>(pattern, payload)
          .pipe(timeout(timeoutMs)),
      );
    } catch (error) {
      if (IsRpcErrorPayload(error)) {
        throw new RpcException(error);
      }

      throw error;
    }
  }
}
