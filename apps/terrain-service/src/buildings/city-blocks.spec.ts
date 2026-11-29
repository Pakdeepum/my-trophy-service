import { LoadManifold, type PlanePoint } from '@app/common';
import { nozzleProfiles } from '@app/contracts';
import type { ManifoldToplevel } from 'manifold-3d';
import {
  BuildCityBlocks,
  EnlargeToPrintable,
  MedianMember,
  SizeClassOf,
  TowerThresholdM,
  type CityBlockMember,
} from './city-blocks.js';
import { MinWidthAxis } from './footprint-enlarge.js';
import { RingArea } from './footprint-geometry.js';

/**
 * Open counter-clockwise rectangle centered at (x, y), mm.
 */
function Rect(
  x: number,
  y: number,
  width: number,
  height: number,
): PlanePoint[] {
  return [
    [x - width / 2, y - height / 2],
    [x + width / 2, y - height / 2],
    [x + width / 2, y + height / 2],
    [x - width / 2, y + height / 2],
  ];
}

/**
 * Member with a rectangular footprint (mm) and a height (m).
 */
function Member(id: number, ring: PlanePoint[], heightM = 9): CityBlockMember {
  return {
    source: {
      osmId: `way/${id}`,
      rings: [],
      heightM,
      heightSource: 'levels',
      tags: {},
    },
    rings: [ring],
    areaMm2: RingArea(ring),
  };
}

const outlineMm = Rect(0, 0, 100, 100);
const nozzle04 = nozzleProfiles[0.4];
const nozzle02 = nozzleProfiles[0.2];

describe('SizeClassOf', () => {
  it('sorts footprints into printable, enlarged and dropped', () => {
    expect(SizeClassOf(1.3, 0.9, nozzle04)).toBe('printable');
    expect(SizeClassOf(1.2, 2, nozzle04)).toBe('enlarge');
    expect(SizeClassOf(2, 0.8, nozzle04)).toBe('enlarge');
    expect(SizeClassOf(0.16, 0.4, nozzle04)).toBe('enlarge');
    expect(SizeClassOf(0.15, 0.5, nozzle04)).toBe('drop');
    expect(SizeClassOf(2, 0.39, nozzle04)).toBe('drop');
  });

  it('prints smaller footprints with the 0.2 mm nozzle', () => {
    expect(SizeClassOf(0.4, 0.5, nozzle02)).toBe('printable');
    expect(SizeClassOf(0.39, 2, nozzle02)).toBe('enlarge');
    expect(SizeClassOf(0.15, 0.5, nozzle02)).toBe('drop');
  });
});

describe('EnlargeToPrintable', () => {
  it('stretches both sides of a small square, then scales it up', () => {
    const ring = EnlargeToPrintable(Rect(3, 4, 0.5, 0.5), nozzle04);
    const fine = EnlargeToPrintable(Rect(3, 4, 0.45, 0.45), nozzle02);

    expect(MinWidthAxis(ring).width).toBeGreaterThanOrEqual(0.92 - 1e-9);
    expect(RingArea(ring)).toBeCloseTo(1.35, 6);
    expect(MinWidthAxis(fine).width).toBeGreaterThanOrEqual(0.52 - 1e-9);
    expect(RingArea(fine)).toBeCloseTo(0.42, 6);
  });

  it('stretches only the short side of a long strip', () => {
    const ring = EnlargeToPrintable(Rect(0, 0, 3, 0.4), nozzle04);
    const xs = ring.map((point) => point[0]);
    const ys = ring.map((point) => point[1]);

    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(3, 6);
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(0.92, 6);
  });
});

describe('MedianMember and TowerThresholdM', () => {
  it('weights the median by area', () => {
    const median = MedianMember([
      Member(1, Rect(0, 0, 1, 1), 3),
      Member(2, Rect(0, 0, 5, 1), 6),
      Member(3, Rect(0, 0, 1, 1), 30),
    ]);

    expect(median.source.osmId).toBe('way/2');
  });

  it('asks for 1.5 times the plinth and at least 6 m more', () => {
    expect(TowerThresholdM(6)).toBe(12);
    expect(TowerThresholdM(30)).toBe(45);
  });
});

describe('BuildCityBlocks', () => {
  let wasm: ManifoldToplevel;

  beforeAll(async () => {
    wasm = await LoadManifold();
  });

  it('merges close members unless an obstacle runs between them', () => {
    const members = [
      Member(1, Rect(0, 0, 2, 2)),
      Member(2, Rect(2.6, 0, 2, 2)),
    ];
    const merged = BuildCityBlocks(wasm, {
      members,
      obstacles: null,
      outlineMm,
      profile: nozzle04,
    });
    const street = wasm.CrossSection.ofPolygons([Rect(1.3, 0, 0.5, 10)]);
    const split = BuildCityBlocks(wasm, {
      members,
      obstacles: street,
      outlineMm,
      profile: nozzle04,
    });

    // The 0.6 mm gap stays open with the 0.2 mm nozzle (merge under 0.5 mm)
    const fine = BuildCityBlocks(wasm, {
      members,
      obstacles: null,
      outlineMm,
      profile: nozzle02,
    });

    street.delete();

    expect(merged.blocks).toHaveLength(1);
    expect(fine.blocks).toHaveLength(2);
    expect(split.blocks).toHaveLength(2);
    expect(split.blocks.every((block) => block.kind === 'block')).toBe(true);
  });

  it('drops a member below the floor and keeps a tower on its block', () => {
    const result = BuildCityBlocks(wasm, {
      members: [
        Member(1, Rect(0, 0, 2, 2), 9),
        Member(2, Rect(2, 0, 2, 2), 9),
        Member(3, Rect(4, 0, 2, 2), 60),
        Member(4, Rect(20, 20, 0.2, 0.2), 9),
      ],
      obstacles: null,
      outlineMm,
      profile: nozzle04,
    });
    const [block, tower] = result.blocks;

    expect(result.droppedSmallCount).toBe(1);
    expect(result.blocks.map((item) => item.kind)).toEqual(['block', 'tower']);
    expect(block).toMatchObject({ heightM: 9 });
    expect(tower).toMatchObject({ heightM: 60 });
    expect(tower.member.source.osmId).toBe('way/3');
  });
});
