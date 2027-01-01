import type { ClaimDestination } from '../components/wallet/claimReturnWallets';
import type { SendSource } from '../utils/cashierSendWallets';
import {
  createGenerationCoordinator,
  type PreparedOperation,
  type CapturedOperation,
  type AdmittedOperation,
} from '../lib/DurableOperationCoordinator';
import { uuid } from '../utils/uuid';
import { isEntityId } from '../utils/entityId';

// No payload or account data is persisted: only a SHA-256 scope and operation UUID.
// Keep uncertain identities across logout/reload; never expire an unknown outcome.
const PREFIX = 'smarter-poker:agent-wallet-operation:v1:';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function assertChipAmount(amount: number): void {
  if (
    !Number.isFinite(amount) ||
    amount <= 0 ||
    amount > 1e9 ||
    Math.round(amount * 100) / 100 !== amount
  ) {
    throw new Error('Enter A Positive Chip Amount With At Most Two Decimal Places');
  }
}

/**
 * The wallet an agent or club bank send credits. Promo Wallet joined Player and
 * Agent on 2026-10-16 (Dan, 2026-10-15: "SELECTABLE TO SEND TO ANY WALLET I
 * WANT THAT THE USER HAS (PLAYER WALLET, AGENT WALLET, PROMO WALLET ETC)").
 */
export type AgentWalletDestination = 'player_wallet' | 'agent_wallet' | 'promo_wallet';

const sendRoutes = {
  club_bank: { kind: 'club_bank_send', rpc: 'fn_club_bank_send', after: 'bank_after' },
  agent_wallet: { kind: 'agent_send', rpc: 'fn_agent_wallet_send', after: 'agent_wallet_after' },
  player_wallet: {
    kind: 'player_send',
    rpc: 'fn_cashier_player_wallet_send',
    after: 'player_wallet_after',
  },
  promo_wallet: { kind: 'promo_send', rpc: 'fn_promo_wallet_send', after: 'sender_promo_after' },
  club_promo_wallet: {
    kind: 'club_promo_send',
    rpc: 'fn_club_promo_wallet_send',
    after: 'pot_after',
  },
} as const;

// Promo RPCs interpret legacy 'agent_wallet' as a promo credit. Use the
// explicit Cashier destinations for both the request and its receipt.
function wireDestination(kind: AgentWalletIntent['kind'], destination: AgentWalletDestination) {
  if (kind === 'promo_send' || kind === 'club_promo_send') {
    if (destination === 'agent_wallet') return 'cashier_agent_wallet';
    if (destination === 'promo_wallet') return 'cashier_promo_wallet';
  }
  return destination;
}

export function cashierSendRoute(source: SendSource, destination: AgentWalletDestination) {
  if (
    !Object.prototype.hasOwnProperty.call(sendRoutes, source) ||
    !['agent_wallet', 'player_wallet', 'promo_wallet'].includes(destination)
  )
    throw new Error('Invalid Cashier Wallet');
  const route = sendRoutes[source];
  return {
    kind: route.kind,
    rpc: route.rpc,
    destination: wireDestination(route.kind, destination),
  };
}

export interface AgentWalletIntent {
  userId: string;
  clubId: string;
  targetId: string;
  kind:
    | 'self_stake'
    | (typeof sendRoutes)[SendSource]['kind']
    | 'club_bank_claim'
    | 'cashout_request'
    | 'cashout_approve'
    | 'cashout_decline'
    | 'cashout_cancel';
  amount: number;
  destination?: AgentWalletDestination;
  // For claims, destination denotes the member's wallet in the legacy scope.
  claimInto?: ClaimDestination;
  /** The send an agent is taking back: two sends of one amount are two claims. */
  undoes?: string;
  note?: string;
}

// Keep existing unresolved claims retriable. A tag prevents a player -> agent
// return from sharing the old agent -> bank identity. Match Hub's clubBankIntent.
function claimScope(intent: AgentWalletIntent): string[] {
  const priorReturn = intent.destination === 'promo_wallet' ? 'club_promo_wallet' : 'club_bank';
  return [
    ...(intent.kind === 'club_bank_claim' && intent.claimInto && intent.claimInto !== priorReturn
      ? ['claim_into', intent.claimInto]
      : []),
    ...(intent.kind === 'club_bank_claim' && intent.undoes ? ['undoes', intent.undoes] : []),
  ];
}

export interface AgentWalletOperation {
  key: string;
  operationId: string;
}

