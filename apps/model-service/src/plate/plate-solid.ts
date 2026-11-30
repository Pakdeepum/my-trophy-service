import {
  BottomEdgeAtOffsetMm,
  BuildFrameOutlineMm,
  BuildPlateLinePath,
  CreateRpcError,
  IsRingPlate,
  PlateBandOffsetsMm,
  PlateLineLimits,
  PlatePathAt,
  WasmScope,
  type PlanePoint,
  type PlatePath,
} from '@app/common';
import {
  generationLimits,
  plateCharacters,
  plateFont,
  plateGeometry,
  type FrameShape,
  type FrameSizeMm,
} from '@app/contracts';
import type { CrossSection, Manifold, ManifoldToplevel } from 'manifold-3d';
import { LayoutPlateLine } from './plate-font.js';
import { BuildPlateTextSection } from './plate-text.js';

// Longest stroke segment bent along a ring (mm): its chord stays within
// 0.002 mm of the curve
const ringSegmentMm = 0.5;

// Ink above the baseline (mm): the top of a line touches its top curve
const inkAboveMm = plateFont.capHeightMm + plateFont.strokeMm / 2;

/**
 * Text of a nameplate: one entry per line, line 0 next to the terrain. An
 * empty line stays blank.
 */
export interface PlateRequest {
  shape: FrameShape;
  sizeMm: FrameSizeMm;
  lines: string[];
}

/**
 * Live solids of a nameplate (the caller deletes them): the plate (z 0 to
 * 1.6 mm) and the raised letters on it, one part gap above (never
 * touching). Plane coordinates are the base tray's (the cut outline
 * centered on 0, 0).
 */
export interface PlateSolids {
  plate: Manifold;
  letters: Manifold;
}

/**
 * Check the text against the shape and size: at most `maxLines` lines, only
 * plate characters, each line within its limit, at least one character to
 * print. Throws INVALID_PAYLOAD with the details.
 */
export function CheckPlateText(request: PlateRequest): void {
  const limits = PlateLineLimits(request.shape, request.sizeMm);

  if (request.lines.length > limits.length) {
    throw CreateRpcError(
      'INVALID_PAYLOAD',
      `The plate takes at most ${limits.length} lines at ${request.sizeMm} mm`,
      { lines: request.lines.length, limit: limits.length },
    );
  }

  request.lines.forEach((line, index) => {
    const characters = Array.from(line);
    const length = characters.length;
    const unknown = characters.find(
      (character) => !plateCharacters.includes(character),
    );

    if (unknown !== undefined) {
      throw CreateRpcError(
        'INVALID_PAYLOAD',
        `Plate line ${index + 1} has a character the plate cannot print: "${unknown}"`,
        { line: index + 1, character: unknown },
      );
    }

    if (length > limits[index]) {
      throw CreateRpcError(
        'INVALID_PAYLOAD',
        `Plate line ${index + 1} has ${length} characters, the limit is ${limits[index]}`,
        { line: index + 1, length, limit: limits[index] },
      );
    }
  });

  if (request.lines.every((line) => line.trim() === '')) {
    throw CreateRpcError('INVALID_PAYLOAD', 'The plate has no text');
  }
}

/**
 * Split stroke segments longer than `maxMm`, so a stroke bent along a ring
 * follows the curve.
 */
function DensifyStroke(stroke: PlanePoint[], maxMm: number): PlanePoint[] {
  const points: PlanePoint[] = [stroke[0]];

  for (let index = 1; index < stroke.length; index++) {
    const [ax, ay] = stroke[index - 1];
    const [bx, by] = stroke[index];
    const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / maxMm));

    for (let step = 1; step <= steps; step++) {
      points.push([
        ax + ((bx - ax) * step) / steps,
        ay + ((by - ay) * step) / steps,
      ]);
    }
  }

  return points;
}

/**
 * Stroke centerlines of one text line placed on the plate: the glyph x runs
 * along the line's top curve (centered on the path's center), the glyph y
 * becomes the distance inward from the baseline, so letter tops point to
 * the terrain and touch the top curve. On a ring the strokes are densified
 * first, then bent; the stroke width is applied after, so it stays 0.8 mm.
 */
function PlaceLine(text: string, path: PlatePath): PlanePoint[][] {
  const layout = LayoutPlateLine(text);
  const start = path.centerMm - layout.widthMm / 2;

  return layout.strokes.map((stroke) =>
    (path.closed ? DensifyStroke(stroke, ringSegmentMm) : stroke).map(
      ([x, y]): PlanePoint => {
        const { point, normal } = PlatePathAt(path, start + x);
        const outward = inkAboveMm - y;

        return [point[0] + normal[0] * outward, point[1] + normal[1] * outward];
      },
    ),
  );
}

/**
 * 2D plate band (mm): a ring on the rim of circle and ellipse; on the
 * polygons the bottom edge of the rim only, a trapezoid ending on the
 * corner bisectors. Both edges keep the inset from the rim's flat top.
 * Returns a live CrossSection the caller must delete.
 */
function BuildPlateBand(
  wasm: ManifoldToplevel,
  shape: FrameShape,
  sizeMm: FrameSizeMm,
): CrossSection {
  const { innerMm, outerMm } = PlateBandOffsetsMm(sizeMm);

  if (IsRingPlate(shape)) {
    const scope = new WasmScope();

    try {
      const outline = scope.Track(
        wasm.CrossSection.ofPolygons([BuildFrameOutlineMm(shape, sizeMm)]),
      );
      const outer = scope.Track(outline.offset(outerMm, 'Miter', 2));
      const inner = scope.Track(outline.offset(innerMm, 'Miter', 2));

      return outer.subtract(inner);
    } finally {
      scope.Dispose();
    }
  }

  const [innerWest, innerEast] = BottomEdgeAtOffsetMm(shape, sizeMm, innerMm);
  const [outerWest, outerEast] = BottomEdgeAtOffsetMm(shape, sizeMm, outerMm);

  // Counter-clockwise: the outer (south) edge west to east, then back along
  // the inner edge
  return wasm.CrossSection.ofPolygons([
    [outerWest, outerEast, innerEast, innerWest],
  ]);
}

/**
 * Build a nameplate: the plate band extruded 1.6 mm, and the text in the
 * plate font raised 0.6 mm on it, one part gap above the plate top. Checks
 * the text first (`CheckPlateText`).
 */
export function BuildPlateSolids(
  wasm: ManifoldToplevel,
  request: PlateRequest,
): PlateSolids {
  CheckPlateText(request);

  const scope = new WasmScope();

  try {
    const strokes = request.lines.flatMap((line, index) =>
      line === ''
        ? []
        : PlaceLine(
            line,
            BuildPlateLinePath(request.shape, request.sizeMm, index),
          ),
    );
    const band = scope.Track(
      BuildPlateBand(wasm, request.shape, request.sizeMm),
    );
    const text = scope.Track(BuildPlateTextSection(wasm, strokes));
    const plate = band.extrude(plateGeometry.plateMm);
    const letters = scope
      .Track(text.extrude(plateGeometry.textMm))
      .translate([0, 0, plateGeometry.plateMm + generationLimits.partGapMm]);

    return { plate, letters };
  } finally {
    scope.Dispose();
  }
}
