import { BuildFrameOutlineMm, type PlanePoint } from '@app/common';
import type { ManifoldToplevel } from 'manifold-3d';
import { LoadManifold } from '../manifold/manifold.service.js';
import { BuildRoadFootprint, CapsulePoints } from './road-footprint.js';

/**
 * Signed area of a polygon (positive when counter-clockwise).
 */
function PolygonArea(polygon: PlanePoint[]): number {
  let twice = 0;

  for (let index = 0; index < polygon.length; index++) {
    const [ax, ay] = polygon[index];
    const [bx, by] = polygon[(index + 1) % polygon.length];

    twice += ax * by - bx * ay;
  }

  return twice / 2;
}

describe('CapsulePoints', () => {
  it('is a counter-clockwise stroke with round ends', () => {
    const capsule = CapsulePoints([0, 0], [10, 0], 0.5, 16);
    const ys = capsule.map((point) => point[1]);

    expect(PolygonArea(capsule)).toBeGreaterThan(10 * 1 + Math.PI * 0.25 * 0.95);
    expect(PolygonArea(capsule)).toBeLessThan(10 * 1 + Math.PI * 0.25);
    expect(Math.max(...ys)).toBeCloseTo(0.5, 9);
  });
});

describe('BuildRoadFootprint', () => {
  let wasm: ManifoldToplevel;
  const square = BuildFrameOutlineMm('square', 100);

  beforeAll(async () => {
    wasm = await LoadManifold();
  });

  it('strokes each road at its class width and clips flush to the outline', () => {
    const footprint = BuildRoadFootprint(
      wasm,
      [
        {
          roadClass: 'motorway',
          points: [
            [-60, 0],
            [60, 0],
          ],
        },
        {
          roadClass: 'tertiary',
          points: [
            [0, 20],
            [0, 40],
          ],
        },
      ],
      square,
    );

    try {
      const bounds = footprint?.bounds();

      expect(footprint?.numContour()).toBe(2);
      expect(footprint?.area()).toBeCloseTo(100 * 1.2 + 20 * 0.8 + Math.PI * 0.16, 0);
      expect(bounds?.min[0]).toBeCloseTo(-50, 6);
      expect(bounds?.max[0]).toBeCloseTo(50, 6);
    } finally {
      footprint?.delete();
    }
  });

  it('joins the two halves of a dual carriageway closer than 0.8 mm', () => {
    const Half = (y: number) => ({
      roadClass: 'primary' as const,
      points: [
        [-20, y],
        [20, y],
      ] as PlanePoint[],
    });
    const footprint = BuildRoadFootprint(wasm, [Half(0), Half(1.6)], square);

    try {
      expect(footprint?.numContour()).toBe(1);
    } finally {
      footprint?.delete();
    }
  });

  it('returns null with no road inside', () => {
    expect(BuildRoadFootprint(wasm, [], square)).toBeNull();
    expect(
      BuildRoadFootprint(
        wasm,
        [
          {
            roadClass: 'primary',
            points: [
              [80, 80],
              [90, 80],
            ],
          },
        ],
        square,
      ),
    ).toBeNull();
  });
});
