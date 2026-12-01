import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Repository } from 'typeorm';
import {
  DocsFileEntity,
  DocsFolderEntity,
  DocsTypeRelateEntity,
  LogsFileMigrationEntity,
  notDeleted,
} from '@app/common';
import type { DocsFileRecord } from '@app/contracts';

/**
 * A file type with the folder it goes to (`docs_type` + `docs_type_relate`
 * + `docs_folder`), and that folder's history folder.
 */
export interface DocsTypeRoute {
  typeId: string;
  typeCode: string;
  fileType: string;
  contentType: string;
  maxBytes: number | null;
  folderId: string;
  folderCode: string;
  folderPath: string;
  subPathPattern: string;
  historyFolderId: string | null;
  historyFolderPath: string | null;
}

/**
 * One folder of the bucket.
 */
export interface DocsFolder {
  id: string;
  code: string;
  path: string;
}

/**
 * Fields of a new `docs_file` row.
 */
export interface NewDocsFile {
  route: DocsTypeRoute;
  key: string;
  originalName: string | null;
  bytes: number;
  checksum: string;
}

/**
 * Fields of one `logs_file_migration` row.
 */
export interface FileMigrationLog {
  runId: string;
  sourcePath: string;
  fileId: string | null;
  key: string | null;
  bytes: number | null;
  checksum: string | null;
  status: 'uploaded' | 'skipped' | 'failed';
  errorMessage: string | null;
}

// Master rows change rarely: reload them after this long, or when a code is missing
const cacheMs = 5 * 60 * 1000;

// Relations a file record needs for its type and folder codes
const fileRelations = { docsType: true, docsFolder: true } as const;

/**
 * A `docs_file` entity (with its type and folder) as a record.
 */
function ToFileRecord(entity: DocsFileEntity): DocsFileRecord {
  return {
    id: entity.id,
    docsTypeCode: entity.docsType?.code ?? '',
    folderCode: entity.docsFolder?.code ?? '',
    key: entity.objectKey,
    originalName: entity.originalName,
    bytes: entity.bytes,
    checksum: entity.checksum,
    historyDate: entity.historyDate?.toISOString() ?? null,
    createDate: entity.createDate.toISOString(),
  };
}

/**
 * Reads and writes the `docs_*` tables and `logs_file_migration`
 * (`docs/database-spec.md` sections 3 and 6.2) through TypeORM entities.
 * Deletes are soft.
 */
@Injectable()
export class DocsRepository {
  private routes = new Map<string, DocsTypeRoute>();
  private folders: DocsFolder[] = [];
  private loadedAt = 0;

  constructor(
    @InjectRepository(DocsTypeRelateEntity)
    private readonly relateRepository: Repository<DocsTypeRelateEntity>,
    @InjectRepository(DocsFolderEntity)
    private readonly folderRepository: Repository<DocsFolderEntity>,
    @InjectRepository(DocsFileEntity)
    private readonly fileRepository: Repository<DocsFileEntity>,
    @InjectRepository(LogsFileMigrationEntity)
    private readonly migrationLogRepository: Repository<LogsFileMigrationEntity>,
  ) {}

  /**
   * The active route of a file type, or null when the code is unknown.
   */
  async FindRoute(typeCode: string): Promise<DocsTypeRoute | null> {
    await this.LoadMaster(this.routes.has(typeCode));

    return this.routes.get(typeCode) ?? null;
  }

  /**
   * Every active folder of the bucket.
   */
  async FindFolders(): Promise<DocsFolder[]> {
    await this.LoadMaster(this.folders.length > 0);

    return this.folders;
  }

  /**
   * A registered file by id, or null.
   */
  async FindFileById(id: string): Promise<DocsFileRecord | null> {
    const entity = await this.fileRepository.findOne({
      where: { id, ...notDeleted },
      relations: fileRelations,
    });

    return entity ? ToFileRecord(entity) : null;
  }

  /**
   * A registered file by object key, or null.
   */
  async FindFileByKey(key: string): Promise<DocsFileRecord | null> {
    const entity = await this.fileRepository.findOne({
      where: { objectKey: key, ...notDeleted },
      relations: fileRelations,
    });

    return entity ? ToFileRecord(entity) : null;
  }

