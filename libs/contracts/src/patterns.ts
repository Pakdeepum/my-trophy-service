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
  update: 'project.update',
  exportRoute: 'project.exportRoute',
} as const;

/**
 * TCP message patterns handled by project-service for model records.
 */
export const modelRecordPatterns = {
  save: 'model.save',
  findByProject: 'model.findByProject',
  findById: 'model.findById',
} as const;

/**
 * TCP message patterns handled by terrain-service.
 */
export const terrainPatterns = {
  buildGrid: 'terrain.buildGrid',
  buildBuildings: 'terrain.buildBuildings',
  buildRoads: 'terrain.buildRoads',
  buildWaterways: 'terrain.buildWaterways',
  searchPlaces: 'terrain.searchPlaces',
  buildingsNear: 'terrain.buildingsNear',
} as const;

/**
 * TCP message patterns handled by model-service.
 */
export const modelPatterns = {
  generate: 'model.generate',
  inspectLandmark: 'model.inspectLandmark',
  buildPlate: 'model.buildPlate',
  bundle: 'model.bundle',
} as const;

/**
 * TCP message patterns handled by project-service for landmark models.
 */
export const landmarkModelPatterns = {
  create: 'landmarkModel.create',
  findAll: 'landmarkModel.findAll',
  findById: 'landmarkModel.findById',
  update: 'landmarkModel.update',
  delete: 'landmarkModel.delete',
} as const;

/**
 * TCP message patterns handled by project-service for the filament catalog.
 */
export const filamentPatterns = {
  findAll: 'filament.findAll',
} as const;

/**
 * TCP message patterns handled by file-service (R2 files and the `docs_*`
 * tables, `docs/database-spec.md`).
 */
export const filePatterns = {
  list: 'file.list',
  resolveKey: 'file.resolveKey',
  presignDownload: 'file.presignDownload',
  presignUpload: 'file.presignUpload',
  register: 'file.register',
  findById: 'file.findById',
  delete: 'file.delete',
  moveModelToHistory: 'file.moveModelToHistory',
  deleteModelHistory: 'file.deleteModelHistory',
  migrateLocal: 'file.migrateLocal',
} as const;

/**
 * TCP message patterns handled by project-service for UI wordings.
 */
export const wordingPatterns = {
  findAll: 'wording.findAll',
} as const;
