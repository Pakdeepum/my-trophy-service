import {
  Column,
  CreateDateColumn,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
  type ValueTransformer,
} from 'typeorm';

/**
 * Reads a Postgres `bigint` (which `pg` returns as text) as a number. Byte
 * counts stay far below 2^53.
 */
export const bigintTransformer: ValueTransformer = {
  to: (value: unknown) => value,
  from: (value: unknown) =>
    value === null || value === undefined ? value : Number(value),
};

/**
 * Where-clause part of every read: rows that are not soft deleted.
 */
export const notDeleted = { isDelete: false } as const;

/**
 * Base columns of every table (`docs/database-spec.md` section 2): uuid id,
 * soft delete flag, active flag, who created and changed the row and when.
 * The database also sets `update_date` on every update (trigger).
 */
export abstract class AppBaseEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'is_delete', type: 'boolean', default: false })
  isDelete: boolean;

  @Column({ name: 'is_active', type: 'boolean', default: true })
  isActive: boolean;

  @Column({ name: 'create_by', type: 'uuid', nullable: true })
  createBy: string | null;

  @CreateDateColumn({ name: 'create_date', type: 'timestamptz' })
  createDate: Date;

  @Column({ name: 'update_by', type: 'uuid', nullable: true })
  updateBy: string | null;

  @UpdateDateColumn({ name: 'update_date', type: 'timestamptz' })
  updateDate: Date;
}
