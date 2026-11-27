import type { LonLat, OsmBuilding, OsmRoad, RoadClass } from '@app/contracts';
import {
  OpenRing,
  OrientRing,
  PointInRing,
  RingArea,
} from './footprint-geometry.js';
import { ResolveBuildingHeight } from './osm-height.js';

/**
 * One node position in an Overpass `out geom` answer.
 */
interface OverpassPoint {
  lat: number;
  lon: number;
}

/**
 * Member of a relation in an Overpass `out geom` answer.
 */
interface OverpassMember {
  type?: string;
  ref?: number;
  role?: string;
  geometry?: Array<OverpassPoint | null>;
}

/**
 * Way or relation element in an Overpass `out geom` answer.
 */
interface OverpassElement {
  type?: string;
  id?: number;
  tags?: Record<string, string>;
  geometry?: Array<OverpassPoint | null>;
  members?: OverpassMember[];
}

/**
 * Overpass JSON answer. `remark` is set when the server stopped early.
 */
export interface OverpassResponse {
  elements?: unknown[];
  remark?: string;
}

const excludedBuildingValues = new Set(['no', 'roof']);

/**
 * True for a building tag that should print (not `building=no` or an open `roof`).
 */
function IsBuildingTag(tags: Record<string, string> | undefined): boolean {
  const value = tags?.building;

  return typeof value === 'string' && !excludedBuildingValues.has(value);
}

/**
 * Overpass geometry to [lon, lat] points. Null when a point is missing.
 */
function ToLonLat(
  geometry: Array<OverpassPoint | null> | undefined,
): LonLat[] | null {
  if (!Array.isArray(geometry) || geometry.length === 0) {
    return null;
  }

  const points: LonLat[] = [];

  for (const point of geometry) {
    if (
      !point ||
      !Number.isFinite(point.lon) ||
      !Number.isFinite(point.lat)
    ) {
      return null;
    }

    points.push([point.lon, point.lat]);
  }

  return points;
}

/**
 * True when two points are the same node position.
 */
function SamePoint(a: LonLat, b: LonLat): boolean {
  return a[0] === b[0] && a[1] === b[1];
}

/**
 * Close an open ring (GeoJSON style, first === last).
 */
function CloseRing(ring: LonLat[]): LonLat[] {
  return [...ring, ring[0]];
}

/**
 * Join way pieces into closed rings by matching end points (a piece may be
 * reversed). Pieces that never close are dropped. Returns open rings with at
 * least 3 points and non-zero area.
 */
export function AssembleRings(pieces: LonLat[][]): LonLat[][] {
  const remaining = pieces.filter((piece) => piece.length >= 2);
  const rings: LonLat[][] = [];

  while (remaining.length > 0) {
    let current = remaining.shift() ?? [];

    // Extend the open end until it meets the start
    while (!SamePoint(current[0], current[current.length - 1])) {
      const end = current[current.length - 1];
      const index = remaining.findIndex(
        (piece) =>
          SamePoint(piece[0], end) || SamePoint(piece[piece.length - 1], end),
      );

      if (index === -1) {
        break;
      }

      const [next] = remaining.splice(index, 1);
      const oriented = SamePoint(next[0], end) ? next : next.slice().reverse();

      current = current.concat(oriented.slice(1));
    }

    const ring = OpenRing(current);

    if (
      SamePoint(current[0], current[current.length - 1]) &&
      ring.length >= 3 &&
      RingArea(ring) !== 0
    ) {
      rings.push(ring);
    }
  }

  return rings;
}

/**
 * Buildings of one multipolygon relation: one building per outer ring, with
 * the inner rings whose first point lies inside it.
 */
