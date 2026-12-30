import { expect, it, vi } from 'vitest';
import { profileService } from '../../src/services/ProfileService';
import { readTournamentStandings } from '../../src/services/readTournamentStandings';
import {
  standingsColumnsSatisfy,
  parseStandingsProjectionColumns,
} from '../../src/services/tournamentStandingsCache';

const from = vi.hoisted(() => vi.fn());
vi.mock('../../src/lib/supabase', () => ({ supabase: { from } }));
vi.mock('../../src/core/MasterBus', () => ({ masterBus: { subscribe: vi.fn() } }));
vi.mock('../../src/lib/ownProfile', () => ({ readCachedOrInFlightOwnProfile: vi.fn() }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));

it('takes the top listed profiles after a full page of retired records', async () => {
  const ordered = Array.from({ length: 103 }, (_, i) => ({
    id: String(i),
    total_hands_played: 300 - i,
  }));
  const listed = [
    { id: '102', username: 'Second' },
    { id: '100', username: 'First', alias: 'Handle' },
  ];
  from.mockImplementation((table: string) => {
    if (table === 'profiles')
      return {
        select: vi.fn().mockReturnThis(),
        order: vi.fn().mockReturnThis(),
        range: (start: number, end: number) => ({ data: ordered.slice(start, end + 1) }),
      };
    expect(table).toBe('ca_listed_profiles');
    return {
      select: vi.fn().mockReturnThis(),
      in: (_: string, ids: string[]) => ({ data: listed.filter((p) => ids.includes(p.id)) }),
    };
  });
  const rows = await profileService.getLeaderboard('hands', 2);
  expect(rows[0].displayName).toBe('Handle');
  expect(rows.map((r) => [r.username, r.handsPlayed])).toEqual([
    ['First', 200],
    ['Second', 198],
  ]);
});

it('keeps the field and actual awards but strips a missing or mismatched directory identity', async () => {
  const data = [
    { id: 'entry', user_id: 'a', username: 'Visible', listed: { id: 'a' }, prize: 2 },
    { id: 'old', user_id: 'b', username: 'Retired', listed: null, prize: 4 },
    { id: 'race', user_id: 'c', username: 'Wrong', listed: { id: 'a' }, prize: 5 },
    { id: 'missing', user_id: 'd', username: 'Missing', prize: 6 },
  ];
  const select = vi.fn().mockReturnThis();
  from.mockReturnValue({
    select,
    eq: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    abortSignal: async () => ({ data, error: null }),
  });
  const result = await readTournamentStandings('event', 'id, user_id, username, prize');
  expect(select).toHaveBeenCalledWith(
    expect.stringContaining('listed:ca_listed_profiles!user_id(id)')
  );
  expect(result.count).toBe(4);
  expect(result.data?.map((row) => row.prize)).toEqual([2, 4, 5, 6]);
  expect(result.data?.filter((row) => !row.unlisted).map((row) => row.username)).toEqual([
    'Visible',
  ]);
  expect(JSON.stringify(result.data)).not.toMatch(/Retired|Wrong|Missing/);
});

it('never reuses a full field as a filtered board or a filtered board for field arithmetic', () => {
  const all = parseStandingsProjectionColumns('id, user_id, username, prize');
  const listed = parseStandingsProjectionColumns(
    'id, user_id, username, prize, listed:ca_listed_profiles!user_id!inner()'
  );
  expect(standingsColumnsSatisfy(listed, all)).toBe(false);
  expect(standingsColumnsSatisfy(all, listed)).toBe(false);
  expect(standingsColumnsSatisfy(new Set(['*']), listed)).toBe(false);
});
