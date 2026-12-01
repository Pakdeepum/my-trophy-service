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
import { GetTcpEndpoint, ResolveFromCwd } from '@app/common';
import {
  baseGeometry,
  filePatterns,
  frameShapes,
  frameSizesMm,
  healthPatterns,
  type FrameShape,
  type FrameSizeMm,
  type LandmarkModelRecord,
  type MigrateLocalFilePayload,
  type MigrateLocalFileResult,
} from '@app/contracts';

/**
 * One base of `storage/bases/bases.json` (written by `npm run build:bases`).
 */
interface BaseIndexEntry {
  file: string;
  shape: FrameShape;
  sizeMm: FrameSizeMm;
  widthMm: number;
  depthMm: number;
  heightMm: number;
  pocketFloorMm: number;
  triangleCount: number;
  volumeMm3: number;
}

/**
 * `storage/bases/bases.json`.
 */
interface BaseIndex {
  pipelineVersion: number;
  base: Record<string, unknown>;
  bases: BaseIndexEntry[];
}

/**
 * A base with the `docs_file` id of its uploaded STL.
 */
interface BaseRow extends BaseIndexEntry {
  pipelineVersion: number;
  fileId: string;
}

/**
 * A landmark model with the `docs_file` id of its uploaded STL.
 */
interface LandmarkRow {
  record: LandmarkModelRecord;
  fileId: string;
}

// One upload of a large STL over a slow link fits well inside this
const fileCallTimeoutMs = 120_000;
const pingTimeoutMs = 5_000;

/**
 * Absolute path of a file under `STORAGE_DIR` or `DB_DIR`.
 */
function DataFile(
  envKey: string,
  fallback: string,
  ...parts: string[]
): string {
  return path.join(ResolveFromCwd(process.env[envKey] ?? fallback), ...parts);
}

/**
 * Read and parse a JSON file.
 */
async function ReadJson<T>(filePath: string): Promise<T> {
  return JSON.parse(await readFile(filePath, 'utf8')) as T;
}

/**
 * The base index. It must hold every shape and size once, and its base
 * geometry must equal the current `baseGeometry` (else the STLs are out of
 * date: run `npm run build:bases` first).
 */
