import { Column, Entity, JoinColumn, ManyToOne, type Relation } from 'typeorm';
import { AppBaseEntity } from './app-base.entity.js';
import { DocsFileEntity } from './docs.entities.js';

/**
 * `mst_filament_brand`: a filament maker (`docs/database-spec.md` 4.1).
 */
@Entity({ name: 'mst_filament_brand' })
export class MstFilamentBrandEntity extends AppBaseEntity {
  @Column({ type: 'text' })
  code: string;

  @Column({ type: 'text' })
  name: string;
}

/**
 * `mst_filament_type`: a filament material, `pla` or `petg` (4.2).
 */
@Entity({ name: 'mst_filament_type' })
export class MstFilamentTypeEntity extends AppBaseEntity {
  @Column({ type: 'text' })
  code: string;

  @Column({ type: 'text' })
  name: string;
}

/**
 * `mst_filament`: one filament sold in the market (4.3). `code` is the old
 * string id that the API uses; `isActive` false hides it from the picker.
 */
@Entity({ name: 'mst_filament' })
export class MstFilamentEntity extends AppBaseEntity {
  @Column({ type: 'text' })
  code: string;

  @Column({ name: 'filament_brand_id', type: 'uuid' })
  filamentBrandId: string;

  @ManyToOne(() => MstFilamentBrandEntity)
  @JoinColumn({ name: 'filament_brand_id' })
  filamentBrand?: Relation<MstFilamentBrandEntity>;

  @Column({ name: 'filament_type_id', type: 'uuid' })
  filamentTypeId: string;

  @ManyToOne(() => MstFilamentTypeEntity)
  @JoinColumn({ name: 'filament_type_id' })
  filamentType?: Relation<MstFilamentTypeEntity>;

  @Column({ name: 'product_line', type: 'text' })
  productLine: string;

  @Column({ name: 'color_name', type: 'text' })
  colorName: string;

  @Column({ name: 'vendor_code', type: 'text', nullable: true })
  vendorCode: string | null;

  @Column({ type: 'text' })
  hex: string;

  @Column({ name: 'sort_order', type: 'integer', default: 1000000 })
  sortOrder: number;
}

/**
 * `mst_base`: the standalone base tray of one shape and size (4.4).
 */
@Entity({ name: 'mst_base' })
export class MstBaseEntity extends AppBaseEntity {
  @Column({ name: 'frame_shape', type: 'text' })
  frameShape: string;

  @Column({ name: 'size_mm', type: 'integer' })
  sizeMm: number;

  @Column({ name: 'rim_width_mm', type: 'double precision' })
  rimWidthMm: number;

  @Column({ name: 'width_mm', type: 'double precision' })
  widthMm: number;

  @Column({ name: 'depth_mm', type: 'double precision' })
  depthMm: number;

  @Column({ name: 'height_mm', type: 'double precision' })
  heightMm: number;

  @Column({ name: 'pocket_floor_mm', type: 'double precision' })
  pocketFloorMm: number;

  @Column({ name: 'triangle_count', type: 'integer' })
  triangleCount: number;

  @Column({ name: 'volume_mm3', type: 'double precision' })
  volumeMm3: number;

  @Column({ name: 'pipeline_version', type: 'integer' })
  pipelineVersion: number;

  @Column({ name: 'stl_file_id', type: 'uuid', nullable: true })
  stlFileId: string | null;

  @ManyToOne(() => DocsFileEntity)
  @JoinColumn({ name: 'stl_file_id' })
  stlFile?: Relation<DocsFileEntity> | null;
}

/**
 * `mst_landmark_model`: an uploaded 3D model that prints in place of one OSM
 * building (4.5).
 */
@Entity({ name: 'mst_landmark_model' })
export class MstLandmarkModelEntity extends AppBaseEntity {
  @Column({ type: 'text' })
  name: string;

  @Column({ type: 'text', nullable: true })
  wikidata: string | null;

  // Null for a model placed on a point picked on the map
  @Column({ name: 'osm_id', type: 'text', nullable: true })
  osmId: string | null;

  @Column({ name: 'point_lon', type: 'double precision' })
  pointLon: number;

  @Column({ name: 'point_lat', type: 'double precision' })
  pointLat: number;

  @Column({ name: 'rotation_deg', type: 'integer' })
  rotationDeg: number;

  @Column({ name: 'stl_file_id', type: 'uuid' })
  stlFileId: string;

  @ManyToOne(() => DocsFileEntity)
  @JoinColumn({ name: 'stl_file_id' })
  stlFile?: Relation<DocsFileEntity>;

  @Column({ name: 'triangle_count', type: 'integer' })
  triangleCount: number;

  @Column({ name: 'size_x_units', type: 'double precision' })
  sizeXUnits: number;

  @Column({ name: 'size_y_units', type: 'double precision' })
  sizeYUnits: number;

  @Column({ name: 'size_z_units', type: 'double precision' })
  sizeZUnits: number;
}
