import { randomUUID } from 'node:crypto';
import { mkdir, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as Delay } from 'node:timers/promises';
import { IsErrnoCode } from './paths.js';

const retryableRenameCodes = ['EPERM', 'EBUSY', 'EACCES'];
const renameAttempts = 5;

/**
 * Rename a file, retrying briefly when Windows antivirus or indexer locks it.
 */
export async function RenameWithRetry(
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
 * Write a file atomically: write a temp file next to the target, then rename it.
 * Readers see either the old or the new file, never a partial one.
 */
export async function WriteFileAtomic(
  filePath: string,
  data: string | Uint8Array,
): Promise<void> {
  const tempPath = `${filePath}.${randomUUID()}.tmp`;

  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(tempPath, data);

  try {
    await RenameWithRetry(tempPath, filePath);
  } catch (error) {
    await unlink(tempPath).catch(() => undefined);

    throw error;
  }
}
