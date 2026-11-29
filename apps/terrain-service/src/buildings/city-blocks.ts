import {
  DecomposeSection,
  RouteCleanupRadii,
  WasmScope,
  type PlanePoint,
} from '@app/common';
import {
  buildingLimits,
  cityBlockLimits,
  type NozzleProfile,
  type OsmBuilding,
} from '@app/contracts';
import type { CrossSection, ManifoldToplevel } from 'manifold-3d';
import {
  MinWidthAxis,
  RingCentroid,
  StretchToMinWidth,
} from './footprint-enlarge.js';
import { PointInRing, RingArea } from './footprint-geometry.js';

/**
 * One building that can join a block: its footprint in mm at print scale
 * (open rings, outer counter-clockwise first, printable holes clockwise),
 * clipped to the outline, and its area without the holes.
 */
export interface CityBlockMember {
  source: OsmBuilding;
  rings: PlanePoint[][];
  areaMm2: number;
}

/**
 * One feature of the city blocks mode: a block, or a tower that stands on
 * a block. `member` is the member that gives its median height.
 */
export interface CityBlock {
  kind: 'block' | 'tower';
  rings: PlanePoint[][];
  areaMm2: number;
  heightM: number;
  member: CityBlockMember;
}

/**
 * Input of `BuildCityBlocks`: the members, what the blocks must stay clear
 * of (the route, roads and water; null when there is none), the outline and
 * the nozzle's limits (`nozzleProfiles`).
 */
export interface CityBlockInput {
  members: CityBlockMember[];
  obstacles: CrossSection | null;
  outlineMm: PlanePoint[];
  profile: NozzleProfile;
}

/**
 * Result of `BuildCityBlocks`: blocks first, then towers, and how many
 * pieces were dropped below the floor.
 */
export interface CityBlockResult {
  blocks: CityBlock[];
  droppedSmallCount: number;
}

/**
 * A connected piece of a cross-section: its rings (outer counter-clockwise
 * first, then holes clockwise), area and hull minimum width.
 */
interface Piece {
  rings: PlanePoint[][];
  areaMm2: number;
  widthMm: number;
}

/**
 * How a footprint is treated: printed as it is, enlarged, or dropped.
 */
type SizeClass = 'printable' | 'enlarge' | 'drop';

/**
 * Size class of a footprint from its area and hull minimum width: printable
 * (the nozzle's minimum), at least the floor (`cityBlockLimits`), or smaller.
 */
export function SizeClassOf(
  areaMm2: number,
  widthMm: number,
  profile: NozzleProfile,
): SizeClass {
  if (areaMm2 >= profile.minAreaMm2 && widthMm >= profile.minWidthMm) {
    return 'printable';
  }

  return areaMm2 >= cityBlockLimits.floorAreaMm2 &&
    widthMm >= cityBlockLimits.floorWidthMm
    ? 'enlarge'
    : 'drop';
}

/**
 * Enlarge a small footprint (open counter-clockwise ring) to the printable
 * size of the nozzle: stretch it across its short side to `enlargeWidthMm`
 * (twice, since the other side can be the narrow one after the first
 * stretch), then scale it about its centroid up to `enlargeAreaMm2` when
 * still smaller.
 */
export function EnlargeToPrintable(
  ring: readonly PlanePoint[],
  profile: NozzleProfile,
): PlanePoint[] {
  const once = StretchToMinWidth(ring, profile.enlargeWidthMm, Infinity);
  const stretched = StretchToMinWidth(
    once.ring,
    profile.enlargeWidthMm,
    Infinity,
  ).ring;
  const areaMm2 = RingArea(stretched);

  if (areaMm2 <= 0 || areaMm2 >= profile.enlargeAreaMm2) {
    return stretched;
  }

  const factor = Math.sqrt(profile.enlargeAreaMm2 / areaMm2);
  const [cx, cy] = RingCentroid(stretched);

  return stretched.map(([x, y]): PlanePoint => [
    cx + (x - cx) * factor,
    cy + (y - cy) * factor,
  ]);
}

/**
 * The member with the area-weighted median height: members sorted by
 * height (then id), the first one where the running area reaches half of
 * the total.
 */
