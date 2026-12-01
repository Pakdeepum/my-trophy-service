import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  ClientProxyFactory,
  Transport,
  type ClientProxy,
} from '@nestjs/microservices';
import pg from 'pg';
import { firstValueFrom, timeout } from 'rxjs';
import { GetTcpEndpoint, ModelFileDocsType, ResolveFromCwd } from '@app/common';
import {
  colorSlots,
  filePatterns,
  healthPatterns,
  type ColorSlot,
  type GpxFileSummary,
  type LonLat,
  type MigrateLocalFilePayload,
  type MigrateLocalFileResult,
  type ModelFile,
  type ModelPart,
  type ModelRecord,
  type ProjectRecord,
} from '@app/contracts';
import { ParseFilaments } from '../filaments/filament-catalog.js';
import { WithProjectDefaults } from '../projects/project-defaults.js';

/**
 * One row of the old `db/gpx-files.json`: the file sat at `storedPath`
 * under `STORAGE_DIR` (now the GPX upload has a `docs_file` row).
 */
type GpxFileRecord = Omit<GpxFileSummary, 'fileId' | 'objectKey'> & {
  storedPath: string;
  routePath: LonLat[];
};

/**
 * One column of a bulk insert: its name, its Postgres array element type,
 * how to read it from a row, and whether it is a `text[]` sent as JSON
 * (Postgres cannot unnest an array of arrays).
 */
interface Column<T> {
  name: string;
  type: string;
  value: (row: T) => unknown;
  textArray?: boolean;
}

/**
 * One stored file of a model to upload.
 */
interface ModelFileJob {
  model: ModelRecord;
  file: ModelFile;
}

/**
 * One part of a model, with its position in the stored array.
 */
interface PartRow {
  modelId: string;
  part: ModelPart;
  sortOrder: number;
}

/**
 * One color slot of a project.
 */
interface SlotRow {
  projectId: string;
  slot: ColorSlot;
  filamentId: string;
}

/**
 * One stored file of a model with its `docs_file` id.
 */
interface ModelFileRow {
  modelId: string;
  role: string;
  format: string;
  fileId: string;
}

// The largest model file is about 40 MB; leave room for a slow upload
const fileCallTimeoutMs = 600_000;
const pingTimeoutMs = 5_000;

// Uploads at the same time
const uploadConcurrency = 4;

/**
 * Absolute path of a file under `DB_DIR`.
 */
function DbFile(fileName: string): string {
  return path.join(ResolveFromCwd(process.env.DB_DIR ?? 'db'), fileName);
}

/**
 * Read and parse a JSON file.
 */
async function ReadJson<T>(filePath: string): Promise<T> {
  return JSON.parse(await readFile(filePath, 'utf8')) as T;
}

/**
 * The newest `ready` model of each project.
 */
function NewestReadyModels(models: ModelRecord[]): Map<string, ModelRecord> {
  const newest = new Map<string, ModelRecord>();

  for (const model of models) {
    const current = newest.get(model.projectId);

    if (
      model.status === 'ready' &&
      (!current || current.createdAt < model.createdAt)
    ) {
      newest.set(model.projectId, model);
    }
  }

  return newest;
}

/**
 * Run work on every item, at most `limit` at the same time. Results keep
 * the item order. The first failure stops new work and is thrown.
 */
async function RunLimited<T, R>(
  items: T[],
  limit: number,
  work: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  let next = 0;

  // Each worker takes the next item until none is left
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const index = next++;

      results[index] = await work(items[index]);
    }
  };

  await Promise.all(Array.from({ length: limit }, worker));

  return results;
}

/**
 * Send one message to file-service and wait for the answer.
 */
function SendFile<T>(
  client: ClientProxy,
  pattern: string,
  payload: unknown,
  timeoutMs = fileCallTimeoutMs,
): Promise<T> {
  return firstValueFrom(
    client.send<T>(pattern, payload).pipe(timeout(timeoutMs)),
  );
}

/**
 * Upload and register one local file through file-service.
 */
