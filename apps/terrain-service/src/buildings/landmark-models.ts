import {
  BuildFrameOutlineMm,
  BuildRouteFootprint,
  DecomposeSection,
  PrepareLandmarkSolid,
  StlParseError,
  ToLocalMeters,
  WasmScope,
  type LandmarkSolid,
  type PlanePoint,
} from '@app/common';
import {
  landmarkModelLimits,
  routeGeometry,
  type BuildingLayerArea,
  type LandmarkModelRef,
  type LonLat,
  type NozzleMm,
  type StoredOsmData,
} from '@app/contracts';
import type { CrossSection, ManifoldToplevel } from 'manifold-3d';
import { RingCentroid } from './footprint-enlarge.js';
import { PointInRing, RingArea } from './footprint-geometry.js';
import { NudgeDirections } from './landmark-placement.js';

// Footprint pieces smaller than this (mm²) are cut-off crumbs
const minPieceMm2 = 1e-3;

/**
 * A landmark model to place: its ref and the bytes of its STL.
 */
export interface LandmarkModelInput {
  ref: LandmarkModelRef;
  bytes: Uint8Array;
}

/**
 * Where a landmark model went: its ref, scale and printed height, the
 * center it stands on (mm, after any nudge), and its footprint pieces
 * (open rings in mm, outer counter-clockwise first, holes clockwise;
 * several pieces when it was cut).
 */
export interface PlacedLandmarkModel {
  ref: LandmarkModelRef;
  scale: number;
  heightMm: number;
  centerMm: PlanePoint;
  pieces: PlanePoint[][][];
}

/**
 * Result of `PlaceLandmarkModels`: the placed models, how many could not
 * be read or found no place, and what other buildings must avoid (the
 * placed footprints grown by `buildingClearanceMm`, null when none).
 */
export interface LandmarkModelPlacement {
  placed: PlacedLandmarkModel[];
  failedCount: number;
  obstacle: CrossSection | null;
}

/**
 * What the placement needs besides the models: the area, its outline (mm),
 * the route (mm, with its printed width) and the nozzle (the model size and
 * thin parts, `nozzleProfiles`).
 */
export interface LandmarkModelContext {
  area: BuildingLayerArea;
  outlineMm: PlanePoint[];
  routeMm: PlanePoint[];
  routeWidthMm: number;
  nozzleMm: NozzleMm;
}

/**
 * A [lon, lat] point in mm at print scale around the area center, like the
 * buildings and the route.
 */
export function PointMm(point: LonLat, area: BuildingLayerArea): PlanePoint {
  const mmPerMeter = area.sizeMm / area.sizeMeters;
  const [x, y] = ToLocalMeters([point], [area.centerLon, area.centerLat])[0];

  return [x * mmPerMeter, y * mmPerMeter];
}

/**
 * The landmark models of an area: those whose point is inside the outline,
 * oldest first (the id breaks ties), at most `maxPerLayer`.
 */
export function ModelsInOutline(
  refs: readonly LandmarkModelRef[],
  area: BuildingLayerArea,
): LandmarkModelRef[] {
  const outlineMm = BuildFrameOutlineMm(area.shape, area.sizeMm);

  return refs
    .filter((ref) => PointInRing(PointMm(ref.point, area), outlineMm))
    .sort(
      (a, b) =>
        a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
    )
    .slice(0, landmarkModelLimits.maxPerLayer);
}

/**
 * The OSM data without what the landmark models replace:
 * - the building each model replaces: the one with its osmId, else the one
 *   whose outer ring holds its point (a model placed on a point has no
 *   osmId; it replaces a building only when it stands in one)
 * - the fame places the model takes (so no other building of the same
 *   grounds inherits them): places with the model's QID, areas that hold
 *   its point, and nodes inside the replaced building
 */