export function MedianMember(members: CityBlockMember[]): CityBlockMember {
  const sorted = members
    .slice()
    .sort(
      (a, b) =>
        a.source.heightM - b.source.heightM ||
        a.source.osmId.localeCompare(b.source.osmId),
    );
  const half = sorted.reduce((sum, member) => sum + member.areaMm2, 0) / 2;
  let running = 0;

  for (const member of sorted) {
    running += member.areaMm2;

    if (running >= half) {
      return member;
    }
  }

  return sorted[sorted.length - 1];
}

/**
 * Lowest height (m) of a tower on a block with this plinth height.
 */
export function TowerThresholdM(plinthM: number): number {
  return Math.max(
    cityBlockLimits.towerRatio * plinthM,
    plinthM + cityBlockLimits.towerExtraM,
  );
}

/**
 * True when a point is inside a piece (inside its outer ring and outside
 * its holes).
 */
function PieceContains(rings: PlanePoint[][], point: PlanePoint): boolean {
  return (
    PointInRing(point, rings[0]) &&
    !rings.slice(1).some((hole) => PointInRing(point, hole))
  );
}

/**
 * Points that tell where a ring is: its centroid, then its vertices moved
 * 1 % toward the centroid (for a concave ring whose centroid lies outside
 * it).
 */
function AnchorPoints(ring: PlanePoint[]): PlanePoint[] {
  const [cx, cy] = RingCentroid(ring);

  return [
    [cx, cy],
    ...ring.map(([x, y]): PlanePoint => [
      x + (cx - x) * 0.01,
      y + (cy - y) * 0.01,
    ]),
  ];
}

/**
 * Bounding box of a ring: [minX, minY, maxX, maxY].
 */
