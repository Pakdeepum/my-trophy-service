import { zipSync } from 'fflate';

const endRecordSignature = 0x06054b50;
const centralRecordSignature = 0x02014b50;
const localHeaderSignature = 0x04034b50;
const localHeaderBytes = 30;
const centralRecordBytes = 46;

// General purpose flags: sizes in a data descriptor after the data (bit 3),
// UTF-8 file name (bit 11)
const dataDescriptorFlag = 0x0008;
const utf8NameFlag = 0x0800;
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
  centralRecordOffsets: number[];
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
  const centralRecordOffsets: number[] = [];
  const decoder = new TextDecoder();
  let offset = directoryOffset;

  for (let entry = 0; entry < entryCount; entry++) {
    if (view.getUint32(offset, true) !== centralRecordSignature) {
      throw new Error('Broken ZIP central directory');
    }

    const nameBytes = view.getUint16(offset + 28, true);
    const extraBytes = view.getUint16(offset + 30, true);
    const commentBytes = view.getUint16(offset + 32, true);

    centralRecordOffsets.push(offset);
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
    centralRecordOffsets,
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

/**
 * Give the entries of a ZIP new names without recompressing them: each
 * entry's compressed data is copied as it is, under a new local header and
 * central record with the new name (UTF-8 flag set when it is not ASCII).
 * Extra fields and comments are dropped; sizes from a data descriptor move
 * into the local header. Two entries with the same new name throw.
 */
export function RenameZipEntries(
  zip: Uint8Array,
  Rename: (name: string) => string,
): Uint8Array {
  const directory = ReadZipDirectory(zip);
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const encoder = new TextEncoder();
  const entries = directory.names.map((name, index) => {
    const record = directory.centralRecordOffsets[index];
    const local = directory.localHeaderOffsets[index];

    if (view.getUint32(local, true) !== localHeaderSignature) {
      throw new Error('Broken ZIP local header');
    }

    const dataStart =
      local +
      localHeaderBytes +
      view.getUint16(local + 26, true) +
      view.getUint16(local + 28, true);
    const newName = Rename(name);
    const nameBytes = encoder.encode(newName);

    return {
      record,
      newName,
      nameBytes,
      ascii: nameBytes.byteLength === newName.length,
      data: zip.subarray(
        dataStart,
        dataStart + view.getUint32(record + 20, true),
      ),
    };
  });

  if (new Set(entries.map((entry) => entry.newName)).size !== entries.length) {
    throw new Error('Duplicate ZIP entry after renaming');
  }

  const localBytes = entries.reduce(
    (sum, entry) =>
      sum +
      localHeaderBytes +
      entry.nameBytes.byteLength +
      entry.data.byteLength,
    0,
  );
  const directoryBytes = entries.reduce(
    (sum, entry) => sum + centralRecordBytes + entry.nameBytes.byteLength,
    0,
  );

  if (localBytes + directoryBytes >= 0xffffffff) {
    throw new Error('ZIP too large to rename');
  }

  /**
   * General purpose flags of a renamed entry: no data descriptor, UTF-8 for
   * a name that is not ASCII, the stored rest.
   */
  const Flags = (entry: { record: number; ascii: boolean }): number =>
    (view.getUint16(entry.record + 8, true) &
      ~dataDescriptorFlag &
      ~utf8NameFlag) |
    (entry.ascii ? 0 : utf8NameFlag);
  const result = new Uint8Array(localBytes + directoryBytes + endRecordBytes);
  const out = new DataView(result.buffer);
  const localOffsets: number[] = [];
  let offset = 0;

  // Local headers with the new names, each followed by its data
  for (const entry of entries) {
    const flags = Flags(entry);

    localOffsets.push(offset);
    out.setUint32(offset, localHeaderSignature, true);
    out.setUint16(offset + 4, view.getUint16(entry.record + 6, true), true);
    out.setUint16(offset + 6, flags, true);

    // Method, time, date, CRC, compressed and uncompressed size
    result.set(zip.subarray(entry.record + 10, entry.record + 28), offset + 8);
    out.setUint16(offset + 26, entry.nameBytes.byteLength, true);
    out.setUint16(offset + 28, 0, true);
    result.set(entry.nameBytes, offset + localHeaderBytes);
    offset += localHeaderBytes + entry.nameBytes.byteLength;
    result.set(entry.data, offset);
    offset += entry.data.byteLength;
  }

  // Central records: the stored fields, the new name and offset
  entries.forEach((entry, index) => {
    const flags = Flags(entry);

    result.set(
      zip.subarray(entry.record, entry.record + centralRecordBytes),
      offset,
    );
    out.setUint16(offset + 8, flags, true);
    out.setUint16(offset + 28, entry.nameBytes.byteLength, true);
    out.setUint16(offset + 30, 0, true);
    out.setUint16(offset + 32, 0, true);
    out.setUint32(offset + 42, localOffsets[index], true);
    result.set(entry.nameBytes, offset + centralRecordBytes);
    offset += centralRecordBytes + entry.nameBytes.byteLength;
  });

  out.setUint32(offset, endRecordSignature, true);
  out.setUint16(offset + 8, entries.length, true);
  out.setUint16(offset + 10, entries.length, true);
  out.setUint32(offset + 12, directoryBytes, true);
  out.setUint32(offset + 16, localBytes, true);

  return result;
}
