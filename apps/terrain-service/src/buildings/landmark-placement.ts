import {
  DecomposeSection,
  RouteCleanupRadii,
  WasmScope,
  type PlanePoint,
} from '@app/common';
import {
  landmarkLimits,
  routeGeometry,
  type NozzleProfile,
} from '@app/contracts';
import type { CrossSection, ManifoldToplevel } from 'manifold-3d';
import {
  MinWidthAxis,
  RingCentroid,
  StretchToMinWidth,
} from './footprint-enlarge.js';
import { RingArea } from './footprint-geometry.js';

/**
 * Where one landmark went: the index of its candidate, and its footprint
 * pieces (open rings in mm, outer counter-clockwise first, holes clockwise;
 * several pieces when it was cut).
 */
export interface PlacedLandmark {
  index: number;
  pieces: PlanePoint[][][];
}

/**
 * Input of `PlaceLandmarks`: the candidate footprints in score order (open
 * counter-clockwise rings, mm), the fixed obstacles (null when there are
 * none), the outline and the nozzle's limits (`nozzleProfiles`).
 */
export interface PlacementInput {
  rings: PlanePoint[][];
  obstacles: CrossSection | null;
  outlineMm: PlanePoint[];
  profile: NozzleProfile;
}

/**
 * Result of `PlaceLandmarks`: the placed landmarks and how many candidates
 * found no place.
 */
export interface PlacementResult {
  placed: PlacedLandmark[];
  droppedCount: number;
}

/**
 * Directions to nudge in, `count` evenly spaced, the one closest to `push`
 * first (then by angle distance, stable).
 */
