import { zipSync } from 'fflate';

const endRecordSignature = 0x06054b50;
const centralRecordSignature = 0x02014b50;
const endRecordBytes = 22;
const maxCommentBytes = 0xffff;

/**
 * Where the central directory of a ZIP is, from its end record.
 */
interface ZipDirectory {
  entryCount: number;
  directoryOffset: number;
  directoryBytes: number;
  names: string[];
  localHeaderOffsets: number[];
}

/**
 * Find and read the end record and the central directory of a ZIP. ZIP64
 * archives (over 4 GB or 65535 entries) and split archives are refused: the
 * model ZIPs are far below those limits.
 */
function ReadZipDirectory(zip: Uint8Array): ZipDirectory {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const lowest = Math.max(0, zip.byteLength - endRecordBytes - maxCommentBytes);
  let end = -1;

  for (
    let offset = zip.byteLength - endRecordBytes;
    offset >= lowest;
    offset--
  ) {
    if (view.getUint32(offset, true) === endRecordSignature) {
      end = offset;
      break;
    }
  }

  if (end === -1) {
    throw new Error('Not a ZIP file: no end record');
  }

  const diskEntries = view.getUint16(end + 8, true);
  const entryCount = view.getUint16(end + 10, true);
  const directoryBytes = view.getUint32(end + 12, true);
  const directoryOffset = view.getUint32(end + 16, true);

  if (
    view.getUint16(end + 4, true) !== 0 ||
    diskEntries !== entryCount ||
    entryCount === 0xffff ||
    directoryOffset === 0xffffffff ||
    directoryOffset + directoryBytes > end
  ) {
    throw new Error('Unsupported ZIP file (split or ZIP64)');
  }

  const names: string[] = [];
  const localHeaderOffsets: number[] = [];
  const decoder = new TextDecoder();
  let offset = directoryOffset;

  for (let entry = 0; entry < entryCount; entry++) {
    if (view.getUint32(offset, true) !== centralRecordSignature) {
      throw new Error('Broken ZIP central directory');
    }

    const nameBytes = view.getUint16(offset + 28, true);
    const extraBytes = view.getUint16(offset + 30, true);
    const commentBytes = view.getUint16(offset + 32, true);

    localHeaderOffsets.push(view.getUint32(offset + 42, true));
    names.push(
      decoder.decode(zip.subarray(offset + 46, offset + 46 + nameBytes)),
    );
    offset += 46 + nameBytes + extraBytes + commentBytes;
  }

  return {
    entryCount,
    directoryOffset,
    directoryBytes,
    names,
    localHeaderOffsets,
  };
}

/**
 * Add files to an existing ZIP without touching its entries: the stored
 * entries are copied byte for byte (no recompression), the new files are
 * deflated and placed after them, and one central directory lists both.
 * A name that is already in the ZIP throws.
 */
export function AppendZipEntries(
  zip: Uint8Array,
  files: Record<string, Uint8Array>,
  level: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 = 6,
): Uint8Array {
  const original = ReadZipDirectory(zip);

  for (const name of Object.keys(files)) {
    if (original.names.includes(name)) {
      throw new Error(`Duplicate ZIP entry: ${name}`);
    }
  }

  const extra = zipSync(files, { level });
  const added = ReadZipDirectory(extra);
  const shift = original.directoryOffset;
  const directoryOffset = original.directoryOffset + added.directoryOffset;
  const directoryBytes = original.directoryBytes + added.directoryBytes;
  const entryCount = original.entryCount + added.entryCount;

  if (entryCount >= 0xffff || directoryOffset + directoryBytes >= 0xffffffff) {
    throw new Error('ZIP too large to append to');
  }

  const result = new Uint8Array(
    directoryOffset + directoryBytes + endRecordBytes,
  );
  const view = new DataView(result.buffer);
  let offset = 0;

  // Local entries of both archives, then both central directories
  result.set(zip.subarray(0, original.directoryOffset), offset);
  offset += original.directoryOffset;
  result.set(extra.subarray(0, added.directoryOffset), offset);
  offset += added.directoryOffset;
  result.set(
    zip.subarray(
      original.directoryOffset,
      original.directoryOffset + original.directoryBytes,
    ),
    offset,
  );
  offset += original.directoryBytes;

  const addedDirectoryStart = offset;

  result.set(
    extra.subarray(
      added.directoryOffset,
      added.directoryOffset + added.directoryBytes,
    ),
    offset,
  );

  // The added entries now start after the original ones: move their offsets
  let record = addedDirectoryStart;

  for (let entry = 0; entry < added.entryCount; entry++) {
    const nameBytes = view.getUint16(record + 28, true);
    const extraBytes = view.getUint16(record + 30, true);
    const commentBytes = view.getUint16(record + 32, true);

    view.setUint32(record + 42, added.localHeaderOffsets[entry] + shift, true);
    record += 46 + nameBytes + extraBytes + commentBytes;
  }

  offset = directoryOffset + directoryBytes;
  view.setUint32(offset, endRecordSignature, true);
  view.setUint16(offset + 4, 0, true);
  view.setUint16(offset + 6, 0, true);
  view.setUint16(offset + 8, entryCount, true);
  view.setUint16(offset + 10, entryCount, true);
  view.setUint32(offset + 12, directoryBytes, true);
  view.setUint32(offset + 16, directoryOffset, true);
  view.setUint16(offset + 20, 0, true);

  return result;
}
