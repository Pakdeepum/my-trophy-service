import type { PlanePoint } from '@app/common';
import { plateFont } from '@app/contracts';
import { ArcPoints } from '../base/stroke-glyphs.js';

/**
 * One glyph of the nameplate font: stroke centerlines in mm, baseline at
 * y = 0. A stroke of one point is a dot.
 */
export type PlateGlyph = PlanePoint[][];

// Centerline heights (mm above the baseline)
const capY = plateFont.capHeightMm;
const xY = plateFont.xHeightMm;
const descY = -plateFont.descenderMm;
const capMidY = capY / 2;
const xMidY = xY / 2;

// Largest angle of one arc segment (degrees)
const arcStepDeg = 10;

/**
 * Points along an elliptic arc (mm) from `fromDeg` to `toDeg`, either
 * direction, one segment per 10 degrees or less, both ends included.
 */
function Arc(
  centerX: number,
  centerY: number,
  radiusX: number,
  radiusY: number,
  fromDeg: number,
  toDeg: number,
): PlanePoint[] {
  const steps = Math.max(1, Math.ceil(Math.abs(toDeg - fromDeg) / arcStepDeg));

  return ArcPoints([centerX, centerY], radiusX, radiusY, fromDeg, toDeg, steps);
}

// Lower case bowl (o, a, b, d, g, p, q): the full x-height, 1.8 mm wide
const bowl = Arc(0.9, xMidY, 0.9, xMidY, 0, 360);

// Upper P, R and B: the top bowl from the cap line down to the middle
const upperBowl = (rightX: number, radiusX: number): PlanePoint[] => [
  [0, capY],
  [rightX, capY],
  ...Arc(rightX, (capY + capMidY) / 2, radiusX, capMidY / 2, 90, -90),
  [0, capMidY],
];

/**
 * Hand-made single-stroke glyphs of the nameplate (no font package), for
 * exactly `plateCharacters`. Drawn for a 0.8 mm stroke: strokes that do not
 * join keep their centerlines at least 1.3 mm apart (a 0.5 mm gap). Upper
 * case and digits are 3.9 mm tall, lower case 2.6 mm with ascenders to
 * 3.9 mm and descenders to -1.3 mm. Glyphs are at most 2.6 mm wide
 * (centerlines) and are centered in their cell when laid out.
 */
