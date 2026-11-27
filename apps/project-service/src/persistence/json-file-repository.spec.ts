import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { JsonFileRepository } from './json-file-repository.js';

interface Row {
  id: string;
  name: string;
  group?: string;
}

describe('JsonFileRepository', () => {
  let tempDir: string;
  let filePath: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), 'mytrophy-repo-'));
    filePath = path.join(tempDir, 'rows.json');
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it('reads a missing file as an empty list', async () => {
    const repository = new JsonFileRepository<Row>(filePath);

    await expect(repository.FindAll()).resolves.toEqual([]);
  });

  it('persists created rows for a new instance', async () => {
    await new JsonFileRepository<Row>(filePath).Create({ id: '1', name: 'a' });

    const other = new JsonFileRepository<Row>(filePath);

    await expect(other.FindById('1')).resolves.toEqual({ id: '1', name: 'a' });
  });

  it('filters with shallow equality', async () => {
    const repository = new JsonFileRepository<Row>(filePath);

    await repository.Create({ id: '1', name: 'a', group: 'x' });
    await repository.Create({ id: '2', name: 'b', group: 'y' });

    const rows = await repository.FindAll({ group: 'y' });

    expect(rows.map((row) => row.id)).toEqual(['2']);
  });

  it('updates, deletes and handles unknown ids', async () => {
    const repository = new JsonFileRepository<Row>(filePath);

    await repository.Create({ id: '1', name: 'a' });

    await expect(repository.Update('1', { name: 'b' })).resolves.toEqual({
      id: '1',
      name: 'b',
    });
    await expect(repository.Update('9', { name: 'z' })).resolves.toBeNull();
    await expect(repository.Delete('1')).resolves.toBe(true);
    await expect(repository.Delete('1')).resolves.toBe(false);
  });

  it('rejects a duplicate id', async () => {
    const repository = new JsonFileRepository<Row>(filePath);

    await repository.Create({ id: '1', name: 'a' });

    await expect(repository.Create({ id: '1', name: 'b' })).rejects.toThrow(
      /Duplicate id/,
    );
  });

  it('keeps every row from concurrent creates and leaves no temp files', async () => {
    const repository = new JsonFileRepository<Row>(filePath);
    const creates = Array.from({ length: 50 }, (_, index) =>
      repository.Create({ id: String(index), name: `row ${index}` }),
    );

    await Promise.all(creates);

    const rows = await repository.FindAll();
    const files = await readdir(tempDir);

    expect(rows).toHaveLength(50);
    expect(files.filter((file) => file.endsWith('.tmp'))).toEqual([]);
  });

  it('throws on corrupt JSON and does not overwrite the file', async () => {
    await writeFile(filePath, '{ not json');

    const repository = new JsonFileRepository<Row>(filePath);

    await expect(repository.Create({ id: '1', name: 'a' })).rejects.toThrow(
      /Corrupt JSON/,
    );
    await expect(repository.FindAll()).rejects.toThrow(/Corrupt JSON/);
  });
});
