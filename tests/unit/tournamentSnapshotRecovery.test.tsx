import React from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fixture = vi.hoisted(() => ({
  user: { id: 'viewer' },
  stageGate: 'unavailable',
  stageRpc: vi.fn(),
  realOverview: false,
  register: vi.fn(),
  canRebuy: false,
  processRebuy: vi.fn(),
  isRegistering: false,
  health: vi.fn(),
  getTournament: vi.fn(),
  reportError: vi.fn(),
  navigate: vi.fn(),
  channels: [] as any[],
  tournamentEvents: new Map<string, Set<(event: any) => void>>(),
  channelStatuses: new Set<(status: any) => void>(),
  bus: new Map<string, Set<(event: any) => void>>(),
  queries: [] as any[],
}));
vi.mock('../../src/services/TournamentService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/services/TournamentService')>();
  return {
    ...actual,
    tournamentService: {
      getTournament: fixture.getTournament,
      canRebuy: async () => ({ allowed: fixture.canRebuy }),
      quoteFromTournament: () => ({ totalCost: 11 }),
      processRebuy: fixture.processRebuy,
      getCurrentLevelState: actual.tournamentService.getCurrentLevelState.bind(
        actual.tournamentService
      ),
    },
    tournamentUnregisterSuccessText: () => 'Unregistered',
  };
});
vi.mock('../../src/services/GameServerAPI', () => ({ getServerStatus: fixture.health }));
vi.mock('../../src/services/EngineStateClient', () => ({
  engineChannelClient: {
    onStatusChange: (cb: any) => {
      fixture.channelStatuses.add(cb);
      return () => fixture.channelStatuses.delete(cb);
    },
  },
}));
vi.mock('../../src/services/RealtimeChannelService', () => ({
  realtimeChannelService: {
    subscribeToLobby: () => () => {},
    subscribeToTournament: (id: string, callbacks: any) => {
      const listeners = fixture.tournamentEvents.get(id) ?? new Set();
      listeners.add(callbacks.onEvent);
      fixture.tournamentEvents.set(id, listeners);
      return () => listeners.delete(callbacks.onEvent);
    },
  },
}));
vi.mock('../../src/components/tournament/details/useSatellites', () => ({
  useSatellites: () => ({
    cards: [],
    registration: {},
    loading: false,
    error: null,
    retry: vi.fn(),
  }),
}));
vi.mock('../../src/components/tournament/RegistrationApprovalsPanel', () => ({
  default: () => null,
}));
vi.mock('../../src/components/tournament/TournamentDealReview', () => ({ default: () => null }));

vi.mock('../../src/hooks/useAuthUser', () => ({ useAuthUser: () => ({ user: fixture.user }) }));
vi.mock('../../src/hooks/useTournamentRegistration', () => ({
  useTournamentRegistration: () => ({
    register: fixture.register,
    isRegistering: fixture.isRegistering,
  }),
  isLateStatus: (status: string) => ['RUNNING', 'LATE_REG'].includes(status),
}));
vi.mock('../../src/context/InTabLobbyContext', () => ({ useAppNavigate: () => fixture.navigate }));
vi.mock('../../src/hooks/useMysteryBounty', () => ({ useMysteryBounty: () => ({}) }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: fixture.reportError }));
vi.mock('../../src/components/common/Toast', () => ({
  useToast: () => ({ info: vi.fn(), success: vi.fn(), error: vi.fn() }),
}));
vi.mock('../../src/core/MasterBus', () => ({
  masterBus: {
    getOrCreateChannel: (key: string) => {
      const channel: any = {
        key,
        bindings: [],
        on: (_kind: string, filter: any, callback: any) => {
          channel.bindings.push({ filter, callback });
          return channel;
        },
        subscribe: (callback: any) => {
          channel.status = callback;
          return channel;
        },
      };
      fixture.channels.push(channel);
      return channel;
    },
    removeRegisteredChannel: vi.fn(),
    subscribe: (name: string, cb: (event: any) => void) => {
      const listeners = fixture.bus.get(name) ?? new Set();
      fixture.bus.set(name, listeners);
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    subscribeDebounced: (name: string, cb: (event: any) => void) => {
      const listeners = fixture.bus.get(name) ?? new Set();
      fixture.bus.set(name, listeners);
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  },
}));
vi.mock('../../src/hooks/usePlatformCapability', () => ({
  usePlatformCapability: () => fixture.stageGate,
}));
vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    rpc: (...args: unknown[]) => fixture.stageRpc(...args),
    from: (table: string) => {
      const result = fixture.queries.findIndex((q) => q.table === table);
      const response =
        result >= 0 ? fixture.queries.splice(result, 1)[0].response : { data: [], error: null };
      const chain: any = { then: (yes: any, no: any) => Promise.resolve(response).then(yes, no) };
      for (const method of [
        'select',
        'abortSignal',
        'eq',
        'order',
        'not',
        'in',
        'range',
        'limit',
        'gt',
        'maybeSingle',
      ])
        chain[method] = () => chain;
      return chain;
    },
  },
}));
vi.mock('../../src/components/tournament/details/DetailOverviewTab', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('../../src/components/tournament/details/DetailOverviewTab')
    >();
  return {
    default: (props: any) => {
      if (fixture.realOverview) return <actual.default {...props} />;
      const { tournament, entries, tables, isRegistered } = props;
      return (
        <output data-testid="snapshot">
          {JSON.stringify({
            id: tournament.id,
            name: tournament.name,
            level: tournament.current_level,
            entries: entries.map((e: any) => ({
              id: e.id,
              chips: e.chips,
              status: e.status,
              position: e.position,
              table: e.table_id,
              bounty: e.bounty_winnings,
            })),
            tables: tables.map((t: any) => t.id),
            isRegistered,
            viewerLinkClub: props.viewerLinkClub,
          })}
        </output>
      );
    },
  };
});
vi.mock('../../src/components/tournament/details/RankingTab', () => ({ default: () => null }));
vi.mock('../../src/components/tournament/details/EntriesTab', () => ({ default: () => null }));
vi.mock('../../src/components/tournament/details/UnionsTab', () => ({ default: () => null }));
vi.mock('../../src/components/tournament/details/TablesTab', () => ({ default: () => null }));
vi.mock('../../src/components/tournament/details/RewardsTab', () => ({ default: () => null }));
vi.mock('../../src/components/tournament/details/SatellitesTab', () => ({ default: () => null }));
vi.mock('../../src/components/tournament/FinalTableOverlay', () => ({
  FinalTableOverlay: () => null,
}));
vi.mock('../../src/components/tournament/MysteryBountyCelebration', () => ({
  default: () => null,
}));

