import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Repository as TypeOrmRepository } from 'typeorm';
import {
  DocsFileEntity,
  MstLandmarkModelEntity,
  notDeleted,
} from '@app/common';
import type { LandmarkModelFile, LandmarkModelRecord } from '@app/contracts';
import type { Repository } from './repository.js';

/**
 * A landmark model row (with its STL `docs_file` row) as a record. The file
 * name and size live in `docs_file`; `storedPath` is the R2 key.
 */
function ToRecord(entity: MstLandmarkModelEntity): LandmarkModelRecord {
  return {
    id: entity.id,
    name: entity.name,
    wikidata: entity.wikidata,
    osmId: entity.osmId,
    point: [entity.pointLon, entity.pointLat],
    rotationDeg: entity.rotationDeg,
    file: {
      storedPath: entity.stlFile?.objectKey ?? '',
      originalName: entity.stlFile?.originalName ?? '',
      bytes: entity.stlFile?.bytes ?? 0,
      triangleCount: entity.triangleCount,
      sizeUnits: [entity.sizeXUnits, entity.sizeYUnits, entity.sizeZUnits],
    },
    createdAt: entity.createDate.toISOString(),
    updatedAt: entity.updateDate.toISOString(),
  };
}

/**
 * Landmark models in `mst_landmark_model`. The STL must already be
 * registered in `docs_file` (by file-service); it is found by its key.
 * Deletes are soft.
 */
@Injectable()
export class TypeOrmLandmarkModelRepository implements Repository<LandmarkModelRecord> {
  constructor(
    @InjectRepository(MstLandmarkModelEntity)
    private readonly modelRepository: TypeOrmRepository<MstLandmarkModelEntity>,
    @InjectRepository(DocsFileEntity)
    private readonly fileRepository: TypeOrmRepository<DocsFileEntity>,
  ) {}

  /**
   * One landmark model, or null.
   */
  async FindById(id: string): Promise<LandmarkModelRecord | null> {
    const entity = await this.modelRepository.findOne({
      where: { id, ...notDeleted },
      relations: { stlFile: true },
    });

    return entity ? ToRecord(entity) : null;
  }

  /**
   * Every landmark model. Filters are not supported (no caller uses one).
   */
  async FindAll(
    filter?: Partial<LandmarkModelRecord>,
  ): Promise<LandmarkModelRecord[]> {
    if (filter && Object.keys(filter).length > 0) {
      throw new Error('Landmark model filters are not supported');
    }

    const entities = await this.modelRepository.find({
      where: notDeleted,
      relations: { stlFile: true },
    });

    return entities.map(ToRecord);
  }

  /**
   * Insert a landmark model with the record's id and dates.
   */
  async Create(record: LandmarkModelRecord): Promise<LandmarkModelRecord> {
    await this.modelRepository.insert({
      id: record.id,
      name: record.name,
      wikidata: record.wikidata,
      osmId: record.osmId,
      pointLon: record.point[0],
      pointLat: record.point[1],
      rotationDeg: record.rotationDeg,
      ...(await this.FileColumns(record.file)),
      createDate: new Date(record.createdAt),
      updateDate: new Date(record.updatedAt),
    });

    return this.Require(record.id);
  }

  /**
   * Change the fields and, with `file`, the STL. Returns null when the id
   * is unknown or deleted.
   */
  async Update(
    id: string,
    patch: Partial<Omit<LandmarkModelRecord, 'id'>>,
  ): Promise<LandmarkModelRecord | null> {
    const columns: Partial<MstLandmarkModelEntity> = {
      ...(patch.name === undefined ? {} : { name: patch.name }),
      ...(patch.wikidata === undefined ? {} : { wikidata: patch.wikidata }),
      ...(patch.osmId === undefined ? {} : { osmId: patch.osmId }),
      ...(patch.point === undefined
        ? {}
        : { pointLon: patch.point[0], pointLat: patch.point[1] }),
      ...(patch.rotationDeg === undefined
        ? {}
        : { rotationDeg: patch.rotationDeg }),
      ...(patch.file === undefined ? {} : await this.FileColumns(patch.file)),
      ...(patch.updatedAt === undefined
        ? {}
        : { updateDate: new Date(patch.updatedAt) }),
    };
    const result = await this.modelRepository.update(
      { id, ...notDeleted },
      columns,
    );

    return result.affected ? this.FindById(id) : null;
  }

  /**
   * Soft delete a landmark model. Returns false when the id is unknown.
   */
  async Delete(id: string): Promise<boolean> {
    const result = await this.modelRepository.update(
      { id, ...notDeleted },
      { isDelete: true },
    );

    return Boolean(result.affected);
  }

  /**
   * The columns of a file: its `docs_file` id (found by key) and the facts
   * that are not in `docs_file`. A key with no row is an error: the gateway
   * registers the file before it sends the record.
   */
  private async FileColumns(
    file: LandmarkModelFile,
  ): Promise<Partial<MstLandmarkModelEntity>> {
    const row = await this.fileRepository.findOne({
      where: { objectKey: file.storedPath, ...notDeleted },
    });

    if (!row) {
      throw new Error(
        `Landmark model file ${file.storedPath} is not registered`,
      );
    }

    return {
      stlFileId: row.id,
      triangleCount: file.triangleCount,
      sizeXUnits: file.sizeUnits[0],
      sizeYUnits: file.sizeUnits[1],
      sizeZUnits: file.sizeUnits[2],
    };
  }

  /**
   * A landmark model that must exist.
   */
  private async Require(id: string): Promise<LandmarkModelRecord> {
    const record = await this.FindById(id);

    if (!record) {
      throw new Error(`Landmark model ${id} was not saved`);
    }

    return record;
  }
}
