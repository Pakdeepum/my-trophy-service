import type { PlanePoint } from './frame-outline.js';
import { SimplifyDouglasPeucker, ToLocalMeters } from './geo.js';
import { routeFilePathPattern } from './model-files.js';
import {
  CallObjectStorage,
  type ObjectStorageService,
} from './object-storage.service.js';
import { CreateRpcError } from './rpc-error.js';
import {
  apiErrorCodes,
  routeGeometry,
  type LonLat,
  type ProjectArea,
  type RouteFileRef,
  type StoredRouteFile,
} from '@app/contracts';

/**
 * True for a [lon, lat] pair of finite numbers in range.
 */
function IsLonLat(value: unknown): value is LonLat {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    typeof value[0] === 'number' &&
    typeof value[1] === 'number' &&
    Number.isFinite(value[0]) &&
    Number.isFinite(value[1]) &&
    Math.abs(value[0]) <= 180 &&
    Math.abs(value[1]) <= 90
  );
}

/**
 * True when a route reference came from `project.exportRoute`.
 */
export function IsRouteFileRef(ref: unknown): ref is RouteFileRef {
  const value = ref as RouteFileRef | undefined;

  return (
    typeof value?.path === 'string' &&
    routeFilePathPattern.test(value.path) &&
    Number.isInteger(value.pointCount) &&
    value.pointCount >= 0 &&
    value.pointCount <= routeGeometry.maxPoints
  );
}

/**
 * Read the route file project-service wrote to R2. Checks the key, the
 * version, the point count and every point. Throws MODEL_FAILED for a
 * missing or bad file, STORAGE_UNAVAILABLE when R2 fails.
 */
export async function ReadStoredRoute(
  objectStorage: Pick<ObjectStorageService, 'GetObjectOrNull'>,
  ref: RouteFileRef,
): Promise<LonLat[]> {
  if (!IsRouteFileRef(ref)) {
    throw CreateRpcError(
      apiErrorCodes.invalidPayload,
      'Invalid route reference',
    );
  }

  const data = await CallObjectStorage(() =>
    objectStorage.GetObjectOrNull(ref.path),
  );
  let file: StoredRouteFile;

  try {
    if (!data) {
      throw new Error('missing');
    }

    file = JSON.parse(data.toString('utf8')) as StoredRouteFile;
  } catch {
    throw CreateRpcError(
      apiErrorCodes.modelFailed,
      `Route file ${ref.path} cannot be read`,
    );
  }

  const valid =
    file?.version === 1 &&
    Array.isArray(file.coordinates) &&
    file.coordinates.length === ref.pointCount &&
    file.pointCount === ref.pointCount &&
    file.coordinates.every(IsLonLat);

  if (!valid) {
    throw CreateRpcError(
      apiErrorCodes.modelFailed,
      `Route file ${ref.path} is not valid`,
    );
  }

  return file.coordinates;
}

/**
 * Project route points to model coordinates (mm, centered on the area center,
 * x east, y north), the same frame as the outline and the height grid.
 * Simplified first (Douglas-Peucker at `simplifyMm` on the model), then
 * consecutive points closer than `minStepMm` are dropped.
 */
export function ProjectRouteMm(
  coordinates: LonLat[],
  area: Pick<ProjectArea, 'centerLat' | 'centerLon'>,
  scaleMmPerMeter: number,
): PlanePoint[] {
  const simplified = SimplifyDouglasPeucker(
    coordinates,
    routeGeometry.simplifyMm / scaleMmPerMeter,
  );
  const local = ToLocalMeters(simplified, [area.centerLon, area.centerLat]);
  const points: PlanePoint[] = [];

  for (const [x, y] of local) {
    const point: PlanePoint = [x * scaleMmPerMeter, y * scaleMmPerMeter];
    const last = points[points.length - 1];

    if (
      last &&
      Math.hypot(point[0] - last[0], point[1] - last[1]) <
        routeGeometry.minStepMm
    ) {
      continue;
    }

    points.push(point);
  }

  return points;
}

/**
 * Length of a polyline, mm.
 */
export function PathLengthMm(points: PlanePoint[]): number {
  let length = 0;

  for (let index = 1; index < points.length; index++) {
    length += Math.hypot(
      points[index][0] - points[index - 1][0],
      points[index][1] - points[index - 1][1],
    );
  }

  return length;
}
