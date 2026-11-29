import type { Manifold, ManifoldToplevel } from 'manifold-3d';
import {
  BuildFrameOutlineMm,
  type PlanePoint,
  LoadManifold,
  BuildRouteFootprint,
  RouteCleanupRadii,
  WasmScope,
} from '@app/common';
import { frameShapes, nozzleProfiles } from '@app/contracts';
import { BuildBaseLayout } from '../base/base-layout.js';
import { CheckMagnetRoof, CutMagnetHoles } from '../base/magnet-holes.js';
import { BuildBuildingsCutter } from '../buildings/building-solids.js';
import { BuildCapFloor, BuildColorCap } from '../landcover/color-caps.js';
import { CountBadEdges } from '../export/mesh-check.js';
import type { HeightGrid } from '../grid/grid-reader.js';
import { BuildSurfaceCutter } from '../mesh/surface-cutter.js';
import {
  CreateSurfaceSampler,
  type SurfaceSampler,
} from '../mesh/surface-sampler.js';
import { BuildTerrainManifold } from '../mesh/terrain-solid.js';
import { ComputeVerticalScale } from '../mesh/vertical-scale.js';
import {
  AssembleParts,
  DropSlivers,
  KeepLargestPiece,
  RebuildFromMesh,
} from './part-assembler.js';

/**
 * 101 x 101 grid over 1000 m with a smooth hill (200 m to 300 m).
 */
function HillGrid(): HeightGrid {
  const cols = 101;
  const rows = 101;
  const heights = new Float32Array(cols * rows);

  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const dx = (col - 50) / 50;
      const dy = (row - 50) / 50;

      heights[row * cols + col] =
        200 + 100 * Math.exp(-3 * (dx * dx + dy * dy));
    }
  }

  return {
    heights,
    cols,
    rows,
    cellMeters: 10,
    originX: -500,
    originY: -500,
    minHeight: 200,
    maxHeight: 300,
  };
}

/**
 * Surface sampler for the hill grid at 100 mm over 1000 m.
 */
