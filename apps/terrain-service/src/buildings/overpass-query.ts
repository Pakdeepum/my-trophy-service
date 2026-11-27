import { createHash } from 'node:crypto';
import {
  BuildUnitFrameOutline,
  ComputeBbox,
  LocalMetersToLonLat,
  OsmBuildingCachePath,
  OsmRoadCachePath,
} from '@app/common';
import {
  buildingLimits,
  roadClasses,
  roadLimits,
  type Bbox,
  type BuildingLayerArea,
  type LonLat,
  type RoadClass,
} from '@app/contracts';

/**
 * One Overpass request: the snapped bbox, the server-side perimeter filter
 * for buildings (null when the query asks for no buildings), the road
 * classes, the query text, its cache id and cache path.
 */
export interface OverpassQuery {
  bbox: Bbox;
  minPerimeterM: number | null;
  roadClasses: RoadClass[];
  queryId: string;
  cachePath: string;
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

// 2: buildings queries also ask for the major roads
const queryVersion = 2;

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
 * True when an area is small enough for the minor roads: at most
 * `roadLimits.minorMaxMetersPerMm` of ground per mm of print.
 */
export function IncludesMinorRoads(area: BuildingLayerArea): boolean {
  return area.sizeMeters / area.sizeMm <= roadLimits.minorMaxMetersPerMm;
}

/**
 * Road classes asked for in an area:
 * - wider than `roadLimits.largeAreaMeters`: only motorway, trunk and primary
 * - small enough for the minor roads (`IncludesMinorRoads`): every class
 * - otherwise: the 5 major classes
 */
export function RoadClassesFor(area: BuildingLayerArea): RoadClass[] {
  if (area.sizeMeters > roadLimits.largeAreaMeters) {
    return [...roadLimits.largeAreaClasses];
  }

  if (IncludesMinorRoads(area)) {
    return [...roadClasses];
  }

  const minor: readonly RoadClass[] = roadLimits.minorClasses;

  return roadClasses.filter((roadClass) => !minor.includes(roadClass));
}

/**
 * Overpass QL for a bbox.
 * - Buildings (when `minPerimeterM` is not null): building ways and building
 *   multipolygon relations; `building=no` and open `building=roof` are left
 *   out, and ways shorter than `minPerimeterM` are skipped on the server.
 * - Roads: `highway` ways of the given classes (no `_link` roads).
 * `out geom` returns the full geometry of ways and relation members.
 */
export function BuildOverpassQueryText(
  bbox: Bbox,
  minPerimeterM: number | null,
  classes: readonly RoadClass[],
): string {
  const box = `${bbox[1]},${bbox[0]},${bbox[3]},${bbox[2]}`;
  const lines = ['[out:json][timeout:40][maxsize:134217728];', '('];

  if (minPerimeterM !== null) {
    const filter = '["building"]["building"!~"^(no|roof)$"]';
    const lengthFilter =
      minPerimeterM > 0 ? `(if: length() >= ${minPerimeterM})` : '';

    lines.push(
      `  way${filter}(${box})${lengthFilter};`,
      `  relation${filter}["type"="multipolygon"](${box});`,
    );
  }

  if (classes.length > 0) {
    lines.push(`  way["highway"~"^(${classes.join('|')})$"](${box});`);
  }

  lines.push(');', 'out geom qt;');

  return lines.join('\n');
}

/**
 * Cache id of a query from everything that changes its answer.
 */
function QueryId(
  bbox: Bbox,
  minPerimeterM: number | null,
  classes: readonly RoadClass[],
): string {
  return createHash('sha256')
    .update(JSON.stringify([queryVersion, bbox, minPerimeterM, classes]))
    .digest('hex')
    .slice(0, 32);
}

/**
 * Build the buildings request for an area: snapped outline bbox, perimeter
 * bucket, and the roads too, so the roads need no second request (the
 * map loads this query before a model is generated). Cached in
 * `buildings/osm`.
 */
export function BuildOverpassQuery(area: BuildingLayerArea): OverpassQuery {
  const bbox = SnapBbox(OutlineBbox(area));
  const minPerimeterM = MinPerimeterBucket(area);
  const classes = RoadClassesFor(area);
  const queryId = QueryId(bbox, minPerimeterM, classes);

  return {
    bbox,
    minPerimeterM,
    roadClasses: classes,
    queryId,
    cachePath: OsmBuildingCachePath(queryId),
    text: BuildOverpassQueryText(bbox, minPerimeterM, classes),
  };
}

/**
 * Build the roads-only request for an area (buildings off, or an area too
 * wide for buildings). Cached in `roads/osm`.
 */
export function BuildRoadsOverpassQuery(
  area: BuildingLayerArea,
): OverpassQuery {
  const bbox = SnapBbox(OutlineBbox(area));
  const classes = RoadClassesFor(area);
  const queryId = QueryId(bbox, null, classes);

  return {
    bbox,
    minPerimeterM: null,
    roadClasses: classes,
    queryId,
    cachePath: OsmRoadCachePath(queryId),
    text: BuildOverpassQueryText(bbox, null, classes),
  };
}
