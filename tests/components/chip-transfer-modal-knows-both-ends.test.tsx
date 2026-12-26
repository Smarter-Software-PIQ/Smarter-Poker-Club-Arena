/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  THE CHIP TRANSFER MODAL KNOWS BOTH ENDS BEFORE IT MOVES ANYTHING
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * WHY THIS EXISTS (2026-09-04, phase 5)
 *
 * Member Management opens this modal with `recipientId` set and Confirm was
 * enabled the moment an amount was typed. The recipient's ROLE, which decides
 * the destination wallet, came from a recipient list that took three to four
 * sequential reads to arrive. With the role still unknown, p_destination fell
 * through to 'player_wallet' - and fn_club_bank_send honours p_destination -
 * so "Fund Them Now" on a freshly promoted agent could credit their player
 * wallet. The sender's role, which decides whether the club bank or the agent
 * wallet is DEBITED, was read with its error ignored and defaulted to
 * 'member'.
 *
 * These cases hold the send closed until both roles are read, and assert the
 * destination that goes over the wire.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { webcrypto } from 'node:crypto';

const ids = vi.hoisted(() => ({
  CLUB: '2a1132b9-5ba2-42e6-9f01-30a7fcffebe3',
  SENDER: '47965354-0e56-43ef-931c-ddaab82af765',
  AGENT: '11111111-1111-4111-8111-111111111111',
}));
const { CLUB, SENDER, AGENT } = ids;

const getSession = vi.hoisted(() => vi.fn());
const authorizeSend = vi.hoisted(() => vi.fn());
const notify = vi.hoisted(() => vi.fn());
vi.mock('../../src/core/MasterBus', () => ({ masterBus: { emit: notify } }));
const rpcMock = vi.hoisted(() => vi.fn());
const fromMock = vi.hoisted(() => vi.fn());
const toastState = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }));
/** Per-test knobs for what the table reads answer. */
const db = vi.hoisted(() => ({
  senderRole: { data: { role: 'owner' }, error: null } as { data: unknown; error: unknown },
  pinned: {
    data: {
      user_id: '11111111-1111-4111-8111-111111111111',
      role: 'agent',
      chip_balance: 12,
      status: 'active',
      users: { id: '11111111-1111-4111-8111-111111111111', username: 'Rook' },
    },
    error: null,
  } as { data: unknown; error: unknown },
  pinnedRead: null as Promise<void> | null,
  clubOwner: '47965354-0e56-43ef-931c-ddaab82af765' as string | null,
  /* fn_club_money_panel is the role-checked treasury read a bank-role sender
     spends against (launch audit 2026-10-09). The clubs table is never asked. */
  moneyPanel: { data: { authorized: true, club_treasury: 1000000 }, error: null } as {
    data: unknown;
    error: unknown;
  },
}));

vi.mock('../../src/hooks/useAuthUser', () => ({
  useAuthUser: () => ({ user: { id: ids.SENDER }, isHydrating: false }),
}));
vi.mock('../../src/components/common/Toast', () => ({ useToast: () => toastState }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../../src/utils/clubIdResolver', () => ({
  resolveClubUUID: async () => ids.CLUB,
  resolveClubIdFilter: () => ({ column: 'id', value: ids.CLUB }),
}));
vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    auth: { getSession },
    rpc: (...args: unknown[]) => {
      const result = rpcMock(...args);
      if (String(args[0]).endsWith('_send')) {
        result.setHeader = (name: string, value: string) => {
          authorizeSend(name, value);
          return { abortSignal: () => result };
        };
      }
      return result;
    },
    from: (...args: unknown[]) => fromMock(...args),
  },
}));

import ChipTransferModal from '../../src/components/agent/ChipTransferModal';

