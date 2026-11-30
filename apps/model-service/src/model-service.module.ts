import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ManifoldService, StorageService } from '@app/common';
import { LandmarkModelController } from './landmarks/landmark-model.controller.js';
import { ModelServiceController } from './model-service.controller.js';
import { ModelServiceService } from './model-service.service.js';
import { ModelBundleService } from './models/model-bundle.service.js';
import { ModelGeneratorService } from './models/model-generator.service.js';
import { ModelController } from './models/model.controller.js';
import { PlateFilesService } from './plate/plate-files.service.js';

@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true })],
  controllers: [
    ModelServiceController,
    ModelController,
    LandmarkModelController,
  ],
  providers: [
    ModelServiceService,
    StorageService,
    ManifoldService,
    ModelGeneratorService,
    PlateFilesService,
    ModelBundleService,
  ],
})
export class ModelServiceModule {}
