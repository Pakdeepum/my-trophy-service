import { Inject, Injectable } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { firstValueFrom, timeout } from 'rxjs';
import {
  healthPatterns,
  serviceClients,
  type GatewayHealth,
  type HealthPingResult,
  type ServiceHealth,
} from '@app/contracts';

const healthTimeoutMs = 3000;

@Injectable()
export class AppService {
  constructor(
    @Inject(serviceClients.project) private readonly projectClient: ClientProxy,
    @Inject(serviceClients.terrain) private readonly terrainClient: ClientProxy,
    @Inject(serviceClients.model) private readonly modelClient: ClientProxy,
    @Inject(serviceClients.file) private readonly fileClient: ClientProxy,
  ) {}

  /**
   * Ping every TCP service in parallel.
   * Overall status is "ok" only when every service answers.
   */
  async GetHealth(): Promise<GatewayHealth> {
    const [project, terrain, model, file] = await Promise.all([
      this.PingService(this.projectClient),
      this.PingService(this.terrainClient),
      this.PingService(this.modelClient),
      this.PingService(this.fileClient),
    ]);
    const services: Record<string, ServiceHealth> = {
      'project-service': project,
      'terrain-service': terrain,
      'model-service': model,
      'file-service': file,
    };
    const allOk = Object.values(services).every((item) => item.status === 'ok');

    return { status: allOk ? 'ok' : 'degraded', services };
  }

  /**
   * Send one health ping. A timeout or connection error counts as "down".
   */
  private async PingService(client: ClientProxy): Promise<ServiceHealth> {
    try {
      const reply = await firstValueFrom(
        client
          .send<HealthPingResult>(healthPatterns.ping, {})
          .pipe(timeout(healthTimeoutMs)),
      );

      return { status: 'ok', timestamp: reply.timestamp };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);

      return { status: 'down', error: message };
    }
  }
}
