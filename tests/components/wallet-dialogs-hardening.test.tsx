/**
 * WALLET DIALOGS HARDENING (2026-12-22). One describe per defect found by the
 * wallet dialog audit; each case renders the real dialog and was seen to fail
 * on the code it replaces. docs/changelog/2026-12-22-wallet-dialogs-hardening.md
 */
import { readdirSync, readFileSync } from 'node:fs';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { unionWalletIntentRpc } from '../helpers/unionWalletIntentRpc';

const USER = '11111111-1111-4111-8111-111111111111';
const CLUB = '22222222-2222-4222-8222-222222222222';
const UNION = '33333333-3333-4333-8333-333333333333';

type Answer = { data: unknown; error: unknown; status?: number };
const fx = vi.hoisted(() => ({
  rpc: vi.fn(),
  tables: vi.fn(),
  bus: [] as Array<() => void>,
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
  balances: vi.fn(),
}));
const intents = unionWalletIntentRpc();

vi.mock('../../src/hooks/useAuthUser', () => ({
  useAuthUser: () => ({
    user: { id: '11111111-1111-4111-8111-111111111111' },
    isAuthenticated: true,
    isHydrating: false,
  }),
}));
vi.mock('../../src/components/common/Toast', () => ({
  useToast: () => fx.toast,
  useOptionalToast: () => fx.toast,
}));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../../src/hooks/useMasterBusSubscription', () => ({
  useMasterBusSubscription: vi.fn(),
  useMasterBusSubscriptions: (_events: string[], handler: () => void) => {
    fx.bus.splice(0, fx.bus.length, handler);
  },
}));
vi.mock('../../src/hooks/useSpinsWallet', () => ({
  useSpinsWallet: () => ({
    state: null,
    loading: false,
    active: false,
    balance: 0,
    reload: () => {},
  }),
}));
vi.mock('../../src/lib/bbjPoolFeed', () => ({ watchBbjPool: () => () => {} }));
vi.mock('../../src/utils/clubIdResolver', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/utils/clubIdResolver')>()),
  resolveClubUUID: async (id: string) => id,
  resolveClubUUIDSync: (id: string) => id,
}));
vi.mock('../../src/services/cashierBalanceRead', () => ({
  readCashierBalances: (...args: unknown[]) => fx.balances(...args),
}));
vi.mock('../../src/services/UnionApiService', () => {
  const api = {
    promoSend: vi.fn(),
    sendToClub: vi.fn(),
    rakeDetail: vi.fn().mockRejectedValue(new Error('not read in this test')),
    bbjDetail: vi.fn().mockRejectedValue(new Error('not read in this test')),
  };
  return { default: api, unionApi: api };
});
vi.mock('../../src/components/admin/RakeReports', () => ({ RakeReports: () => null }));
vi.mock('../../src/components/club/SpinActivationPanel', () => ({ default: () => null }));
vi.mock('../../src/lib/ownProfile', () => ({
  ownProfile: () => {
    const q = {
      select: () => q,
      abortSignal: () => q,
      maybeSingle: async () => ({ data: { diamonds: 8 }, error: null }),
    };
    return q;
  },
}));
vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    auth: { onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }) },
    rpc: (name: string, args: Record<string, unknown>) => {
      const answer: any = Promise.resolve(intents.call(name, args, () => fx.rpc(name, args)));
      answer.order = () => answer;
      answer.range = () => answer;
      answer.abortSignal = () => answer;
      return answer;
    },
    from: (table: string) => {
      const q: any = {
        maybeSingle: async () => ({ data: null, error: null }),
        then: (resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) =>
          Promise.resolve(fx.tables(table)).then(resolve, reject),
      };
      for (const m of ['select', 'eq', 'in', 'or', 'order', 'limit', 'abortSignal']) q[m] = () => q;
      return q;
    },
  },
}));

import CashierMyWallets from '../../src/components/wallet/CashierMyWallets';
import DiamondWalletTransfer from '../../src/components/wallet/DiamondWalletTransfer';
import PlayerWalletModal from '../../src/components/wallet/PlayerWalletModal';
import WalletCashierModal from '../../src/components/wallet/WalletCashierModal';
import UnionWalletModal from '../../src/components/union/UnionWalletModal';