import { __resetServerClock, recordServerTime } from '../../src/utils/serverClock';
import TournamentDetails from '../../src/pages/tournament/TournamentDetails';
import TournamentLobbyModal from '../../src/components/table/TournamentLobbyModal';
const tournament = (id = 'a', extra: Record<string, unknown> = {}) => ({
  id,
  name: `Event ${id}`,
  status: 'RUNNING',
  starting_chips: 1000,
  buy_in_amount: 10,
  buy_in_fee: 1,
  current_level: 1,
  current_players: 1,
  blind_structure: [],
  payout_structure: [],
  ...extra,
});
const entry = (id = 'entry-a', extra: Record<string, unknown> = {}) => ({
  id,
  user_id: 'viewer',
  listed: { id: 'viewer' },
  username: 'Player',
  status: 'playing',
  chips: 500,
  table_id: 'table-a',
  ...extra,
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const flush = async () => {
  await act(async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  });
};
const snapshot = () => JSON.parse(screen.getByTestId('snapshot').textContent!);
function rows(table: string, response: any) {
  fixture.queries.push({ table, response });
}
function update(id = 'a') {
  for (const callback of fixture.bus.get('TOURNAMENT_UPDATED') ?? [])
    callback({ payload: { tournamentId: id } });
}
function Page({
  id = 'a',
  search = '',
  embedded = true,
  suppressAutoOpenTable = true,
}: {
  id?: string;
  search?: string;
  embedded?: boolean;
  suppressAutoOpenTable?: boolean;
}) {
  return (
    <MemoryRouter initialEntries={[`/tournaments/${id}${search}`]}>
      <Routes>
        <Route
          path="/tournaments/:tournamentId"
          element={
            <TournamentDetails
              tournamentIdOverride={embedded ? id : undefined}
              suppressAutoOpenTable={suppressAutoOpenTable}
            />
          }
        />
      </Routes>
    </MemoryRouter>
  );
}
beforeEach(() => {
  vi.useFakeTimers();
  fixture.user = { id: 'viewer' };
  fixture.realOverview = false;
  fixture.stageGate = 'unavailable';
  fixture.stageRpc.mockReset().mockImplementation((_fn, args) => {
    const response = Promise.resolve({
      data: { ok: true, tournament_id: args.p_tournament_id, status: 'RUNNING', plan: null },
      error: null,
    });
    return Object.assign(response, { abortSignal: () => response });
  });
  fixture.health.mockReset().mockResolvedValue(null);
  fixture.channels.length = 0;
  fixture.tournamentEvents.clear();
  fixture.channelStatuses.clear();
  fixture.bus.clear();
  fixture.queries.length = 0;
  fixture.getTournament.mockReset().mockImplementation(async (id) => tournament(id));
  fixture.reportError.mockClear();
  fixture.navigate.mockClear();
  fixture.register.mockReset();
  fixture.isRegistering = false;
  fixture.canRebuy = false;
  fixture.processRebuy.mockReset();
  Object.defineProperty(document, 'hidden', { configurable: true, value: false });
});
afterEach(() => {
  cleanup();
  __resetServerClock();
  vi.useRealTimers();
});

describe('Tournament details snapshot recovery', () => {
  it.each([
    ['mtt-v1', 'COMPLETING'],
    ['spin-v1', 'COMPLETING'],
    ['mtt-v1', 'ABORTED'],
    ['spin-v1', 'FINISHED'],
    ['mtt-v1', 'COMPLETED'],
    ['spin-v1', 'CANCELLED'],
  ])(
    'keeps the registered entrant in the %s lobby without admission actions during %s',
    async (format_contract, status) => {
      fixture.getTournament.mockResolvedValue(
        tournament('a', { status, format_contract, max_players: 3 })
      );
      rows('tournament_players_public', {
        data: [entry('a', { status: 'registered' })],
        error: null,
      });
      render(<Page embedded={false} />);
      await flush();
      expect(snapshot().isRegistered).toBe(true);
      expect(
        screen.queryByRole('button', { name: /unregister|register|take (a )?seat/i })
      ).toBeNull();
      expect(screen.queryByRole('link', { name: /take (a )?seat/i })).toBeNull();
      expect(fixture.navigate).not.toHaveBeenCalled();
    }
  );

  it('passes the embedded tournament link club to its roster independently of the host table address', async () => {
    render(
      <MemoryRouter initialEntries={['/table/host?club=table-club']}>
        <TournamentDetails
          tournamentIdOverride="a"
          searchOverride="?club=tournament-club"
          suppressAutoOpenTable
        />
      </MemoryRouter>
    );
    await flush();
    expect(snapshot().viewerLinkClub).toBe('tournament-club');
  });

  it('publishes completed snapshots while every read receives another standings event', async () => {
    const reads = Array.from({ length: 4 }, () => deferred<any>());
    for (const read of reads) fixture.getTournament.mockReturnValueOnce(read.promise);
    render(<Page />);
    await flush();
    for (let index = 0; index < 3; index++) {
      act(() => {
        for (const notify of fixture.tournamentEvents.get('a') ?? [])
          notify({ type: 'tournament_standings_updated', payload: {} });
      });
      await act(async () => {
        // Leading edge fires at 100ms; subsequent standings bursts in TournamentDetails
        // pace to one trailing refresh per 5,000ms (still well inside the 12s read deadline).
        await vi.advanceTimersByTimeAsync(index === 0 ? 100 : 5_000);
      });
      reads[index].resolve(tournament('a', { current_level: index + 2 }));
      await flush();
      expect(screen.queryByText('Loading Tournament...')).toBeNull();
      expect(snapshot().level).toBe(index + 2);
      expect(fixture.getTournament).toHaveBeenCalledTimes(index + 2);
    }
  });

  it.each(['header', 'tables'])(
    'releases an unanswered %s read and permits explicit recovery',
    async (phase) => {
      const unanswered = deferred<any>();
      if (phase === 'header') fixture.getTournament.mockReturnValueOnce(unanswered.promise);
      else rows('tables', unanswered.promise);
      render(<Page />);
      await flush();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(12000);
      });
      expect(screen.queryByText('Loading Tournament...')).toBeNull();
      expect(screen.getByRole('alert')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Try Again' }));
      await flush();
      expect(snapshot().id).toBe('a');
      unanswered.resolve(
        phase === 'header'
          ? tournament('a', { current_level: 99 })
          : { data: [{ id: 'old-table' }], error: null }
      );
      await flush();
      expect(snapshot().level).toBe(1);
      expect(snapshot().tables).not.toContain('old-table');
    }
  );

  it.each([
    ['spin-v1', 3],
    ['sng-v1', 2],
    ['seat-first-satellite-v1', 2],
  ])('opens the cold REGISTERING seat-first %s table', async (format, capacity) => {
    fixture.getTournament.mockResolvedValue(
      tournament('a', { status: 'REGISTERING', format_contract: format, max_players: capacity })
    );
    rows('tables', { data: [{ id: 'seat-first-table', status: 'waiting' }], error: null });
    render(<Page search="?seat=1" />);
    await flush();
    expect(fixture.navigate).toHaveBeenCalledWith('/table/seat-first-table');
  });

  it.each(['__proto__', 'constructor'])('opens Detail for inherited tab key %s', async (tab) => {
    render(<Page search={`?tab=${tab}`} />);
    await flush();
    expect(screen.getByTestId('snapshot')).toBeTruthy();
    expect(screen.getByRole('tabpanel').getAttribute('aria-labelledby')).toBe('tl-tab-detail');
  });
  it('carries received bounties through initial load and reconnect without a dead tournament_players channel', async () => {
    rows('tournament_players_public', {
      data: [entry('entry-a', { bounty_winnings: '12.25' })],
      error: null,
    });
    render(<Page />);
    await flush();
    expect(snapshot().entries[0].bounty).toBe(12.25);
    // tournament_players is not in supabase_realtime, so TournamentDetails must not bind to it.
    const deadBinding = fixture.channels
      .flatMap((c) => c.bindings)
      .find((b: any) => b.filter?.table === 'tournament_players');
    expect(deadBinding).toBeUndefined();
    rows('tournament_players_public', {
      data: [entry('entry-a', { bounty_winnings: '40' })],
      error: null,
    });
    act(() => update());
    await flush();
    expect(snapshot().entries[0].bounty).toBe(40);
  });

  it.each(['002c2d27-9584-4e52-835a-bb2be148fc81', 'regular-club'])(
    'wears the register plate in the footer with the late-entry countdown for %s',
    async (clubId) => {
      /* Dan 2026-11-01, binding: "MAKE THE REGISTER BUTTONS MORE VISIBLE ON
         THE LATE REGISTER ON THE BOTTOM TO BE MORE LIKE THE LATE REG AT THE
         TOP." The footer action used to be the quiet Share outline with a
         compact caption; it is the header's rendered register plate now,
         countdown and pulse included, and must never match Share again. */
      fixture.getTournament.mockResolvedValue(
        tournament('a', { club_id: clubId, format_contract: 'mtt-v2', late_reg_levels: 29 })
      );
      render(<Page />);
      await flush();
      const footer = within(document.querySelector('.details-footer') as HTMLElement);
      const action = footer.getByRole('button', { name: /Late Register/ });
      /* Dan 2026-11-06: two lines, no brackets - "Late Register" over a
         smaller "N Levels Remaining". */
      expect(action.querySelector('.tournament-register-button__line')?.textContent).toBe(
        'Late Register'
      );
      expect(action.querySelector('.tournament-register-button__subline')?.textContent).toMatch(
        /^\d+ Levels? Remaining$/
      );
      expect(action.textContent).not.toMatch(/[()]/);
      expect(action.getAttribute('aria-label')).toMatch(/^Late Register, \d+ Levels? Remaining$/);
      expect(action.className).toContain('tournament-register-button');
      expect(action.className).toContain('late-reg');
      expect(action.className).not.toBe(
        footer.getByRole('button', { name: 'Copy Link' }).className
      );
      fireEvent.click(action);
      expect(fixture.register).toHaveBeenCalledTimes(1);
      expect(fixture.register).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'a', club_id: clubId, buy_in_amount: 10, buy_in_fee: 1 }),
        expect.any(Function)
      );
    }
  );

  it.each(['002c2d27-9584-4e52-835a-bb2be148fc81', 'regular-club'])(
    'retires both late-entry actions when the clock closes before the levels for %s',
    async (clubId) => {
      const started = Date.parse('2026-10-18T18:00:00Z');
      vi.setSystemTime(started + 7 * 60_000 + 55_000);
      fixture.getTournament.mockResolvedValue(
        tournament('a', {
          club_id: clubId,
          format_contract: 'mtt-v2',
          current_level: 1,
          late_reg_levels: 12,
          late_reg_mins: 8,
          started_at: new Date(started).toISOString(),
        })
      );
      render(<Page />);
      await flush();
      expect(screen.getAllByRole('button', { name: /Late Register/ })).toHaveLength(2);
      await act(async () => {
        vi.advanceTimersByTime(10_000);
      });
      expect(screen.queryAllByRole('button', { name: /Late Register/ })).toHaveLength(0);
      expect(fixture.register).not.toHaveBeenCalled();
    }
  );

  it('does not advertise a level-and-clock late entry without a confirmed start', async () => {
    fixture.getTournament.mockResolvedValue(
      tournament('a', {
        late_reg_levels: 12,
        late_reg_mins: 120,
        started_at: null,
      })
    );
    render(<Page />);
    await flush();
    expect(screen.queryAllByRole('button', { name: /Late Register/ })).toHaveLength(0);
  });

  it.each(['002c2d27-9584-4e52-835a-bb2be148fc81', 'regular-club'])(
    'registration preserves the exact club and price for %s through the lobby action',
    async (clubId) => {
      fixture.getTournament.mockResolvedValue(
        tournament('a', { status: 'REGISTERING', format_contract: 'mtt-v2', club_id: clubId })
      );
      render(<Page />);
      await flush();
      const footer = within(document.querySelector('.details-footer') as HTMLElement);
      fireEvent.click(footer.getByRole('button', { name: 'Register', exact: true }));
      expect(fixture.register).toHaveBeenCalledTimes(1);
      expect(fixture.register).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'a',
          club_id: clubId,
          buy_in_amount: 10,
          buy_in_fee: 1,
          status: 'REGISTERING',
        }),
        expect.any(Function)
      );
    }
  );

  it.each([false, true])(
    'keeps a single Register in the approved action bar for embedded=%s',
    async (embedded) => {
      fixture.getTournament.mockResolvedValue(
        tournament('a', { status: 'REGISTERING', format_contract: 'mtt-v2' })
      );
      render(<Page embedded={embedded} />);
      await flush();
      expect(screen.getAllByRole('button', { name: 'Register', exact: true })).toHaveLength(1);
      const footer = within(document.querySelector('.details-footer') as HTMLElement);
      const footerRegister = footer.getByRole('button', { name: 'Register', exact: true });
      expect(footerRegister.className).toContain('tournament-register-button');
      expect(footerRegister.className).not.toBe(
        footer.getByRole('button', { name: 'Copy Link', exact: true }).className
      );
    }
  );

  it('retains the custom artwork, current price and every standard tab on a scheduled event', async () => {
    fixture.getTournament.mockResolvedValue(
      tournament('a', {
        name: 'Nightly 35K',
        status: 'REGISTERING',
        format_contract: 'mtt-v2',
        guaranteed_prize: 35000,
        buy_in_amount: 31.5,
        buy_in_fee: 3.5,
        mtt_artwork: { theme: 'major' },
      })
    );
    render(<Page />);
    await flush();
    const scene = document.querySelector('.mtt-scene--details');
    expect(scene).toHaveAttribute('data-theme', 'major');
    expect(scene).toHaveTextContent('Nightly 35K');
    expect(scene).toHaveTextContent('35,000 Guaranteed');
    expect(document.querySelector('.mtt-price')).toHaveTextContent('31.50 + 3.50');
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
      'Details',
      'Satellites',
      'Blinds',
      'Ranking',
      'Entries',
      'Unions',
      'Tables',
      'Rewards',
    ]);
  });

  it('disables the lobby action during a pending registration', async () => {
    fixture.isRegistering = true;
    fixture.getTournament.mockResolvedValue(
      tournament('a', { status: 'REGISTERING', format_contract: 'mtt-v2' })
    );
    render(<Page />);
    await flush();
    const button = screen.getByRole('button', { name: 'Processing...', exact: true });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(fixture.register).not.toHaveBeenCalled();
  });

  it.each([
    [false, 'RUNNING'],
    [true, 'RUNNING'],
    [false, 'LATE_REGISTRATION'],
    [true, 'LATE_REGISTRATION'],
  ] as const)(
    'opens live Details and keeps the level clock on engine time in the modal=%s caller for %s',
    async (modal, status) => {
      const now = Date.parse('2026-11-25T22:05:54Z');
      vi.setSystemTime(now + 90_000);
      recordServerTime(now);
      fixture.realOverview = true;
      const levels = Array.from({ length: 10 }, (_, i) => ({
        level: i + 1,
        smallBlind: 50 * (i + 1),
        bigBlind: 100 * (i + 1),
        ante: 100 * (i + 1),
        durationMinutes: 8,
      }));
      const live = tournament('a', {
        name: '40 Chip Bounty',
        format_contract: 'mtt-v2',
        status,
        is_bounty: true,
        bounty_amount: 10,
        buy_in_amount: 40,
        current_level: 7,
        late_reg_levels: 10,
        started_at: new Date(now - 3_600_000).toISOString(),
        level_started_at: new Date(now - 228_000).toISOString(),
        // Text, as the column stores it.
        blind_structure: JSON.stringify(levels),
        blind_level_state: { index: 7, small_blind: 400, big_blind: 800, ante: 800 },
      });
      fixture.getTournament.mockResolvedValue(live);
      render(
        modal ? (
          <MemoryRouter>
            <TournamentLobbyModal
              isOpen
              tournamentId="a"
              onClose={() => {}}
              requestedTab={{ tab: 'satellites', seq: 1 }}
            />
          </MemoryRouter>
        ) : (
          <Page embedded={false} search="?tab=satellites" />
        )
      );
      await flush();
      expect(screen.getByRole('tab', { name: 'Satellites' })).toHaveAttribute(
        'aria-selected',
        'true'
      );
      const open = (name: string) => {
        fireEvent.click(screen.getByRole('tab', { name, exact: true }));
        return within(screen.getByRole('tabpanel', { name, exact: true }));
      };
      const details = open('Details');
      expect(details.getByRole('region', { name: 'Tournament Overview' })).toBeVisible();
      expect(details.getByText('Late Reg Ends In')).toBeVisible();
      expect(document.querySelector('.dov-hero__time')?.textContent).toMatch(/^\d+:\d\d$/);
      expect(details.getByText('400 / 800')).toBeVisible();
      expect(details.getByText('4:12')).toBeVisible();

      const blinds = open('Blinds');
      const clock = () =>
        within(blinds.getByRole('heading', { name: 'Current Level' }).closest('section')!);
      expect(clock().getByText('Level 8')).toBeVisible();
      expect(clock().getByText('4:12')).toBeVisible();
      expect(clock().getByText('3:48 Elapsed')).toBeVisible();
      expect(blinds.getByText('49:06')).toBeVisible();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
      expect(clock().getByText('4:10')).toBeVisible();
      // A replay of this level cannot reset its clock or resurrect a previous level.
      const notify = (displayLevel: number) =>
        act(() => {
          for (const cb of fixture.bus.get('BLIND_LEVEL_CHANGE') ?? []) {
            cb({ payload: { tournamentId: 'a', level: displayLevel } });
          }
        });
      notify(8);
      notify(7);
      expect(clock().getByText('Level 8')).toBeVisible();
      expect(clock().getByText('4:10')).toBeVisible();
      // The bus has no persisted anchor. The row read contains the clock the
      // engine actually committed, including time between commit and delivery.
      const advanced = {
        ...live,
        current_level: 8,
        level_started_at: new Date(now - 1000).toISOString(),
        blind_level_state: { index: 8, small_blind: 450, big_blind: 900, ante: 900 },
      };
      fixture.getTournament.mockResolvedValue(advanced);
      notify(9);
      expect(clock().getByText('Level 9')).toBeVisible();
      expect(clock().getByText('Level Clock Not Published')).toBeVisible();
      act(() => update());
      await flush();
      expect(clock().getByText('Level 9')).toBeVisible();
      expect(clock().getByText('7:57')).toBeVisible();
      const rowUpdate = fixture.channels
        .flatMap((channel) => channel.bindings)
        .find((binding) => binding.filter.table === 'tournaments').callback;
      const patch = (columns: Record<string, unknown>) =>
        act(() => {
          rowUpdate({ eventType: 'UPDATE', new: { id: 'a', ...columns } });
        });
      const resumeAt = new Date(now + 5000).toISOString();
      patch({ on_break: true, break_ends_at: resumeAt });
      expect(blinds.getByText('0:03')).toBeVisible();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });
      patch({ on_break: false, break_ends_at: null });
      expect(blinds.getByText('Waiting For Play To Resume')).toBeVisible();
      expect(blinds.queryByRole('heading', { name: 'Current Level' })).toBeNull();
      patch({ level_started_at: new Date(now + 2000).toISOString() });
      expect(clock().getByText('7:57')).toBeVisible();
      const revisited = open('Details');
      expect(revisited.getByText('450 / 900')).toBeVisible();
      expect(revisited.getByText('7:57')).toBeVisible();
      // Above a 25-chip buy-in the engine caps playable levels at 10 minutes.
      // A separately published break retains its own duration.
      patch({
        blind_structure: levels.map((level, index) => ({
          ...level,
          durationMinutes: index === 8 ? 14 : 12,
          isBreak: index === 9,
        })),
      });
      expect(revisited.getByText('9:57')).toBeVisible();
      const bounded = open('Blinds');
      expect(clock().getByText('9:57')).toBeVisible();
      expect(clock().getByText('10 Min Level')).toBeVisible();
      expect(
        within(
          bounded.getByRole('heading', { name: 'Next Level' }).closest('section')!
        ).getAllByText('12 Min').length
      ).toBeGreaterThan(0);
    }
  );

  it.each([false, true])(
    'renders the actual break clock through row updates in the modal=%s caller',
    async (modal) => {
      const now = Date.parse('2026-09-17T17:55:00Z');
      vi.setSystemTime(now);
      fixture.realOverview = true;
      const paused = tournament('a', {
        on_break: true,
        started_at: new Date(now - 60_000).toISOString(),
        level_started_at: new Date(now - 60_000).toISOString(),
        break_started_at: new Date(now).toISOString(),
        break_ends_at: new Date(now + 30_000).toISOString(),
        blind_structure: [
          { level: 1, smallBlind: 25, bigBlind: 50, ante: 0, durationMinutes: 8 },
          { level: 2, smallBlind: 50, bigBlind: 100, ante: 10, durationMinutes: 8 },
        ],
        blind_level_state: { index: 1, small_blind: 75, big_blind: 150, ante: 20 },
      });
      fixture.getTournament.mockResolvedValue(paused);
      const view = (isOpen = true) =>
        modal ? (
          <MemoryRouter>
            <TournamentLobbyModal isOpen={isOpen} tournamentId="a" onClose={() => {}} />
          </MemoryRouter>
        ) : (
          <Page embedded={false} />
        );
      const rendered = render(view());
      await flush();
      expect(screen.getByText('Expected Resume In')).toBeInTheDocument();
      expect(rendered.container.querySelector('.dov-blind__value')?.textContent).toBe('75 / 150');
      const channel = fixture.channels.find((entry) =>
        entry.bindings.some((binding: any) => binding.filter.table === 'tournaments')
      );
      const rowUpdate = channel.bindings.find(
        (binding: any) => binding.filter.table === 'tournaments'
      ).callback;
      if (modal) rendered.rerender(view(false));
      // The initial row's deadline is advisory, including a hidden/reopened modal.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(31_000);
      });
      act(() =>
        rowUpdate({ eventType: 'UPDATE', new: { id: 'a', on_break: false, break_ends_at: null } })
      );
      if (modal) rendered.rerender(view());
      expect(screen.getByText('Waiting For Resume')).toBeInTheDocument();
      expect(rendered.container.querySelector('.dov-hero__meter')).toBeNull();
      act(() =>
        rowUpdate({
          eventType: 'UPDATE',
          new: { id: 'a', level_started_at: new Date(now - 29_000).toISOString() },
        })
      );
      expect(screen.getByText('Registration Closed')).toBeInTheDocument();
      expect(rendered.container.querySelector('.dov-hero__time')?.textContent).toBe('-');
      expect(rendered.container.querySelector('.dov-blind__value')?.textContent).toBe('75 / 150');
    }
  );

  it.each([true, false])(
    're-reads missed state on channel subscription (embedded=%s)',
    async (embedded) => {
      render(<Page embedded={embedded} />);
      await flush();
      fixture.getTournament.mockResolvedValue(tournament('a', { current_level: 7 }));
      act(() => fixture.channels[0].status('SUBSCRIBED'));
      await flush();
      expect(snapshot().level).toBe(7);
      expect(screen.queryByText('Loading Tournament...')).toBeNull();
    }
  );

  it('retains one follow-up read when refreshes arrive during a pending read', async () => {
    render(<Page />);
    await flush();
    const slow = deferred<any>();
    fixture.getTournament
      .mockReturnValueOnce(slow.promise)
      .mockResolvedValue(tournament('a', { current_level: 8 }));
    act(() => update());
    await flush();
    act(() => {
      for (let i = 0; i < 8; i++) update();
    });
    await flush();
    expect(fixture.getTournament).toHaveBeenCalledTimes(2);
    slow.resolve(tournament('a', { current_level: 2 }));
    await flush();
    expect(fixture.getTournament).toHaveBeenCalledTimes(3);
    expect(snapshot().level).toBe(8);
  });

  it('never lets a retired tournament read replace the current event', async () => {
    const view = render(<Page />);
    await flush();
    const old = deferred<any>();
    fixture.getTournament.mockReturnValueOnce(old.promise);
    act(() => update());
    await flush();
    view.rerender(<Page id="b" />);
    await flush();
    expect(snapshot().id).toBe('b');
    old.resolve(tournament('a'));
    await flush();
    expect(snapshot().id).toBe('b');
  });

  it('keeps confirmed entries and tables when their refresh is refused', async () => {
    rows('tournament_players_public', { data: [entry()], error: null });
    rows('tables', { data: [{ id: 'table-a', status: 'running' }], error: null });
    render(<Page />);
    await flush();
    rows('tournament_players_public', { data: null, error: { message: 'offline' } });
    rows('tables', { data: null, error: { message: 'offline' } });
    act(() => update());
    await flush();
    expect(snapshot().entries.map((e: any) => e.id)).toEqual(['entry-a']);
    expect(snapshot().tables).toEqual(['table-a']);
    expect(screen.getByRole('alert').textContent).toMatch(/refresh|updat/i);
  });

  it('reports an initial failed read instead of claiming an empty field', async () => {
    rows('tournament_players_public', { data: null, error: { message: 'offline' } });
    render(<Page />);
    await flush();
    expect(screen.queryByTestId('snapshot')).toBeNull();
    expect(screen.getByRole('alert').textContent).toMatch(/load|refresh/i);
    expect(screen.getByRole('button', { name: /try again/i })).toBeTruthy();
  });

  it('retains legitimate zero chips in a recovered snapshot', async () => {
    rows('tournament_players_public', {
      data: [entry('out', { chips: 0, status: 'eliminated' })],
      error: null,
    });
    render(<Page />);
    await flush();
    expect(snapshot().entries[0].chips).toBe(0);
  });

  it('ignores unrelated tournament invalidations', async () => {
    render(<Page />);
    await flush();
    act(() => update('elsewhere'));
    await flush();
    expect(fixture.getTournament).toHaveBeenCalledTimes(1);
  });

  it('clears a previous field on a scope change even if the new read fails', async () => {
    rows('tournament_players_public', { data: [entry()], error: null });
    const view = render(<Page />);
    await flush();
    fixture.getTournament.mockRejectedValueOnce(new Error('offline'));
    view.rerender(<Page id="b" />);
    await flush();
    expect(screen.queryByTestId('snapshot')).toBeNull();
    expect(screen.queryByText('Tournament Not Found')).toBeNull();
    expect(screen.getByRole('alert')).toBeTruthy();
  });

  it('rejects queued channel callbacks after their scope retires', async () => {
    const view = render(<Page />);
    await flush();
    const retired = fixture.channels[0];
    view.rerender(<Page id="b" />);
    await flush();
    act(() =>
      retired.bindings
        .find((b: any) => b.filter.table === 'tournaments')
        .callback({
          eventType: 'UPDATE',
          new: tournament('a', { current_level: 9 }),
        })
    );
    await flush();
    expect(snapshot().id).toBe('b');
    expect(snapshot().level).toBe(1);
  });

  it('does not erase a live elimination patch with an older in-flight snapshot', async () => {
    rows('tournament_players_public', { data: [entry()], error: null });
    render(<Page />);
    await flush();
    const old = deferred<any>();
    rows('tournament_players_public', old.promise);
    act(() => update());
    await flush();
    act(() => {
      for (const callback of fixture.bus.get('PLAYER_ELIMINATED') ?? []) {
        callback({ payload: { tournamentId: 'a', userId: 'viewer', position: 4 } });
      }
    });
    await flush();
    old.resolve({ data: [entry()], error: null });
    await flush();
    expect(snapshot().entries[0].status).toBe('eliminated');
    expect(snapshot().entries[0].position).toBe(4);
    expect(fixture.getTournament).toHaveBeenCalledTimes(2);
  });
  it('retires an old account read even when the tournament id stays the same', async () => {
    const view = render(<Page />);
    await flush();
    const old = deferred<any>();
    fixture.getTournament.mockReturnValueOnce(old.promise);
    act(() => update());
    await flush();
    fixture.user = { id: 'next-account' };
    fixture.getTournament.mockResolvedValue(tournament('a', { current_level: 6 }));
    view.rerender(<Page />);
    await flush();
    old.resolve(tournament('a', { current_level: 2 }));
    await flush();
    expect(snapshot().level).toBe(6);
    expect(snapshot().isRegistered).toBe(false);
  });

  it('retries an initial refusal and restores the actual field', async () => {
    rows('tournament_players_public', { data: null, error: { message: 'offline' } });
    render(<Page />);
    await flush();
    rows('tournament_players_public', { data: [entry()], error: null });
    fireEvent.click(screen.getByRole('button', { name: 'Try Again' }));
    await flush();
    expect(snapshot().entries[0].id).toBe('entry-a');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each(['ordinary', 'later-day', 'refused', 'capability-unknown', 'withdrawn', 'bagged-race'])(
    'preserves the seat-opening authority for %s stage truth',
    async (mode) => {
      fixture.stageGate =
        mode === 'capability-unknown'
          ? 'unknown'
          : mode === 'withdrawn'
            ? 'unavailable'
            : 'available';
      const response = Promise.resolve({
        data:
          mode === 'refused'
            ? { ok: false, reason: 'unavailable' }
            : {
                ok: true,
                tournament_id: 'a',
                status: mode === 'bagged-race' ? 'BAGGED' : 'RUNNING',
                plan:
                  mode === 'ordinary'
                    ? null
                    : {
                        rule_version: 'multi-day-v1',
                        time_zone: 'UTC',
                        stage_count: 2,
                      },
                stages: [],
                current_stage:
                  mode === 'bagged-race'
                    ? { stage_no: 1, day_no: 1, state: 'bagged' }
                    : { stage_no: 2, day_no: 2, state: 'running' },
              },
        error: null,
      });
      fixture.stageRpc.mockReturnValue(Object.assign(response, { abortSignal: () => response }));
      rows('tournament_players_public', { data: [entry()], error: null });
      render(<Page suppressAutoOpenTable={false} />);
      await flush();
      if (mode === 'ordinary') expect(fixture.navigate).toHaveBeenCalledOnce();
      else expect(fixture.navigate).not.toHaveBeenCalled();
    }
  );

  it('does not assume Day 1 when the stage read times out', async () => {
    fixture.stageGate = 'available';
    const stage = deferred<any>();
    let signal: AbortSignal | undefined;
    fixture.stageRpc.mockReturnValue(
      Object.assign(stage.promise, {
        abortSignal: (value: AbortSignal) => {
          signal = value;
          return stage.promise;
        },
      })
    );
    rows('tournament_players_public', { data: [entry()], error: null });
    render(<Page suppressAutoOpenTable={false} />);
    await flush();
    expect(fixture.navigate).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(12000);
    });
    expect(signal?.aborted).toBe(true);
    expect(fixture.navigate).not.toHaveBeenCalled();
    stage.resolve({ data: { ok: true, tournament_id: 'a', plan: null }, error: null });
    await flush();
    expect(fixture.navigate).not.toHaveBeenCalled();
  });

  it('opens the purchased seat after the complete snapshot resolves', async () => {
    rows('tournament_players_public', { data: [entry()], error: null });
    const tables = deferred<any>();
    rows('tables', tables.promise);
    render(<Page suppressAutoOpenTable={false} />);
    await flush();
    expect(fixture.navigate).not.toHaveBeenCalled();
    tables.resolve({ data: [{ id: 'table-a', status: 'running' }], error: null });
    await flush();
    expect(fixture.navigate).toHaveBeenCalledWith('/table/table-a', {
      state: { tournamentSeat: { tournamentId: 'a', lobbyTabId: null } },
    });
  });
  it('preserves live tournament updates received while the parallel snapshot is in flight', async () => {
    rows('tournament_players_public', { data: [entry()], error: null });
    render(<Page />);
    await flush();
    const header = deferred<any>();
    fixture.getTournament.mockReturnValueOnce(header.promise);
    rows('tournament_players_public', { data: [entry('entry-a', { chips: 700 })], error: null });
    act(() => update());
    await flush();
    act(() =>
      fixture.channels[0].bindings
        .find((b: any) => b.filter.table === 'tournaments')
        .callback({
          eventType: 'UPDATE',
          new: tournament('a', { current_level: 5 }),
        })
    );
    await flush();
    header.resolve(tournament('a', { current_level: 2 }));
    await flush();
    expect(snapshot().entries[0].chips).toBe(700);
    expect(snapshot().level).toBe(5);
    expect(fixture.getTournament).toHaveBeenCalledTimes(2);
  });
});

