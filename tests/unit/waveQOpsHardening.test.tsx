/**
 * Wave Q Ops & Polish Hardening Regression Suite:
 * - P2 Item 7: AgentDashboardPage pending cashouts ascending + limit(201) + visible truncation notice
 * - P2 Item 8: UnionDashboardPage runExclusive double-click lock on Announce + bbj_pool stale reload banner
 * - P3 Item 12: TableOperationsPanel per-table busy lock, NotificationDropdown INSERT ref sync,
 *               UnionTreasuryDetailModal load sequence guard
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { unionWalletIntentRpc } from '../helpers/unionWalletIntentRpc';

const IDS = vi.hoisted(() => ({
  USER: '10000000-0000-4000-8000-000000000001',
  UNION: '20000000-0000-4000-8000-000000000001',
  CLUB_A: '30000000-0000-4000-8000-00000000000a',
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface RecordedQuery {
  table: string;
  selectCols: string;
  eqs: Record<string, unknown>;
  orderCol?: string;
  orderAsc?: boolean;
  limit?: number;
  single: boolean;
}

const state = vi.hoisted(() => ({
  authUser: { id: '10000000-0000-4000-8000-000000000001' } as { id: string } | null,
  queries: [] as RecordedQuery[],
  fromHandler: null as null | ((q: RecordedQuery) => Promise<unknown> | unknown),
  rpcHandler: null as
    | null
    | ((name: string, args?: Record<string, unknown>) => Promise<unknown> | unknown),
  announceMock: vi.fn(),
  fundBbjPoolMock: vi.fn(),
  rakeDetailMock: vi.fn(),
  pauseTableMock: vi.fn(),
  getClubTablesMock: vi.fn(),
  channelCallbacks: new Map<string, (payload: any) => void>(),
  busSubscribers: new Map<string, Array<(event: any) => void>>(),
}));

vi.mock('../../src/hooks/useAuthUser', () => ({
  useAuthUser: () => ({ user: state.authUser, isHydrating: false }),
}));

vi.mock('../../src/hooks/useSpinsWallet', () => ({
  useSpinsWallet: () => ({
    state: null,
    loading: false,
    active: false,
    balance: 0,
    reload: vi.fn(),
  }),
}));

vi.mock('../../src/hooks/useVisibilityRefresh', () => ({
  useVisibilityRefresh: () => ({ markFresh: () => undefined, isRefreshing: false }),
}));

vi.mock('../../src/hooks/useMasterBusChannel', () => ({
  useMasterBusChannel: (opts: { channelName: string | null; onPayload: (p: any) => void }) => {
    if (opts.channelName) {
      state.channelCallbacks.set(opts.channelName, opts.onPayload);
    }
  },
}));

vi.mock('../../src/hooks/useMasterBusSubscription', () => ({
  useMasterBusSubscription: (event: string, handler: (payload: any) => void) => {
    const list = state.busSubscribers.get(event) || [];
    list.push(handler);
    state.busSubscribers.set(event, list);
  },
  useMasterBusSubscriptions: () => undefined,
}));

vi.mock('../../src/hooks/useProfilePresence', () => ({
  useProfilePresence: () => new Map(),
}));

vi.mock('../../src/hooks/useNoteMarkerLookup', () => ({
  useNoteMarkerLookup: () => () => null,
  useNoteMarkerOpener: () => () => undefined,
}));

vi.mock('../../src/hooks/useAdaptivePolling', () => ({
  useAdaptivePolling: () => ({ refresh: vi.fn() }),
}));

vi.mock('../../src/lib/ownProfile', async (importActual) => ({
  ...(await importActual<typeof import('../../src/lib/ownProfile')>()),
  readPresence: async () => new Map(),
}));

vi.mock('../../src/core/MasterBus', () => {
  const channel: Record<string, any> = {};
  channel.on = () => channel;
  channel.subscribe = () => channel;
  const base: Record<string, unknown> = {
    subscribe: vi.fn(() => vi.fn()),
    subscribeDebounced: vi.fn(() => vi.fn()),
    getOrCreateChannel: vi.fn(() => channel),
    removeRegisteredChannel: vi.fn(),
    registerChannelFactory: vi.fn(),
    removeChannelFactory: vi.fn(),
    emit: vi.fn(),
  };
  return {
    masterBus: new Proxy(base, {
      get: (target, key: string) => (key in target ? target[key] : () => () => undefined),
    }),
  };
});

vi.mock('../../src/components/common/Toast', () => {
  const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
  return { useToast: () => toast };
});

vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn(), reportWarning: vi.fn() }));
vi.mock('../../src/utils/retryFetch', () => ({ retryFetch: (fn: () => unknown) => fn() }));
vi.mock('../../src/utils/clubIdResolver', async (importActual) => ({
  ...(await importActual<typeof import('../../src/utils/clubIdResolver')>()),
  resolveClubUUID: async (id: string) => id,
  resolveClubIdFilter: (id: string) => ({ column: 'id', value: id }),
}));
vi.mock('../../src/utils/resolvePageClubId', () => ({
  resolvePageClubId: async () => IDS.CLUB_A,
  pickPreferredClubId: () => IDS.CLUB_A,
}));
vi.mock('../../src/utils/unionScope', () => ({
  clubGamesOrFilter: async (clubId: string) => `club_id.eq.${clubId}`,
}));

vi.mock('../../src/components/rewards/RewardsSurfaceHeader', () => ({
  default: ({ title }: { title: string }) => <h1>{title}</h1>,
}));
vi.mock('../../src/components/union/UnionWalletModal', () => ({ default: () => null }));
vi.mock('../../src/components/club/SpinActivationPanel', () => ({ default: () => null }));
vi.mock('../../src/components/common/TransactionLedgerView', () => ({ default: () => null }));
vi.mock('../../src/components/union/UnionOpsPanel', () => ({ default: () => null }));
vi.mock('../../src/components/union/UnionClubGovernance', () => ({ default: () => null }));
vi.mock('../../src/components/wallet/ChipMintModal', () => ({ default: () => null }));

vi.mock('../../src/services/CreditRequestService', () => ({
  creditRequestService: {
    getMyRequests: async () => [],
    getPendingForClub: async () => [],
    getRequestsForApprover: async () => [],
    submitRequest: vi.fn(),
  },
}));
vi.mock('../../src/services/CashoutService', () => ({
  cashoutService: {},
  newOpId: vi.fn(),
  captureCashoutAccountGuard: () => () => true,
}));
vi.mock('../../src/services/WalletService', () => ({ WalletService: {} }));

vi.mock('../../src/services/TableService', () => ({
  tableService: {
    getClubTables: (...args: unknown[]) => (state.getClubTablesMock as any)(...args),
    getTableStats: vi.fn(async () => ({ totalRake: 0, totalHands: 0 })),
    getSeatedPlayers: vi.fn(async () => []),
    pauseTable: (...args: unknown[]) => (state.pauseTableMock as any)(...args),
    resumeTable: vi.fn(async () => true),
    kickPlayer: vi.fn(async () => ({ deferred: false })),
    closeTable: vi.fn(async () => true),
  },
}));

vi.mock('../../src/services/UnionApiService', () => {
  const api = {
    sendToClub: vi.fn().mockResolvedValue({ success: true }),
    fundSpinReserve: vi.fn().mockResolvedValue({ success: true }),
    fundBbjPool: (...args: unknown[]) => state.fundBbjPoolMock(...args),
    announce: (...args: unknown[]) => state.announceMock(...args),
    rakeDetail: (...args: unknown[]) => state.rakeDetailMock(...args),
    bbjDetail: vi.fn().mockResolvedValue({}),
  };
  return { unionApi: api, default: api };
});

vi.mock('../../src/lib/supabase', () => {
  const from = (table: string) => {
    const rec: RecordedQuery = { table, selectCols: '', eqs: {}, single: false };
    const builder: Record<string, any> = {};
    builder.select = (cols: string) => {
      rec.selectCols = cols;
      return builder;
    };
    builder.eq = (col: string, val: unknown) => {
      rec.eqs[col] = val;
      return builder;
    };
    builder.order = (col: string, opts?: { ascending?: boolean }) => {
      // The column a list is sorted by is the first; a later one breaks ties.
      rec.orderCol ??= col;
      rec.orderAsc ??= opts?.ascending;
      return builder;
    };
    builder.limit = (n: number) => {
      rec.limit = n;
      return builder;
    };
    for (const method of ['in', 'or', 'gte', 'lte', 'neq', 'not', 'is', 'range']) {
      builder[method] = () => builder;
    }
    const settle = (single: boolean) => {
      rec.single = single;
      state.queries.push(rec);
      const ans = state.fromHandler
        ? state.fromHandler(rec)
        : { data: single ? null : [], error: null, count: 0 };
      return Promise.resolve(ans);
    };
    builder.maybeSingle = () => settle(true);
    builder.single = () => settle(true);
    builder.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
      settle(false).then(resolve, reject);
    return builder;
  };
  const rpc = (name: string, args?: Record<string, unknown>) =>
    Promise.resolve(state.rpcHandler ? state.rpcHandler(name, args) : { data: [], error: null });
  return {
    supabase: {
      from,
      rpc,
      channel: () => ({ on: () => ({ subscribe: () => undefined }), subscribe: () => undefined }),
      removeChannel: () => undefined,
      auth: {
        getSession: async () => ({ data: { session: null }, error: null }),
        onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => undefined } } }),
      },
    },
  };
});

import AgentDashboardPage from '../../src/pages/AgentDashboardPage';
import UnionDashboardPage from '../../src/pages/UnionDashboardPage';
import TableOperationsPanel from '../../src/components/club/TableOperationsPanel';
import NotificationDropdown from '../../src/components/navigation/NotificationDropdown';
import UnionTreasuryDetailModal from '../../src/components/union/UnionTreasuryDetailModal';

const WAIT = { timeout: 5000 };

function wireUnionMocks(opts?: { failBbjOnCall?: number }) {
  let bbjCalls = 0;
  const durableIntents = unionWalletIntentRpc();
  state.rpcHandler = (name, args) => {
    if (
      name === 'fn_union_wallet_reserve_intent' ||
      name === 'fn_union_wallet_acknowledge_intent'
    ) {
      return durableIntents.call(name, args ?? {}, () => ({ data: null, error: null }));
    }
    if (name === 'fn_is_union_operator') return { data: true, error: null };
    return { data: [], error: null };
  };
  state.fromHandler = (q) => {
    switch (q.table) {
      case 'unions':
        return {
          data: {
            id: IDS.UNION,
            name: 'Midway Union',
            owner_id: IDS.USER,
            club_count: 1,
            member_count: 10,
            total_rake: 0,
            settings: {},
          },
          error: null,
        };
      case 'union_admins':
        return { data: q.single ? null : [], error: null };
      case 'union_clubs':
        return {
          data: [
            {
              id: 'uc-1',
              club_id: IDS.CLUB_A,
              club_commission_rate: 0.9,
              clubs: { id: IDS.CLUB_A, name: 'Alpha Club', chip_treasury: 1000, member_count: 10 },
            },
          ],
          error: null,
        };
      case 'clubs':
        return {
          data: [
            {
              id: IDS.CLUB_A,
              club_id: 101,
              name: 'Alpha Club',
              member_count: 10,
              chip_treasury: 1000,
              owner_id: IDS.USER,
            },
          ],
          error: null,
        };
      case 'union_wallets':
        return {
          data: {
            id: 'uw-1',
            union_id: IDS.UNION,
            chip_balance: 5000,
            rake_wallet: 1000,
            bbj_wallet: 500,
            promo_wallet: 200,
            insurance_wallet: 0,
            spin_reserve_wallet: 100,
            total_rake_collected: 1000,
            total_settlements: 0,
            created_at: '2026-01-01T00:00:00Z',
          },
          error: null,
        };
      case 'bbj_pools':
        bbjCalls += 1;
        if (opts?.failBbjOnCall && bbjCalls >= opts.failBbjOnCall) {
          return { data: null, error: { message: 'bbj_pools read failed', code: '57014' } };
        }
        return {
          data: {
            id: 'bbj-1',
            main_balance: 2000,
            backup_balance: 800,
            promo_balance: 100,
            total_contributed: 3000,
            total_paid_out: 100,
            hit_count: 1,
            last_hit_at: null,
            last_hit_amount: null,
            mini_enabled: true,
            mini_reserve_floor: 500,
          },
          error: null,
        };
      default:
        return { data: q.single ? null : [], error: null };
    }
  };
}

describe('Wave Q Ops & P3 Hardening', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    localStorage.clear();
    state.authUser = { id: IDS.USER };
    state.queries = [];
    state.fromHandler = null;
    state.rpcHandler = null;
    state.channelCallbacks.clear();
    state.busSubscribers.clear();
    state.announceMock.mockResolvedValue({ success: true });
    state.fundBbjPoolMock.mockResolvedValue({ success: true });
  });

  afterEach(cleanup);

  it('P2-7: AgentDashboardPage fetches pending cashouts oldest-first with limit(201), renders oldest 200, and displays truncation notice', async () => {
    const rows201 = Array.from({ length: 201 }, (_, i) => ({
      id: `cashout-${String(i + 1).padStart(3, '0')}`,
      player_id: `player-${String(i + 1).padStart(3, '0')}`,
      club_id: IDS.CLUB_A,
      amount: 100,
      status: 'pending',
      player_note: `OldestNote#${i + 1}`,
      created_at: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(),
      updated_at: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(),
    }));

    state.fromHandler = (q) => {
      if (q.table === 'club_members' && q.single) {
        return {
          data: {
            id: 'm1',
            user_id: IDS.USER,
            club_id: IDS.CLUB_A,
            role: 'owner',
            chip_balance: 1000,
          },
          error: null,
        };
      }
      if (q.table === 'cashout_requests') {
        return { data: rows201, error: null };
      }
      return { data: q.single ? null : [], error: null };
    };

    render(
      <MemoryRouter initialEntries={[`/agent-dashboard?club=${IDS.CLUB_A}`]}>
        <AgentDashboardPage />
      </MemoryRouter>
    );

    const cashoutsTabBtn = await screen.findByRole('button', { name: /Cashouts/i }, WAIT);
    fireEvent.click(cashoutsTabBtn);

    const notice = await screen.findByTestId('cashouts-truncation-notice', {}, WAIT);
    expect(notice.textContent).toMatch(/Oldest 200 Pending Cashout Requests/i);

    // Verify query used ascending: true and limit(201)
    const cashoutQuery = state.queries.find((q) => q.table === 'cashout_requests');
    expect(cashoutQuery?.orderCol).toBe('created_at');
    expect(cashoutQuery?.orderAsc).toBe(true);
    expect(cashoutQuery?.limit).toBe(201);

    // Oldest (#1) and 200th (#200) are rendered; 201st (#201) is sliced off
    expect(screen.getByText(/OldestNote#1\b/)).toBeTruthy();
    expect(screen.getByText(/OldestNote#200\b/)).toBeTruthy();
    expect(screen.queryByText(/OldestNote#201\b/)).toBeNull();
  });

  it('P2-8a: UnionDashboardPage prevents duplicate announce on synchronous double-click via runExclusive', async () => {
    wireUnionMocks();
    const annGate = deferred<{ success: boolean }>();
    state.announceMock.mockImplementation(() => annGate.promise);

    render(
      <MemoryRouter initialEntries={[`/unions/${IDS.UNION}/operations?tab=overview`]}>
        <Routes>
          <Route path="/unions/:unionId/operations" element={<UnionDashboardPage />} />
        </Routes>
      </MemoryRouter>
    );

    const textarea = await screen.findByPlaceholderText(/Announcement To All Clubs/i, {}, WAIT);
    fireEvent.change(textarea, { target: { value: 'Table maintenance at 4am' } });

    const sendBtn = screen.getByRole('button', { name: 'Send' });
    fireEvent.click(sendBtn);
    fireEvent.click(sendBtn);

    expect(state.announceMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      annGate.resolve({ success: true });
    });
    await waitFor(() => expect(state.announceMock).toHaveBeenCalledTimes(1), WAIT);
  });

  it('P2-8b: UnionDashboardPage shows visible "Could Not Refresh" stale banner when bbj_pool reload fails after funding', async () => {
    wireUnionMocks({ failBbjOnCall: 2 });

    render(
      <MemoryRouter initialEntries={[`/unions/${IDS.UNION}/operations?tab=wallet`]}>
        <Routes>
          <Route path="/unions/:unionId/operations" element={<UnionDashboardPage />} />
        </Routes>
      </MemoryRouter>
    );

    const fundCopy = await screen.findByText(
      /Move Chips From The Union Bank Into The Shared Bad Beat Jackpot/i,
      {},
      WAIT
    );
    const fundCard = fundCopy.closest('.admin-card') as HTMLElement;
    const amountInput = fundCard.querySelector('input[type="number"]') as HTMLInputElement;
    const fundBtn = fundCard.querySelector('button') as HTMLButtonElement;

    fireEvent.change(amountInput, { target: { value: '100' } });
    fireEvent.click(fundBtn);

    const banner = await screen.findByTestId('union-section-stale-banner', {}, WAIT);
    expect(banner.textContent).toMatch(/Could Not Refresh/i);
    expect(banner.textContent).toMatch(/BBJ Pool/i);
  });

  it('P3: TableOperationsPanel uses per-table busy lock so Table B can pause while Table A is in flight', async () => {
    const gateA = deferred<boolean>();
    const gateB = deferred<boolean>();
    state.getClubTablesMock.mockResolvedValue([
      {
        id: 'tbl-a',
        name: 'Table A',
        game_variant: 'nlh',
        stakes: '1/2',
        current_players: 2,
        max_players: 6,
        status: 'running',
        created_at: '2026-01-01T00:00:00Z',
      },
      {
        id: 'tbl-b',
        name: 'Table B',
        game_variant: 'nlh',
        stakes: '2/5',
        current_players: 3,
        max_players: 6,
        status: 'running',
        created_at: '2026-01-01T00:00:00Z',
      },
    ]);
    state.pauseTableMock.mockImplementation((id: string) =>
      id === 'tbl-a' ? gateA.promise : gateB.promise
    );

    render(<TableOperationsPanel clubId={IDS.CLUB_A} />);
    const tableA = await screen.findByText('Table A', {}, WAIT);

    // Expand Table A and click Pause twice synchronously -> only 1 call for tbl-a
    fireEvent.click(tableA);
    const pauseBtnA = await screen.findByRole('button', { name: /Pause/i }, WAIT);
    fireEvent.click(pauseBtnA);
    fireEvent.click(pauseBtnA);

    // Expand Table B while Table A's pause is still in flight -> tbl-b is NOT blocked!
    fireEvent.click(screen.getByText('Table B'));
    const pauseBtnB = await screen.findByRole('button', { name: /Pause/i }, WAIT);
    fireEvent.click(pauseBtnB);

    expect(state.pauseTableMock).toHaveBeenCalledTimes(2);
    expect(state.pauseTableMock).toHaveBeenNthCalledWith(1, 'tbl-a');
    expect(state.pauseTableMock).toHaveBeenNthCalledWith(2, 'tbl-b');

    await act(async () => {
      gateA.resolve(true);
      gateB.resolve(true);
    });
  });

  it('P3: NotificationDropdown updates notificationsRef on realtime INSERT so immediate dismiss removes it', async () => {
    state.fromHandler = () => ({ data: [], error: null });

    const { container } = render(
      <MemoryRouter>
        <NotificationDropdown />
      </MemoryRouter>
    );

    await waitFor(() => expect(container.querySelector('button')).toBeTruthy(), WAIT);
    const bellBtn = container.querySelector('button') as HTMLButtonElement;
    const onInsert = state.channelCallbacks.get(`notifications:${IDS.USER}`);
    expect(onInsert).toBeTruthy();

    await act(async () => {
      onInsert!({
        new: {
          id: 'notif-rt-1',
          type: 'club',
          title: 'Realtime Alert',
          message: 'New hand settled',
          data: {},
          read: false,
          is_read: false,
          created_at: new Date().toISOString(),
        },
      });
    });

    // Open bell to verify inserted item is visible
    fireEvent.click(bellBtn);
    expect(await screen.findByText('Realtime Alert', {}, WAIT)).toBeTruthy();

    // Immediately fire NOTIFICATION_DISMISSED via bus -> uses notificationsRef.current!
    const dismissHandlers = state.busSubscribers.get('NOTIFICATION_DISMISSED') || [];
    expect(dismissHandlers.length).toBeGreaterThan(0);
    await act(async () => {
      for (const h of dismissHandlers) h({ notificationId: 'notif-rt-1' });
    });

    await waitFor(() => expect(screen.queryByText('Realtime Alert')).toBeNull(), WAIT);
  });

  it('P3: UnionTreasuryDetailModal ignores stale slow response after reopen via sequence guard', async () => {
    const slowFirst = deferred<Record<string, unknown>>();
    const fastSecond = deferred<Record<string, unknown>>();
    let call = 0;
    state.rakeDetailMock.mockImplementation(() => {
      call += 1;
      return call === 1 ? slowFirst.promise : fastSecond.promise;
    });

    const { rerender } = render(
      <UnionTreasuryDetailModal isOpen={true} onClose={vi.fn()} unionId={IDS.UNION} mode="rake" />
    );

    // Close and reopen -> starts 2nd load with newer sequence
    rerender(
      <UnionTreasuryDetailModal isOpen={false} onClose={vi.fn()} unionId={IDS.UNION} mode="rake" />
    );
    rerender(
      <UnionTreasuryDetailModal isOpen={true} onClose={vi.fn()} unionId={IDS.UNION} mode="rake" />
    );

    await act(async () => {
      fastSecond.resolve({
        balance: 9999,
        updatedAt: '2026-12-12T00:00:00Z',
        windowDays: 30,
        ledger: { credits: 9999, debits: 0, net: 9999, drift: 0 },
        byClub: [],
        byDay: [],
        transactions: [
          {
            id: 'tx-fresh',
            direction: 'credit',
            amount: 9999,
            tx_type: 'rake',
            notes: 'Fresh Treasury Row',
            created_at: '2026-12-12T00:00:00Z',
          },
        ],
      });
    });
    expect(await screen.findByText('Fresh Treasury Row', {}, WAIT)).toBeTruthy();

    // Stale 1st response arrives late -> MUST be ignored!
    await act(async () => {
      slowFirst.resolve({
        balance: 1111,
        updatedAt: '2026-12-01T00:00:00Z',
        windowDays: 30,
        ledger: { credits: 1111, debits: 0, net: 1111, drift: 0 },
        byClub: [],
        byDay: [],
        transactions: [
          {
            id: 'tx-stale',
            direction: 'credit',
            amount: 1111,
            tx_type: 'rake',
            notes: 'Stale Treasury Row',
            created_at: '2026-12-01T00:00:00Z',
          },
        ],
      });
    });

    expect(screen.getByText('Fresh Treasury Row')).toBeTruthy();
    expect(screen.queryByText('Stale Treasury Row')).toBeNull();
  });
});