function RingBox(ring: PlanePoint[]): [number, number, number, number] {
  const xs = ring.map((point) => point[0]);
  const ys = ring.map((point) => point[1]);

  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/**
 * Uniform grid over item boxes, so a point only meets the items whose box
 * shares its cell.
 */
class BoxGrid {
  private readonly cells = new Map<string, number[]>();

  constructor(
    private readonly boxes: Array<[number, number, number, number]>,
    private readonly cellMm: number,
  ) {
    boxes.forEach((box, index) => {
      for (let x = this.Cell(box[0]); x <= this.Cell(box[2]); x++) {
        for (let y = this.Cell(box[1]); y <= this.Cell(box[3]); y++) {
          const key = `${x},${y}`;
          const list = this.cells.get(key);

          if (list) {
            list.push(index);
          } else {
            this.cells.set(key, [index]);
          }
        }
      }
    });
  }

  /**
   * Indexes of the items whose box holds the point.
   */
  At(point: PlanePoint): number[] {
    const list =
      this.cells.get(`${this.Cell(point[0])},${this.Cell(point[1])}`) ?? [];

    return list.filter((index) => {
      const box = this.boxes[index];

      return (
        point[0] >= box[0] &&
        point[1] >= box[1] &&
        point[0] <= box[2] &&
        point[1] <= box[3]
      );
    });
  }

  /**
   * Cell index of a coordinate.
   */
  private Cell(value: number): number {
    return Math.floor(value / this.cellMm);
  }
}

/**
 * Grid cell size for the member lookups (mm).
 */
const lookupCellMm = 4;

/**
 * The members of each piece: every member with an anchor point inside it
 * (a member cut by a street belongs to the pieces on both sides). A piece
 * with none (the middle of a building cut twice) takes the members whose
 * outer ring holds one of its own anchor points.
 */
function MembersByPiece(
  members: CityBlockMember[],
  pieces: Piece[],
): CityBlockMember[][] {
  const pieceGrid = new BoxGrid(
    pieces.map((piece) => RingBox(piece.rings[0])),
    lookupCellMm,
  );
  const result: CityBlockMember[][] = pieces.map(() => []);

  for (const member of members) {
    const hits = new Set<number>();

    for (const point of AnchorPoints(member.rings[0])) {
      for (const index of pieceGrid.At(point)) {
        if (!hits.has(index) && PieceContains(pieces[index].rings, point)) {
          hits.add(index);
        }
      }
    }

    hits.forEach((index) => result[index].push(member));
  }

  const memberGrid = new BoxGrid(
    members.map((member) => RingBox(member.rings[0])),
    lookupCellMm,
  );

  pieces.forEach((piece, index) => {
    if (result[index].length > 0) {
      return;
    }

    const found = new Set<number>();

    for (const point of AnchorPoints(piece.rings[0])) {
      for (const memberIndex of memberGrid.At(point)) {
        if (PointInRing(point, members[memberIndex].rings[0])) {
          found.add(memberIndex);
        }
      }
    }

    result[index] = [...found].map((memberIndex) => members[memberIndex]);
  });

  return result;
}

/**
 * Builds the blocks with tracked manifold-3d objects, sized for the nozzle
 * (`profile`): closed by half its `minWidthMm`, opened at the cleanup
 * radius of that width. Call `Dispose` when done.
 */
class BlockBuilder {
  private readonly scope = new WasmScope();
  private readonly openRadius: number;
  private readonly mergeMm: number;

  constructor(
    private readonly wasm: ManifoldToplevel,
    readonly profile: NozzleProfile,
  ) {
    this.openRadius = RouteCleanupRadii(profile.minWidthMm).openRadius;
    this.mergeMm = profile.minWidthMm / 2;
  }

  /**
   * Section of rings (Positive fill: overlapping footprints join, holes
   * stay open unless covered). Tracked.
   */
  Section(rings: PlanePoint[][]): CrossSection {
    return this.scope.Track(
      this.wasm.CrossSection.ofPolygons(rings, 'Positive'),
    );
  }

  /**
   * Close a section by half the nozzle's `minWidthMm` (fills gaps narrower
   * than that width). Tracked.
   */
  Close(section: CrossSection): CrossSection {
    const grown = this.scope.Track(section.offset(this.mergeMm, 'Miter', 2));
    const closed = this.scope.Track(grown.offset(-this.mergeMm, 'Miter', 2));

    this.scope.Free(grown);

    return closed;
  }

  /**
   * The part of a section inside `clip`. Tracked.
   */
  Intersect(section: CrossSection, clip: CrossSection): CrossSection {
    return this.scope.Track(section.intersect(clip));
  }

  /**
   * A section minus a region (the section itself when there is none).
   * Tracked.
   */
  Subtract(section: CrossSection, region: CrossSection | null): CrossSection {
    return region ? this.scope.Track(section.subtract(region)) : section;
  }

  /**
   * The connected pieces of a section with one outer ring each.
   */
  Pieces(section: CrossSection): Piece[] {
    const pieces: Piece[] = [];

    for (const part of DecomposeSection(this.wasm, section)) {
      const polygons = part.toPolygons() as PlanePoint[][];
      const outers = polygons.filter((polygon) => RingArea(polygon) > 0);

      if (outers.length === 1) {
        pieces.push({
          rings: [
            outers[0],
            ...polygons.filter((polygon) => RingArea(polygon) < 0),
          ],
          areaMm2: part.area(),
          widthMm: MinWidthAxis(outers[0]).width,
        });
      }

      part.delete();
    }

    return pieces;
  }

  /**
   * Final shape of footprints: union, close, simplify, keep inside `clip`,
   * subtract `obstacles`, open by the cleanup radius of a minimum feature
   * (removes slivers the cuts leave), and keep the printable pieces.
   */
  Finish(
    rings: PlanePoint[][],
    clip: CrossSection,
    obstacles: CrossSection | null,
  ): Piece[] {
    const { scope } = this;
    const closed = this.Close(this.Section(rings));
    const simplified = scope.Track(closed.simplify(buildingLimits.simplifyMm));
    const clipped = this.Intersect(simplified, clip);
    const cut = this.Subtract(clipped, obstacles);
    const shrunk = scope.Track(cut.offset(-this.openRadius, 'Miter', 2));
    const opened = scope.Track(shrunk.offset(this.openRadius, 'Miter', 2));

    return this.Pieces(opened).filter(
      (piece) =>
        SizeClassOf(piece.areaMm2, piece.widthMm, this.profile) === 'printable',
    );
  }

  /**
   * Delete every WASM object of the builder.
   */
  Dispose(): void {
    this.scope.Dispose();
  }
}

/**
 * Towers of one block: the members at least `TowerThresholdM` of the
 * plinth tall, each footprint enlarged when it is between the floor and the
 * printable size (smaller ones stay part of the plinth). They are joined
 * like blocks (closed, opened) inside the block. Each tower piece takes the
 * area-weighted median height of the tower members in it.
 */
function BuildTowers(
  builder: BlockBuilder,
  block: Piece,
  members: CityBlockMember[],
  plinthM: number,
): CityBlock[] {
  const threshold = TowerThresholdM(plinthM);
  const { profile } = builder;

  /**
   * Size class of a member footprint.
   */
  const ClassOf = (member: CityBlockMember) =>
    SizeClassOf(member.areaMm2, MinWidthAxis(member.rings[0]).width, profile);
  const towerMembers = members.filter(
    (member) =>
      member.source.heightM >= threshold && ClassOf(member) !== 'drop',
  );

  if (towerMembers.length === 0) {
    return [];
  }

  const rings = towerMembers.map((member) =>
    ClassOf(member) === 'printable'
      ? member.rings[0]
      : EnlargeToPrintable(member.rings[0], profile),
  );
  const pieces = builder.Finish(rings, builder.Section(block.rings), null);
  const membersByPiece = MembersByPiece(towerMembers, pieces);
  const towers: CityBlock[] = [];

  pieces.forEach((piece, index) => {
    const inside = membersByPiece[index];

    if (inside.length === 0) {
      return;
    }

    const median = MedianMember(inside);

    towers.push({
      kind: 'tower',
      rings: piece.rings,
      areaMm2: piece.areaMm2,
      heightM: median.source.heightM,
      member: median,
    });
  });

  return towers;
}

/**
 * City blocks from building footprints (mm at print scale), sized for the
 * nozzle (`input.profile`):
 * 1. Merge: union, then close by half the nozzle's `minWidthMm`, so
 *    buildings closer than that width join; keep inside the outline.
 * 2. Separate: subtract the obstacles (route + clearance, roads, water), so
 *    blocks split along the streets.
 * 3. Size each piece: printable pieces stay, pieces at least the floor are
 *    enlarged (`EnlargeToPrintable`), smaller ones are dropped.
 * 4. Finish: union, close, simplify, subtract the obstacles again (an
 *    enlarged piece can reach into a street), open, keep printable pieces.
 * 5. Heights: the members of each block (`MembersByPiece`). The plinth is
 *    the area-weighted median height of the members (`MedianMember`);
 *    taller members become towers (`BuildTowers`). A block with no member
 *    is dropped.
 */
export function BuildCityBlocks(
  wasm: ManifoldToplevel,
  input: CityBlockInput,
): CityBlockResult {
  const builder = new BlockBuilder(wasm, input.profile);

  try {
    if (input.members.length === 0) {
      return { blocks: [], droppedSmallCount: 0 };
    }

    const outline = builder.Section([input.outlineMm]);
    const merged = builder.Close(
      builder.Section(input.members.flatMap((member) => member.rings)),
    );
    const inside = builder.Intersect(merged, outline);
    const separated = builder.Subtract(inside, input.obstacles);
    const sized: PlanePoint[][] = [];
    let droppedSmallCount = 0;

    for (const piece of builder.Pieces(separated)) {
      const sizeClass = SizeClassOf(
        piece.areaMm2,
        piece.widthMm,
        input.profile,
      );

      if (sizeClass === 'printable') {
        sized.push(...piece.rings);
      } else if (sizeClass === 'enlarge') {
        sized.push(EnlargeToPrintable(piece.rings[0], input.profile));
      } else {
        droppedSmallCount++;
      }
    }

    const pieces =
      sized.length > 0 ? builder.Finish(sized, outline, input.obstacles) : [];
    const membersByPiece = MembersByPiece(input.members, pieces);
    const blocks: CityBlock[] = [];
    const towers: CityBlock[] = [];

    pieces.forEach((piece, index) => {
      const members = membersByPiece[index];

      if (members.length === 0) {
        return;
      }

      const median = MedianMember(members);

      blocks.push({
        kind: 'block',
        rings: piece.rings,
        areaMm2: piece.areaMm2,
        heightM: median.source.heightM,
        member: median,
      });
      towers.push(
        ...BuildTowers(builder, piece, members, median.source.heightM),
      );
    });

    return { blocks: [...blocks, ...towers], droppedSmallCount };
  } finally {
    builder.Dispose();
  }
}
