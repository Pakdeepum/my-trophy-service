# Database spec (Neon PostgreSQL and Cloudflare R2)

- **Status (2026-11-30):**
  - Step 1 done: `0001_init.sql` and `0002_seed_master.sql` applied on Neon.
  - Step 2a done: `npm run migrate:master` copied 43 filaments and 232 wordings; every field compared equal to the JSON files.
  - Step 3 done: file-service (TCP 4004, `apps/file-service/CLAUDE.md`), `ObjectStorageService` and the key helpers in `libs/common` (its first `pg` `DatabaseService` was removed at 5a). Checked against Neon and R2: presigned upload and download, register, list, migrate (uploaded, then skipped; a missing file logged as failed), move to history, delete.
  - Step 2b done: `npm run migrate:master-files` uploaded the 15 base STLs and 3 landmark STLs and wrote `mst_base` (15) and `mst_landmark_model` (3). Every field, size and SHA-256 compared equal to the local files; a second run skipped all 18.
  - Step 4 done: `npm run migrate:transactions` uploaded 10 GPX files and the 77 files of the 10 newest models (566 MB), and wrote `trn_project` 10, `trn_project_filament` 120, `trn_gpx_file` 10, `trn_model` 209 (10 `ready`, 199 `expired`), `trn_model_part` 704, `trn_model_file` 77. Every project (read through `WithProjectDefaults`), GPX row, model, part and file compared equal to the JSON and the local files; all 87 objects found in R2; a second run skipped everything.
  - Step 5 is split by feature (a split by layer did not work: a row that points to `docs_file` needs its file on R2 at the same time):
    - 5a (done): TypeORM entities of every table (`libs/common/src/entities/`), file-service on entities, filaments, wordings and landmark models on Neon, landmark STLs on R2 (gateway upload, model-service check and generation, terrain-service layer). The JSON filament and wording repositories were removed.
    - 5b (done 2026-12-01, tested by the user): projects and GPX uploads on Neon (`TypeOrmProjectRepository`: one joined read, create in one transaction, updates lock the project row with `FOR UPDATE OF p` instead of the in-memory `RunSerialized`); the gateway uploads the GPX to R2 under a project id it picks and registers it; project-service reads it from R2; the route JSON (`ROUTE_JSON`) and the nameplate files (`PLATE_*`) are in R2, written and read by project-service, terrain-service, model-service and the gateway. Their keys come from `file.resolveKey`. Checked through the API on Neon and R2: list and fields equal to the JSON, a PATCH of a slot and back, a building layer (route JSON written), a nameplate download, one GPX upload (project "5b upload test", soft deleted afterwards; its GPX object and `docs_file` row stay).
    - 5c (done 2026-12-01, waiting for the user's test): models on Neon (`TypeOrmModelRepository`: model, parts and files in one read and one transaction; a file's key comes from its `docs_file` row, so it follows a move). model-service puts the model files in R2 (`Model/Current/<projectId>/<modelId>/<role>.<format>`, keys from `file.resolveKey` by `MODEL_*` type, at most 4 uploads at once) and registers each one with its SHA-256; a failed step deletes what it put. After a save, project-service moves the project's other models with files in `Current` to `History` in the background (`file.moveModelToHistory`; a failed move is tried again at the next save). The files built at download (`parts-<key>.zip`, `scene-<key>.glb`) sit in the model's folder in R2 (no `docs_file` rows), so they move with it. Downloads stream from R2; an `expired` model answers 410 `MODEL_EXPIRED`, and the frontend shows `generate.expired` without the preview and downloads. The cleanup job (15 days in `History`, then `expired`) is not built yet (scaling-plan 4.8). Checked through the API: all 209 models equal to `db/models.json` (stats compared without key order: `jsonb` sorts keys), downloads from `Current` and `History` (also a ZIP built before the move), 410 for an expired model, and one generation on project "Moat" (9 files in R2, the older model moved to `History`).
  - Steps 6–7 (done 2026-12-01): every JSON id is in Neon, and the 105 migrated files are equal (bytes and SHA-256) on the local disk, in `logs_file_migration`, in `docs_file` and in R2. `db/` and `storage/` `bases`, `gpx`, `landmark-models`, `models`, `routes` and `plates` were zipped outside the repository (every entry checked by SHA-256), then deleted. The files of the `expired` models exist only in that zip.
  - Cleanup job for the models in `Model/History/` (2026-12-01, section 3.5): 3 days by `MODEL_HISTORY_RETENTION_DAYS`, dry run until `MODEL_CLEANUP_DRY_RUN=false`.