async function MigrateFile(
  client: ClientProxy,
  payload: MigrateLocalFilePayload,
): Promise<MigrateLocalFileResult> {
  const result = await SendFile<MigrateLocalFileResult>(
    client,
    filePatterns.migrateLocal,
    payload,
  );

  console.log(`${result.status}: ${payload.sourcePath} -> ${result.file.key}`);

  return result;
}

/**
 * Insert rows with one statement (`unnest` of one array per column), so a
 * far-away database needs one round trip. Table and column names are
 * constants of this file. Returns the rows inserted.
 */
async function InsertRows<T>(
  client: pg.ClientBase,
  table: string,
  columns: Column<T>[],
  rows: T[],
  conflict: string,
): Promise<number> {
  if (rows.length === 0) {
    return 0;
  }

  const names = columns.map((column) => column.name).join(', ');
  const selects = columns
    .map((column) =>
      column.textArray
        ? `array(select jsonb_array_elements_text(u.${column.name}))`
        : `u.${column.name}`,
    )
    .join(', ');
  const params = columns
    .map(
      (column, index) =>
        `$${index + 1}::${column.textArray ? 'jsonb' : column.type}[]`,
    )
    .join(', ');
  const values = columns.map((column) =>
    rows.map((row) => {
      const value = column.value(row);

      return column.textArray || column.type === 'jsonb'
        ? JSON.stringify(value)
        : value;
    }),
  );
  const result = await client.query(
    `insert into ${table} (${names})
     select ${selects} from unnest(${params}) as u(${names})
     ${conflict}`,
    values,
  );

  return result.rowCount ?? 0;
}

/**
 * Map of a lookup column to the id, for rows that are not deleted.
 */
async function LoadIds(
  client: pg.ClientBase,
  table: string,
): Promise<Map<string, string>> {
  const result = await client.query<{ code: string; id: string }>(
    `select code, id from ${table} where not is_delete`,
  );

  return new Map(result.rows.map((row) => [row.code, row.id]));
}

/**
 * Rows of a table that are not deleted.
 */
async function CountRows(
  client: pg.ClientBase,
  table: string,
): Promise<number> {
  const result = await client.query<{ count: number }>(
    `select count(*)::int as count from ${table} where not is_delete`,
  );

  return result.rows[0].count;
}

/**
 * Throw with a list when any value is missing from a map.
 */
function RequireIds(
  ids: Map<string, string>,
  codes: string[],
  label: string,
): void {
  const missing = [...new Set(codes)].filter((code) => !ids.has(code));

  if (missing.length > 0) {
    throw new Error(`Unknown ${label}: ${missing.join(', ')}`);
  }
}

/**
 * Write the projects, GPX uploads and models in one transaction. Rows
 * already there are skipped (by id, or by their unique key).
 */
