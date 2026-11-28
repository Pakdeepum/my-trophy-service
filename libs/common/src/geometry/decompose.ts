import type { PlanePoint } from '../frame-outline.js';
import type { CrossSection, Manifold, ManifoldToplevel } from 'manifold-3d';

/**
 * Up to this many pieces the native `decompose()` is used (same output as
 * before). manifold-3d's own decompose fails with more: the 2D one recurses
 * once per outline and overflows the WASM stack between 4000 and 8000
 * pieces; the 3D one aborts the WASM module between 5000 and 8000 pieces.
 * Either failure corrupts the module for every later request.
 */
export const nativeDecomposeMaxPieces = 1000;

/**
 * Signed area of a ring (shoelace), positive when counter-clockwise.
 */
function RingArea(ring: readonly PlanePoint[]): number {
  let twiceArea = 0;

  for (let index = 0; index < ring.length; index++) {
    const [x1, y1] = ring[index];
    const [x2, y2] = ring[(index + 1) % ring.length];

    twiceArea += x1 * y2 - x2 * y1;
  }

  return twiceArea / 2;
}

/**
 * True when a point is inside a ring (even-odd ray test).
 */
function PointInRing(point: PlanePoint, ring: readonly PlanePoint[]): boolean {
  const [x, y] = point;
  let inside = false;

  for (
    let index = 0, previous = ring.length - 1;
    index < ring.length;
    previous = index++
  ) {
    const [xi, yi] = ring[index];
    const [xj, yj] = ring[previous];

    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }

  return inside;
}

/**
 * One outline of a section with its bounding box, area and holes.
 */
interface Outline {
  ring: PlanePoint[];
  area: number;
  min: PlanePoint;
  max: PlanePoint;
  holes: PlanePoint[][];
}

/**
 * Split a 2D section into its connected pieces, each an outline with its
 * holes. Few pieces use the native `decompose()`; many pieces are built here
 * from the polygons: outlines are counter-clockwise and holes clockwise
 * (Positive fill), and each hole joins the smallest outline that contains it.
 * Returns new sections the caller must delete.
 */
export function DecomposeSection(
  wasm: ManifoldToplevel,
  section: CrossSection,
): CrossSection[] {
  const polygons = section.toPolygons() as PlanePoint[][];
  const outlines: Outline[] = [];
  const holes: PlanePoint[][] = [];

  for (const ring of polygons) {
    const area = RingArea(ring);

    if (area > 0) {
      const min: PlanePoint = [Infinity, Infinity];
      const max: PlanePoint = [-Infinity, -Infinity];

      for (const [x, y] of ring) {
        min[0] = Math.min(min[0], x);
        min[1] = Math.min(min[1], y);
        max[0] = Math.max(max[0], x);
        max[1] = Math.max(max[1], y);
      }

      outlines.push({ ring, area, min, max, holes: [] });
    } else if (area < 0) {
      holes.push(ring);
    }
  }

  if (outlines.length <= nativeDecomposeMaxPieces) {
    return section.decompose();
  }

  // Each hole goes to the smallest outline around one of its first vertices
  for (const hole of holes) {
    let owner: Outline | null = null;

    for (const point of hole.slice(0, 3)) {
      for (const outline of outlines) {
        const inBox =
          point[0] >= outline.min[0] &&
          point[0] <= outline.max[0] &&
          point[1] >= outline.min[1] &&
          point[1] <= outline.max[1];

        if (
          inBox &&
          (owner === null || outline.area < owner.area) &&
          PointInRing(point, outline.ring)
        ) {
          owner = outline;
        }
      }

      if (owner) {
        break;
      }
    }

    owner?.holes.push(hole);
  }

  return outlines.map((outline) =>
    wasm.CrossSection.ofPolygons([outline.ring, ...outline.holes]),
  );
}

/**
 * Split a solid into its connected pieces. Few pieces use the native
 * `decompose()`; many pieces are built here from the solid's mesh: triangles
 * are grouped by shared vertices (and the mesh's merge pairs), and each
 * group becomes a manifold of its own (built from a mesh, so degenerate
 * triangles collapse). Returns new manifolds the caller must delete.
 */