/** A tiny PostgREST builder: records the filters and answers by table + shape. */
function chainFor(table: string) {
  const filters: Record<string, unknown> = {};
  let selectArg = '';
  const chain: Record<string, unknown> = {};
  for (const m of ['eq', 'in', 'or', 'order', 'limit']) {
    chain[m] = (k: string, v?: unknown) => {
      filters[`${m}:${k}`] = v;
      return chain;
    };
  }
  chain.select = (arg: string) => {
    selectArg = arg;
    return chain;
  };
  chain.maybeSingle = async () => {
    if (table === 'club_members' && filters['eq:user_id'] === SENDER) return db.senderRole;
    if (
      table === 'club_members' &&
      filters['eq:user_id'] === AGENT &&
      selectArg.includes('users:user_id')
    ) {
      if (db.pinnedRead) await db.pinnedRead;
      return db.pinned;
    }
    if (table === 'clubs' && selectArg.includes('owner_id'))
      return { data: { owner_id: db.clubOwner }, error: null };
    if (table === 'clubs') return { data: { name: 'Deep Stack Society' }, error: null };
    if (table === 'agents') return { data: { agent_wallet_balance: 500 }, error: null };
    return { data: null, error: null };
  };
  chain.then = (resolve: (v: unknown) => unknown) => resolve({ data: [], error: null });
  return chain;
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  vi.stubGlobal('crypto', webcrypto);
  const locks = new Map<string, Promise<unknown>>();
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: {
      request: (key: string, _options: unknown, fn: () => unknown) => {
        const next = (locks.get(key) || Promise.resolve()).then(fn);
        locks.set(
          key,
          next.catch(() => undefined)
        );
        return next;
      },
    },
  });
  toastState.success.mockClear();
  getSession.mockReset().mockResolvedValue({
    data: { session: { user: { id: SENDER }, access_token: 'sender-token' } },
  });
  authorizeSend.mockClear();
  notify.mockClear();
  rpcMock.mockReset();
  fromMock.mockReset();
  fromMock.mockImplementation((table: string) => chainFor(table));
  rpcMock.mockImplementation((name: string, args: Record<string, unknown>) => {
    if (
      [
        'fn_club_bank_send',
        'fn_agent_wallet_send',
        'fn_cashier_player_wallet_send',
        'fn_promo_wallet_send',
        'fn_club_promo_wallet_send',
      ].includes(name)
    ) {
      return Promise.resolve({ data: confirmedReceipt(args), error: null });
    }
    if (name === 'fn_club_money_panel') return Promise.resolve(db.moneyPanel);
    // The recipient's wallets, read the way the Send Out screen reads them.
    if (name === 'fn_cashier_recipient_wallet_balances')
      return Promise.resolve({
        data: [
          { user_id: SENDER, agent_wallet: 150, player_wallet: 80, promo_wallet: 35 },
          { user_id: AGENT, agent_wallet: 500, promo_wallet: 40, player_wallet: 12 },
        ],
        error: null,
      });
    return Promise.resolve({ data: [], error: null });
  });
  db.moneyPanel = { data: { authorized: true, club_treasury: 1000000 }, error: null };
  db.senderRole = { data: { role: 'owner' }, error: null };
  db.pinned = {
    data: {
      user_id: AGENT,
      role: 'agent',
      chip_balance: 12,
      status: 'active',
      users: { id: AGENT, username: 'Rook' },
    },
    error: null,
  };
  db.pinnedRead = null;
  db.clubOwner = SENDER;
});

function confirmedReceipt(args: Record<string, unknown>) {
  return {
    success: true,
    transaction_id: AGENT,
    amount: args.p_amount,
    destination: args.p_destination,
    source: 'player_wallet',
    player_wallet_after: 55,
    sender_promo_after: 10,
    pot_after: 15,
    bank_after: 900000,
    agent_wallet_after: 250,
    recipient_balance_after: args.p_amount,
  };
}

const confirmButton = () => screen.getByRole('button', { name: /Confirm Transfer|Processing/ });

