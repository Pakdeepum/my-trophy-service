import type { Bbox, LonLat } from '@app/contracts';

/**
 * Mean Earth radius (IUGG), meters.
 */
export const earthRadiusMeters = 6371008.8;

/**
 * Point in a local metric plane: [x east, y north] in meters.
 */
export type LocalPoint = [number, number];

/**
 * Convert degrees to radians.
 */
function ToRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

/**
 * Great-circle distance between two [lon, lat] points, meters.
 */
export function HaversineMeters(a: LonLat, b: LonLat): number {
  const dLat = ToRadians(b[1] - a[1]);
  const dLon = ToRadians(b[0] - a[0]);
  const lat1 = ToRadians(a[1]);
  const lat2 = ToRadians(b[1]);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;

  return 2 * earthRadiusMeters * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Bounding box [minLon, minLat, maxLon, maxLat] of a non-empty point list.
 */
export function ComputeBbox(points: LonLat[]): Bbox {
  if (points.length === 0) {
    throw new Error('Cannot compute the bbox of an empty point list');
  }

  let minLon = Infinity;
  let minLat = Infinity;
  let maxLon = -Infinity;
  let maxLat = -Infinity;

  for (const [lon, lat] of points) {
    minLon = Math.min(minLon, lon);
    minLat = Math.min(minLat, lat);
    maxLon = Math.max(maxLon, lon);
    maxLat = Math.max(maxLat, lat);
  }

  return [minLon, minLat, maxLon, maxLat];
}

/**
 * Center [lon, lat] of a bbox.
 */
export function BboxCenter(bbox: Bbox): LonLat {
  return [(bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2];
}

/**
 * Width (east-west, at the middle latitude) and height (north-south) of a bbox, meters.
 */
export function BboxSizeMeters(bbox: Bbox): {
  widthMeters: number;
  heightMeters: number;
} {
  const [minLon, minLat, maxLon, maxLat] = bbox;
  const midLat = (minLat + maxLat) / 2;

  return {
    widthMeters: HaversineMeters([minLon, midLat], [maxLon, midLat]),
    heightMeters: HaversineMeters([minLon, minLat], [minLon, maxLat]),
  };
}

/**
 * Project [lon, lat] points to a local metric plane around an origin
 * (equirectangular; error is negligible for areas under about 50 km).
 */
export function ToLocalMeters(points: LonLat[], origin: LonLat): LocalPoint[] {
  const cosLat = Math.cos(ToRadians(origin[1]));

  return points.map(([lon, lat]) => [
    ToRadians(lon - origin[0]) * earthRadiusMeters * cosLat,
    ToRadians(lat - origin[1]) * earthRadiusMeters,
  ]);
}

/**
 * Inverse of `ToLocalMeters` for one point: local [x, y] meters to [lon, lat].
 */
export function LocalMetersToLonLat(point: LocalPoint, origin: LonLat): LonLat {
  const cosLat = Math.cos(ToRadians(origin[1]));
  const degreesPerRadian = 180 / Math.PI;

  return [
    origin[0] + (point[0] / (earthRadiusMeters * cosLat)) * degreesPerRadian,
    origin[1] + (point[1] / earthRadiusMeters) * degreesPerRadian,
  ];
}

/**
 * Squared distance from point p to segment a-b in the local plane.
 */
function PointSegmentDistanceSq(
  p: LocalPoint,
  a: LocalPoint,
  b: LocalPoint,
): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lengthSq = dx * dx + dy * dy;

  if (lengthSq === 0) {
    return (p[0] - a[0]) ** 2 + (p[1] - a[1]) ** 2;
  }

  const t = Math.max(
    0,
    Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lengthSq),
  );
  const closestX = a[0] + t * dx;
  const closestY = a[1] + t * dy;

  return (p[0] - closestX) ** 2 + (p[1] - closestY) ** 2;
}

/**
 * Douglas-Peucker line simplification with a tolerance in meters.
 * Iterative (no recursion limit). Always keeps the first and last point.
 */
export function SimplifyDouglasPeucker(
  points: LonLat[],
  toleranceMeters: number,
): LonLat[] {
  if (points.length <= 2) {
    return points.slice();
  }

  const local = ToLocalMeters(points, points[0]);
  const keep = new Uint8Array(points.length);
  const toleranceSq = toleranceMeters ** 2;
  const stack: Array<[number, number]> = [[0, points.length - 1]];

  keep[0] = 1;
  keep[points.length - 1] = 1;

  // Split each range at its farthest point until every point is within tolerance
  while (stack.length > 0) {
    const range = stack.pop();

    if (!range) {
      break;
    }

    const [start, end] = range;
    let maxDistanceSq = 0;
    let farthestIndex = -1;

    for (let index = start + 1; index < end; index++) {
      const distanceSq = PointSegmentDistanceSq(
        local[index],
        local[start],
        local[end],
      );

      if (distanceSq > maxDistanceSq) {
        maxDistanceSq = distanceSq;
        farthestIndex = index;
      }
    }

    if (farthestIndex !== -1 && maxDistanceSq > toleranceSq) {
      keep[farthestIndex] = 1;
      stack.push([start, farthestIndex], [farthestIndex, end]);
    }
  }

  return points.filter((_, index) => keep[index] === 1);
}
