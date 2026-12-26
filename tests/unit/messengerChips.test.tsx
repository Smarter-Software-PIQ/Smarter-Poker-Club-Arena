import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { webcrypto } from 'node:crypto';
import MessengerChips from '../../src/components/messenger/dock/MessengerChips';
import {
  OFFICIAL_MESSENGER_IDS,
  dockAccount,
} from '../../src/components/messenger/dock/messengerDock.mjs';
import { claimReturnWallets } from '../../src/components/wallet/claimReturnWallets';
import { KINGS_CLUB_UUID } from '../../src/lib/constants';

const events = vi.hoisted(() => new EventTarget());
vi.mock('../../src/core/MasterBus', () => ({
  masterBus: {
    subscribe(name: string, listener: (event: { payload: unknown }) => void) {
      const deliver = (event: Event) => listener({ payload: (event as CustomEvent).detail });
      events.addEventListener(name, deliver);
      return () => events.removeEventListener(name, deliver);
    },
    emit(name: string, detail: unknown) {
      events.dispatchEvent(new CustomEvent(name, { detail }));
    },
  },
}));
const viewer = '10000000-0000-4000-8000-000000000001';
const recipient = '20000000-0000-4000-8000-000000000002';
const peer = (id = recipient) => ({
  id,
  pokerAlias: 'CardPlayer',
  otherUser: { id },
  kingsManager: { viewerId: viewer, playerId: id },
});
const writes: Record<string, unknown>[] = [];
let approved = true;
let chips = 0;
let refuse = false;
let admin = false;
let wrongDestination = false;
const db = {
  auth: {
    getSession: async () => ({ data: { session: { user: { id: viewer }, access_token: 'test' } } }),
  },
  rpc(name: string, args: Record<string, unknown>) {
    expect(args.p_club_id).toBe(KINGS_CLUB_UUID);
    return {
      setHeader: () => ({
        abortSignal: async () => {
          if (name === 'fn_can_use_club_bank') return { data: approved };
          if (name === 'fn_club_money_panel')
            return {
              data: {
                authorized: true,
                club_id: KINGS_CLUB_UUID,
                club_treasury: 500,
                club_promo_wallet: 11,
              },
            };
          if (name === 'fn_cashier_recipient_wallet_balances')
            return {
              data: [
                {
                  user_id: viewer,
                  agent_wallet: 23,
                  player_wallet: admin ? null : 12,
                  promo_wallet: 20,
                },
                { user_id: recipient, agent_wallet: 100, promo_wallet: 20, player_wallet: chips },
              ],
            };
          if (name === 'fn_club_wallet_claim_back') {
            writes.push(args);
            if (refuse) return { data: { success: false } };
            if (args.p_source === 'player_wallet' && !wrongDestination)
              chips -= Number(args.p_amount);
            return {
              data: {
                success: true,
                op_id: args.p_op_id,
                transaction_id: viewer,
                amount: args.p_amount,
                source: args.p_source,
                destination: wrongDestination ? 'club_bank' : args.p_destination,
                returned_amount: args.p_amount,
                credit_repaid: 0,
                holder_balance_after: chips,
                destination_balance_after: 510,
              },
            };
          }
          if (name !== 'fn_club_bank_send') {
            writes.push({ name, ...args });
            const after = {
              fn_agent_wallet_send: 'agent_wallet_after',
              fn_cashier_player_wallet_send: 'player_wallet_after',
              fn_promo_wallet_send: 'sender_promo_after',
              fn_club_promo_wallet_send: 'pot_after',
            }[name];
            if (!after) throw new Error('Unexpected RPC');
            return {
              data: {
                success: true,
                amount: args.p_amount,
                transaction_id: viewer,
                destination: args.p_destination,
                source: 'player_wallet',
                [after]: 1,
                recipient_balance_after: 110,
              },
            };
          }
          expect(name).toBe('fn_club_bank_send');
          writes.push(args);
          return {
            data: {
              success: true,
              amount: 10,
              transaction_id: viewer,
              destination: 'promo_wallet',
              bank_after: 490,
              recipient_balance_after: 30,
            },
          };
        },
      }),
    };
  },
};
function chat(conversation = peer(), actor = viewer) {
  return (
    <MessengerChips
      db={db}
      viewer={actor}
      conversation={conversation}
      account={dockAccount(conversation, actor, 'Player')}
    />
  );
}
beforeEach(() => {
  writes.length = 0;
  approved = true;
  chips = 0;
  refuse = false;
  admin = false;
  wrongDestination = false;
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('navigator', {
    locks: { request: async (_key: string, _opts: unknown, fn: () => unknown) => fn() },
  });
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: {
      configurable: true,
      value: function () {
        this.open = true;
      },
    },
    close: {
      configurable: true,
      value: function () {
        this.open = false;
      },
    },
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
it('hides transfers for another viewer, a self chat, a group and a stale peer', () => {
  const view = render(chat(peer(), recipient));
  expect(screen.queryByText('Send Chips')).toBeNull();
  for (const row of [
    peer(viewer),
    { ...peer(), is_group: true },
    { ...peer(), otherUser: { id: viewer } },
    { ...peer(), isAccounting: true },
  ]) {
    view.rerender(chat(row));
    expect(screen.queryByText('Send Chips')).toBeNull();
    expect(screen.queryByText('Claim Back')).toBeNull();
    expect(screen.queryByTitle('Refresh Kings Club Balance')).toBeNull();
  }
});
it('closes on thread changes and refuses revoked access', async () => {
  const view = render(chat());
  fireEvent.click(screen.getByText('Send Chips'));
  await screen.findByLabelText('Amount');
  view.rerender(chat(peer('30000000-0000-4000-8000-000000000003')));
  expect(screen.queryByRole('dialog')).toBeNull();
  approved = false;
  view.rerender(chat());
  fireEvent.click(screen.getByText('Send Chips'));
  await screen.findByRole('alert');
  expect(screen.queryByText('Confirm Transfer')).toBeNull();
  expect(writes).toHaveLength(0);
});
it('requires an amount and a wallet, pins the DM and submits once on double click', async () => {
  render(chat());
  fireEvent.click(screen.getByText('Send Chips'));
  const confirm = (await screen.findByText('Confirm Transfer')) as HTMLButtonElement;
  expect(confirm.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '10' } });
  expect(confirm.disabled).toBe(true);
  fireEvent.change(screen.getByRole('combobox', { name: /Recipient Wallet/ }), {
    target: { value: 'promo_wallet' },
  });
  expect(writes).toHaveLength(0);
  fireEvent.click(confirm);
  fireEvent.click(confirm);
  await waitFor(() =>
    expect(screen.getByRole('status').textContent).toContain('10 Chips Confirmed')
  );
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({
    p_to_user_id: recipient,
    p_amount: 10,
    p_destination: 'promo_wallet',
    p_op_id: expect.any(String),
  });
  fireEvent.click(screen.getByText('Done'));
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('shows the current player balance, refreshes on demand and after a single immediate claim', async () => {
  render(chat());
  await screen.findByText('0 Chips');
  chips = 12.25;
  fireEvent.click(screen.getByTitle('Refresh Kings Club Balance'));
  await screen.findByText('12.25 Chips');
  fireEvent.click(screen.getByText('Claim Back'));
  const confirm = (await screen.findByText('Confirm Claim Back')) as HTMLButtonElement;
  const amount = screen.getByLabelText('Amount');
  expect(confirm.disabled).toBe(true);
  fireEvent.change(amount, { target: { value: '12.26' } });
  fireEvent.change(screen.getByRole('combobox', { name: /Claim From/ }), {
    target: { value: 'player_wallet' },
  });
  fireEvent.change(screen.getByRole('combobox', { name: /Claim Into/ }), {
    target: { value: 'club_bank' },
  });
  expect(confirm.disabled).toBe(true);
  expect(screen.getByRole('alert').textContent).toContain('Exceeds');
  expect(writes).toHaveLength(0);
  fireEvent.change(amount, { target: { value: '10' } });
  fireEvent.click(confirm);
  fireEvent.click(confirm);
  await screen.findByText('10 Chips Claimed Back · Player Wallet → Club Bank');
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({
    p_from_user_id: recipient,
    p_source: 'player_wallet',
    p_destination: 'club_bank',
    p_op_id: expect.any(String),
    p_amount: 10,
  });
  fireEvent.click(screen.getByText('Done'));
  await screen.findByText('2.25 Chips');
  approved = false;
  fireEvent.click(screen.getByTitle('Refresh Kings Club Balance'));
  await screen.findByText('Unavailable');
  expect(screen.queryByText('2.25 Chips')).toBeNull();
});

it('never claims unavailable chips after a server refusal or leaves a balance on a different chat', async () => {
  chips = 35;
  refuse = true;
  const view = render(chat());
  await screen.findByText('35 Chips');
  fireEvent.click(screen.getByText('Claim Back'));
  const confirm = await screen.findByText('Confirm Claim Back');
  fireEvent.change(screen.getByRole('combobox', { name: /Claim From/ }), {
    target: { value: 'player_wallet' },
  });
  fireEvent.change(screen.getByRole('combobox', { name: /Claim Into/ }), {
    target: { value: 'club_bank' },
  });
  fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '20' } });
  fireEvent.click(confirm);
  await screen.findByText(/Claim Declined/);
  expect(screen.queryByText('Confirm Claim Back')).toBeNull();
  expect(screen.queryByText(/Chips Claimed Back/)).toBeNull();
  view.rerender(chat(peer('30000000-0000-4000-8000-000000000003')));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.queryByText('35 Chips')).toBeNull();
  await screen.findByText('Unavailable');
});

