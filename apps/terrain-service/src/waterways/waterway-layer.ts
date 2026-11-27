import { createHash } from 'node:crypto';
import {
  BuildOutlineHalfPlanes,
  BuildUnitFrameOutline,
  LocalMetersToLonLat,
  SimplifyDouglasPeucker,
  ToLocalMeters,
  type PlanePoint,
} from '@app/common';
import {
  waterwayClasses,
  waterwayLimits,
  type BuildingLayerArea,
  type LonLat,
  type OsmWaterway,
  type StoredOsmData,
  type WaterwayClass,
  type WaterwayFeature,
  type WaterwayLayer,
} from '@app/contracts';
import {
  ClipPolylineToConvex,
  PolylineLength,
} from '../roads/road-geometry.js';

/**
 * Format version of a stored waterway layer. Bump when the output changes
 * for the same OSM data.
 */
export const waterwayLayerVersion = 1;

/**
 * Attribution stored in every layer (ODbL).
 */
export const waterwayAttribution =
  'Waterway data © OpenStreetMap contributors (ODbL)';

const coordinateDecimals = 7;

/**
 * A printable waterway piece in local meters (inside the outline).
 */
interface WaterwayPiece {
  source: OsmWaterway;
  points: PlanePoint[];
  lengthMm: number;
}

/**
 * Input of `BuildWaterwayLayer`: the area, the OSM data (null when no class
 * was asked for, so nothing was downloaded) and the classes to keep.
 */
export interface WaterwayLayerInput {
  layerId: string;
  area: BuildingLayerArea;
  osm: StoredOsmData | null;
  waterwayClasses: WaterwayClass[];
}

/**
 * Deterministic layer id from the area, the OSM fetch, the classes and the
 * limits. The same inputs reuse the stored layer file.
 */
export function ComputeWaterwayLayerId(
  area: BuildingLayerArea,
  osm: Pick<StoredOsmData, 'queryId' | 'fetchedAt'> | null,
  classes: readonly WaterwayClass[],
): string {
  const canonical = JSON.stringify([
    waterwayLayerVersion,
    osm?.queryId ?? null,
    osm?.fetchedAt ?? null,
    classes,
    area.centerLat.toFixed(7),
    area.centerLon.toFixed(7),
    area.sizeMeters,
    area.shape,
    area.sizeMm,
    waterwayLimits,
  ]);

  return createHash('sha256').update(canonical).digest('hex').slice(0, 32);
}

/**
 * Round a coordinate to 7 decimals (about 1 cm).
 */
function RoundLonLat([lon, lat]: LonLat): LonLat {
  const factor = 10 ** coordinateDecimals;

  return [Math.round(lon * factor) / factor, Math.round(lat * factor) / factor];
}

/**
 * Pick the printable waterway pieces of an area, in local meters:
 * 1. keep the waterways of the asked classes
 * 2. simplify (`simplifyMm` at print scale) and project to local meters
 * 3. clip to the frame outline; drop pieces shorter than `minLengthMm`
 * 4. keep rivers first (then the longest) up to `maxTotalVertices`
 */
function SelectWaterwayPieces(
  area: BuildingLayerArea,
  osm: StoredOsmData,
  classes: readonly WaterwayClass[],
): {
  pieces: WaterwayPiece[];
  droppedShortCount: number;
  droppedLimitCount: number;
} {
  const origin: LonLat = [area.centerLon, area.centerLat];
  const mmPerMeter = area.sizeMm / area.sizeMeters;
  const toleranceMeters = waterwayLimits.simplifyMm / mmPerMeter;
  const planes = BuildOutlineHalfPlanes(
    BuildUnitFrameOutline(area.shape).map(([x, y]): PlanePoint => [
      x * area.sizeMeters,
      y * area.sizeMeters,
    ]),
  );
  const wanted = new Set<WaterwayClass>(classes);
  const candidates: WaterwayPiece[] = [];
  let droppedShortCount = 0;

  for (const waterway of osm.waterways) {
    if (!wanted.has(waterway.waterwayClass)) {
      continue;
    }

    const local = ToLocalMeters(
      SimplifyDouglasPeucker(waterway.coordinates, toleranceMeters),
      origin,
    );

    for (const piece of ClipPolylineToConvex(local, planes)) {
      const lengthMm = PolylineLength(piece) * mmPerMeter;

      if (lengthMm < waterwayLimits.minLengthMm) {
        droppedShortCount++;
      } else {
        candidates.push({ source: waterway, points: piece, lengthMm });
      }
    }
  }

  // Rivers first, then the longest; the id breaks ties
  const Rank = (waterwayClass: WaterwayClass) =>
    waterwayClasses.indexOf(waterwayClass);

  candidates.sort(
    (a, b) =>
      Rank(a.source.waterwayClass) - Rank(b.source.waterwayClass) ||
      b.lengthMm - a.lengthMm ||
      a.source.osmId.localeCompare(b.source.osmId),
  );

  const pieces: WaterwayPiece[] = [];
  let vertexCount = 0;

  for (const candidate of candidates) {
    if (
      vertexCount + candidate.points.length >
      waterwayLimits.maxTotalVertices
    ) {
      break;
    }

    pieces.push(candidate);
    vertexCount += candidate.points.length;
  }

  return {
    pieces,
    droppedShortCount,
    droppedLimitCount: candidates.length - pieces.length,
  };
}

/**
 * Build the printable waterway layer for an area (`SelectWaterwayPieces`,
 * then back to lon/lat with 7 decimals). Without OSM data the layer is
 * empty.
 */
export function BuildWaterwayLayer(input: WaterwayLayerInput): WaterwayLayer {
  const { area, osm } = input;
  const origin: LonLat = [area.centerLon, area.centerLat];
  const selection = osm
    ? SelectWaterwayPieces(area, osm, input.waterwayClasses)
    : { pieces: [], droppedShortCount: 0, droppedLimitCount: 0 };
  const features: WaterwayFeature[] = selection.pieces.map((piece) => ({
    type: 'Feature',
    geometry: {
      type: 'LineString',
      coordinates: piece.points.map((point) =>
        RoundLonLat(LocalMetersToLonLat(point, origin)),
      ),
    },
    properties: {
      osmId: piece.source.osmId,
      waterwayClass: piece.source.waterwayClass,
    },
  }));

  return {
    type: 'FeatureCollection',
    features,
    meta: {
      version: waterwayLayerVersion,
      layerId: input.layerId,
      fetchedAt: osm?.fetchedAt ?? null,
      area: {
        centerLat: area.centerLat,
        centerLon: area.centerLon,
        sizeMeters: area.sizeMeters,
        shape: area.shape,
        sizeMm: area.sizeMm,
      },
      waterwayClasses: [...input.waterwayClasses],
      keptCount: features.length,
      droppedShortCount: selection.droppedShortCount,
      droppedLimitCount: selection.droppedLimitCount,
      attribution: waterwayAttribution,
    },
  };
}
