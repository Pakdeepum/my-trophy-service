import { zipSync } from 'fflate';

/**
 * One file in the STL ZIP.
 */
export interface StlZipEntry {
  name: string;
  stl: Uint8Array;
}

/**
 * Pack binary STL files into one ZIP. All parts share one coordinate frame,
 * so a slicer can load them together as one aligned object.
 */
export function EncodeStlZip(entries: StlZipEntry[]): Uint8Array {
  const files: Record<string, Uint8Array> = {};

  for (const entry of entries) {
    if (files[entry.name]) {
      throw new Error(`Duplicate ZIP entry: ${entry.name}`);
    }

    files[entry.name] = entry.stl;
  }

  return zipSync(files, { level: 6 });
}
