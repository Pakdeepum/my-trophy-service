import { BuildFrameOutlineMm, type PlanePoint } from '@app/common';
import type { Manifold, ManifoldToplevel } from 'manifold-3d';
import type { HeightGrid } from '../grid/grid-reader.js';
import { LoadManifold } from '../manifold/manifold.service.js';
import { BuildSurfaceCutter } from '../mesh/surface-cutter.js';
import {
  CreateSurfaceSampler,
  type SurfaceSampler,
} from '../mesh/surface-sampler.js';
import { BuildTerrainManifold } from '../mesh/terrain-solid.js';
import { ComputeVerticalScale } from '../mesh/vertical-scale.js';
import { AssembleParts } from '../parts/part-assembler.js';
import { BuildRouteFootprint } from '../route/route-footprint.js';
import { BuildCapFloor, BuildColorCap } from './color-caps.js';
import { BuildRegionSection } from './region-polygons.js';

/**
 * Sampler of a smooth hill (200 m to 300 m) over 1000 m at 100 mm.
 */
function HillSampler(): SurfaceSampler {
  const cols = 101;
  const rows = 101;
  const heights = new Float32Array(cols * rows);

  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const dx = (col - 50) / 50;
      const dy = (row - 50) / 50;

      heights[row * cols + col] = 200 + 100 * Math.exp(-3 * (dx * dx + dy * dy));
    }
  }

  const grid: HeightGrid = {
    heights,
    cols,
    rows,
    cellMeters: 10,
    originX: -500,
    originY: -500,
    minHeight: 200,
    maxHeight: 300,
  };

  return CreateSurfaceSampler(
    grid,
    ComputeVerticalScale({
      minHeight: 200,
      maxHeight: 300,
      sizeMm: 100,
      sizeMeters: 1000,
      terrain: {
        exaggerationMode: 'auto',
        exaggeration: 1,
        targetReliefMm: 20,
        minThicknessMm: 5.5,
        cellMm: 1,
      },
    }),
  );
}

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

/**
 * Copy of a solid with coordinates rounded like the 3MF export (4 decimals).
 * The caller must delete it.
 */
function Rounded3mf(wasm: ManifoldToplevel, solid: Manifold): Manifold {
  const mesh = solid.getMesh();
  const positions = new Float32Array(mesh.numVert * 3);

  for (let vertex = 0; vertex < mesh.numVert; vertex++) {
    for (let axis = 0; axis < 3; axis++) {
      positions[vertex * 3 + axis] =
        Math.round(mesh.vertProperties[vertex * mesh.numProp + axis] * 1e4) / 1e4;
    }
  }

  return new wasm.Manifold(
    new wasm.Mesh({
      numProp: 3,
      vertProperties: positions,
      triVerts: new Uint32Array(mesh.triVerts),
    }),
  );
}