it.each([
  ['agent_wallet', 'fn_agent_wallet_send', 'agent_wallet', '23.01'],
  ['player_wallet', 'fn_cashier_player_wallet_send', 'agent_wallet', '12.01'],
  ['promo_wallet', 'fn_promo_wallet_send', 'cashier_agent_wallet', '20.01'],
  ['club_promo_wallet', 'fn_club_promo_wallet_send', 'cashier_agent_wallet', '11.01'],
])(
  'sends only from the selected %s and caps the amount at its own balance',
  async (source, name, dest, tooMuch) => {
    render(chat());
    fireEvent.click(screen.getByText('Send Chips'));
    const from = await screen.findByRole('combobox', { name: /Send From/ });
    const confirm = screen.getByText('Confirm Transfer') as HTMLButtonElement;
    fireEvent.change(from, { target: { value: source } });
    fireEvent.change(screen.getByRole('combobox', { name: /Recipient Wallet/ }), {
      target: { value: 'agent_wallet' },
    });
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: tooMuch } });
    expect(confirm.disabled).toBe(true);
    expect(writes).toHaveLength(0);
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '10' } });
    fireEvent.click(confirm);
    await screen.findByText(/10 Chips Confirmed/);
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({
      name,
      p_destination: dest,
      p_amount: 10,
      p_to_user_id: recipient,
    });
  }
);

