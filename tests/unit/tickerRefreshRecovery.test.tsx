import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetBackgroundReadOutagesForTests } from '../../src/lib/backgroundReadOutage';
import { act, cleanup, render, screen } from '@testing-library/react';
import type { TickerItem } from '../../src/components/tournament/tickerMessages';
import { RETIRED_TOURNAMENT_IDS } from '../../src/lib/retiredTournamentVisibility';

const mocks = vi.hoisted(() => ({
  userId: 'viewer-a' as string | null,
  /* The route is /clubs/club-a - a SLUG, which is a legitimate club
     identifier here (resolveClubIdFilter accepts uuid, integer code or slug).
     What resolveClubUUID hands BACK has to be a real uuid though, because the
     ticker now checks it before putting it in a uuid column: the resolver's
     documented fallback is to return its own input, and that fallback is what
     wrote 243 rows of Postgres 22P02 into horse_bug_reports.
     See tests/a-route-segment-is-not-an-id.law.test.ts. */
  clubUuid: '11111111-2222-4333-8444-555555555555',
  warn: vi.fn(),
  hidden: false,
  read: vi.fn(),
  settings: vi.fn(),
  single: vi.fn(),
  report: vi.fn(),
  toast: vi.fn(),
  resetSettings: vi.fn(),
  listeners: new Map<string, Set<(payload: unknown) => void>>(),
  defaults: {
    enabled: true,
    speedSeconds: 24,
    backgroundColor: '#0b1a33',
    textColor: '#f5fbff',
    accentColor: '#00d4ff',
    fontFamily: 'Rajdhani',
    customMessages: [],
    serviceMessages: [],
    sources: {
      starting_soon: true,
      overlays: false,
      custom_messages: false,
      registration_closing: false,
      guarantees: false,
      table_openings: false,
      maintenance: false,
      winner_results: false,
    },
  },
}));

interface Query {
  table: string;
  columns: string;
  userId?: string;
  clubIds?: string[];
  statuses?: string[];
  signal?: AbortSignal;
}
type Reply = { data: Record<string, unknown>[] | null; error: { message: string } | null };
const ok = (data: Record<string, unknown>[] = []): Reply => ({ data, error: null });
const failed: Reply = { data: null, error: { message: 'connection interrupted' } };

vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    from: (table: string) => {
      const query: Query = { table, columns: '' };
      const builder = {
        select: (columns: string) => {
          query.columns = columns;
          return builder;
        },
        eq: (key: string, value: string) => {
          if (key === 'user_id') query.userId = value;
          return builder;
        },
        in: (key: string, value: string[]) => {
          if (key === 'club_id') query.clubIds = value;
          if (key === 'status') query.statuses = value;
          return builder;
        },
        abortSignal: (signal: AbortSignal) => {
          query.signal = signal;
          return builder;
        },
        gte: () => builder,
        lte: () => builder,
        gt: () => builder,
        is: () => builder,
        or: () => builder,
        order: () => builder,
        limit: () => builder,
        maybeSingle: () => mocks.single(query),
        then: (resolve: (value: Reply) => unknown, reject: (reason: unknown) => unknown) =>
          Promise.resolve()
            .then(() => mocks.read(query))
            .then(resolve, reject),
      };
      return builder;
    },
  },
}));
vi.mock('../../src/lib/authUtils', () => ({
  readLocalSession: () => (mocks.userId ? { userId: mocks.userId } : null),
}));
vi.mock('react-router-dom', () => ({
  useNavigate: () => vi.fn(),
  useLocation: () => ({ pathname: '/clubs/club-a' }),
}));
vi.mock('../../src/utils/errorReporter', () => ({
  reportError: mocks.report,
  reportWarning: mocks.warn,
}));
vi.mock('../../src/core/MasterBus', () => ({ busToast: mocks.toast }));
vi.mock('../../src/hooks/useTableSettings', () => ({
  useTableSettings: () => ({ settings: { showTicker: true } }),
}));
vi.mock('../../src/hooks/useMasterBusSubscription', async () => {
  const { useEffect } = await import('react');
  return {
    useMasterBusSubscription: (event: string, callback: (payload: unknown) => void) => {
      useEffect(() => {
        const listeners = mocks.listeners.get(event) ?? new Set();
        listeners.add(callback);
        mocks.listeners.set(event, listeners);
        return () => {
          listeners.delete(callback);
        };
      }, [event, callback]);
    },
  };
});
vi.mock('../../src/services/TickerManagementService', () => ({
  DEFAULT_TICKER_SETTINGS: mocks.defaults,
  resetTickerSettingsCache: mocks.resetSettings,
  tickerManagementService: { get: mocks.settings },
}));
/* importActual keeps the REAL isUUID, so this suite exercises the actual
   guard rather than a copy of it that could drift away from it. */
