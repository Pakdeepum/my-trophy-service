// Check a 3MF file with manifold-3d: package entries, components, colors, and for
// each mesh object its status, genus, triangles and bounding box. Overlap is
// checked between the parts of one parent object (should be about 0: parts are
// disjoint). A mesh object that is its own build item (the base in a model
// 3MF from P6 until nameplate N5) is moved by its item transform and checked
// for overlap and gap against the parts. A file with no parent object (the
// base 3MF, from nameplate N5 on) has its objects checked alone.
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

// Overlap between the parts of each parent object
for (const parent of parents) {
  const ids = new Set(parent.components.component.map((component) => component.objectid));
  const members = parts.filter((part) => ids.has(part.id));

  for (let first = 0; first < members.length; first++) {
    for (let second = first + 1; second < members.length; second++) {
      const overlap = members[first].solid.intersect(members[second].solid);

      console.log(
        `overlap:    ${members[first].name} x ${members[second].name} = ${overlap.volume().toFixed(4)} mm3`,
      );
      overlap.delete();
    }
  }
}

// Mesh objects that are build items of their own, at their place on the plate
const componentIds = new Set(
  parents.flatMap((parent) => parent.components.component.map((component) => component.objectid)),
);
const terrainParts = parts.filter((part) => componentIds.has(part.id));

for (const item of model.build.item) {
  const part = parts.find((candidate) => candidate.id === item.objectid);

  if (!part) {
    continue;
  }

  const values = (item.transform ?? '1 0 0 0 1 0 0 0 1 0 0 0').split(/\s+/).map(Number);

  // Nothing to place it against (a base 3MF)
  if (terrainParts.length === 0) {
    console.log(`placement:  "${part.name}" alone, moved [${values.slice(9, 12).join(', ')}]`);
    continue;
  }

  const placed = part.solid.translate([values[9], values[10], values[11]]);
  const overlap = terrainParts.reduce((sum, other) => {
    const shared = placed.intersect(other.solid);
    const volume = shared.volume();

    shared.delete();

    return sum + volume;
  }, 0);
  const gap = Math.min(...terrainParts.map((other) => placed.minGap(other.solid, 100)));

  console.log(
    `placement:  "${part.name}" moved [${values.slice(9, 12).join(', ')}], overlap with the parts ${overlap.toFixed(4)} mm3, gap ${gap.toFixed(2)} mm`,
  );
  placed.delete();
}

for (const part of parts) {
  part.solid.delete();
}
