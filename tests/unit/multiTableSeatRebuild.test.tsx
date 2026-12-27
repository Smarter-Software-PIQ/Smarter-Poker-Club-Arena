import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { clearSessionSummary, peekSessionSummary } from '../../src/services/pendingSessionSummary';

type FollowProps = React.ComponentProps<
  typeof import('../../src/components/table/PlayerFollowSubscription').default
>;
type QueryResult = { data: unknown; error: unknown };
type SeatRead = {
  userId: string;
  settled: boolean;
  resolve: (value: QueryResult) => void;
  reject: (error: Error) => void;
};
const state = vi.hoisted(() => ({
  lightningSession: vi.fn(),
  tabRead: vi.fn(),
  /** Null: a move is prepared at once. Set: the test decides when. */
  handover: null as null | ((from: string, to: string) => Promise<void>),
  tournamentRead: vi.fn(),
  user: { id: 'account-a' } as { id: string } | null,
  listeners: new Map<string, Set<(event: { payload: unknown }) => void>>(),
  reads: [] as SeatRead[],
  metadata: [] as string[][],
  finishRead: vi.fn(),
  moveSession: vi.fn(),
  reportAtUnmount: new Map<string, number | null>(),
  metadataResults: [] as (QueryResult | Promise<QueryResult>)[],
  reports: new Map<string, (info: Record<string, unknown>) => void>(),
  inserts: [] as ((payload: unknown) => void)[],
  follows: new Map<string, FollowProps>(),
  toast: { info: vi.fn(), warning: vi.fn(), error: vi.fn(), success: vi.fn() },
}));

vi.mock('../../src/services/seatMoveHandover', () => ({
  prepareSeatMove: (from: string, to: string) =>
    state.handover ? state.handover(from, to) : Promise.resolve(),
}));
vi.mock('../../src/services/tournamentResult', () => ({ fetchTournamentResult: state.finishRead }));
vi.mock('../../src/components/table/PlayerFollowSubscription', () => ({
  default: (props: FollowProps) => {
    state.follows.set(props.tableId, props);
    return null;
  },
}));
vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    from(table: string) {
      let columns = '';
      let userId = '';
      let ids: string[] = [];
      const query = {
        abortSignal() {
          return query;
        },
        select(value: string) {
          columns = value;
          return query;
        },
        eq(key: string, value: string) {
          if (key === 'user_id') userId = value;
          return query;
        },
        is() {
          return query;
        },
        in(_key: string, value: string[]) {
          ids = value;
          return query;
        },
        limit() {
          return query;
        },
        order() {
          return query;
        },
        neq() {
          return query;
        },
        maybeSingle() {
          return Promise.resolve({ data: null, error: null });
        },
        then(resolve: (value: QueryResult) => unknown, reject: (error: Error) => unknown) {
          if (table === 'tournaments' && state.tournamentRead.getMockImplementation())
            return Promise.resolve(state.tournamentRead()).then(resolve, reject);
          if (
            table === 'tables' &&
            columns === 'id, tournament_id' &&
            state.tabRead.getMockImplementation()
          )
            return Promise.resolve(state.tabRead()).then(resolve, reject);
          if (table === 'table_seats') {
            const promise = new Promise<QueryResult>((yes, no) => {
              const read: SeatRead = {
                userId,
                settled: false,
                resolve(value) {
                  read.settled = true;
                  yes(value);
                },
                reject(error) {
                  read.settled = true;
                  no(error);
                },
              };
              state.reads.push(read);
            });
            return promise.then(resolve, reject);
          }
          if (table === 'tables' && columns.includes('tournament_id')) {
            state.metadata.push(ids);
            const queued = state.metadataResults.shift();
            if (queued) return Promise.resolve(queued).then(resolve, reject);
          }
          const data =
            table === 'tables'
              ? ids.map((id) => ({
                  id,
                  name: 'Table ' + id,
                  game_type: 'cash',
                  game_variant: 'nlh',
                  small_blind: 1,
                  big_blind: 2,
                  max_players: 6,
                  tournament_id: null,
                  club_id: null,
                }))
              : [];
          return Promise.resolve({ data, error: null }).then(resolve, reject);
        },
      };
      return query;
    },
    rpc: (...args: unknown[]) => state.lightningSession(...args),
    auth: { getSession: vi.fn(async () => ({ data: { session: null }, error: null })) },
  },
}));
vi.mock('../../src/core/MasterBus', () => {
  const subscribe = (event: string, handler: (event: { payload: unknown }) => void) => {
    const listeners = state.listeners.get(event) ?? new Set();
    listeners.add(handler);
    state.listeners.set(event, listeners);
    return () => listeners.delete(handler);
  };
  return {
    masterBus: {
      subscribe,
      subscribeDebounced: subscribe,
      emit(event: string, payload: unknown) {
        for (const handler of state.listeners.get(event) ?? []) handler({ payload });
      },
      getOrCreateChannel() {
        const channel = {
          on(
            _kind: string,
            filter: { table?: string; event?: string },
            callback: (payload: unknown) => void
          ) {
            if (filter.table === 'table_seats' && filter.event === 'INSERT')
              state.inserts.push(callback);
            return channel;
          },
          subscribe() {
            return channel;
          },
        };
        return channel;
      },
      removeRegisteredChannel: vi.fn(),
    },
  };
});
vi.mock('../../src/hooks/useAuthUser', () => ({
  useAuthUser: () => ({ user: state.user, isAuthenticated: !!state.user, isHydrating: false }),
}));
vi.mock('../../src/hooks/useUserTableSettings', () => ({
  useUserTableSettings: () => ({ settings: {} }),
}));
vi.mock('../../src/stores/useUserStore', () => {
  const current = () => ({ user: state.user, isAuthenticated: !!state.user });
  const store = Object.assign(
    (selector?: (value: ReturnType<typeof current>) => unknown) =>
      selector ? selector(current()) : current(),
    { getState: current }
  );
  return { useUserStore: store };
});
vi.mock('../../src/components/common/Toast', () => ({ useToast: () => state.toast }));
vi.mock('../../src/components/navigation/GlobalHeader', () => ({ default: () => null }));
vi.mock('../../src/components/table/LiveTablesBar', () => ({ default: () => null }));
vi.mock('../../src/components/table/HubFrame', () => ({ HubFrame: () => <div>Hub Page</div> }));
vi.mock('../../src/components/table/TableTabBar', () => ({
  TableTabBar: ({
    tabs,
    activeTabId,
    onTabSelect,
    onAddTable,
  }: {
    onAddTable: () => void;
    tabs: { id: string; tournamentName?: string }[];
    activeTabId: string;
    onTabSelect: (id: string) => void;
  }) => (
    <>
      <div data-testid="tabs" data-active={activeTabId}>
        {tabs.map((tab) => tab.id).join(',')}
      </div>
      <button onClick={onAddTable}>Plus</button>
      {tabs.map((tab) => (
        <button
          key={tab.id}
          data-name={tab.tournamentName ?? 'unknown'}
          data-testid={'tab-' + tab.id}
          onClick={() => onTabSelect(tab.id)}
        >
          Select {tab.id}
        </button>
      ))}
    </>
  ),
}));
vi.mock('../../src/components/table/ActionPanel', () => ({
  betSliderStep: () => 1,
  sliderUnitFor: () => 1,
}));
vi.mock('../../src/services/SoundService', () => ({
  soundService: new Proxy({}, { get: () => vi.fn() }),
  haptic: new Proxy({}, { get: () => vi.fn() }),
}));
vi.mock('../../src/hooks/useServerCashSessionProfit', () => ({
  useServerCashSessionProfit: () => ({}),
}));
vi.mock('../../src/services/SessionStatsService', () => ({
  sessionStatsService: { getStats: () => null, moveSession: state.moveSession },
}));
vi.mock('../../src/services/GameServerAPI', () => ({
  setSitOut: vi.fn(),
  submitAction: vi.fn(),
}));
vi.mock('../../src/utils/clubQuickLink', () => ({ resolveLobbyClubId: async () => null }));
vi.mock('../../src/utils/lazyWithRetry', () => ({
  lazyWithRetry: (loader: () => Promise<unknown>) => {
    if (!String(loader).includes('TablePage'))
      return function Lobby() {
        const navigate = useAppNavigate();
        const context = useInTabLobby();
        return (
          <button
            onClick={() =>
              navigate('/table/B', {
                state: {
                  tournamentSeat: {
                    tournamentId: 'event',
                    lobbyTabId: context?.getLobbyTabId?.(),
                  },
                },
              })
            }
          >
            Register In This Pill
          </button>
        );
      };
    return function Felt({
      embeddedTableId,
      onTableInfoUpdate,
    }: {
      embeddedTableId: string;
      onTableInfoUpdate: (info: Record<string, unknown>) => void;
    }) {
      state.reports.set(embeddedTableId, onTableInfoUpdate);
      React.useEffect(
        () => () => {
          state.reportAtUnmount.set(
            embeddedTableId,
            peekSessionSummary()?.tournament?.finishPlace ?? null
          );
        },
        [embeddedTableId]
      );
      return <div data-testid={'felt-' + embeddedTableId}>Felt {embeddedTableId}</div>;
    };
  },
}));

