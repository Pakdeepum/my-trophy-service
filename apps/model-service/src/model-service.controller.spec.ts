import { Test, type TestingModule } from '@nestjs/testing';
import { ModelServiceController } from './model-service.controller.js';
import { ModelServiceService } from './model-service.service.js';

describe('ModelServiceController', () => {
  let modelServiceController: ModelServiceController;

  beforeEach(async () => {
    const app: TestingModule = await Test.createTestingModule({
      controllers: [ModelServiceController],
      providers: [ModelServiceService],
    }).compile();

    modelServiceController = app.get(ModelServiceController);
  });

  describe('Ping', () => {
    it('should reply ok with the service name', () => {
      const result = modelServiceController.Ping();

      expect(result.status).toBe('ok');
      expect(result.service).toBe('model-service');
    });
  });
});
