import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import {
  BuildTypeOrmOptions,
  DocsFileEntity,
  FormWordingEntity,
  MstFilamentBrandEntity,
  MstFilamentEntity,
  MstFilamentTypeEntity,
  MstLandmarkModelEntity,
  TrnGpxFileEntity,
  TrnModelEntity,
  TrnModelFileEntity,
  TrnModelPartEntity,
  TrnProjectEntity,
  TrnProjectFilamentEntity,
} from '@app/common';
import { repositoryTokens } from './repository-tokens.js';
import { TypeOrmFilamentRepository } from './typeorm-filament-repository.js';
import { TypeOrmLandmarkModelRepository } from './typeorm-landmark-model-repository.js';
import { TypeOrmModelRepository } from './typeorm-model-repository.js';
import { TypeOrmProjectRepository } from './typeorm-project-repository.js';
import { TypeOrmWordingRepository } from './typeorm-wording-repository.js';

/**
 * Binds the repository tokens. Every collection lives in Neon (TypeORM
 * entities, `docs/database-spec.md`): filaments, wordings and landmark
 * models since step 5a, projects and GPX uploads since 5b, models since 5c.
 */
@Module({
  imports: [
    // Neon through TypeORM; the factory runs after .env is loaded
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (configService: ConfigService) =>
        BuildTypeOrmOptions(configService),
    }),
    TypeOrmModule.forFeature([
      MstFilamentEntity,
      MstFilamentBrandEntity,
      MstFilamentTypeEntity,
      MstLandmarkModelEntity,
      DocsFileEntity,
      FormWordingEntity,
      TrnProjectEntity,
      TrnProjectFilamentEntity,
      TrnGpxFileEntity,
      TrnModelEntity,
      TrnModelPartEntity,
      TrnModelFileEntity,
    ]),
  ],
  providers: [
    { provide: repositoryTokens.project, useClass: TypeOrmProjectRepository },
    { provide: repositoryTokens.model, useClass: TypeOrmModelRepository },
    { provide: repositoryTokens.wording, useClass: TypeOrmWordingRepository },
    { provide: repositoryTokens.filament, useClass: TypeOrmFilamentRepository },
    {
      provide: repositoryTokens.landmarkModel,
      useClass: TypeOrmLandmarkModelRepository,
    },
  ],
  exports: [
    repositoryTokens.project,
    repositoryTokens.model,
    repositoryTokens.wording,
    repositoryTokens.filament,
    repositoryTokens.landmarkModel,
  ],
})
export class PersistenceModule {}
