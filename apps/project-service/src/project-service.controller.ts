import { Controller } from '@nestjs/common';
import { MessagePattern } from '@nestjs/microservices';
import { healthPatterns, type HealthPingResult } from '@app/contracts';
import { ProjectServiceService } from './project-service.service.js';

@Controller()
export class ProjectServiceController {
  constructor(private readonly projectServiceService: ProjectServiceService) {}

  /**
   * Answer the health ping from the api-gateway.
   */
  @MessagePattern(healthPatterns.ping)
  Ping(): HealthPingResult {
    return this.projectServiceService.Ping();
  }
}
