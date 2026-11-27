import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TerrainServiceController } from './terrain-service.controller.js';
import { TerrainServiceService } from './terrain-service.service.js';

@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true })],
  controllers: [TerrainServiceController],
  providers: [TerrainServiceService],
})
export class TerrainServiceModule {}
