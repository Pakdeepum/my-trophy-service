/**
 * Reply of a TCP service to `healthPatterns.ping`.
 */
export interface HealthPingResult {
  service: string;
  status: 'ok';
  timestamp: string;
}

/**
 * Health of one TCP service, as seen by the api-gateway.
 */
export interface ServiceHealth {
  status: 'ok' | 'down';
  timestamp?: string;
  error?: string;
}

/**
 * Response of `GET /api/health`. Status is "ok" only when every service is "ok".
 */
export interface GatewayHealth {
  status: 'ok' | 'degraded';
  services: Record<string, ServiceHealth>;
}