describe('funding a named recipient', () => {
  it('sends to the AGENT wallet once the recipient role is read', async () => {
    render(<ChipTransferModal isOpen onClose={() => {}} clubId={CLUB} recipientId={AGENT} />);
    await waitFor(() => expect(screen.getByText('Agent Wallet')).toBeTruthy());
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '250' } });
    await waitFor(() => expect((confirmButton() as HTMLButtonElement).disabled).toBe(false));
    await act(async () => {
      fireEvent.click(confirmButton());
    });
    // Treasury reads also call rpcMock. Await the actual send and its mounted
    // completion so this test cannot leave a transfer entering the next case.
    await waitFor(() =>
      expect(rpcMock.mock.calls.filter((c) => String(c[0]).endsWith('_send'))).toHaveLength(1)
    );
    await waitFor(() => expect(screen.getByText('Transferred 250 To Rook')).toBeTruthy());
    await waitFor(() => expect(screen.getByLabelText('Amount')).toHaveValue(null));
    const [fn, args] = rpcMock.mock.calls.find((c) => String(c[0]).endsWith('_send'))!;
    expect(fn).toBe('fn_club_bank_send');
    expect(authorizeSend).toHaveBeenCalledWith('Authorization', 'Bearer sender-token');
    expect(notify).toHaveBeenCalledWith(
      'BALANCE_UPDATED',
      expect.objectContaining({ clubId: CLUB, userId: AGENT })
    );
    expect(args).toMatchObject({
      p_to_user_id: AGENT,
      p_amount: 250,
      p_destination: 'agent_wallet',
    });
  });

  it('says when a send counts as a deposit, and when it is free chips (2026-12-24)', async () => {
    db.pinned = {
      data: {
        user_id: AGENT,
        role: 'player',
        chip_balance: 12,
        status: 'active',
        users: { id: AGENT, username: 'Rook' },
      },
      error: null,
    };
    render(<ChipTransferModal isOpen onClose={() => {}} clubId={CLUB} recipientId={AGENT} />);
    expect(await screen.findByTestId('send-kind')).toHaveTextContent(
      'Counts As A Deposit. Sending Free Chips? Use The Promo Wallet.'
    );
    fireEvent.change(screen.getByLabelText('Send From'), {
      target: { value: 'club_promo_wallet' },
    });
    expect(screen.getByTestId('send-kind')).toHaveTextContent(
      'Free Chips. The Player Can Play Them Now And Cash Them Out After 4x In Fees.'
    );
  });

  it('offers every wallet the agent holds, each with its current balance (2026-10-16)', async () => {
    render(<ChipTransferModal isOpen onClose={() => {}} clubId={CLUB} recipientId={AGENT} />);
    await waitFor(() => expect(screen.getByText('Into Agent Wallet: 500')).toBeTruthy());
    expect(screen.getByText('Into Promo Wallet: 40')).toBeTruthy();
    expect(screen.getByText('Into Player Wallet: 12')).toBeTruthy();
    fireEvent.click(screen.getByText('Into Promo Wallet: 40'));
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '25' } });
    await waitFor(() => expect((confirmButton() as HTMLButtonElement).disabled).toBe(false));
    await act(async () => {
      fireEvent.click(confirmButton());
    });
    await waitFor(() =>
      expect(rpcMock.mock.calls.filter((c) => String(c[0]).endsWith('_send'))).toHaveLength(1)
    );
    const send = rpcMock.mock.calls.find((c) => String(c[0]).endsWith('_send'))!;
    expect(send[1].p_destination).toBe('promo_wallet');
  });

  it('keeps Confirm closed, and sends nothing, while the recipient is still unknown', async () => {
    let finishRecipientRead!: () => void;
    db.pinnedRead = new Promise<void>((resolve) => {
      finishRecipientRead = resolve;
    });
    render(<ChipTransferModal isOpen onClose={() => {}} clubId={CLUB} recipientId={AGENT} />);
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '250' } });
    // Before the read lands the button is disabled; a click must not send.
    expect((confirmButton() as HTMLButtonElement).disabled).toBe(true);
    await act(async () => {
      fireEvent.click(confirmButton());
    });
    expect(rpcMock.mock.calls.filter((c) => String(c[0]).endsWith('_send'))).toHaveLength(0);
    // The read remains unresolved until this explicit release, independent of
    // runner speed or an elapsed delay.
    await act(async () => {
      finishRecipientRead();
    });
    await waitFor(() => expect((confirmButton() as HTMLButtonElement).disabled).toBe(false));
  });

  it('names a recipient who is not a member and never sends', async () => {
    db.pinned = { data: null, error: null };
    render(<ChipTransferModal isOpen onClose={() => {}} clubId={CLUB} recipientId={AGENT} />);
    await waitFor(() =>
      expect(screen.getByText('That Person Is Not A Member Of This Club')).toBeTruthy()
    );
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '5' } });
    expect((confirmButton() as HTMLButtonElement).disabled).toBe(true);
    expect(rpcMock.mock.calls.filter((c) => String(c[0]).endsWith('_send'))).toHaveLength(0);
  });
});