import MultiTablePage from '../../src/pages/MultiTablePage';
import { useAppNavigate, useInTabLobby } from '../../src/context/InTabLobbyContext';
import {
  resetLightningRegistryForTests,
  getLightningPoolSession,
} from '../../src/lightning/lightningSession';
import { masterBus } from '../../src/core/MasterBus';

function Location() {
  const navigate = useNavigate();
  return (
    <>
      <output data-testid="location">{useLocation().pathname}</output>
      <button onClick={() => navigate('/table/A')}>Enter Assigned Tournament</button>
      <button onClick={() => navigate('/clubs/home')}>Go To Lobby</button>
      <button onClick={() => navigate('/clubs/home/cashier')}>Go To Cashier</button>
      {['A', 'B', 'C', 'D', 'E'].map((id) => (
        <button key={id} onClick={() => navigate(`/table/${id}`)}>
          View Cash {id}
        </button>
      ))}
    </>
  );
}
function page() {
  return (
    <MemoryRouter initialEntries={['/table/A']}>
      <MultiTablePage />
      <Location />
    </MemoryRouter>
  );
}
function mount() {
  return render(page());
}
async function settle(read: SeatRead, ids: string[]) {
  await act(async () => read.resolve({ data: ids.map((table_id) => ({ table_id })), error: null }));
}
async function seatA() {
  const view = mount();
  await waitFor(() => expect(state.reads).toHaveLength(1));
  await settle(state.reads[0], ['A']);
  await act(async () => masterBus.emit('TABLE_SEATED', { tableId: 'A', userId: 'account-a' }));
  for (const read of state.reads.filter((read) => !read.settled)) await settle(read, ['A']);
  expect(screen.getByTestId('felt-A')).toBeTruthy();
  return view;
}
async function reconnect() {
  const before = state.reads.length;
  // Drive the 150ms reconnect debounce, independent of the host's wall clock.
  await act(async () => {
    const real = !vi.isFakeTimers();
    if (real) vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      masterBus.emit('WS_CONNECTED', {});
      expect(state.reads.length).toBe(before);
      await vi.advanceTimersByTimeAsync(150);
    } finally {
      if (real) vi.useRealTimers();
    }
  });
  expect(state.reads.length).toBe(before + 1);
  return state.reads.at(-1)!;
}