vi.mock('../../src/utils/clubIdResolver', async (importActual) => ({
  ...(await importActual<typeof import('../../src/utils/clubIdResolver')>()),
  resolveClubUUID: async () => mocks.clubUuid,
}));
vi.mock('../../src/components/tournament/useTopChromeOffset', () => ({
  useTopChromeOffset: () => 0,
}));
vi.mock('../../src/components/tournament/TickerRail', () => ({
  TickerRail: ({ items }: { items: TickerItem[] }) => (
    <div data-testid="rail">
      {items.map((item) => (
        <span key={item.id}>{item.subject}</span>
      ))}
    </div>
  ),
}));

import { TournamentStartingTicker } from '../../src/components/tournament/TournamentStartingTicker';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function tournament(name = 'Confirmed Event') {
  return {
    id: name,
    name,
    start_time: new Date(Date.now() + 240_000).toISOString(),
    club_id: 'club-a',
    current_players: 4,
    status: 'REGISTERING',
    tournament_type: 'MTT',
    format_contract: 'mtt-v2',
  };
}
function answer(query: Query): Reply {
  if (query.table === 'club_members') return ok([{ club_id: `club-${query.userId}` }]);
  if (query.table === 'tournaments') return ok([tournament()]);
  return ok();
}
async function mount() {
  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(<TournamentStartingTicker />);
  });
  return view;
}
async function tick(ms = 30_000) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}
async function emit(event: string) {
  const payload =
    event === 'AUTH_STATE_CHANGED'
      ? { userId: mocks.userId, isAuthenticated: !!mocks.userId }
      : { clubId: 'club-a' };
  await act(async () => {
    mocks.listeners.get(event)?.forEach((callback) => callback(payload));
  });
}
async function visibility(hidden: boolean) {
  mocks.hidden = hidden;
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
}
function calls(table: string) {
  return mocks.read.mock.calls.filter(([query]) => query.table === table);
}

