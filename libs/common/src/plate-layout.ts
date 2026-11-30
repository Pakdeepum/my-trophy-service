import {
  baseGeometry,
  plateCharacters,
  plateFont,
  plateGeometry,
  plateLineHeightMm,
  type FrameShape,
  type FrameSizeMm,
} from '@app/contracts';
import {
  BuildFrameOutlineMm,
  FrameHeightRatio,
  type PlanePoint,
} from './frame-outline.js';

// Samples along a ring line (closed curve)
const ringSamples = 4096;

// Two y values closer than this are the same edge height (mm)
const edgeEpsilonMm = 1e-6;

/**
 * Top curve of one nameplate text line: samples along it, the outward unit
 * normal at each sample, and the arc length at each sample. A closed path
 * (ring) also counts the segment from the last sample back to the first.
 * The text is centered at `centerMm` along the path.
 */
export interface PlatePath {
  points: PlanePoint[];
  normals: PlanePoint[];
  lengths: number[];
  lengthMm: number;
  closed: boolean;
  centerMm: number;
}

/**
 * True for the shapes whose plate is a full ring (circle and ellipse); the
 * polygons get a plate on their bottom (south) edge only.
 */
export function IsRingPlate(shape: FrameShape): boolean {
  return shape === 'circle' || shape === 'ellipse';
}

/**
 * Offsets of the plate band from the cut outline (mm, outward): the inner
 * edge sits on the chamfer edge of the rim plus the inset, the outer edge on
 * the rim edge minus the inset.
 */
export function PlateBandOffsetsMm(sizeMm: FrameSizeMm): {
  innerMm: number;
  outerMm: number;
} {
  return {
    innerMm:
      baseGeometry.pocketClearanceMm +
      baseGeometry.chamferMm +
      plateGeometry.insetMm,
    outerMm:
      baseGeometry.pocketClearanceMm +
      baseGeometry.rimWidthMm[sizeMm] -
      plateGeometry.insetMm,
  };
}

/**
 * Offset of the top of the ink of text line `lineIndex` from the cut
 * outline (mm): line 0 is the inner one, next to the terrain.
 */
export function PlateLineTopOffsetMm(lineIndex: number): number {
  return (
    baseGeometry.pocketClearanceMm +
    baseGeometry.chamferMm +
    plateGeometry.insetMm +
    plateGeometry.marginMm +
    lineIndex * (plateLineHeightMm + plateFont.lineGapMm)
  );
}

/**
 * Index of the bottom (south) edge of a polygon outline: the edge whose two
 * ends both sit at the lowest y. Throws when that edge is not horizontal.
 */
function BottomEdgeIndex(outline: PlanePoint[]): number {
  const minY = Math.min(...outline.map((point) => point[1]));
  const index = outline.findIndex(
    (point, i) =>
      Math.abs(point[1] - minY) < edgeEpsilonMm &&
      Math.abs(outline[(i + 1) % outline.length][1] - minY) < edgeEpsilonMm,
  );

  if (index < 0) {
    throw new Error('The outline has no horizontal bottom edge');
  }

  return index;
}

/**
 * Outward unit normal of the edge from `a` to `b` of a counter-clockwise
 * outline.
 */
function EdgeNormal(a: PlanePoint, b: PlanePoint): PlanePoint {
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);

  return [(b[1] - a[1]) / length, -(b[0] - a[0]) / length];
}

/**
 * Vertex `index` of a convex counter-clockwise outline moved outward by
 * `offsetMm` with a miter join (on the vertex bisector), the same corner the
 * base tray's rim has.
 */
function MiterVertex(
  outline: PlanePoint[],
  index: number,
  offsetMm: number,
): PlanePoint {
  const count = outline.length;
  const previous = outline[(index - 1 + count) % count];
  const vertex = outline[index];
  const next = outline[(index + 1) % count];
  const before = EdgeNormal(previous, vertex);
  const after = EdgeNormal(vertex, next);
  const scale = offsetMm / (1 + before[0] * after[0] + before[1] * after[1]);

  return [
    vertex[0] + (before[0] + after[0]) * scale,
    vertex[1] + (before[1] + after[1]) * scale,
  ];
}

/**
 * Half the interior angle (radians) at vertex `index` of a convex
 * counter-clockwise outline.
 */
function HalfInteriorAngle(outline: PlanePoint[], index: number): number {
  const count = outline.length;
  const vertex = outline[index];
  const previous = outline[(index - 1 + count) % count];
  const next = outline[(index + 1) % count];
  const toPrevious = Math.atan2(
    previous[1] - vertex[1],
    previous[0] - vertex[0],
  );
  const toNext = Math.atan2(next[1] - vertex[1], next[0] - vertex[0]);
  let angle = Math.abs(toPrevious - toNext);

  if (angle > Math.PI) {
    angle = 2 * Math.PI - angle;
  }

  return angle / 2;
}

