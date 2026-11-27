import type { PlanePoint } from '@app/common';
import { landCoverGeometry } from '@app/contracts';
import type { CrossSection, ManifoldToplevel } from 'manifold-3d';
import { DecomposeSection } from '../manifold/decompose.js';
import { WasmScope } from '../manifold/wasm-scope.js';
import { bodyLabel } from './color-labels.js';

/**
 * Where the label grid sits on the model: node (col, row) is at
 * ((originX + col * cellMeters) * scaleMmPerMeter, same for y) mm.
 */
export interface LabelLayout {
  cols: number;
  rows: number;
  originX: number;
  originY: number;
  cellMeters: number;
  scaleMmPerMeter: number;
}

/**
 * Corner order of a cell, counter-clockwise: south-west, south-east,
 * north-east, north-west. Edge i runs from corner i to corner i + 1.
 */
const cornerCount = 4;

/**
 * Split one cell between the labels of its corners (multi-label marching
 * squares). Each edge whose corners differ is split at its midpoint, so
 * neighbor cells always agree on the shared edge.
 * - 2 labels: each label gets the corners it holds, cut at the edge
 *   midpoints (a 45 degree cut, or a straight cut through the middle). On a
 *   saddle (diagonal corners alike) the higher priority label connects
 *   through the cell and the other gets two corner triangles.
 * - 3 or 4 labels: each corner gets its quarter of the cell.
 * Calls `emit` with counter-clockwise polygons; body pieces are skipped.
 */
function SplitCell(
  corners: number[],
  cornerPoints: PlanePoint[],
  priorities: number[],
  emit: (label: number, polygon: PlanePoint[]) => void,
): void {
  const midpoints = cornerPoints.map((point, index): PlanePoint => {
    const next = cornerPoints[(index + 1) % cornerCount];

    return [(point[0] + next[0]) / 2, (point[1] + next[1]) / 2];
  });
  const distinct = [...new Set(corners)];

  // 3 or 4 labels: quarters (corner, next midpoint, center, previous midpoint)
  if (distinct.length > 2) {
    const center: PlanePoint = [
      (cornerPoints[0][0] + cornerPoints[2][0]) / 2,
      (cornerPoints[0][1] + cornerPoints[2][1]) / 2,
    ];

    corners.forEach((label, index) => {
      if (label !== bodyLabel) {
        emit(label, [
          cornerPoints[index],
          midpoints[index],
          center,
          midpoints[(index + cornerCount - 1) % cornerCount],
        ]);
      }
    });

    return;
  }

  const saddle = corners[0] === corners[2] && corners[1] === corners[3];
  const winner =
    priorities[corners[0]] > priorities[corners[1]] ? corners[0] : corners[1];

  for (const label of distinct) {
    if (label === bodyLabel) {
      continue;
    }

    // Saddle loser: one triangle per corner it holds
    if (saddle && label !== winner) {
      corners.forEach((cornerLabel, index) => {
        if (cornerLabel === label) {
          emit(label, [
            cornerPoints[index],
            midpoints[index],
            midpoints[(index + cornerCount - 1) % cornerCount],
          ]);
        }
      });
      continue;
    }

    // Walk the corners: keep the label's corners, add the midpoint of every
    // edge where the label starts or stops
    const polygon: PlanePoint[] = [];

    for (let index = 0; index < cornerCount; index++) {
      const inside = corners[index] === label;
      const nextInside = corners[(index + 1) % cornerCount] === label;

      if (inside) {
        polygon.push(cornerPoints[index]);
      }

      if (inside !== nextInside) {
        polygon.push(midpoints[index]);
      }
    }

    emit(label, polygon);
  }
}

/**
 * Polygons (mm, counter-clockwise) of every non-body label, by label. Each
 * cell between four nodes is split with `SplitCell`; runs of whole cells in
 * a row become one rectangle. The grid is padded by one node on every side
 * (edge labels repeated), so the regions reach one cell past the grid. The
 * polygons of a label touch but do not overlap; union them with the
 * Positive fill rule.
 */
