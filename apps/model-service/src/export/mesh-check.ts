/**
 * Count edges that break a closed, consistently oriented surface.
 * In a valid mesh every directed edge a->b appears exactly once and its
 * reverse b->a appears exactly once. Returns 0 for a valid mesh.
 */
export function CountBadEdges(triVerts: Uint32Array, numVert: number): number {
  const counts = new Map<number, number>();

  for (let tri = 0; tri < triVerts.length; tri += 3) {
    const corners = [triVerts[tri], triVerts[tri + 1], triVerts[tri + 2]];

    for (let side = 0; side < 3; side++) {
      const from = corners[side];
      const to = corners[(side + 1) % 3];
      const key = from * numVert + to;

      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }

  let bad = 0;

  for (const [key, count] of counts) {
    const from = Math.floor(key / numVert);
    const to = key % numVert;
    const reverse = counts.get(to * numVert + from) ?? 0;

    if (count !== 1 || reverse !== 1) {
      bad++;
    }
  }

  return bad;
}
