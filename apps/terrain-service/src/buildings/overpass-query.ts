import { createHash } from 'node:crypto';
import {
  BuildUnitFrameOutline,
  ComputeBbox,
  LocalMetersToLonLat,
  OsmBuildingCachePath,
  OsmRoadCachePath,
  OsmWaterwayCachePath,
} from '@app/common';
import {
  cityBlockLimits,
  nearbyBuildingsHalfSizeM,
  roadClasses,
  roadLimits,
  waterAreaTypes,
  waterwayClasses,
  waterwayLimits,
  type Bbox,
  type BuildingLayerArea,
  type LonLat,
  type RoadClass,
  type WaterAreaType,
  type WaterwayClass,
} from '@app/contracts';

/**
 * One Overpass request: the snapped bbox, the server-side perimeter filter
 * for buildings (null when the query asks for no buildings), the road and
 * waterway classes, the water area types, the query text, its cache id and
 * cache path.
 */
export interface OverpassQuery {
  bbox: Bbox;
  minPerimeterM: number | null;
  roadClasses: RoadClass[];
  waterwayClasses: WaterwayClass[];
  waterAreaTypes: WaterAreaType[];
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

/**
 * Tag filter that leaves out ways in a tunnel or culvert (ways without the
 * tag pass).
 */
const noTunnel = '["tunnel"!~"^(yes|culvert)$"]';

// 2: buildings queries also ask for the major roads
// 3: waterways (rivers, canals), road bridges, no tunnels, building tags
// 4: water areas (moats, rivers, canals, lakes) and named streams
// 5: fame places (named temple grounds, sites, wikidata nodes) for landmarks
const queryVersion = 5;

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
  const snapped =
    (up ? Math.ceil(steps - 1e-9) : Math.floor(steps + 1e-9)) * bboxSnapDegrees;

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
 * Server-side minimum way length (perimeter) that never drops a building at
 * least the city-block floor wide (`cityBlockLimits.floorWidthMm`), so small
 * houses can still join a block. Any shape whose convex hull is at least `w`
 * wide has a perimeter of at least pi * w, so pi * floor width (on the
 * ground) is safe. Rounded down to a bucket. Both building modes use it, so
 * they share one download.
 */
export function MinPerimeterBucket(area: BuildingLayerArea): number {
  const metersPerMm = area.sizeMeters / area.sizeMm;
  const bound =
    Math.PI * cityBlockLimits.floorWidthMm * metersPerMm * perimeterSafety;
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
 * The water a query asks for: waterway classes (lines) and water area types.
 */
export interface WaterAsk {
  waterways: WaterwayClass[];
  areas: WaterAreaType[];
}

/**
 * Waterway classes asked for in an area: each class while the area is at
 * most `waterwayLimits.maxMetersPerMm` of ground per mm of print for it
 * (none on a very wide area).
 */
export function WaterwayClassesFor(area: BuildingLayerArea): WaterwayClass[] {
  const metersPerMm = area.sizeMeters / area.sizeMm;

  return waterwayClasses.filter(
    (waterwayClass) =>
      metersPerMm <= waterwayLimits.maxMetersPerMm[waterwayClass],
  );
}

/**
 * Water area types asked for in an area: all of them up to
 * `waterwayLimits.areaMaxMetersPerMm`, else none.
 */
export function WaterAreaTypesFor(area: BuildingLayerArea): WaterAreaType[] {
  return area.sizeMeters / area.sizeMm <= waterwayLimits.areaMaxMetersPerMm
    ? [...waterAreaTypes]
    : [];
}

/**
 * Everything an area asks for of the water (`WaterwayClassesFor`,
 * `WaterAreaTypesFor`).
 */
export function WaterAskFor(area: BuildingLayerArea): WaterAsk {
  return {
    waterways: WaterwayClassesFor(area),
    areas: WaterAreaTypesFor(area),
  };
}

/**
 * Overpass statements for the fame places of a bbox (see
 * `BuildOverpassQueryText`). Ways must be closed; relations multipolygons.
 */
function FamePlaceLines(box: string): string[] {
  const notBuilding = '[!"building"]';
  const named = [
    '["amenity"="place_of_worship"]',
    '["historic"]',
    '["tourism"~"^(attraction|museum)$"]',
  ];
  const lines = [
    `  node["wikidata"](${box});`,
    `  way["wikidata"]${notBuilding}(${box})(if: is_closed());`,
    `  relation["wikidata"]${notBuilding}["type"="multipolygon"](${box});`,
  ];

  for (const filter of named) {
    lines.push(
      `  way["name"]${filter}${notBuilding}(${box})(if: is_closed());`,
      `  relation["name"]${filter}${notBuilding}["type"="multipolygon"](${box});`,
    );
  }

  return lines;
}

/**
 * Overpass QL for a bbox.
 * - Buildings (when `minPerimeterM` is not null): building ways and building
 *   multipolygon relations; `building=no` and open `building=roof` are left
 *   out, and ways shorter than `minPerimeterM` are skipped on the server.
 * - Roads: `highway` ways of the given classes (no `_link` roads), not in a
 *   tunnel or culvert.
 * - Waterways: `waterway` ways of the given classes, not in a tunnel or
 *   culvert; streams only with a `name`.
 * - Water areas: `natural=water` ways and multipolygon relations of the
 *   given `water` types.
 * - Fame places (buildings query only): nodes with `wikidata`, and closed
 *   ways and multipolygon relations that are not buildings, with `wikidata`
 *   or with a `name` and `amenity=place_of_worship`, `historic` or
 *   `tourism=attraction|museum` (temple grounds, museum sites). Landmarks
 *   take their fame from them.
 * `out geom` returns the full geometry of ways and relation members.
 */
export function BuildOverpassQueryText(
  bbox: Bbox,
  minPerimeterM: number | null,
  classes: readonly RoadClass[],
  water: WaterAsk,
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
      ...FamePlaceLines(box),
    );
  }

