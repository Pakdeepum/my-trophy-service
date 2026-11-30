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
import { storageAreas } from './storage.service.js';

/**
 * Stored route file path: `routes/<gpxFileId>.json`.
 */
export const routeFilePathPattern = /^routes\/[0-9a-f-]{36}\.json$/;

/**
 * Model file name in a download URL: `<role>.<format>`.
 */
const modelFileNamePattern = /^([a-z]+)\.([a-z0-9]+)$/;

/**
 * Storage path of the route file of a GPX upload.
 */
export function RouteFilePath(gpxFileId: string): string {
  return `${storageAreas.routes}/${gpxFileId}.json`;
}

/**
 * Storage path of a generated model file: `models/<modelId>/<role>.<format>`.
 */
export function ModelFilePath(
  modelId: string,
  role: ModelFileRole,
  format: ModelFileFormat,
): string {
  return `${storageAreas.models}/${modelId}/${role}.${format}`;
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
