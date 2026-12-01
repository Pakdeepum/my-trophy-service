import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ClientsModule, Transport } from '@nestjs/microservices';
import {
  GetTcpEndpoint,
  ObjectStorageService,
  StorageService,
} from '@app/common';
import { serviceClients } from '@app/contracts';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { BuildingsGatewayService } from './buildings/buildings-gateway.service.js';
import { BuildingsController } from './buildings/buildings.controller.js';
import { FilamentsController } from './filaments/filaments.controller.js';
import { GatewayFilesService } from './files/gateway-files.service.js';
import { LandmarkModelsGatewayService } from './landmark-models/landmark-models-gateway.service.js';
import { LandmarkModelsController } from './landmark-models/landmark-models.controller.js';
import { ModelsGatewayService } from './models/models-gateway.service.js';
import { ModelsController } from './models/models.controller.js';
import { PlatesGatewayService } from './plates/plates-gateway.service.js';
import { PlatesController } from './plates/plates.controller.js';
import { ProjectsGatewayService } from './projects/projects-gateway.service.js';
import { ProjectsController } from './projects/projects.controller.js';
import { WordingsController } from './wordings/wordings.controller.js';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),

    // TCP clients are built in factories so they read env after .env is loaded
    ClientsModule.registerAsync([
      {
        name: serviceClients.project,
        useFactory: () => ({
          transport: Transport.TCP,
          options: GetTcpEndpoint('PROJECT'),
        }),
      },
      {
        name: serviceClients.terrain,
        useFactory: () => ({
          transport: Transport.TCP,
          options: GetTcpEndpoint('TERRAIN'),
        }),
      },
      {
        name: serviceClients.model,
        useFactory: () => ({
          transport: Transport.TCP,
          options: GetTcpEndpoint('MODEL'),
        }),
      },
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
    AppController,
    ProjectsController,
    ModelsController,
    BuildingsController,
    WordingsController,
    FilamentsController,
    LandmarkModelsController,
    PlatesController,
  ],
  providers: [
    AppService,
    ProjectsGatewayService,
    ModelsGatewayService,
    BuildingsGatewayService,
    LandmarkModelsGatewayService,
    PlatesGatewayService,
    GatewayFilesService,
    StorageService,
    ObjectStorageService,
  ],
})
export class AppModule {}
