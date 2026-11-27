import { BuildFrameOutlineMm, type PlanePoint } from '@app/common';
import type { CrossSection, ManifoldToplevel } from 'manifold-3d';
import { LoadManifold } from '../manifold/manifold.service.js';
import { BuildRouteFootprint } from '../route/route-footprint.js';
import { CleanLevelStrips } from './level-strips.js';

/**
 * Axis-aligned rectangle, counter-clockwise.
 */
function Rect(x0: number, y0: number, x1: number, y1: number): PlanePoint[] {
  return [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
  ];
}

describe('CleanLevelStrips', () => {
  const outline = BuildFrameOutlineMm('square', 100);
  let wasm: ManifoldToplevel;
  let handles: Array<{ delete(): void }>;

  /**
   * Track a handle so the test deletes it.
   */
  function Keep<T extends { delete(): void } | null>(handle: T): T {
    if (handle) {
      handles.push(handle);
    }

    return handle;
  }

  /**
   * Region from rectangles (owned by the caller of `CleanLevelStrips`).
   */
  function Region(...rects: PlanePoint[][]): CrossSection {
    return wasm.CrossSection.ofPolygons(rects);
  }

  /**
   * Route footprint along a straight line.
   */
  function Route(from: PlanePoint, to: PlanePoint, widthMm: number) {
    const footprint = Keep(BuildRouteFootprint(wasm, [from, to], outline, widthMm));

    if (!footprint) {
      throw new Error('route expected');
    }

    return footprint;
  }

  /**
   * Bounds of the part of a section between x = -20 and 20 (away from the
   * ends, where the opening rounds the corners).
   */
  function MiddleBounds(section: CrossSection) {
    const middle = Keep(wasm.CrossSection.ofPolygons([Rect(-20, -60, 20, 60)]));

    return Keep(section.intersect(middle)).bounds();
  }

  beforeAll(async () => {
    wasm = await LoadManifold();
  });

  beforeEach(() => {
    handles = [];
  });

  afterEach(() => {
    handles.forEach((handle) => handle.delete());
  });

  it('removes a road under a route that runs along it', () => {
    const route = Route([-30, 0.1], [30, 0.1], 0.8);
    const cleaned = CleanLevelStrips(
      wasm,
      { water: null, bridges: null, roads: Region(Rect(-30, -0.6, 30, 0.6)) },
      route,
      outline,
    );

    Keep(cleaned.roads);
    expect(cleaned.roads).toBeNull();
    expect(cleaned.water).toBeNull();
  });

  it('keeps a wide road beside the route and cuts it back from the ribbon', () => {
    const route = Route([-30, 0], [30, 0], 0.8);
    const cleaned = CleanLevelStrips(
      wasm,
      { water: null, bridges: null, roads: Region(Rect(-30, -0.6, 30, 3)) },
      route,
      outline,
    );
    const roads = Keep(cleaned.roads);

    if (!roads) {
      throw new Error('roads expected');
    }

    // Only the side wider than the opening is left, from under the ribbon edge
    const box = MiddleBounds(roads);

    expect(box.min[1]).toBeCloseTo(0.35, 2);
    expect(box.max[1]).toBeCloseTo(3, 2);
  });

  it('fills a terrain strip under 0.8 mm between a road and water with water', () => {
    const cleaned = CleanLevelStrips(
      wasm,
      {
        bridges: null,
        water: Region(Rect(-30, -10, 30, 0.5)),
        roads: Region(Rect(-30, 1, 30, 2)),
      },
      null,
      outline,
    );
    const water = Keep(cleaned.water);
    const roads = Keep(cleaned.roads);

    if (!water || !roads) {
      throw new Error('regions expected');
    }

    expect(MiddleBounds(water).max[1]).toBeCloseTo(1, 2);
    expect(water.area()).toBeCloseTo(60 * 11, 0);
    expect(roads.area()).toBeCloseTo(60, 0);
  });

  it('fills a terrain strip between a road and the frame edge', () => {
    const cleaned = CleanLevelStrips(
      wasm,
      { water: null, bridges: null, roads: Region(Rect(-30, 48.9, 30, 49.7)) },
      null,
      outline,
    );
    const roads = Keep(cleaned.roads);

    if (!roads) {
      throw new Error('roads expected');
    }

    expect(MiddleBounds(roads).max[1]).toBeCloseTo(50, 2);
  });

  it('fills a terrain strip between a road and the ribbon with road', () => {
    const route = Route([-30, 0], [30, 0], 0.8);
    const cleaned = CleanLevelStrips(
      wasm,
      { water: null, bridges: null, roads: Region(Rect(-30, 0.8, 30, 2)) },
      route,
      outline,
    );
    const roads = Keep(cleaned.roads);

    if (!roads) {
      throw new Error('roads expected');
    }

    expect(MiddleBounds(roads).min[1]).toBeCloseTo(0.35, 2);
  });

  it('lets a bridge deck span the water and cut the road under it', () => {
    const cleaned = CleanLevelStrips(
      wasm,
      {
        water: Region(Rect(-30, -5, 30, 5)),
        roads: Region(Rect(-1, -20, 1, 20)),
        bridges: Region(Rect(-1, -5.5, 1, 5.5)),
      },
      null,
      outline,
    );
    const water = Keep(cleaned.water);
    const roads = Keep(cleaned.roads);
    const bridges = Keep(cleaned.bridges);

    if (!water || !roads || !bridges) {
      throw new Error('regions expected');
    }

    expect(bridges.area()).toBeCloseTo(2 * 11, 2);
    // Plus the corner fillets the 0.8 mm fill adds where the deck meets the bank
    expect(water.area()).toBeCloseTo(60 * 10 - 2 * 10, 0);
    expect(roads.area()).toBeCloseTo(2 * 40 - 2 * 11, 2);
    expect(Keep(water.intersect(bridges)).area()).toBeCloseTo(0, 6);
    expect(Keep(roads.intersect(bridges)).area()).toBeCloseTo(0, 6);
  });

  it('cuts a bridge back from the route', () => {
    const route = Route([-30, 0], [30, 0], 0.8);
    const cleaned = CleanLevelStrips(
      wasm,
      {
        water: Region(Rect(-30, -5, 30, 5)),
        roads: null,
        bridges: Region(Rect(-1, -5.5, 1, 5.5)),
      },
      route,
      outline,
    );
    const bridges = Keep(cleaned.bridges);
    Keep(cleaned.water);

    if (!bridges) {
      throw new Error('bridges expected');
    }

    expect(Keep(bridges.intersect(route)).area()).toBeLessThan(2 * 0.8);
    expect(bridges.area()).toBeLessThan(2 * 11 - 2 * 0.6);
  });

  it('leaves wide terrain between regions and drops small water pieces', () => {
    const cleaned = CleanLevelStrips(
      wasm,
      {
        bridges: null,
        water: Region(Rect(-30, -10, 30, 0), Rect(40, 40, 41, 41)),
        roads: Region(Rect(-30, 2, 30, 3)),
      },
      null,
      outline,
    );
    const water = Keep(cleaned.water);
    const roads = Keep(cleaned.roads);

    if (!water || !roads) {
      throw new Error('regions expected');
    }

    expect(water.area()).toBeCloseTo(600, 0);
    expect(water.bounds().max[0]).toBeCloseTo(30, 2);
    expect(roads.area()).toBeCloseTo(60, 0);
  });
});
