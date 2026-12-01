import { Readable } from 'node:stream';
import type { FileObject } from '@app/contracts';
import type {
  ObjectInfo,
  ObjectStorageService,
} from '../object-storage.service.js';

/**
 * In-memory stand-in for `ObjectStorageService` in tests: the calls the
 * services use, on a map of key to bytes and content type.
 */
export class MemoryObjectStorage {
  readonly objects = new Map<string, { body: Buffer; contentType: string }>();

  /**
   * This store typed as the real service, for constructors.
   */
  AsService(): ObjectStorageService {
    return this as unknown as ObjectStorageService;
  }

  /**
   * Write an object.
   */
  PutObject(
    key: string,
    body: Buffer | Uint8Array,
    contentType: string,
  ): Promise<void> {
    this.objects.set(key, { body: Buffer.from(body), contentType });

    return Promise.resolve();
  }

  /**
   * Read an object; a missing one throws like the SDK (`NoSuchKey`).
   */
  async GetObject(key: string): Promise<Buffer> {
    const body = await this.GetObjectOrNull(key);

    if (!body) {
      throw Object.assign(new Error(`No object ${key}`), {
        name: 'NoSuchKey',
      });
    }

    return body;
  }

  /**
   * Read an object, or null.
   */
  GetObjectOrNull(key: string): Promise<Buffer | null> {
    return Promise.resolve(this.objects.get(key)?.body ?? null);
  }

  /**
   * Read an object as a stream.
   */
  async GetObjectStream(key: string): Promise<Readable> {
    return Readable.from([await this.GetObject(key)]);
  }

  /**
   * Size and type of an object, or null.
   */
  HeadObject(key: string): Promise<ObjectInfo | null> {
    const stored = this.objects.get(key);

    return Promise.resolve(
      stored
        ? {
            bytes: stored.body.length,
            contentType: stored.contentType,
            lastModified: null,
          }
        : null,
    );
  }

  /**
   * Every object under a prefix, in key order.
   */
  ListAllObjects(prefix: string): Promise<FileObject[]> {
    return Promise.resolve(
      [...this.objects.entries()]
        .filter(([key]) => key.startsWith(prefix))
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, stored]) => ({
          key,
          bytes: stored.body.length,
          lastModified: null,
        })),
    );
  }

  /**
   * Delete objects; missing keys are ignored.
   */
  DeleteObjects(keys: string[]): Promise<void> {
    for (const key of keys) {
      this.objects.delete(key);
    }

    return Promise.resolve();
  }

  /**
   * Delete one object.
   */
  DeleteObject(key: string): Promise<void> {
    return this.DeleteObjects([key]);
  }
}
