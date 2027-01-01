import { it, expect, vi } from 'vitest';
const fixture = vi.hoisted(() => ({
  from: vi.fn(),
  query: {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    in: vi.fn().mockReturnThis(),
    range: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    abortSignal: vi.fn(),
  },
}));
vi.mock('../../src/lib/supabase', () => ({ supabase: { from: fixture.from } }));
import {
  readMyLiveStandings,
  reviewReentry,
  readPublicWinners,
} from '../../src/pages/tournament/myLiveStandings';

it('reads one public projection across active games and suppresses incomplete or inconsistent fields', async () => {
  const signal = new AbortController().signal;
  fixture.from.mockReturnValue(fixture.query);
  const rows = [
    { tournament_id: 'a', user_id: 'me', chips: 20 },
    { tournament_id: 'b', user_id: 'me', chips: 50 },
    { tournament_id: 'b', user_id: 'rival', chips: 100 },
  ];
  fixture.query.abortSignal.mockResolvedValueOnce({ data: rows, count: 3 });
  expect([...(await readMyLiveStandings('me', ['a', 'b'], signal))]).toEqual([
    ['a', { rank: 1, remaining: 1, chips: 20 }],
    ['b', { rank: 2, remaining: 2, chips: 50 }],
  ]);
  expect(fixture.from).toHaveBeenCalledExactlyOnceWith('tournament_players_public');
  expect(fixture.query.in).toHaveBeenCalledWith('tournament_id', ['a', 'b']);
  expect(fixture.query.in).toHaveBeenCalledWith('status', ['registered', 'playing']);
  expect(fixture.query.select).toHaveBeenCalledWith('tournament_id, user_id, chips', undefined);
  for (const response of [
    { data: [rows[0], rows[0]], count: null },
    { data: [rows[0], { ...rows[0], user_id: 'rival', chips: null }], count: null },
  ]) {
    fixture.query.abortSignal.mockResolvedValueOnce(response);
    expect((await readMyLiveStandings('me', ['a'], signal)).size).toBe(0);
  }
  const fullFirstPage = Array.from({ length: 1000 }, (_, i) => ({
    tournament_id: 'a',
    user_id: i === 0 ? 'me' : `rival-${i}`,
    chips: 100,
  }));
  for (const pageTwoResponse of [
    { data: [{ tournament_id: 'a', user_id: 'last', chips: 100 }], count: undefined },
    { data: [{ tournament_id: 'a', user_id: 'last', chips: 100 }], count: 10001 },
    { data: [{ tournament_id: 'a', user_id: 'last', chips: 100 }], count: null },
    { data: [], count: 999 },
  ]) {
    fixture.query.abortSignal
      .mockResolvedValueOnce({ data: fullFirstPage, count: null })
      .mockResolvedValueOnce(pageTwoResponse);
    expect((await readMyLiveStandings('me', ['a'], signal)).size).toBe(0);
  }
});
it('offers only a review of an unpaid eliminated re-entry during its window and within its cap', () => {
  const personalEntry = {
    tournament_id: 'a',
    status: 'eliminated',
    chips: 0,
    prize: 0,
    table_id: null,
    position: null,
    rebuys: 1,
  };
  const t = {
    personalEntry,
    is_reentry: true,
    isRebuy: false,
    status: 'RUNNING',
    max_reentries: 2,
    rebuy_levels: 5,
    current_level: 4,
  };
  expect(reviewReentry(t, 0)).toBe(true);
  for (const change of [
    { isRebuy: true },
    { is_reentry: false },
    { status: 'BAGGED' },
    { max_reentries: 1 },
    { current_level: 5 },
    { prize_pool_finalized: true },
  ])
    expect(reviewReentry({ ...t, ...change }, 0)).toBe(false);
  for (const change of [{ prize: 4 }, { chips: 1 }, { status: 'playing' }, { rebuys: null }])
    expect(reviewReentry({ ...t, personalEntry: { ...personalEntry, ...change } }, 0)).toBe(false);
});

