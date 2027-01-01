import { cashierRecoveryRpc } from './helpers/cashierRecoveryRpc';
import { webcrypto } from 'node:crypto';
/**
 * Audit C2, the Club Bank, Agent Wallet and Promo Wallet cashier
 * (WalletCashierModal), rendered (2026-10-09). Each test names the finding it
 * pins; every one of them fails against the modal as it stood before the fix.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { masterBus } from '../src/core/MasterBus';

type Answer = { data: unknown; error: unknown };

const fx = vi.hoisted(() => ({
  club: {
    name: 'Test Club',
    union_id: null as string | null,
    chip_treasury: 1000,
    promo_balance: 0,
  },
  agentRow: null as Record<string, unknown> | null,
  members: [] as Array<{ data: unknown; error: unknown }>,
  sends: [] as Array<
    Promise<{ data: unknown; error: unknown }> | { data: unknown; error: unknown }
  >,
  ledgers: [] as Array<{ data: unknown; error: unknown }>,
  calls: [] as Array<{ fn: string; args: Record<string, unknown> }>,
  ownerClaimReply: null as Answer | null,
  /** Answers handed out one per claim call, before ownerClaimReply. */
  ownerClaimReplies: [] as Answer[],
  /** What the holder's wallets hold, per read. Null keeps the default fixture. */
  walletBalances: null as (() => Answer | Promise<Answer>) | null,
  ownerClaimsReply: null as Answer | (() => Answer) | null,
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
  blobs: [] as Blob[],
}));

vi.mock('../src/hooks/useAuthUser', () => ({
  useAuthUser: () => ({ user: { id: '11111111-1111-4111-8111-111111111111' } }),
}));
vi.mock('../src/components/common/Toast', () => ({ useToast: () => fx.toast }));
vi.mock('../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../src/core/MasterBus', () => ({
  masterBus: { emit: vi.fn(), subscribe: vi.fn(() => () => {}) },
}));
vi.mock('../src/components/wallet/ChipMintModal', () => ({
  default: (props: { isOpen: boolean; onClose: () => void }) =>
    props.isOpen ? (
      <div data-testid="chip-mint">
        <button type="button">Mint Amount</button>
        <button type="button" onClick={props.onClose}>
          Close The Mint
        </button>
      </div>
    ) : null,
}));
vi.mock('../src/utils/downloadCsv', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/utils/downloadCsv')>()),
  downloadBlob: (_name: string, blob: Blob) => {
    fx.blobs.push(blob);
    return true;
  },
}));
const recoveries = cashierRecoveryRpc();

vi.mock('../src/lib/supabase', () => ({
  supabase: {
    from: (table: string) => {
      const builder: Record<string, unknown> = {};
      for (const method of ['select', 'eq', 'abortSignal']) builder[method] = () => builder;
      builder.maybeSingle = async () => ({
        error: null,
        data:
          table === 'clubs'
            ? { id: '22222222-2222-4222-8222-222222222222', ...fx.club }
            : table === 'agents'
              ? fx.agentRow
              : null,
      });
      return builder;
    },
    rpc: (fn: string, args: Record<string, unknown>) => {
      fx.calls.push({ fn, args });
      const recovery = recoveries.answer(fn, args);
      if (recovery) return Promise.resolve(recovery);
      /* UPDATED 2026-10-09 (launch audit S-07): the cashier reads the Club Bank
         and the promo pot through the role-checked fn_club_money_panel (with
         an abort signal), never through a direct clubs select. The fixture
         club is served through it, unchanged. */
      if (fn === 'fn_cashier_mint_scope')
        return Promise.resolve({ data: fx.club.union_id ? null : 'club', error: null });
      if (fn === 'fn_club_money_panel') {
        const answer = Promise.resolve({
          data: {
            authorized: true,
            scope: 'club',
            club_id: args.p_club_id,
            club_name: fx.club.name,
            in_union: fx.club.union_id !== null,
            union_id: fx.club.union_id,
            club_treasury: fx.club.chip_treasury,
            club_promo_wallet: fx.club.promo_balance,
          },
          error: null,
        });
        return Object.assign(answer, { abortSignal: () => answer });
      }
      if (fn === 'fn_owner_claim_wallet_search')
        return Promise.resolve({
          data:
            args.p_query === 'archived'
              ? [
                  {
                    user_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa01',
                    alias: 'Archived Member',
                    display_name: 'Private Profile Name',
                    username: 'archived',
                    player_number: '900004',
                    role: 'player',
                    status: 'departed',
                    player_wallet: 0,
                  },
                ]
              : [],
          error: null,
        });
      if (fn === 'fn_cashier_recipient_wallet_balances' && fx.walletBalances)
        return Promise.resolve(fx.walletBalances());
      if (fn === 'fn_club_wallet_claim_back')
        return Promise.resolve({ data: { success: true }, error: null });
      if (fn === 'fn_cashier_recipient_wallet_balances')
        return Promise.resolve({
          data: [
            { user_id: P1, player_wallet: 5, agent_wallet: null, promo_wallet: null },
            {
              user_id: OWNER,
              player_wallet: 5,
              member_promo_wallet: 5,
              agent_wallet: 0,
              promo_wallet: 0,
            },
          ],
          error: null,
        });
      if (fn === 'fn_cancel_owner_wallet_claim')
        return Promise.resolve({ data: { success: true, status: 'cancelled' }, error: null });
      if (fn === 'fn_owner_wallet_claims') {
        if (typeof fx.ownerClaimsReply === 'function')
          return Promise.resolve(fx.ownerClaimsReply());
        if (fx.ownerClaimsReply) return Promise.resolve(fx.ownerClaimsReply);
        return Promise.resolve({ data: [], error: null });
      }
      if (fn === 'fn_owner_wallet_claim_back')
        return Promise.resolve(
          fx.ownerClaimReplies.shift() ??
            fx.ownerClaimReply ?? {
              data: { success: true, collected_amount: 5, outstanding_amount: 15 },
              error: null,
            }
        );
      if (fn === 'fn_club_cashier_members') {
        return Promise.resolve(fx.members.length > 1 ? fx.members.shift() : fx.members[0]);
      }
      if (fn === 'fn_club_bank_ledger') {
        return Promise.resolve(fx.ledgers.length > 1 ? fx.ledgers.shift() : fx.ledgers[0]);
      }
      if (
        fn === 'fn_agent_wallet_send' ||
        fn === 'fn_club_bank_send' ||
        fn === 'fn_promo_wallet_send' ||
        fn === 'fn_club_promo_wallet_send'
      ) {
        const next = fx.sends.shift();
        return Promise.resolve(next ?? { data: { success: true }, error: null });
      }
      return Promise.resolve({ data: [], error: null });
    },
    channel: () => {
      const channel = { on: () => channel, subscribe: () => channel };
      return channel;
    },
    removeChannel: vi.fn(),
  },
}));

import WalletCashierModal from '../src/components/wallet/WalletCashierModal';

const CLUB = '22222222-2222-4222-8222-222222222222';
const OWNER = '11111111-1111-4111-8111-111111111111';
const P1 = '44444444-4444-4444-8444-444444444444';
const P2 = '55555555-5555-4555-8555-555555555555';
const kingfish = {
  user_id: P1,
  role: 'player',
  name: 'kingfish',
  username: 'kf',
  player_number: '1234',
  avatar_url: '',
  chip_balance: 5,
};
const sends = (fn: string) => fx.calls.filter((c) => c.fn === fn);

