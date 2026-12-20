import { renderHook, waitFor, act, cleanup } from '@testing-library/react';
import { afterEach, beforeEach, it, expect, vi } from 'vitest';
import {
  readTicketMatches,
  useMyTournamentBoard,
} from '../../src/pages/tournament/useMyTournamentBoard';

const fixture = vi.hoisted(() => ({
  select: vi.fn(),
  toggle: vi.fn(),
  fetch: vi.fn(),
  held: [] as Record<string, unknown>[],
  error: false,
  queries: [] as Array<Record<string, unknown>>,
}));
vi.mock('../../src/services/TournamentService', () => ({
  tournamentService: { findTournamentEntryTicket: fixture.select },
}));
vi.mock('../../src/components/lobby/lobbyFavorites', () => ({
  FAVORITES_SCOPE: 'favorites',
  LOBBY_FAVORITES_CHANGED: 'changeFavorites',
  fetchLobbyFavorites: fixture.fetch,
  pendingFavoriteStates: () => ({}),
  toggleLobbyFavorite: fixture.toggle,
  flushFavorites: vi.fn(),
}));
vi.mock('../../src/lib/preferenceSync', () => ({
  onResume: () => () => {},
  readPending: () => ({}),
}));
vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    from: (table: string) => {
      const query: Record<string, unknown> = { table };
      fixture.queries.push(query);
      const build = {
        select: () => build,
        eq: (key: string, value: unknown) => {
          query[key] = value;
          return build;
        },
        is: (key: string, value: unknown) => build.eq(key, value),
        in: (key: string, value: unknown) => build.eq(key, value),
        limit: () => build,
        abortSignal: async () =>
          fixture.error
            ? { data: null, error: new Error('offline') }
            : {
                data:
                  table === 'tournament_tickets'
                    ? fixture.held
                    : table === 'table_seats'
                      ? [
                          {
                            table_id: 'table',
                            seat_number: 4,
                            tables: { name: 'Final', tournament_id: 'event' },
                          },
                        ]
                      : table === 'tournament_players_public'
                        ? [{ tournament_id: 'done-1', username: 'Champ' }]
                        : [{ ticket_id: 'ticket', tournament_id: 'event' }],
                error: null,
              },
      };
      return build;
    },
  },
}));
const event = { id: 'event', buyIn: 15, isRegistered: false, status: 'REGISTERING' };
const signal = new AbortController().signal;
beforeEach(() => {
  vi.resetAllMocks();
  fixture.queries = [];
  fixture.held = [];
  fixture.error = false;
  fixture.fetch.mockResolvedValue({ ok: true, ids: ['event'], revisions: { event: 7 } });
});
afterEach(cleanup);
it('uses held tickets as candidates only and verifies the target with the registration selector', async () => {
  fixture.held = [
    { id: 'ticket', value: 15 },
    { id: 'sat', value: 15, source_tournament_id: 'major', source_satellite_id: 'feeder' },
  ];
  fixture.select.mockImplementation(async (id: string) =>
    id === 'major' ? { id: 'sat', value: 15 } : null
  );
  const events = [event, { ...event, id: 'major' }, { ...event, id: 'unrelated' }];
  const found = await readTicketMatches('viewer', events, signal);
  expect([...found]).toEqual([['major', 'Satellite']]);
  expect(fixture.select).toHaveBeenCalledTimes(2);
  expect(fixture.queries.every((q) => q.holder_id === 'viewer')).toBe(true);
  fixture.select.mockResolvedValue({ id: 'ticket', value: 15 });
  expect((await readTicketMatches('viewer', [event], signal)).get('event')).toBe('Entry');
});
it('finds an unbound promo value ticket only at matching prices after server verification', async () => {
  fixture.held = [{ id: 'promo', value: 15, redemption_mode: 'wallet_chips' }];
  fixture.select.mockResolvedValue({ id: 'promo', value: 15, promoChipBuyIn: true });
  const found = await readTicketMatches(
    'viewer',
    [event, { ...event, id: 'other', buyIn: 16 }],
    signal
  );
  expect([...found]).toEqual([['event', 'Promo']]);
  expect(fixture.select).toHaveBeenCalledExactlyOnceWith('event');
});
it('keeps unavailable inventory distinct from no tickets and never checks registered or completed games', async () => {
  expect((await readTicketMatches('viewer', [event], signal)).size).toBe(0);
  fixture.held = [{ id: 'ticket', value: 15 }];
  for (const change of [{ isRegistered: true }, { status: 'COMPLETED' }])
    await readTicketMatches('viewer', [{ ...event, ...change }], signal);
  expect(fixture.select).not.toHaveBeenCalled();
  fixture.error = true;
  await expect(readTicketMatches('viewer', [event], signal)).rejects.toThrow('offline');
});
it('uses the existing favorite revision and scopes occupied seats to the player and live tables', async () => {
  const events = [event];
  const { result } = renderHook(() => useMyTournamentBoard('viewer', events, false, ['table']));
  await waitFor(() =>
    expect(result.current.seats.get('table')).toEqual({
      name: 'Final',
      tournamentId: 'event',
      number: 4,
    })
  );
  expect(fixture.queries[0]).toMatchObject({
    user_id: 'viewer',
    left_at: null,
    table_id: ['table'],
  });
  expect(fixture.select).not.toHaveBeenCalled();
  expect(fixture.toggle).not.toHaveBeenCalled();
  await act(async () => result.current.toggle('event'));
  expect(fixture.toggle).toHaveBeenCalledWith('viewer', 'tournament', 'event', false, 7);
});
it('refreshes a visible ticket board on a ticket transfer without refreshing favorites', async () => {
  const events = [event];
  const { result, unmount } = renderHook(() => useMyTournamentBoard('viewer', events, true, []));
  await waitFor(() => expect(result.current.tickets?.size).toBe(0));
  fixture.held = [{ id: 'ticket', value: 15 }];
  fixture.select.mockResolvedValue({ id: 'ticket' });
  act(() => {
    window.dispatchEvent(new Event('cashier-tickets-changed'));
  });
  await waitFor(() => expect(result.current.tickets?.get('event')).toBe('Entry'));
  fixture.held = [];
  act(() => {
    window.dispatchEvent(new Event('cashier-tickets-changed'));
  });
  await waitFor(() => expect(result.current.tickets?.size).toBe(0));
  expect(fixture.fetch).toHaveBeenCalledTimes(1);
  unmount();
});
it('does not re-query tournament_players_public winners when running lobby rows refresh', async () => {
  const completedEvent = {
    id: 'done-1',
    buyIn: 15,
    isRegistered: false,
    status: 'COMPLETED',
    is_private: false,
    format_contract: 'mtt-v2',
  };
  const initial = [completedEvent, { ...event, id: 'live-1', status: 'RUNNING' }];
  const { result, rerender, unmount } = renderHook(
    ({ list }) => useMyTournamentBoard('viewer', list, false, []),
    { initialProps: { list: initial } }
  );
  await waitFor(() => expect(result.current.winners.get('done-1')).toEqual(['Champ']));
  expect(fixture.queries.filter((q) => q.table === 'tournament_players_public')).toHaveLength(1);

  // Simulate 20s lobby poll allocating a fresh array with updated live row state
  rerender({
    list: [{ ...completedEvent }, { ...event, id: 'live-1', status: 'RUNNING', buyIn: 25 }],
  });
  await new Promise((r) => setTimeout(r, 25));
  expect(fixture.queries.filter((q) => q.table === 'tournament_players_public')).toHaveLength(1);
  unmount();
});
