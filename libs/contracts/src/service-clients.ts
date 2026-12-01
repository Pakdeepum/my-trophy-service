/**
 * DI tokens of the ClientProxy for each TCP service, used by the api-gateway.
 */
export const serviceClients = {
  project: 'PROJECT_SERVICE_CLIENT',
  terrain: 'TERRAIN_SERVICE_CLIENT',
  model: 'MODEL_SERVICE_CLIENT',
  file: 'FILE_SERVICE_CLIENT',
} as const;