- **Scope:** the tables for the data the system has today (`db/*.json`), the file registry for R2, and the move of the old data. Tables for users, orders, payments, banners and statistics come with their phase (section 9).
- **Related:** `docs/scaling-plan.md` 4.5 (R2), 4.6 (Neon), 4.8 (file cleanup), 4.17 (statistics). `MyTrophy/docs/plan-shop-admin.md` (users, orders, payment).

## 1. Decisions (2026-11-30)

| Topic | Choice |
|---|---|
| Database | Neon PostgreSQL. Services use the pooled URL (`DATABASE_URL`); migrations use the direct URL (`DATABASE_DIRECT_URL`). |
| Driver | TypeORM entities (`typeorm`, `@nestjs/typeorm`) for the services, decided 2026-11-30 at step 5a (it replaced `pg` with plain SQL). Entities only map the tables: `synchronize` is off. The one-time migration scripts keep plain `pg`. |
| Migrations | Numbered SQL files in `database/migrations/`, run by `npm run db:migrate` (section 7). They stay the only source of the schema. |
| Files | Cloudflare R2, bucket `my-trophy`, private. |
| File access | Each service reads and writes R2 itself through `ObjectStorageService` (`libs/common`). The new file-service owns the `docs_*` tables and does list, presigned URLs, delete, the move to history and the file migration. Large data never goes over TCP. |
| Caches | `grids/`, `buildings/`, `roads/`, `waterways/`, `wikidata/` and `tile-cache/` stay on the local disk. They are not moved to R2 and not migrated. |
| Old models | Only the newest `ready` model of each project moves to R2. The others become `expired` (their files are not migrated). |
| Filament ids | uuid primary key. The old string id (`bambu-pla-basic-jade-white`) is kept as `mst_filament.code`. The API keeps sending the code, so the frontend does not change. |
| `create_by`, `update_by` | Nullable uuid. The foreign key to `u_user` comes with the users phase. Migrated rows have null. |

## 2. Conventions

**Names:** every table and column name is snake_case.

**Prefixes:**

| Prefix | Holds |
|---|---|
| `mst_` | Master data (filaments, base trays, landmark models) |
| `trn_` | 3D model transactions (projects, GPX uploads, models) |
| `order_` | Orders. An order is made after a `trn_` project is confirmed for purchase. |
| `payment_` | Money: payments, refunds, gateway events |
| `u_` | Users and their logins |
| `form_` | Frontend data: banners, labels (wordings) |
| `docs_` | Files: file types, R2 folders, stored files |
| `logs_` | Tracking and data for reports |

**Base columns:** every table has these, after its own columns:

| Column | Type | Rule |
|---|---|---|
| `id` | `uuid` | Primary key, `default gen_random_uuid()`. Every id is a uuid. |
| `is_delete` | `boolean` | `default false`. Soft delete. |
| `is_active` | `boolean` | `default true`. Enabled or disabled (for example a filament no longer sold). |
| `create_by` | `uuid` | Nullable. The user who created the row. |
| `create_date` | `timestamptz` | `default now()`. |
| `update_by` | `uuid` | Nullable. The user who last changed the row. |
| `update_date` | `timestamptz` | `default now()`. Set on every update by the trigger `set_update_date()`. |