export function WithoutReplacedBuildings(
  osm: StoredOsmData,
  refs: readonly LandmarkModelRef[],
): StoredOsmData {
  if (refs.length === 0) {
    return osm;
  }

  const removedBuildings = new Set<string>();
  const removedPlaces = new Set<string>();

  for (const ref of refs) {
    const replaced =
      (ref.osmId === null
        ? undefined
        : osm.buildings.find((building) => building.osmId === ref.osmId)) ??
      osm.buildings.find((building) =>
        PointInRing(ref.point, building.rings[0]),
      );

    if (replaced) {
      removedBuildings.add(replaced.osmId);
    }

    for (const place of osm.famePlaces) {
      const sameQid =
        ref.wikidata !== null && place.tags.wikidata === ref.wikidata;
      const holdsPoint =
        place.rings !== null && PointInRing(ref.point, place.rings[0]);
      const insideReplaced =
        replaced !== undefined &&
        place.point !== null &&
        PointInRing(place.point, replaced.rings[0]);

      if (sameQid || holdsPoint || insideReplaced) {
        removedPlaces.add(place.osmId);
      }
    }
  }

  return {
    ...osm,
    buildings: osm.buildings.filter(
      (building) => !removedBuildings.has(building.osmId),
    ),
    famePlaces: osm.famePlaces.filter(
      (place) => !removedPlaces.has(place.osmId),
    ),
  };
}

/**
 * Area-weighted centroid of a cross-section (null when empty).
 */
function SectionCentroid(section: CrossSection): PlanePoint | null {
  let area = 0;
  let x = 0;
  let y = 0;

  for (const polygon of section.toPolygons() as PlanePoint[][]) {
    const polygonArea = RingArea(polygon);
    const [cx, cy] = RingCentroid(polygon);

    area += polygonArea;
    x += cx * polygonArea;
    y += cy * polygonArea;
  }

  return Math.abs(area) < 1e-12 ? null : [x / area, y / area];
}

/**
 * Footprint pieces of a section as rings (open, mm): the outer ring first
 * (counter-clockwise), then the holes (clockwise). Crumbs are dropped.
 */
function SectionPieces(
  wasm: ManifoldToplevel,
  scope: WasmScope,
  section: CrossSection,
): PlanePoint[][][] {
  return DecomposeSection(wasm, section)
    .map((piece) => scope.Track(piece))
    .filter((piece) => piece.area() >= minPieceMm2)
    .map((piece) =>
      (piece.toPolygons() as PlanePoint[][])
        .map((ring) => ring.map(([x, y]): PlanePoint => [x, y]))
        .sort((a, b) => RingArea(b) - RingArea(a)),
    );
}

/**
 * Place the landmark models, oldest first. Each model's footprint (its
 * outline seen from above, from `PrepareLandmarkSolid`) is centered on its
 * point. When it overlaps the forbidden region by more than
 * `collisionAreaMm2` (the route + `routeClearanceMm`, the outside of the
 * outline, and each placed model + `spacingMm`), it is nudged on rings of
 * `nudgeRings` times its longest side, the direction away from the overlap
 * first. When no spot is free, it stays at its point and the forbidden part
 * is cut off. A model whose file cannot be read, or that is cut to nothing,
 * is skipped (`failedCount`). Roads, water and other buildings never stop a
 * model: they give way to it. Returns live manifolds in `obstacle` the
 * caller must delete.
 */