it('reads only public non-satellite MTT podiums and retains joint winners without expanding player profiles', async () => {
  fixture.from.mockClear().mockReturnValue(fixture.query);
  fixture.query.in.mockClear();
  const event = { id: 'main', format_contract: 'mtt-v2', status: 'COMPLETED', is_private: false };
  const events = [
    event,
    { ...event, is_private: true, id: 'private' },
    { ...event, is_private: null, id: 'unknown' },
    { ...event, id: 'sat', satellite_target: 'main' },
    { ...event, id: 'active', status: 'RUNNING' },
  ];
  const data = [
    { tournament_id: 'main', username: 'Alex' },
    { tournament_id: 'main', username: 'Lee' },
    { tournament_id: 'private', username: 'Hidden' },
  ];
  fixture.query.abortSignal.mockResolvedValueOnce({ data, count: 3 });
  const result = await readPublicWinners(events, new AbortController().signal);
  expect([...result]).toEqual([['main', ['Alex', 'Lee']]]);
  expect(fixture.query.in).toHaveBeenCalledExactlyOnceWith('tournament_id', ['main']);
  expect(fixture.query.eq).toHaveBeenCalledWith('position', 1);
  expect(fixture.query.select).toHaveBeenCalledWith(
    'tournament_id, username, listed:ca_listed_profiles!user_id!inner()'
  );
});

it('batches many joined events and pages larger fields without a request for each game', async () => {
  fixture.from.mockClear().mockReturnValue(fixture.query);
  fixture.query.in.mockClear();
  fixture.query.range.mockClear();
  const ids = Array.from({ length: 51 }, (_, i) => String(i));
  const first = Array.from({ length: 1000 }, (_, i) => ({
    user_id: 'rival' + i,
    tournament_id: '0',
    chips: 200,
  }));
  fixture.query.abortSignal
    .mockResolvedValueOnce({ data: first, count: 1001 })
    .mockResolvedValueOnce({
      data: [{ user_id: 'me', tournament_id: '0', chips: 100 }],
      count: 1001,
    })
    .mockResolvedValueOnce({ data: [{ user_id: 'me', tournament_id: '50', chips: 10 }], count: 1 });
  const result = await readMyLiveStandings('me', ids, new AbortController().signal);
  expect(fixture.from).toHaveBeenCalledTimes(3);
  expect(fixture.query.range).toHaveBeenNthCalledWith(2, 1000, 1999);
  expect(result.get('0')).toEqual({ rank: 1001, remaining: 1001, chips: 100 });
  expect(result.get('50')).toEqual({ rank: 1, remaining: 1, chips: 10 });
  fixture.query.abortSignal
    .mockResolvedValueOnce({ data: first, count: 1001 })
    .mockResolvedValueOnce({
      data: [{ user_id: 'me', tournament_id: '0', chips: 100 }],
      count: 1002,
    });
  expect((await readMyLiveStandings('me', ['0'], new AbortController().signal)).size).toBe(0);
});

it('bounds public winner requests for the full weekly archive and never mixes batches', async () => {
  fixture.from.mockClear().mockReturnValue(fixture.query);
  fixture.query.in.mockClear();
  const events = Array.from({ length: 101 }, (_, i) => ({
    id: String(i),
    format_contract: 'mtt-v2',
    status: 'COMPLETED',
    is_private: false,
  }));
  for (const n of [0, 50, 100])
    fixture.query.abortSignal.mockResolvedValueOnce({
      data: [
        { tournament_id: String(n), username: 'Champion' },
        { tournament_id: String((n + 50) % 101), username: 'Wrong Event' },
      ],
      count: 2,
    });
  const results = await readPublicWinners(events, new AbortController().signal);
  expect(fixture.query.in.mock.calls.map((call) => call[1].length)).toEqual([50, 50, 1]);
  expect([...results.values()]).toEqual([['Champion'], ['Champion'], ['Champion']]);
});
