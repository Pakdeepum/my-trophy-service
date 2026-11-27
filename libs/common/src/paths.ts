import path from 'node:path';

/**
 * Resolve a path from the current working directory (the MyTrophyService root
 * for every npm script). Absolute paths are returned unchanged.
 */
export function ResolveFromCwd(target: string): string {
  if (path.isAbsolute(target)) {
    return target;
  }

  return path.resolve(process.cwd(), target);
}

/**
 * True when an unknown error is a Node.js system error with the given code.
 */
export function IsErrnoCode(error: unknown, code: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === code
  );
}