  /**
   * Insert a `docs_file` row and return it as a record.
   */
  async InsertFile(file: NewDocsFile): Promise<DocsFileRecord> {
    const saved = await this.fileRepository.save(
      this.fileRepository.create({
        docsTypeId: file.route.typeId,
        docsFolderId: file.route.folderId,
        objectKey: file.key,
        originalName: file.originalName,
        bytes: file.bytes,
        checksum: file.checksum,
        historyDate: null,
      }),
    );

    return {
      id: saved.id,
      docsTypeCode: file.route.typeCode,
      folderCode: file.route.folderCode,
      key: saved.objectKey,
      originalName: saved.originalName,
      bytes: saved.bytes,
      checksum: saved.checksum,
      historyDate: null,
      createDate: saved.createDate.toISOString(),
    };
  }

  /**
   * Soft delete a `docs_file` row.
   */
  async SoftDeleteFile(id: string): Promise<void> {
    await this.fileRepository.update({ id, ...notDeleted }, { isDelete: true });
  }

  /**
   * Soft delete every `docs_file` row whose key starts with `prefix`.
   * Returns the rows changed.
   */
  async SoftDeleteFilesUnder(prefix: string): Promise<number> {
    const result = await this.fileRepository
      .createQueryBuilder()
      .update(DocsFileEntity)
      .set({ isDelete: true })
      .where('is_delete = false')
      .andWhere('left(object_key, length(:prefix)) = :prefix')
      .setParameters({ prefix })
      .execute();

    return result.affected ?? 0;
  }

  /**
   * Point every file under `fromPrefix` at the same key under `toPrefix`,
   * in another folder, and set its history date. Returns the rows changed.
   */
  async MoveFilesToFolder(
    fromPrefix: string,
    toPrefix: string,
    toFolderId: string,
  ): Promise<number> {
    const result = await this.fileRepository
      .createQueryBuilder()
      .update(DocsFileEntity)
      .set({
        objectKey: () =>
          ':toPrefix || substr(object_key, length(:fromPrefix) + 1)',
        docsFolderId: toFolderId,
        historyDate: () => 'now()',
      })
      .where('is_delete = false')
      .andWhere('left(object_key, length(:fromPrefix)) = :fromPrefix')
      .setParameters({ fromPrefix, toPrefix })
      .execute();

    return result.affected ?? 0;
  }

  /**
   * Insert one `logs_file_migration` row.
   */
  async InsertMigrationLog(log: FileMigrationLog): Promise<void> {
    await this.migrationLogRepository.insert({
      runId: log.runId,
      sourcePath: log.sourcePath,
      docsFileId: log.fileId,
      objectKey: log.key,
      bytes: log.bytes,
      checksum: log.checksum,
      status: log.status,
      errorMessage: log.errorMessage,
    });
  }

  /**
   * Load the routes and folders when the cache is old, or when the caller
   * did not find what it looked for. Inactive or deleted types, relations
   * and folders are left out.
   */
  private async LoadMaster(found: boolean): Promise<void> {
    if (found && Date.now() - this.loadedAt < cacheMs) {
      return;
    }

    const [relates, folders] = await Promise.all([
      this.relateRepository.find({
        where: {
          ...notDeleted,
          isActive: true,
          docsType: { ...notDeleted, isActive: true },
          docsFolder: { ...notDeleted, isActive: true },
        },
        relations: { docsType: true, docsFolder: { historyFolder: true } },
      }),
      this.folderRepository.find({ where: { ...notDeleted, isActive: true } }),
    ]);
    const routes = new Map<string, DocsTypeRoute>();

    for (const relate of relates) {
      const type = relate.docsType;
      const folder = relate.docsFolder;

      if (!type || !folder) {
        continue;
      }

      const history =
        folder.historyFolder && !folder.historyFolder.isDelete
          ? folder.historyFolder
          : null;

      routes.set(type.code, {
        typeId: type.id,
        typeCode: type.code,
        fileType: type.fileType,
        contentType: type.contentType,
        maxBytes: type.maxBytes,
        folderId: folder.id,
        folderCode: folder.code,
        folderPath: folder.path,
        subPathPattern: relate.subPathPattern,
        historyFolderId: history?.id ?? null,
        historyFolderPath: history?.path ?? null,
      });
    }

    this.routes = routes;
    this.folders = folders.map((folder) => ({
      id: folder.id,
      code: folder.code,
      path: folder.path,
    }));
    this.loadedAt = Date.now();
  }
}
