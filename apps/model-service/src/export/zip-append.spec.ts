import { strFromU8, strToU8, unzipSync } from 'fflate';
import { EncodeStlZip } from './stl-zip.js';
import { AppendZipEntries, RenameZipEntries } from './zip-append.js';

describe('AppendZipEntries', () => {
  const stored = EncodeStlZip(
    [
      { name: 'a-body.stl', stl: strToU8('body '.repeat(200)) },
      { name: 'a-base.stl', stl: strToU8('base '.repeat(100)) },
    ],
    { 'ATTRIBUTION.txt': 'Data\n' },
  );

  it('keeps the stored entries byte for byte and adds the new ones', () => {
    const appended = AppendZipEntries(stored, {
      'a-plate.stl': strToU8('plate '.repeat(50)),
      'a-plate-text.stl': strToU8('text'),
    });
    const entries = unzipSync(appended);

    expect(Object.keys(entries)).toEqual([
      'a-body.stl',
      'a-base.stl',
      'ATTRIBUTION.txt',
      'a-plate.stl',
      'a-plate-text.stl',
    ]);
    expect(strFromU8(entries['a-plate.stl'])).toBe('plate '.repeat(50));
    expect(strFromU8(entries['a-plate-text.stl'])).toBe('text');
    expect(strFromU8(entries['ATTRIBUTION.txt'])).toBe('Data\n');

    // The stored local entries are the start of the new file
    const firstDirectory = stored.byteLength - 22;
    const view = new DataView(stored.buffer, stored.byteOffset);
    const directoryOffset = view.getUint32(firstDirectory + 16, true);

    expect(appended.subarray(0, directoryOffset)).toEqual(
      stored.subarray(0, directoryOffset),
    );
  });

  it('rejects a name that is already stored and a file that is no ZIP', () => {
    expect(() =>
      AppendZipEntries(stored, { 'a-body.stl': strToU8('x') }),
    ).toThrow('Duplicate ZIP entry');
    expect(() =>
      AppendZipEntries(strToU8('not a zip'), { 'x.stl': strToU8('x') }),
    ).toThrow();
  });
});

describe('RenameZipEntries', () => {
  const stored = EncodeStlZip(
    [
      { name: 'mytrophy-0f8e2c4a-body.stl', stl: strToU8('body '.repeat(200)) },
      { name: 'mytrophy-0f8e2c4a-base.stl', stl: strToU8('base') },
    ],
    { 'ATTRIBUTION.txt': 'Data\n' },
  );

  it('renames entries (UTF-8 names) and keeps their data', () => {
    const renamed = RenameZipEntries(stored, (name) =>
      name.replace('mytrophy-0f8e2c4a', 'mytrophy-ATM-10.19กม.'),
    );
    const entries = unzipSync(renamed);

    expect(Object.keys(entries)).toEqual([
      'mytrophy-ATM-10.19กม.-body.stl',
      'mytrophy-ATM-10.19กม.-base.stl',
      'ATTRIBUTION.txt',
    ]);
    expect(strFromU8(entries['mytrophy-ATM-10.19กม.-body.stl'])).toBe(
      'body '.repeat(200),
    );

    // Still a ZIP that takes more entries
    expect(
      Object.keys(
        unzipSync(AppendZipEntries(renamed, { 'x.stl': strToU8('x') })),
      ),
    ).toHaveLength(4);
  });

  it('rejects two entries with the same new name', () => {
    expect(() => RenameZipEntries(stored, () => 'same.stl')).toThrow(
      'Duplicate ZIP entry',
    );
  });
});
