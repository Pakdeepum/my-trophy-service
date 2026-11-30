import type { Manifold } from 'manifold-3d';
import { EncodeBinaryStl } from '../export/stl-writer.js';
import { EncodeThreeMf } from '../export/threemf-writer.js';
import type { PlateSolids } from './plate-solid.js';

/**
 * Name and display color of one nameplate part in the 3MF.
 */
export interface PlatePartStyle {
  name: string;
  color: string;
}

/**
 * Positions (x, y, z per vertex) and triangles of one solid.
 */
function MeshOf(solid: Manifold): {
  positions: Float32Array;
  triVerts: Uint32Array;
} {
  const mesh = solid.getMesh();
  const positions = new Float32Array(mesh.numVert * 3);

  for (let vertex = 0; vertex < mesh.numVert; vertex++) {
    for (let axis = 0; axis < 3; axis++) {
      positions[vertex * 3 + axis] =
        mesh.vertProperties[vertex * mesh.numProp + axis];
    }
  }

  return { positions, triVerts: mesh.triVerts };
}

/**
 * Nameplate 3MF: one object made of two colored parts, the plate and the
 * letters, so a slicer loads them aligned and asks for two filaments.
 */
export function EncodePlateThreeMf(
  solids: PlateSolids,
  plateStyle: PlatePartStyle,
  lettersStyle: PlatePartStyle,
): Promise<Uint8Array> {
  const parts = [
    { style: plateStyle, mesh: MeshOf(solids.plate) },
    { style: lettersStyle, mesh: MeshOf(solids.letters) },
  ];

  return EncodeThreeMf(
    parts.map(({ style, mesh }) => ({
      name: style.name,
      color: style.color,
      vertProperties: mesh.positions,
      triVerts: mesh.triVerts,
      numProp: 3,
      numVert: mesh.positions.length / 3,
    })),
    'MyTrophy nameplate',
  );
}

/**
 * Binary STL of solids in one file: each solid stays its own shell (they do
 * not touch), so a slicer can split the file back into its parts. STL has no
 * color.
 */
export function EncodeMergedStl(solids: Manifold[]): Uint8Array {
  const meshes = solids.map(MeshOf);
  const vertexCount = meshes.reduce(
    (sum, mesh) => sum + mesh.positions.length / 3,
    0,
  );
  const triangleCount = meshes.reduce(
    (sum, mesh) => sum + mesh.triVerts.length / 3,
    0,
  );
  const positions = new Float32Array(vertexCount * 3);
  const triVerts = new Uint32Array(triangleCount * 3);
  let vertexOffset = 0;
  let triangleOffset = 0;

  for (const mesh of meshes) {
    positions.set(mesh.positions, vertexOffset * 3);

    for (let index = 0; index < mesh.triVerts.length; index++) {
      triVerts[triangleOffset + index] = mesh.triVerts[index] + vertexOffset;
    }

    vertexOffset += mesh.positions.length / 3;
    triangleOffset += mesh.triVerts.length;
  }

  return EncodeBinaryStl(positions, triVerts, 3);
}

/**
 * Nameplate STL: the plate and the letters as two shells of one file.
 */
export function EncodePlateStl(solids: PlateSolids): Uint8Array {
  return EncodeMergedStl([solids.plate, solids.letters]);
}