function ParseRelation(element: OverpassElement): {
  buildings: OsmBuilding[];
  outerWayIds: number[];
} {
  const outerPieces: LonLat[][] = [];
  const innerPieces: LonLat[][] = [];
  const outerWayIds: number[] = [];

  for (const member of element.members ?? []) {
    if (member.type !== 'way') {
      continue;
    }

    const points = ToLonLat(member.geometry);

    if (!points) {
      continue;
    }

    if (member.role === 'inner') {
      innerPieces.push(points);
    } else {
      outerPieces.push(points);

      if (typeof member.ref === 'number') {
        outerWayIds.push(member.ref);
      }
    }
  }

  const outers = AssembleRings(outerPieces);
  const inners = AssembleRings(innerPieces);
  const height = ResolveBuildingHeight(element.tags ?? {});
  const buildings = outers.map((outer): OsmBuilding => {
    const holes = inners.filter((inner) => PointInRing(inner[0], outer));

    return {
      osmId: `relation/${element.id}`,
      rings: [
        CloseRing(OrientRing(outer, true)),
        ...holes.map((hole) => CloseRing(OrientRing(hole, false))),
      ],
      ...height,
    };
  });

  return { buildings, outerWayIds };
}

/**
 * Building of one closed way. Null when the way is not closed or too short.
 */
function ParseWay(element: OverpassElement): OsmBuilding | null {
  const points = ToLonLat(element.geometry);

  if (
    !points ||
    points.length < 4 ||
    !SamePoint(points[0], points[points.length - 1])
  ) {
    return null;
  }

  const ring = OpenRing(points);

  if (ring.length < 3 || RingArea(ring) === 0) {
    return null;
  }

  return {
    osmId: `way/${element.id}`,
    rings: [CloseRing(OrientRing(ring, true))],
    ...ResolveBuildingHeight(element.tags ?? {}),
  };
}

/**
 * Turn an Overpass `out geom` answer into major roads: `highway` ways of the
 * given classes with at least 2 points. `_link` roads and other classes are
 * left out.
 */
export function ParseOverpassRoads(
  response: OverpassResponse,
  classes: readonly RoadClass[],
): OsmRoad[] {
  const wanted: readonly string[] = classes;
  const roads: OsmRoad[] = [];

  for (const item of response.elements ?? []) {
    const element = item as OverpassElement | null;
    const highway = element?.tags?.highway;

    if (
      element?.type !== 'way' ||
      typeof element.id !== 'number' ||
      typeof highway !== 'string' ||
      !wanted.includes(highway)
    ) {
      continue;
    }

    const coordinates = ToLonLat(element.geometry);

    if (coordinates && coordinates.length >= 2) {
      roads.push({
        osmId: `way/${element.id}`,
        roadClass: highway as RoadClass,
        coordinates,
      });
    }
  }

  return roads;
}

/**
 * Turn an Overpass `out geom` answer into buildings: closed building ways and
 * building multipolygon relations. A way that is also an outer member of a
 * parsed relation is skipped, so it is not printed twice.
 */
export function ParseOverpassBuildings(response: OverpassResponse): OsmBuilding[] {
  const elements = (response.elements ?? []).filter(
    (item): item is OverpassElement => typeof item === 'object' && item !== null,
  );
  const relationBuildings: OsmBuilding[] = [];
  const relationOuterWays = new Set<number>();

  for (const element of elements) {
    if (
      element.type !== 'relation' ||
      element.tags?.type !== 'multipolygon' ||
      !IsBuildingTag(element.tags)
    ) {
      continue;
    }

    const parsed = ParseRelation(element);

    relationBuildings.push(...parsed.buildings);

    if (parsed.buildings.length > 0) {
      parsed.outerWayIds.forEach((id) => relationOuterWays.add(id));
    }
  }

  const wayBuildings: OsmBuilding[] = [];

  for (const element of elements) {
    if (
      element.type !== 'way' ||
      !IsBuildingTag(element.tags) ||
      (typeof element.id === 'number' && relationOuterWays.has(element.id))
    ) {
      continue;
    }

    const building = ParseWay(element);

    if (building) {
      wayBuildings.push(building);
    }
  }

  return [...wayBuildings, ...relationBuildings];
}
