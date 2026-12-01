import {
  modelBaseRole,
  modelBundleRoles,
  modelFileFormats,
  modelPartRoles,
  plateFileNames,
  type ModelFileFormat,
  type ModelFileRole,
  type PlateFileName,
} from '@app/contracts';

const uuidSource =
  '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

// Folder of the files of a project in R2 (`MODEL_CURRENT`, docs/database-spec.md 3.2)
const currentModelFolder = 'Model/Current/';

/**
 * R2 key of a project's route file: `Model/Current/<projectId>/route.json`
 * (the `ROUTE_JSON` folder and sub path). The key itself comes from
 * file-service (`file.resolveKey`); readers check it with this pattern.
 */
export const routeFilePathPattern = new RegExp(
  `^Model/Current/${uuidSource}/route\\.json$`,
);

/**
 * Model file name in a download URL: `<role>.<format>`.
 */
const modelFileNamePattern = /^([a-z]+)\.([a-z0-9]+)$/;

/**
 * True for the R2 key of a GPX upload of this project:
 * `Model/Current/<projectId>/<uuid>.gpx` (the `GPX` folder and sub path).
 */
export function IsProjectGpxKey(key: unknown, projectId: string): boolean {
  return (
    typeof key === 'string' &&
    new RegExp(`^${currentModelFolder}${uuidSource}/${uuidSource}\\.gpx$`).test(
      key,
    ) &&
    key.startsWith(`${currentModelFolder}${projectId.toLowerCase()}/`)
  );
}

/**
 * True for the R2 key of a nameplate file of this project:
 * `Model/Current/<projectId>/plate/<variant key>-<file>` (the `PLATE_3MF`
 * and `PLATE_STL` folder and sub path).
 */
export function IsProjectPlateKey(key: unknown, projectId: string): boolean {
  const prefix = `${currentModelFolder}${projectId.toLowerCase()}/plate/`;

  if (typeof key !== 'string' || !key.startsWith(prefix)) {
    return false;
  }

  const match = /^[0-9a-f]{16}-(.+)$/.exec(key.slice(prefix.length));
  const names: readonly string[] = plateFileNames;

  return match !== null && names.includes(match[1]);
}

/**
 * True for the R2 key of a file of this model, in `Current` or `History`:
 * `Model/(Current|History)/<projectId>/<modelId>/<name>` with a plain file
 * name (the stored files, and the files built at download).
 */
export function IsModelFileKey(
  key: unknown,
  projectId: string,
  modelId: string,
): boolean {
  if (typeof key !== 'string') {
    return false;
  }

  const match = /^Model\/(Current|History)\/(.+)$/.exec(key);
  const prefix = `${projectId.toLowerCase()}/${modelId.toLowerCase()}/`;

  return (
    match !== null &&
    match[2].startsWith(prefix) &&
    /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(match[2].slice(prefix.length))
  );
}

/**
 * The folder (key prefix ending with `/`) that holds every file of a model,
 * or null when the keys are not all in one folder.
 */
export function ModelFolderOf(keys: readonly string[]): string | null {
  const folders = new Set(
    keys.map((key) => key.slice(0, key.lastIndexOf('/') + 1)),
  );

  return folders.size === 1 ? [...folders][0] : null;
}

/**
 * The `docs_type` of a stored model file (`docs/database-spec.md` 3.1).
 * Throws for a pair without one.
 */
export function ModelFileDocsType(
  role: ModelFileRole,
  format: ModelFileFormat,
): string {
  const partRoles: readonly string[] = modelPartRoles;

  if (format === 'stl' && partRoles.includes(role)) {
    return 'MODEL_PART_STL';
  }

  const codes: Readonly<Record<string, string>> = {
    'base.stl': 'MODEL_BASE_STL',
    'base.3mf': 'MODEL_BASE_3MF',
    'model.3mf': 'MODEL_3MF',
    'piece.stl': 'MODEL_PIECE_STL',
    'parts.zip': 'MODEL_PARTS_ZIP',
    'scene.glb': 'MODEL_SCENE_GLB',
  };
  const code: string | undefined = codes[`${role}.${format}`];

  if (!code) {
    throw new Error(`No docs type for ${role}.${format}`);
  }

  return code;
}

/**
 * Formats allowed per model file role: parts are STL; the base is STL and
 * (from nameplate N5 on) 3MF; `model` is 3MF, `parts` ZIP, `piece` STL and
 * `scene` GLB.
 */
const modelFileFormatsByRole: Partial<
  Record<ModelFileRole, readonly ModelFileFormat[]>
