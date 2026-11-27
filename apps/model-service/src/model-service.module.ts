import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ModelServiceController } from './model-service.controller.js';
import { ModelServiceService } from './model-service.service.js';

@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true })],
  controllers: [ModelServiceController],
  providers: [ModelServiceService],
})
export class ModelServiceModule {}
