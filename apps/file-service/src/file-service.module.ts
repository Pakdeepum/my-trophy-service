import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import {
  BuildTypeOrmOptions,
  DocsFileEntity,
  DocsFolderEntity,
  DocsTypeRelateEntity,
  LogsFileMigrationEntity,
  ObjectStorageService,
  StorageService,
} from '@app/common';
import { FileServiceController } from './file-service.controller.js';
import { DocsRepository } from './files/docs-repository.js';
import { FileMigrationService } from './files/file-migration.service.js';
import { FilesController } from './files/files.controller.js';
import { FilesService } from './files/files.service.js';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),

    // Neon through TypeORM; the factory runs after .env is loaded
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (configService: ConfigService) =>
        BuildTypeOrmOptions(configService),
    }),
    TypeOrmModule.forFeature([
      DocsTypeRelateEntity,
      DocsFolderEntity,
      DocsFileEntity,
      LogsFileMigrationEntity,
    ]),
  ],
  controllers: [FileServiceController, FilesController],
  providers: [
    ObjectStorageService,
    StorageService,
    DocsRepository,
    FilesService,
    FileMigrationService,
  ],
})
export class FileServiceModule {}
