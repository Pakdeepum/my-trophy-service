import path from 'node:path';
import {
  LoadManifold,
  PlateLineLimits,
  ResolveFromCwd,
  WriteFileAtomic,
  storageAreas,
} from '@app/common';
import { frameShapes, frameSizesMm } from '@app/contracts';
import { EncodePlateStl, EncodePlateThreeMf } from './plate-files.js';
import { BuildPlateSolids } from './plate-solid.js';

// Sample text repeated to fill each line to its limit
const sampleLines = [
  'Amazing thailand marathon 2026 ',
  '21Km Finisher / 28 Nov 2026 ',
];

/**
 * Write one sample nameplate per frame shape and size, every line filled to
 * its limit, to `<STORAGE_DIR>/plates/samples/`: a 3MF (black plate, white
 * letters) and an STL (both parts as shells) each. For checking the plate
 * geometry with `check:3mf` and in a slicer. Run with
 * `npm run build:plate-samples` from MyTrophyService.
 */
async function WritePlateSamples(): Promise<void> {
  const wasm = await LoadManifold();
  const folder = path.join(
    ResolveFromCwd(process.env.STORAGE_DIR ?? 'storage'),
    storageAreas.plates,
    'samples',
  );

  for (const shape of frameShapes) {
    for (const sizeMm of frameSizesMm) {
      const started = Date.now();
      const lines = PlateLineLimits(shape, sizeMm).map((limit, line) =>
        sampleLines[line]
          .repeat(Math.ceil(limit / sampleLines[line].length))
          .slice(0, limit),
      );
      const solids = BuildPlateSolids(wasm, { shape, sizeMm, lines });

      try {
        const baseName = `mytrophy-plate-${shape}-${sizeMm}mm`;
        const threeMf = await EncodePlateThreeMf(
          solids,
          { name: 'Plate - Black', color: '#000000' },
          { name: 'Letters - White', color: '#ffffff' },
        );

        await WriteFileAtomic(path.join(folder, `${baseName}.3mf`), threeMf);
        await WriteFileAtomic(
          path.join(folder, `${baseName}.stl`),
          EncodePlateStl(solids),
        );

        const box = solids.plate.boundingBox();

        console.log(
          `${baseName}: ${(box.max[0] - box.min[0]).toFixed(1)} x ${(box.max[1] - box.min[1]).toFixed(1)} mm, lines ${lines.map((line) => line.length).join(' / ')}, letters ${solids.letters.numTri()} triangles, ${Date.now() - started} ms`,
        );
      } finally {
        solids.plate.delete();
        solids.letters.delete();
      }
    }
  }

  console.log(
    `Wrote ${frameShapes.length * frameSizesMm.length} sample plates to ${folder}`,
  );
}

await WritePlateSamples();
