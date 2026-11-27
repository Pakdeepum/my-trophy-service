import type { PlanePoint } from '@app/common';
import {
  generationLimits,
  landCoverGeometry,
  routeGeometry,
} from '@app/contracts';
import type { CrossSection, ManifoldToplevel } from 'manifold-3d';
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

      /**
       * True when a fill piece overlaps a grown region.
       */
      const Touches = (piece: CrossSection, near: CrossSection | null) =>
        near !== null && scope.Track(piece.intersect(near)).area() > 0;

      for (const piece of DecomposeSection(wasm, fill).map((item) =>
        scope.Track(item),
      )) {
        const sliver =
          piece.area() < minFillAreaMm2 ||
          scope.Track(piece.offset(-sliverHalfWidthMm, 'Miter', 2)).isEmpty();

        if (sliver) {
          continue;
        }

        if (Touches(piece, waterNear)) {
          toWater.push(piece);
        } else if (Touches(piece, roadsNear)) {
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
