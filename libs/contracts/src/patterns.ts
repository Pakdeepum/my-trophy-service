/**
 * TCP message patterns for health checks. Every TCP service answers these.
 */
export const healthPatterns = {
  ping: 'health.ping',
} as const;