**Soft delete:**
- A delete sets `is_delete = true`. Rows are never removed with `DELETE`.
- Every read filters `not is_delete`.
- Unique keys are partial unique indexes `where not is_delete`, so a deleted row does not block a new one with the same code.
- Foreign keys use the default `no action`: a referenced row cannot be removed, which never happens with soft delete.

**Values:**
- Times are `timestamptz`, stored in UTC.
- Settings and geometry are `double precision` (JavaScript numbers). Counts are `integer`, bytes `bigint`.
- A small fixed set of values (shapes, slots, roles) is `text` with a `check` constraint. The lists mirror `libs/contracts`; a change to a list there needs a new migration.
- `jsonb` only for data that is read and written as a whole and never queried: `trn_gpx_file.route_path`, `trn_model.stats`.

**Ownership:** each service writes only its own tables (scaling-plan 4.6). Others may hold a foreign key to them.

| Owner | Tables |
|---|---|
| project-service | `mst_*`, `trn_*`, `form_*`, the statistics `logs_*` (section 9) |
| file-service | `docs_*`, `logs_file_migration` |
| `npm run db:migrate` | `logs_db_migration` |

## 3. docs_* (files)

### 3.1 docs_type

Kind of file.

| Column | Type | Note |
|---|---|---|
| `code` | `text` | Unique, for example `MODEL_PART_STL` |
| `name` | `text` | |
| `file_type` | `text` | Extension without the dot, for example `stl` |
| `content_type` | `text` | MIME type, for example `model/stl` |
| `max_bytes` | `bigint` | Upload limit; null when the file is not an upload |

Rows (`0002_seed_master.sql`):

| Code | File type | Max | Folder and sub path |
|---|---|---|---|
| `GPX` | gpx | 20 MB | `Model/Current/{projectId}/` |
| `ROUTE_JSON` | json | | `Model/Current/{projectId}/` |
| `MODEL_PART_STL` | stl | | `Model/Current/{projectId}/{modelId}/` |
| `MODEL_BASE_STL` | stl | | same |
| `MODEL_BASE_3MF` | 3mf | | same |
| `MODEL_3MF` | 3mf | | same |
| `MODEL_PIECE_STL` | stl | | same |
| `MODEL_PARTS_ZIP` | zip | | same |
| `MODEL_BUNDLE_ZIP` | zip | | same (built at download) |
| `MODEL_SCENE_GLB` | glb | | same (built at download) |
| `PLATE_3MF` | 3mf | | `Model/Current/{projectId}/plate/` |
| `PLATE_STL` | stl | | same |
| `BASE_STL` | stl | | `Base/bases/` |
| `LANDMARK_STL` | stl | 30 MB | `Base/landmark-models/` |

### 3.2 docs_folder

Folder (key prefix) in the bucket.

| Column | Type | Note |
|---|---|---|
| `code` | `text` | Unique |
| `name` | `text` | |
| `parent_id` | `uuid` | `docs_folder`, null for a top folder |
| `path` | `text` | Unique. Full prefix ending with `/`, for example `Model/Current/` |
| `history_folder_id` | `uuid` | `docs_folder`. Where files go when they are no longer used. |
| `retention_days` | `integer` | Files are deleted this many days after `history_date`. Null: never. |

Rows:

| Code | Path | Parent | History folder | Retention |
|---|---|---|---|---|
| `BASE` | `Base/` | | | |
| `MODEL` | `Model/` | | | |
| `MODEL_CURRENT` | `Model/Current/` | `MODEL` | `MODEL_HISTORY` | |
| `MODEL_HISTORY` | `Model/History/` | `MODEL` | | 15 days (seeded; the cleanup job uses `MODEL_HISTORY_RETENTION_DAYS`, 3 days) |
| `DOCS` | `Docs/` | | | |

`Docs/` is for documents later. No file type uses it yet.

