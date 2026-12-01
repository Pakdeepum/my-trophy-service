import {
  DocsFileEntity,
  DocsFolderEntity,
  DocsTypeEntity,
  DocsTypeRelateEntity,
} from './docs.entities.js';
import {
  FormWordingEntity,
  LogsFileMigrationEntity,
} from './form-logs.entities.js';
import {
  MstBaseEntity,
  MstFilamentBrandEntity,
  MstFilamentEntity,
  MstFilamentTypeEntity,
  MstLandmarkModelEntity,
} from './mst.entities.js';
import {
  TrnGpxFileEntity,
  TrnModelEntity,
  TrnModelFileEntity,
  TrnModelPartEntity,
  TrnProjectEntity,
  TrnProjectFilamentEntity,
} from './trn.entities.js';

export * from './app-base.entity.js';
export * from './docs.entities.js';
export * from './form-logs.entities.js';
export * from './mst.entities.js';
export * from './trn.entities.js';

/**
 * Every entity of the schema. A service registers all of them, because the
 * relations reach across prefixes (for example a project's GPX row points to
 * `docs_file`). `logs_db_migration` has no entity: only `npm run db:migrate`
 * uses it.
 */
export const allEntities = [
  DocsTypeEntity,
  DocsFolderEntity,
  DocsTypeRelateEntity,
  DocsFileEntity,
  MstFilamentBrandEntity,
  MstFilamentTypeEntity,
  MstFilamentEntity,
  MstBaseEntity,
  MstLandmarkModelEntity,
  TrnProjectEntity,
  TrnProjectFilamentEntity,
  TrnGpxFileEntity,
  TrnModelEntity,
  TrnModelPartEntity,
  TrnModelFileEntity,
  FormWordingEntity,
  LogsFileMigrationEntity,
];
