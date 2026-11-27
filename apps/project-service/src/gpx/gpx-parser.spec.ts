import { readFileSync } from 'node:fs';
import path from 'node:path';
import { GpxParseError, ParseGpx } from './gpx-parser.js';

const fixturesDir = path.join(process.cwd(), 'test', 'fixtures');

/**
 * Read a fixture file as a Buffer.
 */
function ReadFixture(name: string): Buffer {
  return readFileSync(path.join(fixturesDir, name));
}

/**
 * Wrap track segments (arrays of "lat,lon") in a minimal GPX document.
 */
function BuildGpx(segments: string[][], extra = ''): string {
  const trksegs = segments
    .map(
      (points) =>
        `<trkseg>${points
          .map((point) => {
            const [lat, lon] = point.split(',');

            return `<trkpt lat="${lat}" lon="${lon}"/>`;
          })
          .join('')}</trkseg>`,
    )
    .join('');

  return `<?xml version="1.0"?><gpx version="1.1">${extra}<trk>${trksegs}</trk></gpx>`;
}

/**
 * Expect ParseGpx to throw a GpxParseError with the given reason.
 */
function ExpectParseError(input: string | Buffer, reason: string): void {
  try {
    ParseGpx(input);
  } catch (error) {
    expect(error).toBeInstanceOf(GpxParseError);
    expect((error as GpxParseError).reason).toBe(reason);

    return;
  }

  throw new Error('Expected ParseGpx to throw');
}

describe('ParseGpx', () => {
  it('parses the sample fixture', () => {
    const result = ParseGpx(ReadFixture('sample.gpx'));

    expect(result.name).toBe('Chiang Mai moat loop');
    expect(result.source).toBe('track');
    expect(result.segmentCount).toBe(1);
    expect(result.pointCount).toBe(27);
    expect(result.skippedPoints).toBe(0);
    expect(result.bbox).toEqual([98.9805, 18.7835, 98.9945, 18.7955]);
    expect(result.distanceMeters).toBeGreaterThan(5400);
    expect(result.distanceMeters).toBeLessThan(5800);
  });

  it('falls back to rte/rtept when there are no track points', () => {
    const result = ParseGpx(ReadFixture('sample-route.gpx'));

    expect(result.source).toBe('route');
    expect(result.pointCount).toBe(27);
    expect(result.name).toBe('Chiang Mai moat route');
  });

  it('handles a single trk with a single trkseg and two points', () => {
    const result = ParseGpx(BuildGpx([['18.0,99.0', '18.001,99.0']]));

    expect(result.pointCount).toBe(2);
    expect(result.distanceMeters).toBeCloseTo(111.2, 0);
  });

  it('does not count the gap between segments as distance', () => {
    const result = ParseGpx(
      BuildGpx([
        ['18.0,99.0', '18.001,99.0'],
        ['19.0,99.0', '19.001,99.0'],
      ]),
    );

    expect(result.segmentCount).toBe(2);
    expect(result.distanceMeters).toBeLessThan(250);
    expect(result.routePath).toHaveLength(4);
  });

  it('skips invalid points and strips a BOM', () => {
    const gpx = `﻿${BuildGpx([['18.0,99.0', 'abc,99.0', '95,99.0', '18.001,99.0']])}`;
    const result = ParseGpx(gpx);

    expect(result.pointCount).toBe(2);
    expect(result.skippedPoints).toBe(2);
  });

  it('ignores an empty trkseg', () => {
    const gpx = `<gpx><trk><trkseg/><trkseg><trkpt lat="1" lon="2"/><trkpt lat="1.001" lon="2"/></trkseg></trk></gpx>`;

    expect(ParseGpx(gpx).segmentCount).toBe(1);
  });

  it('rejects malformed XML', () => {
    ExpectParseError(ReadFixture('malformed.gpx'), 'MALFORMED_XML');
  });

  it('rejects a non-GPX root', () => {
    ExpectParseError(ReadFixture('not-gpx.gpx'), 'NOT_GPX');
  });

  it('rejects fewer than 2 points', () => {
    ExpectParseError(BuildGpx([['18.0,99.0']]), 'NO_POINTS');
  });

  // 20 s limit: about 3 s alone, but over 5 s while the full suite runs in parallel
  it('keeps the endpoints and caps the display path at 5000 points', { timeout: 20_000 }, () => {
    const points: string[] = [];

    // Zig-zag track of 20000 points so simplification cannot drop them all
    for (let index = 0; index < 20000; index++) {
      const lat = 18 + index * 0.0001;
      const lon = 99 + (index % 2) * 0.0005;

      points.push(`${lat},${lon}`);
    }

    const result = ParseGpx(BuildGpx([points]));
    const first = result.routePath[0];
    const last = result.routePath[result.routePath.length - 1];

    expect(result.pointCount).toBe(20000);
    expect(result.routePath.length).toBeLessThanOrEqual(5000);
    expect(first).toEqual([99, 18]);
    expect(last[1]).toBeCloseTo(18 + 19999 * 0.0001, 6);
  });
});
