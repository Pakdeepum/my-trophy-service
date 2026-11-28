import type { PlanePoint } from '@app/common';
import { landmarkLimits, type OsmBuilding } from '@app/contracts';
import { PointInRing } from './footprint-geometry.js';
import { IsWikidataId } from './wikidata-client.service.js';

/**
 * A building that may become a landmark, in mm at print scale (centered on
 * the area center, like the model): its outer ring clipped to the outline
 * (open, counter-clockwise), centroid, ground area in m², the tags of the
 * fame places it inherited, and those places with the buildings next in
 * line for them (`AssignFame`, `PassFame`).
 */
export interface LandmarkCandidate {
  source: OsmBuilding;
  ring: PlanePoint[];
  centroid: PlanePoint;
  areaM2: number;
  inherited: Array<Record<string, string>>;
  heldPlaces: FameHolding[];
}

/**
 * A fame place a building holds: its tags, and the other buildings of the
 * place in preference order (they get the fame when the holder cannot be
 * placed).
 */
export interface FameHolding {
  tags: Record<string, string>;
  next: LandmarkCandidate[];
}

/**
 * A fame place in mm: an area's outer ring (open), or a node's point.
 */
export interface FamePlaceMm {
  osmId: string;
  ring: PlanePoint[] | null;
  point: PlanePoint | null;
  tags: Record<string, string>;
}

const hotelTourism = new Set([
  'hotel',
  'hostel',
  'guest_house',
  'motel',
  'apartment',
  'chalet',
]);
const worshipBuildings = new Set([
  'temple',
  'church',
  'mosque',
  'cathedral',
  'chapel',
  'shrine',
  'synagogue',
  'pagoda',
  'monastery',
]);
const civicAmenities = new Set([
  'townhall',
  'university',
  'hospital',
  'theatre',
  'marketplace',
]);
const civicBuildings = new Set([
  'stadium',
  'train_station',
  'government',
  'civic',
]);
const utilityBuildings: ReadonlySet<string> = new Set(
  landmarkLimits.utilityBuildings,
);

/**
 * Size part of the score: building height (m) times ground area (m²).
 */
export function SizeOf(candidate: LandmarkCandidate): number {
  return candidate.source.heightM * candidate.areaM2;
}

/**
 * Every tag set of a candidate: its own tags, then the inherited ones.
 */
function TagSets(candidate: LandmarkCandidate): Array<Record<string, string>> {
  return [candidate.source.tags, ...candidate.inherited];
}

/**
 * Tag bonus of a candidate, each rule counted once over its own and
 * inherited tags, capped at `landmarkLimits.maxBonus`:
 * - +3: `wikidata` or `wikipedia`
 * - +2 each: `historic`; `tourism` (not a hotel type);
 *   `amenity=place_of_worship`; a worship building type; `man_made=tower|lighthouse`
 * - +1 each: `shop=mall`; a civic amenity; a civic building or
 *   `leisure=stadium`; a `name`
 */
export function TagBonus(candidate: LandmarkCandidate): number {
  const sets = TagSets(candidate);
  const Any = (Test: (tags: Record<string, string>) => boolean) =>
    sets.some(Test);
  const rules: Array<[number, boolean]> = [
    [3, Any((tags) => Boolean(tags.wikidata || tags.wikipedia))],
    [2, Any((tags) => Boolean(tags.historic))],
    [
      2,
      Any((tags) => Boolean(tags.tourism) && !hotelTourism.has(tags.tourism)),
    ],
    [2, Any((tags) => tags.amenity === 'place_of_worship')],
    [2, Any((tags) => worshipBuildings.has(tags.building ?? ''))],
    [
      2,
      Any(
        (tags) => tags.man_made === 'tower' || tags.man_made === 'lighthouse',
      ),
    ],
    [1, Any((tags) => tags.shop === 'mall')],
    [1, Any((tags) => civicAmenities.has(tags.amenity ?? ''))],
    [
      1,
      Any(
        (tags) =>
          civicBuildings.has(tags.building ?? '') || tags.leisure === 'stadium',
      ),
    ],
    [1, Any((tags) => Boolean(tags.name))],
  ];
  const bonus = rules.reduce(
    (sum, [points, met]) => sum + (met ? points : 0),
    0,
  );

  return Math.min(landmarkLimits.maxBonus, bonus);
}

/**
 * `landmarkLimits.utilityFactor` for a utility building (shed, warehouse
 * and so on, from its own `building` tag), else 1.
 */
export function UtilityFactor(candidate: LandmarkCandidate): number {
  return utilityBuildings.has(candidate.source.tags.building ?? '')
    ? landmarkLimits.utilityFactor
    : 1;
}

/**
 * Wikidata ids of a candidate: its own, then the inherited ones.
 */
export function WikidataIdsOf(candidate: LandmarkCandidate): string[] {
  return [
    ...new Set(
      TagSets(candidate)
        .map((tags) => tags.wikidata)
        .filter(IsWikidataId),
    ),
  ];
}

/**
 * Fame of a candidate: the highest sitelink count of its Wikidata ids (0
 * without one, or without a count).
 */
