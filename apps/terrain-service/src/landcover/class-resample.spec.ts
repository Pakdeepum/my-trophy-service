import { landCoverNoData, terrainTypes } from '@app/contracts';
import type { GridSpec } from '../grid/grid-spec.js';
import {
  BlockKey,
  BuildSampleAxes,
  CollectBlocks,
  ResampleClasses,
  type SampleAxes,
} from './class-resample.js';
import { ChooseWorldCoverLevel, type WorldCoverLevel } from './worldcover-tiles.js';

const water = terrainTypes.indexOf('water');
const forest = terrainTypes.indexOf('forest');
const urban = terrainTypes.indexOf('urban');

/**
 * A small grid spec (2 x 2 nodes).
 */
const spec: GridSpec = {
  centerLat: 18.79,
  centerLon: 98.98,
  cols: 2,
  rows: 2,
  cellMeters: 20,
  widthMeters: 20,
  heightMeters: 20,
  originX: -10,
  originY: -10,
};
const level: WorldCoverLevel = { width: 2048, pixelMeters: 9, samplesPerCell: 2 };

/**
 * Hand-made sample axes: node n uses pixels 2n and 2n + 1 on both axes, all
 * in tile (6, 32) and block (0, 0).
 */
function Axes(): SampleAxes {
  const axis = {
    tileIndex: new Int32Array(4),
    pixel: Int32Array.from([0, 1, 2, 3]),
  };

  return {
    x: { ...axis, tileIndex: new Int32Array(4).fill(32) },
    y: { ...axis, tileIndex: new Int32Array(4).fill(6) },
  };
}

/**
 * Block (0, 0) of 1024 x 1024 with some pixels set (row, col, class).
 */
function Block(pixels: Array<[number, number, number]>): Uint8Array {
  const data = new Uint8Array(1024 * 1024);

  for (const [row, col, value] of pixels) {
    data[row * 1024 + col] = value;
  }

  return data;
}

describe('ResampleClasses', () => {
  it('takes the most common type per node, water first on ties, no data last', () => {
    const block = Block([
      // Node (col 0, row 0): water 2, forest 2 -> water
      [0, 0, 80],
      [0, 1, 80],
      [1, 0, 10],
      [1, 1, 10],
      // Node (col 1, row 0): forest 3, water 1 -> forest
      [0, 2, 10],
      [0, 3, 10],
      [1, 2, 10],
      [1, 3, 80],
      // Node (col 1, row 1): one urban pixel among no data -> urban
      [3, 3, 50],
    ]);
    const { classes, counts } = ResampleClasses(
      spec,
      level,
      Axes(),
      new Map([[BlockKey(6, 32, 0, 0), block]]),
    );

    expect([...classes]).toEqual([water, forest, landCoverNoData, urban]);
    expect(counts.get(landCoverNoData)).toBe(1);
  });

  it('reads a missing block as no data', () => {
    const { classes } = ResampleClasses(
      spec,
      level,
      Axes(),
      new Map([[BlockKey(6, 32, 0, 0), null]]),
    );

    expect([...classes]).toEqual(Array.from({ length: 4 }, () => landCoverNoData));
  });
});

describe('BuildSampleAxes', () => {
  it('places samples west to east and south to north', () => {
    const real = { ...spec, cols: 50, rows: 50, widthMeters: 980, heightMeters: 980, originX: -490, originY: -490 };
    const axes = BuildSampleAxes(real, ChooseWorldCoverLevel(real.cellMeters));
    const x = [...axes.x.pixel];
    const y = [...axes.y.pixel];

    expect(new Set(axes.x.tileIndex)).toEqual(new Set([32]));
    expect(new Set(axes.y.tileIndex)).toEqual(new Set([6]));
    expect(x[x.length - 1]).toBeGreaterThan(x[0]);
    expect(y[y.length - 1]).toBeLessThan(y[0]);
  });
});

describe('CollectBlocks', () => {
  it('returns the product of the blocks met on each axis', () => {
    const axes: SampleAxes = {
      x: {
        tileIndex: Int32Array.from([32, 32, 33]),
        pixel: Int32Array.from([10, 1500, 5]),
      },
      y: { tileIndex: Int32Array.from([6, 6, 6]), pixel: Int32Array.from([0, 1, 2]) },
    };
    const keys = CollectBlocks(axes).map((block) => block.key);

    expect(keys).toEqual([
      BlockKey(6, 32, 0, 0),
      BlockKey(6, 32, 1, 0),
      BlockKey(6, 33, 0, 0),
    ]);
  });
});
