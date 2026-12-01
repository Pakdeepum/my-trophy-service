/**
 * Placeholders a `docs_type_relate.sub_path_pattern` may hold, for example
 * `{projectId}/{modelId}/`. Each value must be a uuid.
 */
export const objectKeyVariables = ['projectId', 'modelId'] as const;

export type ObjectKeyVariable = (typeof objectKeyVariables)[number];

/**
 * Values of the placeholders of a sub path pattern.
 */
export type ObjectKeyVars = Partial<Record<ObjectKeyVariable, string>>;

/**
 * Status of one local file in a file migration run
 * (`logs_file_migration.status`): uploaded now, or already in R2 with the
 * same checksum.
 */
export type FileMigrationStatus = 'uploaded' | 'skipped';

/**
 * One object in the bucket, as listed.
 */
export interface FileObject {
  key: string;
  bytes: number;
  lastModified: string | null;
}

/**
 * A registered file (`docs_file`), with the codes of its type and folder.
 */
export interface DocsFileRecord {
  id: string;
  docsTypeCode: string;
  folderCode: string;
  key: string;
  originalName: string | null;
  bytes: number;
  checksum: string;
  historyDate: string | null;
  createDate: string;
}

/**
 * A presigned URL and when it stops working.
 */
export interface PresignedUrl {
  url: string;
  expiresAt: string;
}

/**
 * TCP payload of `filePatterns.list`. The prefix must start with a known
 * folder path (`docs_folder.path`). `maxKeys` is 1–1000 (default 1000).
 */
export interface ListFilesPayload {
  prefix: string;
  continuationToken?: string;
  maxKeys?: number;
}

/**
 * TCP result of `filePatterns.list`. `nextToken` is set when more objects
 * follow.
 */
export interface ListFilesResult {
  objects: FileObject[];
  nextToken: string | null;
}

/**
 * TCP payload of `filePatterns.resolveKey`: where a file of this type and
 * name goes.
 */
export interface ResolveFileKeyPayload {
  docsTypeCode: string;
  vars: ObjectKeyVars;
  fileName: string;
}

/**
 * TCP result of `filePatterns.resolveKey`.
 */
export interface ResolvedFileKey {
  key: string;
  docsTypeCode: string;
  folderCode: string;
}

/**
 * TCP payload of `filePatterns.presignDownload`: a registered file by id,
 * or a computed file by key (exactly one of the two). `downloadName` sets
 * `Content-Disposition` (`asciiDownloadName` is its plain-ASCII fallback).
 */
export interface PresignDownloadPayload {
  fileId?: string;
  key?: string;
  downloadName?: string;
  asciiDownloadName?: string;
}

/**
 * TCP payload of `filePatterns.presignUpload`. Without `fileName` the file
 * gets `<uuid>.<file_type>`.
 */
export interface PresignUploadPayload {
  docsTypeCode: string;
  vars: ObjectKeyVars;
  fileName?: string;
}

/**
 * TCP result of `filePatterns.presignUpload`. The client sends a PUT with
 * the type's content type, then the caller registers the key.
 */
export interface PresignedUpload extends PresignedUrl {
  key: string;
  contentType: string;
  maxBytes: number | null;
}

/**
 * TCP payload of `filePatterns.register`: an object already in the bucket.
 * Without `checksum` (SHA-256 hex) file-service reads the object to compute
 * it.
 */
export interface RegisterFilePayload {
  docsTypeCode: string;
  key: string;
  originalName?: string;
  checksum?: string;
}

/**
 * TCP payload of `filePatterns.findById`.
 */
export interface FileIdPayload {
  fileId: string;
}

/**
 * TCP payload of `filePatterns.delete`: a registered file by id, or any
 * object by key (exactly one of the two). A key of a registered file also
 * deletes its row.
 */
export interface DeleteFilePayload {
  fileId?: string;
  key?: string;
}

/**
 * TCP result of `filePatterns.delete`.
 */
export interface DeleteFileResult {
  key: string;
  fileId: string | null;
}

/**
 * TCP payload of `filePatterns.moveModelToHistory`.
 */
export interface MoveModelToHistoryPayload {
  projectId: string;
  modelId: string;
}

/**
 * TCP result of `filePatterns.moveModelToHistory`: the prefixes and the
 * number of objects and `docs_file` rows moved.
 */
export interface MoveModelToHistoryResult {
  fromPrefix: string;
  toPrefix: string;
  objectCount: number;
  fileCount: number;
}

/**
 * TCP payload of `filePatterns.deleteModelHistory`: the model whose folder
 * in `Model/History/` is deleted.
 */
export interface DeleteModelHistoryPayload {
  projectId: string;
  modelId: string;
}

/**
 * TCP result of `filePatterns.deleteModelHistory`: the history prefix, the
 * objects deleted with their bytes, and the `docs_file` rows soft deleted.
 */
export interface DeleteModelHistoryResult {
  prefix: string;
  objectCount: number;
  bytes: number;
  fileCount: number;
}

/**
 * TCP payload of `filePatterns.migrateLocal`: one file under `STORAGE_DIR`
 * to upload and register. `runId` groups the rows of one run in
 * `logs_file_migration`.
 */
export interface MigrateLocalFilePayload {
  runId: string;
  sourcePath: string;
  docsTypeCode: string;
  vars: ObjectKeyVars;
  fileName: string;
  originalName?: string;
}

/**
 * TCP result of `filePatterns.migrateLocal`.
 */
export interface MigrateLocalFileResult {
  status: FileMigrationStatus;
  file: DocsFileRecord;
}
