import { StartTcpService } from '@app/common';
import { ModelServiceModule } from './model-service.module.js';

// Start model-service as a TCP microservice
await StartTcpService(ModelServiceModule, 'MODEL', 'model-service');
