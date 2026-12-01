// Apply the SQL files in database/migrations to the database, in name order.
// Each file runs once, in its own transaction, and is recorded in
// logs_db_migration with its checksum. A file that changed after it ran
// stops the run: add a new numbered file instead of editing an applied one.
// Usage: npm run db:migrate (reads DATABASE_DIRECT_URL, else DATABASE_URL)
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import pg from 'pg';

const migrationsDir = path.resolve('database/migrations');

// Table of applied files; created here because it must exist before the
// first migration runs
const bootstrapSql = `
  create table if not exists logs_db_migration (
    id uuid primary key default gen_random_uuid(),
    file_name text not null,
    checksum text not null,
    is_delete boolean not null default false,
    is_active boolean not null default true,
    create_by uuid,
    create_date timestamptz not null default now(),
    update_by uuid,
    update_date timestamptz not null default now()
  );
  create unique index if not exists logs_db_migration_file_name_key
    on logs_db_migration (file_name) where not is_delete;
`;

/**
 * Connection string for migrations: the direct (not pooled) Neon URL when
 * set, because DDL in a transaction should not go through the pooler.
 */
function ReadConnectionString() {
  const url = process.env.DATABASE_DIRECT_URL || process.env.DATABASE_URL;

  if (!url) {
    console.error('Set DATABASE_DIRECT_URL (or DATABASE_URL) in .env first.');
    process.exit(1);
  }

  return url;
}

/**
 * Names of the migration files, sorted (0001_..., 0002_...).
 */
async function ListMigrationFiles() {
  const names = await readdir(migrationsDir);

  return names.filter((name) => /^\d{4}_[a-z0-9_]+\.sql$/.test(name)).sort();
}

/**
 * Apply every file not applied yet. Returns the number applied.
 */
async function ApplyMigrations(client) {
  await client.query(bootstrapSql);

  const applied = await client.query(
    'select file_name, checksum from logs_db_migration where not is_delete',
  );
  const checksumByName = new Map(
    applied.rows.map((row) => [row.file_name, row.checksum]),
  );
  let count = 0;

  for (const name of await ListMigrationFiles()) {
    const sql = await readFile(path.join(migrationsDir, name), 'utf8');
    const checksum = createHash('sha256').update(sql).digest('hex');
    const appliedChecksum = checksumByName.get(name);

    // Already applied: it must be unchanged
    if (appliedChecksum !== undefined) {
      if (appliedChecksum !== checksum) {
        throw new Error(
          `${name} changed after it was applied. Add a new migration file instead.`,
        );
      }

      continue;
    }

    // Run the file and record it in one transaction, so a failure leaves nothing behind
    await client.query('begin');

    try {
      await client.query(sql);
      await client.query(
        'insert into logs_db_migration (file_name, checksum) values ($1, $2)',
        [name, checksum],
      );
      await client.query('commit');
    } catch (error) {
      await client.query('rollback');
      throw new Error(`${name} failed: ${error.message}`, { cause: error });
    }

    console.log(`applied ${name}`);
    count++;
  }

  return count;
}

const client = new pg.Client({ connectionString: ReadConnectionString() });

await client.connect();

try {
  const count = await ApplyMigrations(client);

  console.log(count ? `${count} migration(s) applied.` : 'Nothing to apply.');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await client.end();
}
