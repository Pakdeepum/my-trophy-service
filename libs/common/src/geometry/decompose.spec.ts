import type { PlanePoint } from '../frame-outline.js';
import type { ManifoldToplevel } from 'manifold-3d';
import {
  DecomposeSection,
  DecomposeSolid,
  nativeDecomposeMaxPieces,
} from './decompose.js';
import { LoadManifold } from './manifold.service.js';
import { WasmScope } from './wasm-scope.js';

/**
 * Counter-clockwise square of side `size` at (x, y).
 */
function Square(x: number, y: number, size: number): PlanePoint[] {
  return [
    [x, y],
    [x + size, y],
    [x + size, y + size],
    [x, y + size],
  ];
}

describe('DecomposeSection and DecomposeSolid', () => {
  let wasm: ManifoldToplevel;
  const many = nativeDecomposeMaxPieces + 500;

  beforeAll(async () => {
    wasm = await LoadManifold();
  });

  it('splits more pieces than the native limit, holes kept with their outline', () => {
    const scope = new WasmScope();

    try {
      // Squares of 1 mm in a grid; the first one is 4 mm with a 2 mm hole
      // holding a 1 mm island (its own piece)
      const polygons: PlanePoint[][] = [
        Square(-10, -10, 4),
        Square(-9, -9, 2).reverse(),
        Square(-8.5, -8.5, 1),
      ];

      for (let index = 0; index < many; index++) {
        polygons.push(Square((index % 50) * 2, Math.floor(index / 50) * 2, 1));
      }

      const section = scope.Track(wasm.CrossSection.ofPolygons(polygons));
      const pieces = DecomposeSection(wasm, section).map((piece) =>
        scope.Track(piece),
      );
      const areas = pieces.map((piece) => piece.area()).sort((a, b) => b - a);

      expect(pieces).toHaveLength(many + 2);
      expect(areas[0]).toBeCloseTo(16 - 4, 9);
      expect(areas.slice(1).every((area) => Math.abs(area - 1) < 1e-9)).toBe(
        true,
      );
    } finally {
      scope.Dispose();
    }
  });

  it('uses the native split for a few pieces', () => {
    const scope = new WasmScope();

    try {
      const section = scope.Track(
        wasm.CrossSection.ofPolygons([Square(0, 0, 1), Square(3, 0, 2)]),
      );
      const pieces = DecomposeSection(wasm, section).map((piece) =>
        scope.Track(piece),
      );

      expect(pieces.map((piece) => piece.area()).sort()).toEqual([1, 4]);
    } finally {
      scope.Dispose();
    }
  });

  it('splits a solid of more pieces than the native limit', () => {
    const scope = new WasmScope();

    try {
      const cubes = Array.from({ length: many }, (_, index) =>
        scope.Track(
          wasm.Manifold.cube([1, 1, 1]).translate(
            (index % 50) * 2,
            Math.floor(index / 50) * 2,
            0,
          ),
        ),
      );
      const solid = scope.Track(wasm.Manifold.compose(cubes));
      const pieces = DecomposeSolid(wasm, solid).map((piece) =>
        scope.Track(piece),
      );

      expect(pieces).toHaveLength(many);
      expect(
        pieces.every(
          (piece) => piece.genus() === 0 && Math.abs(piece.volume() - 1) < 1e-6,
        ),
      ).toBe(true);
    } finally {
      scope.Dispose();
    }
  });
});
