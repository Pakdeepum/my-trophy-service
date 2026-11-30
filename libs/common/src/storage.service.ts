import { randomUUID } from 'node:crypto';
import { createReadStream, type ReadStream } from 'node:fs';
import {
  mkdir,
  readdir,
  readFile,
  rm,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { WriteFileAtomic } from './fs-atomic.js';
import { IsErrnoCode, ResolveFromCwd } from './paths.js';

/**
 * Sub folders of the storage root.
 */
export const storageAreas = {
  bases: 'bases',
  buildings: 'buildings',
  gpx: 'gpx',
  grids: 'grids',
  landmarkModels: 'landmark-models',
  models: 'models',
  plates: 'plates',
  roads: 'roads',
  routes: 'routes',
  tileCache: 'tile-cache',
  waterways: 'waterways',
  wikidata: 'wikidata',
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
  SaveGpx(buffer: Buffer): Promise<SavedFile> {
    return this.SaveNew(`${storageAreas.gpx}/${randomUUID()}.gpx`, buffer);
  }

  /**
   * Save an uploaded landmark model (STL) under a new random name.
   * The client file name is never used on disk.
   */
  SaveLandmarkModel(buffer: Buffer): Promise<SavedFile> {
    return this.SaveNew(
      `${storageAreas.landmarkModels}/${randomUUID()}.stl`,
      buffer,
    );
  }

  /**
   * Write a new file; fails when the path already exists.
   */
  private async SaveNew(
    relativePath: string,
    buffer: Buffer,
  ): Promise<SavedFile> {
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
   * Write a file atomically (temp file + rename). Creates folders as needed.
   */
  async WriteFile(
    relativePath: string,
    data: string | Uint8Array,
  ): Promise<SavedFile> {
    await WriteFileAtomic(this.ResolvePath(relativePath), data);

    return {
      relativePath,
      bytes:
        typeof data === 'string' ? Buffer.byteLength(data) : data.byteLength,
    };
  }

  /**
   * Size of a stored file, or null when it does not exist.
   */
  async Stat(relativePath: string): Promise<{ bytes: number } | null> {
    try {
      const info = await stat(this.ResolvePath(relativePath));

      return info.isFile() ? { bytes: info.size } : null;
    } catch (error) {
      if (IsErrnoCode(error, 'ENOENT')) {
        return null;
      }

      throw error;
    }
  }

  /**
   * Open a stored file as a read stream (for HTTP downloads).
   */
  CreateReadStream(relativePath: string): ReadStream {
    return createReadStream(this.ResolvePath(relativePath));
  }

  /**
   * Delete a folder directly under a storage area, e.g. `models/<id>`.
   * Anything else is refused, so a bad path cannot wipe a whole area.
   */
  async RemoveDir(relativePath: string): Promise<void> {
    const segments = relativePath.split('/');
    const areas: readonly string[] = Object.values(storageAreas);

    if (segments.length !== 2 || !areas.includes(segments[0])) {
      throw new Error(`Refusing to remove storage folder: ${relativePath}`);
    }

    await rm(this.ResolvePath(relativePath), { recursive: true, force: true });
  }

  /**
   * Read a stored file.
   */
  ReadFile(relativePath: string): Promise<Buffer> {
    return readFile(this.ResolvePath(relativePath));
  }

  /**
   * Names of the files directly in a stored folder (no sub folders). A
   * missing folder has none.
   */
  async ListFiles(relativePath: string): Promise<string[]> {
    try {
      const entries = await readdir(this.ResolvePath(relativePath), {
        withFileTypes: true,
      });

      return entries
        .filter((entry) => entry.isFile())
        .map((entry) => entry.name);
    } catch (error) {
      if (IsErrnoCode(error, 'ENOENT')) {
        return [];
      }

      throw error;
    }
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