/**
 * Ends (west, then east) of the bottom edge of a polygon outline moved
 * outward by `offsetMm` with miter corners: the plate's ends lie on the
 * corner bisectors, like the rim's corners.
 */
export function BottomEdgeAtOffsetMm(
  shape: FrameShape,
  sizeMm: FrameSizeMm,
  offsetMm: number,
): [PlanePoint, PlanePoint] {
  const outline = BuildFrameOutlineMm(shape, sizeMm);
  const index = BottomEdgeIndex(outline);

  // Counter-clockwise, so the bottom edge runs west to east
  return [
    MiterVertex(outline, index, offsetMm),
    MiterVertex(outline, (index + 1) % outline.length, offsetMm),
  ];
}

/**
 * Air (mm) the ink keeps along a polygon line from each end of the plate:
 * the margin measured square to the corner bisector, so a bisector at a
 * sharper angle to the edge needs more length.
 */
function EndMarginsMm(
  shape: FrameShape,
  sizeMm: FrameSizeMm,
): [number, number] {
  const outline = BuildFrameOutlineMm(shape, sizeMm);
  const index = BottomEdgeIndex(outline);

  return [index, (index + 1) % outline.length].map(
    (vertex) =>
      plateGeometry.marginMm / Math.sin(HalfInteriorAngle(outline, vertex)),
  ) as [number, number];
}

/**
 * Top curve of a ring line: the circle or ellipse outline moved outward by
 * `offsetMm` (a parallel curve: the same normals), sampled counter-clockwise
 * from the bottom (6 o'clock), so text read from outside runs west to east
 * at the bottom. Centered at the start.
 */
function BuildRingPath(
  shape: FrameShape,
  sizeMm: FrameSizeMm,
  offsetMm: number,
): PlatePath {
  const radiusX = sizeMm / 2;
  const radiusY = radiusX * FrameHeightRatio(shape);
  const points: PlanePoint[] = [];
  const normals: PlanePoint[] = [];
  const lengths: number[] = [];

  for (let index = 0; index < ringSamples; index++) {
    const angle = -Math.PI / 2 + (2 * Math.PI * index) / ringSamples;
    const normalX = radiusY * Math.cos(angle);
    const normalY = radiusX * Math.sin(angle);
    const normalLength = Math.hypot(normalX, normalY);
    const normal: PlanePoint = [normalX / normalLength, normalY / normalLength];

    points.push([
      radiusX * Math.cos(angle) + normal[0] * offsetMm,
      radiusY * Math.sin(angle) + normal[1] * offsetMm,
    ]);
    normals.push(normal);
  }

  let total = 0;

  for (let index = 0; index < ringSamples; index++) {
    lengths.push(total);
    const next = points[(index + 1) % ringSamples];

    total += Math.hypot(next[0] - points[index][0], next[1] - points[index][1]);
  }

  return {
    points,
    normals,
    lengths,
    lengthMm: total,
    closed: true,
    centerMm: 0,
  };
}

/**
 * Top curve of nameplate text line `lineIndex`: for the polygons the bottom
 * edge at the line's top offset (west to east, normal pointing south), for
 * circle and ellipse the whole ring. Glyph tops point inward, toward the
 * terrain.
 */
export function BuildPlateLinePath(
  shape: FrameShape,
  sizeMm: FrameSizeMm,
  lineIndex: number,
): PlatePath {
  const offsetMm = PlateLineTopOffsetMm(lineIndex);

  if (IsRingPlate(shape)) {
    return BuildRingPath(shape, sizeMm, offsetMm);
  }

  const [west, east] = BottomEdgeAtOffsetMm(shape, sizeMm, offsetMm);
  const lengthMm = Math.hypot(east[0] - west[0], east[1] - west[1]);

  return {
    points: [west, east],
    normals: [
      [0, -1],
      [0, -1],
    ],
    lengths: [0, lengthMm],
    lengthMm,
    closed: false,
    centerMm: lengthMm / 2,
  };
}

/**
 * Point and outward normal at arc length `distanceMm` along a path. A closed
 * path wraps around; an open one extends its end segments.
 */
