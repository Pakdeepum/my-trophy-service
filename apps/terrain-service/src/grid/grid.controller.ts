import { Controller } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  terrainPatterns,
  type BuildGridPayload,
  type BuildGridResult,
} from '@app/contracts';
import { GridBuilderService } from './grid-builder.service.js';

/**
 * TCP handlers for terrain grids.
 */
@Controller()
export class GridController {
  constructor(private readonly gridBuilderService: GridBuilderService) {}

  /**
   * Build (or reuse) the height grid for an area.
   */
  @MessagePattern(terrainPatterns.buildGrid)
  BuildGrid(@Payload() payload: BuildGridPayload): Promise<BuildGridResult> {
    return this.gridBuilderService.BuildGrid(payload);
  }
}
