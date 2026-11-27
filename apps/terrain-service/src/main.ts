import { StartTcpService } from '@app/common';
import { TerrainServiceModule } from './terrain-service.module.js';

// Start terrain-service as a TCP microservice
await StartTcpService(TerrainServiceModule, 'TERRAIN', 'terrain-service');