describe('authoritative hand-for-hand disclosure', () => {
  function presentation(id: string, active: unknown) {
    act(() => {
      for (const listener of fixture.tournamentEvents.get(id) ?? [])
        listener({ type: 'tournament_presentation', payload: { handForHand: active } });
    });
  }

  it('shows the manager snapshot on the actual detail banner and clears on bubble exit/reconnect', async () => {
    fixture.realOverview = true;
    render(<Page />);
    await flush();
    expect(screen.queryByText('Hand For Hand')).toBeNull();
    presentation('a', true);
    expect(screen.getByText('Hand For Hand')).toBeTruthy();
    presentation('a', false);
    expect(screen.queryByText('Hand For Hand')).toBeNull();
    presentation('a', true);
    act(() => {
      for (const listener of fixture.channelStatuses) listener('reconnecting');
    });
    expect(screen.queryByText('Hand For Hand')).toBeNull();
    act(() => {
      for (const listener of fixture.channelStatuses) listener('connected');
    });
    expect(screen.queryByText('Hand For Hand')).toBeNull();
    presentation('a', true);
    expect(screen.getByText('Hand For Hand')).toBeTruthy();
  });

  it('fences old-account and old-tournament callbacks before accepting a new snapshot', async () => {
    fixture.realOverview = true;
    const view = render(<Page embedded id="a" />);
    await flush();
    presentation('a', true);
    const old = [...fixture.tournamentEvents.get('a')!][0];
    fixture.user = { id: 'second-viewer' };
    view.rerender(<Page embedded id="a" />);
    await flush();
    act(() => old({ type: 'tournament_presentation', payload: { handForHand: true } }));
    expect(screen.queryByText('Hand For Hand')).toBeNull();
    presentation('a', true);
    expect(screen.getByText('Hand For Hand')).toBeTruthy();
    view.rerender(<Page embedded id="b" />);
    await flush();
    presentation('a', true);
    expect(screen.queryByText('Hand For Hand')).toBeNull();
    presentation('b', true);
    expect(screen.getByText('Hand For Hand')).toBeTruthy();
  });

  it('rejects unrelated/malformed state and releases the old event consumer on unmount', async () => {
    fixture.realOverview = true;
    const view = render(<Page />);
    await flush();
    presentation('other', true);
    presentation('a', 'true');
    expect(screen.queryByText('Hand For Hand')).toBeNull();
    presentation('a', true);
    expect(screen.getByText('Hand For Hand')).toBeTruthy();
    view.unmount();
    expect(fixture.tournamentEvents.get('a')?.size ?? 0).toBe(0);
    presentation('a', true);
  });
});