export function BuildLabelPolygons(
  labels: Uint8Array,
  layout: LabelLayout,
  priorities: number[],
): Map<number, PlanePoint[][]> {
  const { cols, rows, originX, originY, cellMeters, scaleMmPerMeter } = layout;
  const polygonsByLabel = new Map<number, PlanePoint[][]>();

  /**
   * Label of a padded node (padded col 0 and cols + 1 repeat the edge).
   */
  const LabelAt = (paddedCol: number, paddedRow: number): number => {
    const col = Math.min(Math.max(paddedCol - 1, 0), cols - 1);
    const row = Math.min(Math.max(paddedRow - 1, 0), rows - 1);

    return labels[row * cols + col];
  };
  const X = (paddedCol: number) =>
    (originX + (paddedCol - 1) * cellMeters) * scaleMmPerMeter;
  const Y = (paddedRow: number) =>
    (originY + (paddedRow - 1) * cellMeters) * scaleMmPerMeter;
  const Emit = (label: number, polygon: PlanePoint[]) => {
    const list = polygonsByLabel.get(label);

    if (list) {
      list.push(polygon);
    } else {
      polygonsByLabel.set(label, [polygon]);
    }
  };

  // Padded grid: cols + 2 by rows + 2 nodes, so cols + 1 by rows + 1 cells
  for (let row = 0; row <= rows; row++) {
    const y0 = Y(row);
    const y1 = Y(row + 1);
    let runLabel = -1;
    let runStart = 0;

    /**
     * Close the current run of whole cells at `endCol` (one rectangle).
     */
    const CloseRun = (endCol: number) => {
      if (runLabel >= 0 && runLabel !== bodyLabel) {
        const x0 = X(runStart);
        const x1 = X(endCol);

        Emit(runLabel, [
          [x0, y0],
          [x1, y0],
          [x1, y1],
          [x0, y1],
        ]);
      }

      runLabel = -1;
    };

    for (let col = 0; col <= cols; col++) {
      const corners = [
        LabelAt(col, row),
        LabelAt(col + 1, row),
        LabelAt(col + 1, row + 1),
        LabelAt(col, row + 1),
      ];
      const whole = corners.every((label) => label === corners[0]);

      if (whole && corners[0] === runLabel) {
        continue;
      }

      CloseRun(col);

      if (whole) {
        runLabel = corners[0];
        runStart = col;
        continue;
      }

      SplitCell(
        corners,
        [
          [X(col), y0],
          [X(col + 1), y0],
          [X(col + 1), y1],
          [X(col), y1],
        ],
        priorities,
        Emit,
      );
    }

    CloseRun(cols + 1);
  }

  return polygonsByLabel;
}

/**
 * 2D region of one label, ready for a cap. Returns a live CrossSection the
 * caller must delete, or null when nothing is left.
 * 1. Union of the label's polygons (Positive fill rule).
 * 2. Clip to the outline.
 * 3. Opening (shrink, then grow, by half of `minWidthMm`): removes strips the
 *    clip leaves along the frame edge.
 * 4. Simplify, then drop pieces smaller than `minPatchMm2`.
 */
export function BuildRegionSection(
  wasm: ManifoldToplevel,
  polygons: PlanePoint[][],
  outlineMm: PlanePoint[],
): CrossSection | null {
  const scope = new WasmScope();
  const radius = landCoverGeometry.minWidthMm / 2;

  try {
    const union = scope.Track(
      wasm.CrossSection.ofPolygons(polygons, 'Positive'),
    );
    const outline = scope.Track(wasm.CrossSection.ofPolygons([outlineMm]));
    const clipped = scope.Track(union.intersect(outline));
    const shrunk = scope.Track(clipped.offset(-radius, 'Miter', 2));
    const opened = scope.Track(shrunk.offset(radius, 'Miter', 2));
    const simplified = scope.Track(
      opened.simplify(landCoverGeometry.regionSimplifyMm),
    );
    const pieces = DecomposeSection(wasm, simplified).map((piece) =>
      scope.Track(piece),
    );
    const kept = pieces.filter(
      (piece) => piece.area() >= landCoverGeometry.minPatchMm2,
    );

    if (kept.length === 0) {
      return null;
    }

    return scope.Release(scope.Track(wasm.CrossSection.compose(kept)));
  } finally {
    scope.Dispose();
  }
}
