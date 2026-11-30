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

/**
 * File name a user downloads: `mytrophy-<id8>.3mf` (the model), `.glb` (the
 * scene), `mytrophy-<id8>-stl.zip`, or `mytrophy-<id8>-<role>.<format>`
 * (`-base.3mf`, `-piece.stl`, `-route.stl`). ZIP entries use the STL names.
 */
export function ModelDownloadName(
  modelId: string,
  role: ModelFileRole,
  format: ModelFileFormat,
): string {
  const prefix = `mytrophy-${modelId.slice(0, 8)}`;

  if (role === modelBundleRoles[0] || role === modelBundleRoles[3]) {
    return `${prefix}.${format}`;
  }

  if (format === 'zip') {
    return `${prefix}-stl.zip`;
  }

  return `${prefix}-${role}.${format}`;
}

/**
 * A nameplate file name from a download URL, or null when unknown.
 */
export function ParsePlateFileName(fileName: string): PlateFileName | null {
  const names: readonly string[] = plateFileNames;

  return names.includes(fileName) ? (fileName as PlateFileName) : null;
}

/**
 * File name of a nameplate download: `mytrophy-<project id8>-plate.3mf`,
 * `-plate.stl`, `-plate-board.stl` or `-plate-text.stl`.
 */
export function PlateDownloadName(
  projectId: string,
  fileName: PlateFileName,
): string {
  return `mytrophy-${projectId.slice(0, 8)}-${fileName}`;
}
