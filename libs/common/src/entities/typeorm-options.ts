import type { ConfigService } from '@nestjs/config';
import type { TypeOrmModuleOptions } from '@nestjs/typeorm';
import { allEntities } from './index.js';

// Connections per process: Neon's pooler (DATABASE_URL) shares the server
// connections, so a small pool is enough
const poolSize = 5;

// A new connection to Neon (TLS, far away) takes about 2.5 s; the pg default
// closes idle ones after 10 s, so a request after a short pause paid it.
// Keep them for 5 minutes (Neon may suspend an idle compute about then)
const idleTimeoutMs = 300_000;

/**
 * TypeORM options of a service: Neon from `DATABASE_URL` (the pooled
 * connection string), every entity, and no schema changes. The schema comes
 * only from the SQL files in `database/migrations` (`npm run db:migrate`),
 * so `synchronize` is off and no extension is installed.
 */
export function BuildTypeOrmOptions(
  configService: ConfigService,
): TypeOrmModuleOptions {
  const url = configService.get<string>('DATABASE_URL');

  if (!url) {
    throw new Error('Set DATABASE_URL in .env');
  }

  return {
    type: 'postgres',
    url,
    entities: allEntities,
    synchronize: false,
    migrationsRun: false,
    installExtensions: false,
    poolSize,

    // Passed to the pg pool; TCP keep-alive keeps idle sockets open
    extra: { idleTimeoutMillis: idleTimeoutMs, keepAlive: true },
  };
}
