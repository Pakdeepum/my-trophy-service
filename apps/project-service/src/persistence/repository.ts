/**
 * Storage-agnostic data access. JSON files implement it now; PostgreSQL later.
 */
export interface Repository<T extends { id: string }> {
  FindById(id: string): Promise<T | null>;
  FindAll(filter?: Partial<T>): Promise<T[]>;
  Create(entity: T): Promise<T>;
  Update(id: string, patch: Partial<Omit<T, 'id'>>): Promise<T | null>;
  Delete(id: string): Promise<boolean>;
}