export function SitelinksOf(
  candidate: LandmarkCandidate,
  sitelinks: ReadonlyMap<string, number>,
): number {
  return Math.max(
    0,
    ...WikidataIdsOf(candidate).map((id) => sitelinks.get(id) ?? 0),
  );
}

/**
 * Landmark score: (1 + sitelinks) x (1 + tag bonus) x sqrt(height x area)
 * x utility factor. Fame leads; size decides among the unknown buildings.
 */
export function LandmarkScore(
  candidate: LandmarkCandidate,
  sitelinks: ReadonlyMap<string, number>,
): number {
  return (
    (1 + SitelinksOf(candidate, sitelinks)) *
    (1 + TagBonus(candidate)) *
    Math.sqrt(Math.max(0, SizeOf(candidate))) *
    UtilityFactor(candidate)
  );
}

/**
 * Tag bonus from a building's own tags only (what it is, not where it is).
 */
export function OwnBonus(candidate: LandmarkCandidate): number {
  return TagBonus({ ...candidate, inherited: [] });
}

/**
 * Preference of buildings for one fame place: the one that looks most like
 * the place first (own tag bonus: a temple, a historic or named building),
 * then the largest (height x area), then the lower osmId.
 */
function ComparePlaceMembers(
  a: LandmarkCandidate,
  b: LandmarkCandidate,
): number {
  return (
    OwnBonus(b) - OwnBonus(a) ||
    SizeOf(b) - SizeOf(a) ||
    a.source.osmId.localeCompare(b.source.osmId)
  );
}

/**
 * Give each fame place to one building, so one temple does not fill many
 * landmark slots. The members of a place are the buildings whose centroid
 * is inside an area's outer ring, or that contain a node. The first member
 * by `ComparePlaceMembers` gets the place's tags (`inherited`) and holds the
 * place with the others in line (`heldPlaces`).
 */
export function AssignFame(
  candidates: LandmarkCandidate[],
  places: readonly FamePlaceMm[],
): void {
  for (const place of places) {
    const members: LandmarkCandidate[] = [];

    if (place.ring) {
      const xs = place.ring.map((point) => point[0]);
      const ys = place.ring.map((point) => point[1]);
      const [minX, maxX] = [Math.min(...xs), Math.max(...xs)];
      const [minY, maxY] = [Math.min(...ys), Math.max(...ys)];

      for (const candidate of candidates) {
        const [x, y] = candidate.centroid;

        if (
          x >= minX &&
          x <= maxX &&
          y >= minY &&
          y <= maxY &&
          PointInRing(candidate.centroid, place.ring)
        ) {
          members.push(candidate);
        }
      }
    } else if (place.point) {
      for (const candidate of candidates) {
        if (PointInRing(place.point, candidate.ring)) {
          members.push(candidate);
        }
      }
    }

    if (members.length === 0) {
      continue;
    }

    const [holder, ...next] = members.sort(ComparePlaceMembers);

    holder.inherited.push(place.tags);
    holder.heldPlaces.push({ tags: place.tags, next });
  }
}

/**
 * A holder could not be placed: give each place it holds to the next
 * building in line that was not tried yet. Returns the buildings that got
 * fame (to score again).
 */
export function PassFame(
  failed: LandmarkCandidate,
  tried: ReadonlySet<LandmarkCandidate>,
): LandmarkCandidate[] {
  const receivers: LandmarkCandidate[] = [];

  for (const holding of failed.heldPlaces) {
    const index = holding.next.findIndex((candidate) => !tried.has(candidate));

    if (index === -1) {
      continue;
    }

    const receiver = holding.next[index];

    receiver.inherited.push(holding.tags);
    receiver.heldPlaces.push({
      tags: holding.tags,
      next: holding.next.slice(index + 1),
    });

    if (!receivers.includes(receiver)) {
      receivers.push(receiver);
    }
  }

  failed.heldPlaces = [];

  return receivers;
}

/**
 * Wikidata ids to ask for: walking the candidates by their score without
 * fame (tag bonus and size), their own and inherited ids, up to
 * `landmarkLimits.maxWikidataIds`.
 */
export function WikidataIdsToAsk(
  candidates: readonly LandmarkCandidate[],
): string[] {
  const none = new Map<string, number>();
  const ordered = candidates
    .map((candidate) => ({ candidate, score: LandmarkScore(candidate, none) }))
    .sort(
      (a, b) =>
        b.score - a.score ||
        a.candidate.source.osmId.localeCompare(b.candidate.source.osmId),
    );
  const ids = new Set<string>();

  for (const { candidate } of ordered) {
    for (const id of WikidataIdsOf(candidate)) {
      if (ids.size >= landmarkLimits.maxWikidataIds) {
        return [...ids];
      }

      ids.add(id);
    }
  }

  return [...ids];
}

/**
 * Display name of a landmark: its own `name`, else the first inherited one.
 */
export function NameOf(candidate: LandmarkCandidate): string | undefined {
  return TagSets(candidate).find((tags) => tags.name)?.name;
}
