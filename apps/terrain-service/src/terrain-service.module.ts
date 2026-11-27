import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { StorageService } from '@app/common';
import { GridBuilderService } from './grid/grid-builder.service.js';
import { GridController } from './grid/grid.controller.js';
import { TerrainServiceController } from './terrain-service.controller.js';
import { TerrainServiceService } from './terrain-service.service.js';
import { TileSourceService } from './tiles/tile-source.service.js';

@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true })],
  controllers: [TerrainServiceController, GridController],
  providers: [
    TerrainServiceService,
    StorageService,
    TileSourceService,
    GridBuilderService,
  ],
})
export class TerrainServiceModule {}