async function InsertTransactions(
  client: pg.ClientBase,
  input: {
    projects: ProjectRecord[];
    gpxFiles: GpxFileRecord[];
    gpxFileIds: Map<string, string>;
    models: ModelRecord[];
    newest: Map<string, ModelRecord>;
    modelFiles: ModelFileRow[];
  },
): Promise<void> {
  const typeIds = await LoadIds(client, 'mst_filament_type');
  const filamentIds = await LoadIds(client, 'mst_filament');
  const slotRows: SlotRow[] = input.projects.flatMap((project) =>
    colorSlots.map((slot) => ({
      projectId: project.id,
      slot,
      filamentId: filamentIds.get(project.colors.filaments[slot]) ?? '',
    })),
  );

  RequireIds(
    typeIds,
    input.projects.map((project) => project.colors.material),
    'materials',
  );
  RequireIds(
    filamentIds,
    input.projects.flatMap((project) =>
      Object.values(project.colors.filaments),
    ),
    'filaments',
  );

  const projectCount = await InsertRows<ProjectRecord>(
    client,
    'trn_project',
    [
      { name: 'id', type: 'uuid', value: (p) => p.id },
      { name: 'name', type: 'text', value: (p) => p.name },
      {
        name: 'area_center_lat',
        type: 'float8',
        value: (p) => p.area.centerLat,
      },
      {
        name: 'area_center_lon',
        type: 'float8',
        value: (p) => p.area.centerLon,
      },
      {
        name: 'area_size_meters',
        type: 'float8',
        value: (p) => p.area.sizeMeters,
      },
      {
        name: 'area_padding_pct',
        type: 'float8',
        value: (p) => p.area.paddingPct,
      },
      { name: 'frame_shape', type: 'text', value: (p) => p.frame.shape },
      { name: 'frame_size_mm', type: 'int', value: (p) => p.frame.sizeMm },
      {
        name: 'terrain_exaggeration_mode',
        type: 'text',
        value: (p) => p.terrain.exaggerationMode,
      },
      {
        name: 'terrain_exaggeration',
        type: 'float8',
        value: (p) => p.terrain.exaggeration,
      },
      {
        name: 'terrain_target_relief_mm',
        type: 'float8',
        value: (p) => p.terrain.targetReliefMm,
      },
      {
        name: 'terrain_min_thickness_mm',
        type: 'float8',
        value: (p) => p.terrain.minThicknessMm,
      },
      {
        name: 'terrain_cell_mm',
        type: 'float8',
        value: (p) => p.terrain.cellMm,
      },
      { name: 'route_width_mm', type: 'float8', value: (p) => p.route.widthMm },
      {
        name: 'buildings_enabled',
        type: 'bool',
        value: (p) => p.buildings.enabled,
      },
      { name: 'buildings_mode', type: 'text', value: (p) => p.buildings.mode },
      { name: 'roads_enabled', type: 'bool', value: (p) => p.roads.enabled },
      {
        name: 'print_nozzle_mm',
        type: 'float8',
        value: (p) => p.print.nozzleMm,
      },
      {
        name: 'filament_type_id',
        type: 'uuid',
        value: (p) => typeIds.get(p.colors.material),
      },
      { name: 'max_colors', type: 'int', value: (p) => p.colors.maxColors },
      {
        name: 'plate_lines',
        type: 'text',
        value: (p) => p.plate.lines,
        textArray: true,
      },
      { name: 'create_date', type: 'timestamptz', value: (p) => p.createdAt },
      { name: 'update_date', type: 'timestamptz', value: (p) => p.updatedAt },
    ],
    input.projects,
    'on conflict (id) do nothing',
  );
  const slotCount = await InsertRows<SlotRow>(
    client,
    'trn_project_filament',
    [
      { name: 'project_id', type: 'uuid', value: (s) => s.projectId },
      { name: 'color_slot', type: 'text', value: (s) => s.slot },
      { name: 'filament_id', type: 'uuid', value: (s) => s.filamentId },
    ],
    slotRows,
    'on conflict (project_id, color_slot) where not is_delete do nothing',
  );
  const gpxCount = await InsertRows<GpxFileRecord>(
    client,
    'trn_gpx_file',
    [
      { name: 'id', type: 'uuid', value: (g) => g.id },
      { name: 'project_id', type: 'uuid', value: (g) => g.projectId },
      {
        name: 'file_id',
        type: 'uuid',
        value: (g) => input.gpxFileIds.get(g.id),
      },
      { name: 'source', type: 'text', value: (g) => g.source },
      { name: 'segment_count', type: 'int', value: (g) => g.segmentCount },
      { name: 'point_count', type: 'int', value: (g) => g.pointCount },
      { name: 'skipped_points', type: 'int', value: (g) => g.skippedPoints },
      {
        name: 'distance_meters',
        type: 'float8',
        value: (g) => g.distanceMeters,
      },
      { name: 'bbox_min_lon', type: 'float8', value: (g) => g.bbox[0] },
      { name: 'bbox_min_lat', type: 'float8', value: (g) => g.bbox[1] },
      { name: 'bbox_max_lon', type: 'float8', value: (g) => g.bbox[2] },
      { name: 'bbox_max_lat', type: 'float8', value: (g) => g.bbox[3] },
      { name: 'route_path', type: 'jsonb', value: (g) => g.routePath },
      { name: 'create_date', type: 'timestamptz', value: (g) => g.uploadedAt },
      { name: 'update_date', type: 'timestamptz', value: (g) => g.uploadedAt },
    ],
    input.gpxFiles,
    'on conflict (id) do nothing',
  );

  // An older model's files are not moved, so it is stored as expired, changed now
  const now = new Date().toISOString();
  const isNewest = (m: ModelRecord): boolean =>
    input.newest.get(m.projectId)?.id === m.id;
  const modelCount = await InsertRows<ModelRecord>(
    client,
    'trn_model',
    [
      { name: 'id', type: 'uuid', value: (m) => m.id },
      { name: 'project_id', type: 'uuid', value: (m) => m.projectId },
      { name: 'config_hash', type: 'text', value: (m) => m.configHash },
      {
        name: 'status',
        type: 'text',
        value: (m) => (isNewest(m) ? m.status : 'expired'),
      },
      { name: 'error_message', type: 'text', value: (m) => m.error ?? null },
      { name: 'triangle_count', type: 'int', value: (m) => m.triangleCount },
      { name: 'stats', type: 'jsonb', value: (m) => m.stats },
      {
        name: 'base_width_mm',
        type: 'float8',
        value: (m) => m.base?.widthMm ?? null,
      },
      {
        name: 'base_depth_mm',
        type: 'float8',
        value: (m) => m.base?.depthMm ?? null,
      },
      {
        name: 'base_height_mm',
        type: 'float8',
        value: (m) => m.base?.heightMm ?? null,
      },
      {
        name: 'base_pocket_floor_mm',
        type: 'float8',
        value: (m) => m.base?.pocketFloorMm ?? null,
      },
      {
        name: 'base_triangle_count',
        type: 'int',
        value: (m) => m.base?.triangleCount ?? null,
      },
      {
        name: 'base_volume_mm3',
        type: 'float8',
        value: (m) => m.base?.volumeMm3 ?? null,
      },
      { name: 'create_date', type: 'timestamptz', value: (m) => m.createdAt },
      {
        name: 'update_date',
        type: 'timestamptz',
        value: (m) => (isNewest(m) ? m.createdAt : now),
      },
    ],
    input.models,
    'on conflict (id) do nothing',
  );
  const partRows: PartRow[] = input.models.flatMap((model) =>
    (model.parts ?? []).map((part, sortOrder) => ({
      modelId: model.id,
      part,
      sortOrder,
    })),
  );
  const partCount = await InsertRows<PartRow>(
    client,
    'trn_model_part',
    [
      { name: 'model_id', type: 'uuid', value: (r) => r.modelId },
      { name: 'role', type: 'text', value: (r) => r.part.role },
      {
        name: 'members',
        type: 'text',
        value: (r) => r.part.members ?? [r.part.role],
        textArray: true,
      },
      { name: 'part_name', type: 'text', value: (r) => r.part.name ?? null },
      { name: 'color_hex', type: 'text', value: (r) => r.part.color },
      {
        name: 'triangle_count',
        type: 'int',
        value: (r) => r.part.triangleCount,
      },
      {
        name: 'volume_mm3',
        type: 'float8',
        value: (r) => r.part.volumeMm3 ?? null,
      },
      { name: 'sort_order', type: 'int', value: (r) => r.sortOrder },
    ],
    partRows,
    'on conflict (model_id, role) where not is_delete do nothing',
  );
  const fileCount = await InsertRows<ModelFileRow>(
    client,
    'trn_model_file',
    [
      { name: 'model_id', type: 'uuid', value: (f) => f.modelId },
      { name: 'role', type: 'text', value: (f) => f.role },
      { name: 'format', type: 'text', value: (f) => f.format },
      { name: 'file_id', type: 'uuid', value: (f) => f.fileId },
    ],
    input.modelFiles,
    'on conflict (model_id, role, format) where not is_delete do nothing',
  );

  console.log(
    `inserted: trn_project ${projectCount}/${input.projects.length}, trn_project_filament ${slotCount}/${slotRows.length}, trn_gpx_file ${gpxCount}/${input.gpxFiles.length}, trn_model ${modelCount}/${input.models.length}, trn_model_part ${partCount}/${partRows.length}, trn_model_file ${fileCount}/${input.modelFiles.length}`,
  );
}

