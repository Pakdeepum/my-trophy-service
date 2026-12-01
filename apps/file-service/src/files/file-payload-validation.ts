import { CreateRpcError, IsSafeObjectKey, IsUuid } from '@app/common';
import {
  apiErrorCodes,
  objectKeyVariables,
  type DeleteFilePayload,
  type DeleteModelHistoryPayload,
  type FileIdPayload,
  type ListFilesPayload,
  type MigrateLocalFilePayload,
  type MoveModelToHistoryPayload,
  type ObjectKeyVars,
  type PresignDownloadPayload,
  type PresignUploadPayload,
  type RegisterFilePayload,
  type ResolveFileKeyPayload,
} from '@app/contracts';

const typeCodePattern = /^[A-Z][A-Z0-9_]{0,63}$/;
const checksumPattern = /^[0-9a-f]{64}$/;
const maxNameLength = 255;
const maxTokenLength = 1024;

/**
 * The error every check throws: `INVALID_PAYLOAD` with the field.
 */
function Invalid(field: string, message: string): Error {
  return CreateRpcError(apiErrorCodes.invalidPayload, message, { field });
}

/**
 * The payload as an object, or throws.
 */
function AsObject(payload: unknown): Record<string, unknown> {
  if (
    typeof payload !== 'object' ||
    payload === null ||
    Array.isArray(payload)
  ) {
    throw Invalid('payload', 'Payload must be an object');
  }

  return payload as Record<string, unknown>;
}

/**
 * A uuid field, or throws.
 */
function CheckUuid(value: unknown, field: string): string {
  if (!IsUuid(value)) {
    throw Invalid(field, `${field} must be a uuid`);
  }

  return value;
}

/**
 * An optional text field of at most `maxLength` characters, or throws.
 */
function CheckOptionalText(
  value: unknown,
  field: string,
  maxLength: number,
): string | undefined {
  if (value === undefined) {
    return undefined;
  }

  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > maxLength
  ) {
    throw Invalid(field, `${field} must be text of 1–${maxLength} characters`);
  }

  return value;
}

/**
 * A docs type code such as `MODEL_PART_STL`, or throws.
 */
function CheckTypeCode(value: unknown): string {
  if (typeof value !== 'string' || !typeCodePattern.test(value)) {
    throw Invalid('docsTypeCode', 'docsTypeCode must be a docs type code');
  }

  return value;
}

/**
 * A safe object key (or prefix), or throws.
 */
function CheckKey(value: unknown, field: string): string {
  if (!IsSafeObjectKey(value)) {
    throw Invalid(field, `${field} must be a safe object key`);
  }

  return value;
}

/**
 * Placeholder values: only known variables, each a uuid.
 */
export function CheckVars(value: unknown): ObjectKeyVars {
  const vars = AsObject(value ?? {});
  const known: readonly string[] = objectKeyVariables;

  for (const [name, varValue] of Object.entries(vars)) {
    if (!known.includes(name)) {
      throw Invalid('vars', `Unknown key variable ${name}`);
    }

    CheckUuid(varValue, `vars.${name}`);
  }

  return vars as ObjectKeyVars;
}

/**
 * `{ fileId }` or `{ key }`, exactly one of the two.
 */
function CheckOneTarget(object: Record<string, unknown>): {
  fileId?: string;
  key?: string;
} {
  const hasFileId = object.fileId !== undefined;
  const hasKey = object.key !== undefined;

  if (hasFileId === hasKey) {
    throw Invalid('fileId', 'Send exactly one of fileId and key');
  }

  return hasFileId
    ? { fileId: CheckUuid(object.fileId, 'fileId') }
    : { key: CheckKey(object.key, 'key') };
}

/**
 * Check a `file.list` payload.
 */
export function CheckListPayload(payload: unknown): ListFilesPayload {
  const object = AsObject(payload);
  const maxKeys = object.maxKeys;

  if (
    maxKeys !== undefined &&
    (!Number.isInteger(maxKeys) ||
      (maxKeys as number) < 1 ||
      (maxKeys as number) > 1000)
  ) {
    throw Invalid('maxKeys', 'maxKeys must be a whole number 1–1000');
  }

  return {
    prefix: CheckKey(object.prefix, 'prefix'),
    continuationToken: CheckOptionalText(
      object.continuationToken,
      'continuationToken',
      maxTokenLength,
    ),
    maxKeys: maxKeys as number | undefined,
  };
}