beforeEach(() => {
  state.handover = null;
  state.user = { id: 'account-a' };
  resetLightningRegistryForTests();
  state.lightningSession.mockReset();
  state.tabRead.mockReset();
  state.tournamentRead.mockReset();
  state.listeners.clear();
  state.reads.length = 0;
  state.metadata.length = 0;
  state.metadataResults.length = 0;
  state.inserts.length = 0;
  state.follows.clear();
  state.reports.clear();
  state.reportAtUnmount.clear();
  for (let i = 0; i < 6; i++) clearSessionSummary();
  vi.clearAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('Rendered MultiTable authoritative seat rebuild', () => {
  it('opens a fourth game from the lobby without counting its page as a game', async () => {
    await seatA();
    for (const id of ['B', 'C']) fireEvent.click(screen.getByText(`View Cash ${id}`));
    await act(async () => masterBus.emit('OPEN_LOBBY_TAB', {}));
    const lobby = screen.getByTestId('tabs').getAttribute('data-active')!;
    expect(lobby).toContain('lobby:');
    fireEvent.click(screen.getByText('View Cash D'));
    expect(screen.getByTestId('tabs').getAttribute('data-active')).toBe('D');
    for (const id of ['A', 'B', 'C', 'D']) expect(screen.getByTestId(`felt-${id}`)).toBeTruthy();
    expect(screen.getByTestId('tab-' + lobby)).toBeTruthy();
    expect(state.toast.warning).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('View Cash E'));
    expect(screen.queryByTestId('felt-E')).toBeNull();
    expect(screen.getByTestId('tabs').getAttribute('data-active')).toBe('D');
    expect(state.toast.warning).toHaveBeenCalledOnce();
  });

  it('enters the assigned game when its URL is already borrowed by the lobby', async () => {
    await seatA();
    await act(async () => masterBus.emit('OPEN_LOBBY_TAB', {}));
    expect(screen.getByTestId('tabs').getAttribute('data-active')).not.toBe('A');
    expect(screen.getByTestId('location').textContent).toBe('/table/A');
    fireEvent.click(screen.getByText('Enter Assigned Tournament'));
    await waitFor(() => expect(screen.getByTestId('tabs').getAttribute('data-active')).toBe('A'));
    expect(screen.getByTestId('felt-A')).toBeTruthy();
  });
  it('replaces the registration lobby pill rather than opening another page', async () => {
    await seatA();
    await act(async () => masterBus.emit('OPEN_LOBBY_TAB', {}));
    const before = screen.getByTestId('tabs').getAttribute('data-active');
    const count = screen.getByTestId('tabs').textContent?.split(',').length;
    expect(before).toContain('lobby:');
    fireEvent.click(screen.getByText('Register In This Pill'));
    await waitFor(() => expect(screen.getByTestId('tabs').getAttribute('data-active')).toBe('B'));
    expect(screen.queryByTestId('tab-' + before)).toBeNull();
    expect(screen.getByTestId('felt-A')).toBeTruthy();
    expect(screen.getByTestId('felt-B')).toBeTruthy();
    expect(screen.getByTestId('tabs').textContent?.split(',').length).toBe(count);
  });
  it('uses the initiating pill even if the seat event already opened the game in the background', async () => {
    await seatA();
    await act(async () => masterBus.emit('OPEN_LOBBY_TAB', {}));
    const lobby = screen.getByTestId('tabs').getAttribute('data-active');
    await act(async () => masterBus.emit('TABLE_SEATED', { tableId: 'B', userId: 'account-a' }));
    expect(screen.getByTestId('tabs').getAttribute('data-active')).toBe(lobby);
    fireEvent.click(screen.getByText('Register In This Pill'));
    await waitFor(() => expect(screen.getByTestId('tabs').getAttribute('data-active')).toBe('B'));
    expect(screen.getByTestId('tabs').textContent).toBe('A,B');
    expect(screen.queryByTestId('tab-' + lobby)).toBeNull();
  });
  it('consumes an admission lobby at the cap without a false blocked-seat warning', async () => {
    await seatA();
    await act(async () => masterBus.emit('TABLE_SEATED', { tableId: 'C', userId: 'account-a' }));
    await act(async () => masterBus.emit('TABLE_SEATED', { tableId: 'D', userId: 'account-a' }));
    await act(async () => masterBus.emit('OPEN_LOBBY_TAB', {}));
    const origin = screen.getByTestId('tabs').getAttribute('data-active')!;
    const blocked = vi.fn();
    state.listeners.set('TABLE_CAP_BLOCKED', new Set([blocked]));
    await act(async () =>
      masterBus.emit('TABLE_SEATED', {
        tableId: 'B',
        userId: 'account-a',
        registrationLobbyTabId: origin,
      })
    );
    expect(screen.getByTestId('tabs').textContent).toBe('A,C,D,B');
    expect(screen.queryByTestId('tab-' + origin)).toBeNull();
    expect(blocked).not.toHaveBeenCalled();
  });
  it('hands the game session over before a verified tournament seat insertion replaces the felt', async () => {
    await seatA();
    state.metadataResults.push({
      data: [
        { id: 'A', name: 'Old', tournament_id: 'event', small_blind: 1, big_blind: 2 },
        { id: 'B', name: 'New', tournament_id: 'event', small_blind: 1, big_blind: 2 },
      ],
      error: null,
    });
    expect(state.inserts.length).toBeGreaterThan(0);
    await act(async () => state.inserts[0]({ new: { table_id: 'B', left_at: null } }));
    await waitFor(() => expect(state.moveSession).toHaveBeenCalledWith('A', 'B', 'account-a'));
    expect(await screen.findByTestId('felt-B')).toBeTruthy();
  });

  it.each(['seat row', 'engine socket'])(
    'keeps the old felt mounted until the new one is ready (reported by the %s)',
    async (reporter) => {
      let ready!: () => void;
      const asked = vi.fn(() => new Promise<void>((done) => (ready = done)));
      state.handover = asked;
      await seatA();
      const old = screen.getByTestId('felt-A');
      if (reporter === 'seat row') {
        state.metadataResults.push({
          data: ['A', 'B'].map((id) => ({
            id,
            name: 'Event - Table ' + id,
            tournament_id: 'event',
            small_blind: 1,
            big_blind: 2,
          })),
          error: null,
        });
        await act(async () => state.inserts[0]({ new: { table_id: 'B', left_at: null } }));
      } else await act(async () => state.reports.get('A')?.({ movedToTableId: 'B' }));
      await waitFor(() => expect(asked).toHaveBeenCalledExactlyOnceWith('A', 'B'));
      // The tab and the address are already the new table; only the drawing waits.
      expect(screen.getByTestId('tabs').textContent).toBe('B');
      expect(screen.getByTestId('location').textContent).toMatch(/^\/table\/B/);
      expect(screen.getByTestId('felt-A')).toBe(old);
      expect(screen.queryByTestId('felt-B')).toBeNull();
      await act(async () => ready());
      expect(screen.getByTestId('felt-B')).toBeTruthy();
      expect(screen.queryByTestId('felt-A')).toBeNull();
    }
  );

  it('only the selected-player assignment callback can repoint a player watch', async () => {
    const target = {
      tournamentId: 'aaaaaaaa-1111-2222-3333-444444444444',
      userId: 'bbbbbbbb-1111-2222-3333-444444444444',
      username: 'Watched Player',
    };
    mount();
    await waitFor(() => expect(state.reads).toHaveLength(1));
    await settle(state.reads[0], []);
    await act(async () =>
      masterBus.emit('OPEN_OBSERVE_TABLE', { tableId: 'A', followPlayer: target })
    );
    await waitFor(() => expect(state.follows.get('A')?.target).toEqual(target));
    await act(async () => state.reports.get('A')?.({ movedToTableId: 'B' }));
    expect(screen.getByTestId('felt-A')).toBeTruthy();
    expect(screen.queryByTestId('felt-B')).toBeNull();
    expect(screen.getByTestId('location').textContent).toBe('/table/A');
    expect(state.follows.get('A')?.target).toEqual(target);
    await act(async () =>
      state.follows.get('A')!.onMove('A', target, { id: 'C', name: 'Event - Table C' }, false)
    );
    expect(screen.getByTestId('felt-C')).toBeTruthy();
    expect(screen.queryByTestId('felt-B')).toBeNull();
    expect(screen.getByTestId('location').textContent).toBe('/table/C');
    expect(state.follows.get('C')?.target).toEqual(target);
    expect(state.toast.info).not.toHaveBeenCalledWith(
      expect.stringContaining("You've Been Moved"),
      expect.anything()
    );
  });

  it('never replaces an observer when an own-seat INSERT has no confirmed source tab', async () => {
    mount();
    await waitFor(() => expect(state.reads).toHaveLength(1));
    await settle(state.reads[0], []);
    state.metadataResults.push({
      data: ['A', 'B'].map((id) => ({
        id,
        name: 'Event - Table ' + id,
        tournament_id: 'event',
        small_blind: 1,
        big_blind: 2,
      })),
      error: null,
    });
    await act(async () => state.inserts[0]({ new: { table_id: 'B', left_at: null } }));
    expect(screen.getByTestId('felt-A')).toBeTruthy();
    expect(screen.getByTestId('tabs').getAttribute('data-active')).toBe('A');
    expect(state.moveSession).not.toHaveBeenCalled();
    expect(state.toast.info).not.toHaveBeenCalledWith(
      expect.stringContaining("You've Been Moved"),
      expect.anything()
    );
  });

  it('moves the seated source rather than an earlier observer of the same event', async () => {
    mount();
    await waitFor(() => expect(state.reads).toHaveLength(1));
    await settle(state.reads[0], ['B']);
    expect(screen.getByTestId('felt-A')).toBeTruthy();
    state.metadataResults.push({
      data: ['A', 'B', 'C'].map((id) => ({
        id,
        name: id,
        tournament_id: 'event',
        small_blind: 1,
        big_blind: 2,
      })),
      error: null,
    });
    await act(async () => state.inserts[0]({ new: { table_id: 'C', left_at: null } }));
    await waitFor(() => expect(state.moveSession).toHaveBeenCalledWith('B', 'C', 'account-a'));
    expect(state.moveSession).not.toHaveBeenCalledWith('A', 'C', 'account-a');
    expect(screen.getByTestId('tabs').getAttribute('data-active')).toBe('A');
    expect(state.toast.info).not.toHaveBeenCalledWith(
      expect.stringContaining("You've Been Moved"),
      expect.anything()
    );
  });

  it('closes the final stale seated tab after successful zero-seat truth', async () => {
    await seatA();
    const read = await reconnect();
    const metadataBefore = state.metadata.length;
    await settle(read, []);
    expect(screen.queryByTestId('felt-A')).toBeNull();
    // Zero live seats still need one bounded read of the removed table:
    // its durable tournament result must be delivered before unmount.
    expect(state.metadata.length).toBe(metadataBefore + 1);
    expect(state.metadata.at(-1)).toEqual(['A']);
  });
  it('publishes the durable tournament finish before pruning unmounts its felt', async () => {
    await seatA();
    const read = await reconnect();
    state.metadataResults.push({
      data: [
        {
          id: 'A',
          name: 'Nightly',
          tournament_id: 'nightly-finish',
          club_id: 'club',
          union_id: null,
          arena: { id: 'club', asset: 'chips', is_platform: false, union_id: null },
        },
      ],
      error: null,
    });
    state.finishRead.mockResolvedValue({
      tournamentId: 'nightly-finish',
      userId: 'account-a',
      entryStatus: 'eliminated',
      finishPlace: 353,
      entrants: 375,
      prize: 0,
      bountyWinnings: 0,
      knockouts: 0,
      rebuys: 1,
      addOns: 1,
      buyInAmount: 35,
    });
    await settle(read, []);
    expect(screen.queryByTestId('felt-A')).toBeNull();
    expect(state.finishRead).toHaveBeenCalledWith('nightly-finish', 'account-a');
    expect(state.reportAtUnmount.get('A')).toBe(353);
    expect(peekSessionSummary()?.tournament).toMatchObject({
      finishPlace: 353,
      rebuys: 1,
      addOns: 1,
      buyInAmount: 35,
    });
  });
  it('preserves spectator and pending-buy-in tabs when only another table had a seat', async () => {
    mount();
    await waitFor(() => expect(state.reads).toHaveLength(1));
    await settle(state.reads[0], ['B']);
    expect(screen.getByTestId('felt-A')).toBeTruthy();
    expect(screen.getByTestId('felt-B')).toBeTruthy();
    await settle(await reconnect(), []);
    expect(screen.getByTestId('felt-A')).toBeTruthy();
    expect(screen.queryByTestId('felt-B')).toBeNull();
  });

  it.each([
    { data: [], error: { message: 'Read Failed' } },
    { data: null, error: null },
    { data: [{ table_id: null }], error: null },
  ])('retains seated tabs for an unknown seat response %j', async (result) => {
    await seatA();
    const read = await reconnect();
    expect(screen.getByTestId('felt-A')).toBeTruthy();
    await act(async () => read.resolve(result));
    expect(screen.getByTestId('felt-A')).toBeTruthy();
  });

  it('retains seated tabs after a rejected seat transport', async () => {
    await seatA();
    const read = await reconnect();
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await act(async () => read.reject(new Error('Offline')));
    expect(screen.getByTestId('felt-A')).toBeTruthy();
    expect(warning).toHaveBeenCalled();
  });

  it('does not reconcile from failed metadata for a nonempty seat set', async () => {
    await seatA();
    const read = await reconnect();
    state.metadataResults.push({ data: null, error: { message: 'Metadata Unavailable' } });
    await settle(read, ['B']);
    expect(screen.getByTestId('felt-A')).toBeTruthy();
    expect(screen.queryByTestId('felt-B')).toBeNull();
  });

  it.each(['A', 'B'])(
    'supersedes a stale zero read when TABLE_SEATED confirms %s',
    async (tableId) => {
      await seatA();
      const older = await reconnect();
      const before = state.reads.length;
      await act(async () => masterBus.emit('TABLE_SEATED', { tableId, userId: 'account-a' }));
      expect(state.reads.length).toBe(before + 1);
      const current = state.reads.at(-1)!;
      await settle(older, []);
      expect(screen.getByTestId('felt-' + tableId)).toBeTruthy();
      await settle(current, tableId === 'A' ? ['A'] : ['A', 'B']);
      expect(screen.getByTestId('felt-' + tableId)).toBeTruthy();
      expect(state.reads.length).toBe(before + 1);
    }
  );

  it('ignores an older same-account read after A to B to A account changes', async () => {
    const view = await seatA();
    const olderA = await reconnect();
    state.user = { id: 'account-b' };
    view.rerender(page());
    await waitFor(() => expect(state.reads.at(-1)?.userId).toBe('account-b'));
    await settle(state.reads.at(-1)!, ['B']);
    state.user = { id: 'account-a' };
    view.rerender(page());
    await waitFor(() => expect(state.reads.at(-1)?.userId).toBe('account-a'));
    await settle(state.reads.at(-1)!, ['C']);
    await settle(olderA, []);
    expect(screen.getByTestId('felt-C')).toBeTruthy();
    expect(screen.queryByTestId('felt-B')).toBeNull();
  });

  it('refreshes same-account auth scope without accepting the previous session read', async () => {
    await seatA();
    const older = await reconnect();
    const before = state.reads.length;
    await act(async () =>
      masterBus.emit('AUTH_STATE_CHANGED', {
        userId: 'account-a',
        isAuthenticated: true,
      })
    );
    expect(state.reads.length).toBe(before + 1);
    await settle(older, []);
    expect(screen.getByTestId('felt-A')).toBeTruthy();
    await settle(state.reads.at(-1)!, ['A']);
    expect(screen.getByTestId('felt-A')).toBeTruthy();
  });

  it('takes one fresh snapshot after new live cards and turn activation during a read', async () => {
    await seatA();
    const older = await reconnect();
    const before = state.reads.length;
    await act(async () => state.reports.get('A')!({ holeCards: 'Ah,Kd', isMyTurn: true }));
    await settle(older, []);
    expect(screen.getByTestId('felt-A')).toBeTruthy();
    expect(state.reads.length).toBe(before + 1);
    await settle(state.reads.at(-1)!, ['A']);
    expect(screen.getByTestId('felt-A')).toBeTruthy();
    expect(state.reads.length).toBe(before + 1);
  });

  it('allows cleanup despite repeated equal card strings, pot and deadline updates', async () => {
    await seatA();
    await act(async () => state.reports.get('A')!({ holeCards: 'Ah,Kd', isMyTurn: true }));
    const read = await reconnect();
    const count = state.reads.length;
    for (const pot of [10, 20, 30]) {
      await act(async () =>
        state.reports.get('A')!({
          holeCards: ['Ah', 'Kd'].join(','),
          isMyTurn: true,
          pot,
          turnDeadlineMs: pot + 1000,
        })
      );
    }
    await settle(read, []);
    expect(screen.queryByTestId('felt-A')).toBeNull();
    expect(state.reads.length).toBe(count);
  });

  it('uses the slots released by four stale seats for four current seats', async () => {
    await seatA();
    await settle(await reconnect(), ['A', 'B', 'C', 'D']);
    expect(screen.getByTestId('tabs').textContent).toBe('A,B,C,D');
    await settle(await reconnect(), ['E', 'F', 'G', 'H']);
    expect(screen.getByTestId('tabs').textContent).toBe('E,F,G,H');
  });

  it('does not reopen a voluntary leave while its cashout still has an active seat row', async () => {
    await seatA();
    await act(async () => masterBus.emit('TABLE_LEFT', { tableId: 'A' }));
    expect(screen.queryByTestId('felt-A')).toBeNull();
    await settle(state.reads.at(-1)!, ['A']);
    expect(screen.queryByTestId('felt-A')).toBeNull();
    await settle(await reconnect(), ['A']);
    expect(screen.queryByTestId('felt-A')).toBeNull();
    await act(async () => masterBus.emit('TABLE_SEATED', { tableId: 'A', userId: 'account-a' }));
    await settle(state.reads.at(-1)!, ['A']);
    expect(screen.getByTestId('felt-A')).toBeTruthy();
  });

  it('"+" opens the lobby at once, with no sheet and the game still running', async () => {
    await seatA();
    fireEvent.click(screen.getAllByText('Plus')[0]);
    expect(screen.getAllByTestId('tabs')[0].getAttribute('data-active')).toContain('lobby:');
    expect(screen.getByTestId('felt-A')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    // A second press returns to the same lobby rather than stacking another.
    fireEvent.click(screen.getByTestId('tab-A'));
    fireEvent.click(screen.getAllByText('Plus')[0]);
    const ids = screen.getAllByTestId('tabs')[0].textContent!.split(',');
    expect(ids.filter((id) => id.startsWith('lobby:'))).toHaveLength(1);
  });

  /** Let the lobby's own seat read start, then answer it. */
  async function answerNextRead(before: number, rows: Record<string, unknown>[], ms: number) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
    expect(state.reads.length).toBeGreaterThan(before);
    await act(async () => {
      for (const read of state.reads.filter((r) => !r.settled))
        read.resolve({ data: rows, error: null });
      await vi.advanceTimersByTimeAsync(0);
    });
  }

  it('a tab closed before its seat was known comes back, and one tap returns to it', async () => {
    await seatA();
    vi.useFakeTimers();
    await act(async () => masterBus.emit('TABLE_LEFT', { tableId: 'A', seat: 0 }));
    expect(screen.queryByTestId('felt-A')).toBeNull();
    await answerNextRead(0, [{ table_id: 'A', leave_pending: false }], 0);
    const before = state.reads.length;
    await answerNextRead(before, [{ table_id: 'A', leave_pending: false }], 2_500);
    expect(screen.getByTestId('felt-A')).toBeTruthy();
    fireEvent.click(screen.getAllByTestId('tab-A')[0]);
    expect(screen.getByTestId('location').textContent).toBe('/table/A');
  });

  it('a view closed without a leave brings its live seat back', async () => {
    await seatA();
    vi.useFakeTimers();
    await act(async () =>
      masterBus.emit('TABLE_MENU_ACTION', { tableId: 'A', action: 'CLOSE_TABLE_TAB' })
    );
    expect(screen.queryByTestId('felt-A')).toBeNull();
    await answerNextRead(state.reads.length, [{ table_id: 'A', leave_pending: false }], 2_500);
    expect(screen.getByTestId('felt-A')).toBeTruthy();
  });

  it('a real leave waiting for its hand stays closed however long it takes', async () => {
    await seatA();
    vi.useFakeTimers();
    await act(async () => masterBus.emit('TABLE_LEFT', { tableId: 'A', seat: 3 }));
    await answerNextRead(0, [{ table_id: 'A', leave_pending: true }], 0);
    await answerNextRead(state.reads.length, [{ table_id: 'A', leave_pending: true }], 11_000);
    await act(async () => fireEvent.click(screen.getByText('Go To Cashier')));
    await answerNextRead(
      state.reads.length,
      [{ table_id: 'A', leave_pending: true }],
      60_000 / 100
    );
    expect(screen.queryByTestId('felt-A')).toBeNull();
  });

  /** What the table really sends when a player leaves: both, in one tick. */
  const leave = (tableId: string, seat: number) =>
    act(async () => {
      masterBus.emit('TABLE_LEFT', { tableId, seat });
      masterBus.emit('TABLE_MENU_ACTION', { tableId, action: 'CLOSE_TABLE_TAB' });
    });

  it('a table really left does not flash back while its seat is being released', async () => {
    await seatA();
    await act(async () => masterBus.emit('TABLE_SEATED', { tableId: 'B', userId: 'account-a' }));
    for (const read of state.reads.filter((r) => !r.settled)) await settle(read, ['A', 'B']);
    vi.useFakeTimers();
    await leave('B', 3);
    for (let second = 1; second <= 9; second++) {
      await act(async () => {
        for (const read of state.reads.filter((r) => !r.settled))
          read.resolve({ data: [{ table_id: 'A' }, { table_id: 'B' }], error: null });
        await vi.advanceTimersByTimeAsync(1_000);
      });
      expect(screen.queryByTestId('felt-B'), `second ${second}`).toBeNull();
    }
  });

  it('leaving the last table goes to the lobby with no spare Lobby tab', async () => {
    await seatA();
    await leave('A', 3);
    expect(screen.queryAllByTestId('tabs')).toHaveLength(0);
    expect(screen.getByTestId('location').textContent).toBe('/');
  });

  it('a finished game does not come back because its seat row lingers', async () => {
    await seatA();
    vi.useFakeTimers();
    await act(async () => masterBus.emit('TABLE_LEFT', { tableId: 'A', seat: 0 }));
    state.metadataResults.push({
      data: [{ id: 'A', name: 'Table A', status: 'closed', tournament_id: null }],
      error: null,
    });
    await answerNextRead(state.reads.length, [{ table_id: 'A', leave_pending: false }], 2_500);
    expect(screen.queryByTestId('felt-A')).toBeNull();
  });

  it('every arrival at a lobby page asks for live seats and never moves the player', async () => {
    await seatA();
    vi.useFakeTimers();
    let before = state.reads.length;
    await act(async () => fireEvent.click(screen.getByText('Go To Lobby')));
    await answerNextRead(before, [{ table_id: 'A' }, { table_id: 'B' }], 200);
    expect(screen.getAllByTestId('tabs')[0].textContent).toBe('A,B');
    expect(screen.getByTestId('location').textContent).toBe('/clubs/home');
    before = state.reads.length;
    await act(async () => fireEvent.click(screen.getByText('Go To Cashier')));
    await answerNextRead(before, [{ table_id: 'A' }, { table_id: 'B' }], 200);
    expect(screen.getByTestId('location').textContent).toBe('/clubs/home/cashier');
  });

  it('a failed read in the lobby is asked again, not taken as no seat', async () => {
    await seatA();
    vi.useFakeTimers();
    let before = state.reads.length;
    await act(async () => fireEvent.click(screen.getByText('Go To Lobby')));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(state.reads.length).toBeGreaterThan(before);
    await act(async () => state.reads.at(-1)!.resolve({ data: null, error: { message: 'x' } }));
    before = state.reads.length;
    await answerNextRead(before, [{ table_id: 'A' }, { table_id: 'B' }], 3_100);
    expect(screen.getAllByTestId('tabs')[0].textContent).toBe('A,B');
  });

  it('a seat read that keeps failing is asked for until the server answers', async () => {
    await seatA();
    vi.useFakeTimers();
    await act(async () => fireEvent.click(screen.getByText('Go To Lobby')));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    for (let failure = 1; failure <= 6; failure++) {
      const before = state.reads.length;
      await act(async () => state.reads.at(-1)!.resolve({ data: null, error: { message: 'x' } }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3_000 * failure + 50);
      });
      expect(state.reads.length).toBe(before + 1);
    }
    await act(async () => state.reads.at(-1)!.resolve({ data: [{ table_id: 'B' }], error: null }));
    expect(screen.getByTestId('felt-B')).toBeTruthy();
    const answered = state.reads.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120_000);
    });
    expect(state.reads.length).toBe(answered);
  });

  it('a live seat whose table details failed to load is asked for again', async () => {
    await seatA();
    vi.useFakeTimers();
    await act(async () => fireEvent.click(screen.getByText('Go To Lobby')));
    state.metadataResults.push({ data: null, error: { message: 'x' } });
    await answerNextRead(state.reads.length, [{ table_id: 'A' }, { table_id: 'B' }], 200);
    expect(screen.queryByTestId('felt-B')).toBeNull();
    await answerNextRead(state.reads.length, [{ table_id: 'A' }, { table_id: 'B' }], 3_100);
    expect(screen.getByTestId('felt-B')).toBeTruthy();
  });

  it('a page the browser restores from its cache asks for live seats', async () => {
    await seatA();
    vi.useFakeTimers();
    const before = state.reads.length;
    await act(async () => {
      window.dispatchEvent(new Event('pageshow'));
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(state.reads.length).toBe(before + 1);
  });

  describe('one game with three pages open still has room for a game', () => {
    async function oneGameThreePages() {
      await seatA();
      for (const path of ['/hub/social-media', '/hub/training', '/hub/trivia'])
        await act(async () => masterBus.emit('OPEN_HUB_TAB', { path, requestedBy: 'account-a' }));
      expect(screen.getAllByTestId('tabs')[0].textContent!.split(',')).toHaveLength(4);
    }

    it('a tournament seat opens, with no false full-table popup', async () => {
      await oneGameThreePages();
      const blocked = vi.fn();
      state.listeners.set('TABLE_CAP_BLOCKED', new Set([blocked]));
      await act(async () =>
        masterBus.emit('TABLE_SEATED', { tableId: 'B', userId: 'account-a', tournamentId: 't' })
      );
      expect(screen.getByTestId('felt-B')).toBeTruthy();
      expect(blocked).not.toHaveBeenCalled();
      expect(state.toast.warning).not.toHaveBeenCalled();
    });

    it('a waiting-list seat opens instead of being put off', async () => {
      await oneGameThreePages();
      const deferred = vi.fn();
      state.listeners.set('WAITLIST_SEAT_DEFERRED', new Set([deferred]));
      await act(async () =>
        masterBus.emit('OPEN_WAITLIST_SEAT_TAB', {
          tableId: 'B',
          offer: { holdExpiresAt: new Date(Date.now() + 60_000).toISOString() },
        } as never)
      );
      expect(screen.getByTestId('felt-B')).toBeTruthy();
      expect(deferred).not.toHaveBeenCalled();
    });

    it('a table to watch opens', async () => {
      await oneGameThreePages();
      await act(async () => masterBus.emit('OPEN_OBSERVE_TABLE', { tableId: 'B' }));
      expect(screen.getByTestId('felt-B')).toBeTruthy();
      expect(state.toast.warning).not.toHaveBeenCalled();
    });
  });

  it('four games still refuse a fifth seat out loud', async () => {
    await seatA();
    for (const tableId of ['B', 'C', 'D'])
      await act(async () => masterBus.emit('TABLE_SEATED', { tableId, userId: 'account-a' }));
    const blocked = vi.fn();
    state.listeners.set('TABLE_CAP_BLOCKED', new Set([blocked]));
    await act(async () => masterBus.emit('TABLE_SEATED', { tableId: 'E', userId: 'account-a' }));
    expect(screen.queryByTestId('felt-E')).toBeNull();
    expect(blocked).toHaveBeenCalled();
  });

  it('"+" opens the lobby when pages, not games, fill the bar', async () => {
    await seatA();
    for (const path of ['/hub/social-media', '/hub/training', '/hub/trivia'])
      await act(async () => masterBus.emit('OPEN_HUB_TAB', { path, requestedBy: 'account-a' }));
    fireEvent.click(screen.getAllByText('Plus')[0]);
    expect(screen.getAllByTestId('tabs')[0].getAttribute('data-active')).toContain('lobby:');
    expect(state.toast.warning).not.toHaveBeenCalled();
  });

  it('open pages never keep a live seat out of the action bar', async () => {
    await seatA();
    await act(async () => masterBus.emit('OPEN_LOBBY_TAB', {}));
    for (const path of ['/hub/social-media', '/hub/training'])
      await act(async () => masterBus.emit('OPEN_HUB_TAB', { path, requestedBy: 'account-a' }));
    await settle(await reconnect(), ['A', 'B']);
    expect(screen.getByTestId('felt-B')).toBeTruthy();
  });

  it('preserves deliberate lobby and hub pages when the last seat closes', async () => {
    await seatA();
    await act(async () => masterBus.emit('OPEN_LOBBY_TAB', {}));
    await act(async () =>
      masterBus.emit('OPEN_HUB_TAB', { path: '/hub/social', requestedBy: 'account-a' })
    );
    const ids = screen.getAllByTestId('tabs')[0].textContent!;
    expect(ids).toContain('lobby:');
    expect(ids).toContain('hub:');
    await settle(await reconnect(), []);
    const surviving = screen.getAllByTestId('tabs')[0].textContent!;
    expect(surviving).toContain('lobby:');
    expect(surviving).toContain('hub:');
    expect(screen.queryByTestId('felt-A')).toBeNull();
  });

  it('opens a logged-hand review inside an in-app hub tab and warns to close a page when 4 pages are already open', async () => {
    await seatA();
    await act(async () =>
      masterBus.emit('OPEN_HUB_TAB', {
        path: '/hub/personal-assistant/review?hand=saved-1',
        requestedBy: 'account-a',
      })
    );
    const tabsAfterOpen = screen.getAllByTestId('tabs')[0].textContent!.split(',');
    expect(tabsAfterOpen.length).toBe(2);
    expect(tabsAfterOpen.some((id) => id.startsWith('hub:'))).toBe(true);

    // Fill remaining 2 slots so 4 pages are open (1 table + 3 distinct hub pages)
    await act(async () =>
      masterBus.emit('OPEN_HUB_TAB', { path: '/hub/social-media', requestedBy: 'account-a' })
    );
    await act(async () =>
      masterBus.emit('OPEN_HUB_TAB', { path: '/hub/training', requestedBy: 'account-a' })
    );
    expect(screen.getAllByTestId('tabs')[0].textContent!.split(',').length).toBe(4);

    state.toast.warning.mockClear();
    await act(async () =>
      masterBus.emit('OPEN_HUB_TAB', { path: '/hub/trivia', requestedBy: 'account-a' })
    );
    expect(screen.getAllByTestId('tabs')[0].textContent!.split(',').length).toBe(4);
    expect(state.toast.warning).toHaveBeenCalledWith(
      'Too many pages are open (4 max). Close a page first.',
      6000,
      undefined,
      expect.stringMatching(/^cap-hub-\d+$/)
    );
  });

  it('does not run an old deferred focus restore after a newer read begins', async () => {
    await seatA();
    await settle(await reconnect(), ['A', 'B', 'C']);
    await act(async () => screen.getByTestId('tab-B').click());
    const pending = await reconnect();
    sessionStorage.setItem('ca_last_active_table', 'C');
    await act(async () => new Promise((resolve) => setTimeout(resolve, 300)));
    expect(screen.getByTestId('tabs').getAttribute('data-active')).toBe('B');
    await settle(pending, ['A', 'B', 'C']);
  });
  it.each(['account-b', null])(
    'holds reads when auth event %s precedes the user-store render',
    async (nextUser) => {
      const view = await seatA();
      const older = await reconnect();
      const before = state.reads.length;
      await act(async () =>
        masterBus.emit('AUTH_STATE_CHANGED', {
          userId: nextUser,
          isAuthenticated: nextUser !== null,
        })
      );
      expect(state.reads.length).toBe(before);
      await act(async () => {
        masterBus.emit('TABLE_SEATED', { tableId: 'OLD', userId: 'account-a' });
        masterBus.emit('TABLE_LEFT', { tableId: 'A' });
      });
      expect(state.reads.length).toBe(before);
      expect(screen.queryByTestId('felt-OLD')).toBeNull();
      expect(screen.getByTestId('felt-A')).toBeTruthy();
      await settle(older, []);
      expect(screen.getByTestId('felt-A')).toBeTruthy();
      state.user = { id: 'account-b' };
      view.rerender(page());
      await waitFor(() => expect(state.reads.at(-1)?.userId).toBe('account-b'));
      await settle(state.reads.at(-1)!, ['B']);
      expect(screen.getByTestId('felt-B')).toBeTruthy();
      expect(screen.queryByTestId('felt-A')).toBeNull();
    }
  );

  it.each(['auth', 'membership'])(
    'discards metadata that finishes after %s changes',
    async (change) => {
      await seatA();
      const older = await reconnect();
      let finishMetadata!: (value: QueryResult) => void;
      state.metadataResults.push(
        new Promise<QueryResult>((resolve) => {
          finishMetadata = resolve;
        })
      );
      await settle(older, ['B']);
      expect(finishMetadata).toBeTypeOf('function');
      await act(async () => {
        if (change === 'auth')
          masterBus.emit('AUTH_STATE_CHANGED', {
            userId: 'account-a',
            isAuthenticated: true,
          });
        else masterBus.emit('TABLE_SEATED', { tableId: 'A', userId: 'account-a' });
      });
      const current = state.reads.at(-1)!;
      await settle(current, ['A']);
      await act(async () =>
        finishMetadata({
          data: [
            {
              id: 'B',
              name: 'Old Metadata',
              game_type: 'cash',
              tournament_id: null,
            },
          ],
          error: null,
        })
      );
      expect(screen.getByTestId('felt-A')).toBeTruthy();
      expect(screen.queryByTestId('felt-B')).toBeNull();
    }
  );

  it('quietly removes the closed table after a zero-seat result under StrictMode', async () => {
    render(<React.StrictMode>{page()}</React.StrictMode>);
    await waitFor(() => expect(state.reads.length).toBe(2));
    for (const read of [...state.reads]) await settle(read, ['A']);
    state.toast.info.mockClear();
    await settle(await reconnect(), []);
    expect(screen.queryByTestId('felt-A')).toBeNull();
    expect(state.toast.info).not.toHaveBeenCalled();
  });
});

