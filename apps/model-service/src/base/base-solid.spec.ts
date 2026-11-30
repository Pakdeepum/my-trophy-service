import { BuildFrameOutlineMm, LoadManifold } from '@app/common';
import {
  baseGeometry,
  frameShapes,
  frameSizesMm,
  generationLimits,
} from '@app/contracts';
import type { ManifoldToplevel } from 'manifold-3d';
import { EncodeBinaryStl } from '../export/stl-writer.js';
import { BuildBaseLayout } from './base-layout.js';
import {
  BuildBaseManifold,
  BuildBaseMesh,
  BaseMeshCache,
  baseHeightMm,
  basePocketFloorMm,
} from './base-solid.js';
import { CutMagnetHoles } from './magnet-holes.js';

describe('BuildBaseManifold', () => {
  let wasm: ManifoldToplevel;

  beforeAll(async () => {
    wasm = await LoadManifold();
  });

  it('stacks a 6.4 mm floor and a 4 mm pocket', () => {
    expect(basePocketFloorMm).toBeCloseTo(6.4, 9);
    expect(baseHeightMm).toBeCloseTo(10.4, 9);
  });

  it.each(frameSizesMm)(
    'builds a valid tray for every shape at %s mm',
    (sizeMm) => {
      for (const shape of frameShapes) {
        const { info } = BuildBaseMesh(wasm, shape, sizeMm);
        const outline = BuildFrameOutlineMm(shape, sizeMm);
        const xs = outline.map((point) => point[0]);
        const grow =
          baseGeometry.pocketClearanceMm + baseGeometry.rimWidthMm[sizeMm];

        expect(info.heightMm).toBeCloseTo(baseHeightMm, 2);
        expect(info.pocketFloorMm).toBeCloseTo(basePocketFloorMm, 2);

        // Width: the outline grown on both sides. Miter corners add more: at
        // most 1.18 x the grow per side (the pentagon's side corners)
        expect(info.widthMm).toBeGreaterThanOrEqual(
          Math.max(...xs) - Math.min(...xs) + 2 * grow - 0.01,
        );
        expect(info.widthMm).toBeLessThan(sizeMm + 2 * grow * 1.18 + 0.01);
      }
    },
    60_000,
  );

  it('gives a 116.6 mm square base at 100 mm', () => {
    const { info } = BuildBaseMesh(wasm, 'square', 100);

    expect(info.widthMm).toBeCloseTo(116.6, 2);
    expect(info.depthMm).toBeCloseTo(116.6, 2);
  });

  it('gives a 229.6 mm square base at 200 mm', () => {
    const { info } = BuildBaseMesh(wasm, 'square', 200);

    expect(info.widthMm).toBeCloseTo(229.6, 2);
    expect(info.depthMm).toBeCloseTo(229.6, 2);
  });

  it('is deterministic, so the per-model STL matches the standalone file', () => {
    const first = BuildBaseMesh(wasm, 'ellipse', 100).mesh;
    const second = BuildBaseMesh(wasm, 'ellipse', 100).mesh;
    const Encode = (mesh: typeof first) =>
      EncodeBinaryStl(mesh.vertProperties, mesh.triVerts, mesh.numProp);

    expect(Buffer.from(Encode(first)).equals(Buffer.from(Encode(second)))).toBe(
      true,
    );
  });

  it('caches one build per shape and size', () => {
    const cache = new BaseMeshCache();

    expect(cache.Get(wasm, 'circle', 100)).toBe(cache.Get(wasm, 'circle', 100));
    expect(cache.Get(wasm, 'circle', 100)).not.toBe(
      cache.Get(wasm, 'circle', 150),
    );
  });

  it('holds a drilled terrain piece in the pocket without overlap', () => {
    for (const shape of frameShapes) {
      const outline = BuildFrameOutlineMm(shape, 100);
      const section = wasm.CrossSection.ofPolygons([outline]);
      const block = section.extrude(generationLimits.minThicknessMm);
      const terrain = CutMagnetHoles(
        wasm,
        block,
        BuildBaseLayout(shape, 100).holes,
      );
      const seated = terrain.translate([0, 0, basePocketFloorMm]);

      // Lifted 1 mm off the floor, the nearest base face is the pocket wall
      const lifted = terrain.translate([0, 0, basePocketFloorMm + 1]);
      const base = BuildBaseManifold(wasm, shape, 100);
      const overlap = base.intersect(seated);

      try {
        expect(overlap.volume()).toBeLessThan(1e-9);
        expect(base.minGap(lifted, 2)).toBeCloseTo(
          baseGeometry.pocketClearanceMm,
          2,
        );
      } finally {
        for (const handle of [
          section,
          block,
          terrain,
          seated,
          lifted,
          base,
          overlap,
        ]) {
          handle.delete();
        }
      }
    }
  }, 60_000);
});
