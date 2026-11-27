import { Test, type TestingModule } from '@nestjs/testing';
import type { GatewayHealth } from '@app/contracts';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';

describe('AppController', () => {
  let appController: AppController;
  const health: GatewayHealth = {
    status: 'ok',
    services: { 'project-service': { status: 'ok' } },
  };

  beforeEach(async () => {
    const app: TestingModule = await Test.createTestingModule({
      controllers: [AppController],
      providers: [
        {
          provide: AppService,
          useValue: { GetHealth: vi.fn().mockResolvedValue(health) },
        },
      ],
    }).compile();

    appController = app.get(AppController);
  });

  describe('GetHealth', () => {
    it('should return the health from AppService', async () => {
      await expect(appController.GetHealth()).resolves.toEqual(health);
    });
  });
});
