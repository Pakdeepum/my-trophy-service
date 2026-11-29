import {
  BuildFrameOutlineMm,
  LoadManifold,
  type PlanePoint,
} from '@app/common';
import { nozzleProfiles } from '@app/contracts';
import type { CrossSection, ManifoldToplevel } from 'manifold-3d';
import { MinWidthAxis } from './footprint-enlarge.js';
import { NudgeDirections, PlaceLandmarks } from './landmark-placement.js';

/**
 * Counter-clockwise rectangle `width` x `height` centered at (x, y).
 */
function Rectangle(
  x: number,
  y: number,
  width: number,
  height: number,
): PlanePoint[] {
  return [
    [x - width / 2, y - height / 2],
    [x + width / 2, y - height / 2],
    [x + width / 2, y + height / 2],
    [x - width / 2, y + height / 2],
  ];
}

describe('NudgeDirections', () => {
  it('starts with the push direction and keeps every direction once', () => {
    const directions = NudgeDirections(8, [0, 1]);

    expect(directions).toHaveLength(8);
    expect(directions[0][0]).toBeCloseTo(0, 9);
    expect(directions[0][1]).toBeCloseTo(1, 9);
  });
});

describe('PlaceLandmarks', () => {
  let wasm: ManifoldToplevel;
  const outlineMm = BuildFrameOutlineMm('square', 100);

  beforeAll(async () => {
    wasm = await LoadManifold();
  });

  /**
   * Area of a placed piece's overlap with an obstacle, mm².
   */
  function OverlapArea(rings: PlanePoint[][], obstacle: CrossSection): number {
    const piece = wasm.CrossSection.ofPolygons(rings, 'Positive');
    const overlap = piece.intersect(obstacle);
    const area = overlap.area();

    piece.delete();
    overlap.delete();

    return area;
  }

  it('stretches a small building to 2 mm in place when nothing is near', () => {
    const result = PlaceLandmarks(wasm, {
      rings: [Rectangle(0, 0, 3, 1)],
      obstacles: null,
      outlineMm,
      profile: nozzleProfiles[0.4],
    });

    expect(result.placed).toHaveLength(1);
    expect(MinWidthAxis(result.placed[0].pieces[0][0]).width).toBeCloseTo(2, 6);
  });

  it('nudges a building off an obstacle', () => {
    const obstacle = wasm.CrossSection.ofPolygons([Rectangle(0, 1.5, 10, 2)]);

    try {
      const result = PlaceLandmarks(wasm, {
        rings: [Rectangle(0, 0, 3, 1)],
        obstacles: obstacle,
        outlineMm,
        profile: nozzleProfiles[0.4],
      });

      expect(result.placed).toHaveLength(1);
      expect(OverlapArea(result.placed[0].pieces[0], obstacle)).toBeLessThan(
        0.011,
      );
    } finally {
      obstacle.delete();
    }
  });

  it('cuts a wide building around an obstacle without moving it', () => {
    const obstacle = wasm.CrossSection.ofPolygons([Rectangle(0, 0, 1.2, 20)]);

    try {
      const result = PlaceLandmarks(wasm, {
        rings: [Rectangle(0, 0, 10, 3)],
        obstacles: obstacle,
        outlineMm,
        profile: nozzleProfiles[0.4],
      });

      expect(result.placed).toHaveLength(1);
      expect(result.placed[0].pieces).toHaveLength(2);

      for (const piece of result.placed[0].pieces) {
        expect(OverlapArea(piece, obstacle)).toBeLessThan(0.011);
      }
    } finally {
      obstacle.delete();
    }
  });

  it('keeps landmarks apart and stops at the limit', () => {
    const rings = Array.from({ length: 60 }, (_, index) =>
      Rectangle(-40 + (index % 10) * 8, -40 + Math.floor(index / 10) * 8, 2, 2),
    );
    const twice = PlaceLandmarks(wasm, {
      rings: [Rectangle(0, 0, 1.5, 1.5), Rectangle(2.5, 0, 1.5, 1.5)],
      obstacles: null,
      outlineMm,
      profile: nozzleProfiles[0.4],
    });
    const many = PlaceLandmarks(wasm, {
      rings,
      obstacles: null,
      outlineMm,
      profile: nozzleProfiles[0.4],
    });

    // The second copy keeps the nozzle's 0.9 mm from the first
    const first = wasm.CrossSection.ofPolygons(twice.placed[0].pieces[0]);
    const spaced = first.offset(0.89, 'Round', 2, 16);

    try {
      expect(twice.placed).toHaveLength(2);
      expect(OverlapArea(twice.placed[1].pieces[0], spaced)).toBeLessThan(
        0.011,
      );
    } finally {
      first.delete();
      spaced.delete();
    }

    expect(many.placed).toHaveLength(50);
  });
});
