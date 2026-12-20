import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { webcrypto } from 'node:crypto';
import MessengerChips from '../../src/components/messenger/dock/MessengerChips';
import { dockAccount } from '../../src/components/messenger/dock/messengerDock.mjs';
import { KINGS_CLUB_UUID } from '../../src/lib/constants';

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
            return { data: { authorized: true, club_id: KINGS_CLUB_UUID, club_treasury: 500 } };
          if (name === 'fn_cashier_recipient_wallet_balances')
            return {
              data: [{ user_id: recipient, agent_wallet: 100, promo_wallet: 20, player_wallet: 0 }],
            };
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
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'promo_wallet' } });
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