  if (classes.length > 0) {
    lines.push(
      `  way["highway"~"^(${classes.join('|')})$"]${noTunnel}(${box});`,
    );
  }

  const unnamed = water.waterways.filter((name) => name !== 'stream');

  if (unnamed.length > 0) {
    lines.push(
      `  way["waterway"~"^(${unnamed.join('|')})$"]${noTunnel}(${box});`,
    );
  }

  if (water.waterways.includes('stream')) {
    lines.push(`  way["waterway"="stream"]["name"]${noTunnel}(${box});`);
  }

  if (water.areas.length > 0) {
    const filter = `["natural"="water"]["water"~"^(${water.areas.join('|')})$"]`;

    lines.push(
      `  way${filter}(${box});`,
      `  relation${filter}["type"="multipolygon"](${box});`,
    );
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
  water: WaterAsk,
): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        queryVersion,
        bbox,
        minPerimeterM,
        classes,
        water.waterways,
        water.areas,
      ]),
    )
    .digest('hex')
    .slice(0, 32);
}

/**
 * One query from its parts; `CachePath` picks the cache folder.
 */
function MakeQuery(
  bbox: Bbox,
  minPerimeterM: number | null,
  classes: RoadClass[],
  water: WaterAsk,
  CachePath: (queryId: string) => string,
): OverpassQuery {
  const queryId = QueryId(bbox, minPerimeterM, classes, water);

  return {
    bbox,
    minPerimeterM,
    roadClasses: classes,
    waterwayClasses: water.waterways,
    waterAreaTypes: water.areas,
    queryId,
    cachePath: CachePath(queryId),
    text: BuildOverpassQueryText(bbox, minPerimeterM, classes, water),
  };
}

/**
 * Build the buildings request for an area: snapped outline bbox, perimeter
 * bucket, and the roads and water too, so they need no second request (the
 * map loads this query before a model is generated). Cached in
 * `buildings/osm`.
 */
export function BuildOverpassQuery(area: BuildingLayerArea): OverpassQuery {
  return MakeQuery(
    SnapBbox(OutlineBbox(area)),
    MinPerimeterBucket(area),
    RoadClassesFor(area),
    WaterAskFor(area),
    OsmBuildingCachePath,
  );
}

/**
 * Build the roads-only request for an area (buildings off, or an area too
 * wide for buildings). It also asks for the water. Cached in `roads/osm`.
 */
export function BuildRoadsOverpassQuery(
  area: BuildingLayerArea,
): OverpassQuery {
  return MakeQuery(
    SnapBbox(OutlineBbox(area)),
    null,
    RoadClassesFor(area),
    WaterAskFor(area),
    OsmRoadCachePath,
  );
}

/**
 * Build the water-only request for an area (buildings and roads off):
 * waterways and water areas. Cached in `waterways/osm`.
 */
export function BuildWaterwaysOverpassQuery(
  area: BuildingLayerArea,
): OverpassQuery {
  return MakeQuery(
    SnapBbox(OutlineBbox(area)),
    null,
    [],
    WaterAskFor(area),
    OsmWaterwayCachePath,
  );
}

/**
 * Build the request for the buildings near a point (landmark model picker):
 * a box of `nearbyBuildingsHalfSizeM` to each side, snapped outward like the
 * area queries, every building (no perimeter filter) and the fame places,
 * no roads and no water. Cached in `buildings/osm`.
 */
export function BuildNearbyBuildingsQuery(point: LonLat): OverpassQuery {
  const half = nearbyBuildingsHalfSizeM;

  return MakeQuery(
    SnapBbox(
      ComputeBbox([
        LocalMetersToLonLat([-half, -half], point),
        LocalMetersToLonLat([half, half], point),
      ]),
    ),
    0,
    [],
    { waterways: [], areas: [] },
    OsmBuildingCachePath,
  );
}
