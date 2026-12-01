import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Repository } from 'typeorm';
import {
  MstFilamentBrandEntity,
  MstFilamentEntity,
  MstFilamentTypeEntity,
  notDeleted,
} from '@app/common';
import type { Filament, FilamentMaterial } from '@app/contracts';
import {
  MergeFilaments,
  type FilamentMergeResult,
} from '../filaments/filament-catalog.js';
import type { FilamentRepository } from './filament-repository.js';

/**
 * A filament row (with its brand and type) as a catalog entry. `id` is the
 * row's `code`; `available: false` only when the row is inactive.
 */
function ToFilament(entity: MstFilamentEntity): Filament {
  return {
    id: entity.code,
    brand: entity.filamentBrand?.name ?? '',
    group: entity.productLine,
    material: (entity.filamentType?.code ?? '') as FilamentMaterial,
    name: entity.colorName,
    ...(entity.vendorCode === null ? {} : { code: entity.vendorCode }),
    hex: entity.hex,
    ...(entity.isActive ? {} : { available: false }),
  };
}

/**
 * Filament catalog in `mst_filament` (with `mst_filament_brand` and
 * `mst_filament_type`), in picker order (`sort_order`).
 */
@Injectable()
export class TypeOrmFilamentRepository implements FilamentRepository {
  private readonly logger = new Logger(TypeOrmFilamentRepository.name);

  constructor(
    @InjectRepository(MstFilamentEntity)
    private readonly filamentRepository: Repository<MstFilamentEntity>,
    @InjectRepository(MstFilamentBrandEntity)
    private readonly brandRepository: Repository<MstFilamentBrandEntity>,
    @InjectRepository(MstFilamentTypeEntity)
    private readonly typeRepository: Repository<MstFilamentTypeEntity>,
  ) {}

  /**
   * Every catalog entry, also those no longer sold, in picker order.
   */
  async FindAll(): Promise<Filament[]> {
    const entities = await this.FindEntities();

    return entities.map(ToFilament);
  }

  /**
   * Merge the seed into the catalog (see `MergeFilaments`): a seed entry is
   * added, or replaces the row with the same code unless it changes the
   * material (refused). Its position in the seed becomes `sort_order`. A
   * seed entry whose brand or material has no row is skipped and logged (a
   * new brand or material needs a migration). Writes only rows that change.
   */
  async MergeSeed(seed: Filament[]): Promise<FilamentMergeResult> {
    const existing = await this.FindEntities();
    const result = MergeFilaments(seed, existing.map(ToFilament));
    const refused = new Set(result.refused);
    const brandIds = await this.LoadIds(this.brandRepository, 'name');
    const typeIds = await this.LoadIds(this.typeRepository, 'code');
    const entityByCode = new Map(
      existing.map((entity) => [entity.code, entity]),
    );
    const changedEntities: MstFilamentEntity[] = [];
    const skipped: string[] = [];

    for (const [index, filament] of seed.entries()) {
      const brandId = brandIds.get(filament.brand);
      const typeId = typeIds.get(filament.material);

      if (refused.has(filament.id)) {
        continue;
      }

      if (!brandId || !typeId) {
        skipped.push(filament.id);
        continue;
      }

      const wanted = {
        code: filament.id,
        filamentBrandId: brandId,
        filamentTypeId: typeId,
        productLine: filament.group,
        colorName: filament.name,
        vendorCode: filament.code ?? null,
        hex: filament.hex,
        isActive: filament.available !== false,
        sortOrder: index,
      };
      const current = entityByCode.get(filament.id);
      const same =
        current &&
        (Object.keys(wanted) as (keyof typeof wanted)[]).every(
          (key) => current[key] === wanted[key],
        );

      // Only the id of the current row: its loaded relations would win over the new ids
      if (!same) {
        changedEntities.push(
          this.filamentRepository.create({
            ...(current ? { id: current.id } : {}),
            ...wanted,
          }),
        );
      }
    }

    if (skipped.length > 0) {
      this.logger.warn(
        `Seed filaments with an unknown brand or material were skipped: ${skipped.join(', ')}`,
      );
    }

    if (changedEntities.length > 0) {
      await this.filamentRepository.save(changedEntities);
    }

    return {
      filaments: await this.FindAll(),
      changed: changedEntities.length > 0,
      refused: result.refused,
    };
  }

  /**
   * The filament rows with their brand and type, in picker order.
   */
  private FindEntities(): Promise<MstFilamentEntity[]> {
    return this.filamentRepository.find({
      where: notDeleted,
      relations: { filamentBrand: true, filamentType: true },
      order: { sortOrder: 'ASC', code: 'ASC' },
    });
  }

  /**
   * Map of a lookup column (brand name, type code) to the row id.
   */
  private async LoadIds(
    repository: Repository<MstFilamentBrandEntity | MstFilamentTypeEntity>,
    column: 'name' | 'code',
  ): Promise<Map<string, string>> {
    const rows = await repository.find({ where: notDeleted });

    return new Map(rows.map((row) => [row[column], row.id]));
  }
}
