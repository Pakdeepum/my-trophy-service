import { landCoverGeometry } from '@app/contracts';
import { bodyLabel, unassignedLabel } from './color-labels.js';

/**
 * Node labels in grid layout (row-major, row 0 south).
 */
export interface LabelGrid {
  labels: Uint8Array;
  cols: number;
  rows: number;
}

/**
 * Width (in grid nodes) of the square used to open each color region, so
 * strips narrower than `minWidthMm` go away, diagonal ones too (hence the
 * root of two). At least 2 nodes.
 */
export function OpeningSize(cellMm: number): number {
  return Math.max(
    2,
    Math.ceil((landCoverGeometry.minWidthMm * Math.SQRT2) / cellMm),
  );
}

/**
 * Smallest patch in grid nodes: `minPatchMm2` over the area of one cell.
 */
export function MinPatchNodes(cellMm: number): number {
  return landCoverGeometry.minPatchMm2 / (cellMm * cellMm);
}

/**
 * 1D window filter along one axis. Each output node is the AND (`all`) or the
 * OR (`any`) of the input nodes from `from` to `to` (offsets) on its row or
 * column. The window is clipped at the grid edge (`OpenMask` pads first).
 */
function FilterAxis(
  input: Uint8Array,
  cols: number,
  rows: number,
  axis: 'x' | 'y',
  from: number,
  to: number,
  mode: 'all' | 'any',
): Uint8Array {
  const output = new Uint8Array(input.length);
  const length = axis === 'x' ? cols : rows;
  const lines = axis === 'x' ? rows : cols;
  const step = axis === 'x' ? 1 : cols;
  const lineStep = axis === 'x' ? cols : 1;
  const wanted = mode === 'all' ? 0 : 1;

  for (let line = 0; line < lines; line++) {
    const start = line * lineStep;

    for (let position = 0; position < length; position++) {
      const first = Math.max(0, position + from);
      const last = Math.min(length - 1, position + to);
      let result = 1 - wanted;

      // `all` stops at the first 0, `any` at the first 1
      for (let other = first; other <= last; other++) {
        if (input[start + other * step] === wanted) {
          result = wanted;
          break;
        }
      }

      output[start + position * step] = result;
    }
  }

  return output;
}

/**
 * Opening (erode, then dilate) of a 0/1 mask with a `size` x `size` square:
 * the union of every square that fits inside the mask. The mask is padded by
 * `size` nodes that repeat the edge nodes, so the world goes on past the grid
 * edge the same way (both edges behave alike).
 */
export function OpenMask(
  mask: Uint8Array,
  cols: number,
  rows: number,
  size: number,
): Uint8Array {
  const pad = size;
  const paddedCols = cols + 2 * pad;
  const paddedRows = rows + 2 * pad;
  const padded = new Uint8Array(paddedCols * paddedRows);

  for (let row = 0; row < paddedRows; row++) {
    const sourceRow = Math.min(Math.max(row - pad, 0), rows - 1);

    for (let col = 0; col < paddedCols; col++) {
      const sourceCol = Math.min(Math.max(col - pad, 0), cols - 1);

      padded[row * paddedCols + col] = mask[sourceRow * cols + sourceCol];
    }
  }

  // Square windows: erode over [-before, after], dilate over [-after, before]
  const before = Math.floor((size - 1) / 2);
  const after = size - 1 - before;
  const Filter = (
    input: Uint8Array,
    axis: 'x' | 'y',
    from: number,
    to: number,
    mode: 'all' | 'any',
  ) => FilterAxis(input, paddedCols, paddedRows, axis, from, to, mode);
  const eroded = Filter(
    Filter(padded, 'x', -before, after, 'all'),
    'y',
    -before,
    after,
    'all',
  );
  const opened = Filter(
    Filter(eroded, 'x', -after, before, 'any'),
    'y',
    -after,
    before,
    'any',
  );
  const result = new Uint8Array(cols * rows);

  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      result[row * cols + col] = opened[(row + pad) * paddedCols + col + pad];
    }
  }

  return result;
}

/**
 * Indexes of the 4-connected neighbors of a node.
 */
