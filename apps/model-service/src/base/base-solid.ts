import { BuildFrameOutlineMm, CreateRpcError } from '@app/common';
import {
  apiErrorCodes,
  baseGeometry,
  magnetGeometry,
  type FrameShape,
  type FrameSizeMm,
  type ModelBase,
} from '@app/contracts';
import type { Manifold, ManifoldToplevel } from 'manifold-3d';
import { CountBadEdges } from '../export/mesh-check.js';
import { WasmScope } from '../manifold/wasm-scope.js';
import { ToSolidMesh, type SolidMesh } from '../mesh/terrain-solid.js';
import { BuildBaseLayout } from './base-layout.js';
import { BuildTextSection } from './base-text.js';
import { BuildMagnetHoleCutter } from './magnet-holes.js';

/**
 * How far cutters reach past the face they open through (into the empty
 * pocket), so no cutter face lies on a face of the tray.
 */
const cutterOvershootMm = 1;
const boundsToleranceMm = 0.01;

// Thickness of the thin slabs the lead-in chamfer is hulled from
const slabMm = 0.01;

/**
 * Height of the pocket floor above the bottom: a magnet hole plus the solid
 * under it.
 */
export const basePocketFloorMm =
  magnetGeometry.holeDepthMm + baseGeometry.holeFloorMm;

/**
 * Total base height: the pocket floor plus the pocket depth.
 */
export const baseHeightMm = basePocketFloorMm + baseGeometry.pocketDepthMm;

/**
 * A built base: its mesh and the facts stored with a model.
 */
export interface BaseBuild {
  mesh: SolidMesh;
  info: ModelBase;
}

/**
 * Build the base tray for a frame shape and size, bottom at z = 0, centered
 * like the terrain piece (the frame outline's frame). Returns a live
 * manifold the caller must delete.
 * - Tray: the cut outline grown by the pocket clearance plus the rim width,
 *   `baseHeightMm` tall.
 * - Pocket: the outline grown by the clearance, from the pocket floor up,
 *   with a 45 degree lead-in chamfer at the top (hull of two convex prisms;
 *   every frame outline is convex).
 * - The text, engraved `engraveDepthMm` into the pocket floor, centered on
 *   the layout center.
 * - Magnet holes in the pocket floor, at the same places as in the terrain.
 * Checks: valid, genus 0, bounds equal to the tray outline and height.
 */
export function BuildBaseManifold(
  wasm: ManifoldToplevel,
  shape: FrameShape,
  sizeMm: FrameSizeMm,
): Manifold {
  const scope = new WasmScope();

  try {
    const clearance = baseGeometry.pocketClearanceMm;
    const chamfer = baseGeometry.chamferMm;
    const layout = BuildBaseLayout(shape, sizeMm);
    const section = scope.Track(
      wasm.CrossSection.ofPolygons([BuildFrameOutlineMm(shape, sizeMm)]),
    );
    const traySection = scope.Track(
      section.offset(clearance + baseGeometry.rimWidthMm[sizeMm], 'Miter', 2),
    );
    const tray = scope.Track(traySection.extrude(baseHeightMm));

    // Vertical pocket walls up to the chamfer. The lead-in is the hull of a
    // thin slab at the wall top and a wider slab above the tray, so its
    // faces run at 45 degrees from the wall top (a hull with the whole wall
    // would slope from the floor)
    const pocketSection = scope.Track(section.offset(clearance, 'Miter', 2));
    const wallTopMm = baseHeightMm - chamfer;
    const walls = scope.Track(
      scope
        .Track(pocketSection.extrude(wallTopMm - basePocketFloorMm))
        .translate([0, 0, basePocketFloorMm]),
    );
    const wallRim = scope.Track(
      scope
        .Track(pocketSection.extrude(slabMm))
        .translate([0, 0, wallTopMm - slabMm]),
    );
    const flareSection = scope.Track(
      section.offset(clearance + chamfer + cutterOvershootMm, 'Miter', 2),
    );
    const flare = scope.Track(
      scope
        .Track(flareSection.extrude(slabMm))
        .translate([0, 0, baseHeightMm + cutterOvershootMm]),
    );
    const leadIn = scope.Track(wasm.Manifold.hull([wallRim, flare]));
    const pocket = scope.Track(wasm.Manifold.union([walls, leadIn]));

    // Text engraved into the pocket floor
    const textSection = scope.Track(
      BuildTextSection(
        wasm,
        baseGeometry.text,
        baseGeometry.textCapRatio * sizeMm,
        baseGeometry.textCapRatio * baseGeometry.textStrokeRatio * sizeMm,
        layout.center,
      ),
    );
    const textBottomMm = basePocketFloorMm - baseGeometry.engraveDepthMm;
    const text = scope.Track(
      scope
        .Track(textSection.extrude(baseGeometry.engraveDepthMm + cutterOvershootMm))
        .translate([0, 0, textBottomMm]),
    );
    const holes = scope.Track(
      BuildMagnetHoleCutter(
        wasm,
        layout.holes,
        basePocketFloorMm - magnetGeometry.holeDepthMm,
        basePocketFloorMm + cutterOvershootMm,
      ),
    );
    const cutters = scope.Track(wasm.Manifold.union([pocket, text, holes]));
    const base = scope.Track(tray.subtract(cutters));

    CheckBase(base, traySection.bounds());

    return scope.Release(base);
  } finally {
    scope.Dispose();
  }
}

