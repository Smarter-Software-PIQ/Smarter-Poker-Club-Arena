import {
  runAgentWalletOperation,
  confirmedAgentWalletReceipt,
} from '../../../services/AgentWalletIntent';
import { dockId } from './messengerDock.mjs';

import { KINGS_CLUB_UUID as clubId } from '../../../lib/constants';
const kind = 'club_bank_send';
export const labels = {
  agent_wallet: 'Agent Wallet',
  promo_wallet: 'Promo Wallet',
  player_wallet: 'Player Wallet',
};

export function chipAmount(text) {
  if (!/^\d+(?:\.\d{1,2})?$/.test(text)) return null;
  const n = Number(text);
  return n > 0 && n <= 1e9 ? n : null;
}

function validPair(viewer, recipient) {
  return dockId(viewer) && dockId(recipient) && viewer !== recipient;
}

// Freeze the signed-in actor across session refresh and the asynchronous lock.
// Supabase verifies the token and the Cashier rechecks authority at the write.
async function authorize(db, viewer, recipient, current) {
  const { data, error } = await db.auth.getSession();
  const session = data?.session;
  if (
    !validPair(viewer, recipient) ||
    error ||
    !session?.access_token ||
    session.user.id !== viewer ||
    !current()
  )
    throw new Error('Account Changed');
  return 'Bearer ' + session.access_token;
}

export async function loadCashier(db, viewer, recipient, current) {
  const bearer = await authorize(db, viewer, recipient, current);
  const signal = AbortSignal.timeout(30000);
  const [access, bank, target] = await Promise.all([
    db
      .rpc('fn_can_use_club_bank', { p_club_id: clubId })
      .setHeader('Authorization', bearer)
      .abortSignal(signal),
    db
      .rpc('fn_club_money_panel', { p_club_id: clubId })
      .setHeader('Authorization', bearer)
      .abortSignal(signal),
    db
      .rpc('fn_cashier_recipient_wallet_balances', {
        p_club_id: clubId,
        p_user_ids: [recipient],
      })
      .setHeader('Authorization', bearer)
      .abortSignal(signal),
  ]);
  const panel = Array.isArray(bank.data) ? bank.data[0] : bank.data;
  const row = Array.isArray(target.data) && target.data.find((r) => r?.user_id === recipient);
  if (
    !current() ||
    access.error ||
    access.data !== true ||
    bank.error ||
    target.error ||
    panel?.authorized !== true ||
    panel.club_id !== clubId ||
    !Number.isFinite(panel.club_treasury) ||
    !row
  )
    throw new Error('The Club Bank Or Recipient Is Unavailable');
  const wallets = Object.keys(labels).filter((wallet) => Number.isFinite(row[wallet]));
  if (!wallets.length) throw new Error('No Eligible Wallet');
  return { balance: panel.club_treasury, wallets, row };
}

export function sendChips(db, viewer, recipient, current, cashier, text, destination) {
  const amount = chipAmount(text);
  if (
    !current() ||
    !validPair(viewer, recipient) ||
    !amount ||
    amount > cashier.balance ||
    cashier.row.user_id !== recipient ||
    !cashier.wallets.includes(destination)
  )
    throw new Error('Check The Recipient, Wallet And Amount');
  return runAgentWalletOperation(
    {
      userId: viewer,
      clubId,
      targetId: recipient,
      kind,
      amount,
      destination,
    },
    async ({ operationId }) => {
      const bearer = await authorize(db, viewer, recipient, current);
      const { data, error } = await db
        .rpc('fn_club_bank_send', {
          p_club_id: clubId,
          p_to_user_id: recipient,
          p_amount: amount,
          p_destination: destination,
          p_reason: 'Kings Club Messenger',
          p_op_id: operationId,
        })
        .setHeader('Authorization', bearer)
        .abortSignal(AbortSignal.timeout(30000));
      if (error || !confirmedAgentWalletReceipt(data, amount, kind, destination)) {
        if (error?.message?.includes('SECOND_FACTOR_REQUIRED'))
          throw new Error('SECOND_FACTOR_REQUIRED');
        throw new Error('Transfer Not Confirmed');
      }
    }
  );
}
