# file-service

TCP microservice (port 4004). Owns the files in Cloudflare R2 and the `docs_*` tables in Neon, plus `logs_file_migration`. Read `../../CLAUDE.md`, the root `CLAUDE.md` and `../../docs/database-spec.md` first.

## Responsibilities

- Know where each kind of file goes: `docs_type` → `docs_type_relate` → `docs_folder` (cached in memory for 5 minutes, reloaded when a code is missing).
- List objects, presign downloads and uploads, register objects as `docs_file` rows, delete files.
- Move a model's files from `Model/Current/` to `Model/History/` when a newer model replaces it, and delete them from there for the cleanup job.
- Move local files under `STORAGE_DIR` to R2 for the data migration, with one `logs_file_migration` row per file.

Other services read and write R2 themselves through `ObjectStorageService` (`libs/common`). Large data never goes over TCP: file-service gets keys and ids, never file bytes.

## Message patterns (`filePatterns`)

- `file.list { prefix, continuationToken?, maxKeys? }` → `{ objects[{ key, bytes, lastModified }], nextToken }`. The prefix must start with a folder path.
- `file.resolveKey { docsTypeCode, vars, fileName }` → `{ key, docsTypeCode, folderCode }`. Key = folder path + filled `sub_path_pattern` + file name (`BuildObjectKey`).
- `file.presignDownload { fileId | key, downloadName?, asciiDownloadName? }` → `{ url, expiresAt }`. By id: the type's content type. By key: the object must exist and sit in a folder. `downloadName` sets `Content-Disposition` (`AttachmentDisposition`).
- `file.presignUpload { docsTypeCode, vars, fileName? }` → `{ url, expiresAt, key, contentType, maxBytes }`. The name defaults to `<uuid>.<file_type>`; a given name must have the type's extension. The client must PUT with that content type, then the caller registers the key.
- `file.register { docsTypeCode, key, originalName?, checksum? }` → `DocsFileRecord`. The key must sit in the type's folder with its extension. Over `max_bytes`: the object is deleted and the call fails with `INVALID_FILE` (`details.reason: tooLarge`). Without `checksum` the object is read to compute SHA-256. The same key again returns the existing row.
- `file.findById { fileId }` → `DocsFileRecord`.
- `file.delete { fileId | key }` → `{ key, fileId }`. Deletes the object first, then soft deletes its row (when it has one).
- `file.moveModelToHistory { projectId, modelId }` → `{ fromPrefix, toPrefix, objectCount, fileCount }`. Copies every object under `Model/Current/<projectId>/<modelId>/` to the history folder (`docs_folder.history_folder_id`), updates the rows (key, folder, `history_date`), then deletes the old objects. Calling it again finishes a move that failed halfway.
- `file.deleteModelHistory { projectId, modelId }` → `{ prefix, objectCount, bytes, fileCount }`. Deletes every object under `Model/History/<projectId>/<modelId>/` (also the bundles built at download, which have no row), then soft deletes the `docs_file` rows under it. Only the history folder can be reached. Calling it again finishes a delete that failed halfway. Called by the project-service cleanup job.
- `file.migrateLocal { runId, sourcePath, docsTypeCode, vars, fileName, originalName? }` → `{ status, file }`. Reads `STORAGE_DIR/<sourcePath>` (`StorageService.ResolvePath`), uploads it with the type's content type, registers it, and logs `uploaded`, `skipped` (registered with the same checksum and present) or `failed`. A registered key with another checksum is refused.
- `health.ping`.

## Errors

- Payloads are checked in `files/file-payload-validation.ts`: `INVALID_PAYLOAD` with `details.field`.
- Unknown type code, a key outside the folders, a wrong extension, a bad variable: `INVALID_PAYLOAD`.
- Missing file or object: `NOT_FOUND`.
- An R2 call that fails: `STORAGE_UNAVAILABLE` (the gateway answers 503), with the SDK message in `details.reason`.

## Code layout

- `files/docs-repository.ts`: `docs_type_relate`, `docs_folder`, `docs_file` and `logs_file_migration` through TypeORM entities (`@app/common`); the routes and folders are cached in memory.
- `files/files.service.ts`: list, keys, presign, register, delete, move to history, delete from history; `Storage()` wraps R2 calls.
- `files/file-migration.service.ts`: `MigrateLocal`.
- `files/files.controller.ts`, `file-service.controller.ts` (health).

## Shared code (`libs/common`)

- `object-keys.ts`: `IsUuid`, `IsSafeObjectKey` (ASCII letters, digits, `.`, `_`, `-`, `/`; no empty, `.` or `..` segment; at most 1024 characters), `IsSafeFileName`, `FillSubPath` (`{projectId}`, `{modelId}`, uuids, lower case), `BuildObjectKey`, `BuildObjectPrefix`, `SwapKeyPrefix`.
- `object-storage.service.ts` (`ObjectStorageService`): R2 through the S3 API: put, get (buffer or stream), hash, head, list (one page or all), copy, delete (one or 1000 per request), presigned GET and PUT (`R2_PRESIGN_EXPIRES_SEC`, default 300 s). Checksums only when required (`WHEN_REQUIRED`), so a presigned browser PUT works.
- `entities/` (TypeORM): one entity per table on `AppBaseEntity`, `notDeleted`, `BuildTypeOrmOptions` (`DATABASE_URL`, pool of 5, `synchronize` off). The module imports `TypeOrmModule.forRootAsync` and `forFeature` with the four entities it uses.

## Env

`DATABASE_URL`, `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`, `R2_PRESIGN_EXPIRES_SEC`, `STORAGE_DIR`, `FILE_SERVICE_HOST`, `FILE_SERVICE_PORT`.
