import { createHash } from 'node:crypto';
import {
  BuildUnitFrameOutline,
  ComputeBbox,
  LocalMetersToLonLat,
} from '@app/common';
import {
  buildingLimits,
  type Bbox,
  type BuildingLayerArea,
  type LonLat,
} from '@app/contracts';

/**
 * One Overpass request: the snapped bbox, the server-side perimeter filter,
 * the query text and its cache id.
 */
export interface OverpassQuery {
  bbox: Bbox;
  minPerimeterM: number;
  queryId: string;
  text: string;
}

/**
 * Bbox grid step in degrees (about 275 m). Small padding changes reuse the cache.
 */
export const bboxSnapDegrees = 0.0025;

/**
 * Allowed server-side minimum perimeters, meters. A bucket keeps the cache
 * shared between nearby scales.
 */
export const perimeterBucketsM = [
  0, 10, 20, 40, 80, 160, 320, 640, 1280,
] as const;

/**
 * Safety factor on the perimeter bound (geodesic length vs. local projection,
 * simplification).
 */
const perimeterSafety = 0.9;

const queryVersion = 1;

/**
 * Bbox of the frame outline on the map, [minLon, minLat, maxLon, maxLat].
 */
export function OutlineBbox(area: BuildingLayerArea): Bbox {
  const origin: LonLat = [area.centerLon, area.centerLat];
  const ring = BuildUnitFrameOutline(area.shape).map(([x, y]) =>
    LocalMetersToLonLat([x * area.sizeMeters, y * area.sizeMeters], origin),
  );

  return ComputeBbox(ring);
}

/**
 * Round a value down or up to the bbox grid. Rounded to 4 decimals so the
 * query text is stable.
 */
function SnapValue(value: number, up: boolean): number {
  const steps = value / bboxSnapDegrees;
  const snapped = (up ? Math.ceil(steps - 1e-9) : Math.floor(steps + 1e-9)) *
    bboxSnapDegrees;

  return Number(snapped.toFixed(4));
}

/**
 * Grow a bbox outward to the snap grid.
 */
export function SnapBbox(bbox: Bbox): Bbox {
  return [
    SnapValue(bbox[0], false),
    SnapValue(bbox[1], false),
    SnapValue(bbox[2], true),
    SnapValue(bbox[3], true),
  ];
}

/**
 * Server-side minimum way length (perimeter) that never drops a printable
 * building. Any shape whose convex hull is at least `w` wide has a perimeter
 * of at least pi * w, so pi * minWidth (on the ground) is safe. Rounded down
 * to a bucket.
 */
export function MinPerimeterBucket(area: BuildingLayerArea): number {
  const metersPerMm = area.sizeMeters / area.sizeMm;
  const bound =
    Math.PI * buildingLimits.minWidthMm * metersPerMm * perimeterSafety;
  let bucket = 0;

  for (const candidate of perimeterBucketsM) {
    if (candidate <= bound) {
      bucket = candidate;
    }
  }

  return bucket;
}

/**
 * Overpass QL for building ways and building multipolygon relations in a bbox.
 * `building=no` and open `building=roof` are left out. `out geom` returns the
 * full geometry of ways and relation members.
 */
export function BuildOverpassQueryText(
  bbox: Bbox,
  minPerimeterM: number,
): string {
  const box = `${bbox[1]},${bbox[0]},${bbox[3]},${bbox[2]}`;
  const filter = '["building"]["building"!~"^(no|roof)$"]';
  const lengthFilter =
    minPerimeterM > 0 ? `(if: length() >= ${minPerimeterM})` : '';

  return [
    '[out:json][timeout:25][maxsize:134217728];',
    '(',
    `  way${filter}(${box})${lengthFilter};`,
    `  relation${filter}["type"="multipolygon"](${box});`,
    ');',
    'out geom qt;',
  ].join('\n');
}

/**
 * Build the Overpass request for an area: snapped outline bbox, perimeter
 * bucket, query text and a cache id from both.
 */
export function BuildOverpassQuery(area: BuildingLayerArea): OverpassQuery {
  const bbox = SnapBbox(OutlineBbox(area));
  const minPerimeterM = MinPerimeterBucket(area);
  const queryId = createHash('sha256')
    .update(JSON.stringify([queryVersion, bbox, minPerimeterM]))
    .digest('hex')
    .slice(0, 32);

  return {
    bbox,
    minPerimeterM,
    queryId,
    text: BuildOverpassQueryText(bbox, minPerimeterM),
  };
}
