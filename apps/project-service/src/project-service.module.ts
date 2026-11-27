import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { StorageService } from '@app/common';
import { PersistenceModule } from './persistence/persistence.module.js';
import { ProjectServiceController } from './project-service.controller.js';
import { ProjectServiceService } from './project-service.service.js';
import { ProjectsController } from './projects/projects.controller.js';
import { ProjectsService } from './projects/projects.service.js';
import { WordingsController } from './wordings/wordings.controller.js';
import { WordingsService } from './wordings/wordings.service.js';

@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true }), PersistenceModule],
  controllers: [
    ProjectServiceController,
    ProjectsController,
    WordingsController,
  ],
  providers: [
    ProjectServiceService,
    ProjectsService,
    WordingsService,
    StorageService,
  ],
})
export class ProjectServiceModule {}
