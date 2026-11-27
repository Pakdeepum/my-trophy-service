import { Injectable } from '@nestjs/common';
import { BuildHealthPingResult } from '@app/common';
import type { HealthPingResult } from '@app/contracts';

@Injectable()
export class TerrainServiceService {
  /**
   * Build the health check reply for terrain-service.
   */
  Ping(): HealthPingResult {
    return BuildHealthPingResult('terrain-service');
  }
}
