import type { Repository } from './repository.js';
import {
  ReadJsonFile,
  RunSerialized,
  WriteJsonAtomic,
} from './json-file-io.js';

/**
 * Repository backed by one JSON file holding an array of records.
 * Reads take no lock (writes are atomic renames); writes are serialized per file.
 */
export class JsonFileRepository<
  T extends { id: string },
> implements Repository<T> {
  constructor(private readonly filePath: string) {}

  /**
   * Find one record by id, or null.
   */
  async FindById(id: string): Promise<T | null> {
    const rows = await this.ReadAll();

    return rows.find((row) => row.id === id) ?? null;
  }

  /**
   * Find all records whose fields equal every field in the filter (shallow).
   */
  async FindAll(filter?: Partial<T>): Promise<T[]> {
    const rows = await this.ReadAll();

    if (!filter) {
      return rows;
    }

    const conditions = Object.entries(filter);

    return rows.filter((row) =>
      conditions.every(
        ([key, value]) => (row as Record<string, unknown>)[key] === value,
      ),
    );
  }

  /**
   * Append a new record. Rejects a duplicate id.
   */
  Create(entity: T): Promise<T> {
    return RunSerialized(this.filePath, async () => {
      const rows = await this.ReadAll();

      if (rows.some((row) => row.id === entity.id)) {
        throw new Error(`Duplicate id ${entity.id} in ${this.filePath}`);
      }

      rows.push(entity);
      await WriteJsonAtomic(this.filePath, rows);

      return entity;
    });
  }

  /**
   * Merge a patch into a record. Returns null when the id is unknown.
   */
  Update(id: string, patch: Partial<Omit<T, 'id'>>): Promise<T | null> {
    return RunSerialized(this.filePath, async () => {
      const rows = await this.ReadAll();
      const index = rows.findIndex((row) => row.id === id);

      if (index === -1) {
        return null;
      }

      const updated = { ...rows[index], ...patch, id } as T;

      rows[index] = updated;
      await WriteJsonAtomic(this.filePath, rows);

      return updated;
    });
  }

  /**
   * Remove a record. Returns false when the id is unknown.
   */
  Delete(id: string): Promise<boolean> {
    return RunSerialized(this.filePath, async () => {
      const rows = await this.ReadAll();
      const remaining = rows.filter((row) => row.id !== id);

      if (remaining.length === rows.length) {
        return false;
      }

      await WriteJsonAtomic(this.filePath, remaining);

      return true;
    });
  }

  /**
   * Read every record. The file must hold a JSON array.
   */
  private async ReadAll(): Promise<T[]> {
    const data = await ReadJsonFile<unknown>(this.filePath, []);

    if (!Array.isArray(data)) {
      throw new Error(`Expected a JSON array in ${this.filePath}`);
    }

    return data as T[];
  }
}