describe('an entry made from the in-game lobby takes the player to the seat', () => {
  const lobby = (onClose: () => void, isOpen = true) => (
    <MemoryRouter initialEntries={['/table/old?tab=rewards&watch=1']}>
      <TournamentLobbyModal isOpen={isOpen} tournamentId="a" onClose={onClose} />
    </MemoryRouter>
  );

  it('a re-entry closes the lobby and opens the table it was seated at', async () => {
    fixture.canRebuy = true;
    fixture.processRebuy.mockResolvedValue({ success: true, tableId: 'table-new', newStack: 1000 });
    fixture.getTournament.mockResolvedValue(tournament('a', { is_reentry: true }));
    rows('tournament_players_public', {
      data: [entry('a', { status: 'eliminated', table_id: null })],
      error: null,
    });
    const onClose = vi.fn();
    render(lobby(onClose));
    await flush();
    fireEvent.click(screen.getAllByRole('button', { name: /^Re-Enter/ })[0]);
    await flush();
    expect(fixture.processRebuy).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(fixture.navigate.mock.calls.map((call) => call[0])).toEqual(['/table/table-new']);
  });

  it('a late registration closes the lobby once it is confirmed', async () => {
    fixture.getTournament.mockResolvedValue(
      tournament('a', {
        format_contract: 'mtt-v1',
        late_reg_levels: 8,
        started_at: new Date().toISOString(),
      })
    );
    const onClose = vi.fn();
    render(lobby(onClose));
    await flush();
    fireEvent.click(screen.getAllByRole('button', { name: /Late Reg/ })[0]);
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => fixture.register.mock.calls[0][1]());
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('a closed lobby stops reading, and never takes the tab of the table under it', async () => {
    const view = render(lobby(() => {}));
    await flush();
    expect(screen.getByRole('tab', { name: 'Rewards' })).toHaveAttribute('aria-selected', 'false');
    view.rerender(lobby(() => {}, false));
    await flush();
    fixture.getTournament.mockClear();
    await act(async () => void (await vi.advanceTimersByTimeAsync(120_000)));
    expect(fixture.getTournament).not.toHaveBeenCalled();
  });
});
