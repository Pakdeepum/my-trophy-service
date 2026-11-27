import {
  modelBaseRole,
  modelBundleRoles,
  modelFileFormats,
  modelPartRoles,
  type ModelFileFormat,
  type ModelFileRole,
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
 * Allowed role and format pairs: parts and the base are STL, `model` is
 * 3MF, `parts` is ZIP.
 */
export function IsModelFileCombo(role: unknown, format: unknown): boolean {
  const partRoles: readonly unknown[] = modelPartRoles;

  if (partRoles.includes(role) || role === modelBaseRole) {
    return format === 'stl';
  }

  if (role === modelBundleRoles[0]) {
    return format === '3mf';
  }

  if (role === modelBundleRoles[1]) {
    return format === 'zip';
  }

  return false;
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
 * File name a user downloads: `mytrophy-<id8>.3mf`, `mytrophy-<id8>-stl.zip`
 * or `mytrophy-<id8>-<role>.stl`. ZIP entries use the STL names.
 */
export function ModelDownloadName(
  modelId: string,
  role: ModelFileRole,
  format: ModelFileFormat,
): string {
  const prefix = `mytrophy-${modelId.slice(0, 8)}`;

  if (format === '3mf') {
    return `${prefix}.3mf`;
  }

  if (format === 'zip') {
    return `${prefix}-stl.zip`;
  }

  return `${prefix}-${role}.${format}`;
}
