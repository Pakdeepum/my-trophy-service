import { XMLParser, XMLValidator } from 'fast-xml-parser';
import {
  ComputeBbox,
  HaversineMeters,
  SimplifyDouglasPeucker,
} from '@app/common';
import type { Bbox, GpxSource, LonLat } from '@app/contracts';

/**
 * Why a GPX file could not be parsed.
 */
export type GpxParseErrorReason = 'MALFORMED_XML' | 'NOT_GPX' | 'NO_POINTS';

/**
 * Thrown by `ParseGpx` for files that are not usable GPX routes.
 */
export class GpxParseError extends Error {
  readonly reason: GpxParseErrorReason;

  constructor(reason: GpxParseErrorReason, message: string) {
    super(message);
    this.name = 'GpxParseError';
    this.reason = reason;
  }
}

/**
 * Result of parsing a GPX file. `routePath` is simplified for display;
 * distance and bbox use every valid point.
 */
export interface ParsedGpx {
  name?: string;
  source: GpxSource;
  segmentCount: number;
  pointCount: number;
  skippedPoints: number;
  distanceMeters: number;
  bbox: Bbox;
  routePath: LonLat[];
}

type XmlNode = Record<string, unknown>;

const arrayTags = new Set(['trk', 'trkseg', 'trkpt', 'rte', 'rtept']);
const baseToleranceMeters = 2;
const maxRoutePathPoints = 5000;
const coordinateDecimals = 6;

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  removeNSPrefix: true,
  parseTagValue: false,
  parseAttributeValue: false,
  isArray: (tagName) => arrayTags.has(tagName),
});

/**
 * True for a plain parsed XML element object.
 */
function IsNode(value: unknown): value is XmlNode {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Child elements as an object array. Empty elements parse as '' and are dropped.
 */
function AsNodeArray(value: unknown): XmlNode[] {
  if (!Array.isArray(value)) {
    return IsNode(value) ? [value] : [];
  }

  return value.filter(IsNode);
}

/**
 * Non-empty trimmed text of an element, or undefined.
 */
function TextOf(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }

  const trimmed = value.trim();

  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Valid [lon, lat] of a trkpt/rtept element, or null.
 */
function ReadPoint(node: XmlNode): LonLat | null {
  const lat = Number(node['@_lat']);
  const lon = Number(node['@_lon']);
  const valid =
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= -90 &&
    lat <= 90 &&
    lon >= -180 &&
    lon <= 180;

  return valid ? [lon, lat] : null;
}

/**
 * Read point segments from parent elements (trkseg or rte).
 * Counts skipped invalid points.
 */
function ReadSegments(
  parents: XmlNode[],
  pointTag: 'trkpt' | 'rtept',
): { segments: LonLat[][]; skipped: number } {
  const segments: LonLat[][] = [];
  let skipped = 0;

  for (const parent of parents) {
    const segment: LonLat[] = [];

    for (const pointNode of AsNodeArray(parent[pointTag])) {
      const point = ReadPoint(pointNode);

      if (point) {
        segment.push(point);
      } else {
        skipped++;
      }
    }

    if (segment.length > 0) {
      segments.push(segment);
    }
  }

  return { segments, skipped };
}

/**
 * Round a coordinate to 6 decimals (about 0.1 m).
 */
function RoundPoint([lon, lat]: LonLat): LonLat {
  const factor = 10 ** coordinateDecimals;

  return [Math.round(lon * factor) / factor, Math.round(lat * factor) / factor];
}

/**
 * Simplify each segment, join them into one line and drop consecutive duplicates.
 */
function BuildRoutePath(
  segments: LonLat[][],
  toleranceMeters: number,
): LonLat[] {
  const routePath: LonLat[] = [];

  for (const segment of segments) {
    for (const point of SimplifyDouglasPeucker(segment, toleranceMeters)) {
      const rounded = RoundPoint(point);
      const last = routePath[routePath.length - 1];

      if (!last || last[0] !== rounded[0] || last[1] !== rounded[1]) {
        routePath.push(rounded);
      }
    }
  }

  return routePath;
}

/**
 * Parse a GPX file into route statistics and a simplified display path.
 * Reads trk/trkseg/trkpt; falls back to rte/rtept when no track points exist.
 * Ignores waypoints and elevation (elevation comes from terrain data later).
 */
export function ParseGpx(input: Buffer | string): ParsedGpx {
  const rawText = typeof input === 'string' ? input : input.toString('utf8');
  const text = rawText.charCodeAt(0) === 0xfeff ? rawText.slice(1) : rawText;
  const validation = XMLValidator.validate(text);

  if (validation !== true) {
    throw new GpxParseError('MALFORMED_XML', validation.err.msg);
  }

  const document = xmlParser.parse(text) as XmlNode;
  const root = document.gpx;

  if (!IsNode(root)) {
    throw new GpxParseError('NOT_GPX', 'Root element is not <gpx>');
  }

  const tracks = AsNodeArray(root.trk);
  const routes = AsNodeArray(root.rte);
  const trackSegments = ReadSegments(
    tracks.flatMap((track) => AsNodeArray(track.trkseg)),
    'trkpt',
  );
  const useTrack = trackSegments.segments.length > 0;
  const { segments, skipped } = useTrack
    ? trackSegments
    : ReadSegments(routes, 'rtept');
  const allPoints = segments.flat();

  if (allPoints.length < 2) {
    throw new GpxParseError(
      'NO_POINTS',
      'GPX file has fewer than 2 valid points',
    );
  }

  // Distance is summed inside each segment; gaps between segments are not counted
  let distanceMeters = 0;

  for (const segment of segments) {
    for (let index = 1; index < segment.length; index++) {
      distanceMeters += HaversineMeters(segment[index - 1], segment[index]);
    }
  }

  // Coarsen the tolerance until the display path is small enough
  let toleranceMeters = baseToleranceMeters;
  let routePath = BuildRoutePath(segments, toleranceMeters);

  while (routePath.length > maxRoutePathPoints) {
    toleranceMeters *= 2;
    routePath = BuildRoutePath(segments, toleranceMeters);
  }

  const metadata = IsNode(root.metadata) ? root.metadata : undefined;
  const name =
    TextOf(metadata?.name) ??
    TextOf(tracks[0]?.name) ??
    TextOf(routes[0]?.name);

  return {
    name,
    source: useTrack ? 'track' : 'route',
    segmentCount: segments.length,
    pointCount: allPoints.length,
    skippedPoints: skipped + (useTrack ? 0 : trackSegments.skipped),
    distanceMeters: Math.round(distanceMeters * 10) / 10,
    bbox: ComputeBbox(allPoints),
    routePath,
  };
}