const LIGHTNING_ANCHOR = '33333333-3333-4333-8333-333333333333';
const LIGHTNING_ROOM = '11111111-1111-4111-8111-111111111111';
const LIGHTNING_CLUSTER = '22222222-2222-4222-8222-222222222222';
function lightningMetadata() {
  state.metadataResults.push({
    data: [
      {
        id: LIGHTNING_ANCHOR,
        cluster_id: LIGHTNING_CLUSTER,
        name: 'Lightning NLH',
        small_blind: 1,
        big_blind: 2,
        max_players: 6,
        tournament_id: null,
      },
    ],
    error: null,
  });
}
function lightningAnswer() {
  return {
    data: { pool_session_id: LIGHTNING_ROOM, state: 'active', anchor_table_id: LIGHTNING_ANCHOR },
    error: null,
  };
}
it('cold lobby recovery mounts the private Lightning room and restores the return dock without a public anchor', async () => {
  lightningMetadata();
  state.lightningSession.mockResolvedValue(lightningAnswer());
  render(
    <MemoryRouter initialEntries={['/clubs']}>
      <MultiTablePage />
      <Location />
    </MemoryRouter>
  );
  await waitFor(() => expect(state.reads).toHaveLength(1));
  await settle(state.reads[0], [LIGHTNING_ANCHOR]);
  expect(screen.getByTestId('felt-' + LIGHTNING_ROOM)).toBeTruthy();
  expect(screen.queryByTestId('felt-' + LIGHTNING_ANCHOR)).toBeNull();
  expect(getLightningPoolSession(LIGHTNING_ROOM)?.clusterId).toBe(LIGHTNING_CLUSTER);
  fireEvent.click(screen.getAllByTestId('tab-' + LIGHTNING_ROOM)[0]);
  expect(screen.getByTestId('location').textContent).toBe('/table/' + LIGHTNING_ROOM);
});
it('a delayed Lightning ownership answer cannot register or mount the previous account room', async () => {
  lightningMetadata();
  let resolve!: (value: ReturnType<typeof lightningAnswer>) => void;
  state.lightningSession.mockReturnValue(
    new Promise((yes) => {
      resolve = yes;
    })
  );
  const view = mount();
  await waitFor(() => expect(state.reads).toHaveLength(1));
  await settle(state.reads[0], [LIGHTNING_ANCHOR]);
  state.user = { id: 'account-b' };
  view.rerender(page());
  await waitFor(() => expect(state.reads.at(-1)?.userId).toBe('account-b'));
  await settle(state.reads.at(-1)!, []);
  await act(async () => resolve(lightningAnswer()));
  expect(getLightningPoolSession(LIGHTNING_ROOM)).toBeNull();
  expect(screen.queryByTestId('felt-' + LIGHTNING_ROOM)).toBeNull();
});

