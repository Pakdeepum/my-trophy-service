import type { PlanePoint } from '@app/common';
import {
  generationLimits,
  landCoverGeometry,
  routeGeometry,
} from '@app/contracts';
import type { CrossSection, ManifoldToplevel, Rect } from 'manifold-3d';
import { DecomposeSection } from '../manifold/decompose.js';
import { WasmScope } from '../manifold/wasm-scope.js';
import { RouteCleanupRadii } from '../route/route-footprint.js';

/**
 * The regions with their own level (2D, mm): water and roads are recessed,
 * road bridges are flush with the terrain. Null means none.
 */
export interface LevelRegions {
  water: CrossSection | null;
  roads: CrossSection | null;
  bridges: CrossSection | null;
}

/**
 * A fill piece counts as touching a region within this distance.
 */
const touchMarginMm = 0.01;

/**
 * Width of the ring outside the outline, so terrain strips along the frame
 * edge are filled too.
 */
const outsideRingMm = 2;

/**
 * Fill pieces smaller than this are boolean noise and are ignored.
 */
const minFillAreaMm2 = 1e-6;

/**
 * Fill pieces narrower than twice this are slivers (e.g. where an opened
 * region edge drifts a few microns off the outline) and are ignored: added to
 * a part they turn into overlaps after export rounding.
 */
const sliverHalfWidthMm = 0.005;

/**
 * Bounds closer than this still count as overlapping (bounds come from
 * separate booleans, so shared edges can differ in the last digits).
 */
const boundsToleranceMm = 1e-6;

/**
 * Bounding boxes of sections in one flat array: minX, minY, maxX, maxY per
 * section, in order.
 */
function BoundsTable(sections: CrossSection[]): Float64Array {
  const table = new Float64Array(sections.length * 4);

  sections.forEach((section, index) => {
    const { min, max } = section.bounds();

    table.set([min[0], min[1], max[0], max[1]], index * 4);
  });

  return table;
}

/**
 * Indexes of the boxes in `table` that hold all of `rect` (`contain`), or
 * that overlap or touch it (within the tolerance). A plain loop over a flat
 * array, with no array per box: it runs once per overlap piece against every
 * fill piece (about 24 million boxes on a dense city).
 */
function FindBoxes(
  table: Float64Array,
  rect: Rect,
  contain: boolean,
): number[] {
  const tolerance = boundsToleranceMm;
  const [minX, minY] = rect.min;
  const [maxX, maxY] = rect.max;
  const found: number[] = [];

  for (let offset = 0; offset < table.length; offset += 4) {
    const hit = contain
      ? table[offset] <= minX + tolerance &&
        table[offset + 1] <= minY + tolerance &&
        table[offset + 2] >= maxX - tolerance &&
        table[offset + 3] >= maxY - tolerance
      : table[offset] <= maxX + tolerance &&
        table[offset + 1] <= maxY + tolerance &&
        table[offset + 2] >= minX - tolerance &&
        table[offset + 3] >= minY - tolerance;

    if (hit) {
      found.push(offset / 4);
    }
  }

  return found;
}

/**
 * Area of box `index` in a bounds table.
 */
function BoxArea(table: Float64Array, index: number): number {
  const offset = index * 4;

  return (
    (table[offset + 2] - table[offset]) *
    (table[offset + 3] - table[offset + 1])
  );
}

/**
 * Area shared by two sections. The intersection is deleted at once, so a
 * long run of tests does not keep their WASM objects alive.
 */
function SharedArea(a: CrossSection, b: CrossSection): number {
  const shared = a.intersect(b);

  try {
    return shared.area();
  } finally {
    shared.delete();
  }
}

/**
 * Indexes of the fill pieces that overlap a grown region (overlap area above
 * 0), the same rule as intersecting each piece with the region.
 * - One boolean on the whole fill gives the overlap, split into its pieces.
 * - An overlap piece normally lies inside one fill piece, so the fill pieces
 *   whose bounds hold its bounds are tested first, smallest bounds first (a
 *   small intersection each). Once their shared areas add up to the whole
 *   overlap piece, no other fill piece can share any of it, so the rest are
 *   skipped: a few fill pieces with very large bounds hold the bounds of
 *   almost every overlap piece (about 336 on CM6 at 200 mm).
 * - Otherwise the rest of the overlap piece (outside those fill pieces) is
 *   tested against every fill piece whose bounds overlap the rest's bounds.
 *   This is mostly a rounding rest of about 1e-10 mm².
 * Intersecting every fill piece with the whole region took 9 to 24 s on the
 * Chiang Mai moat at 200 mm (5056 fill pieces against the road network), and
 * testing every fill piece with overlapping bounds still made about 1 million
 * intersections there.
 */
