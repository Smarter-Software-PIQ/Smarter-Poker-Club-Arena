import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/supabase', () => ({ supabase: { rpc } }));
import { countInactiveMembers } from '../src/services/clubInactivity';

const NOW = Date.parse('2026-12-25T18:00:00Z');
const daysAgo = (days: number) => new Date(NOW - days * 86_400_000).toISOString();
const page = (seen: (string | null)[], total: number) => ({
  data: seen.map((last_active) => ({ last_active, is_online: false, total_count: total })),
  error: null,
});

describe('club inactivity reads real activity', () => {
  beforeEach(() => rpc.mockReset());

  it('counts only members not seen inside the window', async () => {
    rpc.mockResolvedValueOnce(page([daysAgo(0), daysAgo(6), daysAgo(8), null], 4));
    expect(await countInactiveMembers('c', 7, NOW)).toEqual({ inactive: 2, total: 4 });
  });

  it('reads on while every member of a page is active, then stops', async () => {
    rpc
      .mockResolvedValueOnce(page(Array(200).fill(daysAgo(1)), 450))
      .mockResolvedValueOnce(page([daysAgo(2), ...Array(199).fill(daysAgo(30))], 450));
    expect(await countInactiveMembers('c', 7, NOW)).toEqual({ inactive: 249, total: 450 });
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it('says nothing about a club it could not read', async () => {
    rpc.mockResolvedValueOnce({ data: null, error: new Error('offline') });
    await expect(countInactiveMembers('c', 7, NOW)).rejects.toThrow('offline');
  });

  // club_members.last_active is stamped once, at the join, and last_active_at
  // never. A screen that reads either one states a guess as a fact.
  it('no screen reads the two columns nothing writes', () => {
    const files = execFileSync('git', ['ls-files', 'src'], { encoding: 'utf8' })
      .split('\n')
      .filter((file) => /\.(ts|tsx)$/.test(file) && !/\.test\./.test(file));
    const reads = files.filter((file) =>
      [
        ...readFileSync(file, 'utf8').matchAll(
          /\.from\(\s*'club_members'\s*\)\s*\.select\(\s*(['"`])([\s\S]*?)\1/g
        ),
      ].some((match) => /\blast_active(_at)?\b/.test(match[2]))
    );
    expect(reads).toEqual([]);
  });
});