it('a failed Lightning ownership read recovers from the original room-opened event without mounting an observer', async () => {
  lightningMetadata();
  state.lightningSession.mockResolvedValueOnce({ data: null, error: { message: 'offline' } });
  render(
    <MemoryRouter initialEntries={['/clubs']}>
      <MultiTablePage />
    </MemoryRouter>
  );
  await waitFor(() => expect(state.reads).toHaveLength(1));
  await settle(state.reads[0], [LIGHTNING_ANCHOR]);
  expect(screen.queryByTestId('felt-' + LIGHTNING_ANCHOR)).toBeNull();
  expect(screen.queryByTestId('felt-' + LIGHTNING_ROOM)).toBeNull();
  lightningMetadata();
  state.lightningSession.mockResolvedValue(lightningAnswer());
  await act(async () =>
    masterBus.emit('LIGHTNING_ROOM_OPENED', { userId: 'account-a', clusterId: LIGHTNING_CLUSTER })
  );
  await waitFor(() => expect(state.reads).toHaveLength(2));
  await settle(state.reads[1], [LIGHTNING_ANCHOR]);
  expect(screen.getByTestId('felt-' + LIGHTNING_ROOM)).toBeTruthy();
});

it('one unreadable Lightning game never hides the other live seats, and is asked for again', async () => {
  vi.useFakeTimers();
  const both = () =>
    state.metadataResults.push({
      data: [
        { id: LIGHTNING_ANCHOR, cluster_id: LIGHTNING_CLUSTER, name: 'L', tournament_id: null },
        { id: 'A', cluster_id: null, name: 'Table A', tournament_id: null },
      ],
      error: null,
    });
  both();
  state.lightningSession.mockResolvedValueOnce({ data: null, error: { message: 'offline' } });
  render(
    <MemoryRouter initialEntries={['/clubs']}>
      <MultiTablePage />
    </MemoryRouter>
  );
  await act(async () => vi.advanceTimersByTimeAsync(200));
  await settle(state.reads.at(-1)!, [LIGHTNING_ANCHOR, 'A']);
  expect(screen.getByTestId('felt-A')).toBeTruthy();
  expect(screen.queryByTestId('felt-' + LIGHTNING_ANCHOR)).toBeNull();
  both();
  state.lightningSession.mockResolvedValue(lightningAnswer());
  const before = state.reads.length;
  await act(async () => vi.advanceTimersByTimeAsync(3_100));
  expect(state.reads.length).toBe(before + 1);
  await settle(state.reads.at(-1)!, [LIGHTNING_ANCHOR, 'A']);
  expect(screen.getByTestId('felt-' + LIGHTNING_ROOM)).toBeTruthy();
});