export function PlaceLandmarkModels(
  wasm: ManifoldToplevel,
  inputs: readonly LandmarkModelInput[],
  context: LandmarkModelContext,
): LandmarkModelPlacement {
  const scope = new WasmScope();
  const placed: PlacedLandmarkModel[] = [];
  const obstacleParts: CrossSection[] = [];
  let failedCount = 0;

  try {
    const outline = scope.Track(
      wasm.CrossSection.ofPolygons([context.outlineMm]),
    );
    const route = BuildRouteFootprint(
      wasm,
      context.routeMm,
      context.outlineMm,
      context.routeWidthMm,
    );
    const blockers: CrossSection[] = [];

    if (route) {
      scope.Track(route);
      blockers.push(
        scope.Track(
          route.offset(
            landmarkModelLimits.routeClearanceMm,
            'Round',
            2,
            routeGeometry.circleSegments,
          ),
        ),
      );
    }

    for (const { ref, bytes } of inputs) {
      let prepared: LandmarkSolid;

      try {
        prepared = PrepareLandmarkSolid(wasm, bytes, {
          sizeMm: context.area.sizeMm,
          nozzleMm: context.nozzleMm,
          rotationDeg: ref.rotationDeg,
        });
      } catch (error) {
        if (error instanceof StlParseError) {
          failedCount++;
          continue;
        }

        throw error;
      }

      prepared.solid.delete();
      prepared.base.delete();

      const footprint = scope.Track(prepared.footprint);
      const bounds = footprint.bounds();
      const longestSide = Math.max(
        bounds.max[0] - bounds.min[0],
        bounds.max[1] - bounds.min[1],
      );
      const blocked =
        blockers.length > 0
          ? scope.Track(wasm.CrossSection.union(blockers))
          : null;
      const origin = PointMm(ref.point, context.area);

      /**
       * The footprint at a center, and how much of it is forbidden.
       */
      const At = (center: PlanePoint) => {
        const moved = scope.Track(footprint.translate(center[0], center[1]));
        const outside = scope.Track(moved.subtract(outline));
        const hit = blocked ? scope.Track(moved.intersect(blocked)) : null;

        return {
          moved,
          overlap: outside.area() + (hit ? hit.area() : 0),
          hit,
          outside,
        };
      };

      const first = At(origin);
      let center = origin;

      if (first.overlap > landmarkModelLimits.collisionAreaMm2) {
        const overlapRegion = scope.Track(
          first.hit ? first.hit.add(first.outside) : first.outside,
        );
        const overlapCenter = SectionCentroid(overlapRegion);
        const push: PlanePoint = overlapCenter
          ? [origin[0] - overlapCenter[0], origin[1] - overlapCenter[1]]
          : [1, 0];
        let found: PlanePoint | null = null;

        rings: for (const [
          ringIndex,
          factor,
        ] of landmarkModelLimits.nudgeRings.entries()) {
          const radius = factor * longestSide;

          for (const [dx, dy] of NudgeDirections(
            landmarkModelLimits.nudgeDirections[ringIndex],
            push,
          )) {
            const candidate: PlanePoint = [
              origin[0] + dx * radius,
              origin[1] + dy * radius,
            ];

            if (At(candidate).overlap <= landmarkModelLimits.collisionAreaMm2) {
              found = candidate;
              break rings;
            }
          }
        }

        center = found ?? origin;
      }

      // Always cut what is left of the forbidden region (a tiny overlap, or
      // all of it when no free spot was found)
      const chosen = At(center).moved;
      const inside = scope.Track(chosen.intersect(outline));
      const cut = blocked ? scope.Track(inside.subtract(blocked)) : inside;
      const simplified = scope.Track(
        cut.simplify(landmarkModelLimits.footprintSimplifyMm),
      );
      const pieces = SectionPieces(wasm, scope, simplified);

      if (pieces.length === 0) {
        failedCount++;
        continue;
      }

      placed.push({
        ref,
        scale: prepared.scale,
        heightMm: prepared.heightMm,
        centerMm: center,
        pieces,
      });
      blockers.push(
        scope.Track(
          simplified.offset(landmarkModelLimits.spacingMm, 'Round', 2, 16),
        ),
      );
      obstacleParts.push(
        scope.Track(
          simplified.offset(
            landmarkModelLimits.buildingClearanceMm,
            'Round',
            2,
            16,
          ),
        ),
      );
    }

    return {
      placed,
      failedCount,
      obstacle:
        obstacleParts.length > 0
          ? scope.Release(scope.Track(wasm.CrossSection.union(obstacleParts)))
          : null,
    };
  } finally {
    scope.Dispose();
  }
}