function Neighbors(index: number, cols: number, rows: number): number[] {
  const col = index % cols;
  const row = (index - col) / cols;
  const result: number[] = [];

  if (col > 0) {
    result.push(index - 1);
  }

  if (col < cols - 1) {
    result.push(index + 1);
  }

  if (row > 0) {
    result.push(index - cols);
  }

  if (row < rows - 1) {
    result.push(index + cols);
  }

  return result;
}

/**
 * Mark 4-connected patches (same label) smaller than `minNodes` as
 * unassigned. Unassigned nodes are skipped.
 */
function DropSmallPatches(grid: LabelGrid, minNodes: number): void {
  const { labels, cols, rows } = grid;
  const seen = new Uint8Array(labels.length);

  for (let start = 0; start < labels.length; start++) {
    const label = labels[start];

    if (seen[start] || label === unassignedLabel) {
      continue;
    }

    // Flood fill one patch
    const patch = [start];

    seen[start] = 1;

    for (let cursor = 0; cursor < patch.length; cursor++) {
      for (const next of Neighbors(patch[cursor], cols, rows)) {
        if (!seen[next] && labels[next] === label) {
          seen[next] = 1;
          patch.push(next);
        }
      }
    }

    if (patch.length < minNodes) {
      for (const index of patch) {
        labels[index] = unassignedLabel;
      }
    }
  }
}

/**
 * Give every unassigned node the label of the nearest assigned node
 * (multi-source BFS, one ring at a time). When labels meet at the same
 * distance, the higher priority wins. With nothing assigned, all nodes get
 * the body label.
 */
function Refill(grid: LabelGrid, priorities: number[]): void {
  const { labels, cols, rows } = grid;
  const queued = new Uint8Array(labels.length);
  let frontier: number[] = [];
  let anyAssigned = false;

  for (let index = 0; index < labels.length; index++) {
    if (labels[index] !== unassignedLabel) {
      anyAssigned = true;
      continue;
    }

    const touches = Neighbors(index, cols, rows).some(
      (next) => labels[next] !== unassignedLabel,
    );

    if (touches) {
      queued[index] = 1;
      frontier.push(index);
    }
  }

  if (!anyAssigned) {
    labels.fill(bodyLabel);

    return;
  }

  while (frontier.length > 0) {
    // Choose from labels set before this ring, so the order inside a ring does not matter
    const chosen = frontier.map((index) => {
      let best = unassignedLabel;

      for (const next of Neighbors(index, cols, rows)) {
        const label = labels[next];

        if (
          label !== unassignedLabel &&
          (best === unassignedLabel || priorities[label] > priorities[best])
        ) {
          best = label;
        }
      }

      return best;
    });

    frontier.forEach((index, position) => {
      labels[index] = chosen[position];
    });

    const next: number[] = [];

    for (const index of frontier) {
      for (const neighbor of Neighbors(index, cols, rows)) {
        if (!queued[neighbor] && labels[neighbor] === unassignedLabel) {
          queued[neighbor] = 1;
          next.push(neighbor);
        }
      }
    }

    frontier = next;
  }
}

/**
 * Clean the color labels so every patch can print. Returns new labels.
 * 1. Opening of each label with an `openingSize` square: strips narrower
 *    than that many nodes are removed.
 * 2. 4-connected patches smaller than `minNodes` are removed.
 * 3. Removed nodes take the label of the nearest kept node, the higher
 *    priority on ties (`priorities[label]`).
 */
export function CleanLabels(
  grid: LabelGrid,
  priorities: number[],
  openingSize: number,
  minNodes: number,
): Uint8Array {
  const { cols, rows } = grid;
  const labels = new Uint8Array(grid.labels.length).fill(unassignedLabel);
  const present = [...new Set(grid.labels)];

  for (const label of present) {
    const mask = grid.labels.map((value) => (value === label ? 1 : 0));
    const opened = OpenMask(mask, cols, rows, openingSize);

    for (let index = 0; index < opened.length; index++) {
      if (opened[index]) {
        labels[index] = label;
      }
    }
  }

  const cleaned = { labels, cols, rows };

  DropSmallPatches(cleaned, minNodes);
  Refill(cleaned, priorities);

  return labels;
}