### 3.3 docs_type_relate

Which folder each file type goes to.

| Column | Type | Note |
|---|---|---|
| `docs_type_id` | `uuid` | `docs_type`. Unique: one folder per type. |
| `docs_folder_id` | `uuid` | `docs_folder` |
| `sub_path_pattern` | `text` | Path under the folder, with `{projectId}` and `{modelId}`. Empty for none. |

The sub path is here, not on the folder, because one folder holds files of different depths: the GPX sits at `{projectId}/`, the model files at `{projectId}/{modelId}/`.

### 3.4 docs_file

One object in R2 that a record points to.

| Column | Type | Note |
|---|---|---|
| `docs_type_id` | `uuid` | `docs_type` |
| `docs_folder_id` | `uuid` | `docs_folder`. Changes when the file moves to history. |
| `object_key` | `text` | Unique. Full key in the bucket. |
| `original_name` | `text` | The client's file name of an upload, for display only. Never part of the key. |
| `bytes` | `bigint` | |
| `checksum` | `text` | SHA-256, 64 lowercase hex characters |
| `history_date` | `timestamptz` | When the file moved to history. The retention counts from it. |

### 3.5 Keys and the move to history

**Key** = folder `path` + `sub_path_pattern` (filled in) + file name. The file name never comes from the client:

| Type | File name | Example key |
|---|---|---|
| `GPX` | `<uuid>.gpx`: a new random uuid (the gateway upload, or `file.presignUpload`); a migrated file keeps its stored name | `Model/Current/<projectId>/<uuid>.gpx` |
| `ROUTE_JSON` | `route.json` | `Model/Current/<projectId>/route.json` |
| Model files | `<role>.<format>`, as today | `Model/Current/<projectId>/<modelId>/body.stl` |
| `MODEL_BUNDLE_ZIP`, `MODEL_SCENE_GLB` | `parts-<key>.zip`, `scene-<key>.glb`, as today | `Model/Current/<projectId>/<modelId>/scene-<key>.glb` |
| `PLATE_*` | `<key>-<file>`, as today | `Model/Current/<projectId>/plate/<key>-plate.3mf` |
| `BASE_STL` | `mytrophy-base-<shape>-<size>mm.stl` | `Base/bases/mytrophy-base-square-100mm.stl` |
| `LANDMARK_STL` | `<uuid>.stl`, the same rule | `Base/landmark-models/<uuid>.stl` |

The key of a landmark model is in the config hash and the building layer id. The move from `landmark-models/<uuid>.stl` to `Base/landmark-models/<uuid>.stl` (step 5a) therefore marks the newest model of every project with buildings on and a landmark model in its area as outdated; it is generated again (decided 2026-11-30: long-term use first).

**Registered and computed files:**
- A file that a record points to has a `docs_file` row: the GPX, the stored model files, the standalone bases and the landmark models.
- Files built from other data have a type and a folder but no `docs_file` row: the route JSON, the download bundles and the nameplate files. Their key is computed (`file.resolveKey`), the service that builds them writes and deletes them in R2 itself, and they move or go with their prefix. Readers check the keys with patterns in `libs/common` (`routeFilePathPattern`, `IsProjectGpxKey`, `IsProjectPlateKey`).

