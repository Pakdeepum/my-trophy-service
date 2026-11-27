import { BuildFrameOutlineMm, type PlanePoint } from '@app/common';
import type { ManifoldToplevel } from 'manifold-3d';
import { LoadManifold } from '../manifold/manifold.service.js';
import {
  BuildLabelPolygons,
  BuildRegionSection,
  type LabelLayout,
} from './region-polygons.js';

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

/**
 * Total area of a list of polygons; throws on a clockwise polygon.
 */
function TotalArea(polygons: PlanePoint[][] | undefined): number {
  return (polygons ?? []).reduce((sum, polygon) => {
    const area = PolygonArea(polygon);

    if (area <= 0) {
      throw new Error('clockwise polygon');
    }

    return sum + area;
  }, 0);
}

/**
 * Layout with 1 mm cells: node (col, row) at (col, row) mm.
 */
function Layout(cols: number, rows: number): LabelLayout {
  return {
    cols,
    rows,
    originX: 0,
    originY: 0,
    cellMeters: 1,
    scaleMmPerMeter: 1,
  };
}

const priorities = [-1, 5, 2, 4];

describe('BuildLabelPolygons', () => {
  it('cuts a lone corner at 45 degrees and pads one cell past the grid', () => {
    // 2 x 2 nodes, label 1 only at the south-west node
    const polygons = BuildLabelPolygons(
      Uint8Array.from([1, 0, 0, 0]),
      Layout(2, 2),
      priorities,
    );

    // Padded cells: one whole cell past the corner, two halves, one corner triangle
    expect(TotalArea(polygons.get(1))).toBeCloseTo(1 + 2 * 0.5 + 0.125, 9);
  });

  it('splits every cell between its labels with no gap or overlap', () => {
    // No body node, so the three labels must cover the padded grid exactly
    const labels = Uint8Array.from([
      1, 1, 3, 2, 2,
      1, 3, 3, 2, 1,
      2, 3, 3, 1, 1,
      2, 2, 1, 1, 3,
    ]);
    const polygons = BuildLabelPolygons(labels, Layout(5, 4), priorities);
    const total = [1, 2, 3].reduce(
      (sum, label) => sum + TotalArea(polygons.get(label)),
      0,
    );

    // Padded grid: 6 x 5 cells of 1 mm2
    expect(total).toBeCloseTo(30, 9);
  });

  it('leaves the body out', () => {
    const polygons = BuildLabelPolygons(
      Uint8Array.from([0, 0, 0, 0]),
      Layout(2, 2),
      priorities,
    );

    expect(polygons.size).toBe(0);
  });

  it('connects the higher priority label through a saddle', () => {
    // Water (1) on the south-west and north-east nodes, forest (2) on the others
    const polygons = BuildLabelPolygons(
      Uint8Array.from([1, 2, 2, 1]),
      Layout(2, 2),
      priorities,
    );
    const water = polygons.get(1) ?? [];
    const forest = polygons.get(2) ?? [];

    // The middle cell: water gets a hexagon (0.75), forest two triangles (0.125 each)
    expect(water.some((polygon) => polygon.length === 6)).toBe(true);
    expect(forest.filter((polygon) => polygon.length === 3).length).toBe(2);
    expect(TotalArea(water) + TotalArea(forest)).toBeCloseTo(9, 9);
  });
});

describe('BuildRegionSection', () => {
  let wasm: ManifoldToplevel;

  beforeAll(async () => {
    wasm = await LoadManifold();
  });

  it('unions, clips to the outline and drops small pieces', () => {
    const outline = BuildFrameOutlineMm('square', 100);
    const polygons: PlanePoint[][] = [
      // Two touching squares: one 20 x 10 mm region, half outside the outline
      [
        [40, 0],
        [50, 0],
        [50, 10],
        [40, 10],
      ],
      [
        [50, 0],
        [60, 0],
        [60, 10],
        [50, 10],
      ],
      // A 1 x 1 mm speck
      [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1],
      ],
    ];
    const region = BuildRegionSection(wasm, polygons, outline);

    try {
      expect(region?.area()).toBeCloseTo(100, 3);
      expect(region?.bounds().max[0]).toBeCloseTo(50, 6);
      expect(region?.numContour()).toBe(1);
    } finally {
      region?.delete();
    }
  });

  it('removes a strip narrower than 0.8 mm along the frame edge', () => {
    const outline = BuildFrameOutlineMm('square', 100);
    const region = BuildRegionSection(
      wasm,
      [
        [
          [-40, 49.5],
          [40, 49.5],
          [40, 52],
          [-40, 52],
        ],
      ],
      outline,
    );

    expect(region).toBeNull();
  });
});