it('an open Lightning room is not closed because its game could not be read', async () => {
  lightningMetadata();
  state.lightningSession.mockResolvedValue(lightningAnswer());
  mount();
  await waitFor(() => expect(state.reads).toHaveLength(1));
  await settle(state.reads[0], [LIGHTNING_ANCHOR]);
  expect(screen.getByTestId('felt-' + LIGHTNING_ROOM)).toBeTruthy();
  lightningMetadata();
  state.lightningSession.mockResolvedValue({ data: null, error: { message: 'offline' } });
  await settle(await reconnect(), [LIGHTNING_ANCHOR]);
  expect(screen.getByTestId('felt-' + LIGHTNING_ROOM)).toBeTruthy();
});

it('a Lightning game really left does not come back as its room or its anchor table', async () => {
  lightningMetadata();
  state.lightningSession.mockResolvedValue(lightningAnswer());
  mount();
  await waitFor(() => expect(state.reads).toHaveLength(1));
  await settle(state.reads[0], [LIGHTNING_ANCHOR]);
  await act(async () => {
    masterBus.emit('TABLE_LEFT', { tableId: LIGHTNING_ROOM, seat: 3 });
    masterBus.emit('TABLE_MENU_ACTION', { tableId: LIGHTNING_ROOM, action: 'CLOSE_TABLE_TAB' });
  });
  lightningMetadata();
  for (const read of state.reads.filter((r) => !r.settled)) await settle(read, [LIGHTNING_ANCHOR]);
  expect(screen.queryByTestId('felt-' + LIGHTNING_ROOM)).toBeNull();
  expect(screen.queryByTestId('felt-' + LIGHTNING_ANCHOR)).toBeNull();
  // Going back in is the player's choice and wins at once.
  lightningMetadata();
  await act(async () =>
    masterBus.emit('LIGHTNING_ROOM_OPENED', { userId: 'account-a', clusterId: LIGHTNING_CLUSTER })
  );
  for (const read of state.reads.filter((r) => !r.settled)) await settle(read, [LIGHTNING_ANCHOR]);
  expect(screen.getByTestId('felt-' + LIGHTNING_ROOM)).toBeTruthy();
});

