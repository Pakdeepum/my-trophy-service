import { Controller } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  terrainPatterns,
  type BuildWaterwaysPayload,
  type WaterwayLayerRef,
} from '@app/contracts';
import { WaterwaysService } from './waterways.service.js';

/**
 * TCP handlers for OSM waterway layers.
 */
@Controller()
export class WaterwaysController {
  constructor(private readonly waterwaysService: WaterwaysService) {}

  /**
   * Build (or reuse) the printable waterway layer for an area.
   */
  @MessagePattern(terrainPatterns.buildWaterways)
  BuildWaterways(
    @Payload() payload: BuildWaterwaysPayload,
  ): Promise<WaterwayLayerRef> {
    return this.waterwaysService.BuildWaterways(payload);
  }
}
