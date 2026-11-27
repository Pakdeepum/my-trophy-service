import type { Filament } from '@app/contracts';

/**
 * RGB channels of a `#rrggbb` color.
 */
function Channels(hex: string): [number, number, number] {
  const value = Number.parseInt(hex.slice(1), 16);

  return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
}

/**
 * Squared "redmean" color distance: plain RGB distance weighted the way the
 * eye weighs red, green and blue, without a full color-space conversion.
 */
export function ColorDistance(hexA: string, hexB: string): number {
  const [r1, g1, b1] = Channels(hexA);
  const [r2, g2, b2] = Channels(hexB);
  const redMean = (r1 + r2) / 2;
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;

  return (
    (2 + redMean / 256) * dr * dr +
    4 * dg * dg +
    (2 + (255 - redMean) / 256) * db * db
  );
}

/**
 * The candidate that best replaces a filament: the same color name (ignoring
 * case), else the nearest color. Ties keep catalog order. Null when there
 * are no candidates.
 */
export function MatchFilament(
  source: Filament,
  candidates: Filament[],
): Filament | null {
  const sameName = candidates.find(
    (candidate) => candidate.name.toLowerCase() === source.name.toLowerCase(),
  );

  if (sameName) {
    return sameName;
  }

  let best: Filament | null = null;
  let bestDistance = Infinity;

  for (const candidate of candidates) {
    const distance = ColorDistance(source.hex, candidate.hex);

    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }

  return best;
}
