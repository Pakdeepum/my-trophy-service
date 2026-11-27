import { Test, type TestingModule } from '@nestjs/testing';
import { TerrainServiceController } from './terrain-service.controller.js';
import { TerrainServiceService } from './terrain-service.service.js';

describe('TerrainServiceController', () => {
  let terrainServiceController: TerrainServiceController;

  beforeEach(async () => {
    const app: TestingModule = await Test.createTestingModule({
      controllers: [TerrainServiceController],
      providers: [TerrainServiceService],
    }).compile();

    terrainServiceController = app.get(TerrainServiceController);
  });

  describe('Ping', () => {
    it('should reply ok with the service name', () => {
      const result = terrainServiceController.Ping();

      expect(result.status).toBe('ok');
      expect(result.service).toBe('terrain-service');
    });
  });
});
