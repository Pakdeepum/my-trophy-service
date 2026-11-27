import type { ModelPartRole } from '@app/contracts';
import type { ManifoldToplevel } from 'manifold-3d';
import { LoadManifold } from '../manifold/manifold.service.js';
import { WasmScope } from '../manifold/wasm-scope.js';
import { MergePartsByFilament } from './part-merge.js';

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