/**
 * Check a `file.resolveKey` payload.
 */
export function CheckResolveKeyPayload(
  payload: unknown,
): ResolveFileKeyPayload {
  const object = AsObject(payload);
  const fileName = CheckOptionalText(
    object.fileName,
    'fileName',
    maxNameLength,
  );

  if (fileName === undefined) {
    throw Invalid('fileName', 'fileName is required');
  }

  return {
    docsTypeCode: CheckTypeCode(object.docsTypeCode),
    vars: CheckVars(object.vars),
    fileName,
  };
}

/**
 * Check a `file.presignDownload` payload.
 */
export function CheckPresignDownloadPayload(
  payload: unknown,
): PresignDownloadPayload {
  const object = AsObject(payload);

  return {
    ...CheckOneTarget(object),
    downloadName: CheckOptionalText(
      object.downloadName,
      'downloadName',
      maxNameLength,
    ),
    asciiDownloadName: CheckOptionalText(
      object.asciiDownloadName,
      'asciiDownloadName',
      maxNameLength,
    ),
  };
}

/**
 * Check a `file.presignUpload` payload.
 */
export function CheckPresignUploadPayload(
  payload: unknown,
): PresignUploadPayload {
  const object = AsObject(payload);

  return {
    docsTypeCode: CheckTypeCode(object.docsTypeCode),
    vars: CheckVars(object.vars),
    fileName: CheckOptionalText(object.fileName, 'fileName', maxNameLength),
  };
}

/**
 * Check a `file.register` payload.
 */
export function CheckRegisterPayload(payload: unknown): RegisterFilePayload {
  const object = AsObject(payload);
  const checksum = object.checksum;

  if (
    checksum !== undefined &&
    (typeof checksum !== 'string' || !checksumPattern.test(checksum))
  ) {
    throw Invalid('checksum', 'checksum must be a lowercase SHA-256 hex');
  }

  return {
    docsTypeCode: CheckTypeCode(object.docsTypeCode),
    key: CheckKey(object.key, 'key'),
    originalName: CheckOptionalText(
      object.originalName,
      'originalName',
      maxNameLength,
    ),
    checksum: checksum as string | undefined,
  };
}

/**
 * Check a `file.findById` payload.
 */
export function CheckFileIdPayload(payload: unknown): FileIdPayload {
  return { fileId: CheckUuid(AsObject(payload).fileId, 'fileId') };
}

/**
 * Check a `file.delete` payload.
 */
export function CheckDeletePayload(payload: unknown): DeleteFilePayload {
  return CheckOneTarget(AsObject(payload));
}

/**
 * Check a `file.moveModelToHistory` payload.
 */
export function CheckMoveModelPayload(
  payload: unknown,
): MoveModelToHistoryPayload {
  const object = AsObject(payload);

  return {
    projectId: CheckUuid(object.projectId, 'projectId'),
    modelId: CheckUuid(object.modelId, 'modelId'),
  };
}

/**
 * Check a `file.deleteModelHistory` payload (the same ids as a move).
 */
export function CheckDeleteModelHistoryPayload(
  payload: unknown,
): DeleteModelHistoryPayload {
  return CheckMoveModelPayload(payload);
}

/**
 * Check a `file.migrateLocal` payload. `sourcePath` is checked again by
 * `StorageService.ResolvePath`.
 */
export function CheckMigrateLocalPayload(
  payload: unknown,
): MigrateLocalFilePayload {
  const object = AsObject(payload);
  const fileName = CheckOptionalText(
    object.fileName,
    'fileName',
    maxNameLength,
  );

  if (fileName === undefined) {
    throw Invalid('fileName', 'fileName is required');
  }

  return {
    runId: CheckUuid(object.runId, 'runId'),
    sourcePath: CheckKey(object.sourcePath, 'sourcePath'),
    docsTypeCode: CheckTypeCode(object.docsTypeCode),
    vars: CheckVars(object.vars),
    fileName,
    originalName: CheckOptionalText(
      object.originalName,
      'originalName',
      maxNameLength,
    ),
  };
}
