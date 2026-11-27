import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { IsErrnoCode, WriteFileAtomic } from '@app/common';

const writeChains = new Map<string, Promise<unknown>>();

/**
 * Read and parse a JSON file. A missing or empty file returns the fallback.
 * Corrupt JSON throws, so the caller never overwrites a damaged file.
 */
export async function ReadJsonFile<T>(
  filePath: string,
  fallback: T,
): Promise<T> {
  let text: string;

  try {
    text = await readFile(filePath, 'utf8');
  } catch (error) {
    if (IsErrnoCode(error, 'ENOENT')) {
      return fallback;
    }

    throw error;
  }

  // Files saved by Windows editors may start with a BOM
  const cleanText = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;

  if (cleanText.trim() === '') {
    return fallback;
  }

  try {
    return JSON.parse(cleanText) as T;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);

    throw new Error(`Corrupt JSON file ${filePath}: ${reason}`);
  }
}

/**
 * Write JSON atomically (temp file + rename, see `WriteFileAtomic`).
 */
export function WriteJsonAtomic(
  filePath: string,
  data: unknown,
): Promise<void> {
  return WriteFileAtomic(filePath, `${JSON.stringify(data, null, 2)}\n`);
}

/**
 * Run tasks with the same key one after another (per-file write lock).
 * A failed task does not block the tasks queued after it.
 */
export function RunSerialized<T>(
  key: string,
  task: () => Promise<T>,
): Promise<T> {
  const lockKey = path.resolve(key);
  const previous = writeChains.get(lockKey) ?? Promise.resolve();
  const result = previous.then(task);
  const tail = result.catch(() => undefined);

  writeChains.set(lockKey, tail);

  // Drop the chain entry once the queue for this key is idle
  void tail.then(() => {
    if (writeChains.get(lockKey) === tail) {
      writeChains.delete(lockKey);
    }
  });

  return result;
}