async function ReadBases(): Promise<BaseIndex> {
  const index = await ReadJson<BaseIndex>(
    DataFile('STORAGE_DIR', 'storage', 'bases', 'bases.json'),
  );
  const stale = Object.entries(baseGeometry).filter(
    ([key, value]) => JSON.stringify(index.base[key]) !== JSON.stringify(value),
  );

  if (stale.length > 0) {
    throw new Error(
      `storage/bases is out of date (${stale.map(([key]) => key).join(', ')}). Run npm run build:bases first.`,
    );
  }

  const expected = frameShapes.flatMap((shape) =>
    frameSizesMm.map((sizeMm) => `${shape}-${sizeMm}`),
  );
  const found = index.bases.map((base) => `${base.shape}-${base.sizeMm}`);

  if (
    found.length !== expected.length ||
    !expected.every((key) => found.includes(key))
  ) {
    throw new Error(
      `storage/bases/bases.json must hold every shape and size once (found ${found.length})`,
    );
  }

  return index;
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
 * Insert the bases into `mst_base`. A shape and size already there is
 * skipped. Returns the rows inserted.
 */
async function InsertBases(
  client: pg.ClientBase,
  bases: BaseRow[],
): Promise<number> {
  const result = await client.query(
    `insert into mst_base
       (frame_shape, size_mm, rim_width_mm, width_mm, depth_mm, height_mm,
        pocket_floor_mm, triangle_count, volume_mm3, pipeline_version, stl_file_id)
     select * from unnest(
       $1::text[], $2::int[], $3::float8[], $4::float8[], $5::float8[], $6::float8[],
       $7::float8[], $8::int[], $9::float8[], $10::int[], $11::uuid[]
     )
     on conflict (frame_shape, size_mm) where not is_delete do nothing`,
    [
      bases.map((base) => base.shape),
      bases.map((base) => base.sizeMm),
      bases.map((base) => baseGeometry.rimWidthMm[base.sizeMm]),
      bases.map((base) => base.widthMm),
      bases.map((base) => base.depthMm),
      bases.map((base) => base.heightMm),
      bases.map((base) => base.pocketFloorMm),
      bases.map((base) => base.triangleCount),
      bases.map((base) => base.volumeMm3),
      bases.map((base) => base.pipelineVersion),
      bases.map((base) => base.fileId),
    ],
  );

  return result.rowCount ?? 0;
}

/**
 * Insert the landmark models into `mst_landmark_model`, keeping their ids
 * and dates. An id already there is skipped. Returns the rows inserted.
 */
async function InsertLandmarks(
  client: pg.ClientBase,
  landmarks: LandmarkRow[],
): Promise<number> {
  const records = landmarks.map((landmark) => landmark.record);
  const result = await client.query(
    `insert into mst_landmark_model
       (id, name, wikidata, osm_id, point_lon, point_lat, rotation_deg, stl_file_id,
        triangle_count, size_x_units, size_y_units, size_z_units, create_date, update_date)
     select * from unnest(
       $1::uuid[], $2::text[], $3::text[], $4::text[], $5::float8[], $6::float8[],
       $7::int[], $8::uuid[], $9::int[], $10::float8[], $11::float8[], $12::float8[],
       $13::timestamptz[], $14::timestamptz[]
     )
     on conflict (id) do nothing`,
    [
      records.map((record) => record.id),
      records.map((record) => record.name),
      records.map((record) => record.wikidata),
      records.map((record) => record.osmId),
      records.map((record) => record.point[0]),
      records.map((record) => record.point[1]),
      records.map((record) => record.rotationDeg),
      landmarks.map((landmark) => landmark.fileId),
      records.map((record) => record.file.triangleCount),
      records.map((record) => record.file.sizeUnits[0]),
      records.map((record) => record.file.sizeUnits[1]),
      records.map((record) => record.file.sizeUnits[2]),
      records.map((record) => record.createdAt),
      records.map((record) => record.updatedAt),
    ],
  );

  return result.rowCount ?? 0;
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
 * Step 2b of `docs/database-spec.md` section 8: the 15 base STLs to
 * `Base/bases/` and the landmark model STLs to `Base/landmark-models/`
 * (through file-service, which must be running), then the rows of
 * `mst_base` and `mst_landmark_model` in one transaction. A landmark STL
 * keeps its stored file name. It can run again: uploaded files are skipped
 * and rows already there are kept.
 */
async function MigrateMasterFiles(): Promise<void> {
  const connectionString = process.env.DATABASE_URL;

  if (!connectionString) {
    throw new Error('Set DATABASE_URL in .env first.');
  }

  const index = await ReadBases();
  const records = await ReadJson<LandmarkModelRecord[]>(
    DataFile('DB_DIR', 'db', 'landmark-models.json'),
  );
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
    const bases: BaseRow[] = [];

    for (const base of index.bases) {
      const result = await MigrateFile(fileClient, {
        runId,
        sourcePath: `bases/${base.file}`,
        docsTypeCode: 'BASE_STL',
        vars: {},
        fileName: base.file,
      });

      bases.push({
        ...base,
        pipelineVersion: index.pipelineVersion,
        fileId: result.file.id,
      });
    }

    const landmarks: LandmarkRow[] = [];

    for (const record of records) {
      const result = await MigrateFile(fileClient, {
        runId,
        sourcePath: record.file.storedPath,
        docsTypeCode: 'LANDMARK_STL',
        vars: {},
        fileName: path.posix.basename(record.file.storedPath),
        originalName: record.file.originalName,
      });

      landmarks.push({ record, fileId: result.file.id });
    }

    const client = new pg.Client({ connectionString });

    await client.connect();

    try {
      await client.query('begin');

      const baseCount = await InsertBases(client, bases);
      const landmarkCount = await InsertLandmarks(client, landmarks);

      await client.query('commit');
      console.log(
        `mst_base: ${baseCount} inserted, ${bases.length - baseCount} already there (${await CountRows(client, 'mst_base')} in the table)`,
      );
      console.log(
        `mst_landmark_model: ${landmarkCount} inserted, ${landmarks.length - landmarkCount} already there (${await CountRows(client, 'mst_landmark_model')} in the table)`,
      );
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

await MigrateMasterFiles();
