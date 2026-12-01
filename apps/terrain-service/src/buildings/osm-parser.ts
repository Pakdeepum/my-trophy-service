import type {
  LonLat,
  OsmBuilding,
  OsmFamePlace,
  OsmRoad,
  OsmWaterArea,
  OsmWaterway,
  RoadClass,
  WaterAreaType,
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
 * Node, way or relation element in an Overpass `out geom` answer (nodes
 * carry `lat`/`lon`, ways and relations `geometry`/`members`).
 */
interface OverpassElement {
  type?: string;
  id?: number;
  lat?: number;
  lon?: number;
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
 * OSM tags kept per fame place.
 */
export const famePlaceTagKeys = [
  'name',
  'wikidata',
  'amenity',
  'historic',
  'tourism',
] as const;

/**
 * `tourism` values that make a named place famous.
 */
const fameTourismValues = new Set(['attraction', 'museum']);

/**
 * The given keys of a tag set.
 */
function PickTags(
  tags: Record<string, string> | undefined,
  keys: readonly string[],
): Record<string, string> {
  const kept: Record<string, string> = {};

  for (const key of keys) {
    const value = tags?.[key];

    if (typeof value === 'string') {
      kept[key] = value;
    }
  }

  return kept;
}

/**
 * The `buildingTagKeys` subset of a tag set.
 */
function BuildingTags(
  tags: Record<string, string> | undefined,
): Record<string, string> {
  return PickTags(tags, buildingTagKeys);
}

/**
 * True for the tags of a fame area: not a building, and either `wikidata`,
 * or a `name` with `amenity=place_of_worship`, `historic` or
 * `tourism=attraction|museum`.
 */
function IsFameAreaTag(tags: Record<string, string> | undefined): boolean {
  if (!tags || typeof tags.building === 'string') {
    return false;
  }

  if (typeof tags.wikidata === 'string') {
    return true;
  }

  return (
    typeof tags.name === 'string' &&
    (tags.amenity === 'place_of_worship' ||
      typeof tags.historic === 'string' ||
      fameTourismValues.has(tags.tourism ?? ''))
  );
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
    if (!point || !Number.isFinite(point.lon) || !Number.isFinite(point.lat)) {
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
 * Polygons of one multipolygon relation: one per outer ring (closed, counter-
 * clockwise), with the inner rings whose first point lies inside it
 * (closed, clockwise). Also returns the ids of the outer member ways.
 */
function RelationPolygons(element: OverpassElement): {
  polygons: LonLat[][][];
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
  const polygons = outers.map((outer) => {
    const holes = inners.filter((inner) => PointInRing(inner[0], outer));

    return [
      CloseRing(OrientRing(outer, true)),
      ...holes.map((hole) => CloseRing(OrientRing(hole, false))),
    ];
  });

  return { polygons, outerWayIds };
}

/**
 * Polygon (one closed counter-clockwise ring) of one closed way. Null when
 * the way is not closed or too short.
 */
function WayPolygon(element: OverpassElement): LonLat[][] | null {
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

  return [CloseRing(OrientRing(ring, true))];
}

/**
 * Polygons of the elements whose tags pass `Accept`: closed ways, then
 * multipolygon relations (one polygon per outer ring). A way that is also an
 * outer member of a parsed relation is skipped, so it is not used twice.
 * `osmId` is `way/<id>` or `relation/<id>`.
 */
function ParsePolygons(
  response: OverpassResponse,
  Accept: (tags: Record<string, string> | undefined) => boolean,
): Array<{ osmId: string; tags: Record<string, string>; rings: LonLat[][] }> {
  const elements = (response.elements ?? []).filter(
    (item): item is OverpassElement =>
      typeof item === 'object' && item !== null,
  );
  const fromRelations: Array<{
    osmId: string;
    tags: Record<string, string>;
    rings: LonLat[][];
  }> = [];
  const relationOuterWays = new Set<number>();

  for (const element of elements) {
    if (
      element.type !== 'relation' ||
      element.tags?.type !== 'multipolygon' ||
      !Accept(element.tags)
    ) {
      continue;
    }

    const parsed = RelationPolygons(element);

    for (const rings of parsed.polygons) {
      fromRelations.push({
        osmId: `relation/${element.id}`,
        tags: element.tags ?? {},
        rings,
      });
    }

    if (parsed.polygons.length > 0) {
      parsed.outerWayIds.forEach((id) => relationOuterWays.add(id));
    }
  }

  const fromWays: typeof fromRelations = [];

  for (const element of elements) {
    if (
      element.type !== 'way' ||
      !Accept(element.tags) ||
      (typeof element.id === 'number' && relationOuterWays.has(element.id))
    ) {
      continue;
    }

    const rings = WayPolygon(element);

    if (rings) {
      fromWays.push({
        osmId: `way/${element.id}`,
        tags: element.tags ?? {},
        rings,
      });
    }
  }

  return [...fromWays, ...fromRelations];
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
 * given classes with at least 2 points. Other classes, streams without a
 * `name` and waterways in a tunnel or culvert are left out.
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
      (waterway === 'stream' && typeof element.tags?.name !== 'string') ||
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
 * building multipolygon relations (`ParsePolygons`), with their height and
 * prominence tags.
 */
export function ParseOverpassBuildings(
  response: OverpassResponse,
): OsmBuilding[] {
  return ParsePolygons(response, IsBuildingTag).map((polygon) => ({
    osmId: polygon.osmId,
    rings: polygon.rings,
    ...ResolveBuildingHeight(polygon.tags),
    tags: BuildingTags(polygon.tags),
  }));
}

/**
 * Turn an Overpass `out geom` answer into water areas: `natural=water` ways
 * and multipolygon relations whose `water` tag is one of the given types
 * (`ParsePolygons`).
 */
export function ParseOverpassWaterAreas(
  response: OverpassResponse,
  types: readonly WaterAreaType[],
): OsmWaterArea[] {
  const wanted: readonly string[] = types;

  return ParsePolygons(
    response,
    (tags) =>
      tags?.natural === 'water' &&
      typeof tags.water === 'string' &&
      wanted.includes(tags.water),
  ).map((polygon) => ({
    osmId: polygon.osmId,
    waterType: polygon.tags.water as WaterAreaType,
    rings: polygon.rings,
  }));
}

/**
 * Turn an Overpass `out geom` answer into fame places: nodes with a
 * `wikidata` tag, then fame areas (`IsFameAreaTag`, closed ways and
 * multipolygon relations, `ParsePolygons`). A building never counts.
 */
export function ParseFamePlaces(response: OverpassResponse): OsmFamePlace[] {
  const places: OsmFamePlace[] = [];

  for (const item of response.elements ?? []) {
    const element = item as OverpassElement | null;

    if (
      element?.type !== 'node' ||
      typeof element.id !== 'number' ||
      typeof element.tags?.wikidata !== 'string' ||
      !Number.isFinite(element.lon) ||
      !Number.isFinite(element.lat)
    ) {
      continue;
    }

    places.push({
      osmId: `node/${element.id}`,
      kind: 'node',
      point: [element.lon as number, element.lat as number],
      rings: null,
      tags: PickTags(element.tags, famePlaceTagKeys),
    });
  }

  for (const polygon of ParsePolygons(response, IsFameAreaTag)) {
    places.push({
      osmId: polygon.osmId,
      kind: 'area',
      point: null,
      rings: polygon.rings,
      tags: PickTags(polygon.tags, famePlaceTagKeys),
    });
  }

  return places;
}