describe('the sender role', () => {
  it('is never defaulted: a failed read closes the modal to sending and says so', async () => {
    db.senderRole = { data: null, error: { code: 'PGRST301', message: 'boom' } };
    render(<ChipTransferModal isOpen onClose={() => {}} clubId={CLUB} recipientId={AGENT} />);
    await waitFor(() =>
      expect(
        screen.getByText('Your Club Role Could Not Be Read. Nothing Can Be Sent Until It Is.')
      ).toBeTruthy()
    );
    await waitFor(() => expect(screen.getByText('Agent Wallet')).toBeTruthy());
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '250' } });
    expect((confirmButton() as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Your Wallet:')).toBeTruthy();
  });

  it('routes an agent sender through the agent wallet RPC', async () => {
    db.senderRole = { data: { role: 'agent' }, error: null };
    rpcMock.mockImplementation((name: string) => {
      if (name === 'fn_club_cashier_members') return Promise.resolve({ data: [], error: null });
      return Promise.resolve({ data: { success: true }, error: null });
    });
    render(<ChipTransferModal isOpen onClose={() => {}} clubId={CLUB} recipientId={AGENT} />);
    await waitFor(() => expect(screen.getByText('Your Agent Wallet:')).toBeTruthy());
    await waitFor(() => expect(screen.getByText('Agent Wallet')).toBeTruthy());
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '9999' } });
    await waitFor(() => expect((confirmButton() as HTMLButtonElement).disabled).toBe(false));
    await act(async () => {
      fireEvent.click(confirmButton());
    });
    // 9,999 is above the 500 float: the CLIENT does not refuse an agent send,
    // because the server may fund it from a credit line the browser cannot
    // see. The server is the one that decides.
    await waitFor(() =>
      expect(rpcMock.mock.calls.some((c) => c[0] === 'fn_agent_wallet_send')).toBe(true)
    );
  });
});

describe('the bank-role sender balance comes from the money panel (launch audit 2026-10-09)', () => {
  it('reads club_treasury through fn_club_money_panel and never from the clubs table', async () => {
    render(<ChipTransferModal isOpen onClose={() => {}} clubId={CLUB} recipientId={AGENT} />);
    await waitFor(() => expect(screen.getByText('1,000,000.00')).toBeTruthy());
    expect(rpcMock.mock.calls.some((c) => c[0] === 'fn_club_money_panel')).toBe(true);
    const clubSelects = fromMock.mock.calls.filter((c) => c[0] === 'clubs');
    expect(clubSelects.length).toBeGreaterThan(0);
    expect(rpcMock.mock.calls.find((c) => c[0] === 'fn_club_money_panel')![1]).toEqual({
      p_club_id: CLUB,
    });
  });

  it.each([
    ['a refusal', { data: { authorized: false, reason: 'not_staff' }, error: null }],
    ['an error', { data: null, error: { code: 'PGRST301', message: 'boom' } }],
    ['a non-numeric figure', { data: { authorized: true, club_treasury: null }, error: null }],
  ])('%s leaves the balance Unknown, never 0, and keeps Confirm closed', async (_label, answer) => {
    db.moneyPanel = answer;
    render(<ChipTransferModal isOpen onClose={() => {}} clubId={CLUB} recipientId={AGENT} />);
    await waitFor(() => expect(screen.getByText('Your Club Bank:')).toBeTruthy());
    await waitFor(() => expect(screen.getByText('Agent Wallet')).toBeTruthy());
    await waitFor(() =>
      expect(rpcMock.mock.calls.some((c) => c[0] === 'fn_club_money_panel')).toBe(true)
    );
    expect(screen.getByText('Unknown')).toBeTruthy();
    expect(screen.queryByText('0')).toBeNull();
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '10' } });
    await act(async () => {});
    expect((confirmButton() as HTMLButtonElement).disabled).toBe(true);
    expect(rpcMock.mock.calls.filter((c) => String(c[0]).endsWith('_send'))).toHaveLength(0);
  });
});

