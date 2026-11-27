import { Controller } from '@nestjs/common';
import { MessagePattern } from '@nestjs/microservices';
import { healthPatterns, type HealthPingResult } from '@app/contracts';
import { TerrainServiceService } from './terrain-service.service.js';

@Controller()
export class TerrainServiceController {
  constructor(private readonly terrainServiceService: TerrainServiceService) {}

  /**
   * Answer the health ping from the api-gateway.
   */
  @MessagePattern(healthPatterns.ping)
  Ping(): HealthPingResult {
    return this.terrainServiceService.Ping();
  }
}
