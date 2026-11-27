import { BuildFrameOutlineMm } from '@app/common';
import { generationLimits, landCoverGeometry, magnetGeometry } from '@app/contracts';
import type { ManifoldToplevel } from 'manifold-3d';
import { LoadManifold } from '../manifold/manifold.service.js';
import { BuildBaseLayout } from './base-layout.js';
import {
  CheckMagnetRoof,
  CutMagnetHoles,
  MagnetHolePoints,
  magnetRoofTopMm,
} from './magnet-holes.js';

/**
 * Area of a polygon (positive when counter-clockwise).
 */
function PolygonArea(points: [number, number][]): number {
  let twice = 0;

  for (let index = 0; index < points.length; index++) {
    const [ax, ay] = points[index];
    const [bx, by] = points[(index + 1) % points.length];

    twice += ax * by - bx * ay;
  }

  return twice / 2;
}

describe('MagnetHolePoints', () => {
  it('is never narrower than the hole diameter', () => {
    const points = MagnetHolePoints([10, 20]);
    const radius = magnetGeometry.holeDiameterMm / 2;

    expect(points).toHaveLength(magnetGeometry.holeSegments);
    expect(PolygonArea(points)).toBeGreaterThan(Math.PI * radius * radius);

    // Each edge midpoint (the closest point to the center) is on the circle
    const [ax, ay] = points[0];
    const [bx, by] = points[1];

    expect(Math.hypot((ax + bx) / 2 - 10, (ay + by) / 2 - 20)).toBeCloseTo(
      radius,
      9,
    );
  });
});

describe('CutMagnetHoles', () => {
  let wasm: ManifoldToplevel;

  beforeAll(async () => {
    wasm = await LoadManifold();
  });

  it('drills 3 blind holes into the underside and keeps genus 0', () => {
    const outline = BuildFrameOutlineMm('hexagon', 100);
    const section = wasm.CrossSection.ofPolygons([outline]);
    const body = section.extrude(generationLimits.minThicknessMm);
    const centers = BuildBaseLayout('hexagon', 100).holes;
    const drilled = CutMagnetHoles(wasm, body, centers);

    try {
      const holeVolume =
        PolygonArea(MagnetHolePoints([0, 0])) * magnetGeometry.holeDepthMm;
      const box = drilled.boundingBox();

      expect(drilled.status()).toBe('NoError');
      expect(drilled.genus()).toBe(0);
      expect(body.volume() - drilled.volume()).toBeCloseTo(3 * holeVolume, 1);
      expect(box.min[2]).toBeCloseTo(0, 9);
      expect(box.max[2]).toBeCloseTo(generationLimits.minThicknessMm, 9);
    } finally {
      section.delete();
      body.delete();
      drilled.delete();
    }
  });
});

describe('magnet roof', () => {
  let wasm: ManifoldToplevel;

  beforeAll(async () => {
    wasm = await LoadManifold();
  });

  it('leaves room for the roof and the deepest top cut in the minimum thickness', () => {
    const deepestLevelMm = -Math.min(...Object.values(landCoverGeometry.levelMm));

    expect(generationLimits.minThicknessMm).toBeGreaterThanOrEqual(
      magnetGeometry.holeDepthMm +
        magnetGeometry.holeRoofMm +
        landCoverGeometry.capDepthMm +
        deepestLevelMm,
    );
  });

  it('rejects a part that reaches into the roof', () => {
    const high = wasm.Manifold.cube([1, 1, 1]).translate([0, 0, magnetRoofTopMm]);
    const low = wasm.Manifold.cube([1, 1, 1]).translate([0, 0, 6]);

    try {
      expect(() => CheckMagnetRoof('water', high)).not.toThrow();
      expect(() => CheckMagnetRoof('water', low)).toThrow();
    } finally {
      high.delete();
      low.delete();
    }
  });
});