> = {
  ...Object.fromEntries(modelPartRoles.map((role) => [role, ['stl']])),
  [modelBaseRole]: ['stl', '3mf'],
  [modelBundleRoles[0]]: ['3mf'],
  [modelBundleRoles[1]]: ['zip'],
  [modelBundleRoles[2]]: ['stl'],
  [modelBundleRoles[3]]: ['glb'],
};

/**
 * True for an allowed role and format pair (see `modelFileFormatsByRole`).
 */
export function IsModelFileCombo(role: unknown, format: unknown): boolean {
  const formats: readonly unknown[] | undefined =
    typeof role === 'string' && Object.hasOwn(modelFileFormatsByRole, role)
      ? modelFileFormatsByRole[role as ModelFileRole]
      : undefined;

  return formats?.includes(format) ?? false;
}

/**
 * Split a download file name like `model.3mf` into a checked role and format.
 * Returns null for unknown or mismatched names.
 */
export function ParseModelFileName(
  fileName: string,
): { role: ModelFileRole; format: ModelFileFormat } | null {
  const match = modelFileNamePattern.exec(fileName);
  const formats: readonly string[] = modelFileFormats;

  if (
    !match ||
    !formats.includes(match[2]) ||
    !IsModelFileCombo(match[1], match[2])
  ) {
    return null;
  }

  return {
    role: match[1] as ModelFileRole,
    format: match[2] as ModelFileFormat,
  };
}

// Characters no file name may hold (Windows is the strictest)
const unsafeFileNameCharacters = '\\/:*?"<>|';

// Longest project part of a download name in UTF-8 bytes: file systems allow
// 255 bytes, a Thai character takes 3, and the suffix needs room
const maxProjectNameBytes = 150;

/**
 * ASCII file name stem from an id: `mytrophy-<id8>`. Used when a project
 * name leaves nothing, and as the plain-ASCII fallback name for browsers.
 */
export function IdDownloadStem(id: string): string {
  return `mytrophy-${id.slice(0, 8)}`;
}

/**
 * File name stem of a download: `mytrophy-<project name>`. The name loses
 * every character a file name cannot hold (`\ / : * ? " < > |` and control
 * characters) and every space; Thai and other letters stay. A suffix
 * always follows, so a dot at its end is safe. It is cut to 150 UTF-8 bytes
 * (whole characters).
 * When nothing is left the id stem is used.
 */
export function DownloadStem(projectName: string, fallbackId: string): string {
  const encoder = new TextEncoder();
  let kept = '';

  for (const character of Array.from(projectName)) {
    const code = character.codePointAt(0) ?? 0;
    const unsafe =
      code < 0x20 ||
      code === 0x7f ||
      unsafeFileNameCharacters.includes(character) ||
      /\s/u.test(character);

    if (unsafe) {
      continue;
    }

    if (encoder.encode(kept + character).byteLength > maxProjectNameBytes) {
      break;
    }

    kept += character;
  }

  return kept ? `mytrophy-${kept}` : IdDownloadStem(fallbackId);
}

/**
 * File name a user downloads, from a stem (`DownloadStem` or
 * `IdDownloadStem`): `<stem>.3mf` (the model), `<stem>.glb` (the scene),
 * `<stem>-stl.zip`, or `<stem>-<role>.<format>` (`-base.3mf`, `-piece.stl`,
 * `-route.stl`). ZIP entries use the STL names.
 */
export function ModelDownloadName(
  stem: string,
  role: ModelFileRole,
  format: ModelFileFormat,
): string {
  if (role === modelBundleRoles[0] || role === modelBundleRoles[3]) {
    return `${stem}.${format}`;
  }

  if (format === 'zip') {
    return `${stem}-stl.zip`;
  }

  return `${stem}-${role}.${format}`;
}

/**
 * A nameplate file name from a download URL, or null when unknown.
 */
export function ParsePlateFileName(fileName: string): PlateFileName | null {
  const names: readonly string[] = plateFileNames;

  return names.includes(fileName) ? (fileName as PlateFileName) : null;
}

/**
 * File name of a nameplate download: `<stem>-plate.3mf`, `-plate.stl`,
 * `-plate-board.stl` or `-plate-text.stl`.
 */
export function PlateDownloadName(
  stem: string,
  fileName: PlateFileName,
): string {
  return `${stem}-${fileName}`;
}

/**
 * `Content-Disposition` of a download: `filename*` carries the UTF-8 name
 * (RFC 6266, percent-encoded), `filename` an ASCII fallback for old clients.
 * The header stays plain ASCII.
 */
export function AttachmentDisposition(
  fileName: string,
  asciiFallback: string,
): string {
  const encoded = encodeURIComponent(fileName).replace(
    /['()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  const fallback = asciiFallback.replace(/[^\x20-\x7e]|["\\]/g, '_');

  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}