const fish = {
  user_id: 'u-2',
  username: 'fish',
  display_name: 'Fish',
  avatar_url: null,
  club_id: 'c-2',
  club_name: 'SHARK',
  member_role: 'member',
  member_status: 'active',
};
let unionSend: Answer;
let panel: Record<string, unknown>;

beforeEach(() => {
  intents.clear();
  localStorage.clear();
  fx.bus.length = 0;
  for (const spy of Object.values(fx.toast)) spy.mockReset();
  unionSend = {
    data: { success: true, wallet_after: 1, destination: 'player_wallet' },
    error: null,
  };
  panel = {};
  fx.balances.mockReset().mockResolvedValue({
    clubId: CLUB,
    name: 'Test Club',
    inUnion: true,
    bank: 1000,
    credit: 0,
    promoPot: 0,
    promoFloat: 0,
    hasFloat: true,
  });
  fx.tables.mockReset().mockReturnValue({ data: [], error: null });
  fx.rpc.mockReset().mockImplementation(async (name: string): Promise<Answer> => {
    if (name === 'fn_union_player_directory') return { data: [fish], error: null };
    if (name === 'fn_union_send_to_member') return unionSend;
    if (name === 'fn_club_money_panel') return { data: panel, error: null };
    return { data: [], error: null };
  });
});
afterEach(() => {
  cleanup();
  document.body.style.overflow = '';
});

const sheetFor = async (props: Partial<React.ComponentProps<typeof UnionWalletModal>>) => {
  const onClose = vi.fn();
  render(
    <UnionWalletModal
      isOpen
      onClose={onClose}
      unionId={UNION}
      walletKey="chips"
      walletLabel="Union Bank"
      balance={5000}
      {...props}
    />
  );
  fireEvent.click(await screen.findByText('Fish'));
  fireEvent.click(screen.getByRole('button', { name: /send out to fish/i }));
  return onClose;
};
const amount = (value: string) =>
  fireEvent.change(screen.getByPlaceholderText('Amount'), { target: { value } });
const sendPlate = () => screen.getByRole('button', { name: /send to fish/i });

function Where() {
  return <output data-testid="where">{useLocation().pathname}</output>;
}
const cashier = (variant: 'club' | 'union') =>
  render(
    <MemoryRouter>
      <CashierMyWallets
        userId={USER}
        clubId={variant === 'union' ? UNION : CLUB}
        role="owner"
        variant={variant}
        consoleLayout
      />
      <Where />
    </MemoryRouter>
  );

