import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { StorageService } from '@app/common';
import { ManifoldService } from './manifold/manifold.service.js';
import { ModelServiceController } from './model-service.controller.js';
import { ModelServiceService } from './model-service.service.js';
import { ModelGeneratorService } from './models/model-generator.service.js';
import { ModelController } from './models/model.controller.js';

@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true })],
  controllers: [ModelServiceController, ModelController],
  providers: [
    ModelServiceService,
    StorageService,
    ManifoldService,
    ModelGeneratorService,
  ],
})
export class ModelServiceModule {}
