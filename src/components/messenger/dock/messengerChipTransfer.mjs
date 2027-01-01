import {
  cashierSendRoute,
  runAgentWalletOperation,
  confirmedAgentWalletReceipt,
} from '../../../services/AgentWalletIntent';
import { preferredClaimSource } from '../../../services/ownerWalletClaim';
import { preferredSendSource } from '../../../utils/cashierSendWallets';
import { isPlatformFrozenError, PLATFORM_FROZEN_MESSAGE } from '../../../utils/platformFrozen';
import { KINGS_CLUB_UUID } from '../../../lib/constants';
import { dockId } from './messengerDock.mjs';
import { loadChipClubs, STAFF } from './messengerChipClubs.mjs';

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

// The server ties a retry to the whole request, this note included. KINGS CLUB transfers saved on
// a device before every club had the buttons, and the ones World Hub's Messenger saves beside them,
// carry the older note, so a retry there must carry it too.
const noteFor = (clubId) =>
  clubId === KINGS_CLUB_UUID ? 'Kings Club Messenger' : 'Club Messenger';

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

export async function loadClubs(db, viewer, recipient, current) {
  return loadChipClubs(db, await authorize(db, viewer, recipient, current), recipient);
}

/**
 * What may move between these two people in one club. Staff read the club's bank. An agent has his
 * own wallets, and the sends of his that the server will still take back.
 */
export async function loadCashier(db, viewer, recipient, club, current, full = true) {
  const bearer = await authorize(db, viewer, recipient, current);
  const signal = AbortSignal.timeout(30000);
  const staff = STAFF.includes(club.role);
  const call = (name, args) =>
    db.rpc(name, args).setHeader('Authorization', bearer).abortSignal(signal);
  const [access, bank, target, recent] = await Promise.all([
    staff ? call('fn_can_use_club_bank', { p_club_id: club.id }) : { data: true },
    full && staff && call('fn_club_money_panel', { p_club_id: club.id }),
    call('fn_cashier_recipient_wallet_balances', {
      p_club_id: club.id,
      p_user_ids: full ? [recipient, viewer] : [recipient],
    }),
    full && !staff && call('fn_agent_wallet_reversible', { p_club_id: club.id }),
  ]);
  const panel = Array.isArray(bank?.data) ? bank.data[0] : bank?.data;
  const row = Array.isArray(target.data) && target.data.find((r) => r?.user_id === recipient);
  if (
    !current() ||
    access.error ||
    access.data !== true ||
    target.error ||
    !row ||
    (bank &&
      (bank.error ||
        panel?.authorized !== true ||
        panel.club_id !== club.id ||
        !Number.isFinite(panel.club_treasury))) ||
    (recent && (recent.error || !Array.isArray(recent.data)))
  )
    throw new Error('The Club Bank Or Recipient Is Unavailable');
  const wallets = Object.keys(labels).filter((wallet) => Number.isFinite(row[wallet]));
  if (!wallets.length) throw new Error('No Eligible Wallet');
  const sources = {};
  if (full) {
    if (staff) sources.club_bank = panel.club_treasury;
    const self = target.data.find((r) => r?.user_id === viewer);
    for (const key of Object.keys(labels)) {
      if (Number.isFinite(self?.[key])) sources[key] = self[key];
    }
    if (staff && Number.isFinite(panel.club_promo_wallet))
      sources.club_promo_wallet = panel.club_promo_wallet;
  }
  const sends = recent
    ? recent.data.filter(
        (send) =>
          send?.to_user_id === recipient &&
          dockId(send.transaction_id) &&
          Number.isFinite(send.remaining) &&
          send.remaining > 0 &&
          wallets.includes(send.destination)
      )
    : null;
  return { club, staff, sources, viewer, wallets, row, sends };
}

/** Where a send opens: the wallet that holds the chips (CLAUDE.md 10.91), into the usual wallet. */
export function openingSend({ staff, sources, wallets }) {
  const source = preferredSendSource(
    sources,
    staff ? 'club_bank' : 'agent_wallet',
    Object.keys(sources)
  );
  const into =
    source === 'club_bank' ? ['agent_wallet', 'player_wallet'] : ['player_wallet', 'agent_wallet'];
  return { source, wallet: into.find((key) => wallets.includes(key)) ?? wallets[0] };
}

