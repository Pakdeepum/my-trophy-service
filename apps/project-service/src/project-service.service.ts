import { Injectable } from '@nestjs/common';
import { BuildHealthPingResult } from '@app/common';
import type { HealthPingResult } from '@app/contracts';

@Injectable()
export class ProjectServiceService {
  /**
   * Build the health check reply for project-service.
   */
  Ping(): HealthPingResult {
    return BuildHealthPingResult('project-service');
  }
}