function openCashier(props: Partial<React.ComponentProps<typeof WalletCashierModal>> = {}) {
  const onClose = vi.fn();
  const view = render(
    <WalletCashierModal isOpen onClose={onClose} clubId={CLUB} role="owner" {...props} />
  );
  return { onClose, view };
}
async function pick(name: RegExp) {
  fireEvent.click(await screen.findByRole('button', { name }));
}
/** The Club Bank opens on the Agent Wallet destination; a player is sent to on Player Wallet. */
async function toPlayerWallet() {
  fireEvent.click(await screen.findByRole('button', { name: 'Player Wallet' }));
}
function typeAmount(value: string) {
  fireEvent.change(screen.getByLabelText('Chips To Send'), { target: { value } });
}
const plate = (name: string | RegExp) => screen.getByRole('button', { name });
const bankFigure = () => document.querySelector('.cbc-bank strong');

beforeEach(() => {
  recoveries.clear();
  localStorage.clear();
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: webcrypto });
  fx.club = { name: 'Test Club', union_id: null, chip_treasury: 1000, promo_balance: 0 };
  fx.agentRow = null;
  fx.members = [{ data: [kingfish], error: null }];
  fx.sends = [];
  fx.ledgers = [{ data: { authorized: true, total: 0, types: [], rows: [] }, error: null }];
  fx.calls = [];
  fx.ownerClaimReply = null;
  fx.ownerClaimReplies = [];
  fx.walletBalances = null;
  fx.ownerClaimsReply = null;
  fx.blobs = [];
  fx.toast.success.mockClear();
  fx.toast.error.mockClear();
  fx.toast.warning.mockClear();
  fx.toast.info.mockClear();
  vi.mocked(masterBus.emit).mockClear();
});
afterEach(() => {
  cleanup();
});

describe('C2-1: the Agent Wallet spends funded chips only', () => {
  it('refuses 50 from an empty wallet even with a 100 chip tracking line', async () => {
    fx.agentRow = {
      agent_wallet_balance: 0,
      promo_wallet_balance: 0,
      is_prepaid: false,
      credit_limit: 100,
      credit_used: 0,
    };
    await act(async () => {
      openCashier({ role: 'agent', walletType: 'agent_wallet' });
    });
    await pick(/Kingfish/);
    typeAmount('50');
    expect(await screen.findByText(/The Wallet Only Holds 0.00 Chips/)).toBeTruthy();
    expect(plate('Send Chips')).toBeDisabled();
    fireEvent.click(plate('Send Chips'));
    expect(sends('fn_agent_wallet_send')).toHaveLength(0);
    expect(screen.queryByText(/Drawn From Your Credit Line/)).toBeNull();
  });

  it('refuses an amount beyond the wallet regardless of the tracking line', async () => {
    fx.agentRow = {
      agent_wallet_balance: 0,
      promo_wallet_balance: 0,
      is_prepaid: false,
      credit_limit: 100,
      credit_used: 0,
    };
    openCashier({ role: 'agent', walletType: 'agent_wallet' });
    await pick(/Kingfish/);
    typeAmount('101');
    expect(await screen.findByText(/The Wallet Only Holds 0\.00 Chips/)).toBeTruthy();
    expect(plate('Send Chips')).toBeDisabled();
  });
});

describe('C2-3: the corner X cannot close the cashier with a send in flight', () => {
  it('offers no working X while the send is pending', async () => {
    let settle!: (answer: Answer) => void;
    fx.sends = [new Promise<Answer>((resolve) => (settle = resolve))];
    const { onClose } = openCashier({ walletType: 'club_bank' });
    await toPlayerWallet();
    await pick(/Kingfish/);
    typeAmount('10');
    await waitFor(() => expect(plate('Confirm')).not.toBeDisabled());
    fireEvent.click(plate('Confirm'));
    await waitFor(() => expect(sends('fn_club_bank_send')).toHaveLength(1));
    const x = document.querySelector('[data-testid="sc-close"]');
    if (x) fireEvent.click(x);
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => settle({ data: { success: true }, error: null }));
  });
});

describe('C2-4: with the Chip Mint open, the cashier behind it does not close', () => {
  it('ignores Escape and a tap on its own backdrop while the mint is up', async () => {
    const { onClose } = openCashier({ walletType: 'club_bank' });
    fireEvent.click(await screen.findByRole('button', { name: 'Mint Chips Into The Club Bank' }));
    expect(await screen.findByTestId('chip-mint')).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(document.querySelector('.cbc-overlay') as Element);
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByTestId('chip-mint')).toBeTruthy();
  });
});

describe('C2-5: the reason is part of the retry key', () => {
  it('a reason edited after a refusal is a new operation with a new key', async () => {
    fx.sends = [{ data: { success: false, error: 'Refused For Test' }, error: null }];
    openCashier({ walletType: 'club_bank' });
    await toPlayerWallet();
    await pick(/Kingfish/);
    typeAmount('10');
    await waitFor(() => expect(plate('Confirm')).not.toBeDisabled());
    fireEvent.click(plate('Confirm'));
    await waitFor(() => expect(fx.toast.error).toHaveBeenCalled());
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Weekly Float' } });
    await waitFor(() => expect(plate('Confirm')).not.toBeDisabled());
    fireEvent.click(plate('Confirm'));
    await waitFor(() => expect(sends('fn_club_bank_send')).toHaveLength(2));
    const [first, second] = sends('fn_club_bank_send');
    expect(second.args.p_reason).toBe('Weekly Float');
    expect(second.args.p_op_id).not.toBe(first.args.p_op_id);
  });
});

describe('the sheet says what the send is (2026-12-24)', () => {
  const kind = () => screen.queryByTestId('send-kind')?.textContent ?? null;
  it('Club Bank to a Player Wallet is a deposit, and says nothing for an Agent Wallet', async () => {
    openCashier({ walletType: 'club_bank' });
    await toPlayerWallet();
    expect(kind()).toBeNull();
    await pick(/Kingfish/);
    expect(kind()).toBe('Counts As A Deposit. Sending Free Chips? Use The Promo Wallet.');
  });
  it('a promo wallet sends free chips', async () => {
    fx.agentRow = { agent_wallet_balance: 0, promo_wallet_balance: 40, is_prepaid: true };
    openCashier({ role: 'agent', walletType: 'promo_wallet' });
    await toPlayerWallet();
    await pick(/Kingfish/);
    expect(kind()).toBe(
      'Free Chips. The Player Can Play Them Now And Cash Them Out After 4x In Fees.'
    );
  });
});

