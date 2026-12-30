import { describe, expect, it, vi } from 'vitest';
import { readLeaderboardField } from '../../src/services/LeaderboardService';

vi.mock('../../src/lib/supabase', () => ({ supabase: {} }));

const rows = Array.from({ length: 821 }, (_, index) => ({
  userId: String(index),
  username: index === 578 ? 'KingFish' : 'Player' + index,
  rank: index === 579 ? 579 : index + 1,
  totalRanked: 821,
}));

describe('complete leaderboard search and export', () => {
  it('finds off-page names and both tied ranks with bounded reads, preserving the first page', async () => {
    const first = rows.slice(0, 50);
    const read = vi.fn(async (limit: number, offset: number) => rows.slice(offset, offset + limit));
    const field = await readLeaderboardField(first, read, () => true, 821);
    expect(field).toEqual(rows);
    expect(field.filter((row) => row.rank === 579)).toHaveLength(2);
    expect(field.find((row) => row.username === 'KingFish')?.rank).toBe(579);
    expect(first).toHaveLength(50);
    expect(read.mock.calls[0][1]).toBe(50);
    expect(read.mock.calls.every(([limit]) => limit <= 200)).toBe(true);
    expect(read.mock.calls.length).toBeLessThan(9);
  });

  it('reads tournaments through the last short page without an advertised count', async () => {
    const all = rows.slice(0, 328).map(({ userId }) => ({ userId }));
    const field = await readLeaderboardField(
      [],
      async (limit, offset) => all.slice(offset, offset + limit),
      () => true
    );
    expect(field).toEqual(all);
  });

  it('refuses truncated, shifted or superseded results rather than reporting no matches', async () => {
    await expect(
      readLeaderboardField(
        rows.slice(0, 50),
        async () => [],
        () => true,
        821
      )
    ).rejects.toThrow();
    await expect(
      readLeaderboardField(
        rows.slice(0, 50),
        async () => rows.slice(49, 99),
        () => true,
        821
      )
    ).rejects.toThrow();
    await expect(
      readLeaderboardField(
        [],
        async () => rows.slice(0, 50),
        () => false,
        821
      )
    ).rejects.toThrow();
  });
});