export async function reserveAgentWalletOperation(
  intent: AgentWalletIntent
): Promise<AgentWalletOperation> {
  if (intent.kind.startsWith('cashout_')) {
    throw new Error('Prepare The Cashout Before Starting It');
  }
  assertChipAmount(intent.amount);
  if (![intent.userId, intent.clubId, intent.targetId].every((id) => isEntityId(id))) {
    throw new Error('The Transfer Account Could Not Be Verified');
  }
  if (!globalThis.crypto?.subtle || typeof navigator === 'undefined' || !navigator.locks) {
    throw new Error('This Browser Cannot Safely Save The Transfer Request');
  }
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(
      JSON.stringify([
        intent.userId.toLowerCase(),
        intent.clubId.toLowerCase(),
        intent.targetId.toLowerCase(),
        intent.kind,
        'club_chips',
        intent.amount.toFixed(2),
        // Preserve existing player-wallet reservations across this upgrade.
        // Cashout kinds never reach here (refused above), so the digest has no
        // note element; prepareAgentCashoutOperation owns the cashout digest.
        // A non-player destination names itself, so an Agent Wallet key is
        // unchanged and a Promo Wallet send can never share a Player key.
        ...(intent.destination && intent.destination !== 'player_wallet'
          ? [intent.destination]
          : []),
        ...claimScope(intent),
      ])
    )
  );
  const hash = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, '0')
  ).join('');
  const key = PREFIX + hash;
  return navigator.locks.request(key, { mode: 'exclusive' }, () => {
    const storage = window.localStorage;
    // A different tab may acknowledge and remove the shared reservation while
    // this tab still has an uncertain response. Its own durable identity wins.
    const session = window.sessionStorage;
    const prior = session.getItem(key) ?? storage.getItem(key);
    if (prior !== null) {
      if (!UUID.test(prior)) throw new Error('The Saved Transfer Request Could Not Be Verified');
      session.setItem(key, prior);
      if (session.getItem(key) !== prior) {
        throw new Error('The Transfer Request Could Not Be Saved');
      }
      return { key, operationId: prior };
    }
    const operationId = uuid();
    if (!UUID.test(operationId)) throw new Error('The Transfer Request Could Not Be Created');
    storage.setItem(key, operationId);
    if (storage.getItem(key) !== operationId) {
      throw new Error('The Transfer Request Could Not Be Saved');
    }
    session.setItem(key, operationId);
    if (session.getItem(key) !== operationId) {
      throw new Error('The Transfer Request Could Not Be Saved');
    }
    return { key, operationId };
  });
}

export async function completeAgentWalletOperation(
  operation: AgentWalletOperation,
  isCurrent: () => boolean = () => true
): Promise<void> {
  // A cleanup failure must retain the original retry identity, never turn a
  // confirmed transaction into an apparent failure that invites another send.
  try {
    await navigator.locks.request(operation.key, { mode: 'exclusive' }, () => {
      if (!isCurrent()) return;
      if (window.sessionStorage.getItem(operation.key) === operation.operationId) {
        window.sessionStorage.removeItem(operation.key);
      }
      if (window.localStorage.getItem(operation.key) === operation.operationId) {
        window.localStorage.removeItem(operation.key);
      }
    });
  } catch {
    // The next submission safely replays the confirmed server receipt.
  }
}

// A failed call alone never releases an identity. Only a final refusal read
// from the actor's own receipt permits a later, deliberately new submission.
async function releaseRefusedSend(intent: AgentWalletIntent, operation: AgentWalletOperation) {
  if (!intent.kind.endsWith('_send')) return;
  try {
    const { supabase } = await import('../lib/supabase');
    const { data, error } = await supabase.rpc('fn_cashier_recovery_receipts', {
      p_club_id: intent.clubId,
      p_operation_ids: [operation.operationId],
      p_ticket_keys: [],
    });
    if (error || !Array.isArray(data?.operations) || data.operations.length !== 1) return;
    const row = data.operations[0];
    if (
      row?.operation_id === operation.operationId &&
      row.receipt?.op_id === operation.operationId &&
      row.receipt.success === false &&
      row.receipt.refused === true &&
      row.receipt.closed_without_send === true &&
      row.receipt.transaction_id == null
    ) {
      await completeAgentWalletOperation(operation);
    }
  } catch {
    // Receipt lookup unavailable. Preserve the original key and submission error.
  }
}

// Coalesce the complete request, not only storage reservation. Otherwise a fast
// acknowledgement can clear the ID before another overlapping digest resolves.
const submissions = new Map<string, Promise<true>>();

export function runAgentWalletOperation(
  intent: AgentWalletIntent,
  submit: (operation: AgentWalletOperation) => Promise<void>
): Promise<true> {
  if (intent.kind.startsWith('cashout_')) {
    throw new Error('Prepare The Cashout Before Starting It');
  }
  assertChipAmount(intent.amount);
  const scope = JSON.stringify([
    intent.userId.toLowerCase(),
    intent.clubId.toLowerCase(),
    intent.targetId.toLowerCase(),
    intent.kind,
    intent.amount.toFixed(2),
    // The same destination element as the stored key, for the same reason.
    ...(intent.destination && intent.destination !== 'player_wallet' ? [intent.destination] : []),
    ...claimScope(intent),
  ]);
  const pending = submissions.get(scope);
  if (pending) return pending;
  const request = (async () => {
    const operation = await reserveAgentWalletOperation(intent);
    try {
      await submit(operation);
      await completeAgentWalletOperation(operation);
      return true as const;
    } catch (error) {
      await releaseRefusedSend(intent, operation);
      throw error;
    }
  })().finally(() => {
    if (submissions.get(scope) === request) submissions.delete(scope);
  });
  submissions.set(scope, request);
  return request;
}