describe('a send is one tap (Dan 2026-12-31)', () => {
  it('an agent wallet send of half the wallet goes out on the first tap, with no second question', async () => {
    fx.agentRow = { agent_wallet_balance: 40, promo_wallet_balance: 0, is_prepaid: true };
    openCashier({ role: 'agent', walletType: 'agent_wallet' });
    await pick(/Kingfish/);
    typeAmount('20');
    await waitFor(() => expect(plate('Send Chips')).not.toBeDisabled());
    fireEvent.click(plate('Send Chips'));
    await waitFor(() => expect(sends('fn_agent_wallet_send')).toHaveLength(1));
    expect(sends('fn_agent_wallet_send')[0].args).toMatchObject({ p_amount: 20 });
    expect(screen.queryByRole('button', { name: 'Yes, Send It' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Go Back' })).toBeNull();
    expect(screen.queryByText(/Percent Of Your Agent Wallet/)).toBeNull();
  });
});

describe('C2-15: a roster that failed to load is not an empty club', () => {
  it('says the list could not be loaded, and Retry reads it again', async () => {
    fx.members = [
      { data: null, error: { message: 'Network Request Failed' } },
      { data: [kingfish], error: null },
    ];
    openCashier({ walletType: 'club_bank' });
    expect(await screen.findByText('The Member List Could Not Be Loaded.')).toBeTruthy();
    expect(screen.queryByText('No Members In This Club Yet.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await toPlayerWallet();
    expect(await screen.findByRole('button', { name: /Kingfish/ })).toBeTruthy();
  });
});

describe('C2-16: the ledger export cannot carry a spreadsheet formula', () => {
  it('neutralises a cell that begins with = + - or @', async () => {
    fx.ledgers = [
      {
        data: {
          authorized: true,
          total: 1,
          types: [],
          totals: { into_bank: 0, out_of_bank: 10, net: -10 },
          rows: [
            {
              id: 'r1',
              created_at: '2026-10-09T10:00:00Z',
              amount: 10,
              transaction_type: 'club_bank_send',
              notes: '=HYPERLINK("http://x","y")',
              balance_after: 990,
              from_name: '@evil',
              to_name: '+cmd',
              metadata: { destination: 'player_wallet' },
              is_reversed: false,
              reversible: false,
            },
          ],
        },
        error: null,
      },
    ];
    openCashier({ walletType: 'club_bank' });
    fireEvent.click(await screen.findByRole('tab', { name: 'Transaction Ledger' }));
    const exportButton = await screen.findByRole('button', { name: 'Export CSV' });
    await waitFor(() => expect(exportButton).not.toBeDisabled());
    fireEvent.click(exportButton);
    expect(fx.blobs).toHaveLength(1);
    const csv = await fx.blobs[0].text();
    expect(csv).toContain(`'=HYPERLINK`);
    expect(csv).toContain(`'@evil`);
    expect(csv).toContain(`'+cmd`);
    expect(csv).not.toMatch(/(^|,)"?=HYPERLINK/m);
  });
});

describe('C2-17: the modal, item by item', () => {
  it('renders into <body>, clear of <main> and its isolated stacking context', async () => {
    const { view } = openCashier({ walletType: 'club_bank' });
    await screen.findByRole('dialog');
    const overlay = document.querySelector('.cbc-overlay');
    expect(overlay?.parentElement).toBe(document.body);
    expect(view.container.contains(overlay)).toBe(false);
  });

  it('prints exact wallet amounts below one million', async () => {
    fx.club = { ...fx.club, chip_treasury: 12500.5 };
    openCashier({ walletType: 'club_bank' });
    await waitFor(() => expect(bankFigure()).toHaveTextContent('12,500.50'));
  });

  it('reads a missing agents row as an empty wallet, not an unknown one', async () => {
    fx.agentRow = null;
    openCashier({ role: 'agent', walletType: 'agent_wallet' });
    /* UPDATED 2026-10-09 (merged with launch audit D-16): the empty wallet is
       said in words where the figure prints, "No Agent Float Yet", never
       "Unavailable" or "..." (unknown), and it still spends nothing. */
    await waitFor(() => expect(bankFigure()?.textContent).toBe('No Agent Float Yet'));
    expect(document.body.textContent).not.toContain('Unavailable');
  });

  it('never names a member by a slice of their internal id', async () => {
    fx.members = [{ data: [{ ...kingfish, name: null, username: '' }], error: null }];
    openCashier({ walletType: 'club_bank' });
    await toPlayerWallet();
    expect(await screen.findByText('Unnamed Member')).toBeTruthy();
    expect(screen.queryByText(/Member 44444444/)).toBeNull();
  });

  it('title-cases the recipient in the receipt', async () => {
    openCashier({ walletType: 'club_bank' });
    await toPlayerWallet();
    await pick(/Kingfish/);
    typeAmount('10');
    await waitFor(() => expect(plate('Confirm')).not.toBeDisabled());
    fireEvent.click(plate('Confirm'));
    await waitFor(() => expect(fx.toast.success).toHaveBeenCalled());
    expect(fx.toast.success.mock.calls[0][0]).toContain('To Kingfish');
  });

  it('a ledger page that overlaps the last one adds no duplicate rows', async () => {
    const row = (id: string) => ({
      id,
      created_at: '2026-10-09T10:00:00Z',
      amount: 10,
      transaction_type: 'club_bank_send',
      notes: null,
      balance_after: 990,
      from_name: 'Club Bank',
      to_name: 'Kingfish',
      metadata: null,
      is_reversed: false,
      reversible: false,
    });
    fx.ledgers = [
      {
        data: { authorized: true, total: 5, types: [], rows: ['r1', 'r2', 'r3'].map(row) },
        error: null,
      },
      // A row landed between the two reads, so the next offset page starts one early.
      {
        data: { authorized: true, total: 6, types: [], rows: ['r3', 'r4', 'r5'].map(row) },
        error: null,
      },
    ];
    openCashier({ walletType: 'club_bank' });
    fireEvent.click(await screen.findByRole('tab', { name: 'Transaction Ledger' }));
    await waitFor(() => expect(document.querySelectorAll('.cbc-tx')).toHaveLength(3));
    fireEvent.click(screen.getByRole('button', { name: 'Load More' }));
    await waitFor(() => expect(sends('fn_club_bank_ledger')).toHaveLength(2));
    await waitFor(() => expect(document.querySelectorAll('.cbc-tx')).toHaveLength(5));
  });

  it('takes keyboard focus on open, keeps Tab inside, and gives it back on close', async () => {
    const opener = document.createElement('button');
    opener.textContent = 'Open The Cashier';
    document.body.appendChild(opener);
    opener.focus();
    const onClose = vi.fn();
    const view = render(
      <WalletCashierModal
        isOpen
        onClose={onClose}
        clubId={CLUB}
        role="owner"
        walletType="club_bank"
      />
    );
    await screen.findByRole('button', { name: 'Player Wallet' });
    const panel = document.querySelector('.cbc-panel') as HTMLElement;
    await waitFor(() => expect(panel.contains(document.activeElement)).toBe(true));
    // The same selector the modal cycles through.
    const focusables = Array.from(
      panel.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]):not([tabindex="-1"]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )
    );
    focusables[focusables.length - 1].focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(document.activeElement).toBe(focusables[0]);
    view.rerender(
      <WalletCashierModal
        isOpen={false}
        onClose={onClose}
        clubId={CLUB}
        role="owner"
        walletType="club_bank"
      />
    );
    await waitFor(() => expect(document.activeElement).toBe(opener));
    opener.remove();
  });
});

describe('the confirm box is gone (Dan 2026-12-31)', () => {
  it('a Club Bank send of a quarter of the bank goes out on the first tap', async () => {
    openCashier({ walletType: 'club_bank' });
    await toPlayerWallet();
    await pick(/Kingfish/);
    typeAmount('250');
    await waitFor(() => expect(plate('Confirm')).not.toBeDisabled());
    fireEvent.click(plate('Confirm'));
    await waitFor(() => expect(sends('fn_club_bank_send')).toHaveLength(1));
    expect(sends('fn_club_bank_send')[0].args).toMatchObject({ p_amount: 250 });
    expect(screen.queryByRole('button', { name: 'Yes, Send It' })).toBeNull();
    expect(screen.queryByText(/Percent Of The Club Bank/)).toBeNull();
  });
});

describe('The Sender Chooses The Recipient Wallet', () => {
  it('drops the self-only Promo destination when changing recipients', async () => {
    fx.agentRow = { agent_wallet_balance: 1000, is_prepaid: true, credit_used: 0 };
    fx.members = [
      {
        data: [
          {
            ...kingfish,
            name: 'Self',
            user_id: '11111111-1111-4111-8111-111111111111',
            role: 'agent',
          },
          { ...kingfish, role: 'agent' },
        ],
        error: null,
      },
    ];
    openCashier({ role: 'agent', walletType: 'agent_wallet' });
    const own = await screen.findByRole('button', { name: 'To My Player Wallet' });
    await waitFor(() => expect(own).toBeEnabled());
    fireEvent.click(own);
    fireEvent.change(screen.getByRole('combobox', { name: 'Send Into' }), {
      target: { value: 'promo_wallet' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Change Recipient' }));
    await pick(/Kingfish/);
    typeAmount('1');
    await waitFor(() => expect(plate('Send Chips')).toBeEnabled());
    fireEvent.click(plate('Send Chips'));
    await waitFor(() => expect(sends('fn_agent_wallet_send')).toHaveLength(1));
    expect(sends('fn_agent_wallet_send')[0].args.p_destination).toBe('player_wallet');
  });

  it.each(['owner', 'co_owner', 'super_agent', 'agent', 'sub_agent'])(
    'sends to the player wallet of a %s without replacing the selection',
    async (role) => {
      fx.agentRow = { agent_wallet_balance: 1000, is_prepaid: true, credit_used: 0 };
      fx.members = [{ data: [{ ...kingfish, role }], error: null }];
      openCashier({ role: 'owner', walletType: 'agent_wallet' });
      await pick(/Kingfish/);
      // Picking opens the player's card (2026-10-19); the wallet is chosen on it.
      fireEvent.change(screen.getByRole('combobox', { name: 'Send Into' }), {
        target: { value: 'player_wallet' },
      });
      typeAmount('5');
      await waitFor(() => expect(plate('Send Chips')).not.toBeDisabled());
      fireEvent.click(plate('Send Chips'));
      await waitFor(() => expect(sends('fn_agent_wallet_send')).toHaveLength(1));
      expect(sends('fn_agent_wallet_send')[0].args.p_destination).toBe('player_wallet');
    }
  );

  it.each(['player_wallet', 'agent_wallet'])(
    'funds the owner self from the club bank into %s',
    async (destination) => {
      fx.members = [
        {
          data: [{ ...kingfish, user_id: '11111111-1111-4111-8111-111111111111', role: 'owner' }],
          error: null,
        },
      ];
      openCashier({ role: 'owner', walletType: 'club_bank' });
      if (destination === 'player_wallet') await toPlayerWallet();
      await pick(/Kingfish/);
      typeAmount('5');
      await waitFor(() => expect(plate('Confirm')).not.toBeDisabled());
      fireEvent.click(plate('Confirm'));
      await waitFor(() => expect(sends('fn_club_bank_send')).toHaveLength(1));
      expect(sends('fn_club_bank_send')[0].args).toMatchObject({
        p_to_user_id: '11111111-1111-4111-8111-111111111111',
        p_destination: destination,
      });
    }
  );
});

describe('The Main Bank Never Fails Silently', () => {
  it('shows a definitive bank refusal inside the cashier', async () => {
    fx.members = [{ data: [{ ...kingfish, role: 'agent' }], error: null }];
    fx.sends = [
      { data: { success: false, error: 'Recipient Wallet Is Unavailable' }, error: null },
    ];
    openCashier({ role: 'owner', walletType: 'club_bank' });
    await pick(/Kingfish/);
    typeAmount('5');
    await waitFor(() => expect(plate('Confirm')).not.toBeDisabled());
    fireEvent.click(plate('Confirm'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Recipient Wallet Is Unavailable');
    expect(fx.toast.success).not.toHaveBeenCalled();
    expect(sends('fn_club_bank_send')[0].args.p_destination).toBe('agent_wallet');
  });
});

describe('Club Bank funding follows the selected account', () => {
  it.each([
    ['agent_wallet', 'fn_agent_wallet_send'],
    ['promo_wallet', 'fn_club_promo_wallet_send'],
  ])('uses %s for the spend and keeps the bank ledger', async (source, rpc) => {
    fx.agentRow = { agent_wallet_balance: 1000, promo_wallet_balance: 80, is_prepaid: true };
    fx.club.promo_balance = 6000;
    fx.members = [{ data: [{ ...kingfish, role: 'agent' }], error: null }];
    openCashier({ walletType: 'club_bank' });
    await pick(/Kingfish/);
    typeAmount('5');
    const sourceSelect = screen.getByRole('combobox', { name: 'Send From' });
    fireEvent.change(sourceSelect, { target: { value: source } });
    await waitFor(() => expect(plate('Confirm')).toBeEnabled());
    expect(screen.getByRole('textbox', { name: 'Chips To Send' })).toHaveValue('5');
    expect(screen.getByRole('tab', { name: 'Transaction Ledger' })).toBeInTheDocument();
    const face = screen.getByRole('region', { name: 'Selected Player' });
    if (source === 'promo_wallet') {
      expect(face).toHaveTextContent('Promo Wallet');
      expect(face).toHaveTextContent('80.00');
    }
    fireEvent.click(plate('Confirm'));
    await waitFor(() => expect(sends(rpc)).toHaveLength(1));
    expect(sends(rpc)[0].args).toMatchObject({ p_amount: 5, p_destination: 'agent_wallet' });
    expect(sends('fn_club_bank_send')).toHaveLength(0);
  });
});

describe('Agent Own Player Funding With Full Browser Storage', () => {
  it('discovers the agent and sends to their own player wallet despite quota failure', async () => {
    fx.agentRow = { agent_wallet_balance: 1000, is_prepaid: true, credit_used: 0 };
    fx.members = [
      {
        data: [{ ...kingfish, user_id: '11111111-1111-4111-8111-111111111111', role: 'agent' }],
        error: null,
      },
    ];
    const write = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('Full', 'QuotaExceededError');
    });
    try {
      openCashier({ role: 'agent', walletType: 'agent_wallet' });
      await pick(/Kingfish/);
      typeAmount('5');
      await waitFor(() => expect(plate('Send Chips')).not.toBeDisabled());
      fireEvent.click(plate('Send Chips'));
      await waitFor(() => expect(sends('fn_agent_wallet_send')).toHaveLength(1));
      expect(sends('fn_agent_wallet_send')[0].args).toMatchObject({
        p_to_user_id: '11111111-1111-4111-8111-111111111111',
        p_destination: 'player_wallet',
        p_amount: 5,
      });
      await waitFor(() => expect(fx.toast.success).toHaveBeenCalled());
    } finally {
      write.mockRestore();
    }
  });
});

it.each(
  ['super_agent', 'agent', 'sub_agent'].flatMap((role) =>
    ['0.01', '1.13'].flatMap((amount) => [
      [role, amount, 'player_wallet'],
      [role, amount, 'promo_wallet'],
    ])
  )
)('%s moves %s own agent chips to their %s without rounding', async (role, amount, wallet) => {
  fx.agentRow = { agent_wallet_balance: 1000, is_prepaid: true, credit_used: 0 };
  fx.members = [
    { data: [{ ...kingfish, user_id: '11111111-1111-4111-8111-111111111111', role }], error: null },
  ];
  openCashier({ role, walletType: 'agent_wallet' });
  const ownEntry = await screen.findByRole('button', { name: 'To My Player Wallet' });
  await waitFor(() => expect(ownEntry).toBeEnabled());
  fireEvent.click(ownEntry);
  fireEvent.change(screen.getByRole('combobox', { name: 'Send Into' }), {
    target: { value: wallet },
  });
  typeAmount(amount);
  await waitFor(() => expect(plate('Send Chips')).toBeEnabled());
  fireEvent.click(plate('Send Chips'));
  await waitFor(() => expect(sends('fn_agent_wallet_send')).toHaveLength(1));
  expect(sends('fn_agent_wallet_send')[0].args).toMatchObject({
    p_amount: Number(amount),
    p_destination: wallet,
    p_to_user_id: '11111111-1111-4111-8111-111111111111',
  });
  await waitFor(() =>
    expect(fx.toast.success.mock.calls.at(-1)?.[0]).toContain(`Sent ${amount} Chips`)
  );
});

describe('Promo downline seven day allowance', () => {
  it.each(['super_agent', 'agent', 'sub_agent'])(
    'shows the shared allowance for %s promo sends',
    async (role) => {
      fx.agentRow = { agent_wallet_balance: 100, promo_wallet_balance: 100 };
      await act(async () => {
        openCashier({ role, walletType: 'promo_wallet' });
      });
      expect(screen.getByText(/Each Downline Can Receive 50 Promo Chips Total/)).toBeTruthy();
    }
  );
  it('does not impose the agent allowance on the club owner pot', async () => {
    await act(async () => {
      openCashier({ role: 'owner', walletType: 'promo_wallet' });
    });
    expect(screen.queryByText(/Each Downline Can Receive 50 Promo Chips Total/)).toBeNull();
  });
});

const OPEN_CLAIM_OP = 'e87426b1-aff2-4cb9-a607-23dc72570a44';
const claimAmount = (value: string) =>
  fireEvent.change(screen.getByLabelText('Chips To Claim Back'), { target: { value } });
const waitBox = (wallet: string) =>
  screen.queryByRole('checkbox', {
    name: `Also Take The Rest When Chips Return To Their ${wallet}`,
  });
const balances = (row: Record<string, unknown>) => () => ({
  data: [{ user_id: P1, ...row }],
  error: null,
});

describe('owner claim entry points', () => {
  it('lets an owner claim back from their own promo balance, and waits for the shortfall only when asked', async () => {
    fx.members = [
      { data: [{ ...kingfish, name: 'My Account', role: 'owner', user_id: OWNER }], error: null },
    ];
    openCashier({ walletType: 'agent_wallet' });
    fireEvent.click(await screen.findByRole('tab', { name: 'Claim Back' }));
    await pick(/my account/i);
    const source = screen.getByRole('combobox', { name: 'Claim From' });
    const destination = screen.getByRole('combobox', { name: 'Claim Into' });
    expect(within(destination).queryByRole('option', { name: 'My Player Wallet' })).toBeNull();
    fireEvent.change(source, { target: { value: 'member_promo_wallet' } });
    expect(destination).toHaveValue('club_promo_wallet');
    claimAmount('20');
    await waitFor(() => expect(plate('Confirm')).toBeEnabled());
    // Off by default: the 15 the wallet does not hold is not left waiting.
    const box = waitBox('Member Promo Wallet');
    expect(box).not.toBeNull();
    expect(box).not.toBeChecked();
    fireEvent.click(box!);
    fireEvent.click(plate('Confirm'));
    await waitFor(() => expect(sends('fn_owner_wallet_claim_back')).toHaveLength(1));
    expect(screen.queryByRole('button', { name: 'Yes, Claim It' })).toBeNull();
    expect(sends('fn_owner_wallet_claim_back')[0].args).toMatchObject({
      p_from_user_id: OWNER,
      p_source: 'member_promo_wallet',
      p_destination: 'club_promo_wallet',
      p_amount: 20,
    });
    expect(sends('fn_club_wallet_claim_back')).toHaveLength(0);
    // The owner asked for the rest to wait, so it is not released.
    expect(sends('fn_cancel_owner_wallet_claim')).toHaveLength(0);
    await waitFor(() =>
      expect(fx.toast.success).toHaveBeenCalledWith(
        expect.stringMatching(/Collected 5.+15 Remains Due/),
        undefined,
        undefined,
        expect.any(String)
      )
    );
  });
  it('finds a departed member outside the active cashier roster', async () => {
    openCashier({ walletType: 'agent_wallet' });
    fireEvent.click(await screen.findByRole('tab', { name: 'Claim Back' }));
    fireEvent.change(screen.getByLabelText('Search Recipients'), { target: { value: 'archived' } });
    fireEvent.click(await screen.findByRole('button', { name: /Archived Member/ }));
    expect(screen.queryByText('Private Profile Name')).toBeNull();
    expect(screen.getByRole('combobox', { name: 'Claim From' })).toHaveValue('player_wallet');
    expect(sends('fn_owner_claim_wallet_search')[0].args).toEqual({
      p_club_id: CLUB,
      p_query: 'archived',
    });
  });
  it('reads, releases and refreshes an outstanding claim without reclaiming an installment twice', async () => {
    fx.ownerClaimsReply = () => {
      const cancelled = fx.calls.some((call) => call.fn === 'fn_cancel_owner_wallet_claim');
      return {
        data: [
          {
            op_id: OPEN_CLAIM_OP,
            club_id: CLUB,
            holder_id: P1,
            source: 'player_wallet',
            destination: 'club_bank',
            requested_amount: 20,
            collected_amount: 5,
            outstanding_amount: cancelled ? 0 : 15,
            cancelled_amount: cancelled ? 15 : 0,
            opened_at: '2026-12-06T04:00:00Z',
            status: cancelled ? 'cancelled' : 'partially_collected',
          },
        ],
        error: null,
      };
    };
    openCashier({ walletType: 'agent_wallet' });
    fireEvent.click(await screen.findByRole('tab', { name: 'Claim Back' }));
    const toggle = await screen.findByRole('button', {
      name: /Pending And Recent Claims \(1 Active · 15 Remaining\)/,
    });
    fireEvent.click(toggle);
    fireEvent.click(await screen.findByRole('button', { name: 'Release Remaining 15' }));
    await screen.findByText('Released 15');
    expect(
      screen.getByRole('group', { name: 'Requested 20 · Collected 5 · Outstanding 0' })
    ).toBeInTheDocument();
    expect(sends('fn_cancel_owner_wallet_claim')).toHaveLength(1);
    expect(sends('fn_owner_wallet_claim_back')).toHaveLength(0);
  });
  it('an earlier waiting claim of the owner on the selected wallet never blocks: the form says it is replaced and the button stays live', async () => {
    fx.ownerClaimsReply = () => ({
      data: [
        {
          op_id: OPEN_CLAIM_OP,
          club_id: CLUB,
          holder_id: P1,
          source: 'player_wallet',
          destination: 'agent_wallet',
          requested_amount: 25.58,
          collected_amount: 0,
          outstanding_amount: 25.58,
          cancelled_amount: 0,
          opened_at: '2026-12-12T00:52:18Z',
          status: 'queued',
        },
      ],
      error: null,
    });
    openCashier({ walletType: 'agent_wallet' });
    fireEvent.click(await screen.findByRole('tab', { name: 'Claim Back' }));
    await pick(/kingfish/i);
    expect(
      await screen.findByText(
        'Your Waiting Claim For 25.58 On This Wallet Is Replaced By This One.'
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/Is Already Open On This Wallet/)).toBeNull();
    claimAmount('5');
    // Not disabled by the open claim, and nothing has to be released by hand first.
    await waitFor(() => expect(plate('Confirm')).toBeEnabled());
    expect(sends('fn_cancel_owner_wallet_claim')).toHaveLength(0);
  });
  it('an open_claim_exists answer for the owner own claim is released and the claim is sent again once, in the same tap', async () => {
    const onClose = vi.fn();
    fx.ownerClaimReplies = [
      {
        data: {
          success: false,
          code: 'open_claim_exists',
          error: 'An Active Claim For 25.58 Is Already Open On This Wallet.',
          existing_op_id: OPEN_CLAIM_OP,
          existing_actor_is_caller: true,
        },
        error: null,
      },
      { data: { success: true, collected_amount: 5, outstanding_amount: 0 }, error: null },
    ];
    openCashier({ walletType: 'agent_wallet', onClose });
    fireEvent.click(await screen.findByRole('tab', { name: 'Claim Back' }));
    await pick(/kingfish/i);
    claimAmount('5');
    await waitFor(() => expect(plate('Confirm')).toBeEnabled());
    fireEvent.click(plate('Confirm'));
    await waitFor(() => expect(sends('fn_owner_wallet_claim_back')).toHaveLength(2));
    expect(sends('fn_cancel_owner_wallet_claim')).toHaveLength(1);
    expect(sends('fn_cancel_owner_wallet_claim')[0].args).toEqual({ p_op_id: OPEN_CLAIM_OP });
    const order = fx.calls
      .filter((c) => ['fn_owner_wallet_claim_back', 'fn_cancel_owner_wallet_claim'].includes(c.fn))
      .map((c) => c.fn);
    expect(order).toEqual([
      'fn_owner_wallet_claim_back',
      'fn_cancel_owner_wallet_claim',
      'fn_owner_wallet_claim_back',
    ]);
    for (const call of sends('fn_owner_wallet_claim_back')) {
      expect(call.args).toMatchObject({ p_source: 'player_wallet', p_amount: 5 });
    }
    await waitFor(() =>
      expect(fx.toast.success).toHaveBeenCalledWith(
        expect.stringMatching(
          /Collected 5 Into My Agent Wallet\..*Earlier Waiting Claim Was Replaced/
        ),
        undefined,
        undefined,
        expect.any(String)
      )
    );
    expect(fx.toast.error).not.toHaveBeenCalled();
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    // Once. A second refusal would not loop.
    expect(sends('fn_owner_wallet_claim_back')).toHaveLength(2);
  });
  it('another person open claim still refuses, expands the claims and keeps the cashier open', async () => {
    const onClose = vi.fn();
    let submitted = false;
    fx.ownerClaimReply = {
      data: {
        success: false,
        code: 'open_claim_exists',
        error: 'An Active Claim For 25.58 Is Already Open On This Wallet.',
        existing_op_id: OPEN_CLAIM_OP,
        existing_actor_is_caller: false,
      },
      error: null,
    };
    fx.ownerClaimsReply = () => ({
      data: submitted
        ? [
            {
              op_id: OPEN_CLAIM_OP,
              club_id: CLUB,
              holder_id: P1,
              source: 'player_wallet',
              destination: 'agent_wallet',
              requested_amount: 25.58,
              collected_amount: 0,
              outstanding_amount: 25.58,
              opened_at: '2026-12-12T00:52:18Z',
              status: 'queued',
            },
          ]
        : [],
      error: null,
    });
    openCashier({ walletType: 'agent_wallet', onClose });
    fireEvent.click(await screen.findByRole('tab', { name: 'Claim Back' }));
    await pick(/kingfish/i);
    claimAmount('5');
    await waitFor(() => expect(plate('Confirm')).toBeEnabled());
    submitted = true;
    fireEvent.click(plate('Confirm'));
    expect(await screen.findByText('Active Claim On Selected Wallet')).toBeInTheDocument();
    expect(sends('fn_owner_wallet_claim_back')).toHaveLength(1);
    expect(sends('fn_cancel_owner_wallet_claim')).toHaveLength(0);
    expect(fx.toast.error).toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
  it('releases, in the same tap, a remainder the server left waiting that nobody asked for', async () => {
    const onClose = vi.fn();
    fx.members = [
      { data: [{ ...kingfish, name: 'Donkey', role: 'super_agent', user_id: P1 }], error: null },
    ];
    fx.ownerClaimReply = {
      data: {
        success: true,
        collected_amount: 0,
        outstanding_amount: 5,
        pending_reason: 'promo_restricted',
        promo_restricted_amount: 5,
      },
      error: null,
    };
    openCashier({ walletType: 'agent_wallet', onClose });
    fireEvent.click(await screen.findByRole('tab', { name: 'Claim Back' }));
    await pick(/donkey/i);
    claimAmount('5');
    await waitFor(() => expect(plate('Confirm')).toBeEnabled());
    fireEvent.click(plate('Confirm'));
    await waitFor(() => expect(sends('fn_cancel_owner_wallet_claim')).toHaveLength(1));
    // The claim that was just sent is the one released: nothing waits on the wallet.
    expect(sends('fn_owner_wallet_claim_back')).toHaveLength(1);
    expect(sends('fn_cancel_owner_wallet_claim')[0].args).toEqual({
      p_op_id: sends('fn_owner_wallet_claim_back')[0].args.p_op_id,
    });
    await waitFor(() =>
      expect(fx.toast.warning).toHaveBeenCalledWith(
        'No Chips Collected Now. The Chips In That Wallet Are Promo-Locked.'
      )
    );
    expect(fx.toast.success).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(
      screen
        .getAllByRole('alert')
        .some((el) => /No Chips Collected Now/i.test(el.textContent || ''))
    ).toBe(true);
    expect(
      vi.mocked(masterBus.emit).mock.calls.some(([event]) => event === 'CHIPS_DISTRIBUTED')
    ).toBe(false);
  });

  it('displays Promo Locks Released and insufficient_balance notes inside OwnerWalletClaims and refreshes when already expanded', async () => {
    fx.ownerClaimsReply = {
      data: [
        {
          op_id: 'op-promo-released',
          holder_id: P1,
          source: 'player_wallet',
          destination: 'agent_wallet',
          requested_amount: 25.58,
          collected_amount: 25.58,
          outstanding_amount: 0,
          promo_locks_released: 12.79,
          opened_at: '2026-12-12T01:00:00.000Z',
          status: 'collected',
        },
        {
          op_id: 'op-seated',
          holder_id: P2,
          source: 'player_wallet',
          destination: 'agent_wallet',
          requested_amount: 20,
          collected_amount: 0,
          outstanding_amount: 20,
          pending_reason: 'insufficient_balance',
          opened_at: '2026-12-12T01:05:00.000Z',
          status: 'queued',
        },
      ],
      error: null,
    };
    fx.ownerClaimReply = {
      data: {
        success: true,
        collected_amount: 0,
        outstanding_amount: 5,
        pending_reason: 'insufficient_balance',
      },
      error: null,
    };
    openCashier({ walletType: 'agent_wallet' });
    fireEvent.click(await screen.findByRole('tab', { name: 'Claim Back' }));
    fireEvent.click(await screen.findByRole('button', { name: /Pending And Recent Claims/ }));
    expect(await screen.findByText('Promo Locks Released 12.79')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Waiting For Chips To Enter This Wallet (For Example, When Seated Table Chips Return).'
      )
    ).toBeInTheDocument();
    const callsBefore = fx.calls.filter((c) => c.fn === 'fn_owner_wallet_claims').length;
    await pick(/kingfish/i);
    claimAmount('5');
    await waitFor(() => expect(plate('Confirm')).toBeEnabled());
    fireEvent.click(plate('Confirm'));
    await waitFor(() =>
      expect(fx.calls.filter((c) => c.fn === 'fn_owner_wallet_claims').length).toBeGreaterThan(
        callsBefore
      )
    );
  });
  it.each(['agent_wallet', 'club_bank', 'promo_wallet'] as const)(
    'takes what the member holds in one tap in the %s cashier and leaves nothing waiting',
    async (walletType) => {
      const onClose = vi.fn();
      fx.ownerClaimReply = {
        data: { success: true, collected_amount: 5, outstanding_amount: 0 },
        error: null,
      };
      openCashier({ walletType, onClose });
      fireEvent.click(await screen.findByRole('tab', { name: 'Claim Back' }));
      expect(screen.queryByText(/Nothing To Claim Back/)).toBeNull();
      await pick(/kingfish/i);
      expect(await screen.findByRole('combobox', { name: 'Claim From' })).toHaveValue(
        'player_wallet'
      );
      claimAmount('20');
      await waitFor(() => expect(plate('Confirm')).toBeEnabled());
      // The form says what the tap will do; nothing is promised from future chips.
      expect(
        screen.getByText('Takes 5 From The Player Wallet. 15 Is Not In Their Wallets.')
      ).toBeInTheDocument();
      expect(screen.queryByText(/Will Be Collected From Future Available Chips/)).toBeNull();
      expect(waitBox('Player Wallet')).not.toBeChecked();
      fireEvent.click(plate('Confirm'));
      await waitFor(() => expect(sends('fn_owner_wallet_claim_back')).toHaveLength(1));
      expect(screen.queryByRole('button', { name: 'Yes, Claim It' })).toBeNull();
      expect(sends('fn_owner_wallet_claim_back')[0].args).toMatchObject({
        p_source: 'player_wallet',
        p_from_user_id: P1,
        p_amount: 5,
      });
      await waitFor(() =>
        expect(fx.toast.success).toHaveBeenCalledWith(
          expect.stringMatching(
            /Collected 5 From Kingfish Into .+\. 15 Was Not In Their Wallets\./
          ),
          undefined,
          undefined,
          expect.any(String)
        )
      );
      expect(sends('fn_cancel_owner_wallet_claim')).toHaveLength(0);
      // Fully collected and nothing waiting: the cashier closes.
      await waitFor(() => expect(onClose).toHaveBeenCalled());
    }
  );
  it.each(['agent_wallet', 'club_bank', 'promo_wallet'] as const)(
    'leaves the rest waiting in the %s cashier only when the owner ticks the box, and then stays open',
    async (walletType) => {
      const onClose = vi.fn();
      openCashier({ walletType, onClose });
      fireEvent.click(await screen.findByRole('tab', { name: 'Claim Back' }));
      await pick(/kingfish/i);
      claimAmount('20');
      await waitFor(() => expect(plate('Confirm')).toBeEnabled());
      fireEvent.click(waitBox('Player Wallet')!);
      expect(
        screen.getByText(
          'Takes 5 From The Player Wallet. 15 Is Taken When Chips Return To The Player Wallet.'
        )
      ).toBeInTheDocument();
      fireEvent.click(plate('Confirm'));
      await waitFor(() => expect(sends('fn_owner_wallet_claim_back')).toHaveLength(1));
      expect(sends('fn_owner_wallet_claim_back')[0].args).toMatchObject({
        p_source: 'player_wallet',
        p_from_user_id: P1,
        p_amount: 20,
      });
      await waitFor(() =>
        expect(fx.toast.success).toHaveBeenCalledWith(
          expect.stringMatching(/Collected 5.+15 Remains Due/),
          undefined,
          undefined,
          expect.any(String)
        )
      );
      expect(sends('fn_cancel_owner_wallet_claim')).toHaveLength(0);
      // A claim asked to wait keeps the cashier open with the waiting claim in view.
      expect(onClose).not.toHaveBeenCalled();
      await waitFor(() =>
        expect(screen.getByRole('button', { name: /Pending And Recent Claims/ })).toHaveAttribute(
          'aria-expanded',
          'true'
        )
      );
    }
  );
});

describe('a claim back is one tap and follows the chips (Dan 2026-12-31)', () => {
  const superAgent = { ...kingfish, name: 'Donkey', role: 'super_agent', chip_balance: 0 };

  it('an owner claim on a member whose player wallet is empty goes out in ONE tap from the agent wallet', async () => {
    const onClose = vi.fn();
    fx.members = [{ data: [superAgent], error: null }];
    fx.walletBalances = balances({ player_wallet: 0, agent_wallet: 2500, promo_wallet: 0 });
    fx.ownerClaimReply = {
      data: { success: true, collected_amount: 2500, outstanding_amount: 0 },
      error: null,
    };
    openCashier({ walletType: 'agent_wallet', onClose });
    fireEvent.click(await screen.findByRole('tab', { name: 'Claim Back' }));
    await pick(/donkey/i);
    // The form opens on the wallet that holds the chips, not on the empty one.
    await waitFor(() =>
      expect(screen.getByRole('combobox', { name: 'Claim From' })).toHaveValue('agent_wallet')
    );
    claimAmount('2500');
    await waitFor(() => expect(plate('Confirm')).toBeEnabled());
    fireEvent.click(plate('Confirm'));
    await waitFor(() => expect(sends('fn_owner_wallet_claim_back')).toHaveLength(1));
    expect(sends('fn_owner_wallet_claim_back')[0].args).toMatchObject({
      p_from_user_id: P1,
      p_source: 'agent_wallet',
      p_amount: 2500,
    });
    expect(screen.queryByRole('button', { name: 'Yes, Claim It' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Go Back' })).toBeNull();
    expect(sends('fn_cancel_owner_wallet_claim')).toHaveLength(0);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(sends('fn_owner_wallet_claim_back')).toHaveLength(1);
  });

  it('never offers a Yes, Claim It or Go Back step, before or after the tap', async () => {
    fx.ownerClaimReply = {
      data: { success: true, collected_amount: 5, outstanding_amount: 0 },
      error: null,
    };
    openCashier({ walletType: 'agent_wallet' });
    fireEvent.click(await screen.findByRole('tab', { name: 'Claim Back' }));
    await pick(/kingfish/i);
    claimAmount('5');
    await waitFor(() => expect(plate('Confirm')).toBeEnabled());
    expect(screen.queryByRole('button', { name: 'Yes, Claim It' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Close The Cashier' })).toHaveTextContent('Cancel');
    fireEvent.click(plate('Confirm'));
    await waitFor(() => expect(sends('fn_owner_wallet_claim_back')).toHaveLength(1));
    expect(sends('fn_owner_wallet_claim_back')[0].args).toMatchObject({ p_amount: 5 });
    expect(screen.queryByRole('button', { name: 'Yes, Claim It' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Go Back' })).toBeNull();
    // The plain single-wallet claim keeps its plain receipt.
    await waitFor(() =>
      expect(fx.toast.success).toHaveBeenCalledWith(
        'Collected 5 Into My Agent Wallet.',
        undefined,
        undefined,
        expect.any(String)
      )
    );
  });

  it('takes the chosen wallet first and the rest from the other chip wallet, in one tap', async () => {
    fx.members = [{ data: [{ ...superAgent, chip_balance: 5 }], error: null }];
    fx.walletBalances = balances({ player_wallet: 5, agent_wallet: 50, promo_wallet: 0 });
    fx.ownerClaimReplies = [
      { data: { success: true, collected_amount: 5, outstanding_amount: 0 }, error: null },
      { data: { success: true, collected_amount: 15, outstanding_amount: 0 }, error: null },
    ];
    openCashier({ walletType: 'agent_wallet' });
    fireEvent.click(await screen.findByRole('tab', { name: 'Claim Back' }));
    await pick(/donkey/i);
    await waitFor(() =>
      expect(screen.getByRole('region', { name: 'Selected Player' })).toHaveTextContent('5.00')
    );
    expect(screen.getByRole('combobox', { name: 'Claim From' })).toHaveValue('player_wallet');
    claimAmount('20');
    await waitFor(() => expect(plate('Confirm')).toBeEnabled());
    expect(
      screen.getByText('Takes 5 From The Player Wallet And 15 From The Agent Wallet.')
    ).toBeInTheDocument();
    // Everything asked for is held, so there is nothing to wait for and no box.
    expect(waitBox('Player Wallet')).toBeNull();
    fireEvent.click(plate('Confirm'));
    await waitFor(() => expect(sends('fn_owner_wallet_claim_back')).toHaveLength(2));
    expect(
      sends('fn_owner_wallet_claim_back').map((c) => [c.args.p_source, c.args.p_amount])
    ).toEqual([
      ['player_wallet', 5],
      ['agent_wallet', 15],
    ]);
    const [first, second] = sends('fn_owner_wallet_claim_back');
    expect(first.args.p_op_id).not.toBe(second.args.p_op_id);
    await waitFor(() =>
      expect(fx.toast.success).toHaveBeenCalledWith(
        'Collected 20 From Donkey Into My Agent Wallet.',
        undefined,
        undefined,
        expect.any(String)
      )
    );
  });

  it('a claim from the owner own wallets never crosses into the other wallet', async () => {
    fx.members = [
      { data: [{ ...kingfish, name: 'My Account', role: 'owner', user_id: OWNER }], error: null },
    ];
    fx.walletBalances = () => ({
      data: [{ user_id: OWNER, player_wallet: 5, agent_wallet: 50, promo_wallet: 0 }],
      error: null,
    });
    fx.ownerClaimReply = {
      data: { success: true, collected_amount: 5, outstanding_amount: 0 },
      error: null,
    };
    openCashier({ walletType: 'agent_wallet' });
    fireEvent.click(await screen.findByRole('tab', { name: 'Claim Back' }));
    await pick(/my account/i);
    await waitFor(() =>
      expect(screen.getByRole('region', { name: 'Selected Player' })).toHaveTextContent('5.00')
    );
    claimAmount('20');
    await waitFor(() => expect(plate('Confirm')).toBeEnabled());
    fireEvent.click(plate('Confirm'));
    await waitFor(() => expect(sends('fn_owner_wallet_claim_back')).toHaveLength(1));
    expect(sends('fn_owner_wallet_claim_back')[0].args).toMatchObject({
      p_source: 'player_wallet',
      p_amount: 5,
    });
    await waitFor(() => expect(fx.toast.success).toHaveBeenCalled());
    expect(sends('fn_owner_wallet_claim_back')).toHaveLength(1);
  });

  it('a claim with nothing to take is not offered', async () => {
    fx.members = [{ data: [superAgent], error: null }];
    fx.walletBalances = balances({ player_wallet: 0, agent_wallet: 0, promo_wallet: 0 });
    openCashier({ walletType: 'agent_wallet' });
    fireEvent.click(await screen.findByRole('tab', { name: 'Claim Back' }));
    await pick(/donkey/i);
    await waitFor(() =>
      expect(screen.getByRole('region', { name: 'Selected Player' })).toHaveTextContent('0.00')
    );
    claimAmount('20');
    expect(await screen.findByText('No Chips In Their Wallets To Take.')).toBeInTheDocument();
    expect(plate('Confirm')).toBeDisabled();
    fireEvent.click(plate('Confirm'));
    expect(sends('fn_owner_wallet_claim_back')).toHaveLength(0);
    // The owner can still ask for it to wait, and only then is it sent.
    fireEvent.click(waitBox('Player Wallet')!);
    await waitFor(() => expect(plate('Confirm')).toBeEnabled());
  });

  it('reopening the cashier reads the wallets again and never decides from the previous opening', async () => {
    fx.members = [{ data: [superAgent], error: null }];
    fx.walletBalances = balances({ player_wallet: 0, agent_wallet: 2500, promo_wallet: 0 });
    const onClose = vi.fn();
    const props = { onClose, clubId: CLUB, role: 'owner', walletType: 'agent_wallet' } as const;
    const view = render(<WalletCashierModal isOpen {...props} />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Claim Back' }));
    await pick(/donkey/i);
    await waitFor(() =>
      expect(screen.getByRole('combobox', { name: 'Claim From' })).toHaveValue('agent_wallet')
    );
    view.rerender(<WalletCashierModal isOpen={false} {...props} />);

    // The chips moved while the cashier was closed. The next read is held open.
    let land!: (answer: Answer) => void;
    const held = new Promise<Answer>((resolve) => (land = resolve));
    fx.walletBalances = () => held;
    const readsBefore = sends('fn_cashier_recipient_wallet_balances').length;
    view.rerender(<WalletCashierModal isOpen {...props} />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Claim Back' }));
    await pick(/donkey/i);
    await waitFor(() =>
      expect(sends('fn_cashier_recipient_wallet_balances').length).toBeGreaterThan(readsBefore)
    );
    claimAmount('100');
    // Nothing of the first opening is used: the form has not moved to the Agent
    // Wallet it read before, shows no figure, and offers no claim.
    expect(screen.getByRole('combobox', { name: 'Claim From' })).toHaveValue('player_wallet');
    expect(screen.getByRole('region', { name: 'Selected Player' })).not.toHaveTextContent(
      '2,500.00'
    );
    expect(plate('Confirm')).toBeDisabled();
    fireEvent.click(plate('Confirm'));
    expect(sends('fn_owner_wallet_claim_back')).toHaveLength(0);

    await act(async () =>
      land({
        data: [{ user_id: P1, player_wallet: 300, agent_wallet: 0, promo_wallet: 0 }],
        error: null,
      })
    );
    await waitFor(() =>
      expect(screen.getByRole('region', { name: 'Selected Player' })).toHaveTextContent('300.00')
    );
    expect(screen.getByRole('combobox', { name: 'Claim From' })).toHaveValue('player_wallet');
    await waitFor(() => expect(plate('Confirm')).toBeEnabled());
  });

  /* A super agent never reaches this form for another member: the Club Bank
     cashier admits owner, co-owner and admin (CLUB_BANK_ROLES), and a super
     agent's own Claim tab offers recent sends and their own wallets. */
  it.each(['co_owner', 'admin'])(
    'a %s claim reads the wallets, opens on the one that holds the chips, and can never wait',
    async (role) => {
      fx.members = [{ data: [{ ...superAgent, role: 'agent' }], error: null }];
      fx.walletBalances = balances({ player_wallet: 0, agent_wallet: 40, promo_wallet: 0 });
      openCashier({ role, walletType: 'club_bank' });
      fireEvent.click(await screen.findByRole('tab', { name: 'Claim Back' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Player Wallet' }));
      await pick(/donkey/i);
      await waitFor(() =>
        expect(screen.getByRole('combobox', { name: 'Claim From' })).toHaveValue('agent_wallet')
      );
      expect(sends('fn_cashier_recipient_wallet_balances').length).toBeGreaterThan(0);
      claimAmount('60');
      await waitFor(() => expect(plate('Confirm')).toBeEnabled());
      expect(
        screen.getByText('Takes 40 From The Agent Wallet. 20 Is Not In Their Wallets.')
      ).toBeInTheDocument();
      expect(screen.queryByRole('checkbox')).toBeNull();
      fireEvent.click(plate('Confirm'));
      await waitFor(() => expect(sends('fn_club_wallet_claim_back')).toHaveLength(1));
      expect(sends('fn_club_wallet_claim_back')[0].args).toMatchObject({
        p_from_user_id: P1,
        p_source: 'agent_wallet',
        p_amount: 40,
      });
      expect(screen.queryByRole('button', { name: 'Yes, Claim It' })).toBeNull();
      expect(sends('fn_owner_wallet_claim_back')).toHaveLength(0);
      expect(sends('fn_cancel_owner_wallet_claim')).toHaveLength(0);
    }
  );
});
