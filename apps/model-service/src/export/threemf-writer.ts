import { strToU8 } from 'fflate';
import { ZipAsync } from './zip-async.js';

/**
 * One mesh part of a 3MF file. Positions are the first 3 properties of each vertex.
 */
export interface ThreeMfPart {
  name: string;
  color: string;
  vertProperties: Float32Array;
  triVerts: Uint32Array;
  numProp: number;
  numVert: number;
}

/**
 * A mesh object printed on its own (the base): no color, its own build item,
 * moved by `offset` (mm) on the plate.
 */
export interface ThreeMfSeparateObject {
  name: string;
  vertProperties: Float32Array;
  triVerts: Uint32Array;
  numProp: number;
  numVert: number;
  offset: [number, number, number];
}

const contentTypesXml =
  '<?xml version="1.0" encoding="UTF-8"?>\n' +
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>' +
  '</Types>\n';

const relsXml =
  '<?xml version="1.0" encoding="UTF-8"?>\n' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>' +
  '</Relationships>\n';

const chunkChars = 1 << 20;

/**
 * Deflate level of the 3MF package. On a 37.7 MB model file, level 3 took
 * 420 ms against 974 ms at level 6, for a 2 % larger file (6.93 MB against
 * 6.79 MB).
 */
const threeMfZipLevel = 3;

/**
 * Collects XML text and encodes it to UTF-8 in chunks, so a large mesh never
 * becomes one huge string.
 */
class Utf8ChunkWriter {
  private readonly chunks: Uint8Array[] = [];
  private pending = '';
  private byteLength = 0;

  /**
   * Append text.
   */
  Write(text: string): void {
    this.pending += text;

    if (this.pending.length >= chunkChars) {
      this.Flush();
    }
  }

  /**
   * All written text as one UTF-8 buffer.
   */
  ToBytes(): Uint8Array {
    this.Flush();

    const bytes = new Uint8Array(this.byteLength);
    let offset = 0;

    for (const chunk of this.chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }

    return bytes;
  }

  /**
   * Encode the pending text.
   */
  private Flush(): void {
    if (this.pending.length === 0) {
      return;
    }

    const chunk = strToU8(this.pending);

    this.chunks.push(chunk);
    this.byteLength += chunk.byteLength;
    this.pending = '';
  }
}

/**
 * Escape text for an XML attribute or element.
 */
function EscapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Format a coordinate with 4 decimals (0.1 µm), never in exponent form.
 */
function FormatNumber(value: number): string {
  const rounded = Math.round(value * 1e4) / 1e4;

  return Object.is(rounded, -0) ? '0' : String(rounded);
}

/**
 * Display color for 3MF: `#RRGGBB`, upper case.
 */
function FormatColor(color: string): string {
  if (!/^#[0-9a-f]{6}$/i.test(color)) {
    throw new Error(`Invalid part color: ${color}`);
  }

  return color.toUpperCase();
}

/**
 * Write the mesh of one part as a 3MF object. With a material index the
 * object gets that display color; with null it has no color.
 */
function WriteMeshObject(
  writer: Utf8ChunkWriter,
  part: Omit<ThreeMfPart, 'color'>,
  objectId: number,
  materialIndex: number | null,
): void {
  const { vertProperties, triVerts, numProp, numVert } = part;
  const materialXml =
    materialIndex === null ? '' : ` pid="1" pindex="${materialIndex}"`;

  writer.Write(
    `<object id="${objectId}" type="model" name="${EscapeXml(part.name)}"${materialXml}><mesh><vertices>`,
  );

  for (let vertex = 0; vertex < numVert; vertex++) {
    const offset = vertex * numProp;

    writer.Write(
      `<vertex x="${FormatNumber(vertProperties[offset])}" y="${FormatNumber(vertProperties[offset + 1])}" z="${FormatNumber(vertProperties[offset + 2])}"/>`,
    );
  }

  writer.Write('</vertices><triangles>');

  for (let tri = 0; tri < triVerts.length; tri += 3) {
    writer.Write(
      `<triangle v1="${triVerts[tri]}" v2="${triVerts[tri + 1]}" v3="${triVerts[tri + 2]}"/>`,
    );
  }

  writer.Write('</triangles></mesh></object>');
}

/**
 * Encode parts as a 3MF package (3MF core spec, no extensions).
 * - One mesh object per part, each with a `basematerials` display color.
 * - One parent object made only of components (identity transforms), so a
 *   slicer loads one object whose parts stay aligned.
 * - The parent is a build item. Each separate object (the base) is its own
 *   mesh object with no color and its own build item, moved by its offset,
 *   so a slicer loads it as a second object that can be printed apart.
 * - Without parts (the base alone) there is no color list and no parent;
 *   the separate objects are the only build items.
 * - An optional `description` (e.g. data attribution) goes into the
 *   `Description` metadata.
 * The XML is built at once; the package is compressed in a worker thread.
 */
export async function EncodeThreeMf(
  parts: ThreeMfPart[],
  title: string,
  description?: string,
  separateObjects: ThreeMfSeparateObject[] = [],
): Promise<Uint8Array> {
  if (parts.length === 0 && separateObjects.length === 0) {
    throw new Error('A 3MF file needs at least one object');
  }

  const writer = new Utf8ChunkWriter();
  const hasParts = parts.length > 0;
  const parentId = parts.length + 2;
  const firstSeparateId = hasParts ? parentId + 1 : 2;
  const descriptionXml = description
    ? `<metadata name="Description">${EscapeXml(description)}</metadata>`
    : '';

  writer.Write(
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
      '<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">' +
      `<metadata name="Title">${EscapeXml(title)}</metadata>` +
      descriptionXml +
      '<metadata name="Application">MyTrophy</metadata><resources>',
  );

  // The color list and the parent object exist only with colored parts
  if (hasParts) {
    writer.Write('<basematerials id="1">');

    for (const part of parts) {
      writer.Write(
        `<base name="${EscapeXml(part.name)}" displaycolor="${FormatColor(part.color)}"/>`,
      );
    }

    writer.Write('</basematerials>');
    parts.forEach((part, index) => {
      WriteMeshObject(writer, part, index + 2, index);
    });
    writer.Write(
      `<object id="${parentId}" type="model" name="${EscapeXml(title)}"><components>`,
    );
    parts.forEach((_, index) => {
      writer.Write(`<component objectid="${index + 2}"/>`);
    });
    writer.Write('</components></object>');
  }

  separateObjects.forEach((object, index) => {
    WriteMeshObject(writer, object, firstSeparateId + index, null);
  });
  writer.Write('</resources><build>');

  if (hasParts) {
    writer.Write(`<item objectid="${parentId}"/>`);
  }

  separateObjects.forEach((object, index) => {
    const [x, y, z] = object.offset.map(FormatNumber);

    writer.Write(
      `<item objectid="${firstSeparateId + index}" transform="1 0 0 0 1 0 0 0 1 ${x} ${y} ${z}"/>`,
    );
  });
  writer.Write('</build></model>\n');

  // `consume` hands the XML bytes to the worker without a copy
  return ZipAsync(
    {
      '[Content_Types].xml': strToU8(contentTypesXml),
      '_rels/.rels': strToU8(relsXml),
      '3D/3dmodel.model': writer.ToBytes(),
    },
    { level: threeMfZipLevel, consume: true },
  );
}
