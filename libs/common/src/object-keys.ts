import {
  objectKeyVariables,
  type ObjectKeyVariable,
  type ObjectKeyVars,
} from '@app/contracts';

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Characters an object key may hold: letters, digits, dot, dash, underscore
// and the slash between segments
const keyCharacterPattern = /^[A-Za-z0-9._\-/]+$/;

// One file name: no slash, starts with a letter or digit
const fileNamePattern = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

// R2 allows 1024 bytes; keys here are ASCII, so characters equal bytes
const maxKeyLength = 1024;

const placeholderPattern = /\{([A-Za-z]+)\}/g;

/**
 * True for a uuid in its usual text form.
 */
export function IsUuid(value: unknown): value is string {
  return typeof value === 'string' && uuidPattern.test(value);
}

/**
 * True for a safe object key: ASCII letters, digits, `.`, `_`, `-` and `/`
 * only, no leading slash, no empty, `.` or `..` segment, at most 1024
 * characters. A key that ends with `/` is a prefix, not an object.
 */
export function IsSafeObjectKey(key: unknown): key is string {
  if (
    typeof key !== 'string' ||
    key.length === 0 ||
    key.length > maxKeyLength ||
    !keyCharacterPattern.test(key)
  ) {
    return false;
  }

  const segments = key.split('/');

  // A trailing slash leaves one empty last segment, which is allowed
  const inner = key.endsWith('/') ? segments.slice(0, -1) : segments;

  return inner.every((segment) => !['', '.', '..'].includes(segment));
}

/**
 * True for a file name usable as the last key segment.
 */
export function IsSafeFileName(fileName: unknown): fileName is string {
  return (
    typeof fileName === 'string' &&
    fileName.length <= 255 &&
    fileNamePattern.test(fileName) &&
    !fileName.includes('..')
  );
}

/**
 * Fill the placeholders of a sub path pattern, for example
 * `{projectId}/{modelId}/`. Every placeholder must be a known variable with
 * a uuid value. The result is empty or ends with `/`.
 */
export function FillSubPath(pattern: string, vars: ObjectKeyVars): string {
  const known: readonly string[] = objectKeyVariables;
  const filled = pattern.replace(placeholderPattern, (_match, name: string) => {
    if (!known.includes(name)) {
      throw new Error(`Unknown placeholder {${name}} in "${pattern}"`);
    }

    const value = vars[name as ObjectKeyVariable];

    if (!IsUuid(value)) {
      throw new Error(`${name} must be a uuid for "${pattern}"`);
    }

    return value.toLowerCase();
  });

  if (filled !== '' && !filled.endsWith('/')) {
    throw new Error(`Sub path "${pattern}" must end with /`);
  }

  return filled;
}

/**
 * Object key of a file: folder path + filled sub path + file name, for
 * example `Model/Current/<projectId>/<modelId>/body.stl`.
 */
export function BuildObjectKey(
  folderPath: string,
  subPathPattern: string,
  vars: ObjectKeyVars,
  fileName: string,
): string {
  if (!IsSafeFileName(fileName)) {
    throw new Error(`Unsafe file name: ${fileName}`);
  }

  const key = `${BuildObjectPrefix(folderPath, subPathPattern, vars)}${fileName}`;

  if (!IsSafeObjectKey(key)) {
    throw new Error(`Unsafe object key: ${key}`);
  }

  return key;
}

/**
 * Key prefix of a folder and filled sub path, for example
 * `Model/Current/<projectId>/<modelId>/`. Always ends with `/`.
 */
export function BuildObjectPrefix(
  folderPath: string,
  subPathPattern: string,
  vars: ObjectKeyVars,
): string {
  const prefix = `${folderPath}${FillSubPath(subPathPattern, vars)}`;

  if (!prefix.endsWith('/') || !IsSafeObjectKey(prefix)) {
    throw new Error(`Unsafe key prefix: ${prefix}`);
  }

  return prefix;
}

/**
 * The same key under another prefix, for the move to history:
 * `Model/Current/a/b/x.stl` from `Model/Current/` to `Model/History/` gives
 * `Model/History/a/b/x.stl`. The key must start with `fromPrefix`.
 */
export function SwapKeyPrefix(
  key: string,
  fromPrefix: string,
  toPrefix: string,
): string {
  if (!key.startsWith(fromPrefix)) {
    throw new Error(`${key} is not under ${fromPrefix}`);
  }

  return `${toPrefix}${key.slice(fromPrefix.length)}`;
}