describe('the mounted ticker recovers without stale account data or overlapping reads', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-11T05:00:00Z'));
    mocks.userId = 'viewer-a';
    mocks.hidden = false;
    mocks.listeners.clear();
    mocks.read.mockReset().mockImplementation(answer);
    mocks.settings.mockReset().mockResolvedValue(mocks.defaults);
    mocks.single.mockReset().mockResolvedValue({ data: { union_id: null }, error: null });
    mocks.report.mockReset();
    mocks.toast.mockReset();
    mocks.resetSettings.mockReset();
    vi.spyOn(document, 'hidden', 'get').mockImplementation(() => mocks.hidden);
    localStorage.clear();
    __resetBackgroundReadOutagesForTests();
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('never announces a retired event while keeping an unrelated upcoming event', async () => {
    mocks.read.mockImplementation((query: Query) =>
      query.table === 'tournaments'
        ? ok([
            ...RETIRED_TOURNAMENT_IDS.map((id) => ({ ...tournament('Retired Event'), id })),
            tournament('New Event'),
          ])
        : answer(query)
    );
    await mount();
    expect(screen.getByText('New Event')).toBeTruthy();
    expect(screen.queryByText('Retired Event')).toBeNull();
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it.each(['club_members', 'tournaments', 'tournament_players'])(
    'releases an unanswered %s read before the next ordinary poll',
    async (table) => {
      const old = deferred<Reply>();
      mocks.read.mockImplementation((q: Query) => (q.table === table ? old.promise : answer(q)));
      await mount();
      await tick(12_000);
      mocks.read.mockImplementation(answer);
      await tick(18_000);
      expect(screen.getByText('Confirmed Event')).toBeTruthy();
      expect(calls(table)).toHaveLength(2);
      expect(calls(table)[0][0].signal.aborted).toBe(true);
      await act(async () => old.resolve(ok([tournament('Late Old Event')])));
      expect(screen.queryByText('Late Old Event')).toBeNull();
    }
  );
  it('releases an unanswered managed club lookup and ignores its late scope', async () => {
    const old = deferred<{ data: { union_id: string | null }; error: null }>();
    mocks.single.mockReturnValueOnce(old.promise);
    await mount();
    await tick(12_000);
    expect(mocks.single.mock.calls[0][0].signal.aborted).toBe(true);
    await tick(18_000);
    expect(mocks.settings).toHaveBeenCalledTimes(1);
    await act(async () => old.resolve({ data: { union_id: 'old-union' }, error: null }));
    expect(mocks.settings).toHaveBeenCalledTimes(1);
  });
  it('releases an unanswered managed settings read before the next ordinary poll', async () => {
    const old = deferred<typeof mocks.defaults>();
    mocks.settings.mockReturnValueOnce(old.promise);
    await mount();
    await tick(12_000);
    await tick(18_000);
    expect(mocks.settings).toHaveBeenCalledTimes(2);
    await act(async () => old.resolve({ ...mocks.defaults, enabled: false }));
    expect(screen.getByText('Confirmed Event')).toBeTruthy();
  });
  it('a network that keeps stalling is one report per source, backs off, and keeps the confirmed rail', async () => {
    await mount();
    expect(screen.getByText('Confirmed Event')).toBeTruthy();
    mocks.report.mockReset();
    mocks.settings.mockReset().mockImplementation(() => new Promise(() => {}));
    mocks.read.mockReset().mockImplementation(() => new Promise(() => {}));
    // Four minutes of a dead network, inside the event's five-minute lead: 8 polls.
    for (let i = 0; i < 8; i += 1) await tick(30_000);
    const contexts = mocks.report.mock.calls.map((call) => call[1]);
    expect(contexts.filter((c) => c === 'TournamentStartingTicker.fetchFeed')).toHaveLength(1);
    expect(
      contexts.filter((c) => c === 'TournamentStartingTicker.loadManagedSettings')
    ).toHaveLength(1);
    // Backoff: reads at 30, 60, 120 and 210 s, not one per poll.
    expect(mocks.settings.mock.calls.length).toBeLessThanOrEqual(5);
    expect(screen.getByText('Confirmed Event')).toBeTruthy();
    // The network answers again and the browser says so: read at once, no wait.
    mocks.settings.mockReset().mockResolvedValue(mocks.defaults);
    mocks.read.mockReset().mockImplementation(answer);
    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });
    await tick(0);
    expect(mocks.settings).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Confirmed Event')).toBeTruthy();
  });

  it('announces a prepared RUNNING MTT only when its booked start remains in the future', async () => {
    mocks.read.mockImplementation((q: Query) => {
      if (q.table !== 'tournaments') return answer(q);
      const rows = [
        { ...tournament('Prepared Event'), status: 'RUNNING', started_at: tournament().start_time },
        {
          ...tournament('Already Started'),
          status: 'RUNNING',
          started_at: new Date(Date.now() - 1000).toISOString(),
        },
      ];
      return ok(rows.filter((r) => !q.statuses || q.statuses.includes(r.status)));
    });
    await mount();
    expect(screen.getByText('Prepared Event')).toBeTruthy();
    expect(screen.queryByText('Already Started')).toBeNull();
  });

  it('clears a departing account immediately and stops its registration toasts', async () => {
    mocks.read.mockImplementation((query: Query) =>
      query.table === 'tournament_players'
        ? ok([{ tournament_id: 'Confirmed Event' }])
        : answer(query)
    );
    await mount();
    expect(screen.getByText('Confirmed Event')).toBeTruthy();
    mocks.userId = null;
    await emit('AUTH_STATE_CHANGED');
    expect(screen.queryByText('Confirmed Event')).toBeNull();
    await tick(1000);
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it('retires a previous account membership read before it can cache or paint', async () => {
    const old = deferred<Reply>();
    mocks.read.mockImplementation((query: Query) => {
      if (query.table === 'club_members' && query.userId === 'viewer-a') return old.promise;
      if (query.table === 'tournaments') return ok([tournament(query.clubIds?.[0])]);
      return answer(query);
    });
    await mount();
    mocks.userId = 'viewer-b';
    await emit('AUTH_STATE_CHANGED');
    expect(screen.getByText('club-viewer-b')).toBeTruthy();
    await act(async () => {
      old.resolve(ok([{ club_id: 'old-account-club' }]));
    });
    expect(screen.queryByText('old-account-club')).toBeNull();
    await tick();
    expect(calls('tournaments').every(([query]) => query.clubIds[0] === 'club-viewer-b')).toBe(
      true
    );
    expect(calls('club_members')).toHaveLength(2);
  });

  it('retires a previous account feed even if it finishes after the new feed', async () => {
    const old = deferred<Reply>();
    mocks.read.mockImplementation((query: Query) =>
      query.table === 'tournaments'
        ? query.clubIds?.[0] === 'club-viewer-a'
          ? old.promise
          : ok([tournament('New Account')])
        : answer(query)
    );
    await mount();
    mocks.userId = 'viewer-b';
    await emit('AUTH_STATE_CHANGED');
    expect(screen.getByText('New Account')).toBeTruthy();
    await act(async () => {
      old.resolve(ok([tournament('Old Account')]));
    });
    expect(screen.queryByText('Old Account')).toBeNull();
    expect(screen.getByText('New Account')).toBeTruthy();
  });

  it('retries returned membership errors on the next poll without caching an empty scope', async () => {
    let memberships = 0;
    mocks.read.mockImplementation((query: Query) =>
      query.table === 'club_members' && ++memberships === 1 ? failed : answer(query)
    );
    await mount();
    expect(screen.queryByTestId('rail')).toBeNull();
    await tick();
    expect(calls('club_members')).toHaveLength(2);
    expect(screen.getByText('Confirmed Event')).toBeTruthy();
    expect(mocks.report).toHaveBeenCalled();
  });

  it('preserves confirmed announcements through a failed poll and clears on a successful empty result', async () => {
    await mount();
    mocks.read.mockImplementation((query: Query) =>
      query.table === 'tournaments' ? failed : answer(query)
    );
    await tick();
    expect(screen.getByText('Confirmed Event')).toBeTruthy();
    expect(mocks.report).toHaveBeenCalled();
    mocks.read.mockImplementation((query: Query) =>
      query.table === 'tournaments' ? ok() : answer(query)
    );
    await tick();
    expect(screen.queryByText('Confirmed Event')).toBeNull();
  });

  it('coalesces slow polls and resume events into one trailing read', async () => {
    const slow = deferred<Reply>();
    let reads = 0;
    mocks.read.mockImplementation((query: Query) =>
      query.table === 'tournaments' && ++reads === 1 ? slow.promise : answer(query)
    );
    await mount();
    await tick(10_000);
    await visibility(true);
    await visibility(false);
    await visibility(false);
    expect(calls('tournaments')).toHaveLength(1);
    await act(async () => {
      slow.resolve(ok([tournament('Older Response')]));
    });
    expect(calls('tournaments')).toHaveLength(2);
    expect(screen.getByText('Confirmed Event')).toBeTruthy();
    expect(screen.queryByText('Older Response')).toBeNull();
  });

  it('does not launch a queued follow-up while hidden or after unmount', async () => {
    const slow = deferred<Reply>();
    mocks.read.mockImplementation((query: Query) =>
      query.table === 'tournaments' ? slow.promise : answer(query)
    );
    const view = await mount();
    await tick(10_000);
    await visibility(false);
    await visibility(true);
    await act(async () => {
      slow.resolve(ok([tournament()]));
    });
    expect(calls('tournaments')).toHaveLength(1);
    view.unmount();
    await visibility(false);
    await tick(60_000);
    expect(calls('tournaments')).toHaveLength(1);
  });

  it('hides a disabled source even when its replacement poll cannot finish', async () => {
    await mount();
    mocks.settings.mockResolvedValue({
      ...mocks.defaults,
      sources: { ...mocks.defaults.sources, starting_soon: false },
    });
    mocks.read.mockResolvedValue(failed);
    await emit('TICKER_SETTINGS_CHANGED');
    expect(screen.queryByText('Confirmed Event')).toBeNull();
  });

  it('coalesces slow settings reads and refreshes them immediately on resume', async () => {
    const slow = deferred<typeof mocks.defaults>();
    mocks.settings.mockReturnValueOnce(slow.promise);
    await mount();
    await tick(10_000);
    expect(mocks.settings).toHaveBeenCalledTimes(1);
    await visibility(true);
    await act(async () => {
      slow.resolve(mocks.defaults);
    });
    expect(mocks.settings).toHaveBeenCalledTimes(1);
    await visibility(false);
    expect(mocks.settings).toHaveBeenCalledTimes(2);
  });

  it('keeps confirmed content and toast history on same-account token rotation', async () => {
    mocks.read.mockImplementation((query: Query) =>
      query.table === 'tournament_players'
        ? ok([{ tournament_id: 'Confirmed Event' }])
        : answer(query)
    );
    await mount();
    await tick(1000);
    expect(mocks.toast).toHaveBeenCalledTimes(1);
    const reads = mocks.read.mock.calls.length;
    await emit('AUTH_STATE_CHANGED');
    expect(screen.getByText('Confirmed Event')).toBeTruthy();
    await tick(1000);
    expect(mocks.toast).toHaveBeenCalledTimes(1);
    expect(mocks.read).toHaveBeenCalledTimes(reads);
    expect(mocks.resetSettings).not.toHaveBeenCalled();
  });

  it('removes a departed club immediately and discovers a joined club without waiting for the cache', async () => {
    await mount();
    mocks.read.mockImplementation((query: Query) =>
      query.table === 'club_members' ? ok() : answer(query)
    );
    await emit('CLUB_LEFT');
    expect(screen.queryByText('Confirmed Event')).toBeNull();
    mocks.read.mockImplementation(answer);
    await emit('CLUB_JOINED');
    expect(screen.getByText('Confirmed Event')).toBeTruthy();
    expect(calls('club_members')).toHaveLength(3);
  });

  it('expires preserved announcements while the network is still unavailable', async () => {
    await mount();
    mocks.read.mockResolvedValue(failed);
    await tick(280_000);
    expect(screen.queryByText('Confirmed Event')).toBeNull();
  });

  it('keeps a confirmed registration when its read fails instead of announcing it twice', async () => {
    mocks.read.mockImplementation((query: Query) =>
      query.table === 'tournament_players'
        ? ok([{ tournament_id: 'Confirmed Event' }])
        : answer(query)
    );
    await mount();
    await tick(1000);
    mocks.read.mockImplementation((query: Query) =>
      query.table === 'tournament_players' ? failed : answer(query)
    );
    await tick();
    expect(screen.getByText('Confirmed Event')).toBeTruthy();
    expect(mocks.toast).toHaveBeenCalledTimes(1);
    expect(mocks.report).toHaveBeenCalledWith(
      failed.error,
      'TournamentStartingTicker.fetchRegistrations'
    );
  });
  it('suppresses error reporting when an in-flight ticker request is aborted on unmount', async () => {
    const abortedErr = Object.assign(new Error('The Request Was Cancelled.'), {
      name: 'AbortError',
      code: '20',
    });
    mocks.read.mockImplementation((query: Query) =>
      query.table === 'tournament_players'
        ? Promise.resolve({ data: null, error: abortedErr })
        : answer(query)
    );
    const view = await mount();
    view.unmount();
    expect(
      mocks.report.mock.calls.filter(
        ([, source]) =>
          source === 'TournamentStartingTicker.fetchRegistrations' ||
          source === 'TournamentStartingTicker.fetchFeed' ||
          source === 'TournamentStartingTicker.loadManagedSettings'
      )
    ).toHaveLength(0);
  });
  it('bounds a retained overlay to two poll intervals during a connection failure', async () => {
    mocks.settings.mockResolvedValue({
      ...mocks.defaults,
      sources: { ...mocks.defaults.sources, starting_soon: false, overlays: true },
    });
    mocks.read.mockImplementation((query: Query) =>
      query.table === 'tournaments'
        ? ok([
            {
              id: 'overlay',
              format_contract: 'mtt-v2',
              name: 'Confirmed Overlay',
              status: 'RUNNING',
              start_time: new Date(Date.now() - 60_000).toISOString(),
              guaranteed_prize: 1000,
              prize_pool: 200,
              current_players: 2,
              buy_in_amount: 100,
              late_reg_levels: 4,
              current_level: 3,
              max_players: 100,
            },
          ])
        : answer(query)
    );
    await mount();
    expect(screen.getByText('Confirmed Overlay')).toBeTruthy();
    mocks.read.mockResolvedValue(failed);
    await tick();
    expect(screen.getByText('Confirmed Overlay')).toBeTruthy();
    await tick(31_000);
    expect(screen.queryByText('Confirmed Overlay')).toBeNull();
  });
  it.each(['winner_results', 'table_openings'] as const)(
    'retains confirmed %s after returned query errors and clears on recovery',
    async (source) => {
      mocks.settings.mockResolvedValue({
        ...mocks.defaults,
        sources: { ...mocks.defaults.sources, starting_soon: false, [source]: true },
      });
      const table = source === 'winner_results' ? 'tournaments' : 'tables';
      mocks.read.mockImplementation((query: Query) =>
        query.table === table
          ? ok([
              {
                id: 'operational-event',
                name: 'Confirmed Notice',
                status: 'COMPLETED',
                start_time: new Date(Date.now() - 60_000).toISOString(),
                ended_at: new Date(Date.now() - 1000).toISOString(),
                created_at: new Date(Date.now() - 1000).toISOString(),
                prize_pool: 1000,
                game_variant: 'NLH',
              },
            ])
          : answer(query)
      );
      await mount();
      expect(screen.getByText('Confirmed Notice')).toBeTruthy();
      mocks.read.mockImplementation((query: Query) =>
        query.table === table ? failed : answer(query)
      );
      await tick();
      expect(screen.getByText('Confirmed Notice')).toBeTruthy();
      expect(mocks.report).toHaveBeenCalled();
      mocks.read.mockImplementation((query: Query) =>
        query.table === table ? ok() : answer(query)
      );
      await tick();
      expect(screen.queryByText('Confirmed Notice')).toBeNull();
    }
  );
});
