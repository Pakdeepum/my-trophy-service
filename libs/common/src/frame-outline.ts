import type {
  Bbox,
  FrameOutlineFeature,
  FrameShape,
  LonLat,
  ProjectArea,
  ProjectFrame,
} from '@app/contracts';
import {
  BboxCenter,
  ComputeBbox,
  LocalMetersToLonLat,
  ToLocalMeters,
} from './geo.js';

/**
 * Point in a plane: [x east, y north].
 */
export type PlanePoint = [number, number];

/**
 * Edge line of a convex outline: points inside satisfy nx*x + ny*y <= offset.
 */
export interface HalfPlane {
  nx: number;
  ny: number;
  offset: number;
}

/**
 * Number of segments for circle and ellipse outlines (map and mesh use the same).
 * A multiple of 4, so vertices sit exactly on the axes.
 */
export const frameCurveSegments = 128;

const unitOutlineCache = new Map<FrameShape, PlanePoint[]>();
const coordinateDecimals = 7;

/**
 * Regular polygon vertices, counter-clockwise, starting at `startDegrees`.
 */
function RegularPolygon(
  count: number,
  radius: number,
  startDegrees: number,
): PlanePoint[] {
  return Array.from({ length: count }, (_, index) => {
    const angle = ((startDegrees + (360 / count) * index) * Math.PI) / 180;

    return [radius * Math.cos(angle), radius * Math.sin(angle)];
  });
}

/**
 * Ellipse vertices, counter-clockwise, starting on the +x axis.
 */
function EllipsePoints(radiusX: number, radiusY: number): PlanePoint[] {
  return Array.from({ length: frameCurveSegments }, (_, index) => {
    const angle = (2 * Math.PI * index) / frameCurveSegments;

    return [radiusX * Math.cos(angle), radiusY * Math.sin(angle)];
  });
}

/**
 * Build the unit outline of a shape before centering.
 * - square: 1 x 1
 * - pentagon: point-up, circumradius 1 / (2 cos 18°) so the width is 1
 * - hexagon: flat-top, circumradius 0.5
 * - circle: diameter 1, 128 segments
 * - ellipse: 4:3, wide east-west (1 x 0.75), 128 segments
 */
function BuildRawUnitOutline(shape: FrameShape): PlanePoint[] {
  switch (shape) {
    case 'square':
      return [
        [-0.5, -0.5],
        [0.5, -0.5],
        [0.5, 0.5],
        [-0.5, 0.5],
      ];
    case 'pentagon':
      return RegularPolygon(5, 1 / (2 * Math.cos(Math.PI / 10)), 90);
    case 'hexagon':
      return RegularPolygon(6, 0.5, 0);
    case 'circle':
      return EllipsePoints(0.5, 0.5);
    case 'ellipse':
      return EllipsePoints(0.5, 0.375);
  }
}

/**
 * Unit outline of a shape: width exactly 1 (east-west), bounding box centered
 * on (0, 0), y = north, counter-clockwise, ring not closed. Cached per shape.
 */
export function BuildUnitFrameOutline(shape: FrameShape): PlanePoint[] {
  const cached = unitOutlineCache.get(shape);

  if (cached) {
    return cached;
  }

  const raw = BuildRawUnitOutline(shape);
  const ys = raw.map((point) => point[1]);
  const shiftY = (Math.max(...ys) + Math.min(...ys)) / 2;
  const outline = raw.map(([x, y]): PlanePoint => [x, y - shiftY]);

  unitOutlineCache.set(shape, outline);

  return outline;
}

/**
 * Height / width of a shape's outline (1 for square and circle, 0.75 for the ellipse).
 */
export function FrameHeightRatio(shape: FrameShape): number {
  const ys = BuildUnitFrameOutline(shape).map((point) => point[1]);

  return Math.max(...ys) - Math.min(...ys);
}

/**
 * Outline in mm for the mesh (centered on 0, 0; widest dimension = sizeMm).
 */
