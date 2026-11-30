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

  it('lists the files of a folder, none for a missing folder', async () => {
    await storageService.WriteFile('plates/p1/a-plate.stl', 'a');
    await storageService.WriteFile('plates/p1/b-plate.stl', 'b');
    await storageService.WriteFile('plates/p1/sub/c.stl', 'c');

    await expect(storageService.ListFiles('plates/p1')).resolves.toEqual(
      expect.arrayContaining(['a-plate.stl', 'b-plate.stl']),
    );
    expect(await storageService.ListFiles('plates/p1')).toHaveLength(2);
    await expect(storageService.ListFiles('plates/none')).resolves.toEqual([]);
  });

  it('ignores removing a missing file', async () => {
    await expect(
      storageService.Remove('gpx/missing.gpx'),
    ).resolves.toBeUndefined();
  });

  it('writes, stats and streams a file', async () => {
    const saved = await storageService.WriteFile(
      'models/abc/body.stl',
      new Uint8Array([1, 2, 3]),
    );
    const chunks: Buffer[] = [];

    for await (const chunk of storageService.CreateReadStream(
      saved.relativePath,
    )) {
      chunks.push(chunk as Buffer);
    }

    expect(saved.bytes).toBe(3);
    await expect(storageService.Stat('models/abc/body.stl')).resolves.toEqual({
      bytes: 3,
    });
    await expect(
      storageService.Stat('models/abc/none.stl'),
    ).resolves.toBeNull();
    expect(Buffer.concat(chunks)).toEqual(Buffer.from([1, 2, 3]));
  });

  it('removes only folders directly under a storage area', async () => {
    await storageService.WriteFile('models/abc/body.stl', 'x');
    await storageService.RemoveDir('models/abc');

    await expect(
      storageService.Stat('models/abc/body.stl'),
    ).resolves.toBeNull();
    await expect(storageService.RemoveDir('models')).rejects.toThrow();
    await expect(storageService.RemoveDir('other/abc')).rejects.toThrow();
    await expect(storageService.RemoveDir('models/../gpx')).rejects.toThrow();
  });
});