const select = (name: RegExp, value: string) =>
  fireEvent.change(screen.getByRole('combobox', { name }), { target: { value } });
it.each(['owner', 'admin'])(
  'matches Cashier claim choices for %s and clears a stale destination',
  async (role) => {
    admin = role === 'admin';
    chips = 25;
    render(chat());
    fireEvent.click(screen.getByText('Claim Back'));
    const into = (await screen.findByRole('combobox', { name: /Claim Into/ })) as HTMLSelectElement;
    const confirm = screen.getByText('Confirm Claim Back') as HTMLButtonElement;
    expect(into.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '5' } });
    for (const wallet of ['player_wallet', 'agent_wallet', 'promo_wallet']) {
      select(/Claim From/, wallet);
      expect(into.value).toBe('');
      expect(confirm.disabled).toBe(true);
      expect(
        Array.from(into.options)
          .map((o) => o.value)
          .filter(Boolean)
          .sort()
      ).toEqual(claimReturnWallets(wallet, role).sort());
      select(/Claim Into/, wallet === 'promo_wallet' ? 'promo_wallet' : 'agent_wallet');
      expect(confirm.disabled).toBe(false);
    }
    fireEvent.click(confirm);
    await screen.findByText('5 Chips Claimed Back · Promo Wallet → My Promo Wallet');
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({
      p_source: 'promo_wallet',
      p_destination: 'promo_wallet',
      p_amount: 5,
    });
  }
);
it('keeps the chosen wallet pair and retry ID after a mismatched claim response', async () => {
  chips = 20;
  wrongDestination = true;
  render(chat());
  fireEvent.click(screen.getByText('Claim Back'));
  await screen.findByLabelText('Amount');
  select(/Claim From/, 'player_wallet');
  select(/Claim Into/, 'agent_wallet');
  fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '10' } });
  fireEvent.click(screen.getByText('Confirm Claim Back'));
  const retry = await screen.findByText('Retry Same Transfer');
  expect(screen.queryByText(/Chips Claimed Back/)).toBeNull();
  for (const input of screen.getAllByRole('combobox'))
    expect((input as HTMLSelectElement).disabled).toBe(true);
  expect((screen.getByLabelText('Amount') as HTMLInputElement).disabled).toBe(true);
  wrongDestination = false;
  fireEvent.click(retry);
  await screen.findByText('10 Chips Claimed Back · Player Wallet → My Agent Wallet');
  expect(writes).toHaveLength(2);
  expect(writes[0]).toEqual(writes[1]);
  expect(writes[1]).toMatchObject({ p_source: 'player_wallet', p_destination: 'agent_wallet' });
});

