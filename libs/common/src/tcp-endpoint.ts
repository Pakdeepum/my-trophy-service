/**
 * Host and port of one TCP microservice.
 */
export interface TcpEndpoint {
  host: string;
  port: number;
}

/**
 * Service key. Maps to the `<KEY>_SERVICE_HOST` and `<KEY>_SERVICE_PORT` env variables.
 */
export type ServiceKey = 'PROJECT' | 'TERRAIN' | 'MODEL' | 'FILE';

const defaultHost = '127.0.0.1';

const defaultPorts: Record<ServiceKey, number> = {
  PROJECT: 4001,
  TERRAIN: 4002,
  MODEL: 4003,
  FILE: 4004,
};

/**
 * Read the TCP endpoint of a service from env variables.
 * Falls back to 127.0.0.1 and the default port when a variable is missing.
 */
export function GetTcpEndpoint(serviceKey: ServiceKey): TcpEndpoint {
  const host = process.env[`${serviceKey}_SERVICE_HOST`] ?? defaultHost;
  const rawPort = process.env[`${serviceKey}_SERVICE_PORT`];
  const port = rawPort ? Number(rawPort) : defaultPorts[serviceKey];

  if (!Number.isInteger(port) || port <= 0) {
    throw new Error(`Invalid ${serviceKey}_SERVICE_PORT: ${rawPort}`);
  }

  return { host, port };
}
