/**
 * TCP message patterns for health checks. Every TCP service answers these.
 */
export const healthPatterns = {
  ping: 'health.ping',
} as const;

/**
 * TCP message patterns handled by project-service for projects.
 */
export const projectPatterns = {
  create: 'project.create',
  findAll: 'project.findAll',
  findById: 'project.findById',
  getRoute: 'project.getRoute',
} as const;

/**
 * TCP message patterns handled by project-service for UI wordings.
 */
export const wordingPatterns = {
  findAll: 'wording.findAll',
} as const;
