import path from 'node:path';
import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ResolveFromCwd } from '@app/common';
import type {
  GpxFileRecord,
  LandmarkModelRecord,
  ModelRecord,
  ProjectRecord,
} from '@app/contracts';
import { JsonFilamentRepository } from './filament-repository.js';
import { JsonFileRepository } from './json-file-repository.js';
import { repositoryTokens } from './repository-tokens.js';
import { JsonWordingRepository } from './wording-repository.js';

/**
 * Absolute path of a collection file inside `DB_DIR` (default `db`).
 */
function DbFile(configService: ConfigService, fileName: string): string {
  const dbDir = ResolveFromCwd(configService.get<string>('DB_DIR') ?? 'db');

  return path.join(dbDir, fileName);
}

/**
 * Binds repository tokens to JSON file implementations.
 */
@Module({
  providers: [
    {
      provide: repositoryTokens.project,
      inject: [ConfigService],
      useFactory: (configService: ConfigService) =>
        new JsonFileRepository<ProjectRecord>(
          DbFile(configService, 'projects.json'),
        ),
    },
    {
      provide: repositoryTokens.gpxFile,
      inject: [ConfigService],
      useFactory: (configService: ConfigService) =>
        new JsonFileRepository<GpxFileRecord>(
          DbFile(configService, 'gpx-files.json'),
        ),
    },
    {
      provide: repositoryTokens.model,
      inject: [ConfigService],
      useFactory: (configService: ConfigService) =>
        new JsonFileRepository<ModelRecord>(
          DbFile(configService, 'models.json'),
        ),
    },
    {
      provide: repositoryTokens.wording,
      inject: [ConfigService],
      useFactory: (configService: ConfigService) =>
        new JsonWordingRepository(DbFile(configService, 'wordings.json')),
    },
    {
      provide: repositoryTokens.filament,
      inject: [ConfigService],
      useFactory: (configService: ConfigService) =>
        new JsonFilamentRepository(DbFile(configService, 'filaments.json')),
    },
    {
      provide: repositoryTokens.landmarkModel,
      inject: [ConfigService],
      useFactory: (configService: ConfigService) =>
        new JsonFileRepository<LandmarkModelRecord>(
          DbFile(configService, 'landmark-models.json'),
        ),
    },
  ],
  exports: [
    repositoryTokens.project,
    repositoryTokens.gpxFile,
    repositoryTokens.model,
    repositoryTokens.wording,
    repositoryTokens.filament,
    repositoryTokens.landmarkModel,
  ],
})
export class PersistenceModule {}
