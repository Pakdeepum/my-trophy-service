import {
  BuildFrameOutlineMm,
  BuildOutlineHalfPlanes,
  IsInsideOutline,
} from '@app/common';
import {
  baseGeometry,
  frameShapes,
  frameSizesMm,
  generationLimits,
  magnetGeometry,
} from '@app/contracts';
import type { ManifoldToplevel } from 'manifold-3d';
import { LoadManifold } from '../manifold/manifold.service.js';
import { BuildBaseLayout } from './base-layout.js';
import { BuildTextSection } from './base-text.js';
import { LayoutStrokeText, strokeGlyphs } from './stroke-glyphs.js';

describe('LayoutStrokeText', () => {
  it('has a glyph for every character of the base text and no others needed', () => {
    for (const character of baseGeometry.text) {
      expect(strokeGlyphs[character]).toBeDefined();
    }
  });

  it('places glyphs left to right and rejects unknown characters', () => {
    const { width } = LayoutStrokeText('To');

    expect(width).toBeCloseTo(0.7 + 0.35 + 0.6, 9);
    expect(() => LayoutStrokeText('Ma')).toThrow();
  });
});

describe('BuildTextSection', () => {
  let wasm: ManifoldToplevel;

  beforeAll(async () => {
    wasm = await LoadManifold();
  });

  /**
   * Text outline of the base for a size, on the layout center.
   */
  function BaseText(shape: (typeof frameShapes)[number], sizeMm: number) {
    return BuildTextSection(
      wasm,
      baseGeometry.text,
      baseGeometry.textCapRatio * sizeMm,
      baseGeometry.textCapRatio * baseGeometry.textStrokeRatio * sizeMm,
      BuildBaseLayout(shape, sizeMm).center,
    );
  }

  it('draws every stroke at least the minimum feature wide', () => {
    const text = BaseText('square', 100);
    const half = generationLimits.minFeatureMm / 2 - 0.001;
    const opened = text.offset(-half, 'Round').offset(half, 'Round');

    try {
      expect(opened.area()).toBeGreaterThan(0.98 * text.area());
    } finally {
      text.delete();
      opened.delete();
    }
  });

  it('centers the text on the layout center', () => {
    const text = BaseText('pentagon', 150);
    const center = BuildBaseLayout('pentagon', 150).center;

    try {
      const { min, max } = text.bounds();

      expect((min[0] + max[0]) / 2).toBeCloseTo(center[0], 1);
      expect((min[1] + max[1]) / 2).toBeCloseTo(center[1], 1);
      expect(max[1] - min[1]).toBeCloseTo(
        1.35 * 9 + baseGeometry.textStrokeRatio * 9,
        1,
      );
    } finally {
      text.delete();
    }
  });

  it('stays inside the pocket and clear of the magnet holes, for every shape and size', () => {
    for (const shape of frameShapes) {
      for (const sizeMm of frameSizesMm) {
        const text = BaseText(shape, sizeMm);
        const planes = BuildOutlineHalfPlanes(BuildFrameOutlineMm(shape, sizeMm));
        const { holes } = BuildBaseLayout(shape, sizeMm);

        try {
          const { min, max } = text.bounds();
          const corners = [
            [min[0], min[1]],
            [max[0], min[1]],
            [max[0], max[1]],
            [min[0], max[1]],
          ];

          for (const [x, y] of corners) {
            expect(IsInsideOutline(planes, x, y, -5)).toBe(true);
          }

          // Distance from each hole edge to the text box
          for (const [hx, hy] of holes) {
            const dx = Math.max(min[0] - hx, 0, hx - max[0]);
            const dy = Math.max(min[1] - hy, 0, hy - max[1]);

            expect(
              Math.hypot(dx, dy) - magnetGeometry.holeDiameterMm / 2,
            ).toBeGreaterThan(5);
          }
        } finally {
          text.delete();
        }
      }
    }
  });
});
