import { Controller } from '@nestjs/common';
import { MessagePattern } from '@nestjs/microservices';
import { BuildHealthPingResult } from '@app/common';
import { healthPatterns, type HealthPingResult } from '@app/contracts';

/**
 * Health check of file-service.
 */
@Controller()
export class FileServiceController {
  /**
   * Answer the health ping from the api-gateway.
   */
  @MessagePattern(healthPatterns.ping)
  Ping(): HealthPingResult {
    return BuildHealthPingResult('file-service');
  }
}
