import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  OneToMany,
  type Relation,
} from 'typeorm';
import type { ModelStats } from '@app/contracts';
import { AppBaseEntity } from './app-base.entity.js';
import { DocsFileEntity } from './docs.entities.js';
import { MstFilamentEntity, MstFilamentTypeEntity } from './mst.entities.js';

/**
 * `trn_project`: one project and its settings (`docs/database-spec.md` 5.1).
 */
@Entity({ name: 'trn_project' })
export class TrnProjectEntity extends AppBaseEntity {
  @Column({ type: 'text' })
  name: string;

  @Column({ name: 'area_center_lat', type: 'double precision' })
  areaCenterLat: number;

  @Column({ name: 'area_center_lon', type: 'double precision' })
  areaCenterLon: number;

  @Column({ name: 'area_size_meters', type: 'double precision' })
  areaSizeMeters: number;

  @Column({ name: 'area_padding_pct', type: 'double precision' })
  areaPaddingPct: number;

  @Column({ name: 'frame_shape', type: 'text' })
  frameShape: string;

  @Column({ name: 'frame_size_mm', type: 'integer' })
  frameSizeMm: number;

  @Column({ name: 'terrain_exaggeration_mode', type: 'text' })
  terrainExaggerationMode: string;

  @Column({ name: 'terrain_exaggeration', type: 'double precision' })
  terrainExaggeration: number;

  @Column({ name: 'terrain_target_relief_mm', type: 'double precision' })
  terrainTargetReliefMm: number;

  @Column({ name: 'terrain_min_thickness_mm', type: 'double precision' })
  terrainMinThicknessMm: number;

  @Column({ name: 'terrain_cell_mm', type: 'double precision' })
  terrainCellMm: number;

  @Column({ name: 'route_width_mm', type: 'double precision' })
  routeWidthMm: number;

  @Column({ name: 'buildings_enabled', type: 'boolean' })
  buildingsEnabled: boolean;

  @Column({ name: 'buildings_mode', type: 'text' })
  buildingsMode: string;

  @Column({ name: 'roads_enabled', type: 'boolean' })
  roadsEnabled: boolean;

  @Column({ name: 'print_nozzle_mm', type: 'double precision' })
  printNozzleMm: number;

  @Column({ name: 'filament_type_id', type: 'uuid' })
  filamentTypeId: string;

  @ManyToOne(() => MstFilamentTypeEntity)
  @JoinColumn({ name: 'filament_type_id' })
  filamentType?: Relation<MstFilamentTypeEntity>;

  @Column({ name: 'max_colors', type: 'integer' })
  maxColors: number;

  @Column({ name: 'plate_lines', type: 'text', array: true, default: '{}' })
  plateLines: string[];

  // Inverse sides, for joins only (deleted rows are filtered in the join)
  @OneToMany(() => TrnProjectFilamentEntity, (slot) => slot.project)
  filaments?: Relation<TrnProjectFilamentEntity>[];

  @OneToMany(() => TrnGpxFileEntity, (gpxFile) => gpxFile.project)
  gpxFiles?: Relation<TrnGpxFileEntity>[];
}

/**
 * `trn_project_filament`: the catalog filament of one color slot (5.2).
 */
@Entity({ name: 'trn_project_filament' })
export class TrnProjectFilamentEntity extends AppBaseEntity {
  @Column({ name: 'project_id', type: 'uuid' })
  projectId: string;

  @ManyToOne(() => TrnProjectEntity)
  @JoinColumn({ name: 'project_id' })
  project?: Relation<TrnProjectEntity>;

  @Column({ name: 'color_slot', type: 'text' })
  colorSlot: string;

  @Column({ name: 'filament_id', type: 'uuid' })
  filamentId: string;

  @ManyToOne(() => MstFilamentEntity)
  @JoinColumn({ name: 'filament_id' })
  filament?: Relation<MstFilamentEntity>;
}

/**
 * `trn_gpx_file`: the GPX upload of a project and its parsed route (5.3).
 * `routePath` is `[lon, lat][]` (up to 5000 points), so it is left out of
 * reads unless selected (`addSelect`).
 */
@Entity({ name: 'trn_gpx_file' })
export class TrnGpxFileEntity extends AppBaseEntity {
  @Column({ name: 'project_id', type: 'uuid' })
  projectId: string;

  @ManyToOne(() => TrnProjectEntity)
  @JoinColumn({ name: 'project_id' })
  project?: Relation<TrnProjectEntity>;

  @Column({ name: 'file_id', type: 'uuid' })
  fileId: string;

  @ManyToOne(() => DocsFileEntity)
  @JoinColumn({ name: 'file_id' })
  file?: Relation<DocsFileEntity>;

