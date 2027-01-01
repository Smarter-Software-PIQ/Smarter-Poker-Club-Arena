/**
 * THE ONE LIVE ANSWER (2026-12-31). Seats, a cash seat's figures and where
 * the members are come from one request; seats are shown before any
 * tournament figure is read; a database one migration behind is read through
 * the three older doors; and a seated card on screen is refreshed every
 * quarter minute with one request a time.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  rpc: vi.fn(),
  from: vi.fn(),
  hud: vi.fn(),
  reportError: vi.fn(),
}));

vi.mock('../../src/lib/supabase', () => ({ supabase: { rpc: h.rpc, from: h.from } }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: h.reportError }));
vi.mock('../../src/services/readTournamentHudSummary', () => ({
  readTournamentHudSummary: h.hud,
}));

import {
  LIVE_FAST_REFRESH_MS,
  parseRosterLive,
  readClubRosterLive,
  recheckClubLiveSeats,
  resetClubLiveSeatsForTests,
  setClubLiveFastRefresh,
  watchClubLiveSeats,
  withKeptTournamentFigures,
  type LiveSeat,
} from '../../src/lib/clubLiveSeats';

const cashRow = {
  user_id: 'a',
  table_id: 't1',
  tournament_id: null,
  name: 'Kings Cash',
  stakes: '1/2',
  is_tournament: false,
  alias: 'A',
  username: 'a',
  avatar_url: null,
  joined_at: '2026-12-31T11:00:00Z',
  stack: 250.5,
  buy_in_total: 200,
  seated_at: '2026-12-31T11:00:00Z',
  big_blind: 2,
  is_sitting_out: true,
  hands_played: 41,
};
const eventRow = {
  ...cashRow,
  user_id: 'b',
  table_id: 't2',
  tournament_id: 'e1',
  name: 'Nightly',
  is_tournament: true,
  stack: null,
  buy_in_total: null,
  seated_at: null,
  big_blind: null,
  is_sitting_out: null,
  hands_played: null,
};
const place = { user_id: 'm', area: 'World Hub', page: 'Trivia', online: true, idle_seconds: 0 };
const answer = (seats: unknown[], locations: unknown[] = [place], show = true) => ({
  data: { seats, locations, show_locations: show },
  error: null,
});

/** A PostgREST builder double: every method chains, awaiting resolves `result`. */
function builder(result: unknown) {
  const b: Record<string, unknown> = {};
  for (const method of ['select', 'eq', 'in', 'abortSignal']) b[method] = () => b;
  b.then = (resolve: (value: unknown) => unknown) => Promise.resolve(result).then(resolve);
  return b;
}

const calls = (name: string) => h.rpc.mock.calls.filter((c) => c[0] === name).length;
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-31T12:00:00Z'));
  h.rpc.mockReset();
  h.from.mockReset().mockImplementation(() => builder({ data: [], error: null }));
  h.hud.mockReset().mockResolvedValue({ data: null });
  h.reportError.mockReset();
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
});

afterEach(() => {
  resetClubLiveSeatsForTests();
  vi.useRealTimers();
});