**Move to history:**
- When a new model of a project is saved as `ready`, the older models of that project move from `Model/Current/` to `Model/History/` (the folder's `history_folder_id`).
- R2 has no move: each object is copied to the new key, then the old key is deleted. `docs_file.object_key`, `docs_folder_id` and `history_date` change in the same step.
- The whole prefix `{projectId}/{modelId}/` moves, so the computed bundle files go with it.
- The GPX and the route JSON stay in `Current` (scaling-plan 4.8: never removed).
- Only the newest nameplate variant of a project is kept, as today; an older one is deleted, not moved.

**Cleanup job** (scaling-plan 4.8, built 2026-12-01 for the models in history): project-service `ModelCleanupService`, 1 minute after the start and daily at 03:00 Bangkok time.
- It finds the `ready` models whose `trn_model_file` rows all point to `Model/History/` with a `history_date` older than `MODEL_HISTORY_RETENTION_DAYS` (env, default 3; the user changed it from 15). The newest `ready` model of a project is never taken.
- For each: `file.deleteModelHistory` deletes every object under `Model/History/<projectId>/<modelId>/` (also the bundles without rows) and soft deletes the `docs_file` rows; then one transaction soft deletes the `trn_model_file` rows and sets `status` to `expired`. A failed step is done again by the next run.
- `MODEL_CLEANUP_DRY_RUN` (on unless `false`) only logs what would be deleted.
- `docs_folder.retention_days` is not read yet.

## 4. mst_* (master data)

### 4.1 mst_filament_brand

| Column | Type | Note |
|---|---|---|
| `code` | `text` | Unique. The prefix of the filament codes, for example `bambu` |
| `name` | `text` | For example `Bambu Lab` |

### 4.2 mst_filament_type

| Column | Type | Note |
|---|---|---|
| `code` | `text` | Unique. `pla` or `petg` (`FilamentMaterial`) |
| `name` | `text` | `PLA`, `PETG` |

### 4.3 mst_filament

| Column | Type | Note |
|---|---|---|
| `code` | `text` | Unique. The old string id, kebab-case, at most 64 characters. Never changes once used. |
| `filament_brand_id` | `uuid` | `mst_filament_brand` |
| `filament_type_id` | `uuid` | `mst_filament_type` |
| `product_line` | `text` | Was `group`, for example `PLA Basic` |
| `color_name` | `text` | Was `name`, for example `Jade White` |
| `vendor_code` | `text` | Was `code`, the maker's code, for example `10201`. Nullable. |
| `hex` | `text` | `#rrggbb` |
| `sort_order` | `integer` | Picker order (`0003_filament_sort_order.sql`): the position in the seed, which lists colors by color family. Default 1000000 (after the seed). |

- `is_active = false` was `available: false`: hidden from the picker; projects that use it keep it.
- The seed merge on start stays as today (scaling-plan 4.6): a seed entry replaces the row with the same `code`, as an upsert. It stops when admins can edit filaments (shop plan phase 5).

### 4.4 mst_base

The 15 standalone base trays (was `storage/bases/bases.json`).

| Column | Type | Note |
|---|---|---|
| `frame_shape` | `text` | Unique with `size_mm` |
| `size_mm` | `integer` | 100, 150, 200 |
| `rim_width_mm` | `double precision` | |
| `width_mm`, `depth_mm`, `height_mm`, `pocket_floor_mm` | `double precision` | |
| `triangle_count` | `integer` | |
| `volume_mm3` | `double precision` | |
| `pipeline_version` | `integer` | `modelPipelineVersion` the file was built with |
| `stl_file_id` | `uuid` | `docs_file` (`BASE_STL`) |

`npm run build:bases` writes the files and then updates these rows and the files in R2.

### 4.5 mst_landmark_model

Was `db/landmark-models.json`. The id stays the same.

| Column | Type | Note |
|---|---|---|
| `name` | `text` | |
| `wikidata` | `text` | QID or null |
| `osm_id` | `text` | `way/<id>` or `relation/<id>`; null for a model placed on a point (0004) |
| `point_lon`, `point_lat` | `double precision` | Was `point` |
| `rotation_deg` | `integer` | 0–359 |
| `stl_file_id` | `uuid` | `docs_file` (`LANDMARK_STL`). The file name and bytes live there. |
| `triangle_count` | `integer` | |
| `size_x_units`, `size_y_units`, `size_z_units` | `double precision` | Was `sizeUnits` |

## 5. trn_* (projects and models)

### 5.1 trn_project

Was `db/projects.json`. The id stays the same. The nested settings become columns.

| Column | Type | Was |
|---|---|---|
| `name` | `text` | `name` |
| `area_center_lat`, `area_center_lon`, `area_size_meters`, `area_padding_pct` | `double precision` | `area.*` |
| `frame_shape` | `text` | `frame.shape` |
| `frame_size_mm` | `integer` | `frame.sizeMm` |
| `terrain_exaggeration_mode` | `text` | `terrain.exaggerationMode` |
| `terrain_exaggeration`, `terrain_target_relief_mm`, `terrain_min_thickness_mm`, `terrain_cell_mm` | `double precision` | `terrain.*` |
| `route_width_mm` | `double precision` | `route.widthMm` |
| `buildings_enabled` | `boolean` | `buildings.enabled` |
| `buildings_mode` | `text` | `buildings.mode` |
| `roads_enabled` | `boolean` | `roads.enabled` |
| `print_nozzle_mm` | `double precision` | `print.nozzleMm` |
| `filament_type_id` | `uuid` | `colors.material`, as `mst_filament_type` |
| `max_colors` | `integer` | `colors.maxColors` |
| `plate_lines` | `text[]` | `plate.lines` |
| `create_date`, `update_date` | | `createdAt`, `updatedAt` |

`gpxFileId` is not a column: the GPX row points to the project (5.3).

### 5.2 trn_project_filament

One row per color slot (was `colors.filaments`).

| Column | Type | Note |
|---|---|---|
| `project_id` | `uuid` | `trn_project`. Unique with `color_slot`. |
| `color_slot` | `text` | One of the 12 `colorSlots` |
| `filament_id` | `uuid` | `mst_filament` |

A slot change updates `filament_id` in place.

### 5.3 trn_gpx_file

Was `db/gpx-files.json`. The id stays the same. One per project.

| Column | Type | Was |
|---|---|---|
| `project_id` | `uuid` | `projectId`. Unique. |
| `file_id` | `uuid` | `storedPath`, `originalName` and `bytes`, now in `docs_file` (`GPX`) |
| `source` | `text` | `track` or `route` |
| `segment_count`, `point_count`, `skipped_points` | `integer` | |
| `distance_meters` | `double precision` | |
| `bbox_min_lon`, `bbox_min_lat`, `bbox_max_lon`, `bbox_max_lat` | `double precision` | `bbox` |
| `route_path` | `jsonb` | `routePath`, `[lon, lat][]` (at most 5000 points) |
| `create_date` | | `uploadedAt` |

A new project writes its `trn_project` row, its 12 `trn_project_filament` rows and its `trn_gpx_file` row in one transaction. `route_path` is left out of the project reads (`select: false` on the entity) and read only for the route and its export.

### 5.4 trn_model

Was `db/models.json`. The id stays the same.

| Column | Type | Was |
|---|---|---|
| `project_id` | `uuid` | `projectId` |
| `config_hash` | `text` | `configHash` |
| `status` | `text` | `status`: `ready`, `failed`, and the new `expired` (files deleted, scaling-plan 4.8) |
| `error_message` | `text` | `error` |
| `triangle_count` | `integer` | `triangleCount` |
| `stats` | `jsonb` | `stats` (`ModelStats`), as is |
| `base_width_mm`, `base_depth_mm`, `base_height_mm`, `base_pocket_floor_mm`, `base_volume_mm3` | `double precision` | `base.*`, null before P6 |
| `base_triangle_count` | `integer` | `base.triangleCount` |
| `create_date` | | `createdAt` |

### 5.5 trn_model_part

Was `models[].parts`.

| Column | Type | Was |
|---|---|---|
| `model_id` | `uuid` | `trn_model`. Unique with `role`. |
| `role` | `text` | `role` |
| `members` | `text[]` | `members`; `[role]` for parts from before P5.3 |
| `part_name` | `text` | `name`, null before nameplate N5 |
| `color_hex` | `text` | `color` |
| `triangle_count` | `integer` | `triangleCount` |
| `volume_mm3` | `double precision` | `volumeMm3`, null when missing |
| `sort_order` | `integer` | The position in the stored array |

### 5.6 trn_model_file

Was `models[].files`.

| Column | Type | Was |
|---|---|---|
| `model_id` | `uuid` | `trn_model`. Unique with `role` and `format`. |
| `role` | `text` | `role` |
| `format` | `text` | `format` |
| `file_id` | `uuid` | `path` and `bytes`, now in `docs_file` |

An `expired` model has no `trn_model_file` rows left (they are soft deleted with the files).

In the API the file is `ModelFile { role, format, path, fileId, bytes }`: `path` is the `docs_file.object_key` (since step 5c an R2 key, not a storage path) and `fileId` the `docs_file` id. The files built at download have no rows.

## 6. form_* and logs_*

### 6.1 form_wording

Was `db/wordings.json`.

| Column | Type | Note |
|---|---|---|
| `wording_key` | `text` | Unique |
| `text_th` | `text` | |
| `text_en` | `text` | |

The seed merge on start becomes `insert ... on conflict do nothing` (scaling-plan Phase 3), so existing values are never overwritten.

### 6.2 logs_file_migration

One local file handled by a file migration run.

| Column | Type | Note |
|---|---|---|
| `run_id` | `uuid` | One id per run |
| `source_path` | `text` | Path under `storage/` |
| `docs_file_id` | `uuid` | `docs_file`, when registered |
| `object_key` | `text` | |
| `bytes` | `bigint` | |
| `checksum` | `text` | SHA-256 of the local file |
| `status` | `text` | `uploaded`, `skipped` (already in R2 with the same checksum), `failed` |
| `error_message` | `text` | |

### 6.3 logs_db_migration

One applied migration file. Created by `npm run db:migrate` itself.

| Column | Type | Note |
|---|---|---|
| `file_name` | `text` | Unique, for example `0001_init.sql` |
| `checksum` | `text` | SHA-256 of the file when it ran |

## 7. Migrations

- Files: `database/migrations/NNNN_<name>.sql`, run in name order.
  - `0001_init.sql`: every table of sections 3–6, the indexes and the `update_date` triggers.
  - `0002_seed_master.sql`: the fixed rows: `docs_type`, `docs_folder`, `docs_type_relate`, `mst_filament_type`, `mst_filament_brand`.
  - `0003_filament_sort_order.sql`: `mst_filament.sort_order`.
- **Entities** (`libs/common/src/entities/`): one class per table (`DocsFileEntity`, `MstFilamentEntity`, `TrnProjectEntity`, …) on `AppBaseEntity` (the base columns). Properties are lowerCamelCase with the snake_case column name set on each `@Column`; foreign keys are a uuid column plus an optional `@ManyToOne` relation on the same column. `notDeleted` is the soft delete filter of every read. `BuildTypeOrmOptions` connects with `DATABASE_URL` (pool of 5), registers `allEntities`, and never changes the schema. A schema change needs both a new SQL file and the entity change.
- `npm run db:migrate` (`scripts/db-migrate.mjs`) applies each file not applied yet, in its own transaction, and records it in `logs_db_migration`.
- Never edit a file that ran on any database. The runner stops when an applied file changed. Add a new numbered file instead.
- The deploy job runs the migrations before the new containers start (scaling-plan 4.9).

## 8. Moving the old data

In this order. Each step is a script that can run again: it skips rows and files that are already there.

1. **Schema:** `npm run db:migrate` (section 7).
2. **Master data** (from `db/` and `storage/bases/`):
   - `mst_filament` from `db/filaments.json`: a new uuid each, the old id as `code`, brand by name, type by material, `available: false` as `is_active = false`. An unknown brand or material stops the run.
   - `form_wording` from `db/wordings.json`.
   - These two run as step 2a (`npm run migrate:master`, `apps/project-service/src/migration/migrate-master.ts`): one transaction, one insert per table, `on conflict do nothing`.
   - The two below need file uploads, so they run after file-service (step 3) as step 2b (`npm run migrate:master-files`, `apps/project-service/src/migration/migrate-master-files.ts`, with file-service running). It refuses to run when `bases.json` was built with another `baseGeometry`.
   - `mst_base` from `storage/bases/bases.json`, and the 15 STLs to `Base/bases/`.
   - `mst_landmark_model` from `db/landmark-models.json`, and the STLs to `Base/landmark-models/`.
3. **Files** (file-service): uploads each file with its checksum, registers `docs_file`, and writes one `logs_file_migration` row per file.
4. **Transactions:**
   - `trn_project` and `trn_project_filament` from `db/projects.json`. Old rows are read through `WithProjectDefaults` first, the same way project-service reads them today, so they are stored in the current shape.
   - `trn_gpx_file` from `db/gpx-files.json`, with the GPX file in `Model/Current/<projectId>/`.
   - `trn_model`, `trn_model_part` and `trn_model_file` from `db/models.json`. The newest `ready` model of each project gets its files in `Model/Current/<projectId>/<modelId>/`. Every other model becomes `expired`, with its parts but no files (its `update_date` is the migration time).
   - Run as `npm run migrate:transactions` (`apps/project-service/src/migration/migrate-transactions.ts`, file-service running, 4 uploads at a time). Route files, download bundles (`parts-<key>.zip`, `scene-<key>.glb`) and nameplate files are not moved: they are rebuilt when needed.
   - Stored values stay as they were where `WithProjectDefaults` does not change them, for example `terrain_min_thickness_mm` 5.5 of old projects (model-service lifts it to 7.4).
5. **Services:** every service reads and writes Neon and R2 (the repositories of project-service, `ObjectStorageService` for every storage access). The caches stay on the local disk.
6. **Check:** row counts per table against the JSON files, and the R2 objects (key, bytes, checksum) against `logs_file_migration`.
7. **Local files:** a zip backup of `db/` and `storage/` outside the repository, then, after the user agrees, the migrated files are deleted from `storage/` and `db/`. `tile-cache/` and the other caches stay.

## 9. Later tables

Designed when their phase starts. Their names follow the prefixes of section 2.

- **Statistics:** the tables of scaling-plan 4.17 are named with `logs_`: `logs_external_calls_daily`, `logs_generation_job`, `logs_usage_event`, `logs_system_daily`. Created with the code that writes them (scaling-plan 4.19 step 11).
- **Users:** `u_*` (shop plan phase 3). Then `create_by` and `update_by` get a foreign key to the user table.
- **Banners:** `form_banner` (shop plan phase 5).
- **Packages, orders, print queue, points:** `order_*` (shop plan phases 6–8).
- **Payments:** `payment_*` (shop plan phase 7, scaling-plan 4.18).
- **Documents:** types and files in `Docs/` when needed.

## 10. Environment

| Key | Used by | Note |
|---|---|---|
| `DATABASE_URL` | Services | Neon pooled connection string |
| `DATABASE_DIRECT_URL` | `npm run db:migrate` | Neon direct connection string |
| `R2_ACCOUNT_ID` | Every service that touches files | The endpoint is `https://<account id>.r2.cloudflarestorage.com` |
| `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | same | API token limited to the bucket |
| `R2_BUCKET` | same | `my-trophy` |
| `R2_PRESIGN_EXPIRES_SEC` | file-service | 300 (scaling-plan 4.5) |
| `MODEL_HISTORY_RETENTION_DAYS` | project-service (cleanup job) | Days a replaced model stays in `Model/History/`; whole number, at least 1, default 3 |
| `MODEL_CLEANUP_DRY_RUN` | project-service (cleanup job) | On unless `false`: the job only logs what it would delete |