it('an existing seated table conversion offers its own View Game path instead of switching the tab', async () => {
  render(
    <MemoryRouter initialEntries={['/table/' + LIGHTNING_ANCHOR]}>
      <MultiTablePage />
    </MemoryRouter>
  );
  await waitFor(() => expect(state.reads).toHaveLength(1));
  await settle(state.reads[0], [LIGHTNING_ANCHOR]);
  await act(async () =>
    masterBus.emit('TABLE_SEATED', { tableId: LIGHTNING_ANCHOR, userId: 'account-a' })
  );
  for (const read of state.reads.filter((read) => !read.settled))
    await settle(read, [LIGHTNING_ANCHOR]);
  lightningMetadata();
  state.lightningSession.mockResolvedValue(lightningAnswer());
  await act(async () =>
    masterBus.emit('LIGHTNING_ROOM_OPENED', { userId: 'account-a', clusterId: LIGHTNING_CLUSTER })
  );
  await settle(state.reads.at(-1)!, [LIGHTNING_ANCHOR]);
  expect(screen.getByTestId('felt-' + LIGHTNING_ANCHOR)).toBeTruthy();
  expect(screen.queryByTestId('felt-' + LIGHTNING_ROOM)).toBeNull();
  expect(state.lightningSession).not.toHaveBeenCalled();
});