/** Where a claim opens: the wallet of theirs that holds the chips, or an agent's newest send. */
export function openingClaim(cashier) {
  const send = cashier.sends?.[0] ?? null;
  const wallet = cashier.staff
    ? preferredClaimSource(
        cashier.row,
        cashier.wallets.includes('player_wallet') ? 'player_wallet' : 'agent_wallet',
        cashier.wallets
      )
    : (send?.destination ?? '');
  return { wallet, send: send?.transaction_id ?? '', claimInto: usualReturn(cashier, wallet) };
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

/** Chips go back where they usually come from: the bank for staff, his own wallet for an agent. */
export function usualReturn(cashier, wallet) {
  const allowed = claimDestinations(cashier, wallet);
  const usual =
    wallet === 'promo_wallet'
      ? ['club_promo_wallet', 'promo_wallet']
      : ['club_bank', 'agent_wallet'];
  return usual.find((key) => allowed.includes(key)) ?? allowed[0] ?? '';
}

/** The most this form can move: a wallet's balance, or what is left of an agent's own send. */
export function movable(cashier, { claim, source, wallet, send }) {
  if (!cashier) return undefined;
  if (!claim) return cashier.sources[source];
  if (cashier.staff) return cashier.row[wallet];
  const chosen = cashier.sends.find((one) => one.transaction_id === send);
  return chosen ? Math.min(chosen.remaining, cashier.row[wallet]) : undefined;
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
  return transfer(db, viewer, recipient, current, cashier, text, { wallet, source });
}

export function claimChips(
  db,
  viewer,
  recipient,
  current,
  cashier,
  text,
  wallet,
  claimInto,
  send = null
) {
  if (!claimDestinations(cashier, wallet).includes(claimInto))
    throw new Error('Choose An Eligible Return Wallet');
  return transfer(db, viewer, recipient, current, cashier, text, {
    claim: true,
    wallet,
    claimInto,
    send,
  });
}

// A refusal the database raised ended its own transaction, so nothing moved.
const RAISED = [
  [
    /SETTLEMENT_FROZEN/,
    'This Club Is Closing Its Books. Nothing Moved. Please Try Again In A Few Minutes.',
  ],
  [/CLUB_RETIRED/, 'This Club Is Closed, So Its Chips Cannot Move.'],
  [/MEMBERSHIP_DEPARTED/, 'That Person Has Left This Club.'],
  [/SESSION_REVOKED/, 'You Are Signed Out. Sign In Again To Move Chips.'],
  [/cashier_agent_inactive/, 'Your Agent Account In This Club Is Not Active.'],
];

/** What to tell the sender when the server said no, or null when it is not known what happened. */
export function refusalSentence(data, error) {
  if (!error) return data?.success === false ? String(data.error || '').trim() : null;
  const raised = RAISED.find(([words]) => words.test(error.message || ''));
  if (raised) return raised[1];
  return isPlatformFrozenError(error) ? PLATFORM_FROZEN_MESSAGE : null;
}

function transfer(db, viewer, recipient, current, cashier, text, choice) {
  const { claim = false, wallet, send } = choice;
  const managerWallet = claim ? choice.claimInto : choice.source;
  const clubId = cashier.club.id;
  const amount = chipAmount(text);
  const available = movable(cashier, choice);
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
  const undoes = claim && !cashier.staff ? send : undefined;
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
      undoes,
    },
    async ({ operationId }) => {
      const bearer = await authorize(db, viewer, recipient, current);
      const args = {
        p_club_id: clubId,
        p_amount: amount,
        p_destination: destination,
        p_reason: noteFor(clubId),
        p_op_id: operationId,
      };
      const request = claim
        ? db.rpc('fn_club_wallet_claim_back', {
            ...args,
            p_from_user_id: recipient,
            p_source: wallet,
            ...(undoes ? { p_transaction_id: undoes } : {}),
          })
        : db.rpc(route.rpc, { ...args, p_to_user_id: recipient });
      const { data, error } = await request
        .setHeader('Authorization', bearer)
        .abortSignal(AbortSignal.timeout(30000));
      if (error?.message?.includes('SECOND_FACTOR_REQUIRED'))
        throw new Error('SECOND_FACTOR_REQUIRED');
      const refusal = refusalSentence(data, error);
      if (refusal !== null)
        throw Object.assign(new Error(claim ? 'Claim Refused' : 'Send Refused'), {
          sentence: refusal,
        });
      // Taking back a send made on credit pays that credit first.
      const repaid = undoes ? data?.credit_repaid : 0;
      const confirmed = claim
        ? data?.success === true &&
          dockId(data.transaction_id) &&
          data.op_id === operationId &&
          data.amount === amount &&
          Number.isFinite(repaid) &&
          repaid >= 0 &&
          data.credit_repaid === repaid &&
          Math.round((data.returned_amount + repaid) * 100) === Math.round(amount * 100) &&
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