function TouchingPieces(
  wasm: ManifoldToplevel,
  scope: WasmScope,
  fill: CrossSection,
  pieces: CrossSection[],
  pieceBounds: Float64Array,
  near: CrossSection | null,
): Set<number> {
  const touching = new Set<number>();

  if (!near) {
    return touching;
  }

  const overlap = scope.Track(fill.intersect(near));

  if (overlap.isEmpty()) {
    return touching;
  }

  const overlapPieces = DecomposeSection(wasm, overlap).map((item) =>
    scope.Track(item),
  );

  for (const overlapPiece of overlapPieces) {
    const overlapArea = overlapPiece.area();

    if (overlapArea <= 0) {
      continue;
    }

    const holders: CrossSection[] = [];
    const containing = FindBoxes(pieceBounds, overlapPiece.bounds(), true);
    let covered = 0;

    // The fill piece the overlap piece lies in usually has the smallest bounds
    containing.sort(
      (a, b) => BoxArea(pieceBounds, a) - BoxArea(pieceBounds, b),
    );

    for (const index of containing) {
      const shared = SharedArea(pieces[index], overlapPiece);

      if (shared > 0) {
        touching.add(index);
        holders.push(pieces[index]);
        covered += shared;
      }

      if (covered >= overlapArea) {
        break;
      }
    }

    if (covered >= overlapArea) {
      continue;
    }

    // Part of it lies outside the fill pieces that hold its bounds: test the
    // fill pieces near that rest
    const rest =
      holders.length > 0
        ? scope.Track(
            overlapPiece.subtract(
              scope.Track(wasm.CrossSection.union(holders)),
            ),
          )
        : overlapPiece;

    if (rest.area() <= 0) {
      continue;
    }

    for (const index of FindBoxes(pieceBounds, rest.bounds(), false)) {
      if (!touching.has(index) && SharedArea(pieces[index], rest) > 0) {
        touching.add(index);
      }
    }
  }

  return touching;
}

/**
 * Clean the level regions so their steps leave no unprintable strip.
 * Takes ownership of `regions`; returns live CrossSections the caller must
 * delete. `route` is only read.
 * 1. Cut the bridges back from the route footprint shrunk by
 *    `routeInsetMm`, then cut water and roads back from it and from the
 *    bridges (the route wins, then the bridges, so a bridge deck spans the
 *    water). Their pocket walls then stay under the ribbon. Then open each
 *    by the cleanup radius of a minimum-feature ribbon (0.32 mm): strips
 *    narrower than about 0.64 mm, e.g. a road under a route that runs along
 *    it, go back to terrain.
 * 2. Fill terrain strips narrower than `minFeatureMm` between the level
 *    regions, the route and the frame edge (closing of their union). A fill
 *    piece that touches water becomes water; else one that touches a road
 *    becomes road; the others, and slivers under 0.01 mm, stay terrain.
 * 3. Remove tails under 0.01 mm (tiny opening), and drop water pieces
 *    smaller than `minPatchMm2`.
 */