function HillSampler(): SurfaceSampler {
  const grid = HillGrid();

  return CreateSurfaceSampler(
    grid,
    ComputeVerticalScale({
      minHeight: grid.minHeight,
      maxHeight: grid.maxHeight,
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
 * Copy of a solid with coordinates rounded like an export: 4 decimals (3MF)
 * or float32 (STL). The caller must delete it.
 */
function ExportRounded(
  wasm: ManifoldToplevel,
  solid: Manifold,
  mode: '3mf' | 'stl',
): Manifold {
  const mesh = solid.getMesh();
  const positions = new Float32Array(mesh.numVert * 3);
  const rounded: number[] = [];

  for (let vertex = 0; vertex < mesh.numVert; vertex++) {
    for (let axis = 0; axis < 3; axis++) {
      const value = mesh.vertProperties[vertex * mesh.numProp + axis];

      rounded.push(mode === 'stl' ? value : Math.round(value * 1e4) / 1e4);
    }
  }

  positions.set(rounded);

  return new wasm.Manifold(
    new wasm.Mesh({
      numProp: 3,
      vertProperties: positions,
      triVerts: new Uint32Array(mesh.triVerts),
    }),
  );
}

/**
 * True when a solid's mesh is closed and consistently oriented.
 */
function IsClosed(solid: Manifold): boolean {
  const mesh = solid.getMesh();

  return CountBadEdges(new Uint32Array(mesh.triVerts), mesh.numVert) === 0;
}

describe('BuildRouteFootprint', () => {
  let wasm: ManifoldToplevel;
  const square = BuildFrameOutlineMm('square', 100);

  beforeAll(async () => {
    wasm = await LoadManifold();
  });

  it('makes a 1.2 mm ribbon with round ends', () => {
    const footprint = BuildRouteFootprint(
      wasm,
      [
        [-20, 0],
        [20, 0],
      ],
      square,
      1.2,
    );

    try {
      expect(footprint?.area()).toBeCloseTo(40 * 1.2 + Math.PI * 0.36, 0);
      expect(footprint?.bounds().max[1]).toBeCloseTo(0.6, 2);
    } finally {
      footprint?.delete();
    }
  });

  it('fills a gap narrower than 0.8 mm between out-and-back passes', () => {
    const footprint = BuildRouteFootprint(
      wasm,
      [
        [-20, 0],
        [20, 0],
        [20, 1.8],
        [-20, 1.8],
      ],
      square,
      1.2,
    );

    try {
      expect(footprint?.numContour()).toBe(1);
      expect(footprint?.area()).toBeGreaterThan(115);
    } finally {
      footprint?.delete();
    }
  });

  it('keeps a single point as a disc and returns null for no points', () => {
    const disc = BuildRouteFootprint(wasm, [[0, 0]], square, 1.2);

    try {
      expect(disc?.area()).toBeCloseTo(Math.PI * 0.36, 1);
    } finally {
      disc?.delete();
    }

    expect(BuildRouteFootprint(wasm, [], square, 1.2)).toBeNull();
  });

  it('clips at the edge and drops slivers thinner than 0.8 mm', () => {
    const alongEdge = BuildRouteFootprint(
      wasm,
      [
        [-40, 49.8],
        [40, 49.8],
      ],
      square,
      1.2,
    );

    try {
      expect(alongEdge?.bounds().max[1]).toBeLessThanOrEqual(50.1 + 1e-6);
    } finally {
      alongEdge?.delete();
    }

    const grazing: PlanePoint[] = [
      [-40, 50.5],
      [40, 50.5],
    ];
    const outside: PlanePoint[] = [
      [-40, 60],
      [40, 60],
    ];

    expect(BuildRouteFootprint(wasm, grazing, square, 1.2)).toBeNull();
    expect(BuildRouteFootprint(wasm, outside, square, 1.2)).toBeNull();
  });
});

describe('BuildSurfaceCutter', () => {
  let wasm: ManifoldToplevel;

  beforeAll(async () => {
    wasm = await LoadManifold();
  });

  it('follows the surface and keeps the prism volume', () => {
    const sampler = HillSampler();
    const footprint = BuildRouteFootprint(
      wasm,
      [
        [-30, 0],
        [30, 0],
      ],
      BuildFrameOutlineMm('square', 100),
      1.2,
    );

    if (!footprint) {
      throw new Error('footprint expected');
    }

    const cutter = BuildSurfaceCutter(footprint, sampler, {
      bottomOffsetMm: -0.6,
      topOffsetMm: 0.8,
      cellMm: 1,
    });

    try {
      const box = cutter.boundingBox();

      // Shifting whole columns keeps the volume of the flat prism
      expect(cutter.status()).toBe('NoError');
      expect(cutter.volume()).toBeCloseTo(footprint.area() * 1.4, 0);
      expect(box.max[2]).toBeCloseTo(sampler(0, 0) + 0.8, 1);
      expect(box.min[2]).toBeCloseTo(sampler(-30.6, 0) - 0.6, 1);
    } finally {
      cutter.delete();
      footprint.delete();
    }
  });
});

describe('AssembleParts', () => {
  let wasm: ManifoldToplevel;

  beforeAll(async () => {
    wasm = await LoadManifold();
  });

  it.each(frameShapes)('%s: disjoint body and route with no voids', (shape) => {
    const sampler = HillSampler();
    const outline = BuildFrameOutlineMm(shape, 100);

    // A loop around the hill plus a tail that leaves through the left edge
    const route: PlanePoint[] = [
      [-20, -20],
      [20, -20],
      [20, 20],
      [-20, 20],
      [-20, -20],
      [-60, -20],
    ];
    const footprint = BuildRouteFootprint(wasm, route, outline, 1.2);

    if (!footprint) {
      throw new Error('footprint expected');
    }

    const cutter = BuildSurfaceCutter(footprint, sampler, {
      bottomOffsetMm: -0.6,
      topOffsetMm: 0.8,
      cellMm: 1,
    });
    const reference = BuildTerrainManifold(wasm, sampler, outline, 1);
    const parts = AssembleParts(
      wasm,
      BuildTerrainManifold(wasm, sampler, outline, 1),
      [{ role: 'route', cutter }],
      outline,
    );
    const handles: Array<{ delete(): void }> = [
      footprint,
      cutter,
      reference,
      ...parts.map((part) => part.solid),
    ];

    try {
      const [body, ribbon] = parts.map((part) => part.solid);
      const overlap = body.intersect(ribbon);
      const joined = body.add(ribbon);
      const voids = reference.subtract(joined);
      const routeBox = ribbon.boundingBox();
      const xs = outline.map((point) => point[0]);

      handles.push(overlap, joined, voids);
      expect(parts.map((part) => part.role)).toEqual(['body', 'route']);
      expect(body.status()).toBe('NoError');
      expect(body.genus()).toBe(0);
      expect(ribbon.status()).toBe('NoError');
      expect(IsClosed(body)).toBe(true);
      expect(IsClosed(ribbon)).toBe(true);
      expect(Math.abs(overlap.volume())).toBeLessThan(1e-12);

      // Hairline gap everywhere, edges included: well above the 3MF rounding
      // error (under 0.0001 mm), at most a few gaps
      expect(body.minGap(ribbon, 0.1)).toBeGreaterThan(0.0002);
      expect(body.minGap(ribbon, 0.1)).toBeLessThan(0.002);

      // Booleans clean up the body surface next to the groove within the
      // 0.02 mm tolerance; the gap adds about 0.005 mm under the ribbon
      expect(voids.volume()).toBeLessThan(2.5);

      // Still disjoint after export rounding (3MF 4 decimals, STL float32)
      for (const mode of ['3mf', 'stl'] as const) {
        const roundedBody = ExportRounded(wasm, body, mode);
        const roundedRibbon = ExportRounded(wasm, ribbon, mode);
        const roundedOverlap = roundedBody.intersect(roundedRibbon);

        handles.push(roundedBody, roundedRibbon, roundedOverlap);
        expect(Math.abs(roundedOverlap.volume())).toBeLessThan(1e-12);
      }
      expect(routeBox.min[0]).toBeGreaterThanOrEqual(Math.min(...xs) - 1e-4);
      // The ribbon top is 0.8 mm above the surface at its inner (uphill) edge
      expect(routeBox.max[2]).toBeCloseTo(sampler(19.4, 0) + 0.8, 1);
    } finally {
      for (const handle of handles) {
        handle.delete();
      }
    }
  });

  it.each(frameShapes)(
    '%s: disjoint body, buildings and route with no voids',
    (shape) => {
      const sampler = HillSampler();
      const outline = BuildFrameOutlineMm(shape, 100);
      const route: PlanePoint[] = [
        [-20, -20],
        [20, -20],
        [20, 20],
        [-20, 20],
        [-20, -20],
        [-60, -20],
      ];
      const footprint = BuildRouteFootprint(wasm, route, outline, 1.2);

      if (!footprint) {
        throw new Error('footprint expected');
      }

      // One building away from the route, one the route crosses (x = 20)
      const buildings = BuildBuildingsCutter(
        wasm,
        [
          {
            rings: [
              [
                [-33, -3],
                [-27, -3],
                [-27, 3],
                [-33, 3],
              ],
            ],
            heightM: 30,
            kind: 'landmark',
          },
          {
            rings: [
              [
                [15, -3],
                [25, -3],
                [25, 3],
                [15, 3],
              ],
            ],
            heightM: 30,
            kind: 'landmark',
          },
        ],
        sampler,
        {
          zScale: 0.2,
          cellMm: 1,
          obstacles: footprint,
          profile: nozzleProfiles[0.4],
        },
      );

      if (!buildings) {
        throw new Error('buildings expected');
      }

      const routeCutter = BuildSurfaceCutter(footprint, sampler, {
        bottomOffsetMm: -0.6,
        topOffsetMm: 0.8,
        cellMm: 1,
      });
      const reference = BuildTerrainManifold(wasm, sampler, outline, 1);
      const parts = AssembleParts(
        wasm,
        BuildTerrainManifold(wasm, sampler, outline, 1),
        [
          {
            role: 'buildings',
            cutter: buildings.cutter,
            clearance: buildings.pocket,
          },
          { role: 'route', cutter: routeCutter },
        ],
        outline,
      );
      const handles: Array<{ delete(): void }> = [
        footprint,
        buildings.cutter,
        buildings.pocket,
        routeCutter,
        reference,
        ...parts.map((part) => part.solid),
      ];

      try {
        const [body, houses, ribbon] = parts.map((part) => part.solid);
        const pairs = [
          body.intersect(houses),
          body.intersect(ribbon),
          houses.intersect(ribbon),
        ];
        const joined = body.add(houses).add(ribbon);
        const voids = reference.subtract(joined);

        handles.push(...pairs, joined, voids);
        expect(parts.map((part) => part.role)).toEqual([
          'body',
          'buildings',
          'route',
        ]);
        expect(body.genus()).toBe(0);

        for (const solid of [body, houses, ribbon]) {
          expect(solid.status()).toBe('NoError');
          expect(IsClosed(solid)).toBe(true);
        }

        for (const overlap of pairs) {
          expect(Math.abs(overlap.volume())).toBeLessThan(1e-12);
        }

        expect(voids.volume()).toBeLessThan(2.5);
        expect(buildings.count).toBe(2);

        // The hairline gaps keep every pair apart after export rounding
        for (const mode of ['3mf', 'stl'] as const) {
          const rounded = [body, houses, ribbon].map((solid) =>
            ExportRounded(wasm, solid, mode),
          );
          const overlaps = [
            rounded[0].intersect(rounded[1]),
            rounded[0].intersect(rounded[2]),
            rounded[1].intersect(rounded[2]),
          ];

          handles.push(...rounded, ...overlaps);

          for (const overlap of overlaps) {
            expect(Math.abs(overlap.volume())).toBeLessThan(1e-12);
          }
        }
      } finally {
        for (const handle of handles) {
          handle.delete();
        }
      }
    },
  );

  it('does not cut a building that rises far above the body', () => {
    const sampler = HillSampler();
    const outline = BuildFrameOutlineMm('square', 100);
    const body = BuildTerrainManifold(wasm, sampler, outline, 1);
    const bodyTop = body.boundingBox().max[2];
    const buildings = BuildBuildingsCutter(
      wasm,
      [
        {
          rings: [
            [
              [-3, -3],
              [3, -3],
              [3, 3],
              [-3, 3],
            ],
          ],
          heightM: 1000,
          kind: 'landmark',
        },
      ],
      sampler,
      { zScale: 1, cellMm: 1, obstacles: null, profile: nozzleProfiles[0.4] },
    );

    if (!buildings) {
      throw new Error('buildings expected');
    }

    const cutterTop = buildings.cutter.boundingBox().max[2];
    const parts = AssembleParts(
      wasm,
      body,
      [
        {
          role: 'buildings',
          cutter: buildings.cutter,
          clearance: buildings.pocket,
        },
      ],
      outline,
    );

    try {
      // Hilltop building clamped to 20 mm: its roof is above the old trim height
      expect(cutterTop).toBeGreaterThan(bodyTop + 15);
      expect(parts[1].solid.boundingBox().max[2]).toBeCloseTo(cutterTop, 6);
    } finally {
      buildings.cutter.delete();
      buildings.pocket.delete();
      parts.forEach((part) => part.solid.delete());
    }
  });

  it('drops sliver pieces and keeps real ones', () => {
    const scope = new WasmScope();

    try {
      const big = scope.Track(wasm.Manifold.cube([10, 10, 10]));
      const small = scope.Track(
        wasm.Manifold.cube([1, 1, 1]).translate(20, 0, 0),
      );
      const sliver = scope.Track(
        wasm.Manifold.cube([0.01, 0.01, 0.001]).translate(-5, 0, 0),
      );
      const solid = scope.Track(wasm.Manifold.compose([big, small, sliver]));
      const cleaned = DropSlivers(wasm, scope, solid);
      const pieces = cleaned.decompose().map((piece) => scope.Track(piece));

      expect(pieces.length).toBe(2);
      expect(cleaned.volume()).toBeCloseTo(1001, 6);

      const single = scope.Track(wasm.Manifold.cube([1, 1, 1]));

      expect(DropSlivers(wasm, scope, single)).toBe(single);
    } finally {
      scope.Dispose();
    }
  });

  it('keeps only the largest piece of the body', () => {
    const scope = new WasmScope();

    try {
      const big = scope.Track(wasm.Manifold.cube([10, 10, 10]));
      const fragment = scope.Track(
        wasm.Manifold.cube([1, 1, 1]).translate(20, 0, 0),
      );
      const solid = scope.Track(wasm.Manifold.compose([big, fragment]));
      const cleaned = KeepLargestPiece(wasm, scope, solid);

      expect(cleaned.decompose().length).toBe(1);
      expect(cleaned.volume()).toBeCloseTo(1000, 6);
      expect(KeepLargestPiece(wasm, scope, big)).toBe(big);
    } finally {
      scope.Dispose();
    }
  });

  it('rebuilds away a degenerate through-hole but keeps a real one', () => {
    const scope = new WasmScope();

    try {
      const cube = scope.Track(wasm.Manifold.cube([10, 10, 10]));
      const Holed = (width: number) =>
        scope.Track(
          cube.subtract(
            scope.Track(wasm.Manifold.cube([width, 4, 20]).translate(5, 3, -5)),
          ),
        );
      const degenerate = Holed(1e-7);
      const real = Holed(0.1);

      expect(degenerate.genus()).toBe(1);
      expect(scope.Track(RebuildFromMesh(wasm, degenerate)).genus()).toBe(0);
      expect(scope.Track(RebuildFromMesh(wasm, real)).genus()).toBe(1);
    } finally {
      scope.Dispose();
    }
  });

  it('returns the body alone when there are no claims', () => {
    const outline = BuildFrameOutlineMm('square', 100);
    const parts = AssembleParts(
      wasm,
      BuildTerrainManifold(wasm, HillSampler(), outline, 1),
      [],
      outline,
    );

    try {
      expect(parts.map((part) => part.role)).toEqual(['body']);
    } finally {
      parts.forEach((part) => part.solid.delete());
    }
  });
});

describe('narrow route widths', () => {
  let wasm: ManifoldToplevel;
  const square = BuildFrameOutlineMm('square', 100);

  beforeAll(async () => {
    wasm = await LoadManifold();
  });

  /**
   * Footprint area of a path (0 when nothing is left); deletes the footprint.
   */
  function FootprintArea(path: PlanePoint[], widthMm: number): number {
    const footprint = BuildRouteFootprint(wasm, path, square, widthMm);

    try {
      return footprint?.area() ?? 0;
    } finally {
      footprint?.delete();
    }
  }

  it.each([
    [0.4, 0.16],
    [0.8, 0.32],
    [1.2, 0.4],
    [2, 0.4],
  ])('cleanup radii at %f mm: close 0.4, open %f', (widthMm, openRadius) => {
    const radii = RouteCleanupRadii(widthMm);

    expect(radii.closeRadius).toBeCloseTo(0.4, 9);
    expect(radii.openRadius).toBeCloseTo(openRadius, 9);
  });

  it('keeps a 0.4 mm ribbon', () => {
    const footprint = BuildRouteFootprint(
      wasm,
      [
        [-20, 0],
        [20, 0],
      ],
      square,
      0.4,
    );

    try {
      expect(footprint?.area()).toBeCloseTo(40 * 0.4 + Math.PI * 0.04, 1);
      expect(footprint?.bounds().max[1]).toBeCloseTo(0.2, 2);
    } finally {
      footprint?.delete();
    }
  });

  it.each([0.4, 0.8, 1.2, 2])(
    'keeps a %f mm ribbon at its narrowest direction',
    (widthMm) => {
      const angle = Math.PI / 16;
      const length = 30;

      // 16-segment caps are narrowest at 11.25 degrees
      const area = FootprintArea(
        [
          [0, 0],
          [length * Math.cos(angle), length * Math.sin(angle)],
        ],
        widthMm,
      );

      expect(area).toBeGreaterThan(0.95 * length * widthMm);
    },
  );

  it('fills gaps under 0.8 mm between 0.4 mm passes, not wider ones', () => {
    const OutAndBack = (gapMm: number): PlanePoint[] => [
      [-20, 0],
      [20, 0],
      [20, gapMm],
      [-20, gapMm],
    ];

    expect(FootprintArea(OutAndBack(1.0), 0.4)).toBeGreaterThan(50);
    expect(FootprintArea(OutAndBack(1.3), 0.4)).toBeLessThan(40);
  });

  it('handles a 0.4 mm ribbon at the frame edge', () => {
    const AlongY = (y: number): PlanePoint[] => [
      [-40, y],
      [40, y],
    ];
    const inside = BuildRouteFootprint(wasm, AlongY(49.7), square, 0.4);

    try {
      expect(inside).not.toBeNull();
      expect(inside?.bounds().max[1]).toBeLessThanOrEqual(50.1 + 1e-6);
    } finally {
      inside?.delete();
    }

    expect(BuildRouteFootprint(wasm, AlongY(50.15), square, 0.4)).toBeNull();
    expect(BuildRouteFootprint(wasm, AlongY(50), square, 0.4)).toBeNull();
  });

  it('assembles a disjoint 0.4 mm route part', () => {
    const sampler = HillSampler();
    const footprint = BuildRouteFootprint(
      wasm,
      [
        [-20, -20],
        [20, -20],
        [20, 20],
        [-20, 20],
        [-20, -20],
      ],
      square,
      0.4,
    );

    if (!footprint) {
      throw new Error('footprint expected');
    }

    const cutter = BuildSurfaceCutter(footprint, sampler, {
      bottomOffsetMm: -0.6,
      topOffsetMm: 0.8,
      cellMm: 1,
    });
    const parts = AssembleParts(
      wasm,
      BuildTerrainManifold(wasm, sampler, square, 1),
      [{ role: 'route', cutter }],
      square,
    );
    const handles: Array<{ delete(): void }> = [
      footprint,
      cutter,
      ...parts.map((part) => part.solid),
    ];

    try {
      const [body, ribbon] = parts.map((part) => part.solid);
      const overlap = body.intersect(ribbon);

      handles.push(overlap);
      expect(parts.map((part) => part.role)).toEqual(['body', 'route']);

      // The ribbon keeps its full 0.4 mm width (loop centerline at +-20)
      expect(ribbon.boundingBox().max[1]).toBeCloseTo(20.2, 2);
      expect(body.status()).toBe('NoError');
      expect(body.genus()).toBe(0);
      expect(ribbon.status()).toBe('NoError');
      expect(IsClosed(body)).toBe(true);
      expect(IsClosed(ribbon)).toBe(true);
      expect(overlap.volume()).toBeLessThan(1e-3);
    } finally {
      for (const handle of handles) {
        handle.delete();
      }
    }
  });
});

describe('magnet holes with the color parts (P6)', () => {
  let wasm: ManifoldToplevel;

  beforeAll(async () => {
    wasm = await LoadManifold();
  });

  it.each(frameShapes)(
    '%s: holes stay under the roof of a color cap and the route',
    (shape) => {
      const scope = new WasmScope();

      try {
        const sampler = HillSampler();
        const outline = BuildFrameOutlineMm(shape, 100);
        const body = BuildTerrainManifold(wasm, sampler, outline, 1);
        const floor = scope.Track(BuildCapFloor(wasm, sampler, outline, 1));
        const region = scope.Track(
          wasm.CrossSection.ofPolygons([
            [
              [-40, -40],
              [40, -40],
              [40, 40],
              [-40, 40],
            ],
          ]),
        );
        const cap = BuildColorCap(wasm, region, body, floor);
        const footprint = BuildRouteFootprint(
          wasm,
          [
            [-30, 10],
            [30, 10],
          ],
          outline,
          1.2,
        );

        if (!cap || !footprint) {
          throw new Error('cap and route expected');
        }

        scope.Track(footprint);

        const parts = AssembleParts(
          wasm,
          body,
          [
            {
              role: 'water',
              cutter: scope.Track(cap.cutter),
              clearance: scope.Track(cap.clearance),
            },
            {
              role: 'route',
              cutter: scope.Track(
                BuildSurfaceCutter(footprint, sampler, {
                  bottomOffsetMm: -0.6,
                  topOffsetMm: 0.8,
                  cellMm: 1,
                }),
              ),
            },
          ],
          outline,
        );

        parts.forEach((part) => scope.Track(part.solid));

        const [assembledBody, ...others] = parts;
        const drilled = scope.Track(
          CutMagnetHoles(
            wasm,
            assembledBody.solid,
            BuildBaseLayout(shape, 100).holes,
          ),
        );

        expect(drilled.status()).toBe('NoError');
        expect(drilled.genus()).toBe(0);
        expect(IsClosed(drilled)).toBe(true);

        for (const part of others) {
          expect(() => CheckMagnetRoof(part.role, part.solid)).not.toThrow();

          const overlap = scope.Track(drilled.intersect(part.solid));

          expect(Math.abs(overlap.volume())).toBeLessThan(1e-12);
        }
      } finally {
        scope.Dispose();
      }
    },
    30_000,
  );
});
