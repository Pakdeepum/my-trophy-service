import { type PlanePoint, DecomposeSolid, WasmScope } from '@app/common';
import { generationLimits, type ModelPartRole } from '@app/contracts';
import type { Manifold, ManifoldToplevel } from 'manifold-3d';

/**
 * A part that claims the volume of a cutter (e.g. the route ribbon).
 * `clearance` is what earlier parts give up: the cutter grown by `partGapMm`.
 * When missing, it is built with `BuildClearance`. `skipRoles` are earlier
 * parts known to stay clear of it (already cut back in 2D), so they are not
 * cut again: a boolean on a large part costs seconds.
 */
export interface PartClaim {
  role: ModelPartRole;
  cutter: Manifold;
  clearance?: Manifold;
  skipRoles?: readonly ModelPartRole[];
}

/**
 * One assembled part. The caller must delete `solid`.
 */
export interface AssembledPart {
  role: ModelPartRole;
  solid: Manifold;
}

const tallMarginMm = 5;

/**
 * Pieces of a part smaller than this are dropped. Where two clearances almost
 * meet, booleans can leave sub-micron slivers; the smallest printable building
 * (0.8 x 0.8 x 0.6 mm) is far larger.
 */
const minPieceVolumeMm3 = 0.001;

/**
 * Drop sliver pieces from a part, keeping at least its largest piece.
 * Returns the cleaned part (a new manifold tracked by `scope`, or the same one
 * when nothing changed). A replaced `solid` is freed if `scope` tracks it.
 */
export function DropSlivers(
  wasm: ManifoldToplevel,
  scope: WasmScope,
  solid: Manifold,
): Manifold {
  const pieces = DecomposeSolid(wasm, solid).map((piece) => scope.Track(piece));

  if (pieces.length <= 1) {
    pieces.forEach((piece) => scope.Free(piece));

    return solid;
  }

  const largest = pieces.reduce((best, piece) =>
    piece.volume() > best.volume() ? piece : best,
  );
  const kept = pieces.filter(
    (piece) => piece === largest || piece.volume() >= minPieceVolumeMm3,
  );

  if (kept.length === pieces.length) {
    pieces.forEach((piece) => scope.Free(piece));

    return solid;
  }

  const cleaned = scope.Track(wasm.Manifold.compose(kept));

  pieces.forEach((piece) => scope.Free(piece));
  scope.Free(solid);

  return cleaned;
}

/**
 * Keep only the largest piece of a part. The body must be one piece: on very
 * steep slopes its own tessellation can rise above the route ribbon's top,
 * and the claims then cut small fragments loose from it. Returns the cleaned
 * part (a new manifold tracked by `scope`, or the same one when it is one
 * piece). A replaced `solid` is freed if `scope` tracks it.
 */
export function KeepLargestPiece(
  wasm: ManifoldToplevel,
  scope: WasmScope,
  solid: Manifold,
): Manifold {
  const pieces = DecomposeSolid(wasm, solid).map((piece) => scope.Track(piece));

  if (pieces.length <= 1) {
    pieces.forEach((piece) => scope.Free(piece));

    return solid;
  }

  const largest = pieces.reduce((best, piece) =>
    piece.volume() > best.volume() ? piece : best,
  );

  pieces.forEach((piece) => {
    if (piece !== largest) {
      scope.Free(piece);
    }
  });
  scope.Free(solid);

  return largest;
}

/**
 * Rebuild a solid from its own mesh. Building a manifold from a mesh
 * collapses degenerate triangles (edges far below 0.001 mm), so sub-micron
 * handles that booleans leave where several clearances meet on steep slopes
 * (seen with a 0.4 mm route) are removed; export rounding would merge those
 * vertices anyway. Returns a new manifold; the caller frees `solid`.
 */
export function RebuildFromMesh(
  wasm: ManifoldToplevel,
  solid: Manifold,
): Manifold {
  return new wasm.Manifold(solid.getMesh());
}

/**
 * How far below the copies go, in gaps. A sloped floor needs the copies moved
 * sideways to also drop by (1 + slope) gaps to cover its downhill bottom
 * edge; 5 covers slopes up to 4:1 (76 degrees).
 */
const clearanceDropGaps = 5;

