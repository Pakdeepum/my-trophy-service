// Check a 3MF file with manifold-3d: package entries, components, colors, and for
// each part its status, genus, triangles and bounding box, plus the overlap
// volume of every pair of parts (should be about 0: parts are disjoint).
// Usage: npm run check:3mf -- <path-to.3mf>
import { readFileSync } from 'node:fs';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { strFromU8, unzipSync } from 'fflate';
import Module from 'manifold-3d';

const filePath = process.argv[2];

if (!filePath) {
  console.error('Usage: npm run check:3mf -- <path-to.3mf>');
  process.exit(1);
}

const entries = unzipSync(new Uint8Array(readFileSync(filePath)));
const modelEntry = entries['3D/3dmodel.model'];

console.log(`file:       ${filePath}`);
console.log(`entries:    ${Object.keys(entries).join(', ')}`);

if (!modelEntry) {
  console.error('Missing 3D/3dmodel.model');
  process.exit(1);
}

const xml = strFromU8(modelEntry);
const validation = XMLValidator.validate(xml);

if (validation !== true) {
  console.error('Invalid XML', validation);
  process.exit(1);
}

const repeated = new Set(['vertex', 'triangle', 'base', 'object', 'component', 'item']);
const { model } = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '',
  isArray: (name) => repeated.has(name),
}).parse(xml);
const bases = model.resources.basematerials?.base ?? [];
const objects = model.resources.object;
const parents = objects.filter((object) => object.components);

console.log(`unit:       ${model.unit}`);
console.log(`build:      ${model.build.item.map((item) => item.objectid).join(', ')}`);

for (const parent of parents) {
  const ids = parent.components.component.map((component) => component.objectid);

  console.log(`parent:     ${parent.id} "${parent.name}" -> components ${ids.join(', ')}`);
}

const wasm = await Module();

wasm.setup();

// Rebuild every mesh object as a manifold
const parts = objects
  .filter((object) => object.mesh)
  .map((object) => {
    const vertices = object.mesh.vertices.vertex;
    const triangles = object.mesh.triangles.triangle;
    const solid = new wasm.Manifold(
      new wasm.Mesh({
        numProp: 3,
        vertProperties: new Float32Array(
          vertices.flatMap((vertex) => [+vertex.x, +vertex.y, +vertex.z]),
        ),
        triVerts: new Uint32Array(
          triangles.flatMap((tri) => [+tri.v1, +tri.v2, +tri.v3]),
        ),
      }),
    );
    const color = bases[Number(object.pindex)]?.displaycolor ?? '-';

    return { id: object.id, name: object.name, color, triangles: triangles.length, solid };
  });

for (const part of parts) {
  const box = part.solid.boundingBox();
  const min = box.min.map((value) => value.toFixed(2)).join(', ');
  const max = box.max.map((value) => value.toFixed(2)).join(', ');

  console.log(
    `part ${part.id}:     "${part.name}" ${part.color} status ${part.solid.status()}, genus ${part.solid.genus()}, ${part.triangles} triangles, volume ${part.solid.volume().toFixed(1)} mm3`,
  );
  console.log(`            min [${min}] max [${max}]`);
}

for (let first = 0; first < parts.length; first++) {
  for (let second = first + 1; second < parts.length; second++) {
    const overlap = parts[first].solid.intersect(parts[second].solid);

    console.log(
      `overlap:    ${parts[first].name} x ${parts[second].name} = ${overlap.volume().toFixed(4)} mm3`,
    );
    overlap.delete();
  }
}

for (const part of parts) {
  part.solid.delete();
}