export function BuildFrameOutlineMm(
  shape: FrameShape,
  sizeMm: number,
): PlanePoint[] {
  return BuildUnitFrameOutline(shape).map(([x, y]) => [x * sizeMm, y * sizeMm]);
}

/**
 * Ground size of the outline's bounding box. `sizeMeters` is the east-west width.
 */
export function FrameExtentMeters(
  shape: FrameShape,
  sizeMeters: number,
): { widthMeters: number; heightMeters: number } {
  return {
    widthMeters: sizeMeters,
    heightMeters: sizeMeters * FrameHeightRatio(shape),
  };
}

/**
 * Edge half-planes of a convex counter-clockwise outline (outward unit normals).
 */
export function BuildOutlineHalfPlanes(outline: PlanePoint[]): HalfPlane[] {
  return outline.map((start, index) => {
    const end = outline[(index + 1) % outline.length];
    const dx = end[0] - start[0];
    const dy = end[1] - start[1];
    const length = Math.hypot(dx, dy);
    const nx = dy / length;
    const ny = -dx / length;

    return { nx, ny, offset: nx * start[0] + ny * start[1] };
  });
}

/**
 * True when (x, y) is inside a convex outline, optionally grown by `margin`.
 */
export function IsInsideOutline(
  planes: HalfPlane[],
  x: number,
  y: number,
  margin = 0,
): boolean {
  return planes.every(
    (plane) => plane.nx * x + plane.ny * y <= plane.offset + margin,
  );
}

/**
 * Fit the area so the route bbox plus padding lies inside the cut outline.
 * Padding adds the same margin on every side: max(half width, half height) * paddingPct.
 * The width `sizeMeters` is the smallest scale that keeps all 4 padded corners
 * inside every edge of the unit outline (rounded up to whole meters).
 */
export function FitFrameArea(input: {
  bbox: Bbox;
  shape: FrameShape;
  paddingPct: number;
}): ProjectArea {
  const center = BboxCenter(input.bbox);
  const [halfX, halfY] = ToLocalMeters(
    [[input.bbox[2], input.bbox[3]]],
    center,
  )[0];
  const margin = (Math.max(halfX, halfY) * input.paddingPct) / 100;
  const paddedX = Math.abs(halfX) + margin;
  const paddedY = Math.abs(halfY) + margin;
  const planes = BuildOutlineHalfPlanes(BuildUnitFrameOutline(input.shape));
  const scale = Math.max(
    ...planes.map(
      (plane) =>
        (Math.abs(plane.nx) * paddedX + Math.abs(plane.ny) * paddedY) /
        plane.offset,
    ),
  );

  return {
    centerLat: center[1],
    centerLon: center[0],
    sizeMeters: Math.max(1, Math.ceil(scale)),
    paddingPct: input.paddingPct,
  };
}

/**
 * Round a coordinate to 7 decimals (about 1 cm).
 */
function RoundLonLat([lon, lat]: LonLat): LonLat {
  const factor = 10 ** coordinateDecimals;

  return [Math.round(lon * factor) / factor, Math.round(lat * factor) / factor];
}

/**
 * Frame outline as a GeoJSON Polygon Feature (closed counter-clockwise ring),
 * built from the same unit outline as the mesh.
 */
export function BuildFrameOutlineFeature(project: {
  area: ProjectArea;
  frame: ProjectFrame;
}): FrameOutlineFeature {
  const { area, frame } = project;
  const origin: LonLat = [area.centerLon, area.centerLat];
  const ring = BuildUnitFrameOutline(frame.shape).map(([x, y]) =>
    RoundLonLat(
      LocalMetersToLonLat([x * area.sizeMeters, y * area.sizeMeters], origin),
    ),
  );
  const extent = FrameExtentMeters(frame.shape, area.sizeMeters);

  ring.push(ring[0]);

  return {
    type: 'Feature',
    bbox: ComputeBbox(ring),
    geometry: { type: 'Polygon', coordinates: [ring] },
    properties: {
      shape: frame.shape,
      sizeMm: frame.sizeMm,
      widthMeters: extent.widthMeters,
      heightMeters: extent.heightMeters,
    },
  };
}