/**
 * Throw MODEL_FAILED unless the base is a valid closed solid of genus 0
 * whose footprint matches the tray outline and whose height is
 * `baseHeightMm`.
 */
function CheckBase(
  base: Manifold,
  trayBounds: { min: [number, number]; max: [number, number] },
): void {
  const status = base.status();

  if (status !== 'NoError' || base.isEmpty() || base.genus() !== 0) {
    throw CreateRpcError(
      apiErrorCodes.modelFailed,
      `Base is not a valid manifold (${status}, genus ${base.genus()})`,
    );
  }

  const box = base.boundingBox();
  const expected = [
    trayBounds.min[0],
    trayBounds.min[1],
    0,
    trayBounds.max[0],
    trayBounds.max[1],
    baseHeightMm,
  ];
  const actual = [...box.min, ...box.max];

  if (
    actual.some(
      (value, index) => Math.abs(value - expected[index]) > boundsToleranceMm,
    )
  ) {
    throw CreateRpcError(
      apiErrorCodes.modelFailed,
      `Base bounds ${actual.join(',')} do not match the tray`,
    );
  }

  const mesh = base.getMesh();

  if (CountBadEdges(new Uint32Array(mesh.triVerts), mesh.numVert) > 0) {
    throw CreateRpcError(
      apiErrorCodes.modelFailed,
      'Base has open or duplicated edges',
    );
  }
}

/**
 * Round to a number of decimals.
 */
function Round(value: number, decimals: number): number {
  const factor = 10 ** decimals;

  return Math.round(value * factor) / factor;
}

/**
 * Build the base and copy it out as a plain mesh with its facts. Every WASM
 * object is deleted before returning.
 */
export function BuildBaseMesh(
  wasm: ManifoldToplevel,
  shape: FrameShape,
  sizeMm: FrameSizeMm,
): BaseBuild {
  const base = BuildBaseManifold(wasm, shape, sizeMm);

  try {
    const mesh = ToSolidMesh(base);
    const { min, max } = mesh.boundingBox;

    return {
      mesh,
      info: {
        widthMm: Round(max[0] - min[0], 2),
        depthMm: Round(max[1] - min[1], 2),
        heightMm: Round(max[2] - min[2], 2),
        pocketFloorMm: Round(basePocketFloorMm, 2),
        triangleCount: mesh.triangleCount,
        volumeMm3: Round(mesh.volume, 1),
      },
    };
  } finally {
    base.delete();
  }
}

/**
 * Builds each base once per process: the base depends only on the frame
 * shape and size.
 */
export class BaseMeshCache {
  private readonly builds = new Map<string, BaseBuild>();

  /**
   * The base of a shape and size, built on first use.
   */
  Get(wasm: ManifoldToplevel, shape: FrameShape, sizeMm: FrameSizeMm): BaseBuild {
    const key = `${shape}-${sizeMm}`;
    const cached = this.builds.get(key);

    if (cached) {
      return cached;
    }

    const build = BuildBaseMesh(wasm, shape, sizeMm);

    this.builds.set(key, build);

    return build;
  }
}