  @Column({ type: 'text' })
  source: string;

  @Column({ name: 'segment_count', type: 'integer' })
  segmentCount: number;

  @Column({ name: 'point_count', type: 'integer' })
  pointCount: number;

  @Column({ name: 'skipped_points', type: 'integer' })
  skippedPoints: number;

  @Column({ name: 'distance_meters', type: 'double precision' })
  distanceMeters: number;

  @Column({ name: 'bbox_min_lon', type: 'double precision' })
  bboxMinLon: number;

  @Column({ name: 'bbox_min_lat', type: 'double precision' })
  bboxMinLat: number;

  @Column({ name: 'bbox_max_lon', type: 'double precision' })
  bboxMaxLon: number;

  @Column({ name: 'bbox_max_lat', type: 'double precision' })
  bboxMaxLat: number;

  @Column({ name: 'route_path', type: 'jsonb', select: false })
  routePath: [number, number][];
}

/**
 * `trn_model`: one generated model (5.4). `stats` is `ModelStats`; the
 * `base*` columns describe its base tray (null before P6).
 */
@Entity({ name: 'trn_model' })
export class TrnModelEntity extends AppBaseEntity {
  @Column({ name: 'project_id', type: 'uuid' })
  projectId: string;

  @ManyToOne(() => TrnProjectEntity)
  @JoinColumn({ name: 'project_id' })
  project?: Relation<TrnProjectEntity>;

  @Column({ name: 'config_hash', type: 'text' })
  configHash: string;

  @Column({ type: 'text' })
  status: string;

  @Column({ name: 'error_message', type: 'text', nullable: true })
  errorMessage: string | null;

  @Column({ name: 'triangle_count', type: 'integer' })
  triangleCount: number;

  @Column({ type: 'jsonb' })
  stats: ModelStats;

  @Column({ name: 'base_width_mm', type: 'double precision', nullable: true })
  baseWidthMm: number | null;

  @Column({ name: 'base_depth_mm', type: 'double precision', nullable: true })
  baseDepthMm: number | null;

  @Column({ name: 'base_height_mm', type: 'double precision', nullable: true })
  baseHeightMm: number | null;

  @Column({
    name: 'base_pocket_floor_mm',
    type: 'double precision',
    nullable: true,
  })
  basePocketFloorMm: number | null;

  @Column({ name: 'base_triangle_count', type: 'integer', nullable: true })
  baseTriangleCount: number | null;

  @Column({ name: 'base_volume_mm3', type: 'double precision', nullable: true })
  baseVolumeMm3: number | null;

  // Inverse sides, for joins only (deleted rows are filtered in the join)
  @OneToMany(() => TrnModelPartEntity, (part) => part.model)
  parts?: Relation<TrnModelPartEntity>[];

  @OneToMany(() => TrnModelFileEntity, (file) => file.model)
  files?: Relation<TrnModelFileEntity>[];
}

/**
 * `trn_model_part`: one printable part (one filament) of a model (5.5).
 */
@Entity({ name: 'trn_model_part' })
export class TrnModelPartEntity extends AppBaseEntity {
  @Column({ name: 'model_id', type: 'uuid' })
  modelId: string;

  @ManyToOne(() => TrnModelEntity)
  @JoinColumn({ name: 'model_id' })
  model?: Relation<TrnModelEntity>;

  @Column({ type: 'text' })
  role: string;

  @Column({ type: 'text', array: true })
  members: string[];

  @Column({ name: 'part_name', type: 'text', nullable: true })
  partName: string | null;

  @Column({ name: 'color_hex', type: 'text' })
  colorHex: string;

  @Column({ name: 'triangle_count', type: 'integer' })
  triangleCount: number;

  @Column({ name: 'volume_mm3', type: 'double precision', nullable: true })
  volumeMm3: number | null;

  @Column({ name: 'sort_order', type: 'integer' })
  sortOrder: number;
}

/**
 * `trn_model_file`: one stored file of a model (5.6).
 */
@Entity({ name: 'trn_model_file' })
export class TrnModelFileEntity extends AppBaseEntity {
  @Column({ name: 'model_id', type: 'uuid' })
  modelId: string;

  @ManyToOne(() => TrnModelEntity)
  @JoinColumn({ name: 'model_id' })
  model?: Relation<TrnModelEntity>;

  @Column({ type: 'text' })
  role: string;

  @Column({ type: 'text' })
  format: string;

  @Column({ name: 'file_id', type: 'uuid' })
  fileId: string;

  @ManyToOne(() => DocsFileEntity)
  @JoinColumn({ name: 'file_id' })
  file?: Relation<DocsFileEntity>;
}
