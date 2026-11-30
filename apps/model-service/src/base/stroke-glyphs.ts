import type { PlanePoint } from '@app/common';

/**
 * One single-stroke glyph in cap-height units: baseline at y = 0, cap height
 * 1, x from 0 to `width` (stroke centerlines). Each stroke is a polyline.
 */
export interface StrokeGlyph {
  width: number;
  strokes: PlanePoint[][];
}

/**
 * Gap between the advance boxes of two glyphs, in cap heights.
 */
export const glyphGap = 0.35;

/**
 * Points along an elliptic arc from `fromDeg` to `toDeg` (either direction),
 * `steps` segments, both ends included.
 */
export function ArcPoints(
  center: PlanePoint,
  radiusX: number,
  radiusY: number,
  fromDeg: number,
  toDeg: number,
  steps: number,
): PlanePoint[] {
  return Array.from({ length: steps + 1 }, (_, index): PlanePoint => {
    const degrees = fromDeg + ((toDeg - fromDeg) * index) / steps;
    const radians = (degrees * Math.PI) / 180;

    return [
      center[0] + radiusX * Math.cos(radians),
      center[1] + radiusY * Math.sin(radians),
    ];
  });
}

// The bowl of `o` and `p`: x from 0 to 0.6, y from 0 to the x-height 0.65
const bowl = ArcPoints([0.3, 0.325], 0.3, 0.325, 0, 360, 24);

/**
 * Hand-made single-stroke glyphs for exactly the characters the base text
 * needs (no font package). Lower case has an x-height of 0.65 and
 * descenders to -0.35.
 */
export const strokeGlyphs: Readonly<Record<string, StrokeGlyph>> = {
  M: {
    width: 0.8,
    strokes: [
      [
        [0, 0],
        [0, 1],
        [0.4, 0.3],
        [0.8, 1],
        [0.8, 0],
      ],
    ],
  },
  y: {
    width: 0.6,
    strokes: [
      [
        [0, 0.65],
        [0.3, 0],
      ],
      [
        [0.6, 0.65],
        [0.3, 0],
        [0.14, -0.35],
      ],
    ],
  },
  T: {
    width: 0.7,
    strokes: [
      [
        [0, 1],
        [0.7, 1],
      ],
      [
        [0.35, 1],
        [0.35, 0],
      ],
    ],
  },
  r: {
    width: 0.45,
    strokes: [
      [
        [0, 0],
        [0, 0.65],
      ],
      ArcPoints([0.3, 0.35], 0.3, 0.3, 180, 60, 8),
    ],
  },
  o: {
    width: 0.6,
    strokes: [bowl],
  },
  p: {
    width: 0.6,
    strokes: [
      [
        [0, 0.65],
        [0, -0.35],
      ],
      bowl,
    ],
  },
  h: {
    width: 0.55,
    strokes: [
      [
        [0, 1],
        [0, 0],
      ],
      [...ArcPoints([0.275, 0.375], 0.275, 0.275, 180, 0, 12), [0.55, 0]],
    ],
  },
  ' ': {
    width: 0.15,
    strokes: [],
  },
};

/**
 * Stroke centerlines of a text line in cap-height units, glyphs placed left
 * to right with `glyphGap` between them, starting at x = 0. Throws for a
 * character without a glyph.
 */
export function LayoutStrokeText(text: string): {
  strokes: PlanePoint[][];
  width: number;
} {
  const strokes: PlanePoint[][] = [];
  let x = 0;

  for (let index = 0; index < text.length; index++) {
    const character = text[index];
    const glyph = strokeGlyphs[character];

    if (!glyph) {
      throw new Error(`No stroke glyph for "${character}"`);
    }

    if (index > 0) {
      x += glyphGap;
    }

    for (const stroke of glyph.strokes) {
      strokes.push(stroke.map(([gx, gy]): PlanePoint => [x + gx, gy]));
    }

    x += glyph.width;
  }

  return { strokes, width: x };
}
