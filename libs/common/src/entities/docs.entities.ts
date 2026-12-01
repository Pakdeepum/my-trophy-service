import { Column, Entity, JoinColumn, ManyToOne, type Relation } from 'typeorm';
import { AppBaseEntity, bigintTransformer } from './app-base.entity.js';

/**
 * `docs_type`: a kind of file (`docs/database-spec.md` 3.1).
 */
@Entity({ name: 'docs_type' })
export class DocsTypeEntity extends AppBaseEntity {
  @Column({ type: 'text' })
  code: string;

  @Column({ type: 'text' })
  name: string;

  @Column({ name: 'file_type', type: 'text' })
  fileType: string;

  @Column({ name: 'content_type', type: 'text' })
  contentType: string;

  @Column({
    name: 'max_bytes',
    type: 'bigint',
    nullable: true,
    transformer: bigintTransformer,
  })
  maxBytes: number | null;
}

/**
 * `docs_folder`: a folder (key prefix) of the bucket (3.2).
 */
@Entity({ name: 'docs_folder' })
export class DocsFolderEntity extends AppBaseEntity {
  @Column({ type: 'text' })
  code: string;

  @Column({ type: 'text' })
  name: string;

  @Column({ name: 'parent_id', type: 'uuid', nullable: true })
  parentId: string | null;

  @ManyToOne(() => DocsFolderEntity)
  @JoinColumn({ name: 'parent_id' })
  parent?: Relation<DocsFolderEntity> | null;

  @Column({ type: 'text' })
  path: string;

  @Column({ name: 'history_folder_id', type: 'uuid', nullable: true })
  historyFolderId: string | null;

  @ManyToOne(() => DocsFolderEntity)
  @JoinColumn({ name: 'history_folder_id' })
  historyFolder?: Relation<DocsFolderEntity> | null;

  @Column({ name: 'retention_days', type: 'integer', nullable: true })
  retentionDays: number | null;
}

/**
 * `docs_type_relate`: the folder and sub path of a file type (3.3).
 */
@Entity({ name: 'docs_type_relate' })
export class DocsTypeRelateEntity extends AppBaseEntity {
  @Column({ name: 'docs_type_id', type: 'uuid' })
  docsTypeId: string;

  @ManyToOne(() => DocsTypeEntity)
  @JoinColumn({ name: 'docs_type_id' })
  docsType?: Relation<DocsTypeEntity>;

  @Column({ name: 'docs_folder_id', type: 'uuid' })
  docsFolderId: string;

  @ManyToOne(() => DocsFolderEntity)
  @JoinColumn({ name: 'docs_folder_id' })
  docsFolder?: Relation<DocsFolderEntity>;

  @Column({ name: 'sub_path_pattern', type: 'text', default: '' })
  subPathPattern: string;
}

/**
 * `docs_file`: one object in R2 that a record points to (3.4).
 */
@Entity({ name: 'docs_file' })
export class DocsFileEntity extends AppBaseEntity {
  @Column({ name: 'docs_type_id', type: 'uuid' })
  docsTypeId: string;

  @ManyToOne(() => DocsTypeEntity)
  @JoinColumn({ name: 'docs_type_id' })
  docsType?: Relation<DocsTypeEntity>;

  @Column({ name: 'docs_folder_id', type: 'uuid' })
  docsFolderId: string;

  @ManyToOne(() => DocsFolderEntity)
  @JoinColumn({ name: 'docs_folder_id' })
  docsFolder?: Relation<DocsFolderEntity>;

  @Column({ name: 'object_key', type: 'text' })
  objectKey: string;

  @Column({ name: 'original_name', type: 'text', nullable: true })
  originalName: string | null;

  @Column({ type: 'bigint', transformer: bigintTransformer })
  bytes: number;

  @Column({ type: 'text' })
  checksum: string;

  @Column({ name: 'history_date', type: 'timestamptz', nullable: true })
  historyDate: Date | null;
}
