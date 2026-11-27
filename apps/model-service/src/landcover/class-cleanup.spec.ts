import {
  CleanLabels,
  MinPatchNodes,
  OpenMask,
  OpeningSize,
} from './class-cleanup.js';

/**
 * Grid from text rows, north row first (each character is a label digit).
 */
function GridFrom(lines: string[]): {
  labels: Uint8Array;
  cols: number;
  rows: number;
} {
  const rows = lines.length;
  const cols = lines[0].length;
  const labels = new Uint8Array(cols * rows);

  lines.forEach((line, lineIndex) => {
    const row = rows - 1 - lineIndex;

    for (let col = 0; col < cols; col++) {
      labels[row * cols + col] = Number(line[col]);
    }
  });

  return { labels, cols, rows };
}

/**
 * Text rows of a label grid, north row first.
 */
function Lines(labels: Uint8Array, cols: number, rows: number): string[] {
  const lines: string[] = [];

  for (let row = rows - 1; row >= 0; row--) {
    lines.push(labels.slice(row * cols, (row + 1) * cols).join(''));
  }

  return lines;
}

const priorities = [-1, 5, 2];

describe('OpeningSize and MinPatchNodes', () => {
  it('covers 0.8 mm diagonally, at least 2 nodes', () => {
    expect(OpeningSize(0.4)).toBe(3);
    expect(OpeningSize(0.5)).toBe(3);
    expect(OpeningSize(0.67)).toBe(2);
    expect(OpeningSize(1)).toBe(2);
    expect(OpeningSize(0.2)).toBe(6);
    expect(MinPatchNodes(0.4)).toBeCloseTo(12.5, 9);
  });
});

describe('OpenMask', () => {
  it('removes a strip narrower than the square and keeps a wide block', () => {
    const { labels, cols, rows } = GridFrom([
      '00000000',
      '01000111',
      '01000111',
      '01000111',
      '01000000',
    ]);

    expect(Lines(OpenMask(labels, cols, rows, 2), cols, rows)).toEqual([
      '00000000',
      '00000111',
      '00000111',
      '00000111',
      '00000000',
    ]);
  });

  it('treats the world past the grid edge like the edge nodes', () => {
    // A 1-node strip along the edge goes on outside, so it stays
    const { labels, cols, rows } = GridFrom(['110', '110', '110']);
    const strip = GridFrom(['000', '000', '111']);

    expect(Lines(OpenMask(labels, cols, rows, 2), cols, rows)).toEqual([
      '110',
      '110',
      '110',
    ]);
    expect(Lines(OpenMask(strip.labels, 3, 3, 2), 3, 3)).toEqual([
      '000',
      '000',
      '111',
    ]);
  });
});

describe('CleanLabels', () => {
  it('gives a narrow strip the color around it', () => {
    const grid = GridFrom([
      '00000000',
      '00100000',
      '00100000',
      '00100000',
      '00000000',
    ]);

    expect(Lines(CleanLabels(grid, priorities, 2, 1), grid.cols, grid.rows)).toEqual([
      '00000000',
      '00000000',
      '00000000',
      '00000000',
      '00000000',
    ]);
  });

  it('drops patches under the minimum size, keeps larger ones', () => {
    const grid = GridFrom([
      '000000000000',
      '000000000000',
      '001100022200',
      '001100022200',
      '000000022200',
      '000000000000',
      '000000000000',
    ]);
    const cleaned = Lines(CleanLabels(grid, priorities, 2, 5), grid.cols, grid.rows);

    expect(cleaned).toEqual([
      '000000000000',
      '000000000000',
      '000000022200',
      '000000022200',
      '000000022200',
      '000000000000',
      '000000000000',
    ]);
  });

  it('fills removed nodes from the nearest label, higher priority on ties', () => {
    // The 1-node body gap between water (1) and forest (2) is too narrow
    const grid = GridFrom(['11022', '11022', '11022']);
    const cleaned = Lines(CleanLabels(grid, priorities, 2, 1), grid.cols, grid.rows);

    expect(cleaned).toEqual(['11122', '11122', '11122']);
  });

  it('gives every node the body label when nothing is kept', () => {
    const grid = GridFrom(['12', '21']);

    expect([...CleanLabels(grid, priorities, 2, 10)]).toEqual([0, 0, 0, 0]);
  });
});