describe('BuildColorCap', () => {
  let wasm: ManifoldToplevel;

  beforeAll(async () => {
    wasm = await LoadManifold();
  });

  it.each(['square', 'circle'] as const)(
    '%s: disjoint body, two touching caps and the route, with no voids',
    (shape) => {
      const sampler = HillSampler();
      const outline = BuildFrameOutlineMm(shape, 100);
      const handles: Array<{ delete(): void }> = [];
      const Keep = <T extends { delete(): void }>(handle: T): T => {
        handles.push(handle);

        return handle;
      };

      try {
        // Water west of x = -10 with an island, forest east of it up to x = 20
        const water = BuildRegionSection(
          wasm,
          [Rect(-60, -60, -10, 60)],
          outline,
        );
        const island = Keep(
          wasm.CrossSection.ofPolygons([Rect(-35, -5, -25, 5)]),
        );
        const forest = BuildRegionSection(wasm, [Rect(-10, -60, 20, 60)], outline);

        if (!water || !forest) {
          throw new Error('regions expected');
        }

        Keep(water);
        Keep(forest);

        const lake = Keep(water.subtract(island));
        const reference = Keep(BuildTerrainManifold(wasm, sampler, outline, 1));
        const body = BuildTerrainManifold(wasm, sampler, outline, 1);
        const floor = Keep(BuildCapFloor(wasm, sampler, outline, 1));
        const lakeCap = BuildColorCap(wasm, lake, body, floor);
        const forestCap = BuildColorCap(wasm, forest, body, floor);
        const footprint = BuildRouteFootprint(
          wasm,
          [
            [-40, -30],
            [40, 30],
          ],
          outline,
          1.2,
        );

        if (!lakeCap || !forestCap || !footprint) {
          throw new Error('caps and route expected');
        }

        handles.push(
          lakeCap.cutter,
          lakeCap.clearance,
          forestCap.cutter,
          forestCap.clearance,
          footprint,
        );

        const routeCutter = Keep(
          BuildSurfaceCutter(footprint, sampler, {
            bottomOffsetMm: -0.6,
            topOffsetMm: 0.8,
            cellMm: 1,
          }),
        );
        const parts = AssembleParts(
          wasm,
          body,
          [
            { role: 'water', ...lakeCap },
            { role: 'forest', ...forestCap },
            { role: 'route', cutter: routeCutter },
          ],
          outline,
        );

        parts.forEach((part) => Keep(part.solid));

        const solids = parts.map((part) => part.solid);
        const [bodyPart, lakePart, forestPart] = solids;

        expect(parts.map((part) => part.role)).toEqual([
          'body',
          'water',
          'forest',
          'route',
        ]);
        expect(bodyPart.genus()).toBe(0);

        for (const solid of solids) {
          expect(solid.status()).toBe('NoError');
        }

        // About 1 mm thick: volume over area (the route groove takes a little)
        expect(lakePart.volume() / lake.area()).toBeGreaterThan(0.95);
        expect(lakePart.volume() / lake.area()).toBeLessThan(1.02);
        expect(forestPart.volume() / forest.area()).toBeGreaterThan(0.95);

        // Hairline gaps, kept after 3MF rounding
        expect(bodyPart.minGap(lakePart, 0.1)).toBeGreaterThan(0.0002);
        expect(lakePart.minGap(forestPart, 0.1)).toBeGreaterThan(0.0002);

        const rounded = solids.map((solid) => Keep(Rounded3mf(wasm, solid)));

        for (let first = 0; first < rounded.length; first++) {
          for (let second = first + 1; second < rounded.length; second++) {
            const overlap = Keep(rounded[first].intersect(rounded[second]));

            expect(Math.abs(overlap.volume())).toBeLessThan(1e-12);
          }
        }

        // Voids: the 5-gap layer under each cap, plus what the route leaves
        const joined = Keep(wasm.Manifold.compose(solids));
        const voids = Keep(reference.subtract(joined));
        const capLayers = 0.02 * (lake.area() + forest.area());

        expect(voids.volume()).toBeGreaterThan(capLayers * 0.9);
        expect(voids.volume()).toBeLessThan(capLayers * 1.1 + 2.5);
      } finally {
        for (const handle of handles) {
          handle.delete();
        }
      }
    },
    30_000,
  );

  it('recesses water 0.2 mm and roads 0.1 mm, 1 mm thick, disjoint from the body and the route', () => {
    const sampler = HillSampler();
    const outline = BuildFrameOutlineMm('square', 100);
    const handles: Array<{ delete(): void }> = [];
    const Keep = <T extends { delete(): void }>(handle: T): T => {
      handles.push(handle);

      return handle;
    };

    /**
     * Highest terrain top inside a rectangle (0.25 mm lattice).
     */
    const HighestIn = (x0: number, y0: number, x1: number, y1: number) => {
      let highest = -Infinity;

      for (let x = x0; x <= x1; x += 0.25) {
        for (let y = y0; y <= y1; y += 0.25) {
          highest = Math.max(highest, sampler(x, y));
        }
      }

      return highest;
    };

    try {
      const water = Keep(wasm.CrossSection.ofPolygons([Rect(-50, -50, -10, 50)]));
      const road = Keep(wasm.CrossSection.ofPolygons([Rect(-50, 20, 50, 21.2)]));
      const body = BuildTerrainManifold(wasm, sampler, outline, 1);
      const floor = Keep(BuildCapFloor(wasm, sampler, outline, 1));
      const waterCap = BuildColorCap(wasm, water, body, floor, { levelMm: -0.2 });
      const roadCap = BuildColorCap(wasm, road, body, floor, { levelMm: -0.1 });
      const footprint = BuildRouteFootprint(
        wasm,
        [
          [-40, -30],
          [40, 30],
        ],
        outline,
        0.8,
      );

      if (!waterCap || !roadCap || !footprint) {
        throw new Error('caps and route expected');
      }

      handles.push(
        waterCap.cutter,
        waterCap.clearance,
        roadCap.cutter,
        roadCap.clearance,
        footprint,
      );

      const routeCutter = Keep(
        BuildSurfaceCutter(footprint, sampler, {
          bottomOffsetMm: -0.6,
          topOffsetMm: 0.6,
          cellMm: 1,
        }),
      );
      const parts = AssembleParts(
        wasm,
        body,
        [
          { role: 'water', ...waterCap },
          { role: 'roads', ...roadCap },
          { role: 'route', cutter: routeCutter },
        ],
        outline,
      );

      parts.forEach((part) => Keep(part.solid));

      const [bodyPart, waterPart, roadPart, routePart] = parts.map(
        (part) => part.solid,
      );

      expect(bodyPart.genus()).toBe(0);

      for (const part of parts) {
        expect(part.solid.status()).toBe('NoError');
      }

      // Tops sit at their level (body simplify moves the surface by up to 0.02 mm)
      expect(waterPart.boundingBox().max[2]).toBeCloseTo(
        HighestIn(-50, -50, -10, 50) - 0.2,
        1,
      );
      expect(roadPart.boundingBox().max[2]).toBeCloseTo(
        HighestIn(-50, 20, 50, 21.2) - 0.1,
        1,
      );

      // About 1 mm thick: the road takes a strip of the water, the route a little more
      expect(waterPart.volume() / water.area()).toBeGreaterThan(0.93);
      expect(waterPart.volume() / water.area()).toBeLessThan(1.02);
      expect(roadPart.volume() / road.area()).toBeGreaterThan(0.85);
      expect(roadPart.volume() / road.area()).toBeLessThan(1.02);

      // The ribbon still stands 0.6 mm above the unrecessed surface
      expect(routePart.boundingBox().max[2]).toBeGreaterThan(
        HighestIn(-40, -30, 40, 30) + 0.5,
      );

      const rounded = parts.map((part) => Keep(Rounded3mf(wasm, part.solid)));

      for (let first = 0; first < rounded.length; first++) {
        for (let second = first + 1; second < rounded.length; second++) {
          const overlap = Keep(rounded[first].intersect(rounded[second]));

          expect(Math.abs(overlap.volume())).toBeLessThan(1e-12);
        }
      }

      expect(bodyPart.minGap(waterPart, 0.1)).toBeGreaterThan(0.0002);
      expect(waterPart.minGap(roadPart, 0.1)).toBeGreaterThan(0.0002);
    } finally {
      for (const handle of handles) {
        handle.delete();
      }
    }
  }, 30_000);

  it('prints a flush bridge deck over recessed water as one road part', () => {
    const sampler = HillSampler();
    const outline = BuildFrameOutlineMm('square', 100);
    const handles: Array<{ delete(): void }> = [];
    const Keep = <T extends { delete(): void }>(handle: T): T => {
      handles.push(handle);

      return handle;
    };

    /**
     * Highest terrain top inside a rectangle (0.25 mm lattice).
     */
    const HighestIn = (x0: number, y0: number, x1: number, y1: number) => {
      let highest = -Infinity;

      for (let x = x0; x <= x1; x += 0.25) {
        for (let y = y0; y <= y1; y += 0.25) {
          highest = Math.max(highest, sampler(x, y));
        }
      }

      return highest;
    };

    /**
     * Highest top of a solid over a rectangle (a tall prism cut).
     */
    const TopIn = (solid: Manifold, x0: number, y0: number, x1: number, y1: number) => {
      const prism = Keep(
        wasm.Manifold.cube([x1 - x0, y1 - y0, 200]).translate(x0, y0, -100),
      );

      return Keep(solid.intersect(prism)).boundingBox().max[2];
    };

    try {
      // A river from x = -30 to -10; the road crosses it on a bridge (as
      // `CleanLevelStrips` leaves them: water, road and bridge disjoint)
      const water = Keep(
        wasm.CrossSection.ofPolygons([
          Rect(-30, -50, -10, 20),
          Rect(-30, 21.2, -10, 50),
        ]),
      );
      const road = Keep(
        wasm.CrossSection.ofPolygons([
          Rect(-50, 20, -31, 21.2),
          Rect(-9, 20, 50, 21.2),
        ]),
      );
      const bridge = Keep(wasm.CrossSection.ofPolygons([Rect(-31, 20, -9, 21.2)]));
      const body = BuildTerrainManifold(wasm, sampler, outline, 1);
      const floor = Keep(BuildCapFloor(wasm, sampler, outline, 1));
      const waterCap = BuildColorCap(wasm, water, body, floor, { levelMm: -0.2 });
      const roadCap = BuildColorCap(wasm, road, body, floor, { levelMm: -0.1 });
      const bridgeCap = BuildColorCap(wasm, bridge, body, floor);

      if (!waterCap || !roadCap || !bridgeCap) {
        throw new Error('caps expected');
      }

      handles.push(
        waterCap.cutter,
        waterCap.clearance,
        roadCap.cutter,
        roadCap.clearance,
        bridgeCap.cutter,
        bridgeCap.clearance,
      );

      // One road claim: the recessed road and the flush deck unioned
      const parts = AssembleParts(
        wasm,
        body,
        [
          { role: 'water', ...waterCap },
          {
            role: 'roads',
            cutter: Keep(wasm.Manifold.union([roadCap.cutter, bridgeCap.cutter])),
            clearance: Keep(
              wasm.Manifold.union([roadCap.clearance, bridgeCap.clearance]),
            ),
          },
        ],
        outline,
      );

      parts.forEach((part) => Keep(part.solid));

      const [bodyPart, waterPart, roadPart] = parts.map((part) => part.solid);

      expect(parts.map((part) => part.role)).toEqual(['body', 'water', 'roads']);
      expect(bodyPart.genus()).toBe(0);

      for (const part of parts) {
        expect(part.solid.status()).toBe('NoError');
      }

      // The deck is flush with the terrain, the water beside it 0.2 mm lower,
      // the road beyond it 0.1 mm lower
      const deckTop = TopIn(roadPart, -25, 20, -15, 21.2);

      expect(deckTop).toBeCloseTo(HighestIn(-25, 20, -15, 21.2), 1);
      expect(TopIn(waterPart, -25, 19, -15, 19.8)).toBeCloseTo(
        HighestIn(-25, 19, -15, 19.8) - 0.2,
        1,
      );
      expect(TopIn(roadPart, 10, 20, 20, 21.2)).toBeCloseTo(
        HighestIn(10, 20, 20, 21.2) - 0.1,
        1,
      );
      expect(roadPart.volume() / (road.area() + bridge.area())).toBeGreaterThan(0.95);

      const rounded = parts.map((part) => Keep(Rounded3mf(wasm, part.solid)));

      for (let first = 0; first < rounded.length; first++) {
        for (let second = first + 1; second < rounded.length; second++) {
          const overlap = Keep(rounded[first].intersect(rounded[second]));

          expect(Math.abs(overlap.volume())).toBeLessThan(1e-12);
        }
      }

      expect(waterPart.minGap(roadPart, 0.1)).toBeGreaterThan(0.0002);
    } finally {
      for (const handle of handles) {
        handle.delete();
      }
    }
  }, 30_000);

  it('returns null for a region outside the body', () => {
    const sampler = HillSampler();
    const outline = BuildFrameOutlineMm('square', 100);
    const body = BuildTerrainManifold(wasm, sampler, outline, 1);
    const floor = BuildCapFloor(wasm, sampler, outline, 1);
    const region = wasm.CrossSection.ofPolygons([Rect(200, 200, 220, 220)]);

    try {
      expect(BuildColorCap(wasm, region, body, floor)).toBeNull();
    } finally {
      region.delete();
      body.delete();
      floor.delete();
    }
  });
});
