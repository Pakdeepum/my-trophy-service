import { StartTcpService } from '@app/common';
import { FileServiceModule } from './file-service.module.js';

// Start file-service as a TCP microservice
await StartTcpService(FileServiceModule, 'FILE', 'file-service');
