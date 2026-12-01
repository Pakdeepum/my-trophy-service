import { createReadStream, type ReadStream } from 'node:fs';
import { readdir, readFile, stat, unlink } from 'node:fs/promises';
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
