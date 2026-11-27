import type { HealthPingResult } from '@app/contracts';

/**
 * Build the reply a TCP service sends for `healthPatterns.ping`.
 */
export function BuildHealthPingResult(serviceName: string): HealthPingResult {
  return {
    service: serviceName,
    status: 'ok',
    timestamp: new Date().toISOString(),
  };
}
