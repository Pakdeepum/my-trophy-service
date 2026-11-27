import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { JsonWordingRepository } from './wording-repository.js';

describe('JsonWordingRepository', () => {
  let tempDir: string;
  let filePath: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), 'mytrophy-wording-'));
    filePath = path.join(tempDir, 'wordings.json');
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it('creates the file from the seed when it is missing', async () => {
    const repository = new JsonWordingRepository(filePath);
    const added = await repository.MergeMissing({ a: { th: 'ก', en: 'A' } });

    expect(added).toBe(1);
    await expect(repository.FindAll()).resolves.toEqual({
      a: { th: 'ก', en: 'A' },
    });
  });

  it('adds only missing keys and keeps edited values', async () => {
    await writeFile(
      filePath,
      JSON.stringify({ a: { th: 'แก้แล้ว', en: 'Edited' } }),
    );

    const repository = new JsonWordingRepository(filePath);
    const added = await repository.MergeMissing({
      a: { th: 'ก', en: 'A' },
      b: { th: 'ข', en: 'B' },
    });
    const stored = JSON.parse(await readFile(filePath, 'utf8')) as unknown;

    expect(added).toBe(1);
    expect(stored).toEqual({
      a: { th: 'แก้แล้ว', en: 'Edited' },
      b: { th: 'ข', en: 'B' },
    });
  });

  it('does not write when nothing is missing', async () => {
    await writeFile(filePath, JSON.stringify({ a: { th: 'ก', en: 'A' } }));

    const before = await stat(filePath);
    const repository = new JsonWordingRepository(filePath);
    const added = await repository.MergeMissing({ a: { th: 'x', en: 'x' } });
    const after = await stat(filePath);

    expect(added).toBe(0);
    expect(after.mtimeMs).toBe(before.mtimeMs);
  });
});
