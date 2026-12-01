import { readFile } from 'node:fs/promises';
import path from 'node:path';
import pg from 'pg';
import { ResolveFromCwd } from '@app/common';
import type { Filament, WordingMap } from '@app/contracts';
import { ParseFilaments } from '../filaments/filament-catalog.js';

/**
 * One wording row ready for `form_wording`.
 */
interface WordingRow {
  key: string;
  th: string;
  en: string;
}

/**
 * Rows inserted and rows already there, per table.
 */
interface InsertResult {
  inserted: number;
  skipped: number;
}

/**
 * Absolute path of a collection file inside `DB_DIR` (default `db`).
 */
function DbFile(fileName: string): string {
  return path.join(ResolveFromCwd(process.env.DB_DIR ?? 'db'), fileName);
}

/**
 * Read and parse a JSON file.
 */
async function ReadJson(filePath: string): Promise<unknown> {
  return JSON.parse(await readFile(filePath, 'utf8')) as unknown;
}

/**
 * The filament catalog of `db/filaments.json`, checked with the same rules
 * as project-service. Invalid entries are left out and printed.
 */
async function ReadFilaments(): Promise<Filament[]> {
  const parsed = ParseFilaments(await ReadJson(DbFile('filaments.json')));

  for (const reason of parsed.rejected) {
    console.warn(`filament skipped: ${reason}`);
  }

  return parsed.filaments;
}

/**
 * The wordings of `db/wordings.json`. An entry without a `th` and an `en`
 * string is left out and printed.
 */
async function ReadWordings(): Promise<WordingRow[]> {
  const raw = await ReadJson(DbFile('wordings.json'));

  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('db/wordings.json is not a JSON object');
  }

  const rows: WordingRow[] = [];

  for (const [key, entry] of Object.entries(raw as WordingMap)) {
    const th: unknown = entry?.th;
    const en: unknown = entry?.en;

    if (typeof th !== 'string' || typeof en !== 'string') {
      console.warn(`wording skipped: ${key} has no th and en text`);
      continue;
    }

    rows.push({ key, th, en });
  }

  return rows;
}

/**
 * Map of a master table's lookup column (brand name or type code) to its id.
 */
async function LoadIds(
  client: pg.ClientBase,
  sql: string,
): Promise<Map<string, string>> {
  const result = await client.query<{ key: string; id: string }>(sql);

  return new Map(result.rows.map((row) => [row.key, row.id]));
}

/**
 * Insert the filaments into `mst_filament`. The old string id becomes
 * `code`, `group` the product line, `name` the color name, `code` the
 * vendor code and `available: false` an inactive row. The brand is found by
 * name and the type by the material code; an unknown one stops the run, so
 * no brand or type is made up. A code that is already there is skipped.
 */
async function InsertFilaments(
  client: pg.ClientBase,
  filaments: Filament[],
): Promise<InsertResult> {
  const brandIds = await LoadIds(
    client,
    'select name as key, id from mst_filament_brand where not is_delete',
  );
  const typeIds = await LoadIds(
    client,
    'select code as key, id from mst_filament_type where not is_delete',
  );
  const unknownBrands = new Set<string>();
  const unknownTypes = new Set<string>();

  for (const filament of filaments) {
    if (!brandIds.has(filament.brand)) {
      unknownBrands.add(filament.brand);
    }

    if (!typeIds.has(filament.material)) {
      unknownTypes.add(filament.material);
    }
  }

  if (unknownBrands.size > 0 || unknownTypes.size > 0) {
    throw new Error(
      `Unknown filament brands [${[...unknownBrands].join(', ')}] or types [${[...unknownTypes].join(', ')}]. Add them to mst_filament_brand / mst_filament_type with a migration first.`,
    );
  }

  // One statement for all rows: the database is far away, so one round trip per row would be slow
  const result = await client.query(
    `insert into mst_filament
       (code, filament_brand_id, filament_type_id, product_line, color_name, vendor_code, hex, is_active)
     select * from unnest(
       $1::text[], $2::uuid[], $3::uuid[], $4::text[], $5::text[], $6::text[], $7::text[], $8::boolean[]
     )
     on conflict (code) where not is_delete do nothing`,
    [
      filaments.map((filament) => filament.id),
      filaments.map((filament) => brandIds.get(filament.brand)),
      filaments.map((filament) => typeIds.get(filament.material)),
      filaments.map((filament) => filament.group),
      filaments.map((filament) => filament.name),
      filaments.map((filament) => filament.code ?? null),
      filaments.map((filament) => filament.hex),
      filaments.map((filament) => filament.available !== false),
    ],
  );
  const inserted = result.rowCount ?? 0;

  return { inserted, skipped: filaments.length - inserted };
}

/**
 * Insert the wordings into `form_wording`. A key that is already there is
 * skipped, so a value changed in the database is never overwritten.
 */
async function InsertWordings(
  client: pg.ClientBase,
  wordings: WordingRow[],
): Promise<InsertResult> {
  const result = await client.query(
    `insert into form_wording (wording_key, text_th, text_en)
     select * from unnest($1::text[], $2::text[], $3::text[])
     on conflict (wording_key) where not is_delete do nothing`,
    [
      wordings.map((wording) => wording.key),
      wordings.map((wording) => wording.th),
      wordings.map((wording) => wording.en),
    ],
  );
  const inserted = result.rowCount ?? 0;

  return { inserted, skipped: wordings.length - inserted };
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
 * Move the master data of step 2a (docs/database-spec.md section 8) from
 * `db/*.json` into Neon: the filament catalog and the wordings, in one
 * transaction. It can run again: rows that are already there are skipped.
 */
async function MigrateMaster(): Promise<void> {
  const connectionString = process.env.DATABASE_URL;

  if (!connectionString) {
    throw new Error('Set DATABASE_URL in .env first.');
  }

  const filaments = await ReadFilaments();
  const wordings = await ReadWordings();
  const client = new pg.Client({ connectionString });

  await client.connect();

  try {
    await client.query('begin');

    const filamentResult = await InsertFilaments(client, filaments);
    const wordingResult = await InsertWordings(client, wordings);

    await client.query('commit');
    console.log(
      `mst_filament: ${filamentResult.inserted} inserted, ${filamentResult.skipped} already there (${filaments.length} in db/filaments.json, ${await CountRows(client, 'mst_filament')} in the table)`,
    );
    console.log(
      `form_wording: ${wordingResult.inserted} inserted, ${wordingResult.skipped} already there (${wordings.length} in db/wordings.json, ${await CountRows(client, 'form_wording')} in the table)`,
    );
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    await client.end();
  }
}

await MigrateMaster();
