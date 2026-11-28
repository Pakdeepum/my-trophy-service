import type { PlanePoint } from '@app/common';
import type { OsmBuilding } from '@app/contracts';
import {
  AssignFame,
  LandmarkScore,
  OwnBonus,
  PassFame,
  SitelinksOf,
  TagBonus,
  UtilityFactor,
  WikidataIdsToAsk,
  type FamePlaceMm,
  type LandmarkCandidate,
} from './landmark-score.js';

/**
 * Counter-clockwise square of side `size` mm centered at (x, y).
 */
function Square(x: number, y: number, size: number): PlanePoint[] {
  const half = size / 2;

  return [
    [x - half, y - half],
    [x + half, y - half],
    [x + half, y + half],
    [x - half, y + half],
  ];
}

/**
 * A candidate at (x, y) with the given tags, height and area.
 */
function Candidate(
  id: number,
  x: number,
  y: number,
  tags: Record<string, string> = {},
  heightM = 6,
  areaM2 = 400,
): LandmarkCandidate {
  const source: OsmBuilding = {
    osmId: `way/${id}`,
    rings: [],
    heightM,
    heightSource: 'levels',
    tags,
  };

  return {
    source,
    ring: Square(x, y, 1),
    centroid: [x, y],
    areaM2,
    inherited: [],
    heldPlaces: [],
  };
}

const grounds: FamePlaceMm = {
  osmId: 'way/100',
  ring: Square(0, 0, 10),
  point: null,
  tags: { name: 'Wat Test', wikidata: 'Q42', amenity: 'place_of_worship' },
};

describe('TagBonus', () => {
  it('counts each rule once and caps the total', () => {
    expect(TagBonus(Candidate(1, 0, 0))).toBe(0);
    expect(TagBonus(Candidate(1, 0, 0, { name: 'Shop' }))).toBe(1);
    expect(
      TagBonus(Candidate(1, 0, 0, { tourism: 'hotel', name: 'Hotel' })),
    ).toBe(1);
    expect(
      TagBonus(
        Candidate(1, 0, 0, {
          building: 'temple',
          historic: 'yes',
          wikidata: 'Q1',
        }),
      ),
    ).toBe(5);
  });

  it('counts the inherited tags too', () => {
    const candidate = Candidate(1, 0, 0);

    candidate.inherited.push(grounds.tags);

    expect(TagBonus(candidate)).toBe(5);
    expect(OwnBonus(candidate)).toBe(0);
  });
});

describe('LandmarkScore', () => {
  it('puts fame first and size second', () => {
    const famous = Candidate(1, 0, 0, { wikidata: 'Q1' }, 3, 100);
    const big = Candidate(2, 5, 5, {}, 40, 5000);
    const sitelinks = new Map([['Q1', 18]]);

    expect(SitelinksOf(famous, sitelinks)).toBe(18);
    expect(LandmarkScore(famous, sitelinks)).toBeGreaterThan(
      LandmarkScore(big, sitelinks),
    );
    expect(LandmarkScore(big, sitelinks)).toBeCloseTo(Math.sqrt(40 * 5000), 9);
  });

  it('scales utility buildings down', () => {
    expect(UtilityFactor(Candidate(1, 0, 0, { building: 'warehouse' }))).toBe(
      0.3,
    );
    expect(UtilityFactor(Candidate(1, 0, 0, { building: 'yes' }))).toBe(1);
  });
});

describe('AssignFame', () => {
  it('gives an area to the building that looks like it, then the largest', () => {
    const school = Candidate(1, -2, 0, { building: 'school' }, 18, 1000);
    const temple = Candidate(2, 2, 0, { building: 'temple', name: 'Viharn' });
    const outside = Candidate(3, 20, 0, { building: 'temple' });

    AssignFame([school, temple, outside], [grounds]);

    expect(temple.inherited).toEqual([grounds.tags]);
    expect(school.inherited).toEqual([]);
    expect(outside.inherited).toEqual([]);
    expect(temple.heldPlaces[0].next).toEqual([school]);
  });

  it('gives a node to the building that contains it', () => {
    const museum = Candidate(1, 0, 0);
    const other = Candidate(2, 5, 0, {}, 30, 2000);
    const node: FamePlaceMm = {
      osmId: 'node/1',
      ring: null,
      point: [0.1, 0.1],
      tags: { wikidata: 'Q7' },
    };

    AssignFame([museum, other], [node]);

    expect(museum.inherited).toEqual([node.tags]);
    expect(other.inherited).toEqual([]);
  });
});

describe('PassFame', () => {
  it('moves the fame of a failed holder to the next building not tried', () => {
    const first = Candidate(1, -2, 0, { building: 'temple' });
    const second = Candidate(2, 0, 0, {}, 12, 800);
    const third = Candidate(3, 2, 0, {}, 6, 400);

    AssignFame([first, second, third], [grounds]);

    const receivers = PassFame(first, new Set([first, second]));

    expect(receivers).toEqual([third]);
    expect(third.inherited).toEqual([grounds.tags]);
    expect(first.heldPlaces).toEqual([]);
  });
});

describe('WikidataIdsToAsk', () => {
  it('lists own and inherited ids once', () => {
    const own = Candidate(1, 20, 0, { wikidata: 'Q1' });
    const holder = Candidate(2, 0, 0);

    AssignFame([own, holder], [grounds]);

    expect(WikidataIdsToAsk([own, holder]).sort()).toEqual(['Q1', 'Q42']);
  });
});
