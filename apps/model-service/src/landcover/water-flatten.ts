import type { LabelGrid } from './class-cleanup.js';

/**
 * Value at a fraction (0..1) of a sorted list (nearest rank, rounded down).
 */
function Percentile(sorted: Float32Array, fraction: number): number {
  return sorted[Math.floor(fraction * (sorted.length - 1))];
}

/**
 * Flatten water so lakes print flat. Every 4-connected patch of `waterLabel`
 * whose heights span at most `maxRangeM` from the 10th to the 90th
 * percentile is set to its 10th percentile (a river that falls more stays as
 * it is). Changes `heights` in place. Returns how many patches were flattened.
 */
export function FlattenWater(
  heights: Float32Array,
  grid: LabelGrid,
  waterLabel: number,
  maxRangeM: number,
): number {
  const { labels, cols, rows } = grid;
  const seen = new Uint8Array(labels.length);
  let flattened = 0;

  for (let start = 0; start < labels.length; start++) {
    if (seen[start] || labels[start] !== waterLabel) {
      continue;
    }

    // Flood fill one water patch (4-connected)
    const patch = [start];

    seen[start] = 1;

    for (let cursor = 0; cursor < patch.length; cursor++) {
      const index = patch[cursor];
      const col = index % cols;
      const row = (index - col) / cols;
      const neighbors = [
        col > 0 ? index - 1 : -1,
        col < cols - 1 ? index + 1 : -1,
        row > 0 ? index - cols : -1,
        row < rows - 1 ? index + cols : -1,
      ];

      for (const next of neighbors) {
        if (next >= 0 && !seen[next] && labels[next] === waterLabel) {
          seen[next] = 1;
          patch.push(next);
        }
      }
    }

    const sorted = Float32Array.from(patch, (index) => heights[index]).sort();
    const low = Percentile(sorted, 0.1);

    if (Percentile(sorted, 0.9) - low > maxRangeM) {
      continue;
    }

    for (const index of patch) {
      heights[index] = low;
    }

    flattened++;
  }

  return flattened;
}
