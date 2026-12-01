import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { EntityManager, Repository, SelectQueryBuilder } from 'typeorm';
import {
  DocsFileEntity,
  IsUuid,
  MstFilamentEntity,
  MstFilamentTypeEntity,
  notDeleted,
  TrnGpxFileEntity,
  TrnProjectEntity,
  TrnProjectFilamentEntity,
} from '@app/common';
import {
  colorSlots,
  type BuildingMode,
  type ColorLimit,
  type ExaggerationMode,
  type FilamentMaterial,
  type FrameShape,
  type FrameSizeMm,
  type GpxFileRecord,
  type GpxFileSummary,
  type GpxSource,
  type NozzleMm,
  type ProjectRecord,
  type SlotFilaments,
} from '@app/contracts';
import type {
  GpxUpload,
  ProjectRepository,
  StoredProject,
} from './project-repository.js';

// docs_type of a GPX upload (docs/database-spec.md 3.1)
const gpxDocsType = 'GPX';

/**
 * A GPX row with its `docs_file` row as a summary (no route points).
 */
function ToGpxSummary(
  entity: TrnGpxFileEntity,
  file: DocsFileEntity,
): GpxFileSummary {
  return {
    id: entity.id,
    projectId: entity.projectId,
    fileId: file.id,
    objectKey: file.objectKey,
    originalName: file.originalName ?? '',
    bytes: file.bytes,
    source: entity.source as GpxSource,
    segmentCount: entity.segmentCount,
    pointCount: entity.pointCount,
    skippedPoints: entity.skippedPoints,
    distanceMeters: entity.distanceMeters,
    bbox: [
      entity.bboxMinLon,
      entity.bboxMinLat,
      entity.bboxMaxLon,
      entity.bboxMaxLat,
    ],
    uploadedAt: entity.createDate.toISOString(),
  };
}

/**
 * A project row (with its type, slots and GPX upload joined) as stored.
 * Slots without a row stay out; `WithProjectDefaults` fills them. Null when
 * the GPX upload is missing.
 */
function ToStoredProject(entity: TrnProjectEntity): StoredProject | null {
  const gpxFile = entity.gpxFiles?.[0];

  if (!gpxFile?.file || !entity.filamentType) {
    return null;
  }

  const filaments = Object.fromEntries(
    (entity.filaments ?? []).flatMap((slot) =>
      slot.filament ? [[slot.colorSlot, slot.filament.code]] : [],
    ),
  ) as SlotFilaments;

  return {
    project: {
      id: entity.id,
      name: entity.name,
      gpxFileId: gpxFile.id,
      area: {
        centerLat: entity.areaCenterLat,
        centerLon: entity.areaCenterLon,
        sizeMeters: entity.areaSizeMeters,
        paddingPct: entity.areaPaddingPct,
      },
      frame: {
        shape: entity.frameShape as FrameShape,
        sizeMm: entity.frameSizeMm as FrameSizeMm,
      },
      terrain: {
        exaggerationMode: entity.terrainExaggerationMode as ExaggerationMode,
        exaggeration: entity.terrainExaggeration,
        targetReliefMm: entity.terrainTargetReliefMm,
        minThicknessMm: entity.terrainMinThicknessMm,
        cellMm: entity.terrainCellMm,
      },
      route: { widthMm: entity.routeWidthMm },
      buildings: {
        enabled: entity.buildingsEnabled,
        mode: entity.buildingsMode as BuildingMode,
      },
      roads: { enabled: entity.roadsEnabled },
      print: { nozzleMm: entity.printNozzleMm as NozzleMm },
      colors: {
        material: entity.filamentType.code as FilamentMaterial,
        filaments,
        maxColors: entity.maxColors as ColorLimit,
      },
      plate: { lines: entity.plateLines },
      createdAt: entity.createDate.toISOString(),
      updatedAt: entity.updateDate.toISOString(),
    },
    gpxFile: ToGpxSummary(gpxFile, gpxFile.file),
  };
}

/**
 * The `trn_project` columns of a record (not the id or dates).
 */
function ProjectColumns(
  project: ProjectRecord,
  filamentTypeId: string,
): Partial<TrnProjectEntity> {
  return {
    name: project.name,
    areaCenterLat: project.area.centerLat,
    areaCenterLon: project.area.centerLon,
    areaSizeMeters: project.area.sizeMeters,
    areaPaddingPct: project.area.paddingPct,
    frameShape: project.frame.shape,
    frameSizeMm: project.frame.sizeMm,
    terrainExaggerationMode: project.terrain.exaggerationMode,
    terrainExaggeration: project.terrain.exaggeration,
    terrainTargetReliefMm: project.terrain.targetReliefMm,
    terrainMinThicknessMm: project.terrain.minThicknessMm,
    terrainCellMm: project.terrain.cellMm,
    routeWidthMm: project.route.widthMm,
    buildingsEnabled: project.buildings.enabled,
    buildingsMode: project.buildings.mode,
    roadsEnabled: project.roads.enabled,
    printNozzleMm: project.print.nozzleMm,
    filamentTypeId,
    maxColors: project.colors.maxColors,
    plateLines: project.plate.lines,
  };
}

