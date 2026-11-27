import { randomUUID } from 'node:crypto';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { IsErrnoCode, ResolveFromCwd } from './paths.js';

/**
 * Sub folders of the storage root.
 */
export const storageAreas = {
  gpx: 'gpx',
  grids: 'grids',
  models: 'models',
  tileCache: 'tile-cache',
} as const;

/**
 * Result of saving a file to storage.
 */
export interface SavedFile {
  relativePath: string;
  bytes: number;
}

/**
 * Reads and writes files under the storage root (`STORAGE_DIR`, default `storage`).
 * Stored paths are POSIX paths relative to the root, e.g. `gpx/<uuid>.gpx`.
 */
@Injectable()
export class StorageService {
  private readonly rootDir: string;

  constructor(configService: ConfigService) {
    this.rootDir = ResolveFromCwd(
      configService.get<string>('STORAGE_DIR') ?? 'storage',
    );
  }

  /**
   * Save an uploaded GPX file under a new random name.
   * The client file name is never used on disk.
   */
  async SaveGpx(buffer: Buffer): Promise<SavedFile> {
    const relativePath = `${storageAreas.gpx}/${randomUUID()}.gpx`;
    const absolutePath = this.ResolvePath(relativePath);

    await mkdir(path.dirname(absolutePath), { recursive: true });
    await writeFile(absolutePath, buffer, { flag: 'wx' });

    return { relativePath, bytes: buffer.length };
  }

  /**
   * Turn a stored relative path into an absolute path inside the storage root.
   * Rejects empty, absolute, drive-letter, backslash and `..` paths.
   */
  ResolvePath(relativePath: string): string {
    const segments = relativePath.split('/');
    const unsafe =
      relativePath.length === 0 ||
      relativePath.includes('\\') ||
      path.isAbsolute(relativePath) ||
      /^[a-zA-Z]:/.test(relativePath) ||
      segments.some((segment) => ['', '.', '..'].includes(segment));

    if (unsafe) {
      throw new Error(`Unsafe storage path: ${relativePath}`);
    }

    const absolutePath = path.join(this.rootDir, ...segments);
    const relativeToRoot = path.relative(this.rootDir, absolutePath);

    // Second guard: the joined path must stay inside the root
    if (relativeToRoot.startsWith('..') || path.isAbsolute(relativeToRoot)) {
      throw new Error(`Storage path escapes the root: ${relativePath}`);
    }

    return absolutePath;
  }

  /**
   * Read a stored file.
   */
  ReadFile(relativePath: string): Promise<Buffer> {
    return readFile(this.ResolvePath(relativePath));
  }

  /**
   * Delete a stored file. A missing file is not an error.
   */
  async Remove(relativePath: string): Promise<void> {
    try {
      await unlink(this.ResolvePath(relativePath));
    } catch (error) {
      if (IsErrnoCode(error, 'ENOENT')) {
        return;
      }

      throw error;
    }
  }
}