export function PlatePathAt(
  path: PlatePath,
  distanceMm: number,
): { point: PlanePoint; normal: PlanePoint } {
  const count = path.points.length;
  let distance = distanceMm;

  if (path.closed) {
    distance = ((distance % path.lengthMm) + path.lengthMm) % path.lengthMm;
  }

  // Last sample at or before the distance (binary search)
  let low = 0;
  let high = count - 1;

  while (low < high) {
    const middle = Math.ceil((low + high) / 2);

    if (path.lengths[middle] <= distance) {
      low = middle;
    } else {
      high = middle - 1;
    }
  }

  const from = path.closed ? low : Math.min(low, count - 2);
  const to = (from + 1) % count;
  const segmentEnd = to === 0 ? path.lengthMm : path.lengths[to];
  const segment = segmentEnd - path.lengths[from];
  const t = segment > 0 ? (distance - path.lengths[from]) / segment : 0;
  const normalX =
    path.normals[from][0] + (path.normals[to][0] - path.normals[from][0]) * t;
  const normalY =
    path.normals[from][1] + (path.normals[to][1] - path.normals[from][1]) * t;
  const normalLength = Math.hypot(normalX, normalY);

  return {
    point: [
      path.points[from][0] + (path.points[to][0] - path.points[from][0]) * t,
      path.points[from][1] + (path.points[to][1] - path.points[from][1]) * t,
    ],
    normal: [normalX / normalLength, normalY / normalLength],
  };
}

/**
 * Most characters each nameplate line of a shape and size can hold (one
 * entry per line: 1 line at 100 mm, 2 at 150 and 200 mm).
 * - Polygons: the bottom edge at the line's top (the shorter side of the
 *   trapezoid), less the margin at both ends, in whole monospace cells.
 * - Rings: the line's top curve in whole cells, less one empty cell where
 *   the two ends of the text meet.
 */
export function PlateLineLimits(
  shape: FrameShape,
  sizeMm: FrameSizeMm,
): number[] {
  const advance = plateFont.advanceMm;

  return Array.from({ length: plateGeometry.maxLines[sizeMm] }, (_, line) => {
    const path = BuildPlateLinePath(shape, sizeMm, line);

    if (path.closed) {
      return Math.floor(path.lengthMm / advance + 1e-9) - 1;
    }

    const [westMargin, eastMargin] = EndMarginsMm(shape, sizeMm);

    return Math.floor(
      (path.lengthMm - westMargin - eastMargin) / advance + 1e-9,
    );
  });
}

/**
 * Why nameplate text does not fit a shape and size:
 * - `tooManyLines`: more lines than the size takes (`limit` lines).
 * - `badCharacter`: `line` (1-based) holds `character`, which the plate
 *   font cannot print.
 * - `tooLong`: `line` has `length` characters, over its `limit`.
 */
export type PlateTextProblem =
  | { reason: 'tooManyLines'; lines: number; limit: number }
  | { reason: 'badCharacter'; line: number; character: string }
  | { reason: 'tooLong'; line: number; length: number; limit: number };

/**
 * Error message for a nameplate text problem (English, for logs and API
 * bodies; the UI shows its own wording by `reason`).
 */
export function DescribePlateTextProblem(problem: PlateTextProblem): string {
  switch (problem.reason) {
    case 'tooManyLines':
      return `The plate takes at most ${problem.limit} lines, got ${problem.lines}`;
    case 'badCharacter':
      return `Plate line ${problem.line} has a character the plate cannot print: "${problem.character}"`;
    case 'tooLong':
      return `Plate line ${problem.line} has ${problem.length} characters, the limit is ${problem.limit}`;
  }
}

/**
 * Drop empty lines at the end, so a blank second line does not count as a
 * line (the editor always sends one entry per input).
 */
export function NormalizePlateLines(lines: readonly string[]): string[] {
  const kept = [...lines];

  while (kept.length > 0 && kept[kept.length - 1] === '') {
    kept.pop();
  }

  return kept;
}

/**
 * The first reason nameplate text does not fit a shape and size, or null
 * when it fits. Characters are counted as code points. No text at all fits
 * (it means no plate).
 */
export function FindPlateTextProblem(
  shape: FrameShape,
  sizeMm: FrameSizeMm,
  lines: readonly string[],
): PlateTextProblem | null {
  const limits = PlateLineLimits(shape, sizeMm);
  const kept = NormalizePlateLines(lines);

  if (kept.length > limits.length) {
    return { reason: 'tooManyLines', lines: kept.length, limit: limits.length };
  }

  for (const [index, line] of kept.entries()) {
    const characters = Array.from(line);
    const unknown = characters.find(
      (character) => !plateCharacters.includes(character),
    );

    if (unknown !== undefined) {
      return { reason: 'badCharacter', line: index + 1, character: unknown };
    }

    if (characters.length > limits[index]) {
      return {
        reason: 'tooLong',
        line: index + 1,
        length: characters.length,
        limit: limits[index],
      };
    }
  }

  return null;
}
