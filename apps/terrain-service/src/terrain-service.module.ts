import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import {
  ManifoldService,
  ObjectStorageService,
  StorageService,
} from '@app/common';
import { BuildingsController } from './buildings/buildings.controller.js';
import { BuildingsService } from './buildings/buildings.service.js';
import { OverpassClientService } from './buildings/overpass-client.service.js';
import { WikidataClientService } from './buildings/wikidata-client.service.js';
import { GridBuilderService } from './grid/grid-builder.service.js';
import { GridController } from './grid/grid.controller.js';
import { WorldCoverSourceService } from './landcover/worldcover-source.service.js';
import { PlacesController } from './places/places.controller.js';
import { PlacesService } from './places/places.service.js';
import { RoadsController } from './roads/roads.controller.js';
import { RoadsService } from './roads/roads.service.js';
import { TerrainServiceController } from './terrain-service.controller.js';
import { TerrainServiceService } from './terrain-service.service.js';
import { TileSourceService } from './tiles/tile-source.service.js';
import { WaterwaysController } from './waterways/waterways.controller.js';
import { WaterwaysService } from './waterways/waterways.service.js';

@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true })],
  controllers: [
    TerrainServiceController,
    GridController,
    BuildingsController,
    RoadsController,
    WaterwaysController,
    PlacesController,
  ],
  providers: [
    TerrainServiceService,
    StorageService,
    ObjectStorageService,
    // Loads manifold-3d at start, for the 2D footprints of the layers (D5)
    ManifoldService,
    TileSourceService,
    WorldCoverSourceService,
    GridBuilderService,
    OverpassClientService,
    WikidataClientService,
    BuildingsService,
    RoadsService,
    WaterwaysService,
    PlacesService,
  ],
})
export class TerrainServiceModule {}
