import {
  cashierSendRoute,
  runAgentWalletOperation,
  confirmedAgentWalletReceipt,
} from '../../../services/AgentWalletIntent';
import { dockId } from './messengerDock.mjs';

import { KINGS_CLUB_UUID as clubId } from '../../../lib/constants';
export const labels = {
  agent_wallet: 'Agent Wallet',
  promo_wallet: 'Promo Wallet',
  player_wallet: 'Player Wallet',
};

export const sourceLabels = {
  club_bank: 'Club Bank',
  ...labels,
  club_promo_wallet: 'Club Promo Wallet',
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

export async function loadCashier(db, viewer, recipient, current, includeBank = true) {
  const bearer = await authorize(db, viewer, recipient, current);
  const signal = AbortSignal.timeout(30000);
  const [access, bank, target] = await Promise.all([
    db
      .rpc('fn_can_use_club_bank', { p_club_id: clubId })
      .setHeader('Authorization', bearer)
      .abortSignal(signal),
    includeBank &&
      db
        .rpc('fn_club_money_panel', { p_club_id: clubId })
        .setHeader('Authorization', bearer)
        .abortSignal(signal),
    db
      .rpc('fn_cashier_recipient_wallet_balances', {
        p_club_id: clubId,
        p_user_ids: includeBank ? [recipient, viewer] : [recipient],
      })
      .setHeader('Authorization', bearer)
      .abortSignal(signal),
  ]);
  const panel = Array.isArray(bank?.data) ? bank.data[0] : bank?.data;
  const row = Array.isArray(target.data) && target.data.find((r) => r?.user_id === recipient);
  if (
    !current() ||
    access.error ||
    access.data !== true ||
    target.error ||
    !row ||
    (includeBank &&
      (bank.error ||
        panel?.authorized !== true ||
        panel.club_id !== clubId ||
        !Number.isFinite(panel.club_treasury)))
  )
    throw new Error('The Club Bank Or Recipient Is Unavailable');
  const wallets = Object.keys(labels).filter((wallet) => Number.isFinite(row[wallet]));
  if (!wallets.length) throw new Error('No Eligible Wallet');
  const sources = {};
  if (includeBank) {
    sources.club_bank = panel.club_treasury;
    const self = target.data.find((r) => r?.user_id === viewer);
    for (const key of Object.keys(labels)) {
      if (Number.isFinite(self?.[key])) sources[key] = self[key];
    }
    if (Number.isFinite(panel.club_promo_wallet))
      sources.club_promo_wallet = panel.club_promo_wallet;
  }
  return { balance: panel?.club_treasury, sources, viewer, wallets, row };
}

// The authorized panel and the claimant's own balance row are the source
// of eligible accounts. An admin's absent Player Wallet is not a zero balance.
// A direct claim never queues future debt or converts promo chips into cash.
export const returnLabels = {
  club_bank: 'Club Bank',
  player_wallet: 'My Player Wallet',
  agent_wallet: 'My Agent Wallet',
  promo_wallet: 'My Promo Wallet',
  club_promo_wallet: 'Club Promo Wallet',
};

export function claimDestinations(cashier, wallet) {
  if (!cashier?.wallets.includes(wallet)) return [];
  return Object.keys(returnLabels).filter(
    (key) =>
      Number.isFinite(cashier.sources[key]) &&
      (wallet !== 'promo_wallet' || key === 'promo_wallet' || key === 'club_promo_wallet')
  );
}

export function sendChips(
  db,
  viewer,
  recipient,
  current,
  cashier,
  text,
  wallet,
  source = 'club_bank'
) {
  return transfer(db, viewer, recipient, current, cashier, text, wallet, false, source);
}

export function claimChips(db, viewer, recipient, current, cashier, text, wallet, claimInto) {
  if (!claimDestinations(cashier, wallet).includes(claimInto))
    throw new Error('Choose An Eligible Return Wallet');
  return transfer(db, viewer, recipient, current, cashier, text, wallet, true, claimInto);
}

function transfer(db, viewer, recipient, current, cashier, text, wallet, claim, managerWallet) {
  const amount = chipAmount(text);
  const available = claim ? cashier.row[wallet] : cashier.sources[managerWallet];
  if (
    !current() ||
    viewer !== cashier.viewer ||
    !validPair(viewer, recipient) ||
    !amount ||
    !Number.isFinite(available) ||
    amount > available ||
    cashier.row.user_id !== recipient ||
    !cashier.wallets.includes(wallet)
  )
    throw new Error('Check The Recipient, Wallet And Amount');
  const route = claim ? null : cashierSendRoute(managerWallet, wallet);
  const kind = claim ? 'club_bank_claim' : route.kind;
  const destination = claim ? managerWallet : route.destination;
  return runAgentWalletOperation(
    {
      userId: viewer,
      clubId,
      targetId: recipient,
      kind,
      amount,
      destination: wallet,
      claimInto: claim ? destination : undefined,
    },
    async ({ operationId }) => {
      const bearer = await authorize(db, viewer, recipient, current);
      const args = {
        p_club_id: clubId,
        p_amount: amount,
        p_destination: destination,
        p_reason: 'Kings Club Messenger',
        p_op_id: operationId,
      };
      const request = claim
        ? db.rpc('fn_club_wallet_claim_back', {
            ...args,
            p_from_user_id: recipient,
            p_source: wallet,
          })
        : db.rpc(route.rpc, { ...args, p_to_user_id: recipient });
      const { data, error } = await request
        .setHeader('Authorization', bearer)
        .abortSignal(AbortSignal.timeout(30000));
      if (error?.message?.includes('SECOND_FACTOR_REQUIRED'))
        throw new Error('SECOND_FACTOR_REQUIRED');
      if (!error && data?.success === false)
        throw new Error(claim ? 'Claim Refused' : 'Send Refused');
      const confirmed = claim
        ? data?.success === true &&
          dockId(data.transaction_id) &&
          data.op_id === operationId &&
          data.amount === amount &&
          data.returned_amount === amount &&
          data.credit_repaid === 0 &&
          data.source === wallet &&
          data.destination === destination &&
          Number.isFinite(data.holder_balance_after) &&
          data.holder_balance_after >= 0 &&
          Number.isFinite(data.destination_balance_after) &&
          data.destination_balance_after >= 0
        : confirmedAgentWalletReceipt(data, amount, kind, wallet);
      if (error || !confirmed) throw new Error('Transfer Not Confirmed');
    }
  );
}