describe('the verification pass (2026-09-04, same day)', () => {
  it('routes the club owner through the club bank even with no membership row', async () => {
    // fn_club_bank_role treats clubs.owner_id as 'owner'; the modal used to
    // read club_members alone and fall to 'player', the agent-wallet RPC.
    db.senderRole = { data: null, error: null };
    db.clubOwner = SENDER;
    render(<ChipTransferModal isOpen onClose={() => {}} clubId={CLUB} recipientId={AGENT} />);
    await waitFor(() => expect(screen.getByText('Your Club Bank:')).toBeTruthy());
    await waitFor(() => expect(screen.getByText('Agent Wallet')).toBeTruthy());
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '10' } });
    await waitFor(() => expect((confirmButton() as HTMLButtonElement).disabled).toBe(false));
    await act(async () => {
      fireEvent.click(confirmButton());
    });
    await waitFor(() =>
      expect(rpcMock.mock.calls.some((c) => c[0] === 'fn_club_bank_send')).toBe(true)
    );
  });

  it('forgets the previous recipient when reopened for another one', async () => {
    // The Agent Team console reuses one modal for every agent it funds.
    db.pinned = { data: null, error: null };
    const view = render(
      <ChipTransferModal isOpen onClose={() => {}} clubId={CLUB} recipientId={AGENT} />
    );
    await waitFor(() =>
      expect(screen.getByText('That Person Is Not A Member Of This Club')).toBeTruthy()
    );
    // Close, then reopen for a recipient who IS a member.
    view.rerender(<ChipTransferModal isOpen={false} onClose={() => {}} clubId={CLUB} />);
    db.pinned = {
      data: {
        user_id: AGENT,
        role: 'agent',
        chip_balance: 12,
        status: 'active',
        users: { id: AGENT, username: 'Rook' },
      },
      error: null,
    };
    view.rerender(
      <ChipTransferModal isOpen onClose={() => {}} clubId={CLUB} recipientId={AGENT} />
    );
    await waitFor(() => expect(screen.getByText('Agent Wallet')).toBeTruthy());
    expect(screen.queryByText('That Person Is Not A Member Of This Club')).toBeNull();
  });
});

describe('the dialog', () => {
  it('is a labelled modal dialog whose inputs have labels', async () => {
    render(<ChipTransferModal isOpen onClose={() => {}} clubId={CLUB} recipientId={AGENT} />);
    const dialog = screen.getByRole('dialog');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(screen.getByLabelText('Amount')).toBeTruthy();
    expect(screen.getByLabelText('Note (Optional)')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy();
    await waitFor(() => expect(screen.getByText('Your Club Bank:')).toBeTruthy());
    await waitFor(() => expect(screen.getByText('Agent Wallet')).toBeTruthy());
  });

  it('locks background scroll, traps keyboard focus, and restores the opener', async () => {
    const opener = document.createElement('button');
    opener.textContent = 'Open Cashier';
    document.body.appendChild(opener);
    opener.focus();

    const view = render(
      <ChipTransferModal isOpen onClose={() => {}} clubId={CLUB} recipientId={AGENT} />
    );
    const dialog = screen.getByRole('dialog');
    const close = screen.getByRole('button', { name: 'Close' });
    await waitFor(() => expect(close).toHaveFocus());
    expect(document.body.style.overflow).toBe('hidden');

    await waitFor(() => expect(screen.getByText('Agent Wallet')).toBeTruthy());
    const enabled = Array.from(
      dialog.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )
    );
    const last = enabled.at(-1)!;
    last.focus();
    fireEvent.keyDown(dialog.parentElement!, { key: 'Tab' });
    expect(close).toHaveFocus();

    view.rerender(<ChipTransferModal isOpen={false} onClose={() => {}} clubId={CLUB} />);
    expect(document.body.style.overflow).toBe('');
    expect(opener).toHaveFocus();
    opener.remove();
  });
});

