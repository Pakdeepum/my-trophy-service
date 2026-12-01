import { type PlanePoint, LoadManifold } from '@app/common';
import { nozzleProfiles } from '@app/contracts';
import type { CrossSection, Manifold, ManifoldToplevel } from 'manifold-3d';
import type { SurfaceSampler } from '../mesh/surface-sampler.js';
import type { BuildingMm } from './building-layer-reader.js';
import { BuildBuildingsCutter, SampleGroundRange } from './building-solids.js';

const flat: SurfaceSampler = () => 10;
const slope: SurfaceSampler = (x) => 10 + x;

/**
 * Axis-aligned rectangle ring, counter-clockwise (clockwise when `hole`).
 */
function Rect(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  hole = false,
): PlanePoint[] {
  const ring: PlanePoint[] = [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
  ];

  return hole ? ring.reverse() : ring;
}

/**
 * Building with the given rings, height and kind (one prism unless a block).
 */
function Building(
  rings: PlanePoint[][],
  heightM: number,
  kind: BuildingMm['kind'] = 'landmark',
): BuildingMm {
  return { rings, heightM, kind };
}

describe('SampleGroundRange', () => {
  it('finds the lowest and highest ground under a footprint', () => {
    const range = SampleGroundRange(Rect(0, 0, 10, 4), slope, 0.5);

    expect(range.min).toBeCloseTo(10, 9);
    expect(range.max).toBeCloseTo(20, 9);
  });
});

describe('BuildBuildingsCutter', () => {
  let wasm: ManifoldToplevel;
  let handles: Array<{ delete(): void }>;

  beforeAll(async () => {
    wasm = await LoadManifold();
  });

  beforeEach(() => {
    handles = [];
  });

  afterEach(() => {
    handles.forEach((handle) => handle.delete());
  });

  /**
   * Build the cutter and remember it for cleanup.
   */
  function Build(
    buildings: BuildingMm[],
    sampler: SurfaceSampler,
    zScale: number,
    obstacles: CrossSection | null = null,
  ): { cutter: Manifold; pocket: Manifold; count: number } | null {
    const result = BuildBuildingsCutter(wasm, buildings, sampler, {
      zScale,
      cellMm: 0.5,
      obstacles,
      profile: nozzleProfiles[0.4],
    });

    if (result) {
      handles.push(result.cutter, result.pocket);
    }

    return result;
  }

  it('makes the pocket 0.001 mm larger on the walls and the floor', () => {
    const result = Build([Building([Rect(-5, -5, 5, 5)], 20)], flat, 0.5);

    if (!result) {
      throw new Error('cutter expected');
    }

    const outside = result.cutter.subtract(result.pocket);
    const pocketBox = result.pocket.boundingBox();

    handles.push(outside);
    expect(outside.volume()).toBeLessThan(1e-9);
    expect(pocketBox.min[0]).toBeCloseTo(-5.001, 9);
    expect(pocketBox.min[2]).toBeCloseTo(9.399, 9);
    expect(pocketBox.max[2]).toBeCloseTo(20, 9);
    // Walls: perimeter 40 x height 10.601 x gap; floor: 100 x gap (plus corners)
    expect(result.pocket.volume() - result.cutter.volume()).toBeCloseTo(
      (40 * 10.601 + 100) * 0.001,
      4,
    );
  });

  it('extrudes from below the lowest ground to ground + height x zScale', () => {
    const result = Build([Building([Rect(-5, -5, 5, 5)], 20)], flat, 0.5);
    const box = result?.cutter.boundingBox();

    expect(result?.count).toBe(1);
    expect(box?.min[2]).toBeCloseTo(9.4, 6);
    expect(box?.max[2]).toBeCloseTo(20, 6);
    expect(result?.cutter.volume()).toBeCloseTo(100 * 10.6, 3);
  });

  it('keeps the roof above the highest ground on a slope', () => {
    const result = Build([Building([Rect(0, 0, 10, 10)], 2)], slope, 0.5);
    const box = result?.cutter.boundingBox();

    expect(box?.min[2]).toBeCloseTo(9.4, 6);
    expect(box?.max[2]).toBeCloseTo(20.4, 6);
  });

  it('clamps tall buildings to 20 mm above the ground', () => {
    const result = Build([Building([Rect(-5, -5, 5, 5)], 1000)], flat, 1);

    expect(result?.cutter.boundingBox().max[2]).toBeCloseTo(30, 6);
  });

  it('unions overlapping buildings and keeps a courtyard as a ring', () => {
    const overlapping = Build(
      [Building([Rect(0, 0, 10, 10)], 10), Building([Rect(5, 0, 15, 10)], 10)],
      flat,
      0.5,
    );
    const courtyard = Build(
      [Building([Rect(-10, -10, 10, 10), Rect(-5, -5, 5, 5, true)], 10)],
      flat,
      0.5,
    );

    expect(overlapping?.cutter.volume()).toBeCloseTo(150 * 5.6, 3);
    expect(courtyard?.cutter.status()).toBe('NoError');
    expect(courtyard?.cutter.genus()).toBe(1);
    expect(courtyard?.cutter.volume()).toBeCloseTo(300 * 5.6, 3);
  });

  it('clears the route and the slivers it leaves next to it', () => {
    const route = wasm.CrossSection.ofPolygons([Rect(-0.6, -20, 0.6, 20)]);

    handles.push(route);

    const result = Build(
      [Building([Rect(-1, -5, 5, 5)], 10)],
      flat,
      0.5,
      route,
    );
    const box = result?.cutter.boundingBox();

    // The 0.4 mm strip left of the route is a sliver and goes; the right side stays
    expect(box?.min[0]).toBeCloseTo(0.6, 3);
    expect(box?.max[0]).toBeCloseTo(5, 6);
    expect(result?.cutter.volume()).toBeCloseTo(4.4 * 10 * 5.6, 2);
  });

  it('returns null without buildings or when the route covers them all', () => {
    const route = wasm.CrossSection.ofPolygons([Rect(-10, -10, 10, 10)]);

    handles.push(route);

    expect(Build([], flat, 1)).toBeNull();
    expect(
      Build([Building([Rect(-2, -2, 2, 2)], 10)], flat, 1, route),
    ).toBeNull();
  });

  it('keeps a block on flat ground as one prism', () => {
    const result = Build(
      [Building([Rect(-5, -5, 5, 5)], 20, 'block')],
      flat,
      0.5,
    );

    expect(result?.count).toBe(1);
    expect(result?.cutter.volume()).toBeCloseTo(100 * 10.6, 3);
  });

  it('steps a block down a slope in 4 mm terrace tiles', () => {
    const result = Build(
      [Building([Rect(0, 0, 10, 10)], 2, 'block')],
      slope,
      0.5,
    );

    // Columns x 0-4, 4-8, 8-10: roof 0.4 mm above the highest ground of each
    expect(result?.count).toBe(1);
    expect(result?.cutter.status()).toBe('NoError');
    expect(result?.cutter.boundingBox().max[2]).toBeCloseTo(20.4, 6);
    expect(result?.cutter.volume()).toBeCloseTo(40 * 5 + 40 * 5 + 20 * 3, 3);
  });

  it('joins a terrace sliver to its neighbor tile', () => {
    const result = Build(
      [Building([Rect(0, 0, 8.3, 10)], 2, 'block')],
      slope,
      0.5,
    );

    // The 0.3 mm column at x 8-8.3 joins x 4-8 (ground 14-18.3, roof 18.7)
    expect(result?.cutter.volume()).toBeCloseTo(40 * 5 + 43 * 5.3, 3);
  });
});
