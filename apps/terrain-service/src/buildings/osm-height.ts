import { buildingHeights, type BuildingHeightSource } from '@app/contracts';

const metersPerFoot = 0.3048;
const metersPerInch = 0.0254;
const feetInchesPattern = /^(\d+(?:\.\d+)?)\s*'\s*(\d+(?:\.\d+)?)\s*"$/;
const lengthPattern =
  /^(\d+(?:\.\d+)?)\s*(m|meters?|metres?|ft|feet|')?$/i;
const levelsPattern = /^(\d+(?:\.\d+)?)/;

/**
 * Clean an OSM tag value: first value of a `;` list, no leading `~`,
 * decimal comma turned into a point ("12,5" -> "12.5").
 */
function CleanTagValue(value: string): string {
  const first = value.split(';')[0].trim().replace(/^~\s*/, '');

  return first.replace(/^(\d+),(\d+)/, '$1.$2');
}

/**
 * Parse an OSM length tag (`height`) to meters. Accepts plain numbers and
 * meters ("12", "12.5 m"), feet ("40 ft", "40'") and feet + inches (`10'6"`).
 * Returns null when the value is missing, unknown or outside (0, maxHeightM].
 */
export function ParseOsmLength(value: string | undefined): number | null {
  if (!value) {
    return null;
  }

  const cleaned = CleanTagValue(value);
  let meters: number | null = null;
  const feetInches = feetInchesPattern.exec(cleaned);

  if (feetInches) {
    meters =
      Number(feetInches[1]) * metersPerFoot +
      Number(feetInches[2]) * metersPerInch;
  } else {
    const match = lengthPattern.exec(cleaned);

    if (match) {
      const unit = (match[2] ?? 'm').toLowerCase();
      const inFeet = unit === 'ft' || unit === 'feet' || unit === "'";

      meters = Number(match[1]) * (inFeet ? metersPerFoot : 1);
    }
  }

  if (meters === null || !(meters > 0) || meters > buildingHeights.maxHeightM) {
    return null;
  }

  return meters;
}

/**
 * Parse `building:levels` (leading number). Returns null when missing or
 * outside (0, maxLevels].
 */
export function ParseOsmLevels(value: string | undefined): number | null {
  if (!value) {
    return null;
  }

  const match = levelsPattern.exec(CleanTagValue(value));
  const levels = match ? Number(match[1]) : Number.NaN;

  if (!(levels > 0) || levels > buildingHeights.maxLevels) {
    return null;
  }

  return levels;
}

/**
 * Building height in meters: `height`, else `building:levels` x level height,
 * else the default height.
 */
export function ResolveBuildingHeight(tags: Record<string, string>): {
  heightM: number;
  heightSource: BuildingHeightSource;
} {
  const height = ParseOsmLength(tags.height);

  if (height !== null) {
    return { heightM: height, heightSource: 'height' };
  }

  const levels = ParseOsmLevels(tags['building:levels']);

  if (levels !== null) {
    return {
      heightM: levels * buildingHeights.levelHeightM,
      heightSource: 'levels',
    };
  }

  return { heightM: buildingHeights.defaultHeightM, heightSource: 'default' };
}