/**
 * A solid grown sideways and below by about `gapMm`: the union of the solid,
 * a copy moved straight down 5 gaps and 4 copies moved diagonally (+-gap,
 * +-gap) and down 5 gaps. A diagonal copy moves any vertical wall out by at
 * least one gap. The copies reuse the same vertices, so the gap does not
 * depend on how the surface was meshed (fine for parts whose top is above
 * everything else, like the route ribbon). Returns a live manifold the caller
 * must delete.
 */
export function BuildClearance(
  wasm: ManifoldToplevel,
  solid: Manifold,
  gapMm: number,
): Manifold {
  const scope = new WasmScope();
  const drop = -clearanceDropGaps * gapMm;
  const shifts: Array<[number, number]> = [
    [0, 0],
    [gapMm, gapMm],
    [gapMm, -gapMm],
    [-gapMm, gapMm],
    [-gapMm, -gapMm],
  ];

  try {
    const copies = shifts.map(([dx, dy]) =>
      scope.Track(solid.translate(dx, dy, drop)),
    );

    return wasm.Manifold.union([solid, ...copies]);
  } finally {
    scope.Dispose();
  }
}

/**
 * Split the model into disjoint parts.
 * Claims are applied in order (later claims win): each claim's part is its
 * cutter trimmed flush to the outline, and every part before it gives up the
 * claim's clearance (the cutter grown by `partGapMm`). The hairline gap keeps
 * the parts disjoint after export rounding (touching faces would overlap).
 * A claim whose part is empty is skipped. Sliver pieces are dropped at the
 * end; the body keeps only its largest piece.
 * Takes ownership of `body`. Does not delete the cutters or clearances.
 */
export function AssembleParts(
  wasm: ManifoldToplevel,
  body: Manifold,
  claims: PartClaim[],
  outlineMm: PlanePoint[],
): AssembledPart[] {
  const scope = new WasmScope();
  const parts: AssembledPart[] = [{ role: 'body', solid: scope.Track(body) }];

  try {
    if (claims.length === 0) {
      return parts.map((part) => ({
        role: part.role,
        solid: scope.Release(part.solid),
      }));
    }

    // The trim prism must cover the body and every cutter (buildings can rise
    // far above the body), or a claim would be cut off silently
    const boxes = [
      body,
      ...claims.flatMap((claim) =>
        claim.clearance ? [claim.cutter, claim.clearance] : [claim.cutter],
      ),
    ].map((solid) => solid.boundingBox());
    const bottomZ = Math.min(...boxes.map((box) => box.min[2]));
    const topZ = Math.max(...boxes.map((box) => box.max[2]));
    const height = topZ - bottomZ + 2 * tallMarginMm;
    const section = scope.Track(wasm.CrossSection.ofPolygons([outlineMm]));
    const prism = scope.Track(section.extrude(height));

    // Outline prism taller than anything a cutter reaches, used to trim flush
    const tall = scope.Track(prism.translate(0, 0, bottomZ - tallMarginMm));

    for (const claim of claims) {
      const claimed = scope.Track(claim.cutter.intersect(tall));

      if (claimed.isEmpty()) {
        scope.Free(claimed);
        continue;
      }

      const clearance =
        claim.clearance ??
        scope.Track(
          BuildClearance(wasm, claim.cutter, generationLimits.partGapMm),
        );

      // Earlier parts give up the claimed volume plus the hairline gap
      for (const part of parts) {
        if (claim.skipRoles?.includes(part.role)) {
          continue;
        }

        const remaining = scope.Track(part.solid.subtract(clearance));

        // Evaluate every part but the body at once. Left lazy, manifold
        // merges a part's subtractions into one and unions all the later
        // clearances again for each part; evaluating at once took 0.3 to
        // 0.7 s off the assembly of 200 mm test models, with the same RAM.
        // The body stays lazy: it needs that union of every clearance anyway.
        if (part.role !== 'body') {
          remaining.numTri();
        }

        scope.Free(part.solid);
        part.solid = remaining;
      }

      scope.Free(clearance);
      parts.push({ role: claim.role, solid: claimed });
    }

    for (const part of parts) {
      part.solid =
        part.role === 'body'
          ? KeepLargestPiece(wasm, scope, part.solid)
          : DropSlivers(wasm, scope, part.solid);
    }

    return parts.map((part) => ({
      role: part.role,
      solid: scope.Release(part.solid),
    }));
  } finally {
    scope.Dispose();
  }
}
