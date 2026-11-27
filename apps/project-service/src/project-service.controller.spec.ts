import { Test, type TestingModule } from '@nestjs/testing';
import { ProjectServiceController } from './project-service.controller.js';
import { ProjectServiceService } from './project-service.service.js';

describe('ProjectServiceController', () => {
  let projectServiceController: ProjectServiceController;

  beforeEach(async () => {
    const app: TestingModule = await Test.createTestingModule({
      controllers: [ProjectServiceController],
      providers: [ProjectServiceService],
    }).compile();

    projectServiceController = app.get(ProjectServiceController);
  });

  describe('Ping', () => {
    it('should reply ok with the service name', () => {
      const result = projectServiceController.Ping();

      expect(result.status).toBe('ok');
      expect(result.service).toBe('project-service');
    });
  });
});
