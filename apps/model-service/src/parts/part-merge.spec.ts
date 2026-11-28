import { LoadManifold, WasmScope } from '@app/common';
import type { ModelPartRole } from '@app/contracts';
import type { ManifoldToplevel } from 'manifold-3d';
import { CombineSameRole, MergePartsByFilament } from './part-merge.js';

describe('CombineSameRole', () => {
  let wasm: ManifoldToplevel;

  beforeAll(async () => {
    wasm = await LoadManifold();
  });

  it('composes parts of one role and keeps the others', () => {
    const scope = new WasmScope();

    try {
      const Cube = (x: number) =>
        scope.Track(wasm.Manifold.cube([1, 1, 1]).translate(x, 0, 0));
      const body = Cube(0);
      const combined = CombineSameRole(wasm, scope, [
        { role: 'body' as ModelPartRole, solid: body },
        { role: 'buildings' as ModelPartRole, solid: Cube(2) },
        { role: 'route' as ModelPartRole, solid: Cube(4) },
        { role: 'buildings' as ModelPartRole, solid: Cube(6) },
      ]);

      expect(
        combined.map((part) => [part.role, Math.round(part.solid.volume())]),
      ).toEqual([
        ['body', 1],
        ['buildings', 2],
        ['route', 1],
      ]);
      expect(combined[0].solid).toBe(body);
    } finally {
      scope.Dispose();
    }
  });
});

describe('MergePartsByFilament', () => {
  let wasm: ManifoldToplevel;

  beforeAll(async () => {
    wasm = await LoadManifold();
  });

  it('merges parts that share a filament and orders them', () => {
    const scope = new WasmScope();
    const filaments: Partial<Record<ModelPartRole, string>> = {
      body: 'beige',
      route: 'beige',
      forest: 'green',
      buildings: 'green',
      water: 'blue',
    };

    try {
      const Cube = (x: number) =>
        scope.Track(wasm.Manifold.cube([1, 1, 1]).translate(x, 0, 0));
      const body = Cube(0);
      const water = Cube(2);
      const merged = MergePartsByFilament(
        wasm,
        scope,
        [
          { role: 'route', members: ['route'], solid: Cube(4) },
          { role: 'buildings', members: ['buildings'], solid: Cube(6) },
          { role: 'body', members: ['body'], solid: body },
          { role: 'forest', members: ['forest', 'green'], solid: Cube(8) },
          { role: 'water', members: ['water'], solid: water },
        ],
        (role) => filaments[role] ?? '',
      );

      expect(
        merged.map((part) => [
          part.role,
          part.members,
          Math.round(part.solid.volume()),
        ]),
      ).toEqual([
        ['body', ['body', 'route'], 2],
        ['water', ['water'], 1],
        ['forest', ['forest', 'green', 'buildings'], 2],
      ]);

      // A part alone keeps its solid
      expect(merged[1].solid).toBe(water);
    } finally {
      scope.Dispose();
    }
  });
});