describe('a union wallet opens on the balance its row showed', () => {
  it('hands the rake figure through Rake Treasury, Send Out', async () => {
    panel = {
      authorized: true,
      scope: 'union',
      in_union: true,
      union_id: UNION,
      rake_treasury: 750,
    };
    cashier('union');
    fireEvent.click(await screen.findByRole('button', { name: 'Open Rake Treasury' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Send From This Wallet' }));
    expect(await screen.findByText('750.00 Chips')).toBeInTheDocument();
    expect(screen.queryByText('0.00 Chips')).toBeNull();
  });

  it('shows an unread balance as unavailable and leaves the refusal to the server', async () => {
    await sheetFor({ balance: null });
    amount('100');
    expect(screen.queryByText(/Only Holds/)).toBeNull();
    expect(screen.queryByText(/Would Hold/)).toBeNull();
    expect(sendPlate()).toBeEnabled();
    expect(document.body.textContent).toContain('Unavailable');
  });
});

describe('a send the server suppressed is not reported as sent', () => {
  it('says nothing moved and stays open', async () => {
    unionSend = { data: { success: true, duplicate_suppressed: true }, error: null };
    const onClose = await sheetFor({});
    amount('100');
    fireEvent.click(sendPlate());
    expect(await screen.findByRole('alert')).toHaveTextContent(/^Nothing Moved\./);
    await waitFor(() => expect(fx.toast.warning).toHaveBeenCalled());
    expect(fx.toast.success).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toMatch(/Sent 100/);
  });
});

describe('a union send is measured against the wallet it spends', () => {
  it('lets Promo leave a union bank that holds less, and projects nothing for the bank', async () => {
    await sheetFor({ balance: 10 });
    fireEvent.click(screen.getByRole('button', { name: 'Promo' }));
    amount('100');
    expect(screen.queryByText(/Only Holds/)).toBeNull();
    expect(screen.queryByText(/Would Hold/)).toBeNull();
    expect(screen.getByText('Sending 100 To Fish From The Union Promo Wallet.')).toBeVisible();
    expect(sendPlate()).toBeEnabled();
  });

  it('still caps Chips by the bank that is open', async () => {
    await sheetFor({ balance: 10 });
    amount('100');
    expect(screen.getByRole('alert')).toHaveTextContent('This Wallet Only Holds 10.00.');
    expect(sendPlate()).toBeDisabled();
  });

  it('offers only the kinds fn_union_send_to_member accepts', async () => {
    const dir = 'supabase/migrations/';
    const core = readdirSync(dir)
      .sort()
      .map((file) => readFileSync(dir + file, 'utf8'))
      .filter((sql) =>
        /CREATE OR REPLACE FUNCTION public\.fn_union_send_to_member_zd3core/.test(sql)
      )
      .at(-1)!;
    const accepted = core.match(/if p_kind not in \(([^)]*)\) then/)![1].match(/\w+/g)!;
    await sheetFor({});
    const offered = [
      ...screen.getByRole('group', { name: 'What To Send' }).querySelectorAll('button'),
    ].map((button) => button.textContent!.toLowerCase());
    expect(offered).toEqual(accepted);
  });
});

describe('a later read that fails leaves the player statement standing', () => {
  const row = (n: number) => ({
    id: `tx-${n}`,
    created_at: '2026-12-22T12:00:00Z',
    amount: n,
    transaction_type: 'prize',
    notes: null,
    metadata: null,
    is_reversed: false,
    direction: 'in',
    from_name: `Row ${n}`,
    to_name: 'Me',
  });
  const page = (rows: unknown[], player = 500, total = 60): Answer => ({
    data: {
      authorized: true,
      role: 'player',
      total,
      balances: { player_wallet: player, agent_wallet: 0, promo_wallet: 0 },
      totals: { received: 1, sent: 0, net: 1 },
      rows,
    },
    error: null,
  });
  const range = (from: number, count: number) =>
    Array.from({ length: count }, (_, i) => row(from + i));
  const lines = () => document.querySelectorAll('.cbc-tx').length;
  const figure = () => document.querySelector('.cbc-bank strong');
  const open = () => render(<PlayerWalletModal isOpen onClose={() => {}} clubId={CLUB} />);

  it('keeps 40 rows and the balance when Load More fails, and Retry loads the rest', async () => {
    let answer: Answer = page(range(1, 40));
    fx.rpc.mockImplementation(async (name: string) =>
      name === 'fn_my_wallet_ledger' ? answer : { data: [], error: null }
    );
    open();
    await waitFor(() => expect(lines()).toBe(40));
    answer = { data: null, error: { message: 'offline' } };
    fireEvent.click(screen.getByRole('button', { name: 'Load More' }));
    expect(await screen.findByText('Could Not Load Older Transactions.')).toBeVisible();
    expect(lines()).toBe(40);
    expect(figure()).toHaveTextContent('500');
    answer = page(range(41, 20));
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(lines()).toBe(60));
    expect(screen.queryByText('Could Not Load Older Transactions.')).toBeNull();
  });

  it('refreshes the balance past page one without dropping the pages already read', async () => {
    let answer: Answer = page(range(1, 40));
    fx.rpc.mockImplementation(async (name: string) =>
      name === 'fn_my_wallet_ledger' ? answer : { data: [], error: null }
    );
    open();
    await waitFor(() => expect(lines()).toBe(40));
    answer = page(range(41, 20));
    fireEvent.click(screen.getByRole('button', { name: 'Load More' }));
    await waitFor(() => expect(lines()).toBe(60));
    answer = page([row(0), ...range(1, 39)], 900, 61);
    act(() => fx.bus[0]());
    await waitFor(() => expect(figure()).toHaveTextContent('900'));
    expect(lines()).toBe(61);
  });

  it('offers Retry when the first read fails', async () => {
    let answer: Answer = { data: null, error: { message: 'offline' } };
    fx.rpc.mockImplementation(async (name: string) =>
      name === 'fn_my_wallet_ledger' ? answer : { data: [], error: null }
    );
    open();
    expect(await screen.findByText('Could Not Load Your Wallet')).toBeVisible();
    answer = page(range(1, 3), 500, 3);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(figure()).toHaveTextContent('500'));
  });
});

