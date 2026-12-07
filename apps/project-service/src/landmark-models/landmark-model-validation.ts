import { landmarkModelPathPattern } from '@app/common';
import {
  landmarkModelUpload,
  type LandmarkModelFields,
  type LandmarkModelFile,
  type LonLat,
} from '@app/contracts';

const qidPattern = /^Q[1-9][0-9]{0,11}$/;
const osmIdPattern = /^(way|relation)\/[1-9][0-9]{0,15}$/;
const maxOriginalNameLength = 255;

/**
 * Thrown when a landmark model field is invalid; the message names the field.
 */
export class LandmarkModelFieldError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LandmarkModelFieldError';
  }
}

/**
 * True for a finite number.
 */
function IsFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * Trimmed name, 1 to `maxNameLength` characters.
 */
function CheckName(value: unknown): string {
  const name = typeof value === 'string' ? value.trim() : '';

  if (name.length === 0 || name.length > landmarkModelUpload.maxNameLength) {
    throw new LandmarkModelFieldError(
      `name must be 1 to ${landmarkModelUpload.maxNameLength} characters`,
    );
  }

  return name;
}

/**
 * A Wikidata item id, or null.
 */
function CheckWikidata(value: unknown): string | null {
  if (value === null) {
    return null;
  }

  if (typeof value !== 'string' || !qidPattern.test(value)) {
    throw new LandmarkModelFieldError('wikidata must be a QID or null');
  }

  return value;
}

/**
 * An OSM building id (`way/<id>` or `relation/<id>`), or null for a model
 * placed on a point picked on the map.
 */
function CheckOsmId(value: unknown): string | null {
  if (value === null) {
    return null;
  }

  if (typeof value !== 'string' || !osmIdPattern.test(value)) {
    throw new LandmarkModelFieldError(
      'osmId must be way/<id>, relation/<id> or null',
    );
  }

  return value;
}

/**
 * A [lon, lat] point.
 */
function CheckPoint(value: unknown): LonLat {
  const valid =
    Array.isArray(value) &&
    value.length === 2 &&
    IsFiniteNumber(value[0]) &&
    IsFiniteNumber(value[1]) &&
    Math.abs(value[0]) <= 180 &&
    Math.abs(value[1]) <= 85;

  if (!valid) {
    throw new LandmarkModelFieldError('point must be [lon, lat]');
  }

  return [value[0], value[1]];
}

/**
 * Whole degrees 0 to 359.
 */
function CheckRotation(value: unknown): number {
  if (
    !IsFiniteNumber(value) ||
    !Number.isInteger(value) ||
    value < 0 ||
    value > 359
  ) {
    throw new LandmarkModelFieldError(
      'rotationDeg must be a whole number 0 to 359',
    );
  }

  return value;
}

/**
 * Check every field of a new landmark model. Returns the cleaned fields.
 */
export function ValidateLandmarkModelFields(
  fields: Partial<Record<keyof LandmarkModelFields, unknown>> | undefined,
): LandmarkModelFields {
  return {
    name: CheckName(fields?.name),
    wikidata: CheckWikidata(fields?.wikidata ?? null),
    osmId: CheckOsmId(fields?.osmId),
    point: CheckPoint(fields?.point),
    rotationDeg: CheckRotation(fields?.rotationDeg),
  };
}

/**
 * Check the sent fields of a landmark model update. Fields that were not
 * sent stay out of the result.
 */
export function ValidateLandmarkModelChanges(
  changes: Partial<Record<keyof LandmarkModelFields, unknown>> | undefined,
): Partial<LandmarkModelFields> {
  const result: Partial<LandmarkModelFields> = {};

  if (typeof changes !== 'object' || changes === null) {
    throw new LandmarkModelFieldError('changes must be an object');
  }

  if (changes.name !== undefined) {
    result.name = CheckName(changes.name);
  }

  if (changes.wikidata !== undefined) {
    result.wikidata = CheckWikidata(changes.wikidata);
  }

  if (changes.osmId !== undefined) {
    result.osmId = CheckOsmId(changes.osmId);
  }

  if (changes.point !== undefined) {
    result.point = CheckPoint(changes.point);
  }

  if (changes.rotationDeg !== undefined) {
    result.rotationDeg = CheckRotation(changes.rotationDeg);
  }

  return result;
}

/**
 * Check the facts of a saved landmark model file. Returns a clean copy.
 */
export function ValidateLandmarkModelFile(value: unknown): LandmarkModelFile {
  const file = value as Partial<Record<keyof LandmarkModelFile, unknown>>;
  const sizeUnits = file?.sizeUnits;
  const valid =
    typeof file === 'object' &&
    file !== null &&
    typeof file.storedPath === 'string' &&
    landmarkModelPathPattern.test(file.storedPath) &&
    typeof file.originalName === 'string' &&
    file.originalName.length <= maxOriginalNameLength &&
    IsFiniteNumber(file.bytes) &&
    file.bytes > 0 &&
    file.bytes <= landmarkModelUpload.maxBytes &&
    IsFiniteNumber(file.triangleCount) &&
    Number.isInteger(file.triangleCount) &&
    file.triangleCount > 0 &&
    file.triangleCount <= landmarkModelUpload.maxTriangles &&
    Array.isArray(sizeUnits) &&
    sizeUnits.length === 3 &&
    sizeUnits.every((size) => IsFiniteNumber(size) && size > 0);

  if (!valid) {
    throw new LandmarkModelFieldError('file is not a valid stored model file');
  }

  return {
    storedPath: file.storedPath as string,
    originalName: file.originalName as string,
    bytes: file.bytes as number,
    triangleCount: file.triangleCount as number,
    sizeUnits: [...(sizeUnits as number[])] as [number, number, number],
  };
}
