import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ClientsModule, Transport } from '@nestjs/microservices';
import {
  FileClientService,
  GetTcpEndpoint,
  ManifoldService,
  ObjectStorageService,
  StorageService,
} from '@app/common';
import { serviceClients } from '@app/contracts';
import { LandmarkModelController } from './landmarks/landmark-model.controller.js';
import { ModelServiceController } from './model-service.controller.js';
import { ModelServiceService } from './model-service.service.js';
import { ModelBundleService } from './models/model-bundle.service.js';
import { ModelGeneratorService } from './models/model-generator.service.js';
import { ModelController } from './models/model.controller.js';
import { PlateFilesService } from './plate/plate-files.service.js';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),

    // file-service client (R2 keys); the factory reads env after .env is loaded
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
    ModelServiceController,
    ModelController,
    LandmarkModelController,
  ],
  providers: [
    ModelServiceService,
    StorageService,
    ObjectStorageService,
    FileClientService,
    ManifoldService,
    ModelGeneratorService,
    PlateFilesService,
    ModelBundleService,
  ],
})
export class ModelServiceModule {}
