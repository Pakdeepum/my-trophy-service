import { strToU8, zipSync } from 'fflate';

/**
 * One file in the STL ZIP.
 */
export interface StlZipEntry {
  name: string;
  stl: Uint8Array;
}

/**
 * Pack binary STL files into one ZIP. All parts share one coordinate frame,
 * so a slicer can load them together as one aligned object. `textFiles`
 * adds plain text files (e.g. `ATTRIBUTION.txt`).
 */
export function EncodeStlZip(
  entries: StlZipEntry[],
  textFiles: Record<string, string> = {},
): Uint8Array {
  const files: Record<string, Uint8Array> = {};

  for (const entry of entries) {
    if (files[entry.name]) {
      throw new Error(`Duplicate ZIP entry: ${entry.name}`);
    }

    files[entry.name] = entry.stl;
  }

  for (const [name, text] of Object.entries(textFiles)) {
    if (files[name]) {
      throw new Error(`Duplicate ZIP entry: ${name}`);
    }

    files[name] = strToU8(text);
  }

  return zipSync(files, { level: 6 });
}