export const plateGlyphs: Readonly<Record<string, PlateGlyph>> = {
  A: [
    [
      [0, 0],
      [0.75, capY],
      [1.45, capY],
      [2.2, 0],
    ],
    [
      [0.25, 1.3],
      [1.95, 1.3],
    ],
  ],
  B: [
    [
      [0, 0],
      [0, capY],
    ],
    upperBowl(1.3, 0.85),
    [
      [0, capMidY],
      [1.35, capMidY],
      ...Arc(1.35, capMidY / 2, 0.85, capMidY / 2, 90, -90),
      [0, 0],
    ],
  ],
  C: [Arc(1.1, capMidY, 1.1, capMidY, 45, 315)],
  D: [
    [
      [0, 0],
      [0, capY],
    ],
    [
      [0, capY],
      [0.9, capY],
      ...Arc(0.9, capMidY, 1.3, capMidY, 90, -90),
      [0, 0],
    ],
  ],
  E: [
    [
      [2, capY],
      [0, capY],
      [0, 0],
      [2, 0],
    ],
    [
      [0, capMidY],
      [1.7, capMidY],
    ],
  ],
  F: [
    [
      [2, capY],
      [0, capY],
      [0, 0],
    ],
    [
      [0, capMidY],
      [1.7, capMidY],
    ],
  ],
  G: [[...Arc(1.1, capMidY, 1.1, capMidY, 45, 360), [1.3, capMidY]]],
  H: [
    [
      [0, 0],
      [0, capY],
    ],
    [
      [2.2, 0],
      [2.2, capY],
    ],
    [
      [0, capMidY],
      [2.2, capMidY],
    ],
  ],
  // A plain bar; l has a tail and 1 a flag, so the three read apart
  I: [
    [
      [1.1, 0],
      [1.1, capY],
    ],
  ],
  J: [[[1.8, capY], [1.8, 0.9], ...Arc(0.9, 0.9, 0.9, 0.9, 0, -180)]],
  K: [
    [
      [0, 0],
      [0, capY],
    ],
    [
      [2.2, capY],
      [0, 1.3],
    ],
    [
      [0.75, 1.3 + (0.75 * 2.6) / 2.2],
      [2.2, 0],
    ],
  ],
  L: [
    [
      [0, capY],
      [0, 0],
      [2, 0],
    ],
  ],
  M: [
    [
      [0, 0],
      [0, capY],
      [1.3, 1.3],
      [2.6, capY],
      [2.6, 0],
    ],
  ],
  N: [
    [
      [0, 0],
      [0, capY],
      [2.2, 0],
      [2.2, capY],
    ],
  ],
  // Wider than the digit 0 (1.8 mm), so the two read apart
  O: [Arc(1.3, capMidY, 1.3, capMidY, 0, 360)],
  P: [
    [
      [0, 0],
      [0, capY],
    ],
    upperBowl(1.3, 0.9),
  ],
  Q: [
    Arc(1.3, capMidY, 1.3, capMidY, 0, 360),
    [
      [1.7, 0.9],
      [2.6, -0.4],
    ],
  ],
  R: [
    [
      [0, 0],
      [0, capY],
    ],
    upperBowl(1.3, 0.9),
    [
      [1.1, capMidY],
      [2.2, 0],
    ],
  ],
  S: [
    [
      ...Arc(1.1, (capY + capMidY) / 2, 1, capMidY / 2, 30, 270),
      ...Arc(1.1, capMidY / 2, 1, capMidY / 2, 90, -150),
    ],
  ],
  T: [
    [
      [0, capY],
      [2.2, capY],
    ],
    [
      [1.1, capY],
      [1.1, 0],
    ],
  ],
  U: [[[0, capY], [0, 1.1], ...Arc(1.1, 1.1, 1.1, 1.1, 180, 360), [2.2, capY]]],
  V: [
    [
      [0, capY],
      [1.1, 0],
      [2.2, capY],
    ],
  ],
  W: [
    [
      [0, capY],
      [0.65, 0],
      [1.3, 2.6],
      [1.95, 0],
      [2.6, capY],
    ],
  ],
  X: [
    [
      [0, 0],
      [2.2, capY],
    ],
    [
      [0, capY],
      [2.2, 0],
    ],
  ],
  Y: [
    [
      [0, capY],
      [1.1, 1.8],
      [2.2, capY],
    ],
    [
      [1.1, 1.8],
      [1.1, 0],
    ],
  ],
  Z: [
    [
      [0, capY],
      [2.2, capY],
      [0, 0],
      [2.2, 0],
    ],
  ],
  // Double-story a: a flat-ended hook over a bowl whose top is 1.3 mm under
  // the hook (the 0.5 mm gap)
  a: [
    [[0.3, xY], [1.15, xY], ...Arc(1.15, 1.95, 0.65, 0.65, 90, 0), [1.8, 0]],
    [
      [1.8, xMidY],
      [0.65, xMidY],
      ...Arc(0.65, 0.65, 0.65, 0.65, 90, 270),
      [1.8, 0],
    ],
  ],
  b: [
    [
      [0, capY],
      [0, 0],
    ],
    bowl,
  ],
  c: [Arc(0.9, xMidY, 0.9, xMidY, 50, 310)],
  d: [
    bowl,
    [
      [1.8, capY],
      [1.8, 0],
    ],
  ],
  e: [
    [
      [0, xMidY],
      [1.8, xMidY],
      ...Arc(0.9, xMidY, 0.9, xMidY, 0, 270),
      [1.6, 0],
    ],
  ],
  f: [
    [
      [0.65, 0],
      [0.65, 3.25],
      ...Arc(1.3, 3.25, 0.65, 0.65, 180, 90),
      [1.9, capY],
    ],
    [
      [0, xY],
      [1.3, xY],
    ],
  ],
  g: [
    bowl,
    [[1.8, xY], [1.8, -0.4], ...Arc(0.9, -0.4, 0.9, 0.9, 0, -90), [0.2, descY]],
  ],
  h: [
    [
      [0, capY],
      [0, 0],
    ],
    [...Arc(0.9, 1.7, 0.9, 0.9, 180, 0), [1.8, 0]],
  ],
  i: [
    [
      [0.9, 0],
      [0.9, xY],
    ],
    [[0.9, capY]],
  ],
  j: [
    [[1.2, xY], [1.2, -0.6], ...Arc(0.5, -0.6, 0.7, 0.7, 0, -180)],
    [[1.2, capY]],
  ],
  k: [
    [
      [0, capY],
      [0, 0],
    ],
    [
      [1.7, xY],
      [0, 1],
    ],
    [
      [0.6, 1 + (0.6 * 1.6) / 1.7],
      [1.8, 0],
    ],
  ],
  // A bar with a tail to the right, unlike I (plain bar)
  l: [
    [[0.6, capY], [0.6, 0.6], ...Arc(1.2, 0.6, 0.6, 0.6, 180, 270), [1.5, 0]],
  ],
  m: [
    [
      [0, 0],
      [0, xY],
    ],
    [...Arc(0.65, 1.95, 0.65, 0.65, 180, 0), [1.3, 0]],
    [...Arc(1.95, 1.95, 0.65, 0.65, 180, 0), [2.6, 0]],
  ],
  n: [
    [
      [0, 0],
      [0, xY],
    ],
    [...Arc(0.9, 1.7, 0.9, 0.9, 180, 0), [1.8, 0]],
  ],
  o: [bowl],
  p: [
    [
      [0, xY],
      [0, descY],
    ],
    bowl,
  ],
  q: [
    bowl,
    [
      [1.8, xY],
      [1.8, descY],
    ],
  ],
  r: [
    [
      [0, 0],
      [0, xY],
    ],
    Arc(0.9, 1.7, 0.9, 0.9, 180, 45),
  ],
  s: [
    [
      [1.6, xY],
      [0.9, xY],
      ...Arc(0.9, (xY + xMidY) / 2, 0.85, xMidY / 2, 90, 270),
      ...Arc(0.9, xMidY / 2, 0.85, xMidY / 2, 90, -90),
      [0.2, 0],
    ],
  ],
  t: [
    [[0.6, 3.4], [0.6, 0.6], ...Arc(1.2, 0.6, 0.6, 0.6, 180, 270), [1.7, 0]],
    [
      [0, xY],
      [1.6, xY],
    ],
  ],
  u: [
    [[0, xY], [0, 0.9], ...Arc(0.9, 0.9, 0.9, 0.9, 180, 360)],
    [
      [1.8, xY],
      [1.8, 0],
    ],
  ],
  v: [
    [
      [0, xY],
      [0.9, 0],
      [1.8, xY],
    ],
  ],
  w: [
    [
      [0, xY],
      [0.65, 0],
      [1.3, 1.95],
      [1.95, 0],
      [2.6, xY],
    ],
  ],
  x: [
    [
      [0, 0],
      [1.8, xY],
    ],
    [
      [0, xY],
      [1.8, 0],
    ],
  ],
  y: [
    [
      [0, xY],
      [0.9, 0],
    ],
    [
      [1.8, xY],
      [0.45, descY],
    ],
  ],
  z: [
    [
      [0, xY],
      [1.8, xY],
      [0, 0],
      [1.8, 0],
    ],
  ],
  '0': [Arc(0.9, capMidY, 0.9, capMidY, 0, 360)],
  '1': [
    [
      [-0.2, 3],
      [1.1, capY],
      [1.1, 0],
    ],
  ],
  '2': [[...Arc(1, 2.9, 1, 1, 150, -20), [0, 0], [2, 0]]],
  '3': [
    [...Arc(1, 2.95, 0.95, 0.95, 150, -90), ...Arc(1, 1, 1, 1, 90, -150)],
    [
      [0.5, 2],
      [1, 2],
    ],
  ],
  '4': [
    [
      [0.2, capY],
      [0, 1.1],
      [2.2, 1.1],
    ],
    [
      [1.6, xY],
      [1.6, 0],
    ],
  ],
  '5': [
    [
      [1.9, capY],
      [0.2, capY],
      [0.1, 2.1],
      [1, 2.1],
      ...Arc(1, 1.05, 1.05, 1.05, 90, -140),
    ],
  ],
  '6': [[...Arc(1, 2.9, 1, 1, 45, 180), [0, 1]], Arc(1, 1, 1, 1, 0, 360)],
  '7': [
    [
      [0, capY],
      [2, capY],
      [0.6, 0],
    ],
  ],
  '8': [Arc(1, 2.95, 0.95, 0.95, 0, 360), Arc(1, 1, 1, 1, 0, 360)],
  '9': [
    Arc(1, 2.9, 1, 1, 0, 360),
    [[2, 2.9], [2, 1], ...Arc(1, 1, 1, 1, 0, -135)],
  ],
  ' ': [],
  '.': [[[0.9, 0]]],
  ',': [
    [
      [1, 0.2],
      [0.6, -0.8],
    ],
  ],
  ':': [[[0.9, 0]], [[0.9, xY]]],
  '-': [
    [
      [0.3, 1.5],
      [1.9, 1.5],
    ],
  ],
  '/': [
    [
      [0.1, 0],
      [2.1, capY],
    ],
  ],
  '&': [
    [
      [2.2, 0],
      ...Arc(1.05, 3.15, 0.75, 0.75, 220, -40),
      ...Arc(0.95, 0.95, 0.95, 0.95, 150, 380),
    ],
  ],
  "'": [
    [
      [1.1, capY],
      [1.1, 2.9],
    ],
  ],
  '!': [
    [
      [1.1, capY],
      [1.1, 1.3],
    ],
    [[1.1, 0]],
  ],
  '(': [Arc(1.9, 1.3, 1.2, 2.6, 120, 240)],
  ')': [Arc(0.3, 1.3, 1.2, 2.6, 60, -60)],
  '#': [
    [
      [0.5, 0],
      [0.5, 3.6],
    ],
    [
      [1.8, 0],
      [1.8, 3.6],
    ],
    [
      [-0.1, 1],
      [2.4, 1],
    ],
    [
      [-0.1, 2.6],
      [2.4, 2.6],
    ],
  ],
};

