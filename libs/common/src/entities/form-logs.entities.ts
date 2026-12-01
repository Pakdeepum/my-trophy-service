import { Column, Entity, JoinColumn, ManyToOne, type Relation } from 'typeorm';
import { AppBaseEntity, bigintTransformer } from './app-base.entity.js';
import { DocsFileEntity } from './docs.entities.js';

/**
 * `form_wording`: the UI text of one wording key (`docs/database-spec.md`
 * 6.1).
 */
@Entity({ name: 'form_wording' })
export class FormWordingEntity extends AppBaseEntity {
  @Column({ name: 'wording_key', type: 'text' })
  wordingKey: string;

  @Column({ name: 'text_th', type: 'text' })
  textTh: string;

  @Column({ name: 'text_en', type: 'text' })
  textEn: string;
}

/**
 * `logs_file_migration`: one local file handled by a file migration run
 * (6.2).
 */
@Entity({ name: 'logs_file_migration' })
export class LogsFileMigrationEntity extends AppBaseEntity {
  @Column({ name: 'run_id', type: 'uuid' })
  runId: string;

  @Column({ name: 'source_path', type: 'text' })
  sourcePath: string;

  @Column({ name: 'docs_file_id', type: 'uuid', nullable: true })
  docsFileId: string | null;

  @ManyToOne(() => DocsFileEntity)
  @JoinColumn({ name: 'docs_file_id' })
  docsFile?: Relation<DocsFileEntity> | null;

  @Column({ name: 'object_key', type: 'text', nullable: true })
  objectKey: string | null;

  @Column({
    type: 'bigint',
    nullable: true,
    transformer: bigintTransformer,
  })
  bytes: number | null;

  @Column({ type: 'text', nullable: true })
  checksum: string | null;

  @Column({ type: 'text' })
  status: string;

  @Column({ name: 'error_message', type: 'text', nullable: true })
  errorMessage: string | null;
}