it('marks a tournament tab unavailable when its one metadata lookup never answers', async () => {
  await seatA();
  state.tabRead.mockImplementation(() => new Promise(() => {}));
  vi.useFakeTimers();
  await act(async () => {
    state.reports.get('A')!({ isTournament: true, gameCode: 'MTT' });
  });
  expect(state.tabRead).toHaveBeenCalledTimes(1);
  expect(screen.getByTestId('tab-A').getAttribute('data-name')).toBe('unknown');
  await act(async () => {
    await vi.advanceTimersByTimeAsync(12000);
  });
  expect(screen.getByTestId('tab-A').getAttribute('data-name')).toBe('');
  expect(state.tabRead).toHaveBeenCalledTimes(1);
});

it('does not apply a late tournament result after its metadata deadline', async () => {
  await seatA();
  let answer!: (value: QueryResult) => void;
  state.tabRead.mockResolvedValue({ data: [{ id: 'A', tournament_id: 'event' }], error: null });
  state.tournamentRead.mockImplementation(
    () =>
      new Promise((done) => {
        answer = done;
      })
  );
  vi.useFakeTimers();
  await act(async () => {
    state.reports.get('A')!({ isTournament: true, gameCode: 'MTT' });
  });
  expect(state.tournamentRead).toHaveBeenCalledTimes(1);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(12000);
  });
  expect(screen.getByTestId('tab-A').getAttribute('data-name')).toBe('');
  await act(async () => {
    answer({
      data: [{ id: 'event', name: 'Late Name', buy_in_amount: 25, buy_in_fee: 0 }],
      error: null,
    });
  });
  expect(screen.getByTestId('tab-A').getAttribute('data-name')).toBe('');
  expect(state.tournamentRead).toHaveBeenCalledTimes(1);
});

describe('cash View reuses mounted game tabs', () => {
  it('focuses the existing table at the cap without duplicating or remounting it', async () => {
    await seatA();
    for (const id of ['B', 'C', 'D']) {
      fireEvent.click(screen.getByText(`View Cash ${id}`));
      await waitFor(() => expect(screen.getByTestId('tabs').getAttribute('data-active')).toBe(id));
    }
    fireEvent.click(screen.getByText('View Cash A'));
    await waitFor(() => expect(screen.getByTestId('tabs').getAttribute('data-active')).toBe('A'));
    expect(screen.getByTestId('tabs').textContent?.split(',')).toEqual(['A', 'B', 'C', 'D']);
    expect(state.reportAtUnmount.has('A')).toBe(false);
    expect(state.toast.warning).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('View Cash A'));
    expect(screen.getByTestId('tabs').getAttribute('data-active')).toBe('A');
    expect(screen.getByTestId('tabs').textContent?.split(',')).toHaveLength(4);
  });

  it('returns from a persistent lobby borrowing the same cash-table URL', async () => {
    await seatA();
    await act(async () => masterBus.emit('OPEN_LOBBY_TAB', {}));
    expect(screen.getByTestId('tabs').getAttribute('data-active')).not.toBe('A');
    expect(screen.getByTestId('location').textContent).toBe('/table/A');
    fireEvent.click(screen.getByText('View Cash A'));
    await waitFor(() => expect(screen.getByTestId('tabs').getAttribute('data-active')).toBe('A'));
    expect(
      screen
        .getByTestId('tabs')
        .textContent?.split(',')
        .filter((id) => id === 'A')
    ).toHaveLength(1);
    expect(state.reportAtUnmount.has('A')).toBe(false);
  });
});

describe('live table swipes', () => {
  const finger = (clientX: number, clientY = 100) => ({ identifier: 7, clientX, clientY });
  async function openSeats() {
    await seatA();
    await settle(await reconnect(), ['A', 'B']);
    return ['A', 'B'].map((id) => screen.getByTestId('felt-' + id));
  }
  it('commits both directions from release even without a rendered move, preserving both sessions', async () => {
    const [a, b] = await openSeats();
    for (const [from, to, dx, id] of [
      [a, b, -110, 'B'],
      [b, a, 110, 'A'],
      [a, b, 110, 'B'],
      [b, a, -110, 'A'],
    ] as const) {
      fireEvent.touchStart(from, { touches: [finger(180)] });
      fireEvent.touchEnd(from, { touches: [], changedTouches: [finger(180 + dx)] });
      expect(screen.getByTestId('location').textContent).toBe('/table/' + id);
      expect(screen.getByTestId('tabs').getAttribute('data-active')).toBe(id);
      expect(to.closest('.multi-table-page__table-slot--active')).toBeTruthy();
      expect(screen.getByTestId('felt-A')).toBe(a);
      expect(screen.getByTestId('felt-B')).toBe(b);
      expect(state.reportAtUnmount.size).toBe(0);
    }
  });
  it('discards cancelled, reversed, vertical and multi-finger drags without leaking a switch into a tap', async () => {
    const [a] = await openSeats();
    const strip = a.closest<HTMLElement>('.multi-table-page__container')!;
    for (const outcome of ['cancel', 'reverse', 'vertical', 'pinch']) {
      fireEvent.touchStart(a, { touches: [finger(180)] });
      fireEvent.touchMove(a, { touches: [finger(60)] });
      if (outcome === 'cancel') fireEvent.touchCancel(a);
      else {
        if (outcome === 'pinch')
          fireEvent.touchStart(a, { touches: [finger(60), { ...finger(240), identifier: 8 }] });
        fireEvent.touchEnd(a, {
          touches: [],
          changedTouches: [
            outcome === 'reverse'
              ? finger(180)
              : outcome === 'vertical'
                ? finger(60, 300)
                : finger(60),
          ],
        });
      }
      expect(strip.style.transform).toBe('none');
      fireEvent.touchStart(a, { touches: [finger(100)] });
      fireEvent.touchEnd(a, { touches: [], changedTouches: [finger(100)] });
      expect(screen.getByTestId('location').textContent).toBe('/table/A');
    }
  });
  it('retains strip geometry at the fourth seat and ignores an interrupted switch', async () => {
    await openSeats();
    await settle(await reconnect(), ['A', 'B', 'C', 'D']);
    fireEvent.click(screen.getByTestId('tab-D'));
    const d = screen.getByTestId('felt-D');
    const slot = (id: string) =>
      screen.getByTestId('felt-' + id).closest<HTMLElement>('.multi-table-page__table-slot')!;
    fireEvent.touchStart(d, { touches: [finger(150)] });
    fireEvent.touchMove(d, { touches: [finger(50)] });
    expect(slot('B').style.display).not.toBe('none');
    expect(slot('B').style.visibility).toBe('hidden');
    expect(slot('A').style.transform).toBe('translateX(400%)');
    fireEvent.touchEnd(d, { touches: [], changedTouches: [finger(50)] });
    expect(screen.getByTestId('location').textContent).toBe('/table/A');
    const a = screen.getByTestId('felt-A');
    fireEvent.touchStart(a, { touches: [finger(150)] });
    fireEvent.touchMove(a, { touches: [finger(50)] });
    fireEvent.click(screen.getByTestId('tab-C'));
    fireEvent.touchEnd(a, { touches: [], changedTouches: [finger(50)] });
    expect(screen.getByTestId('location').textContent).toBe('/table/C');
    expect(state.reportAtUnmount.size).toBe(0);
  });
});
