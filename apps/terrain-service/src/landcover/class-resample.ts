import { LocalMetersToLonLat } from '@app/common';
import { landCoverNoData, terrainTypes } from '@app/contracts';
import type { GridSpec } from '../grid/grid-spec.js';
import {
  LatToPixel,
  LonToPixel,
  WorldCoverTileName,
  classGridPriority,
  classGridValueByWorldCover,
  worldCoverBlockSize,
  type WorldCoverLevel,
} from './worldcover-tiles.js';

/**
 * Sample positions along one grid axis: tile index and pixel per sample
 * (`samplesPerCell` samples per node, node by node).
 */
export interface AxisSamples {
  tileIndex: Int32Array;
  pixel: Int32Array;
}

/**
 * Sample positions of a grid. The local projection is separable (longitude
 * depends only on x, latitude only on y), so each axis is computed once.
 */
export interface SampleAxes {
  x: AxisSamples;
  y: AxisSamples;
}

/**
 * One block to read: tile indexes and block position at the level.
 */
export interface BlockRef {
  key: string;
  latIndex: number;
  lonIndex: number;
  bx: number;
  by: number;
}

/**
 * Block data by key; null for a block of a missing tile (no data).
 */
export type LoadedBlocks = ReadonlyMap<string, Uint8Array | null>;

/**
 * Key of a block.
 */
export function BlockKey(
  latIndex: number,
  lonIndex: number,
  bx: number,
  by: number,
): string {
  return `${WorldCoverTileName(latIndex, lonIndex)}/${bx}_${by}`;
}

/**
 * Width and height of a block (edge blocks are cut by the image size).
 */
export function BlockSize(
  width: number,
  bx: number,
  by: number,
): { blockWidth: number; blockHeight: number } {
  return {
    blockWidth: Math.min(worldCoverBlockSize, width - bx * worldCoverBlockSize),
    blockHeight: Math.min(worldCoverBlockSize, width - by * worldCoverBlockSize),
  };
}

/**
 * Sample positions of every node. Each node covers its cell (half a cell on
 * each side); samples sit at the centers of an s x s split of the cell.
 */
export function BuildSampleAxes(
  spec: GridSpec,
  level: WorldCoverLevel,
): SampleAxes {
  const origin: [number, number] = [spec.centerLon, spec.centerLat];
  const s = level.samplesPerCell;

  /**
   * Samples of one axis from the local coordinate of each sample.
   */
  function Axis(
    count: number,
    start: number,
    toPixel: (local: number) => { index: number; pixel: number },
  ): AxisSamples {
    const tileIndex = new Int32Array(count * s);
    const pixel = new Int32Array(count * s);

    for (let node = 0; node < count; node++) {
      for (let i = 0; i < s; i++) {
        const local = start + (node + (i + 0.5) / s - 0.5) * spec.cellMeters;
        const position = toPixel(local);

        tileIndex[node * s + i] = position.index;
        pixel[node * s + i] = position.pixel;
      }
    }

    return { tileIndex, pixel };
  }

  return {
    x: Axis(spec.cols, spec.originX, (x) =>
      LonToPixel(LocalMetersToLonLat([x, 0], origin)[0], level.width),
    ),
    y: Axis(spec.rows, spec.originY, (y) =>
      LatToPixel(LocalMetersToLonLat([0, y], origin)[1], level.width),
    ),
  };
}

/**
 * Every block the samples touch: the product of the blocks met along x and
 * along y.
 */
export function CollectBlocks(axes: SampleAxes): BlockRef[] {
  /**
   * Distinct (tile index, block index) pairs along one axis.
   */
  function AxisBlocks(axis: AxisSamples): Array<[number, number]> {
    const seen = new Map<string, [number, number]>();

    for (let i = 0; i < axis.pixel.length; i++) {
      const pair: [number, number] = [
        axis.tileIndex[i],
        Math.floor(axis.pixel[i] / worldCoverBlockSize),
      ];

      seen.set(`${pair[0]}:${pair[1]}`, pair);
    }

    return [...seen.values()];
  }

  const blocks: BlockRef[] = [];

  for (const [latIndex, by] of AxisBlocks(axes.y)) {
    for (const [lonIndex, bx] of AxisBlocks(axes.x)) {
      blocks.push({
        key: BlockKey(latIndex, lonIndex, bx, by),
        latIndex,
        lonIndex,
        bx,
        by,
      });
    }
  }

  return blocks;
}

/**
 * Class grid from the loaded blocks: each node takes the most common class
 * grid value among its s x s samples (WorldCover classes mapped to terrain
 * types first). Ties go to the higher priority type; no data loses every tie
 * and wins only when every sample is no data. Also returns a count per value.
 */
export function ResampleClasses(
  spec: GridSpec,
  level: WorldCoverLevel,
  axes: SampleAxes,
  blocks: LoadedBlocks,
): { classes: Uint8Array; counts: Map<number, number> } {
  const s = level.samplesPerCell;
  const classes = new Uint8Array(spec.cols * spec.rows);
  const counts = new Map<number, number>();
  const sampleCounts = new Int32Array(terrainTypes.length);

  for (let row = 0; row < spec.rows; row++) {
    for (let col = 0; col < spec.cols; col++) {
      sampleCounts.fill(0);

      for (let j = 0; j < s; j++) {
        const yi = row * s + j;
        const py = axes.y.pixel[yi];
        const by = Math.floor(py / worldCoverBlockSize);

        for (let i = 0; i < s; i++) {
          const xi = col * s + i;
          const px = axes.x.pixel[xi];
          const bx = Math.floor(px / worldCoverBlockSize);
          const block = blocks.get(
            BlockKey(axes.y.tileIndex[yi], axes.x.tileIndex[xi], bx, by),
          );

          if (!block) {
            continue;
          }

          const { blockWidth } = BlockSize(level.width, bx, by);
          const value =
            block[
              (py - by * worldCoverBlockSize) * blockWidth +
                (px - bx * worldCoverBlockSize)
            ];
          const mapped = classGridValueByWorldCover[value];

          if (mapped !== landCoverNoData) {
            sampleCounts[mapped]++;
          }
        }
      }

      // Most common type; ties go to the higher priority
      let best = landCoverNoData;

      for (let type = 0; type < sampleCounts.length; type++) {
        if (sampleCounts[type] === 0) {
          continue;
        }

        const better =
          best === landCoverNoData ||
          sampleCounts[type] > sampleCounts[best] ||
          (sampleCounts[type] === sampleCounts[best] &&
            classGridPriority[type] > classGridPriority[best]);

        if (better) {
          best = type;
        }
      }

      classes[row * spec.cols + col] = best;
      counts.set(best, (counts.get(best) ?? 0) + 1);
    }
  }

  return { classes, counts };
}
