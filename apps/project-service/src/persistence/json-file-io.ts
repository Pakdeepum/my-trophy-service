import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as Delay } from 'node:timers/promises';
import { IsErrnoCode } from '@app/common';

const retryableRenameCodes = ['EPERM', 'EBUSY', 'EACCES'];
const renameAttempts = 5;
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
 * Rename a file, retrying briefly when Windows antivirus or indexer locks it.
 */
async function RenameWithRetry(
  fromPath: string,
  toPath: string,
): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await rename(fromPath, toPath);

      return;
    } catch (error) {
      const retryable = retryableRenameCodes.some((code) =>
        IsErrnoCode(error, code),
      );

      if (!retryable || attempt >= renameAttempts) {
        throw error;
      }

      await Delay(50 * attempt);
    }
  }
}

/**
 * Write JSON atomically: write a temp file next to the target, then rename it.
 * Readers see either the old or the new file, never a partial one.
 */
export async function WriteJsonAtomic(
  filePath: string,
  data: unknown,
): Promise<void> {
  const tempPath = `${filePath}.${randomUUID()}.tmp`;

  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(tempPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');

  try {
    await RenameWithRetry(tempPath, filePath);
  } catch (error) {
    await unlink(tempPath).catch(() => undefined);

    throw error;
  }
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
