import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { ConfigService } from '@nestjs/config';
import { StorageService } from './storage.service.js';

describe('StorageService', () => {
  let tempDir: string;
  let storageService: StorageService;

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), 'mytrophy-storage-'));

    const configService = { get: () => tempDir } as unknown as ConfigService;

    storageService = new StorageService(configService);
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it('saves a GPX file under a POSIX relative path and reads it back', async () => {
    const saved = await storageService.SaveGpx(Buffer.from('<gpx/>'));

    expect(saved.relativePath).toMatch(/^gpx\/[0-9a-f-]{36}\.gpx$/);
    expect(saved.bytes).toBe(6);
    await expect(storageService.ReadFile(saved.relativePath)).resolves.toEqual(
      Buffer.from('<gpx/>'),
    );
  });

  it.each([
    '../x',
    'gpx/../../x',
    'C:\\x',
    'C:/x',
    '/etc/passwd',
    'gpx\\a.gpx',
    '',
  ])('rejects unsafe path %j', (unsafePath) => {
    expect(() => storageService.ResolvePath(unsafePath)).toThrow();
  });

  it('ignores removing a missing file', async () => {
    await expect(
      storageService.Remove('gpx/missing.gpx'),
    ).resolves.toBeUndefined();
  });
});
