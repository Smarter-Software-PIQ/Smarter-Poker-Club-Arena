/**
 * Search and export must see the whole eligible field. Ranking RPCs advertise
 * the total. Tournament results end at a short page. Never return a partial
 * list when a live change shifts the boundary between reads.
 */
export async function readLeaderboardField<T extends { userId: string; totalRanked?: number }>(
  initial: readonly T[],
  readPage: (limit: number, offset: number) => Promise<T[]>,
  current: () => boolean,
  expected?: number
): Promise<T[]> {
  const field = [...initial];
  const seen = new Set(field.map((row) => row.userId));
  if (
    seen.size !== field.length ||
    (expected != null && (!Number.isSafeInteger(expected) || expected < field.length))
  ) {
    throw new Error('Invalid Leaderboard Size');
  }
  // Profile URLs carry a UUID per row. Stay under the gateway request limit.
  const batch = expected == null ? 500 : 150;
  while (expected == null || field.length < expected) {
    if (!current()) throw new Error('Board Changed');
    const limit = expected == null ? batch : Math.min(batch, expected - field.length);
    const page = await readPage(limit, field.length);
    if (!current()) throw new Error('Board Changed');
    if (page.length > limit || (expected != null && !page.length)) {
      throw new Error('Incomplete Leaderboard');
    }
    for (const row of page) {
      if (
        !row.userId ||
        seen.has(row.userId) ||
        (row.totalRanked != null && row.totalRanked !== expected)
      ) {
        throw new Error('Leaderboard Changed During Read');
      }
      seen.add(row.userId);
      field.push(row);
    }
    if (expected == null && page.length < limit) break;
  }
  return field;
}
