import path from 'node:path';
import {
  LoadManifold,
  ResolveFromCwd,
  WasmScope,
  WriteFileAtomic,
  storageAreas,
  type PlanePoint,
} from '@app/common';
import {
  generationLimits,
  plateFont,
  plateGeometry,
  plateLineHeightMm,
} from '@app/contracts';
import type { Manifold } from 'manifold-3d';
import { EncodeBinaryStl } from '../export/stl-writer.js';
import { EncodeThreeMf } from '../export/threemf-writer.js';
import { LayoutPlateLine } from './plate-font.js';
import { BuildPlateTextSection } from './plate-text.js';

// Lines of the test sheet: every character, the user's sample text, and the
// pairs that are easy to mix up
const sheetLines = [
  'ABCDEFGHIJKLM',
  'NOPQRSTUVWXYZ',
  'abcdefghijklm',
  'nopqrstuvwxyz',
  "0123456789 .,:-/&'!()#",
  'Amazing thailand marathon 2026',
  '21Km Finisher / 28 Nov 2026',
  'Il1 O0 rn m',
];

// Plate margin around the ink (mm)
const sheetMarginMm = 2;

// Ink above the baseline (mm)
const inkAboveMm = plateFont.capHeightMm + plateFont.strokeMm / 2;

/**
 * Write the nameplate glyph test sheet: a flat plate with every character
 * of the plate font, in the real size, as raised letters. Output in
 * `<STORAGE_DIR>/plates/`: `mytrophy-glyph-sheet.3mf` (one object, plate
 * and letters as two colored parts: black plate, white letters) and one
 * STL per part. Print it before the plate work to check that the letters
 * read well. Run with `npm run build:glyph-sheet` from MyTrophyService.
 */
async function WriteGlyphSheet(): Promise<void> {
  const wasm = await LoadManifold();
  const scope = new WasmScope();

  try {
    const pitch = plateLineHeightMm + plateFont.lineGapMm;
    const widestMm = Math.max(
      ...sheetLines.map((line) => LayoutPlateLine(line).widthMm),
    );
    const widthMm = widestMm + 2 * sheetMarginMm;
    const depthMm =
      sheetLines.length * pitch - plateFont.lineGapMm + 2 * sheetMarginMm;

    // Lines from the top down, left aligned in their cells
    const strokes: PlanePoint[][] = sheetLines.flatMap((line, row) => {
      const baselineY = depthMm - sheetMarginMm - inkAboveMm - row * pitch;

      return LayoutPlateLine(line).strokes.map((stroke) =>
        stroke.map(([x, y]): PlanePoint => [x + sheetMarginMm, y + baselineY]),
      );
    });
    const textSection = scope.Track(BuildPlateTextSection(wasm, strokes));
    const plate = scope.Track(
      wasm.Manifold.cube([widthMm, depthMm, plateGeometry.plateMm]),
    );

    // Letters stand on the plate, one part gap above it (never touching)
    const letters = scope.Track(
      scope
        .Track(textSection.extrude(plateGeometry.textMm))
        .translate([0, 0, plateGeometry.plateMm + generationLimits.partGapMm]),
    );
    const parts: Array<{ name: string; color: string; solid: Manifold }> = [
      { name: 'Plate - Black', color: '#000000', solid: plate },
      { name: 'Letters - White', color: '#ffffff', solid: letters },
    ];
    const meshes = parts.map((part) => {
      if (part.solid.status() !== 'NoError') {
        throw new Error(`${part.name}: ${part.solid.status()}`);
      }

      return { ...part, mesh: part.solid.getMesh() };
    });
    const folder = path.join(
      ResolveFromCwd(process.env.STORAGE_DIR ?? 'storage'),
      storageAreas.plates,
    );
    const threeMf = await EncodeThreeMf(
      meshes.map(({ name, color, mesh }) => ({
        name,
        color,
        vertProperties: mesh.vertProperties,
        triVerts: mesh.triVerts,
        numProp: mesh.numProp,
        numVert: mesh.numVert,
      })),
      'MyTrophy nameplate glyph sheet',
    );

    await WriteFileAtomic(
      path.join(folder, 'mytrophy-glyph-sheet.3mf'),
      threeMf,
    );

    for (const [index, { mesh }] of meshes.entries()) {
      await WriteFileAtomic(
        path.join(
          folder,
          `mytrophy-glyph-sheet-${index === 0 ? 'plate' : 'letters'}.stl`,
        ),
        EncodeBinaryStl(mesh.vertProperties, mesh.triVerts, mesh.numProp),
      );
    }

    console.log(
      `Glyph sheet ${widthMm.toFixed(1)} x ${depthMm.toFixed(1)} x ${(plateGeometry.plateMm + plateGeometry.textMm).toFixed(1)} mm, letters ${meshes[1].mesh.triVerts.length / 3} triangles, written to ${folder}`,
    );
  } finally {
    scope.Dispose();
  }
}

await WriteGlyphSheet();
