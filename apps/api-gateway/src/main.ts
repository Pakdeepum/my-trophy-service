import { Logger, ValidationPipe } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { CreateValidationException } from './rpc/validation-errors.js';

/**
 * Start the HTTP gateway: `/api` prefix, CORS for the frontend, DTO validation.
 */
async function Bootstrap(): Promise<void> {
  await ConfigModule.envVariablesLoaded;
  const port = Number(process.env.GATEWAY_PORT ?? 4000);
  const corsOrigin = process.env.CORS_ORIGIN ?? 'http://localhost:3000';
  const app = await NestFactory.create(AppModule);

  app.setGlobalPrefix('api');
  app.enableCors({ origin: corsOrigin });
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      exceptionFactory: CreateValidationException,
    }),
  );
  await app.listen(port);
  Logger.log(
    `api-gateway listening on http://localhost:${port}/api`,
    'Bootstrap',
  );
}

await Bootstrap();