/**
 * Step 4 of `docs/database-spec.md` section 8: the projects, GPX uploads
 * and models of `db/*.json`.
 * - Projects are read through `WithProjectDefaults` first, the same way
 *   project-service reads them, so old rows are stored in today's shape.
 * - The GPX files go to `Model/Current/<projectId>/`, the files of the
 *   newest `ready` model of each project to
 *   `Model/Current/<projectId>/<modelId>/` (through file-service, which
 *   must be running). Every other model is stored as `expired`, with its
 *   parts and no files.
 * - Route files, download bundles and nameplate files are rebuilt when
 *   needed, so they are not moved.
 * It can run again: uploaded files are skipped and rows already there kept.
 */
async function MigrateTransactions(): Promise<void> {
  const connectionString = process.env.DATABASE_URL;

  if (!connectionString) {
    throw new Error('Set DATABASE_URL in .env first.');
  }

  const catalog = ParseFilaments(await ReadJson(DbFile('filaments.json')));
  const catalogById = new Map(
    catalog.filaments.map((filament) => [filament.id, filament]),
  );
  const projects = (
    await ReadJson<ProjectRecord[]>(DbFile('projects.json'))
  ).map((project) => WithProjectDefaults(project, catalogById));
  const gpxFiles = await ReadJson<GpxFileRecord[]>(DbFile('gpx-files.json'));
  const models = await ReadJson<ModelRecord[]>(DbFile('models.json'));
  const projectIds = new Set(projects.map((project) => project.id));
  const orphans = [...gpxFiles, ...models].filter(
    (row) => !projectIds.has(row.projectId),
  );

  if (orphans.length > 0) {
    throw new Error(
      `${orphans.length} GPX or model row(s) point to no project, e.g. ${orphans[0].id}`,
    );
  }

  const newest = NewestReadyModels(models);
  const fileClient = ClientProxyFactory.create({
    transport: Transport.TCP,
    options: GetTcpEndpoint('FILE'),
  });
  const runId = randomUUID();

  try {
    await SendFile(fileClient, healthPatterns.ping, {}, pingTimeoutMs).catch(
      () => {
        throw new Error(
          'file-service does not answer. Start npm run dev:file first.',
        );
      },
    );
    console.log(`file migration run ${runId}`);

    // Uploads first: when the database step fails, a second run skips them
    const gpxFileIds = new Map<string, string>();

    for (const gpx of gpxFiles) {
      const result = await MigrateFile(fileClient, {
        runId,
        sourcePath: gpx.storedPath,
        docsTypeCode: 'GPX',
        vars: { projectId: gpx.projectId },
        fileName: path.posix.basename(gpx.storedPath),
        originalName: gpx.originalName,
      });

      gpxFileIds.set(gpx.id, result.file.id);
    }

    const jobs: ModelFileJob[] = [...newest.values()].flatMap((model) =>
      model.files.map((file) => ({ model, file })),
    );
    const modelFiles = await RunLimited(
      jobs,
      uploadConcurrency,
      async (job) => {
        const result = await MigrateFile(fileClient, {
          runId,
          sourcePath: job.file.path,
          docsTypeCode: ModelFileDocsType(job.file.role, job.file.format),
          vars: { projectId: job.model.projectId, modelId: job.model.id },
          fileName: `${job.file.role}.${job.file.format}`,
        });

        return {
          modelId: job.model.id,
          role: job.file.role,
          format: job.file.format,
          fileId: result.file.id,
        };
      },
    );
    const client = new pg.Client({ connectionString });

    await client.connect();

    try {
      await client.query('begin');
      await InsertTransactions(client, {
        projects,
        gpxFiles,
        gpxFileIds,
        models,
        newest,
        modelFiles,
      });
      await client.query('commit');

      for (const table of [
        'trn_project',
        'trn_project_filament',
        'trn_gpx_file',
        'trn_model',
        'trn_model_part',
        'trn_model_file',
      ]) {
        console.log(`${table}: ${await CountRows(client, table)} in the table`);
      }
    } catch (error) {
      await client.query('rollback').catch(() => undefined);
      throw error;
    } finally {
      await client.end();
    }
  } finally {
    fileClient.close();
  }
}

await MigrateTransactions();