export function confirmedAgentWalletReceipt(
  value: unknown,
  amount: number,
  kind: AgentWalletIntent['kind'],
  destination: AgentWalletDestination = 'player_wallet'
): boolean {
  // Cashout receipts have a separate strict event/document contract in CashoutService.
  if (kind === 'club_bank_claim' || kind.startsWith('cashout_')) return false;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const r = value as Record<string, unknown>;
  const balance = kind === 'self_stake' ? r.player_wallet_after : r.recipient_balance_after;
  if (kind === 'player_send' && r.source !== 'player_wallet') return false;
  const route = Object.values(sendRoutes).find((entry) => entry.kind === kind);
  const sourceBalance = kind === 'self_stake' ? r.agent_wallet_after : route && r[route.after];
  return (
    r.success === true &&
    typeof r.transaction_id === 'string' &&
    UUID.test(r.transaction_id) &&
    r.amount === amount &&
    typeof sourceBalance === 'number' &&
    Number.isFinite(sourceBalance) &&
    sourceBalance >= 0 &&
    typeof balance === 'number' &&
    Number.isFinite(balance) &&
    balance >= 0 &&
    (kind === 'self_stake' || r.destination === wireDestination(kind, destination))
  );
}

// Cashouts retain their exact original storage namespaces, migration and digest.
// Only the durable generation mechanics are shared with other operation adapters.
type CashoutKind = Extract<AgentWalletIntent['kind'], `cashout_${string}`>;
export interface AgentCashoutIntent {
  userId: string;
  clubId: string;
  targetId: string;
  kind: CashoutKind;
  amount: number;
  note?: string;
}
export type PreparedAgentCashoutOperation = PreparedOperation;
export type CapturedAgentCashoutStart = CapturedOperation;
export type AdmittedAgentCashoutStart = AdmittedOperation;
const cashoutGenerations = createGenerationCoordinator({
  historyPrefix: 'smarter-poker:cashout-generations:v2:',
  legacyPrefix: PREFIX,
  markerPrefix: 'cashout-generations:v2:',
  allowLegacyAdoption: true,
  identityError:
    'The Saved Cashout Identity Could Not Be Verified. Keep This Request And Refresh Its Outcome.',
  storageError: 'This Browser Cannot Safely Save The Cashout Request',
  scopeError: 'The Account Or Cashout Changed. Refresh To Check Its Outcome.',
});
export async function prepareAgentCashoutOperation(
  intent: AgentCashoutIntent,
  isCurrent: () => boolean
): Promise<PreparedAgentCashoutOperation> {
  if (
    !globalThis.crypto?.subtle ||
    !globalThis.crypto?.getRandomValues ||
    typeof window === 'undefined' ||
    typeof navigator === 'undefined' ||
    !navigator.locks
  )
    throw new Error('This Browser Cannot Safely Save The Cashout Request');
  void window.localStorage;
  void window.sessionStorage;
  if (!isCurrent())
    throw new Error('The Account Or Cashout Changed. Refresh To Check Its Outcome.');
  assertChipAmount(intent.amount);
  if (
    ![intent.userId, intent.clubId, intent.targetId].every(
      (id) =>
        typeof id === 'string' &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id) &&
        id !== '00000000-0000-0000-0000-000000000000'
    ) ||
    !['cashout_request', 'cashout_approve', 'cashout_decline', 'cashout_cancel'].includes(
      intent.kind
    ) ||
    (intent.note !== undefined && typeof intent.note !== 'string')
  ) {
    throw new Error(
      'The Saved Cashout Identity Could Not Be Verified. Keep This Request And Refresh Its Outcome.'
    );
  }
  const repeatable = intent.kind === 'cashout_request';
  // Exactly the old digest: playerId is intentionally not added to its schema.
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(
      JSON.stringify([
        intent.userId,
        intent.clubId,
        intent.targetId,
        intent.kind,
        'club_chips',
        intent.amount.toFixed(2),
        (intent.note ?? '').trim(),
      ])
    )
  );
  if (!isCurrent())
    throw new Error('The Account Or Cashout Changed. Refresh To Check Its Outcome.');
  const hash = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, '0')
  ).join('');
  return cashoutGenerations.prepare(hash, repeatable, isCurrent);
}
export const captureAgentCashoutStart = cashoutGenerations.capture;
export const captureAgentCashoutReceiptCheck = cashoutGenerations.recapture;
export const admitAgentCashoutStart = cashoutGenerations.admit;
export const acknowledgeAgentCashoutStart = cashoutGenerations.acknowledge;