export function CleanLevelStrips(
  wasm: ManifoldToplevel,
  regions: LevelRegions,
  route: CrossSection | null,
  outlineMm: PlanePoint[],
): LevelRegions {
  const scope = new WasmScope();
  const segments = routeGeometry.circleSegments;
  const closeRadius = generationLimits.minFeatureMm / 2;
  const { openRadius } = RouteCleanupRadii(generationLimits.minFeatureMm);

  /**
   * Round offset of a section (tracked).
   */
  const Offset = (section: CrossSection, delta: number): CrossSection =>
    scope.Track(section.offset(delta, 'Round', 2, segments));

  try {
    const core = route ? Offset(route, -landCoverGeometry.routeInsetMm) : null;

    /**
     * Step 1 for one region: cut back from what wins over it, then open.
     */
    const CutAndOpen = (
      region: CrossSection | null,
      winners: Array<CrossSection | null>,
    ): CrossSection | null => {
      if (!region) {
        return null;
      }

      scope.Track(region);

      const cutters = winners.filter(
        (section): section is CrossSection => section !== null,
      );
      let cut = region;

      for (const cutter of cutters) {
        cut = scope.Track(cut.subtract(cutter));
      }

      // Miter joins restore convex corners exactly (Round would pull the
      // region off the outline's vertices and leave micron slivers there)
      const shrunk = scope.Track(cut.offset(-openRadius, 'Miter', 2));
      const opened = scope.Track(shrunk.offset(openRadius, 'Miter', 2));

      return opened.isEmpty() ? null : opened;
    };

    const bridges = CutAndOpen(regions.bridges, [core]);
    let water = CutAndOpen(regions.water, [core, bridges]);
    let roads = CutAndOpen(regions.roads, [core, bridges]);

    // Step 2: fill narrow terrain strips between steps
    if (water || roads) {
      const outline = scope.Track(wasm.CrossSection.ofPolygons([outlineMm]));
      const ring = scope.Track(
        scope
          .Track(outline.offset(outsideRingMm, 'Miter', 2))
          .subtract(outline),
      );
      const members = [water, roads, bridges, core, ring].filter(
        (section): section is CrossSection => section !== null,
      );
      const all = scope.Track(wasm.CrossSection.union(members));
      const closed = Offset(Offset(all, closeRadius), -closeRadius);
      const fill = scope.Track(
        scope.Track(closed.intersect(outline)).subtract(all),
      );
      const waterNear = water
        ? scope.Track(water.offset(touchMarginMm, 'Miter', 2))
        : null;
      const roadsNear = roads
        ? scope.Track(roads.offset(touchMarginMm, 'Miter', 2))
        : null;
      const toWater: CrossSection[] = [];
      const toRoads: CrossSection[] = [];
      const pieces = DecomposeSection(wasm, fill).map((item) =>
        scope.Track(item),
      );
      const pieceBounds = BoundsTable(pieces);
      const touchesWater = TouchingPieces(
        wasm,
        scope,
        fill,
        pieces,
        pieceBounds,
        waterNear,
      );
      const touchesRoads = TouchingPieces(
        wasm,
        scope,
        fill,
        pieces,
        pieceBounds,
        roadsNear,
      );

      for (const [index, piece] of pieces.entries()) {
        const sliver =
          piece.area() < minFillAreaMm2 ||
          scope.Track(piece.offset(-sliverHalfWidthMm, 'Miter', 2)).isEmpty();

        if (sliver) {
          continue;
        }

        if (touchesWater.has(index)) {
          toWater.push(piece);
        } else if (touchesRoads.has(index)) {
          toRoads.push(piece);
        }
      }

      if (water && toWater.length > 0) {
        water = scope.Track(wasm.CrossSection.union([water, ...toWater]));
      }

      if (roads && toRoads.length > 0) {
        roads = scope.Track(wasm.CrossSection.union([roads, ...toRoads]));
      }
    }

    // Step 3: remove micron tails (an edge that drifted along the outline
    // leaves one; after export rounding it turns into overlap), then small
    // water pieces go back to terrain
    const Finish = (
      region: CrossSection | null,
      minAreaMm2: number,
    ): CrossSection | null => {
      if (!region) {
        return null;
      }

      const shrunk = scope.Track(region.offset(-sliverHalfWidthMm, 'Miter', 2));
      const opened = scope.Track(shrunk.offset(sliverHalfWidthMm, 'Miter', 2));
      const pieces = DecomposeSection(wasm, opened).map((piece) =>
        scope.Track(piece),
      );
      const kept = pieces.filter((piece) => piece.area() >= minAreaMm2);

      if (kept.length === 0) {
        return null;
      }

      return scope.Release(scope.Track(wasm.CrossSection.compose(kept)));
    };

    return {
      water: Finish(water, landCoverGeometry.minPatchMm2),
      roads: Finish(roads, minFillAreaMm2),
      bridges: Finish(bridges, minFillAreaMm2),
    };
  } finally {
    scope.Dispose();
  }
}