/**
 * Projects in `trn_project` with their color slots (`trn_project_filament`,
 * filament codes in the API) and GPX upload (`trn_gpx_file` + `docs_file`).
 * Reads join everything in one query; the route points are read only when
 * asked for. Updates lock the project row (`FOR UPDATE`), so updates of one
 * project run one at a time on every instance.
 */
@Injectable()
export class TypeOrmProjectRepository implements ProjectRepository {
  // Ids of the filament codes and material codes; reloaded on a miss
  private filamentIds = new Map<string, string>();
  private typeIds = new Map<string, string>();

  constructor(
    @InjectRepository(TrnProjectEntity)
    private readonly projectRepository: Repository<TrnProjectEntity>,
    @InjectRepository(TrnGpxFileEntity)
    private readonly gpxRepository: Repository<TrnGpxFileEntity>,
    @InjectRepository(DocsFileEntity)
    private readonly fileRepository: Repository<DocsFileEntity>,
    @InjectRepository(MstFilamentEntity)
    private readonly filamentRepository: Repository<MstFilamentEntity>,
    @InjectRepository(MstFilamentTypeEntity)
    private readonly typeRepository: Repository<MstFilamentTypeEntity>,
  ) {}

  /**
   * Every project that has a GPX upload.
   */
  async FindAll(): Promise<StoredProject[]> {
    const entities = await this.ProjectQuery(
      this.projectRepository.manager,
    ).getMany();

    return entities.flatMap((entity) => ToStoredProject(entity) ?? []);
  }

  /**
   * One project with its GPX upload, or null (also for an id that is not a
   * uuid).
   */
  async FindById(id: string): Promise<StoredProject | null> {
    if (!IsUuid(id)) {
      return null;
    }

    const entity = await this.ProjectQuery(this.projectRepository.manager)
      .andWhere('p.id = :id', { id })
      .getOne();

    return entity ? ToStoredProject(entity) : null;
  }

  /**
   * True when the project exists.
   */
  Exists(id: string): Promise<boolean> {
    return IsUuid(id)
      ? this.projectRepository.exists({ where: { id, ...notDeleted } })
      : Promise.resolve(false);
  }

  /**
   * The GPX upload of a project with its route points, or null.
   */
  async FindGpxFile(projectId: string): Promise<GpxFileRecord | null> {
    if (!IsUuid(projectId)) {
      return null;
    }

    const entity = await this.gpxRepository
      .createQueryBuilder('g')
      .addSelect('g.routePath')
      .innerJoinAndSelect('g.file', 'd')
      .innerJoin('g.project', 'p', 'p.isDelete = false')
      .where('g.projectId = :projectId', { projectId })
      .andWhere('g.isDelete = false')
      .getOne();

    return entity?.file
      ? { ...ToGpxSummary(entity, entity.file), routePath: entity.routePath }
      : null;
  }

  /**
   * A registered GPX file by its `docs_file` id, or null (another type,
   * deleted, or unknown).
   */
  async FindGpxUpload(fileId: string): Promise<GpxUpload | null> {
    if (!IsUuid(fileId)) {
      return null;
    }

    const row = await this.fileRepository.findOne({
      where: { id: fileId, ...notDeleted },
      relations: { docsType: true },
    });

    return row?.docsType?.code === gpxDocsType
      ? {
          fileId: row.id,
          objectKey: row.objectKey,
          originalName: row.originalName,
          bytes: row.bytes,
        }
      : null;
  }

  /**
   * Insert the project, its color slots and its GPX row in one transaction,
   * with the record's ids and dates. The GPX file must be registered
   * (`gpxFile.fileId`).
   */
  async Create(project: ProjectRecord, gpxFile: GpxFileRecord): Promise<void> {
    const { typeId, filamentIds } = await this.IdsFor(project);

    await this.projectRepository.manager.transaction(async (manager) => {
      await manager.insert(TrnProjectEntity, {
        id: project.id,
        ...ProjectColumns(project, typeId),
        createDate: new Date(project.createdAt),
        updateDate: new Date(project.updatedAt),
      });
      await manager.insert(
        TrnProjectFilamentEntity,
        colorSlots.map((slot) => ({
          projectId: project.id,
          colorSlot: slot,
          filamentId: filamentIds.get(project.colors.filaments[slot]),
        })),
      );
      await manager.insert(TrnGpxFileEntity, {
        id: gpxFile.id,
        projectId: project.id,
        fileId: gpxFile.fileId,
        source: gpxFile.source,
        segmentCount: gpxFile.segmentCount,
        pointCount: gpxFile.pointCount,
        skippedPoints: gpxFile.skippedPoints,
        distanceMeters: gpxFile.distanceMeters,
        bboxMinLon: gpxFile.bbox[0],
        bboxMinLat: gpxFile.bbox[1],
        bboxMaxLon: gpxFile.bbox[2],
        bboxMaxLat: gpxFile.bbox[3],
        routePath: gpxFile.routePath,
        createDate: new Date(gpxFile.uploadedAt),
        updateDate: new Date(gpxFile.uploadedAt),
      });
    });
  }