describe('readClubRosterLive', () => {
  it('reads seats, cash figures and locations in one request', async () => {
    h.rpc.mockResolvedValue(answer([cashRow]));
    const live = await readClubRosterLive('club');
    expect(h.rpc).toHaveBeenCalledTimes(1);
    expect(h.rpc).toHaveBeenCalledWith('ca_club_roster_live', { p_club_id: 'club' });
    expect(live.seats).toEqual([
      expect.objectContaining({
        user_id: 'a',
        stack: 250.5,
        buyIn: 200,
        seatedAt: Date.parse('2026-12-31T11:00:00Z'),
        bigBlind: 2,
        sittingOut: true,
        handsPlayed: 41,
      }),
    ]);
    expect(live.locations.get('m')?.label).toBe('World Hub \u00b7 Trivia');
    expect(live.showLocations).toBe(true);
  });

  it('a club that turned locations off answers none', async () => {
    h.rpc.mockResolvedValue(answer([cashRow], [place], false));
    const live = await readClubRosterLive('club');
    expect(live.showLocations).toBe(false);
    expect(live.locations.size).toBe(0);
    expect(live.seats).toHaveLength(1);
  });

  it('bounds the request where the client offers a signal, and works where it does not', async () => {
    const abortSignal = vi.fn(async () => answer([cashRow]));
    h.rpc.mockReturnValueOnce({ abortSignal });
    await readClubRosterLive('club');
    expect(abortSignal).toHaveBeenCalledTimes(1);
    // A client whose rpc() answer is a plain promise (no .abortSignal).
    h.rpc.mockReturnValueOnce(Promise.resolve(answer([cashRow])));
    expect((await readClubRosterLive('club')).seats).toHaveLength(1);
  });

  it('a database without the function is read through the three older doors, then left alone', async () => {
    h.rpc.mockImplementation(async (name: string) => {
      if (name === 'ca_club_roster_live')
        return { data: null, error: { code: 'PGRST202', message: 'Could not find the function' } };
      if (name === 'ca_club_live_seats')
        return { data: [{ ...cashRow, stack: undefined }], error: null };
      if (name === 'ca_club_live_cash_seats')
        return {
          data: [{ user_id: 'a', table_id: 't1', stack: 90, buy_in_total: 100, seated_at: null }],
          error: null,
        };
      return { data: [{ user_id: 'm', area: 'Club Arena', page: 'Cashier' }], error: null };
    });
    const live = await readClubRosterLive('club');
    expect(live.seats[0]).toMatchObject({ user_id: 'a', stack: 90, buyIn: 100 });
    expect(live.locations.get('m')).toMatchObject({
      label: 'Club Arena \u00b7 Cashier',
      online: true,
    });
    await readClubRosterLive('club');
    // Not asked again inside five minutes; asked again after.
    expect(calls('ca_club_roster_live')).toBe(1);
    vi.setSystemTime(Date.now() + 5 * 60_000 + 1);
    await readClubRosterLive('club');
    expect(calls('ca_club_roster_live')).toBe(2);
  });

  it('a failed read throws; it is not mistaken for a missing function', async () => {
    h.rpc.mockResolvedValue({ data: null, error: { code: '57014', message: 'timeout' } });
    await expect(readClubRosterLive('club')).rejects.toThrow('timeout');
    expect(calls('ca_club_live_seats')).toBe(0);
  });

  it('a missed older lookup never hides the seats', async () => {
    h.rpc.mockImplementation(async (name: string) => {
      if (name === 'ca_club_roster_live') return { data: null, error: { code: 'PGRST202' } };
      if (name === 'ca_club_live_seats') return { data: [cashRow], error: null };
      return { data: null, error: { message: 'down' } };
    });
    const live = await readClubRosterLive('club');
    expect(live.seats).toHaveLength(1);
    expect(live.locations.size).toBe(0);
    expect(h.reportError).toHaveBeenCalled();
  });

  it('seats are handed over before any tournament figure is read', async () => {
    h.rpc.mockResolvedValue(answer([cashRow, eventRow]));
    let release!: () => void;
    h.hud.mockReturnValue(
      new Promise((resolve) => {
        release = () => resolve({ data: { active_count: 88, avg_stack: 5000 } });
      })
    );
    const early = vi.fn();
    const done = readClubRosterLive('club', early);
    await flush();
    expect(early).toHaveBeenCalledTimes(1);
    expect(early.mock.calls[0][0].seats.map((s: LiveSeat) => s.user_id)).toEqual(['a', 'b']);
    expect(early.mock.calls[0][0].seats[1].left).toBeUndefined();
    release();
    const live = await done;
    expect(live.seats[1]).toMatchObject({ left: 88, average: 5000 });
    // The early seats were not changed under their listeners.
    expect(early.mock.calls[0][0].seats[1].left).toBeUndefined();
  });

  it('a cash-only answer needs no second step, and an export asks for none', async () => {
    h.rpc.mockResolvedValue(answer([cashRow]));
    const early = vi.fn();
    await readClubRosterLive('club', early);
    expect(early).not.toHaveBeenCalled();
    h.rpc.mockResolvedValue(answer([eventRow]));
    await readClubRosterLive('club', undefined, { tournamentFigures: false });
    expect(h.from).not.toHaveBeenCalled();
  });
});

