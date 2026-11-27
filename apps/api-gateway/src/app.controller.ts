import { Controller, Get } from '@nestjs/common';
import type { GatewayHealth } from '@app/contracts';
import { AppService } from './app.service.js';

@Controller()
export class AppController {
  constructor(private readonly appService: AppService) {}

  /**
   * GET /api/health: status of the gateway and of every TCP service.
   */
  @Get('health')
  GetHealth(): Promise<GatewayHealth> {
    return this.appService.GetHealth();
  }
}
