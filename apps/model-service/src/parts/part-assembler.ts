import type { PlanePoint } from '@app/common';
import type { ModelPartRole } from '@app/contracts';
import type { Manifold, ManifoldToplevel } from 'manifold-3d';
import { WasmScope } from '../manifold/wasm-scope.js';

/**
 * A part that claims the volume of a cutter (e.g. the route ribbon).
 */
export interface PartClaim {
  role: ModelPartRole;
  cutter: Manifold;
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
 * Split the model into disjoint parts that share faces.
 * Claims are applied in order (later claims win): each claim's part is its
 * cutter trimmed flush to the outline, and the cutter is subtracted from
 * every part before it. A claim whose part is empty is skipped.
 * Takes ownership of `body`. Does not delete the cutters.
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
    const boxes = [body, ...claims.map((claim) => claim.cutter)].map((solid) =>
      solid.boundingBox(),
    );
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

      // Earlier parts give up the claimed volume
      for (const part of parts) {
        const remaining = scope.Track(part.solid.subtract(claim.cutter));

        scope.Free(part.solid);
        part.solid = remaining;
      }

      parts.push({ role: claim.role, solid: claimed });
    }

    return parts.map((part) => ({
      role: part.role,
      solid: scope.Release(part.solid),
    }));
  } finally {
    scope.Dispose();
  }
}