describe('parseRosterLive', () => {
  it('is null for anything that is not the one answer', () => {
    for (const bad of [null, undefined, [], [cashRow], 'x', { seats: 'no' }])
      expect(parseRosterLive(bad)).toBeNull();
    expect(parseRosterLive({ seats: [] })).toEqual({
      seats: [],
      locations: new Map(),
      showLocations: true,
    });
  });
});

describe('withKeptTournamentFigures', () => {
  it('keeps a tournament seat its last figures until the new ones are read', () => {
    const before = [
      {
        ...(eventRow as unknown as LiveSeat),
        scene: 'mtt' as const,
        stack: 9000,
        left: 88,
        paid: 12,
      },
    ];
    const fresh = [
      { ...(eventRow as unknown as LiveSeat) },
      { ...(cashRow as unknown as LiveSeat) },
    ];
    const [event, cash] = withKeptTournamentFigures(fresh, before);
    expect(event).toMatchObject({ scene: 'mtt', left: 88, paid: 12 });
    expect(cash.left).toBeUndefined();
    // A different event at the same table keeps nothing.
    const moved = withKeptTournamentFigures([{ ...fresh[0], tournament_id: 'e2' }], before);
    expect(moved[0].left).toBeUndefined();
  });
});

describe('the watch', () => {
  it('publishes seats at once and the tournament figures after', async () => {
    h.rpc.mockResolvedValue(answer([eventRow]));
    let release!: () => void;
    h.hud.mockReturnValue(
      new Promise((resolve) => {
        release = () => resolve({ data: { active_count: 40, avg_stack: 7000 } });
      })
    );
    const heard = vi.fn();
    watchClubLiveSeats('club', heard);
    await flush();
    expect(heard).toHaveBeenCalledTimes(1);
    expect(heard.mock.calls[0][1][0].left).toBeUndefined();
    release();
    await flush();
    expect(heard).toHaveBeenCalledTimes(2);
    expect(heard.mock.calls[1][1][0].left).toBe(40);
    // The next read shows the seat with its last figures while the new ones load.
    h.hud.mockReturnValue(new Promise(() => undefined));
    recheckClubLiveSeats('club');
    await flush();
    expect(heard.mock.calls.at(-1)![1][0].left).toBe(40);
  });

  it('an unchanged location answer keeps its identity', async () => {
    h.rpc.mockResolvedValue(answer([cashRow]));
    const heard = vi.fn();
    watchClubLiveSeats('club', heard);
    await flush();
    recheckClubLiveSeats('club');
    await flush();
    expect(heard).toHaveBeenCalledTimes(2);
    expect(heard.mock.calls[1][2].locations).toBe(heard.mock.calls[0][2].locations);
  });

  it('reads every quarter minute only while asked to, one request a time', async () => {
    h.rpc.mockResolvedValue(answer([cashRow]));
    watchClubLiveSeats('club', vi.fn());
    await flush();
    expect(h.rpc).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(45_000);
    expect(h.rpc).toHaveBeenCalledTimes(1);
    setClubLiveFastRefresh('club', true);
    setClubLiveFastRefresh('club', true);
    await vi.advanceTimersByTimeAsync(LIVE_FAST_REFRESH_MS * 2);
    expect(h.rpc).toHaveBeenCalledTimes(3);
    // A hidden tab does not read.
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    await vi.advanceTimersByTimeAsync(LIVE_FAST_REFRESH_MS * 2);
    expect(h.rpc).toHaveBeenCalledTimes(3);
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'visible',
    });
    setClubLiveFastRefresh('club', false);
    const before = h.rpc.mock.calls.length;
    await vi.advanceTimersByTimeAsync(LIVE_FAST_REFRESH_MS * 3);
    // Only the minute clock is left.
    expect(h.rpc.mock.calls.length - before).toBeLessThanOrEqual(1);
    expect(h.rpc.mock.calls.every((c) => c[0] === 'ca_club_roster_live')).toBe(true);
  });
});