it('refreshes an open chat from the cashier on a matching balance event only', async () => {
  chips = 15;
  render(chat());
  await screen.findByText('15 Chips');
  chips = 29;
  const notify = (userId: string, clubId?: string) =>
    act(async () => {
      events.dispatchEvent(
        new CustomEvent('BALANCE_UPDATED', {
          detail: { source: 'cashier', userId, clubId, amount: 999 },
        })
      );
    });
  await notify(viewer);
  await notify(recipient, viewer);
  expect(screen.getByText('15 Chips')).toBeTruthy();
  await notify(recipient, KINGS_CLUB_UUID);
  await screen.findByText('29 Chips');
  approved = false;
  await notify(recipient);
  await screen.findByText('Unavailable');
  expect(screen.queryByText('29 Chips')).toBeNull();
  expect(writes).toHaveLength(0);
});

it('rereads only affected Kings Club chats for the signed-in operator after Cashier sends and claims', async () => {
  chips = 10;
  render(chat());
  await screen.findByText('10 Chips');
  const notify = (
    source: string,
    affectedUserIds: string[],
    userId = viewer,
    clubId: string = KINGS_CLUB_UUID
  ) =>
    act(async () => {
      events.dispatchEvent(
        new CustomEvent('BALANCE_UPDATED', {
          detail: { source, userId, clubId, affectedUserIds, amount: 999 },
        })
      );
    });
  const other = '30000000-0000-4000-8000-000000000003';
  chips = 20;
  await notify('cashier_trade', [other]);
  await notify('cashier_trade', [recipient], other);
  await notify('cashier_trade', [recipient], viewer, other);
  expect(screen.getByText('10 Chips')).toBeTruthy();
  await notify('cashier_trade', [other, recipient]);
  await screen.findByText('20 Chips');
  chips = 4;
  await notify('cashier_trade_claim', [recipient]);
  await screen.findByText('4 Chips');
  chips = 0;
  await notify('cashier_trade_bank_claim', [recipient]);
  await screen.findByText('0 Chips');
  expect(writes).toHaveLength(0);
});

it('never renders Send Chips or Claim Back on official Smarter.Poker platform accounts', () => {
  for (const officialId of OFFICIAL_MESSENGER_IDS) {
    const officialPeer = {
      id: '90000000-0000-4000-8000-000000000090',
      pokerAlias: 'smarterpoker',
      otherUser: { id: officialId, username: 'smarterpoker' },
      kingsManager: { viewerId: viewer, playerId: officialId },
    };
    const { container } = render(
      <MessengerChips
        db={db}
        viewer={viewer}
        conversation={officialPeer}
        account={{
          name: 'Smarter.Poker Official',
          alias: '@smarterpoker',
          adminPath: '/hub/club-arena/clubs/kings-club/members/' + officialId,
        }}
      />
    );
    expect(container.innerHTML).toBe('');
    cleanup();
  }
  expect(writes).toHaveLength(0);
});
