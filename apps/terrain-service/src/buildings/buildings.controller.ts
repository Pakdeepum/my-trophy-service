import { Controller } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  terrainPatterns,
  type BuildBuildingsPayload,
  type BuildingLayerRef,
} from '@app/contracts';
import { BuildingsService } from './buildings.service.js';

/**
 * TCP handlers for OSM building layers.
 */
@Controller()
export class BuildingsController {
  constructor(private readonly buildingsService: BuildingsService) {}

  /**
   * Build (or reuse) the printable building layer for an area.
   */
  @MessagePattern(terrainPatterns.buildBuildings)
  BuildBuildings(
    @Payload() payload: BuildBuildingsPayload,
  ): Promise<BuildingLayerRef> {
    return this.buildingsService.BuildBuildings(payload);
  }
}
