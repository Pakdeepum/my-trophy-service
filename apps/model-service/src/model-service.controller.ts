import { Controller } from '@nestjs/common';
import { MessagePattern } from '@nestjs/microservices';
import { healthPatterns, type HealthPingResult } from '@app/contracts';
import { ModelServiceService } from './model-service.service.js';

@Controller()
export class ModelServiceController {
  constructor(private readonly modelServiceService: ModelServiceService) {}

  /**
   * Answer the health ping from the api-gateway.
   */
  @MessagePattern(healthPatterns.ping)
  Ping(): HealthPingResult {
    return this.modelServiceService.Ping();
  }
}
