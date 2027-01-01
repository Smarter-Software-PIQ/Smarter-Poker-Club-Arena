/**
 * AGENT DASHBOARD HARDENING (2026-12-22). Each case is a defect that shipped:
 * a grant announced for a member who never received it, a page seam that skipped
 * rows sharing one timestamp, a member list cut at the API's 1,000 rows, raw
 * ledger kinds and cut-off ids on money rows, an Export key that did nothing,
 * and new members reading "Churned" for 999 days.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ids = vi.hoisted(() => ({
  me: '10000000-0000-4000-8000-000000000001',
  club: '20000000-0000-4000-8000-000000000001',
  bob: '30000000-0000-4000-8000-000000000001',
  cara: '30000000-0000-4000-8000-000000000002',
}));
interface Read {
  table: string;
  orders: string[];
  range?: [number, number];
  limit?: number;
  single: boolean;
  ids?: string[];
}
const h = vi.hoisted(() => ({
  reads: [] as Read[],
  answer: (_read: Read): { data: unknown; error: unknown } => ({ data: [], error: null }),
  disburse: vi.fn(),
  csv: vi.fn(),
  confirm: vi.fn(),
  runCashout: vi.fn(),
  gates: {} as Record<string, unknown>,
}));

vi.mock('../../src/hooks/useAuthUser', () => ({ useAuthUser: () => ({ user: { id: ids.me } }) }));
vi.mock('../../src/hooks/useVisibilityRefresh', () => ({ useVisibilityRefresh: vi.fn() }));
vi.mock('../../src/utils/clubIdResolver', () => ({ resolveClubUUID: async (id: string) => id }));
vi.mock('../../src/utils/resolvePageClubId', () => ({
  resolvePageClubId: async () => ids.club,
  pickPreferredClubId: () => ids.club,
}));
vi.mock('../../src/utils/retryFetch', () => ({ retryFetch: (fn: () => unknown) => fn() }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../../src/components/common/Toast', () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn() }),
}));
vi.mock('../../src/components/common/confirmDialog', () => ({ confirmDialog: h.confirm }));
vi.mock('../../src/lib/export', () => ({ exportToCSV: h.csv }));
vi.mock('../../src/services/WalletService', () => ({
  WalletService: { disbursePromo: h.disburse },
}));
vi.mock('../../src/services/CashoutGateService', () => ({
  readPendingCashoutGates: async () => h.gates,
}));
vi.mock('../../src/services/CreditService', () => ({ CreditService: {} }));
vi.mock('../../src/services/CashoutService', () => ({
  cashoutService: {},
  newOpId: vi.fn(),
  captureCashoutAccountGuard: () => () => true,
}));
vi.mock('../../src/hooks/usePreparedCashoutOperations', () => ({
  usePreparedCashoutOperations: () => ({
    get: (key: string, kind: string) => ({ key, kind }),
    error: null,
    invalidate: vi.fn(),
  }),
  isCashoutStartCurrent: () => true,
}));
vi.mock('../../src/services/CashoutOperation', () => ({
  captureCashoutStart: (prepared: unknown) => prepared,
  captureCashoutReceiptCheck: () => ({}),
  assertCashoutStartCurrent: () => undefined,
  recoverCashoutOperation: async () => ({ found: false }),
  runCashoutOperation: h.runCashout,
}));
vi.mock('../../src/components/common/TransactionLedgerView', () => ({ default: () => null }));
vi.mock('../../src/components/agent/AgentScoreCard', () => ({ default: () => null }));
vi.mock('../../src/components/agent/AgentBackOffice', () => ({ default: () => null }));
vi.mock('../../src/core/MasterBus', () => ({
  masterBus: {
    subscribe: () => () => {},
    emit: vi.fn(),
    subscribeDebounced: () => () => {},
    removeRegisteredChannel: vi.fn(),
    getOrCreateChannel: () => {
      const channel = { on: () => channel, subscribe: vi.fn() };
      return channel;
    },
  },
}));
vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    rpc: () => Promise.resolve({ data: [], error: null }),
    from: (table: string) => {
      const read: Read = { table, orders: [], single: false };
      h.reads.push(read);
      const q: Record<string, unknown> = {};
      for (const method of ['select', 'eq', 'or']) q[method] = () => q;
      q.in = (_column: string, values: string[]) => {
        read.ids = values;
        return q;
      };
      q.order = (column: string) => {
        read.orders.push(column);
        return q;
      };
      q.limit = (count: number) => {
        read.limit = count;
        return q;
      };
      q.range = (from: number, to: number) => {
        read.range = [from, to];
        return q;
      };
      q.maybeSingle = () => {
        read.single = true;
        return Promise.resolve(h.answer(read));
      };
      q.then = (done: (value: unknown) => unknown) => Promise.resolve(h.answer(read)).then(done);
      return q;
    },
  },
}));

import AgentDashboardPage from '../../src/pages/AgentDashboardPage';

const member = (user_id: string, role = 'player') => ({
  user_id,
  role,
  chip_balance: 1,
  status: 'active',
  created_at: '2026-12-21T00:00:00Z',
  agent_id: ids.me,
});
const NAMES: Record<string, string> = {
  [ids.me]: 'Me Myself',
  [ids.bob]: 'Bob',
  [ids.cara]: 'Cara',
};
let members: ReturnType<typeof member>[];
let transactions: Record<string, unknown>[];
let commissions: Record<string, unknown>[];
let cashouts: Record<string, unknown>[];
let stats: (read: Read) => { data: unknown; error: unknown };

beforeEach(() => {
  h.reads.length = 0;
  h.gates = {};
  h.disburse.mockReset();
  h.csv.mockReset();
  h.confirm.mockReset().mockResolvedValue(false);
  h.runCashout.mockReset().mockResolvedValue({ status: 'approved' });
  sessionStorage.clear();
  members = [member(ids.bob, 'agent'), member(ids.cara, 'agent')];
  transactions = [];
  commissions = [];
  cashouts = [];
  stats = () => ({ data: [], error: null });
  h.answer = (read) => {
    const ok = (data: unknown) => ({ data, error: null });
    if (read.table === 'club_members') {
      if (read.single) return ok({ role: 'owner' });
      // The API's own rule: never more than 1,000 rows, whatever was asked.
      const [from, to] = read.range ?? [0, 999];
      return ok(members.slice(from, Math.min(to + 1, from + 1000)));
    }
    if (read.table === 'ca_listed_profiles')
      return ok((read.ids ?? []).map((id) => ({ id, alias: NAMES[id] ?? 'Someone' })));
    if (read.table === 'player_stats') return stats(read);
    if (read.table === 'chip_transactions') return ok(transactions);
    if (read.table === 'v_agent_commissions') return ok(commissions);
    if (read.table === 'cashout_requests') return ok(cashouts);
    return ok([]);
  };
});
afterEach(cleanup);

async function mount(tab?: string) {
  render(
    <MemoryRouter initialEntries={[`/?club=${ids.club}`]}>
      <AgentDashboardPage />
    </MemoryRouter>
  );
  await screen.findByRole('button', { name: 'Transfer' });
  // A tab with a count reads "Players 2".
  const views = screen.getByRole('navigation', { name: 'Agent Dashboard Views' });
  if (tab)
    fireEvent.click(within(views).getByRole('button', { name: new RegExp(`^${tab}\\s*\\d*$`) }));
}

describe('a promo grant keeps its own payment id', () => {
  const pick = (id: string) =>
    fireEvent.change(screen.getAllByRole('combobox')[0], { target: { value: id } });
  const type = (placeholder: string, value: string) =>
    fireEvent.change(screen.getByPlaceholderText(placeholder), { target: { value } });

  it('never replays one grant for another member and amount edited on the Credit tab', async () => {
    h.disburse.mockRejectedValueOnce(new Error('Response Lost')).mockResolvedValue(true);
    await mount('Promo');
    await screen.findByRole('button', { name: 'Grant Promo' });
    pick(ids.bob);
    type('Amount', '500');
    fireEvent.click(screen.getByRole('button', { name: 'Grant Promo' }));
    await waitFor(() => expect(h.disburse).toHaveBeenCalledTimes(1));
    await screen.findByRole('button', { name: 'Grant Promo' });

    fireEvent.click(screen.getByRole('button', { name: 'Credit' }));
    pick(ids.cara);
    type('0', '800');
    fireEvent.click(screen.getByRole('button', { name: 'Promo' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Grant Promo' }));
    await waitFor(() => expect(h.disburse).toHaveBeenCalledTimes(2));

    const [first, second] = h.disburse.mock.calls;
    expect(second.slice(1, 3)).toEqual([ids.cara, 800]);
    expect(second[4]).not.toBe(first[4]);
    // The wallet the grant lands in, and whose it is, are said.
    expect(await screen.findByText(/Granted 800 Promo Chips To Cara's Player Wallet/)).toBeTruthy();

    // Going back to the unanswered grant retries THAT grant, never a new one.
    pick(ids.bob);
    type('Amount', '500');
    fireEvent.click(screen.getByRole('button', { name: 'Grant Promo' }));
    await waitFor(() => expect(h.disburse).toHaveBeenCalledTimes(3));
    expect(h.disburse.mock.calls[2][4]).toBe(first[4]);
  });
});

describe('every row is reachable', () => {
  it('reads all 1,150 members, not the first 1,000 the API will answer', async () => {
    members = Array.from({ length: 1150 }, (_, i) =>
      member(`30000000-0000-4000-8000-${String(i).padStart(12, '0')}`)
    );
    await mount('Players');
    expect(await screen.findByText('Total Players')).toBeTruthy();
    expect(screen.getByText('Total Players').nextElementSibling?.textContent).toBe('1150');
    const reads = h.reads.filter((r) => r.table === 'club_members' && !r.single);
    expect(reads.map((r) => r.range)).toEqual([
      [0, 999],
      [1000, 1999],
    ]);
    expect(reads.every((r) => r.orders.at(-1) === 'user_id')).toBe(true);
    // The reads keyed on those ids stay short enough for a URL and the cap.
    for (const read of h.reads.filter((r) => r.ids))
      expect(read.ids!.length).toBeLessThanOrEqual(100);
  });

  it('orders every paged money list by a unique column last', async () => {
    const at = '2026-12-20T00:00:00Z';
    transactions = Array.from({ length: 101 }, (_, i) => ({
      id: `t${i}`,
      amount: 1,
      transaction_type: 'mint',
      created_at: at,
    }));
    commissions = Array.from({ length: 51 }, (_, i) => ({
      id: `c${i}`,
      amount: 1,
      source_type: 'tournament_fee_accrual',
      created_at: at,
    }));
    await mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Load 100 More' }));
    fireEvent.click(screen.getByRole('button', { name: 'Commissions' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Load 50 More' }));
    await waitFor(() => expect(h.reads.filter((r) => r.range && !r.single)).toHaveLength(3));
    const paged = h.reads.filter((r) =>
      ['chip_transactions', 'v_agent_commissions', 'cashout_requests'].includes(r.table)
    );
    expect(paged).toHaveLength(5);
    for (const read of paged) expect(read.orders).toEqual(['created_at', 'id']);
  });
});

describe('a money row is in words', () => {
  /* ONE TAP (Dan 2026-12-31, CLAUDE.md 10.91): "TRANSACTIONS SHOULD BE INSTANT
     AND NOT HAVE ALL THE EXTRA STEPS, OR RELEASE BUTTONS! THEY NEED TO AUTO
     SEND, AUTO TAKE BACK NO EXTRA STEPS OR BULLSHIT". This case used to pin an
     "Approve Bob's Cash-Out Of 250.50 Chips?" question before the approval. The
     row still names the member and the amount; the tap is the decision. */
  const pendingCashout = () => [
    {
      id: 'co-1',
      player_id: ids.bob,
      club_id: ids.club,
      amount: 250.5,
      status: 'pending',
      created_at: '2026-12-21T00:00:00Z',
    },
  ];
  it.each([
    ['Approve', 'co-1:approve', 'cashout_approve'],
    ['Deny', 'co-1:reject', 'cashout_decline'],
  ])('%s decides a named cash-out in one tap, with no confirmation', async (word, key, kind) => {
    cashouts = pendingCashout();
    await mount('Cashouts');
    expect(await screen.findByText('Bob')).toBeTruthy();
    expect(screen.queryByText(/30000000/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: word }));
    await waitFor(() => expect(h.runCashout).toHaveBeenCalledOnce());
    // The one durable operation prepared for this row and this decision.
    expect(h.runCashout).toHaveBeenCalledWith({ key, kind });
    expect(h.confirm).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('the dashboard no longer imports a confirmation for a cash-out decision', () => {
    const source = readFileSync(
      resolve(__dirname, '../../src/pages/AgentDashboardPage.tsx'),
      'utf8'
    );
    expect(source).not.toContain('confirmDialog');
    // The journal, the recovery read and the authority checks are still there.
    expect(source).toContain('const recovery = await recoverCashoutOperation(start);');
    expect(source).toContain('await runCashoutOperation(start);');
    expect(source).toContain('!cashoutRowsCurrent.current?.() ||');
    expect(source).toContain('receiptChecks.retain(');
  });

  it('says who decides a promo cash-out and when it pays instead of a failing Approve', async () => {
    cashouts = [
      {
        id: 'co-1',
        player_id: ids.bob,
        club_id: ids.club,
        amount: 62,
        status: 'pending',
        created_at: '2026-12-21T00:00:00Z',
      },
    ];
    h.gates = {
      'co-1': { isPromoOnly: true, canDecide: false, payoutOpensAt: '2099-01-15T06:00:00Z' },
    };
    await mount('Cashouts');
    const note = await screen.findByTestId('dash-owner-gate-co-1');
    expect(note.textContent).toContain('Owner Approval Required');
    expect(note.textContent).toContain('Payout Opens January 15');
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
  });

  it('lets an owner deny a promo cash-out before its payout date, but not approve it', async () => {
    cashouts = [
      {
        id: 'co-1',
        player_id: ids.bob,
        club_id: ids.club,
        amount: 62,
        status: 'pending',
        created_at: '2026-12-21T00:00:00Z',
      },
    ];
    h.gates = {
      'co-1': { isPromoOnly: true, canDecide: true, payoutOpensAt: '2099-01-15T06:00:00Z' },
    };
    await mount('Cashouts');
    await screen.findByTestId('dash-owner-gate-co-1');
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect((screen.getByRole('button', { name: 'Deny' }) as HTMLButtonElement).disabled).toBe(
      false
    );
  });

  it('reads a held cash-out as a request, never as chips paid to the agent', async () => {
    members.push(member(ids.me, 'owner'));
    transactions = [
      {
        id: 't1',
        from_user_id: ids.bob,
        to_user_id: ids.me,
        amount: 40,
        transaction_type: 'cashout_request_escrow',
        created_at: '2026-12-21T00:00:00Z',
      },
      {
        id: 't2',
        from_user_id: ids.me,
        to_user_id: ids.bob,
        amount: 15,
        transaction_type: 'agent_wallet_send',
        metadata: { destination: 'promo_wallet' },
        created_at: '2026-12-21T00:00:00Z',
      },
    ];
    await mount();
    expect(await screen.findByText('Bob Requested A Cash-Out From You')).toBeTruthy();
    expect(screen.getByText('Sent To Bob')).toBeTruthy();
    expect(screen.getByText('-15')).toBeTruthy();
    expect(screen.getByText(/Agent Wallet To Promo Wallet/)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/[a-z]_[a-z]|30000000/);

    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    const [rows, , columns] = h.csv.mock.calls[0];
    expect(columns[0]).toEqual({ key: 'kind', label: 'Type' });
    expect(rows[0]).toMatchObject({ kind: 'Cash-Out Request', from: 'Bob', to: 'Me Myself' });
    expect(rows[1]).toMatchObject({ kind: 'Agent Wallet Send', direction: 'Out' });
  });
});