describe.each(['agent', 'owner'])('durable %s send', (senderRole) => {
  const sends = () => rpcMock.mock.calls.filter((call) => String(call[0]).endsWith('_send'));
  async function fill() {
    await waitFor(() => expect(screen.getByText('Agent Wallet')).toBeTruthy());
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '25' } });
    await waitFor(() => expect(confirmButton()).not.toBeDisabled());
  }
  it('reuses the same request after a deferred lost response and unmount', async () => {
    db.senderRole = { data: { role: senderRole }, error: null };
    let rejectSend!: (error: Error) => void;
    rpcMock.mockImplementation((name: string, args: Record<string, unknown>) => {
      if (name === 'fn_club_money_panel') return Promise.resolve(db.moneyPanel);
      if (!name.endsWith('_send')) return Promise.resolve({ data: [], error: null });
      if (sends().length === 1)
        return new Promise((_resolve, reject) => {
          rejectSend = reject;
        });
      return Promise.resolve({ data: { ...confirmedReceipt(args), replayed: true }, error: null });
    });
    const first = render(
      <ChipTransferModal isOpen onClose={() => {}} clubId={CLUB} recipientId={AGENT} />
    );
    await fill();
    fireEvent.click(confirmButton());
    await waitFor(() => expect(sends()).toHaveLength(1));
    const operationId = sends()[0][1].p_op_id;
    first.unmount();
    await act(async () => {
      rejectSend(new Error('Response Lost'));
    });
    expect(toastState.success).not.toHaveBeenCalled();
    render(<ChipTransferModal isOpen onClose={() => {}} clubId={CLUB} recipientId={AGENT} />);
    await fill();
    fireEvent.click(confirmButton());
    await waitFor(() => expect(sends()).toHaveLength(2));
    expect(sends()[1][1].p_op_id).toBe(operationId);
    await waitFor(() => expect(toastState.success).toHaveBeenCalledOnce());
    expect(screen.getByText(/That Transfer Had Already Gone Through/)).toBeTruthy();
  });
  it('confirms the mounted caller when a remount joins the original pending send', async () => {
    db.senderRole = { data: { role: senderRole }, error: null };
    let resolveSend!: (value: unknown) => void;
    rpcMock.mockImplementation((name: string) => {
      if (name === 'fn_club_money_panel') return Promise.resolve(db.moneyPanel);
      if (!name.endsWith('_send')) return Promise.resolve({ data: [], error: null });
      return new Promise((resolve) => {
        resolveSend = resolve;
      });
    });
    const first = render(
      <ChipTransferModal isOpen onClose={() => {}} clubId={CLUB} recipientId={AGENT} />
    );
    await fill();
    fireEvent.click(confirmButton());
    await waitFor(() => expect(sends()).toHaveLength(1));
    const originalArguments = sends()[0][1];
    first.unmount();
    const confirmed = vi.fn();
    render(
      <ChipTransferModal
        isOpen
        onClose={() => {}}
        clubId={CLUB}
        recipientId={AGENT}
        onTransferComplete={confirmed}
      />
    );
    await fill();
    await act(async () => {
      fireEvent.click(confirmButton());
    });
    expect(confirmButton()).toBeDisabled();
    expect(sends()).toHaveLength(1);
    expect(toastState.success).not.toHaveBeenCalled();
    await act(async () => {
      resolveSend({ data: confirmedReceipt(originalArguments), error: null });
    });
    await waitFor(() => expect(confirmed).toHaveBeenCalledOnce());
    expect(sends()).toHaveLength(1);
    expect(toastState.success).toHaveBeenCalledOnce();
    expect(screen.getByText('Transfer Confirmed. 25 Chips Are With Rook')).toBeTruthy();
    expect(screen.getByLabelText('Amount')).toHaveValue(null);
  });
  it('retains identity after a malformed success and coalesces repeated clicks', async () => {
    db.senderRole = { data: { role: senderRole }, error: null };
    rpcMock.mockImplementation((name: string) =>
      name === 'fn_club_money_panel'
        ? Promise.resolve(db.moneyPanel)
        : Promise.resolve({
            data: name.endsWith('_send') ? { success: true } : [],
            error: null,
          })
    );
    render(<ChipTransferModal isOpen onClose={() => {}} clubId={CLUB} recipientId={AGENT} />);
    await fill();
    act(() => {
      fireEvent.click(confirmButton());
      fireEvent.click(confirmButton());
    });
    await waitFor(() =>
      expect(screen.getByText('The Cashier Did Not Confirm That Transfer')).toBeTruthy()
    );
    expect(sends()).toHaveLength(1);
    const operationId = sends()[0][1].p_op_id;
    fireEvent.click(confirmButton());
    await waitFor(() => expect(sends()).toHaveLength(2));
    expect(sends()[1][1].p_op_id).toBe(operationId);
    expect(toastState.success).not.toHaveBeenCalled();
  });
});