export function DecomposeSolid(
  wasm: ManifoldToplevel,
  solid: Manifold,
): Manifold[] {
  const mesh = solid.getMesh();
  const { numProp, vertProperties, triVerts } = mesh;
  const vertexCount = vertProperties.length / numProp;
  const parent = new Int32Array(vertexCount);

  for (let index = 0; index < vertexCount; index++) {
    parent[index] = index;
  }

  /**
   * Root of a vertex in the union-find (with path halving).
   */
  const Find = (vertex: number): number => {
    let current = vertex;

    while (parent[current] !== current) {
      parent[current] = parent[parent[current]];
      current = parent[current];
    }

    return current;
  };

  /**
   * Join the groups of two vertices.
   */
  const Union = (a: number, b: number): void => {
    const rootA = Find(a);
    const rootB = Find(b);

    if (rootA !== rootB) {
      parent[rootA] = rootB;
    }
  };

  for (let index = 0; index < triVerts.length; index += 3) {
    Union(triVerts[index], triVerts[index + 1]);
    Union(triVerts[index + 1], triVerts[index + 2]);
  }

  const mergeFrom = mesh.mergeFromVert ?? new Uint32Array(0);
  const mergeTo = mesh.mergeToVert ?? new Uint32Array(0);

  for (let index = 0; index < mergeFrom.length; index++) {
    Union(mergeFrom[index], mergeTo[index]);
  }

  // Triangles of each group, in mesh order
  const trianglesByRoot = new Map<number, number[]>();

  for (let index = 0; index < triVerts.length; index += 3) {
    const root = Find(triVerts[index]);
    const list = trianglesByRoot.get(root);

    if (list) {
      list.push(index);
    } else {
      trianglesByRoot.set(root, [index]);
    }
  }

  if (trianglesByRoot.size <= nativeDecomposeMaxPieces) {
    return solid.decompose();
  }

  // Merge pairs of each group
  const mergesByRoot = new Map<number, number[]>();

  for (let index = 0; index < mergeFrom.length; index++) {
    const root = Find(mergeFrom[index]);
    const list = mergesByRoot.get(root);

    if (list) {
      list.push(index);
    } else {
      mergesByRoot.set(root, [index]);
    }
  }

  const pieces: Manifold[] = [];
  const localIndex = new Int32Array(vertexCount).fill(-1);

  for (const [root, triangles] of trianglesByRoot) {
    const vertices: number[] = [];
    const pieceTriVerts = new Uint32Array(triangles.length * 3);

    triangles.forEach((start, triangle) => {
      for (let corner = 0; corner < 3; corner++) {
        const vertex = triVerts[start + corner];

        if (localIndex[vertex] < 0) {
          localIndex[vertex] = vertices.length;
          vertices.push(vertex);
        }

        pieceTriVerts[triangle * 3 + corner] = localIndex[vertex];
      }
    });

    const pieceProperties = new Float32Array(vertices.length * numProp);

    vertices.forEach((vertex, local) => {
      pieceProperties.set(
        vertProperties.subarray(vertex * numProp, (vertex + 1) * numProp),
        local * numProp,
      );
    });

    // Merge pairs of this piece whose both ends are used by its triangles
    const pieceFrom: number[] = [];
    const pieceTo: number[] = [];

    for (const index of mergesByRoot.get(root) ?? []) {
      const from = localIndex[mergeFrom[index]];
      const to = localIndex[mergeTo[index]];

      if (from >= 0 && to >= 0) {
        pieceFrom.push(from);
        pieceTo.push(to);
      }
    }

    pieces.push(
      new wasm.Manifold(
        new wasm.Mesh({
          numProp,
          vertProperties: pieceProperties,
          triVerts: pieceTriVerts,
          mergeFromVert: new Uint32Array(pieceFrom),
          mergeToVert: new Uint32Array(pieceTo),
        }),
      ),
    );

    vertices.forEach((vertex) => {
      localIndex[vertex] = -1;
    });
  }

  return pieces;
}
