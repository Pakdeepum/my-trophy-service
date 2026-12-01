import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Repository, SelectQueryBuilder } from 'typeorm';
import {
  IsUuid,
  TrnModelEntity,
  TrnModelFileEntity,
  TrnModelPartEntity,
} from '@app/common';
import type {
  ModelFile,
  ModelFileFormat,
  ModelFileRole,
  ModelPart,
  ModelPartRole,
  ModelRecord,
  ModelStatus,
} from '@app/contracts';
import type { HistoryModel, ModelRepository } from './model-repository.js';

// Folder of the files of the newest models (docs/database-spec.md 3.2)
const currentFolderPrefix = 'Model/Current/';

// Folder of the files of the replaced models
const historyFolderPrefix = 'Model/History/';

/**
 * A model row with its parts and files (each with its `docs_file` row) as a
 * record. Parts keep their stored order. A model without part rows (from
 * before P4) has no `parts`, one without base columns (before P6) no `base`.
 */
function ToModelRecord(entity: TrnModelEntity): ModelRecord {
  const parts: ModelPart[] = [...(entity.parts ?? [])]
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((part) => ({
      role: part.role as ModelPartRole,
      members: part.members as ModelPartRole[],
      ...(part.partName === null ? {} : { name: part.partName }),
      color: part.colorHex,
      triangleCount: part.triangleCount,
      volumeMm3: part.volumeMm3 ?? 0,
    }));
  const files: ModelFile[] = (entity.files ?? []).flatMap((file) =>
    file.file
      ? [
          {
            role: file.role as ModelFileRole,
            format: file.format as ModelFileFormat,
            path: file.file.objectKey,
            fileId: file.file.id,
            bytes: file.file.bytes,
          },
        ]
      : [],
  );
  const hasBase =
    entity.baseWidthMm !== null &&
    entity.baseDepthMm !== null &&
    entity.baseHeightMm !== null &&
    entity.basePocketFloorMm !== null &&
    entity.baseTriangleCount !== null &&
    entity.baseVolumeMm3 !== null;

  return {
    id: entity.id,
    projectId: entity.projectId,
    configHash: entity.configHash,
    files,
    ...(parts.length > 0 ? { parts } : {}),
    ...(hasBase
      ? {
          base: {
            widthMm: entity.baseWidthMm as number,
            depthMm: entity.baseDepthMm as number,
            heightMm: entity.baseHeightMm as number,
            pocketFloorMm: entity.basePocketFloorMm as number,
            triangleCount: entity.baseTriangleCount as number,
            volumeMm3: entity.baseVolumeMm3 as number,
          },
        }
      : {}),
    triangleCount: entity.triangleCount,
    stats: entity.stats,
    status: entity.status as ModelStatus,
    ...(entity.errorMessage === null ? {} : { error: entity.errorMessage }),
    createdAt: entity.createDate.toISOString(),
  };
}

/**
 * Models in `trn_model` with their parts (`trn_model_part`) and stored files
 * (`trn_model_file` + `docs_file`, so a file's key follows a move to
 * history). Reads join everything in one query; a new model is written in
 * one transaction.
 */
@Injectable()
export class TypeOrmModelRepository implements ModelRepository {
  constructor(
    @InjectRepository(TrnModelEntity)
    private readonly modelRepository: Repository<TrnModelEntity>,
  ) {}

  /**
   * The models of a project, newest first (none for an id that is not a
   * uuid).
   */
  async FindByProject(projectId: string): Promise<ModelRecord[]> {
    if (!IsUuid(projectId)) {
      return [];
    }

    const entities = await this.ModelQuery()
      .andWhere('m.projectId = :projectId', { projectId })
      .orderBy('m.createDate', 'DESC')
      .addOrderBy('m.id', 'ASC')
      .getMany();

    return entities.map(ToModelRecord);
  }

  /**
   * One model, or null.
   */
  async FindById(id: string): Promise<ModelRecord | null> {
    if (!IsUuid(id)) {
      return null;
    }

    const entity = await this.ModelQuery()
      .andWhere('m.id = :id', { id })
      .getOne();

    return entity ? ToModelRecord(entity) : null;
  }

