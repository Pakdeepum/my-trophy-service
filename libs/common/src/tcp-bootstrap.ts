import { Logger, type Type } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { type MicroserviceOptions, Transport } from '@nestjs/microservices';
import { GetTcpEndpoint, type ServiceKey } from './tcp-endpoint.js';

/**
 * Start a NestJS module as a TCP microservice.
 * Waits for `.env` to load (the root module must import `ConfigModule.forRoot()`),
 * then listens on the host and port of the given service key.
 */
export async function StartTcpService(
  rootModule: Type<unknown>,
  serviceKey: ServiceKey,
  serviceName: string,
): Promise<void> {
  await ConfigModule.envVariablesLoaded;
  const endpoint = GetTcpEndpoint(serviceKey);
  const app = await NestFactory.createMicroservice<MicroserviceOptions>(
    rootModule,
    {
      transport: Transport.TCP,
      options: endpoint,
    },
  );

  await app.listen();
  Logger.log(
    `${serviceName} listening on tcp://${endpoint.host}:${endpoint.port}`,
    'Bootstrap',
  );
}
