import { frameShapes, type Bbox, type FrameShape } from '@app/contracts';
import {
  BuildFrameOutlineFeature,
  BuildFrameOutlineMm,
  BuildOutlineHalfPlanes,
  BuildUnitFrameOutline,
  FitFrameArea,
  FrameExtentMeters,
  FrameHeightRatio,
  IsInsideOutline,
  type PlanePoint,
} from './frame-outline.js';
import { BboxCenter, ToLocalMeters } from './geo.js';

const expectedVertices: Record<FrameShape, number> = {
  square: 4,
  pentagon: 5,
  hexagon: 6,
  circle: 128,
  ellipse: 128,
};
const expectedRatio: Record<FrameShape, number> = {
  square: 1,
  pentagon: 0.951057,
  hexagon: 0.866025,
  circle: 1,
  ellipse: 0.75,
};

/**
 * Twice the signed area (positive = counter-clockwise).
 */
function SignedArea2(points: PlanePoint[]): number {
  return points.reduce((sum, point, index) => {
    const next = points[(index + 1) % points.length];

    return sum + point[0] * next[1] - next[0] * point[1];
  }, 0);
}

/**
 * True when every turn is a left turn (convex, counter-clockwise).
 */
function IsConvex(points: PlanePoint[]): boolean {
  return points.every((point, index) => {
    const next = points[(index + 1) % points.length];
    const after = points[(index + 2) % points.length];
    const cross =
      (next[0] - point[0]) * (after[1] - next[1]) -
      (next[1] - point[1]) * (after[0] - next[0]);

    return cross > 0;
  });
}

describe('BuildUnitFrameOutline', () => {
  it.each(frameShapes)(
    '%s: vertex count, CCW, convex, width 1, centered',
    (shape) => {
      const outline = BuildUnitFrameOutline(shape);
      const xs = outline.map((point) => point[0]);
      const ys = outline.map((point) => point[1]);

      expect(outline).toHaveLength(expectedVertices[shape]);
      expect(SignedArea2(outline)).toBeGreaterThan(0);
      expect(IsConvex(outline)).toBe(true);
      expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(1, 9);
      expect(Math.max(...xs) + Math.min(...xs)).toBeCloseTo(0, 9);
      expect(Math.max(...ys) + Math.min(...ys)).toBeCloseTo(0, 9);
      expect(FrameHeightRatio(shape)).toBeCloseTo(expectedRatio[shape], 5);
    },
  );

  it('points the pentagon north and flattens the hexagon top', () => {
    const pentagon = BuildUnitFrameOutline('pentagon');
    const pentagonTop = pentagon.reduce((top, point) =>
      point[1] > top[1] ? point : top,
    );
    const hexagon = BuildUnitFrameOutline('hexagon');
    const hexagonTopY = Math.max(...hexagon.map((point) => point[1]));

    expect(pentagonTop[0]).toBeCloseTo(0, 9);
    expect(
      hexagon.filter((point) => Math.abs(point[1] - hexagonTopY) < 1e-9),
    ).toHaveLength(2);
  });

  it('scales to mm', () => {
    const outline = BuildFrameOutlineMm('ellipse', 100);
    const ys = outline.map((point) => point[1]);

    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(75, 6);
    expect(FrameExtentMeters('hexagon', 1000).heightMeters).toBeCloseTo(
      866.025,
      2,
    );
  });
});

describe('FitFrameArea', () => {
  const bboxes: Array<[string, Bbox]> = [
    ['square box', [98.98, 18.78, 98.99, 18.7895]],
    ['wide box', [98.9, 18.78, 99.0, 18.79]],
    ['tall box', [98.98, 18.7, 98.99, 18.8]],
    ['north-south line', [98.98, 18.7, 98.98, 18.8]],
  ];

  it.each(frameShapes)(
    '%s keeps every padded corner inside the outline',
    (shape) => {
      for (const [, bbox] of bboxes) {
        for (const paddingPct of [0, 10, 100]) {
          const area = FitFrameArea({ bbox, shape, paddingPct });
          const [halfX, halfY] = ToLocalMeters(
            [[bbox[2], bbox[3]]],
            BboxCenter(bbox),
          )[0];
          const margin = (Math.max(halfX, halfY) * paddingPct) / 100;
          const planes = BuildOutlineHalfPlanes(BuildUnitFrameOutline(shape));

          for (const signX of [-1, 1]) {
            for (const signY of [-1, 1]) {
              const x = (signX * (halfX + margin)) / area.sizeMeters;
              const y = (signY * (halfY + margin)) / area.sizeMeters;

              expect(IsInsideOutline(planes, x, y, 1e-9)).toBe(true);
            }
          }
        }
      }
    },
  );

  it('matches the closed forms for a square route box', () => {
    const bbox: Bbox = [98.98, 18.78, 98.99, 18.7895];
    const [halfX, halfY] = ToLocalMeters(
      [[bbox[2], bbox[3]]],
      BboxCenter(bbox),
    )[0];
    const margin = Math.max(halfX, halfY) * 0.1;
    const w = 2 * (halfX + margin);
    const h = 2 * (halfY + margin);
    const size = (shape: FrameShape) =>
      FitFrameArea({ bbox, shape, paddingPct: 10 }).sizeMeters;

    // Polygons sit inside the true curve, so they may need up to 0.1 % more size
    const ExpectNear = (actual: number, closedForm: number) => {
      expect(actual).toBeGreaterThanOrEqual(closedForm - 1e-6);
      expect(actual).toBeLessThanOrEqual(closedForm * 1.001 + 1);
    };

    ExpectNear(size('square'), Math.max(w, h));
    ExpectNear(size('circle'), Math.hypot(w, h));
    ExpectNear(size('ellipse'), Math.hypot(w, (4 * h) / 3));
  });
});

describe('BuildFrameOutlineFeature', () => {
  it.each(frameShapes)('%s ring matches the mm outline', (shape) => {
    const area = {
      centerLat: 18.79,
      centerLon: 98.98,
      sizeMeters: 1600,
      paddingPct: 10,
    };
    const feature = BuildFrameOutlineFeature({
      area,
      frame: { shape, sizeMm: 100 },
    });
    const ring = feature.geometry.coordinates[0];
    const local = ToLocalMeters(ring.slice(0, -1), [
      area.centerLon,
      area.centerLat,
    ]);
    const outlineMm = BuildFrameOutlineMm(shape, 100);
    const mmPerMeter = 100 / area.sizeMeters;

    expect(ring[0]).toEqual(ring[ring.length - 1]);
    expect(local).toHaveLength(outlineMm.length);
    local.forEach(([x, y], index) => {
      expect(x * mmPerMeter).toBeCloseTo(outlineMm[index][0], 2);
      expect(y * mmPerMeter).toBeCloseTo(outlineMm[index][1], 2);
    });
    expect(feature.properties.widthMeters).toBe(1600);
    expect(feature.bbox[0]).toBeLessThan(feature.bbox[2]);
  });
});
