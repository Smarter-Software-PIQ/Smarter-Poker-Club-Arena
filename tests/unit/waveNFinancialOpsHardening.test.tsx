/**
 * Wave N Non-Control Client PR 1 Regression Suite:
 * 1. UnionDashboardPage synchronous busy locks (Deposit + Clawback) & !user?.id guard.
 * 2. ChipTransferModal direct chip_balance select (no redundant .in() on 0 or 250+ members)
 *    & AgentDashboardPage chunked .in() (<=100 IDs/request) for profiles and player_stats.
 * 3. AdminDashboardPage DashboardTab monotonic sequence guard on clubId switch (club-a -> club-b)
 *    + head: true exact counts on 30-day club_members and cashout_requests.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { unionWalletIntentRpc } from '../helpers/unionWalletIntentRpc';

const durableIntents = unionWalletIntentRpc();

const IDS = vi.hoisted(() => ({
  USER: '10000000-0000-4000-8000-000000000001',
  UNION: '20000000-0000-4000-8000-000000000001',
  CLUB_A: '30000000-0000-4000-8000-00000000000a',
  CLUB_B: '30000000-0000-4000-8000-00000000000b',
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
  selectOpts: Record<string, unknown> | undefined;
  eqs: Record<string, unknown>;
  ins: Array<{ column: string; values: unknown[] }>;
  limit: number | undefined;
  single: boolean;
}

const state = vi.hoisted(() => ({
  authUser: { id: '10000000-0000-4000-8000-000000000001' } as { id: string } | null,
  queries: [] as RecordedQuery[],
  rpcCalls: [] as Array<{ name: string; args: Record<string, unknown> | undefined }>,
  fromHandler: null as null | ((q: RecordedQuery) => Promise<unknown> | unknown),
  rpcHandler: null as
    | null
    | ((name: string, args?: Record<string, unknown>) => Promise<unknown> | unknown),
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
  useMasterBusChannel: () => undefined,
}));

vi.mock('../../src/hooks/useMasterBusSubscription', () => ({
  useMasterBusSubscriptions: () => undefined,
  useMasterBusSubscription: () => undefined,
}));

vi.mock('../../src/hooks/useProfilePresence', () => ({
  useProfilePresence: () => new Map(),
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

vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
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
vi.mock('../../src/utils/unionGames', () => ({
  clubGamesOrFilter: async (clubId: string) => `club_id.eq.${clubId}`,
}));

vi.mock('../../src/components/rewards/RewardsSurfaceHeader', () => ({
  default: ({ title }: { title: string }) => <h1>{title}</h1>,
}));
vi.mock('../../src/components/union/UnionWalletModal', () => ({ default: () => null }));
vi.mock('../../src/components/union/UnionTreasuryDetailModal', () => ({ default: () => null }));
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
vi.mock('../../src/services/UnionApiService', () => ({
  unionApi: {
    sendToClub: vi.fn().mockResolvedValue({ success: true }),
    fundSpinReserve: vi.fn().mockResolvedValue({ success: true }),
    fundBbjPool: vi.fn().mockResolvedValue({ success: true }),
  },
  default: {
    sendToClub: vi.fn().mockResolvedValue({ success: true }),
  },
}));

vi.mock('../../src/lib/supabase', () => {
  const from = (table: string) => {
    const rec: RecordedQuery = {
      table,
      selectCols: '',
      selectOpts: undefined,
      eqs: {},
      ins: [],
      limit: undefined,
      single: false,
    };
    const builder: Record<string, any> = {};
    builder.select = (cols: string, opts?: Record<string, unknown>) => {
      rec.selectCols = cols;
      rec.selectOpts = opts;
      return builder;
    };
    builder.eq = (col: string, val: unknown) => {
      rec.eqs[col] = val;
      return builder;
    };
    builder.in = (col: string, vals: unknown[]) => {
      rec.ins.push({ column: col, values: vals });
      return builder;
    };
    builder.limit = (n: number) => {
      rec.limit = n;
      return builder;
    };
    for (const method of ['or', 'order', 'gte', 'lte', 'neq', 'not', 'is', 'range']) {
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
  const rpc = (name: string, args?: Record<string, unknown>) => {
    state.rpcCalls.push({ name, args });
    if (state.rpcHandler) {
      const res = state.rpcHandler(name, args);
      const p: any = Promise.resolve(res);
      p.order = () => p;
      p.range = () => p;
      return p;
    }
    const p: any = Promise.resolve({ data: [], error: null });
    p.order = () => p;
    p.range = () => p;
    return p;
  };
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

import { unionApi } from '../../src/services/UnionApiService';
import UnionDashboardPage from '../../src/pages/UnionDashboardPage';
import ChipTransferModal from '../../src/components/agent/ChipTransferModal';
import AgentDashboardPage from '../../src/pages/AgentDashboardPage';
import { DashboardTab } from '../../src/pages/AdminDashboardPage';

const WAIT = { timeout: 5_000 } as const;

beforeEach(() => {
  durableIntents.clear();
  localStorage.clear();
  sessionStorage.clear();
  state.authUser = { id: IDS.USER };
  state.queries = [];
  state.rpcCalls = [];
  state.fromHandler = null;
  state.rpcHandler = null;
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('1. UnionDashboardPage synchronous busy locks & !user guard', () => {
  function wireUnionOwnerMocks(opts: {
    depositDeferred?: ReturnType<typeof deferred<{ data: unknown; error: null }>>;
    clawbackDeferred?: ReturnType<typeof deferred<{ data: unknown; error: null }>>;
  }) {
    state.fromHandler = (q) => {
      if (q.table === 'unions' && q.single) {
        return {
          data: {
            id: IDS.UNION,
            name: 'Alpha Union',
            owner_id: IDS.USER,
            created_at: '2026-08-01T00:00:00Z',
          },
          error: null,
        };
      }
      if (q.table === 'union_clubs') {
        return {
          data: [
            {
              id: 'uc-1',
              club_id: IDS.CLUB_A,
              club_commission_rate: 0.1,
              clubs: { id: IDS.CLUB_A, name: 'Shark Club', chip_treasury: 50000 },
            },
          ],
          error: null,
        };
      }
      if (q.table === 'clubs' && q.single) {
        return { data: { id: IDS.CLUB_A, name: 'Shark Club' }, error: null };
      }
      if (q.table === 'union_wallets' && q.single) {
        return {
          data: {
            id: 'uw-1',
            union_id: IDS.UNION,
            chip_balance: 10000,
            rake_wallet: 500,
            bbj_wallet: 100,
            promo_wallet: 200,
            insurance_wallet: 0,
            spin_reserve_wallet: 0,
            total_rake_collected: 500,
            total_settlements: 0,
            created_at: '2026-08-01T00:00:00Z',
          },
          error: null,
        };
      }
      return { data: q.single ? null : [], error: null, count: 0 };
    };
    state.rpcHandler = (name, args) => {
      if (
        name === 'fn_union_wallet_reserve_intent' ||
        name === 'fn_union_wallet_acknowledge_intent'
      ) {
        return durableIntents.call(name, args ?? {}, () => ({ data: null, error: null }));
      }
      if (name === 'fn_is_union_operator') return { data: true, error: null };
      if (name === 'fn_union_deposit_from_wallet') {
        return opts.depositDeferred
          ? opts.depositDeferred.promise
          : { data: { success: true }, error: null };
      }
      if (name === 'fn_union_clawback_from_club') {
        return opts.clawbackDeferred
          ? opts.clawbackDeferred.promise
          : { data: { success: true }, error: null };
      }
      return { data: [], error: null };
    };
  }

  it('prevents concurrent deposits on synchronous double-click, unlocks in finally, and guards !user?.id', async () => {
    const depGate = deferred<{ data: unknown; error: null }>();
    wireUnionOwnerMocks({ depositDeferred: depGate });

    const { rerender } = render(
      <MemoryRouter initialEntries={[`/unions/${IDS.UNION}/operations?tab=wallet`]}>
        <Routes>
          <Route path="/unions/:unionId/operations" element={<UnionDashboardPage />} />
        </Routes>
      </MemoryRouter>
    );

    const depositHeading = await screen.findByText('Deposit To Union Bank', {}, WAIT);
    const depositCard = depositHeading.closest('.admin-card') as HTMLElement;
    const amountInput = depositCard.querySelector('input[type="number"]') as HTMLInputElement;
    const depositBtn = depositCard.querySelector('button') as HTMLButtonElement;

    fireEvent.change(amountInput, { target: { value: '500' } });
    // Two synchronous clicks before React re-renders disabled state.
    fireEvent.click(depositBtn);
    fireEvent.click(depositBtn);

    await waitFor(
      () =>
        expect(
          state.rpcCalls.filter((c) => c.name === 'fn_union_deposit_from_wallet')
        ).toHaveLength(1),
      WAIT
    );

    await act(async () => {
      depGate.resolve({ data: { success: true }, error: null });
    });
    await screen.findByText(/Deposited 500 chips to Union Bank/i, {}, WAIT);

    // Lock is released in finally so a subsequent deposit can proceed.
    await waitFor(() => {
      const heading = screen.getByText('Deposit To Union Bank');
      const card = heading.closest('.admin-card') as HTMLElement;
      const btn = card.querySelector('button') as HTMLButtonElement;
      expect(btn).toBeEnabled();
    }, WAIT);
    const refreshedCard = screen
      .getByText('Deposit To Union Bank')
      .closest('.admin-card') as HTMLElement;
    fireEvent.change(refreshedCard.querySelector('input[type="number"]') as HTMLInputElement, {
      target: { value: '250' },
    });
    fireEvent.click(refreshedCard.querySelector('button') as HTMLButtonElement);
    await waitFor(
      () =>
        expect(
          state.rpcCalls.filter((c) => c.name === 'fn_union_deposit_from_wallet')
        ).toHaveLength(2),
      WAIT
    );

    // Behavioral guard: if auth user disappears (signed out mid-session),
    // the Deposit surface is immediately revoked and cannot invoke fn_union_deposit_from_wallet.
    state.authUser = null;
    rerender(
      <MemoryRouter initialEntries={[`/unions/${IDS.UNION}/operations?tab=wallet`]}>
        <Routes>
          <Route path="/unions/:unionId/operations" element={<UnionDashboardPage />} />
        </Routes>
      </MemoryRouter>
    );
    await waitFor(() => expect(screen.queryByText('Deposit To Union Bank')).toBeNull(), WAIT);
    expect(state.rpcCalls.filter((c) => c.name === 'fn_union_deposit_from_wallet')).toHaveLength(2);
  });

  it('prevents concurrent clawbacks on synchronous double-click', async () => {
    const cbGate = deferred<{ data: unknown; error: null }>();
    wireUnionOwnerMocks({ clawbackDeferred: cbGate });

    const { rerender } = render(
      <MemoryRouter initialEntries={[`/unions/${IDS.UNION}/operations?tab=wallet`]}>
        <Routes>
          <Route path="/unions/:unionId/operations" element={<UnionDashboardPage />} />
        </Routes>
      </MemoryRouter>
    );

    const clawbackHeading = await screen.findByText('Clawback Chips', {}, WAIT);
    const clawbackCard = clawbackHeading.closest('.admin-card') as HTMLElement;
    const targetSelect = clawbackCard.querySelector('select') as HTMLSelectElement;
    const amountInput = clawbackCard.querySelector('input[type="number"]') as HTMLInputElement;
    const clawbackBtn = clawbackCard.querySelector('button') as HTMLButtonElement;

    fireEvent.change(targetSelect, { target: { value: `club:${IDS.CLUB_A}` } });
    fireEvent.change(amountInput, { target: { value: '100' } });

    // Two synchronous clicks before React disables the button.
    fireEvent.click(clawbackBtn);
    fireEvent.click(clawbackBtn);

    await waitFor(
      () =>
        expect(state.rpcCalls.filter((c) => c.name === 'fn_union_clawback_from_club')).toHaveLength(
          1
        ),
      WAIT
    );

    await act(async () => {
      cbGate.resolve({ data: { success: true }, error: null });
    });
    await screen.findByText(/Clawed back 100 chips/i, {}, WAIT);
  });

  it('preserves exact decimal cents (25.58), passes durable p_op_id across retries, and handles duplicate + freeze errors', async () => {
    let clawbackAttempts = 0;
    wireUnionOwnerMocks({});
    const baseRpc = state.rpcHandler!;
    state.rpcHandler = (name, args) => {
      if (name === 'fn_union_clawback_from_club') {
        clawbackAttempts += 1;
        if (clawbackAttempts === 1) {
          return { data: null, error: { code: '55006', message: 'PLATFORM_FROZEN: break' } };
        }
        return {
          data: { success: false, duplicate: true, error: 'operation already processed' },
          error: null,
        };
      }
      return baseRpc(name, args);
    };

    render(
      <MemoryRouter initialEntries={[`/unions/${IDS.UNION}/operations?tab=wallet`]}>
        <Routes>
          <Route path="/unions/:unionId/operations" element={<UnionDashboardPage />} />
        </Routes>
      </MemoryRouter>
    );

    const clawbackHeading = await screen.findByText('Clawback Chips', {}, WAIT);
    const clawbackCard = clawbackHeading.closest('.admin-card') as HTMLElement;
    const targetSelect = clawbackCard.querySelector('select') as HTMLSelectElement;
    const amountInput = clawbackCard.querySelector('input[type="number"]') as HTMLInputElement;
    const clawbackBtn = clawbackCard.querySelector('button') as HTMLButtonElement;

    expect(amountInput.getAttribute('step')).toBe('0.01');
    fireEvent.change(targetSelect, { target: { value: `club:${IDS.CLUB_A}` } });
    fireEvent.change(amountInput, { target: { value: '25.58' } });
    fireEvent.click(clawbackBtn);

    // First attempt hits 55006 PLATFORM_FROZEN -> must surface maintenance message (error code preserved)
    // and retain the exact p_op_id for retry.
    await screen.findByText(/Short Maintenance Break/i, {}, WAIT);

    // Retry the exact same 25.58 clawback -> must reuse the EXACT same p_op_id and handle duplicate: true cleanly.
    fireEvent.click(clawbackBtn);
    await screen.findByText(/This Clawback Was Already Processed/i, {}, WAIT);

    const cbCalls = state.rpcCalls.filter((c) => c.name === 'fn_union_clawback_from_club');
    expect(cbCalls).toHaveLength(2);
    expect(cbCalls[0].args?.p_amount).toBe(25.58);
    expect(cbCalls[1].args?.p_amount).toBe(25.58);
    expect(typeof cbCalls[0].args?.p_op_id).toBe('string');
    expect(cbCalls[1].args?.p_op_id).toBe(cbCalls[0].args?.p_op_id);

    // Send Chips To Club preserves exact cents (42.75) and passes a durable idempotencyKey.
    const sendCard = screen.getByText('Send Chips To Club').closest('.admin-card') as HTMLElement;
    const sendSelect = sendCard.querySelector('select') as HTMLSelectElement;
    const sendAmount = sendCard.querySelector('input[type="number"]') as HTMLInputElement;
    const sendBtn = sendCard.querySelector('button') as HTMLButtonElement;

    expect(sendAmount.getAttribute('step')).toBe('0.01');
    fireEvent.change(sendSelect, { target: { value: IDS.CLUB_A } });
    fireEvent.change(sendAmount, { target: { value: '42.75' } });
    fireEvent.click(sendBtn);

    await screen.findByText(/Sent 42\.75 Chips To Club/i, {}, WAIT);
    expect(unionApi.sendToClub).toHaveBeenCalledWith(
      IDS.UNION,
      IDS.CLUB_A,
      42.75,
      undefined,
      expect.stringMatching(/^[0-9a-f-]{36}$/i)
    );

    // Retry hitting HTTP 409 { duplicate: true } on sendToClub must recover cleanly
    // instead of trapping the user behind a permanent retry deadlock.
    const dupErr = Object.assign(new Error('Operation already processed'), {
      status: 409,
      duplicate: true,
      definitive: true,
    });
    vi.mocked(unionApi.sendToClub).mockRejectedValueOnce(dupErr);
    fireEvent.change(sendSelect, { target: { value: IDS.CLUB_A } });
    fireEvent.change(sendAmount, { target: { value: '12.34' } });
    fireEvent.click(sendBtn);
    await screen.findByText(/This Transfer Was Already Processed/i, {}, WAIT);
    expect(sendAmount.value).toBe('');

    // Static pin: zero parseInt decimal truncation remains across all 5 UnionDashboardPage wallet forms.
    const src = readFileSync(
      join(__dirname, '..', '..', 'src', 'pages', 'UnionDashboardPage.tsx'),
      'utf8'
    );
    expect(src).not.toMatch(
      /parseInt\(\s*(depositForm|spinReserveForm|bbjFundAmount|clawbackForm|transferForm)/
    );
  });
});

describe('2. Large-club .in() resilience (ChipTransferModal + AgentDashboardPage)', () => {
  it('ChipTransferModal reads chip_balance in one query with 0 recipients and 250 recipients (zero .in() calls)', async () => {
    const setupModalMocks = (memberCount: number) => {
      const members = Array.from({ length: memberCount }, (_, idx) => ({
        user_id: `member-${idx + 1}`,
        role: 'player',
        chip_balance: (idx + 1) * 10,
        users: {
          id: `member-${idx + 1}`,
          username: `Player_${idx + 1}`,
          avatar_url: '',
        },
      }));
      state.queries = [];
      state.fromHandler = (q) => {
        if (q.table === 'club_members' && q.single) {
          return { data: { role: 'owner' }, error: null };
        }
        if (q.table === 'club_members' && !q.single) {
          return { data: members, error: null };
        }
        if (q.table === 'clubs' && q.single) {
          return { data: { name: 'Big Club', owner_id: IDS.USER }, error: null };
        }
        return { data: q.single ? null : [], error: null };
      };
      state.rpcHandler = (name) => {
        if (name === 'fn_club_money_panel') {
          return { data: { authorized: true, club_treasury: 1_000_000 }, error: null };
        }
        return { data: [], error: null };
      };
    };

    // Case A: 0 recipients — must never call .in('user_id', [])
    setupModalMocks(0);
    const { unmount } = render(<ChipTransferModal isOpen onClose={() => {}} clubId={IDS.CLUB_A} />);
    await waitFor(
      () =>
        expect(
          state.queries.some(
            (q) => q.table === 'club_members' && !q.single && q.selectCols.includes('chip_balance')
          )
        ).toBe(true),
      WAIT
    );
    expect(state.queries.filter((q) => q.table === 'club_members' && q.ins.length > 0)).toEqual([]);
    unmount();

    // Case B: 250 recipients — single query with chip_balance, zero unchunked .in()
    setupModalMocks(250);
    render(<ChipTransferModal isOpen onClose={() => {}} clubId={IDS.CLUB_A} />);
    await screen.findByText(/Player_250 \(Bal: 2,500\.00\)/, {}, WAIT);
    expect(state.queries.filter((q) => q.table === 'club_members' && q.ins.length > 0)).toEqual([]);
  });

  it('AgentDashboardPage chunks profiles and player_stats .in() queries into <=100 IDs for 250+ members', async () => {
    const downline = Array.from({ length: 255 }, (_, i) => ({
      user_id: `u-${i + 1}`,
      role: 'player',
      chip_balance: 100,
      status: 'active',
      created_at: '2026-09-01T00:00:00Z',
      agent_id: IDS.USER,
      referred_by: null,
    }));

    state.fromHandler = (q) => {
      if (q.table === 'clubs' && q.single) {
        return {
          data: {
            id: IDS.CLUB_A,
            name: 'Large Club',
            owner_id: IDS.USER,
            created_at: '2026-01-01',
          },
          error: null,
        };
      }
      if (q.table === 'club_members' && q.single) {
        return { data: { role: 'owner', status: 'active' }, error: null };
      }
      if (q.table === 'club_members' && !q.single) {
        return { data: downline, error: null };
      }
      if (q.table === 'ca_listed_profiles') {
        const ids = (q.ins[0]?.values as string[]) || [];
        return {
          data: ids.map((id) => ({ id, display_name: `Name ${id}`, username: id })),
          error: null,
        };
      }
      if (q.table === 'player_stats') {
        const ids = (q.ins[0]?.values as string[]) || [];
        return {
          data: ids.map((id) => ({ user_id: id, updated_at: '2026-12-01T00:00:00Z' })),
          error: null,
        };
      }
      return { data: q.single ? null : [], error: null };
    };

    render(
      <MemoryRouter initialEntries={[`/agent-dashboard?club=${IDS.CLUB_A}`]}>
        <Routes>
          <Route path="/agent-dashboard" element={<AgentDashboardPage />} />
        </Routes>
      </MemoryRouter>
    );

    await waitFor(
      () => expect(state.queries.filter((q) => q.table === 'player_stats')).toHaveLength(3),
      WAIT
    );

    const profileQueries = state.queries.filter((q) => q.table === 'ca_listed_profiles');
    const statsQueries = state.queries.filter((q) => q.table === 'player_stats');
    expect(profileQueries.map((q) => q.ins[0]?.values.length)).toEqual([100, 100, 55]);
    expect(statsQueries.map((q) => q.ins[0]?.values.length)).toEqual([100, 100, 55]);

    const cashoutQuery = state.queries.find((q) => q.table === 'cashout_requests');
    expect(cashoutQuery?.limit).toBe(201);
  });
});

describe('3. AdminDashboardPage DashboardTab club switch race & head-only counts', () => {
  it('reloads club-b while club-a is in flight, discards stale club-a response, and uses head: true counts', async () => {
    const clubAGate = deferred<{ data: unknown[]; error: null; count: number }>();

    state.fromHandler = (q) => {
      const club = q.eqs.club_id;
      if (q.table === 'club_members' && !q.selectOpts?.head) {
        if (club === IDS.CLUB_A) return clubAGate.promise;
        return {
          data: [
            { user_id: 'b-1', role: 'player', is_active: true },
            { user_id: 'b-2', role: 'agent', is_active: true },
          ],
          error: null,
          count: 2,
        };
      }
      if (q.table === 'club_members' && q.selectOpts?.head) {
        return { data: null, error: null, count: club === IDS.CLUB_A ? 99 : 4 };
      }
      if (q.table === 'cashout_requests') {
        const isApprovedOnly = q.ins.some((i) => i.column === 'status');
        if (club === IDS.CLUB_A) {
          return { data: null, error: null, count: isApprovedOnly ? 80 : 90 };
        }
        return { data: null, error: null, count: isApprovedOnly ? 2 : 3 };
      }
      if (q.table === 'tables') {
        return { data: [{ id: 't-1', current_players: 4, status: 'active' }], error: null };
      }
      if (q.table === 'player_stats') {
        return {
          data: [{ total_rake: club === IDS.CLUB_A ? 999_999 : 500 }],
          error: null,
        };
      }
      return { data: [], error: null, count: 0 };
    };

    const view = render(
      <MemoryRouter>
        <DashboardTab clubId={IDS.CLUB_A} />
      </MemoryRouter>
    );

    await waitFor(
      () =>
        expect(
          state.queries.some((q) => q.table === 'club_members' && q.eqs.club_id === IDS.CLUB_A)
        ).toBe(true),
      WAIT
    );

    // Switch to club-b while club-a is still in flight.
    view.rerender(
      <MemoryRouter>
        <DashboardTab clubId={IDS.CLUB_B} />
      </MemoryRouter>
    );

    // club-b must NOT be dropped and must render club-b's metrics (2 / 2 active, 4 new, 3 outs vs 2 ins).
    await screen.findByText(/2 \/ 2/, {}, WAIT);
    expect(screen.getByText(/4 new this month/i)).toBeInTheDocument();
    expect(screen.getByText(/3 outs vs 2 ins/i)).toBeInTheDocument();

    // Now resolve stale club-a late — it must NOT overwrite club-b!
    await act(async () => {
      clubAGate.resolve({
        data: Array.from({ length: 50 }, (_, i) => ({
          user_id: `a-${i}`,
          role: 'player',
          is_active: true,
        })),
        error: null,
        count: 50,
      });
    });

    expect(screen.getByText(/2 \/ 2/)).toBeInTheDocument();
    expect(screen.queryByText(/50 \/ 50/)).not.toBeInTheDocument();

    // Verify all 30-day acquisition and cashout_requests queries used head: true exact counts.
    const clubBCashouts = state.queries.filter(
      (q) => q.table === 'cashout_requests' && q.eqs.club_id === IDS.CLUB_B
    );
    expect(clubBCashouts).toHaveLength(2);
    for (const q of clubBCashouts) {
      expect(q.selectOpts).toEqual({ count: 'exact', head: true });
    }
    const clubBNewMembers = state.queries.find(
      (q) => q.table === 'club_members' && q.eqs.club_id === IDS.CLUB_B && q.selectOpts?.head
    );
    expect(clubBNewMembers?.selectOpts).toEqual({ count: 'exact', head: true });
  });
});
