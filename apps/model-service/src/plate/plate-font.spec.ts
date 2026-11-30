import { LoadManifold, type PlanePoint } from '@app/common';
import { plateCharacters, plateFont, plateLineHeightMm } from '@app/contracts';
import type { CrossSection, ManifoldToplevel } from 'manifold-3d';
import { GlyphExtentX, LayoutPlateLine, plateGlyphs } from './plate-font.js';
import {
  BuildPlateTextSection,
  BuildStrokeInk,
  plateTextCloseMm,
} from './plate-text.js';

/**
 * Number of outer outlines (pieces) and holes of a section, from the signs
 * of its contour areas.
 */
function CountTopology(section: CrossSection): {
  pieces: number;
  holes: number;
} {
  let pieces = 0;
  let holes = 0;

  for (const contour of section.toPolygons()) {
    let twiceArea = 0;

    for (let index = 0; index < contour.length; index++) {
      const [x1, y1] = contour[index];
      const [x2, y2] = contour[(index + 1) % contour.length];

      twiceArea += x1 * y2 - x2 * y1;
    }

    if (twiceArea > 0) {
      pieces++;
    } else {
      holes++;
    }
  }

  return { pieces, holes };
}

/**
 * Stroke centerlines of one glyph, laid out in its cell.
 */
function GlyphStrokes(character: string): PlanePoint[][] {
  return LayoutPlateLine(character).strokes;
}

describe('plate font', () => {
  let wasm: ManifoldToplevel;
  const printable = Array.from(plateCharacters).filter(
    (character) => character !== ' ',
  );

  beforeAll(async () => {
    wasm = await LoadManifold();
  });

  it('has a glyph for exactly the plate characters', () => {
    expect(Object.keys(plateGlyphs).sort()).toEqual(
      Array.from(plateCharacters).sort(),
    );
    expect(new Set(plateCharacters).size).toBe(plateCharacters.length);
  });

  it('keeps every glyph inside its cell and the line height', () => {
    const halfStroke = plateFont.strokeMm / 2;

    for (const character of printable) {
      const glyph = plateGlyphs[character];
      const extent = GlyphExtentX(glyph);
      const ys = glyph.flat().map((point) => point[1]);

      expect(extent, character).not.toBeNull();

      // At least 0.6 mm of air to the next cell's widest glyph
      expect(extent![1] - extent![0], character).toBeLessThanOrEqual(
        plateFont.advanceMm - plateFont.strokeMm - 0.6 + 1e-9,
      );
      expect(Math.min(...ys), character).toBeGreaterThanOrEqual(
        -plateFont.descenderMm - 1e-9,
      );
      expect(Math.max(...ys), character).toBeLessThanOrEqual(
        plateFont.capHeightMm + 1e-9,
      );
    }

    expect(
      plateFont.capHeightMm + plateFont.descenderMm + 2 * halfStroke,
    ).toBeCloseTo(plateLineHeightMm, 9);
    expect(plateLineHeightMm).toBeCloseTo(6, 9);
  });

  it('prints no stroke narrower than 0.8 mm', () => {
    // An opening just under the stroke radius removes any thinner part: a
    // 0.6 mm wide piece 1 mm long would lose about 0.6 mm². Round ends only
    // lose their polygon slivers (under 0.02 mm² per glyph).
    const radius = plateFont.strokeMm / 2 - 0.01;

    for (const character of printable) {
      const ink = BuildPlateTextSection(wasm, GlyphStrokes(character));
      const shrunk = ink.offset(-radius, 'Round', 2, 64);
      const opened = shrunk.offset(radius, 'Round', 2, 64);

      expect(ink.area() - opened.area(), character).toBeLessThan(0.03);
      opened.delete();
      shrunk.delete();
      ink.delete();
    }
  });

  it('keeps every designed gap open (the closing only fills wedges)', () => {
    for (const character of printable) {
      const strokes = GlyphStrokes(character);
      const raw = BuildStrokeInk(wasm, strokes, plateFont.strokeMm, 0);
      const closed = BuildPlateTextSection(wasm, strokes);

      // Same pieces and counters: no gap was bridged, no counter filled
      expect(CountTopology(closed), character).toEqual(CountTopology(raw));

      // Wedge fills stay small: at most about 0.5 mm² (W, M and # have the
      // most sharp joints); a bridged U would add square millimeters
      expect(closed.area() - raw.area(), character).toBeLessThan(0.6);
      raw.delete();
      closed.delete();
    }
  });

  it('fills a wedge narrower than the smallest gap', () => {
    expect(plateTextCloseMm * 2).toBeLessThan(plateFont.minGapMm);
  });

  it('lays out one cell per character, glyphs centered', () => {
    const layout = LayoutPlateLine('A A');
    const xs = layout.strokes.flat().map((point) => point[0]);

    expect(layout.widthMm).toBeCloseTo(3 * plateFont.advanceMm, 9);

    // The two A glyphs are 2 cells apart, centered in their cells
    const first = xs.filter((x) => x < plateFont.advanceMm);
    const second = xs.filter((x) => x > plateFont.advanceMm);

    expect((Math.min(...first) + Math.max(...first)) / 2).toBeCloseTo(
      plateFont.advanceMm / 2,
      9,
    );
    expect(
      (Math.min(...second) + Math.max(...second)) / 2 -
        (Math.min(...first) + Math.max(...first)) / 2,
    ).toBeCloseTo(2 * plateFont.advanceMm, 9);
  });

  it('rejects a character without a glyph', () => {
    expect(() => LayoutPlateLine('Bangkok ๒๕')).toThrow(/No nameplate glyph/);
    expect(() => LayoutPlateLine('constructor')).not.toThrow();
    expect(() => LayoutPlateLine('a_b')).toThrow(/No nameplate glyph/);
  });
});