describe('a failed read of recent sends is not an empty list', () => {
  it('says so and reads again on Retry', async () => {
    let answer: Answer = { data: null, error: { message: 'offline' } };
    fx.rpc.mockImplementation(async (name: string) =>
      name === 'fn_agent_wallet_reversible' ? answer : { data: [], error: null }
    );
    render(
      <WalletCashierModal
        isOpen
        onClose={() => {}}
        clubId={CLUB}
        role="agent"
        walletType="agent_wallet"
      />
    );
    fireEvent.click(await screen.findByRole('tab', { name: 'Claim Back' }));
    expect(await screen.findByText('Could Not Read Your Recent Sends.')).toBeVisible();
    expect(screen.queryByText(/Nothing To Claim Back/)).toBeNull();
    answer = { data: [], error: null };
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText(/Nothing To Claim Back/)).toBeVisible();
  });
});

describe('a standalone club opens its own jackpot, never a union panel', () => {
  it('opens the live Bad Beat Jackpot modal instead of the removed jackpot page', async () => {
    panel = {
      authorized: true,
      scope: 'club',
      in_union: false,
      union_id: null,
      club_treasury: 10,
      bbj: { main: 5, backup: 7, pool_id: 'p' },
    };
    cashier('club');
    fireEvent.click(await screen.findByRole('button', { name: 'Open BBJ Backup Wallet' }));
    expect(await screen.findByRole('dialog', { name: 'Bad Beat Jackpot' })).toBeVisible();
    expect(screen.getByTestId('where')).not.toHaveTextContent(`/clubs/${CLUB}/jackpot`);
  });
});

describe('an unread Spin Reserve is not an empty one', () => {
  const EMPTY = /Nothing Has Moved Through This Wallet Yet/;
  const reserve = () =>
    render(
      <UnionWalletModal
        isOpen
        onClose={() => {}}
        unionId={UNION}
        walletKey="spin_reserve"
        walletLabel="Spins Treasury"
        balance={10}
      />
    );
  it('says loading, then failed with a Retry, then empty', async () => {
    let answer: (value: unknown) => void = () => {};
    const read = () => new Promise((resolve) => (answer = resolve));
    fx.tables.mockImplementation((table: string) =>
      table === 'union_wallet_transactions' ? read() : { data: [], error: null }
    );
    reserve();
    await act(async () => {});
    expect(screen.queryByText(EMPTY)).toBeNull();
    expect(document.body.textContent).not.toContain('0 Entries');
    await act(async () => answer({ data: null, error: { message: 'offline' } }));
    expect(screen.getByText(/Could Not Load The Spin Reserve Ledger/)).toBeVisible();
    expect(screen.queryByText(EMPTY)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await act(async () => answer({ data: [], error: null }));
    expect(screen.getByText(EMPTY)).toBeVisible();
  });
});

describe('explanations stay behind the question mark', () => {
  it('on the union send sheet', async () => {
    await sheetFor({});
    expect(screen.getByText(/Chips Are Drawn From The Union Bank/)).not.toBeVisible();
    fireEvent.click(screen.getByLabelText('Where Each Send Comes From'));
    await waitFor(() =>
      expect(screen.getByText(/Chips Are Drawn From The Union Bank/)).toBeVisible()
    );
  });
  it('on the agent claim tab', async () => {
    render(
      <WalletCashierModal
        isOpen
        onClose={() => {}}
        clubId={CLUB}
        role="agent"
        walletType="agent_wallet"
      />
    );
    fireEvent.click(await screen.findByRole('tab', { name: 'Claim Back' }));
    expect(await screen.findByText(/Can Be Claimed Back At Any Time/)).not.toBeVisible();
    // A lone "?" says nothing about what it explains: it stands beside its label.
    expect(
      screen.getByLabelText('When Your Own Chips Can Be Claimed').closest('div')
    ).toHaveTextContent(/^Your Own Chips/);
    // The money limit is not an explanation: it stays on screen.
    // The empty list is a second read: wait for it, do not race it.
    expect(await screen.findByText(/Only Sends Made In The Last Ten Minutes/)).toBeVisible();
  });
  it('on the diamond transfer', () => {
    render(<DiamondWalletTransfer userId={USER} initiallyOpen onComplete={() => {}} />);
    expect(screen.getByText(/Send To An Accepted Friend/)).not.toBeVisible();
    expect(screen.getByLabelText('Who Can Receive Diamonds').closest('div')).toHaveTextContent(
      /^Accepted Friends Only/
    );
  });
});
