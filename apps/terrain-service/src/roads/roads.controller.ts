import { Controller } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  terrainPatterns,
  type BuildRoadsPayload,
  type RoadLayerRef,
} from '@app/contracts';
import { RoadsService } from './roads.service.js';

/**
 * TCP handlers for OSM road layers.
 */
@Controller()
export class RoadsController {
  constructor(private readonly roadsService: RoadsService) {}

  /**
   * Build (or reuse) the printable road layer for an area.
   */
  @MessagePattern(terrainPatterns.buildRoads)
  BuildRoads(@Payload() payload: BuildRoadsPayload): Promise<RoadLayerRef> {
    return this.roadsService.BuildRoads(payload);
  }
}
