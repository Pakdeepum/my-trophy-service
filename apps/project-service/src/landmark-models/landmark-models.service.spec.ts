import { RpcException } from '@nestjs/microservices';
import type {
  CreateLandmarkModelPayload,
  LandmarkModelFile,
  LandmarkModelRecord,
} from '@app/contracts';
import type { FileClientService } from '@app/common';
import type { Repository } from '../persistence/repository.js';
import { LandmarkModelsService } from './landmark-models.service.js';

const oldPath = 'Base/landmark-models/0b6e3b4a-1111-4222-8333-944455556666.stl';
const newPath = 'Base/landmark-models/5c1a7f20-2222-4333-8444-a55566667777.stl';

/**
 * In-memory repository.
 */
class MemoryRepository<T extends { id: string }> implements Repository<T> {
  rows: T[] = [];

  /**
   * Find one row by id.
   */
  FindById(id: string): Promise<T | null> {
    return Promise.resolve(this.rows.find((row) => row.id === id) ?? null);
  }

  /**
   * Every row.
   */
  FindAll(): Promise<T[]> {
    return Promise.resolve([...this.rows]);
  }

  /**
   * Add a row.
   */
  Create(entity: T): Promise<T> {
    this.rows.push(entity);

    return Promise.resolve(entity);
  }

  /**
   * Merge a patch into a row.
   */
  Update(id: string, patch: Partial<Omit<T, 'id'>>): Promise<T | null> {
    const index = this.rows.findIndex((row) => row.id === id);

    if (index === -1) {
      return Promise.resolve(null);
    }

    this.rows[index] = { ...this.rows[index], ...patch };

    return Promise.resolve(this.rows[index]);
  }

  /**
   * Remove a row.
   */
  Delete(id: string): Promise<boolean> {
    const before = this.rows.length;

    this.rows = this.rows.filter((row) => row.id !== id);

    return Promise.resolve(this.rows.length < before);
  }
}

/**
 * Stored file facts at a path.
 */
function File(storedPath: string): LandmarkModelFile {
  return {
    storedPath,
    originalName: 'chedi.stl',
    bytes: 1200,
    triangleCount: 20,
    sizeUnits: [10, 12, 30],
  };
}

/**
 * A valid create payload.
 */
function CreatePayload(): CreateLandmarkModelPayload {
  return {
    name: '  Wat Chedi Luang  ',
    wikidata: 'Q1454288',
    osmId: 'way/93413945',
    point: [98.98675, 18.78694],
    rotationDeg: 15,
    file: File(oldPath),
  };
}

/**
 * The error code of a rejected call.
 */
async function ErrorCode(task: Promise<unknown>): Promise<string> {
  try {
    await task;
  } catch (error) {
    if (error instanceof RpcException) {
      return (error.getError() as { code: string }).code;
    }

    throw error;
  }

  return 'none';
}

describe('LandmarkModelsService', () => {
  let repository: MemoryRepository<LandmarkModelRecord>;
  let removed: string[];
  let service: LandmarkModelsService;

  beforeEach(() => {
    repository = new MemoryRepository<LandmarkModelRecord>();
    removed = [];
    service = new LandmarkModelsService(repository, {
      DeleteByKey: (key: string) => {
        removed.push(key);

        return Promise.resolve({ key, fileId: null });
      },
    } as unknown as FileClientService);
  });

  it('creates a record with a trimmed name', async () => {
    const record = await service.Create(CreatePayload());

    expect(record).toMatchObject({
      name: 'Wat Chedi Luang',
      wikidata: 'Q1454288',
      rotationDeg: 15,
      file: { storedPath: oldPath },
    });
    expect(record.createdAt).toBe(record.updatedAt);
    expect(await service.FindAll()).toHaveLength(1);
  });

  it('rejects bad fields and files', async () => {
    const Bad = (patch: Record<string, unknown>) =>
      ErrorCode(
        service.Create({
          ...CreatePayload(),
          ...patch,
        } as CreateLandmarkModelPayload),
      );

    expect(await Bad({ name: ' ' })).toBe('INVALID_PAYLOAD');
    expect(await Bad({ wikidata: 'Wat' })).toBe('INVALID_PAYLOAD');
    expect(await Bad({ osmId: 'node/1' })).toBe('INVALID_PAYLOAD');
    expect(await Bad({ osmId: undefined })).toBe('INVALID_PAYLOAD');
    expect(await Bad({ point: [200, 10] })).toBe('INVALID_PAYLOAD');
    expect(await Bad({ rotationDeg: 360 })).toBe('INVALID_PAYLOAD');
    expect(await Bad({ rotationDeg: 1.5 })).toBe('INVALID_PAYLOAD');
    expect(await Bad({ file: File('gpx/a.gpx') })).toBe('INVALID_PAYLOAD');
    expect(await Bad({ wikidata: null })).toBe('none');
  });

  it('stores a model placed on a point (no building) and moves one there', async () => {
    const onPoint = await service.Create({ ...CreatePayload(), osmId: null });
    const record = await service.Create(CreatePayload());
    const moved = await service.Update({
      id: record.id,
      changes: { osmId: null, point: [98.99, 18.79] },
    });

    expect(onPoint.osmId).toBeNull();
    expect(moved).toMatchObject({ osmId: null, point: [98.99, 18.79] });
  });

  it('updates fields, swaps the file and removes the old one', async () => {
    const record = await service.Create(CreatePayload());
    const renamed = await service.Update({
      id: record.id,
      changes: { name: 'Chedi', rotationDeg: 90 },
    });
    const swapped = await service.Update({
      id: record.id,
      changes: {},
      file: File(newPath),
    });

    expect(renamed).toMatchObject({ name: 'Chedi', rotationDeg: 90 });
    expect(removed).toEqual([oldPath]);
    expect(swapped.file.storedPath).toBe(newPath);
  });

  it('deletes a record with its file', async () => {
    const record = await service.Create(CreatePayload());

    await service.Delete({ id: record.id });

    expect(await service.FindAll()).toHaveLength(0);
    expect(removed).toEqual([oldPath]);
    expect(await ErrorCode(service.FindById({ id: record.id }))).toBe(
      'NOT_FOUND',
    );
  });
});