  /**
   * Lock the project row (`FOR UPDATE OF p`), apply `Change`, then write
   * every project column and the color slots that changed (upsert, so a
   * slot without a row gets one). The database sets `update_date`; the
   * returned record carries it.
   */
  UpdateLocked(
    id: string,
    Change: (stored: StoredProject) => ProjectRecord,
  ): Promise<StoredProject | null> {
    if (!IsUuid(id)) {
      return Promise.resolve(null);
    }

    return this.projectRepository.manager.transaction(async (manager) => {
      const entity = await this.ProjectQuery(manager)
        .andWhere('p.id = :id', { id })
        .setLock('pessimistic_write', undefined, ['p'])
        .getOne();
      const stored = entity ? ToStoredProject(entity) : null;

      if (!stored) {
        return null;
      }

      const changed = Change(stored);
      const { typeId, filamentIds } = await this.IdsFor(changed);
      const updated = await manager
        .createQueryBuilder()
        .update(TrnProjectEntity)
        .set(ProjectColumns(changed, typeId))
        .where('id = :id', { id })
        .returning('update_date')
        .execute();
      const changedSlots = colorSlots.filter(
        (slot) =>
          stored.project.colors.filaments[slot] !==
          changed.colors.filaments[slot],
      );

      if (changedSlots.length > 0) {
        await manager
          .createQueryBuilder()
          .insert()
          .into(TrnProjectFilamentEntity)
          .values(
            changedSlots.map((slot) => ({
              projectId: id,
              colorSlot: slot,
              filamentId: filamentIds.get(changed.colors.filaments[slot]),
            })),
          )
          .orUpdate(['filament_id'], ['project_id', 'color_slot'], {
            indexPredicate: 'not is_delete',
          })
          .execute();
      }

      const raw = updated.raw as { update_date?: Date }[];
      const updateDate = raw[0]?.update_date ?? new Date(changed.updatedAt);

      return {
        project: { ...changed, updatedAt: updateDate.toISOString() },
        gpxFile: stored.gpxFile,
      };
    });
  }

  /**
   * Projects with their material, slots (with the filament codes) and GPX
   * upload (with its `docs_file` row), without deleted rows.
   */
  private ProjectQuery(
    manager: EntityManager,
  ): SelectQueryBuilder<TrnProjectEntity> {
    return manager
      .createQueryBuilder(TrnProjectEntity, 'p')
      .innerJoinAndSelect('p.filamentType', 't')
      .innerJoinAndSelect('p.gpxFiles', 'g', 'g.isDelete = false')
      .innerJoinAndSelect('g.file', 'd')
      .leftJoinAndSelect('p.filaments', 'pf', 'pf.isDelete = false')
      .leftJoinAndSelect('pf.filament', 'f')
      .where('p.isDelete = false');
  }

  /**
   * The row ids of a record's material and slot filaments. The cached ids
   * are reloaded once when one is missing; a code still unknown throws.
   */
  private async IdsFor(
    project: ProjectRecord,
  ): Promise<{ typeId: string; filamentIds: Map<string, string> }> {
    const codes = Object.values(project.colors.filaments);
    const AllKnown = (): boolean =>
      this.typeIds.has(project.colors.material) &&
      codes.every((code) => this.filamentIds.has(code));

    if (!AllKnown()) {
      const [filaments, types] = await Promise.all([
        this.filamentRepository.find({ where: notDeleted }),
        this.typeRepository.find({ where: notDeleted }),
      ]);

      this.filamentIds = new Map(filaments.map((row) => [row.code, row.id]));
      this.typeIds = new Map(types.map((row) => [row.code, row.id]));
    }

    const typeId = this.typeIds.get(project.colors.material);
    const unknown = codes.filter((code) => !this.filamentIds.has(code));

    if (!typeId || unknown.length > 0) {
      throw new Error(
        `Unknown material ${project.colors.material} or filaments ${unknown.join(', ')}`,
      );
    }

    return { typeId, filamentIds: this.filamentIds };
  }
}