/**
 * Horizontal extent (min and max x, mm) of a glyph's centerlines, or null
 * for a glyph without strokes (the space).
 */
export function GlyphExtentX(glyph: PlateGlyph): [number, number] | null {
  const xs = glyph.flat().map((point) => point[0]);

  if (xs.length === 0) {
    return null;
  }

  return [Math.min(...xs), Math.max(...xs)];
}

/**
 * Stroke centerlines (mm) of one text line in the nameplate font: one cell
 * of `plateFont.advanceMm` per character from x = 0, each glyph centered in
 * its cell, baseline at y = 0. Throws for a character without a glyph.
 */
export function LayoutPlateLine(text: string): {
  strokes: PlanePoint[][];
  widthMm: number;
} {
  const strokes: PlanePoint[][] = [];
  const advance = plateFont.advanceMm;
  // Code points, so a character outside the font is reported whole
  const characters = Array.from(text);

  characters.forEach((character, index) => {
    const glyph = Object.hasOwn(plateGlyphs, character)
      ? plateGlyphs[character]
      : undefined;

    if (!glyph) {
      throw new Error(`No nameplate glyph for "${character}"`);
    }

    const extent = GlyphExtentX(glyph);

    if (!extent) {
      return;
    }

    // Center the centerline box in the cell
    const shiftX = index * advance + advance / 2 - (extent[0] + extent[1]) / 2;

    for (const stroke of glyph) {
      strokes.push(stroke.map(([x, y]): PlanePoint => [shiftX + x, y]));
    }
  });

  return { strokes, widthMm: characters.length * advance };
}
