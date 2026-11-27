import { CreateRpcError, type PlanePoint } from '@app/common';
import {
  apiErrorCodes,
  buildingGeometry,
  generationLimits,
} from '@app/contracts';
import type {
  CrossSection,
  Manifold,
  ManifoldToplevel,
} from 'manifold-3d';
import { WasmScope } from '../manifold/wasm-scope.js';
import type { SurfaceSampler } from '../mesh/surface-sampler.js';
import { RouteCleanupRadii } from '../route/route-footprint.js';
import type { BuildingMm } from './building-layer-reader.js';

/**
 * Interior ground samples per side at most, so a large building stays cheap.
 */
const maxLatticeSide = 32;
const clearSegments = 16;

/**
 * Settings of the buildings cutter.
 * - `zScale`: model mm per real meter of height (same as the terrain, exaggeration included).
 * - `cellMm`: ground sample spacing (the grid cell on the model).
 * - `obstacles`: what wins over buildings (the route ribbon, recessed water
 *   and roads); buildings are cleared from it.
 */
export interface BuildingsCutterOptions {
  zScale: number;
  cellMm: number;
  obstacles: CrossSection | null;
}

/**
 * The buildings part shape (`cutter`), the pocket the body gives up (the same
 * shape grown by `partGapMm` on the walls and the floor), and how many
 * buildings were extruded. The caller must delete `cutter` and `pocket`.
 */
export interface BuildingsCutter {
  cutter: Manifold;
  pocket: Manifold;
  count: number;
}

/**
 * True when a point is inside an open ring (ray casting).
 */
function IsInsideRing(x: number, y: number, ring: PlanePoint[]): boolean {
  let inside = false;

  for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index++) {
    const [xi, yi] = ring[index];
    const [xj, yj] = ring[previous];

    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }

  return inside;
}

/**
 * Lowest and highest terrain top (mm) under a footprint: sampled at the
 * vertices, along every edge each `stepMm`, and on a lattice inside the ring
 * (at most `maxLatticeSide` points per side).
 */
export function SampleGroundRange(
  ring: PlanePoint[],
  sampler: SurfaceSampler,
  stepMm: number,
): { min: number; max: number } {
  let min = Infinity;
  let max = -Infinity;
  const Visit = (x: number, y: number): void => {
    const z = sampler(x, y);

    min = Math.min(min, z);
    max = Math.max(max, z);
  };

  // Vertices and points along each edge
  for (let index = 0; index < ring.length; index++) {
    const [ax, ay] = ring[index];
    const [bx, by] = ring[(index + 1) % ring.length];
    const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / stepMm));

    for (let step = 0; step < steps; step++) {
      Visit(ax + ((bx - ax) * step) / steps, ay + ((by - ay) * step) / steps);
    }
  }

  const xs = ring.map((point) => point[0]);
  const ys = ring.map((point) => point[1]);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const latticeStep = Math.max(
    stepMm,
    Math.max(maxX - minX, maxY - minY) / maxLatticeSide,
  );

  // Interior lattice (cell centers)
  for (let x = minX + latticeStep / 2; x < maxX; x += latticeStep) {
    for (let y = minY + latticeStep / 2; y < maxY; y += latticeStep) {
      if (IsInsideRing(x, y, ring)) {
        Visit(x, y);
      }
    }
  }

  return { min, max };
}

/**
 * Region where buildings may stand: all footprints minus the obstacles.
 * Next to the obstacles, an opening (shrink then grow by the cleanup radius
 * of a minimum-feature ribbon, 0.32 mm) removes slivers left by the cut, while
 * 0.8 mm wide pieces survive; farther away the footprints are kept as they
 * are, so they still match the map. Null when nothing is left.
 */
function ClearObstacles(
  wasm: ManifoldToplevel,
  scope: WasmScope,
  sections: CrossSection[],
  obstacles: CrossSection,
): CrossSection | null {
  const { openRadius } = RouteCleanupRadii(generationLimits.minFeatureMm);
  const footprints = scope.Track(wasm.CrossSection.union(sections));
  const cut = scope.Track(footprints.subtract(obstacles));
  const shrunk = scope.Track(cut.offset(-openRadius, 'Miter', 2));
  const opened = scope.Track(shrunk.offset(openRadius, 'Miter', 2));
  const near = scope.Track(
    obstacles.offset(
      generationLimits.minFeatureMm,
      'Round',
      2,
      clearSegments,
    ),
  );
  const far = scope.Track(cut.subtract(near));
  const nearKept = scope.Track(opened.intersect(near));
  const allowed = scope.Track(far.add(nearKept));

  return allowed.isEmpty() || allowed.area() <= 0 ? null : allowed;
}