  /**
   * Insert the model, its parts (in order) and its file rows in one
   * transaction, with the record's id and date.
   */
  async Create(record: ModelRecord): Promise<void> {
    const createDate = new Date(record.createdAt);

    await this.modelRepository.manager.transaction(async (manager) => {
      await manager.insert(TrnModelEntity, {
        id: record.id,
        projectId: record.projectId,
        configHash: record.configHash,
        status: record.status,
        errorMessage: record.error ?? null,
        triangleCount: record.triangleCount,
        stats: record.stats,
        baseWidthMm: record.base?.widthMm ?? null,
        baseDepthMm: record.base?.depthMm ?? null,
        baseHeightMm: record.base?.heightMm ?? null,
        basePocketFloorMm: record.base?.pocketFloorMm ?? null,
        baseTriangleCount: record.base?.triangleCount ?? null,
        baseVolumeMm3: record.base?.volumeMm3 ?? null,
        createDate,
        updateDate: createDate,
      });

      if (record.parts && record.parts.length > 0) {
        await manager.insert(
          TrnModelPartEntity,
          record.parts.map((part, sortOrder) => ({
            modelId: record.id,
            role: part.role,
            members: part.members ?? [part.role],
            partName: part.name ?? null,
            colorHex: part.color,
            triangleCount: part.triangleCount,
            volumeMm3: part.volumeMm3,
            sortOrder,
          })),
        );
      }

      if (record.files.length > 0) {
        await manager.insert(
          TrnModelFileEntity,
          record.files.map((file) => ({
            modelId: record.id,
            role: file.role,
            format: file.format,
            fileId: file.fileId,
          })),
        );
      }
    });
  }

  /**
   * Ids of the project's other models with at least one file whose key is
   * still in `Model/Current/`.
   */
  async FindIdsInCurrent(
    projectId: string,
    exceptModelId: string,
  ): Promise<string[]> {
    if (!IsUuid(projectId)) {
      return [];
    }

    const rows = await this.modelRepository
      .createQueryBuilder('m')
      .select('m.id', 'id')
      .distinct(true)
      .innerJoin('m.files', 'mf', 'mf.isDelete = false')
      .innerJoin('mf.file', 'd', 'd.isDelete = false')
      .where('m.projectId = :projectId', { projectId })
      .andWhere('m.id <> :exceptModelId', { exceptModelId })
      .andWhere('m.isDelete = false')
      .andWhere('d.objectKey like :prefix', {
        prefix: `${currentFolderPrefix}%`,
      })
      .getRawMany<{ id: string }>();

    return rows.map((row) => row.id);
  }

  /**
   * `ready` models whose file rows all point to `Model/History/` with a
   * history date before `cutoff`, and that have a newer `ready` model in
   * their project. The `docs_file` rows are read even when soft deleted, so
   * a model whose files were deleted but whose status did not change yet is
   * found again.
   */
  async FindHistoryOlderThan(cutoff: Date): Promise<HistoryModel[]> {
    const rows = await this.modelRepository
      .createQueryBuilder('m')
      .select('m.id', 'id')
      .addSelect('m.projectId', 'projectId')
      .addSelect('count(mf.id)::int', 'fileCount')
      .addSelect('coalesce(sum(d.bytes), 0)', 'bytes')
      .addSelect('max(d.historyDate)', 'movedAt')
      .innerJoin('m.files', 'mf', 'mf.isDelete = false')
      .innerJoin('mf.file', 'd')
      .where('m.isDelete = false')
      .andWhere('m.status = :ready', { ready: 'ready' })

      // Never the newest ready model of its project
      .andWhere(
        `exists (select 1 from trn_model n where n.project_id = m.project_id and n.status = 'ready' and not n.is_delete and n.create_date > m.create_date)`,
      )
      .groupBy('m.id')
      .addGroupBy('m.projectId')
      .having('bool_and(d.objectKey like :historyPrefix)', {
        historyPrefix: `${historyFolderPrefix}%`,
      })
      .andHaving('bool_and(coalesce(d.historyDate < :cutoff, false))', {
        cutoff,
      })
      .getRawMany<{
        id: string;
        projectId: string;
        fileCount: number;
        bytes: string | number;
        movedAt: Date | string;
      }>();

    return rows.map((row) => ({
      id: row.id,
      projectId: row.projectId,
      fileCount: Number(row.fileCount),
      bytes: Number(row.bytes),
      movedAt: new Date(row.movedAt).toISOString(),
    }));
  }

  /**
   * Mark a model `expired` and soft delete its `trn_model_file` rows in one
   * transaction.
   */
  async Expire(id: string): Promise<void> {
    await this.modelRepository.manager.transaction(async (manager) => {
      await manager.update(
        TrnModelFileEntity,
        { modelId: id, isDelete: false },
        { isDelete: true },
      );
      await manager.update(
        TrnModelEntity,
        { id, isDelete: false },
        { status: 'expired' },
      );
    });
  }

  /**
   * Models with their parts and files (with the `docs_file` rows), without
   * deleted rows.
   */
  private ModelQuery(): SelectQueryBuilder<TrnModelEntity> {
    return this.modelRepository
      .createQueryBuilder('m')
      .leftJoinAndSelect('m.parts', 'mp', 'mp.isDelete = false')
      .leftJoinAndSelect('m.files', 'mf', 'mf.isDelete = false')
      .leftJoinAndSelect('mf.file', 'd', 'd.isDelete = false')
      .where('m.isDelete = false');
  }
}