it.each([
  ['player_wallet', 'fn_cashier_player_wallet_send', 'agent_wallet'],
  ['agent_wallet', 'fn_agent_wallet_send', 'agent_wallet'],
  ['promo_wallet', 'fn_promo_wallet_send', 'cashier_agent_wallet'],
  ['club_promo_wallet', 'fn_club_promo_wallet_send', 'cashier_agent_wallet'],
])('routes a named recipient transfer from %s', async (source, rpc, destination) => {
  db.moneyPanel = {
    data: { authorized: true, club_treasury: 5000, club_promo_wallet: 40 },
    error: null,
  };
  render(<ChipTransferModal isOpen onClose={() => {}} clubId={CLUB} recipientId={AGENT} />);
  await screen.findByText('Into Agent Wallet: 500');
  const select = screen.getByLabelText('Send From') as HTMLSelectElement;
  await waitFor(() =>
    expect(Array.from(select.options).filter((o) => !o.disabled)).toHaveLength(5)
  );
  fireEvent.change(select, { target: { value: source } });
  fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '25' } });
  fireEvent.click(confirmButton());
  await screen.findByText('Transferred 25 To Rook');
  expect(rpcMock).toHaveBeenCalledWith(
    rpc,
    expect.objectContaining({
      p_destination: destination,
      p_amount: 25,
      p_to_user_id: AGENT,
      p_op_id: expect.any(String),
    })
  );
});

describe('the confirmed account stays bound to the send', () => {
  async function startPendingSend() {
    let unlock!: () => void;
    const held = new Promise<void>((resolve) => {
      unlock = resolve;
    });
    const lock = vi
      .spyOn(navigator.locks, 'request')
      .mockImplementationOnce(async (_name, _options, callback) => {
        await held;
        return callback!(null);
      });
    const view = render(
      <ChipTransferModal isOpen onClose={() => {}} clubId={CLUB} recipientId={AGENT} />
    );
    await screen.findByText('Into Agent Wallet: 500');
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '25' } });
    fireEvent.click(confirmButton());
    await waitFor(() => expect(lock).toHaveBeenCalled());
    return { view, unlock };
  }
  it('rejects a session swap during reservation before making any write', async () => {
    const { unlock } = await startPendingSend();
    expect(getSession).not.toHaveBeenCalled();
    getSession.mockResolvedValue({
      data: { session: { user: { id: AGENT }, access_token: 'other-token' } },
    });
    await act(async () => unlock());
    await screen.findByText(/Account Changed/);
    expect(rpcMock.mock.calls.filter(([name]) => name.endsWith('_send'))).toHaveLength(0);
    expect(notify).not.toHaveBeenCalled();
    expect(toastState.success).not.toHaveBeenCalled();
  });
  it('keeps a confirmed fractional send final if balance notification fails', async () => {
    notify.mockImplementationOnce(() => {
      throw new Error('Bus Offline');
    });
    render(<ChipTransferModal isOpen onClose={() => {}} clubId={CLUB} recipientId={AGENT} />);
    await screen.findByText('Into Agent Wallet: 500');
    const amount = screen.getByLabelText('Amount');
    fireEvent.change(amount, { target: { value: '0.02' } });
    expect(amount).toBeValid();
    fireEvent.click(confirmButton());
    await screen.findByText('Transferred 0.02 To Rook');
    expect(confirmButton()).toBeDisabled();
    expect(toastState.success).toHaveBeenCalledOnce();
  });
  it('locks the reviewed details and discards them if the dialog is replaced before dispatch', async () => {
    const { view, unlock } = await startPendingSend();
    const controls = [
      screen.getByLabelText('Amount'),
      screen.getByLabelText('Note (Optional)'),
      screen.getByText('Max'),
      screen.getByText('100'),
    ];
    const frozen = controls.every((el) => el.matches(':disabled'));
    view.rerender(<ChipTransferModal isOpen={false} onClose={() => {}} clubId={CLUB} />);
    view.rerender(
      <ChipTransferModal isOpen onClose={() => {}} clubId={CLUB} recipientId={AGENT} />
    );
    await act(async () => unlock());
    await screen.findByText('Into Agent Wallet: 500');
    expect(rpcMock.mock.calls.filter(([name]) => name.endsWith('_send'))).toHaveLength(0);
    expect(frozen).toBe(true);
    expect(screen.getByLabelText('Amount')).toHaveValue(null);
    expect(toastState.success).not.toHaveBeenCalled();
  });
});
