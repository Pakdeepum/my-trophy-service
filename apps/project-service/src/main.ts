import { StartTcpService } from '@app/common';
import { ProjectServiceModule } from './project-service.module.js';

// Start project-service as a TCP microservice
await StartTcpService(ProjectServiceModule, 'PROJECT', 'project-service');
