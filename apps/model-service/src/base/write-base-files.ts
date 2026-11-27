import path from 'node:path';
import {
  ResolveFromCwd,
  WriteFileAtomic,
  modelPipelineVersion,
  storageAreas,
} from '@app/common';
import {
  baseGeometry,
  frameShapes,
  frameSizesMm,
  magnetGeometry,
} from '@app/contracts';
import { EncodeBinaryStl } from '../export/stl-writer.js';
import { LoadManifold } from '../manifold/manifold.service.js';
import { BuildBaseLayout } from './base-layout.js';
import { BuildBaseMesh } from './base-solid.js';

/**
 * File name of one standalone base, e.g. `mytrophy-base-pentagon-150mm.stl`.
 */
function BaseFileName(shape: string, sizeMm: number): string {
  return `mytrophy-base-${shape}-${sizeMm}mm.stl`;
}

/**
 * Write the standalone base files: one binary STL per frame shape and size
 * (no color) into `<STORAGE_DIR>/bases/`, plus `bases.json` with the size
 * of each base, its pocket floor and hole centers, and the pipeline version.
 * The bytes are the same as `base.stl` of a model with that shape and size.
 * Run with `npm run build:bases` from the MyTrophyService folder.
 */
async function WriteBaseFiles(): Promise<void> {
  const wasm = await LoadManifold();
  const folder = path.join(
    ResolveFromCwd(process.env.STORAGE_DIR ?? 'storage'),
    storageAreas.bases,
  );
  const index: Array<Record<string, unknown>> = [];

  for (const shape of frameShapes) {
    for (const sizeMm of frameSizesMm) {
      const { mesh, info } = BuildBaseMesh(wasm, shape, sizeMm);
      const fileName = BaseFileName(shape, sizeMm);
      const stl = EncodeBinaryStl(
        mesh.vertProperties,
        mesh.triVerts,
        mesh.numProp,
      );

      await WriteFileAtomic(path.join(folder, fileName), stl);
      index.push({
        file: fileName,
        shape,
        sizeMm,
        ...info,
        bytes: stl.byteLength,
        holeCentersMm: BuildBaseLayout(shape, sizeMm).holes.map(([x, y]) => [
          Math.round(x * 100) / 100,
          Math.round(y * 100) / 100,
        ]),
      });
      console.log(
        `${fileName}: ${info.widthMm} x ${info.depthMm} x ${info.heightMm} mm, ${info.triangleCount} triangles`,
      );
    }
  }

  await WriteFileAtomic(
    path.join(folder, 'bases.json'),
    `${JSON.stringify(
      {
        pipelineVersion: modelPipelineVersion,
        magnet: magnetGeometry,
        base: baseGeometry,
        bases: index,
      },
      null,
      2,
    )}\n`,
  );
  console.log(`Wrote ${index.length} bases to ${folder}`);
}

await WriteBaseFiles();
