import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ClientsModule, Transport } from '@nestjs/microservices';
import {
  FileClientService,
  GetTcpEndpoint,
  ObjectStorageService,
} from '@app/common';
import { serviceClients } from '@app/contracts';
import { FilamentsController } from './filaments/filaments.controller.js';
import { FilamentsService } from './filaments/filaments.service.js';
import { LandmarkModelsController } from './landmark-models/landmark-models.controller.js';
import { LandmarkModelsService } from './landmark-models/landmark-models.service.js';
import { ModelCleanupService } from './models/model-cleanup.service.js';
import { ModelsController } from './models/models.controller.js';
import { ModelsService } from './models/models.service.js';
import { PersistenceModule } from './persistence/persistence.module.js';
import { ProjectServiceController } from './project-service.controller.js';
import { ProjectServiceService } from './project-service.service.js';
import { ProjectsController } from './projects/projects.controller.js';
import { ProjectsService } from './projects/projects.service.js';
import { WordingsController } from './wordings/wordings.controller.js';
import { WordingsService } from './wordings/wordings.service.js';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    PersistenceModule,

    // file-service client; the factory reads env after .env is loaded
    ClientsModule.registerAsync([
      {
        name: serviceClients.file,
        useFactory: () => ({
          transport: Transport.TCP,
          options: GetTcpEndpoint('FILE'),
        }),
      },
    ]),
  ],
  controllers: [
    ProjectServiceController,
    ProjectsController,
    ModelsController,
    WordingsController,
    FilamentsController,
    LandmarkModelsController,
  ],
  providers: [
    ProjectServiceService,
    ProjectsService,
    ModelsService,
    ModelCleanupService,
    WordingsService,
    FilamentsService,
    LandmarkModelsService,
    ObjectStorageService,
    FileClientService,
  ],
})
export class ProjectServiceModule {}