describe('Export writes the list on screen', () => {
  it('honours the player search', async () => {
    await mount('Players');
    fireEvent.change(screen.getByPlaceholderText('Search Players By Name...'), {
      target: { value: 'cara' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    expect(h.csv.mock.calls[0][0].map((r: { username: string }) => r.username)).toEqual(['Cara']);
  });

  it('is held where there is nothing to write', async () => {
    await mount('Score');
    expect(screen.getByRole('button', { name: 'Export' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Commissions' }));
    expect(screen.getByRole('button', { name: 'Export' })).toBeDisabled();
  });
});

describe('a player with no hands is not a churned player', () => {
  const tile = (label: string) =>
    screen.getAllByText(label).find((node) => node.tagName === 'DT')!.nextElementSibling!
      .textContent;

  it('says No Hands Yet, and counts only real absences as churned', async () => {
    stats = () => ({
      data: [
        { user_id: ids.cara, updated_at: new Date(Date.now() - 20 * 86_400_000).toISOString() },
      ],
      error: null,
    });
    await mount('Analytics');
    expect(tile('Churned (14D+)')).toBe('1');
    expect(tile('No Hands Yet')).toBe('1');
    expect(document.body.textContent).not.toContain('999d');
    expect(screen.getByText('20d')).toBeTruthy();
  });

  it('calls nobody churned when the play record could not be read', async () => {
    stats = () => ({ data: null, error: { message: 'down' } });
    await mount('Analytics');
    expect(tile('Churned (14D+)')).toBe('Unavailable');
    expect(screen.getAllByText(/Last Hand Unavailable/)).toHaveLength(2);
  });
});
