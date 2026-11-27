/**
 * Map items with an async worker, running at most `limit` workers at once.
 * Results keep the input order. The first error rejects the whole call.
 */
export async function MapWithConcurrency<TItem, TResult>(
  items: readonly TItem[],
  limit: number,
  worker: (item: TItem, index: number) => Promise<TResult>,
): Promise<TResult[]> {
  const results: TResult[] = [];
  let nextIndex = 0;

  /**
   * Take the next item until none are left.
   */
  async function RunLane(): Promise<void> {
    while (nextIndex < items.length) {
      const index = nextIndex++;

      results[index] = await worker(items[index], index);
    }
  }

  const laneCount = Math.max(1, Math.min(limit, items.length));

  await Promise.all(Array.from({ length: laneCount }, () => RunLane()));

  return results;
}