/**
 * One solid holding every building, or null when there is none.
 * Each building is a flat-roofed prism:
 * - bottom: `embedMm` below the lowest ground under its footprint
 * - roof: ground + height x zScale (clamped to `maxPrintHeightMm`), and at
 *   least `minRoofClearanceMm` above the highest ground under it
 * The prisms are unioned, then cleared from the obstacles (route, water,
 * roads), which win over buildings. The pocket is the same shape grown by `partGapMm` on the
 * walls and the floor (exact, from 2D offsets), so the body never touches the
 * buildings. Returns live manifolds the caller must delete.
 */
export function BuildBuildingsCutter(
  wasm: ManifoldToplevel,
  buildings: BuildingMm[],
  sampler: SurfaceSampler,
  options: BuildingsCutterOptions,
): BuildingsCutter | null {
  if (buildings.length === 0) {
    return null;
  }

  const scope = new WasmScope();
  const gap = generationLimits.partGapMm;

  /**
   * Prism of a section from `baseZ` to `roofZ` (the extrusion is freed).
   */
  const Prism = (section: CrossSection, baseZ: number, roofZ: number) => {
    const extruded = scope.Track(section.extrude(roofZ - baseZ));
    const prism = scope.Track(extruded.translate(0, 0, baseZ));

    scope.Free(extruded);

    return prism;
  };

  /**
   * Union of prisms (the prisms are freed).
   */
  const Union = (prisms: Manifold[]) => {
    const union = scope.Track(wasm.Manifold.union(prisms));

    prisms.forEach((prism) => scope.Free(prism));

    return union;
  };

  try {
    const sections: CrossSection[] = [];
    const prisms: Manifold[] = [];
    const pocketPrisms: Manifold[] = [];
    let bottomZ = Infinity;
    let topZ = -Infinity;

    for (const building of buildings) {
      const section = scope.Track(wasm.CrossSection.ofPolygons(building.rings));

      if (section.isEmpty() || section.area() <= 0) {
        continue;
      }

      const ground = SampleGroundRange(building.rings[0], sampler, options.cellMm);
      const heightMm = Math.min(
        building.heightM * options.zScale,
        buildingGeometry.maxPrintHeightMm,
      );
      const baseZ = ground.min - buildingGeometry.embedMm;
      const roofZ = Math.max(
        ground.min + heightMm,
        ground.max + buildingGeometry.minRoofClearanceMm,
      );
      const grown = scope.Track(section.offset(gap, 'Miter', 2));

      prisms.push(Prism(section, baseZ, roofZ));
      pocketPrisms.push(Prism(grown, baseZ - gap, roofZ));
      scope.Free(grown);
      sections.push(section);
      bottomZ = Math.min(bottomZ, baseZ - gap);
      topZ = Math.max(topZ, roofZ);
    }

    if (prisms.length === 0) {
      return null;
    }

    let cutter = Union(prisms);
    let pocket = Union(pocketPrisms);

    // The route, water and roads win: no building over them
    if (options.obstacles) {
      const allowed = ClearObstacles(wasm, scope, sections, options.obstacles);

      if (!allowed) {
        return null;
      }

      const allowedGrown = scope.Track(allowed.offset(gap, 'Miter', 2));
      const columnBottom = bottomZ - 1;
      const columnTop = topZ + 1;

      cutter = scope.Track(
        cutter.intersect(Prism(allowed, columnBottom, columnTop)),
      );
      pocket = scope.Track(
        pocket.intersect(Prism(allowedGrown, columnBottom, columnTop)),
      );
    }

    for (const [name, solid] of [
      ['cutter', cutter],
      ['pocket', pocket],
    ] as const) {
      const status = solid.status();

      if (status !== 'NoError') {
        throw CreateRpcError(
          apiErrorCodes.modelFailed,
          `Buildings ${name} is not a valid manifold (${status})`,
        );
      }
    }

    if (cutter.isEmpty()) {
      return null;
    }

    return {
      cutter: scope.Release(cutter),
      pocket: scope.Release(pocket),
      count: prisms.length,
    };
  } finally {
    scope.Dispose();
  }
}
