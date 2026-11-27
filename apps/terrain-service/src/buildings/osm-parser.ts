import type {
  LonLat,
  OsmBuilding,
  OsmRoad,
  OsmWaterway,
  RoadClass,
  WaterwayClass,
} from '@app/contracts';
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
 * `tunnel` values of ways that run underground (left out).
 */
const tunnelValues = new Set(['yes', 'culvert']);

/**
 * OSM tags kept per building: the ones that tell how prominent it is
 * (landmarks mode).
 */
export const buildingTagKeys = [
  'name',
  'wikidata',
  'wikipedia',
  'historic',
  'tourism',
  'amenity',
  'building',
  'man_made',
  'shop',
  'leisure',
] as const;

/**
 * The `buildingTagKeys` subset of a tag set.
 */
function BuildingTags(
  tags: Record<string, string> | undefined,
): Record<string, string> {
  const kept: Record<string, string> = {};

  for (const key of buildingTagKeys) {
    const value = tags?.[key];

    if (typeof value === 'string') {
      kept[key] = value;
    }
  }

  return kept;
}

/**
 * True for a way in a tunnel or culvert.
 */
function IsTunnel(tags: Record<string, string> | undefined): boolean {
  const value = tags?.tunnel;

  return typeof value === 'string' && tunnelValues.has(value);
}

/**
 * True for a bridge: any OSM `bridge` value except `no`.
 */
function IsBridge(tags: Record<string, string> | undefined): boolean {
  const value = tags?.bridge;

  return typeof value === 'string' && value !== 'no';
}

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
  const tags = BuildingTags(element.tags);
  const buildings = outers.map((outer): OsmBuilding => {
    const holes = inners.filter((inner) => PointInRing(inner[0], outer));

    return {
      osmId: `relation/${element.id}`,
      rings: [
        CloseRing(OrientRing(outer, true)),
        ...holes.map((hole) => CloseRing(OrientRing(hole, false))),
      ],
      ...height,
      tags,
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
    tags: BuildingTags(element.tags),
  };
}

/**
 * Turn an Overpass `out geom` answer into roads: `highway` ways of the
 * given classes with at least 2 points. `_link` roads, other classes and
 * roads in a tunnel or culvert are left out; bridges are marked.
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
      !wanted.includes(highway) ||
      IsTunnel(element.tags)
    ) {
      continue;
    }

    const coordinates = ToLonLat(element.geometry);

    if (coordinates && coordinates.length >= 2) {
      roads.push({
        osmId: `way/${element.id}`,
        roadClass: highway as RoadClass,
        bridge: IsBridge(element.tags),
        coordinates,
      });
    }
  }

  return roads;
}

/**
 * Turn an Overpass `out geom` answer into waterways: `waterway` ways of the
 * given classes with at least 2 points. Other classes and waterways in a
 * tunnel or culvert are left out.
 */
export function ParseOverpassWaterways(
  response: OverpassResponse,
  classes: readonly WaterwayClass[],
): OsmWaterway[] {
  const wanted: readonly string[] = classes;
  const waterways: OsmWaterway[] = [];

  for (const item of response.elements ?? []) {
    const element = item as OverpassElement | null;
    const waterway = element?.tags?.waterway;

    if (
      element?.type !== 'way' ||
      typeof element.id !== 'number' ||
      typeof waterway !== 'string' ||
      !wanted.includes(waterway) ||
      IsTunnel(element.tags)
    ) {
      continue;
    }

    const coordinates = ToLonLat(element.geometry);

    if (coordinates && coordinates.length >= 2) {
      waterways.push({
        osmId: `way/${element.id}`,
        waterwayClass: waterway as WaterwayClass,
        coordinates,
      });
    }
  }

  return waterways;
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