export function NudgeDirections(count: number, push: PlanePoint): PlanePoint[] {
  const pushAngle = Math.atan2(push[1], push[0]);
  const directions = Array.from({ length: count }, (_, index) => {
    const angle = pushAngle + (2 * Math.PI * index) / count;

    return {
      index,
      vector: [Math.cos(angle), Math.sin(angle)] as PlanePoint,
      distance: Math.min(index, count - index),
    };
  });

  return directions
    .sort((a, b) => a.distance - b.distance || a.index - b.index)
    .map((direction) => direction.vector);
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
 * Places landmarks one at a time and remembers them, so each later one
 * keeps the nozzle's `minWidthMm` (`profile`) from the placed ones.
 * `TryPlace` for one candidate:
 * 1. Stretch it to a short side of `minWidthMm` (wider buildings stay as
 *    they are and only try steps 2 and 5).
 * 2. Try the original center.
 * 3. Nudge: rings at `nudgeRings` times the short side, `nudgeDirections`
 *    per ring, the direction away from the overlap first.
 * 4. Shrink the short side to each of `shrinkWidthsMm`, then the nozzle's
 *    `enlargeWidthMm` (never below the building's own width) and repeat
 *    2-3.
 * 5. Cut: the full-size footprint at its center minus the forbidden region,
 *    opened by the cleanup radius of the nozzle's `minWidthMm` (0.36 mm for
 *    0.9 mm); pieces at least `minWidthMm` wide and `minAreaMm2` large are
 *    kept.
 * 6. Otherwise it does not fit (null).
 * The forbidden region is the obstacles, the outside of the outline, and
 * every placed landmark grown by `minWidthMm`. A collision is an overlap over
 * `collisionAreaMm2`. Work happens in a box around each candidate, so the
 * booleans stay small. Call `Dispose` when done.
 */
export class LandmarkPlacer {
  private readonly scope = new WasmScope();
  private readonly outline: CrossSection;
  private readonly placedGrown: CrossSection[] = [];
  private readonly openRadius: number;
  private readonly maxRingFactor = Math.max(...landmarkLimits.nudgeRings);

  constructor(
    private readonly wasm: ManifoldToplevel,
    private readonly obstacles: CrossSection | null,
    outlineMm: PlanePoint[],
    private readonly profile: NozzleProfile,
  ) {
    this.outline = this.scope.Track(wasm.CrossSection.ofPolygons([outlineMm]));
    this.openRadius = RouteCleanupRadii(profile.minWidthMm).openRadius;
  }

  /**
   * Landmarks placed so far.
   */
  get PlacedCount(): number {
    return this.placedGrown.length;
  }

  /**
   * Place one candidate footprint (open counter-clockwise ring, mm). Returns
   * its pieces (outer ring first, then holes), or null when it does not fit.
   */
  TryPlace(ring: PlanePoint[]): PlanePoint[][][] | null {
    const { scope, wasm } = this;
    const ownWidth = MinWidthAxis(ring).width;
    const full = StretchToMinWidth(
      ring,
      landmarkLimits.minWidthMm,
      landmarkLimits.maxStretch,
    );
    const fullSection = scope.Track(wasm.CrossSection.ofPolygons([full.ring]));
    const forbidden = this.ForbiddenAround(fullSection, full.widthMm);
    let pieces: PlanePoint[][][] | null = null;

    /**
     * Overlap of a shape with the forbidden region (a tracked section).
     */
    const Overlap = (shape: CrossSection): CrossSection =>
      scope.Track(shape.intersect(forbidden));

    /**
     * True when a shape overlaps the forbidden region by at most
     * `collisionAreaMm2`.
     */
    const Fits = (shape: CrossSection): boolean => {
      const overlap = Overlap(shape);
      const fits = overlap.area() <= landmarkLimits.collisionAreaMm2;

      scope.Free(overlap);

      return fits;
    };

    try {
      const isWide = ownWidth >= landmarkLimits.minWidthMm;
      const widths = isWide
        ? [full.widthMm]
        : [
            full.widthMm,
            ...[
              ...landmarkLimits.shrinkWidthsMm,
              this.profile.enlargeWidthMm,
            ].filter((width) => width < full.widthMm && width >= ownWidth),
          ];

      for (const width of widths) {
        const stretched =
          width === full.widthMm
            ? full
            : StretchToMinWidth(ring, width, landmarkLimits.maxStretch);
        const shape = scope.Track(
          wasm.CrossSection.ofPolygons([stretched.ring]),
        );

        if (Fits(shape)) {
          pieces = [[stretched.ring]];
        } else if (!isWide) {
          pieces = this.Nudge(
            shape,
            stretched.ring,
            stretched.widthMm,
            Overlap,
            Fits,
          );
        }

        scope.Free(shape);

        if (pieces || isWide) {
          break;
        }
      }

      pieces ??= this.Cut(fullSection, forbidden);

      if (pieces) {
        this.Remember(pieces);
      }

      return pieces;
    } finally {
      scope.Free(forbidden);
      scope.Free(fullSection);
    }
  }

  /**
   * Delete every WASM object of the placer.
   */
  Dispose(): void {
    this.scope.Dispose();
  }

  /**
   * The forbidden region in a box around a footprint, wide enough for the
   * farthest nudge: the outside of the outline, the obstacles and the
   * placed landmarks (grown). A tracked section the caller frees.
   */
  private ForbiddenAround(
    section: CrossSection,
    widthMm: number,
  ): CrossSection {
    const { scope, wasm } = this;
    const bounds = section.bounds();
    const reach =
      Math.max(bounds.max[0] - bounds.min[0], bounds.max[1] - bounds.min[1]) +
      this.maxRingFactor * Math.max(widthMm, landmarkLimits.minWidthMm) +
      this.profile.minWidthMm;
    const square = scope.Track(
      wasm.CrossSection.square(
        [
          bounds.max[0] - bounds.min[0] + 2 * reach,
          bounds.max[1] - bounds.min[1] + 2 * reach,
        ],
        false,
      ),
    );
    const box = scope.Track(
      square.translate([bounds.min[0] - reach, bounds.min[1] - reach]),
    );
    const parts = [
      scope.Track(box.subtract(this.outline)),
      ...[this.obstacles, ...this.placedGrown]
        .filter((part): part is CrossSection => part !== null)
        .map((part) => scope.Track(part.intersect(box))),
    ];
    const forbidden = scope.Track(wasm.CrossSection.union(parts));

    parts.forEach((part) => scope.Free(part));
    scope.Free(box);
    scope.Free(square);

    return forbidden;
  }

  /**
   * Try the nudge rings around the original center, the direction away
   * from the overlap first. Returns the moved ring, or null.
   */
  private Nudge(
    shape: CrossSection,
    ring: PlanePoint[],
    widthMm: number,
    Overlap: (shape: CrossSection) => CrossSection,
    Fits: (shape: CrossSection) => boolean,
  ): PlanePoint[][][] | null {
    const { scope } = this;
    const overlap = Overlap(shape);
    const shapeCenter = SectionCentroid(shape);
    const overlapCenter = SectionCentroid(overlap);
    const push: PlanePoint =
      shapeCenter &&
      overlapCenter &&
      (shapeCenter[0] !== overlapCenter[0] ||
        shapeCenter[1] !== overlapCenter[1])
        ? [shapeCenter[0] - overlapCenter[0], shapeCenter[1] - overlapCenter[1]]
        : [1, 0];

    scope.Free(overlap);

    for (
      let ringIndex = 0;
      ringIndex < landmarkLimits.nudgeRings.length;
      ringIndex++
    ) {
      const distance = landmarkLimits.nudgeRings[ringIndex] * widthMm;

      for (const [dx, dy] of NudgeDirections(
        landmarkLimits.nudgeDirections[ringIndex],
        push,
      )) {
        const moved = scope.Track(
          shape.translate([dx * distance, dy * distance]),
        );
        const fits = Fits(moved);

        scope.Free(moved);

        if (fits) {
          return [
            [
              ring.map(([x, y]): PlanePoint => [
                x + dx * distance,
                y + dy * distance,
              ]),
            ],
          ];
        }
      }
    }

    return null;
  }

  /**
   * The footprint minus the forbidden region, opened, with only the pieces
   * that print (the nozzle's width and area). Null when none is left.
   */
  private Cut(
    section: CrossSection,
    forbidden: CrossSection,
  ): PlanePoint[][][] | null {
    const { scope, wasm } = this;
    const cut = scope.Track(section.subtract(forbidden));
    const shrunk = scope.Track(cut.offset(-this.openRadius, 'Miter', 2));
    const opened = scope.Track(shrunk.offset(this.openRadius, 'Miter', 2));
    const pieces: PlanePoint[][][] = [];

    for (const piece of DecomposeSection(wasm, opened)) {
      const polygons = piece.toPolygons() as PlanePoint[][];
      const outers = polygons.filter((polygon) => RingArea(polygon) > 0);

      if (
        outers.length === 1 &&
        piece.area() >= this.profile.minAreaMm2 &&
        MinWidthAxis(outers[0]).width >= this.profile.minWidthMm
      ) {
        pieces.push([
          outers[0],
          ...polygons.filter((polygon) => RingArea(polygon) < 0),
        ]);
      }

      piece.delete();
    }

    scope.Free(opened);
    scope.Free(shrunk);
    scope.Free(cut);

    return pieces.length > 0 ? pieces : null;
  }

  /**
   * Keep a placed landmark, grown by the nozzle's `minWidthMm`, for the
   * later ones.
   */
  private Remember(pieces: PlanePoint[][][]): void {
    const { scope, wasm } = this;
    const section = scope.Track(
      wasm.CrossSection.ofPolygons(pieces.flat(), 'Positive'),
    );

    this.placedGrown.push(
      scope.Track(
        section.offset(
          this.profile.minWidthMm,
          'Round',
          2,
          routeGeometry.circleSegments,
        ),
      ),
    );
    scope.Free(section);
  }
}

/**
 * Place candidate footprints in the given order (`LandmarkPlacer`) until
 * `landmarkLimits.maxLandmarks` fit.
 */
export function PlaceLandmarks(
  wasm: ManifoldToplevel,
  input: PlacementInput,
): PlacementResult {
  const placer = new LandmarkPlacer(
    wasm,
    input.obstacles,
    input.outlineMm,
    input.profile,
  );
  const placed: PlacedLandmark[] = [];
  let droppedCount = 0;

  try {
    for (let index = 0; index < input.rings.length; index++) {
      if (placed.length >= landmarkLimits.maxLandmarks) {
        break;
      }

      const pieces = placer.TryPlace(input.rings[index]);

      if (pieces) {
        placed.push({ index, pieces });
      } else {
        droppedCount++;
      }
    }

    return { placed, droppedCount };
  } finally {
    placer.Dispose();
  }
}
