// Check a binary STL with manifold-3d: status, genus, bounding box, triangles, volume.
// Usage: npm run check:stl -- <path-to.stl>
import { readFileSync } from 'node:fs';
import Module from 'manifold-3d';

const filePath = process.argv[2];

if (!filePath) {
  console.error('Usage: npm run check:stl -- <path-to.stl>');
  process.exit(1);
}

const bytes = readFileSync(filePath);
const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
const triangleCount = view.getUint32(80, true);
const positions = [];
const indexByKey = new Map();
const triVerts = new Uint32Array(triangleCount * 3);
let offset = 84;

// Merge vertices with identical positions into an indexed mesh
for (let tri = 0; tri < triangleCount; tri++) {
  offset += 12;

  for (let corner = 0; corner < 3; corner++) {
    const x = view.getFloat32(offset, true);
    const y = view.getFloat32(offset + 4, true);
    const z = view.getFloat32(offset + 8, true);
    const key = `${x},${y},${z}`;
    let index = indexByKey.get(key);

    if (index === undefined) {
      index = positions.length / 3;
      indexByKey.set(key, index);
      positions.push(x, y, z);
    }

    triVerts[tri * 3 + corner] = index;
    offset += 12;
  }

  offset += 2;
}

const wasm = await Module();

wasm.setup();

const manifold = new wasm.Manifold(
  new wasm.Mesh({ numProp: 3, vertProperties: new Float32Array(positions), triVerts }),
);
const box = manifold.boundingBox();
const size = [0, 1, 2].map((axis) => (box.max[axis] - box.min[axis]).toFixed(2));

console.log(`file:      ${filePath}`);
console.log(`status:    ${manifold.status()}`);
console.log(`genus:     ${manifold.genus()}`);
console.log(`triangles: ${triangleCount}`);
console.log(`size mm:   ${size.join(' x ')}`);
console.log(`min z:     ${box.min[2].toFixed(3)}`);
console.log(`volume:    ${(manifold.volume() / 1000).toFixed(1)} cm3`);
manifold.delete();
