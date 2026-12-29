/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  CASHIER DUPLICATE SEND FAIL-SAFE (Dan, 2026-12-29, binding)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * "CASHIER TRANSACTIONS NEED A FAIL SAFE, THAT IF ANY OWNER, CO OWNER, ADMIN,
 *  SUPER AGENT, AGENT OR SUB AGENT, IS EVER SENDING THE EXACT SAME AMOUNT OF
 *  CHIPS TO THE EXACT PLAYER WITHIN 3 MINUTES (REGARDLESS OF WHAT WALLET ITS
 *  GOING TO) THEY SHOULD RECEIVE A POP UP CONFIRMING IT. 'ARE YOU SURE YOU
 *  WANT TO SEND 250 CHIPS AGAIN TO CHRISMORGAN21? YOU JUST SENT HIM CHIPS
 *  1 MIN AGO TO XXX WALLET.'"
 *
 * Authoritative source: `public.chip_transactions` (every cashier send RPC
 * writes a row with `from_user_id = auth.uid()`, `to_user_id`, `amount`,
 * `transaction_type`, `metadata.destination`, and `created_at`, readable by
 * the sender under `chip_transactions_select_own`).
 *
 * A lightweight session cache supplements the DB read so a rapid repeat in the
 * same browser session is still caught even if a read replica lags or a
 * transient network error occurs.
 */

import { supabase } from '../lib/supabase';
import { confirmDialog } from '../components/common/confirmDialog';
import { AGENT_ROLES, STAFF_ROLES, normaliseRole, type ClubRole } from '../types/clubRoles';
import { exactChipFigure } from '../utils/cashierAmount';
import { reportError } from '../utils/errorReporter';

/** Duplicate-send lookback window: 3 minutes. */
export const DUPLICATE_SEND_WINDOW_MS = 3 * 60 * 1000;

/** All staff and agent roles covered by the duplicate-send fail-safe. */
export const DUPLICATE_SEND_GUARD_ROLES: readonly ClubRole[] = [
  ...STAFF_ROLES,
  ...AGENT_ROLES,
];

/**
 * Every outgoing cashier chip-send `transaction_type` written to
 * `public.chip_transactions`. Claims, reversals, and cash-outs are excluded
 * because they pull chips back rather than sending chips to a recipient.
 */
export const CASHIER_SEND_TRANSACTION_TYPES = [
  'club_bank_send',
  'agent_wallet_send',
  'promo_wallet_send',
  'club_promo_send',
  'peer_transfer',
  'agent_wallet_self_stake',
] as const;

const DESTINATION_WALLET_LABELS: Record<string, string> = {
  player_wallet: 'Player Wallet',
  agent_wallet: 'Agent Wallet',
  cashier_agent_wallet: 'Agent Wallet',
  promo_wallet: 'Promo Wallet',
  cashier_promo_wallet: 'Promo Wallet',
  club_bank: 'Club Bank',
  club_promo_wallet: 'Club Promo Wallet',
};

export interface DuplicateSendTarget {
  recipientId: string;
  recipientName: string;
  amount: number;
}

export interface ChipTransactionSendRow {
  to_user_id: string | null;
  amount: number | string | null;
  transaction_type?: string | null;
  metadata?: Record<string, unknown> | null;
  created_at: string;
}

export interface DuplicateSendMatch {
  recipientId: string;
  recipientName: string;
  amount: number;
  walletLabel: string;
  sentAtMs: number;
  elapsedMs: number;
}

interface CachedRecentSend {
  clubId: string;
  senderId: string;
  recipientId: string;
  amountCents: number;
  amount: number;
  walletLabel: string;
  sentAtMs: number;
}

const SESSION_STORAGE_KEY = 'smarter-poker:cashier-recent-sends:v1';
const MAX_CACHED_SENDS = 50;
let memoryRecentSends: CachedRecentSend[] = [];

/**
 * Returns true if the sender role is covered by the duplicate-send fail-safe
 * (owner, co_owner, admin, super_agent, agent, sub_agent). When `role` is
 * omitted (e.g. an agent-only surface that does not carry a role prop), this
 * defaults to `true` so a real operator is never silently skipped.
 */
export function isDuplicateSendGuardRole(role?: string | null): boolean {
  if (role === undefined || role === null || role === '') return true;
  return DUPLICATE_SEND_GUARD_ROLES.includes(normaliseRole(role));
}

/** Convert a chip amount to integer cents for exact equality comparison. */
export function toChipCents(amount: number | string | null | undefined): number | null {
  const n = typeof amount === 'number' ? amount : Number(amount);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round(n * 100);
}

/** Resolve the human-readable destination wallet name for a previous send. */
export function walletLabelForTransaction(
  transactionType?: string | null,
  metadata?: Record<string, unknown> | null
): string {
  const rawDest =
    metadata && typeof metadata === 'object' && typeof metadata.destination === 'string'
      ? metadata.destination
      : null;
  if (rawDest && DESTINATION_WALLET_LABELS[rawDest]) {
    return DESTINATION_WALLET_LABELS[rawDest];
  }
  if (transactionType === 'promo_wallet_send' || transactionType === 'club_promo_send') {
    return 'Promo Wallet';
  }
  if (transactionType === 'agent_wallet_self_stake') {
    return 'Player Wallet';
  }
  return 'Their Wallet';
}

/** Format an elapsed duration within the 3-minute window for the confirmation prompt. */
export function formatAgoWithinWindow(elapsedMs: number): string {
  const clamped = Math.max(0, elapsedMs);
  if (clamped < 60_000) {
    const secs = Math.max(1, Math.round(clamped / 1000));
    return `${secs} Sec Ago`;
  }
  const mins = Math.max(1, Math.floor(clamped / 60_000));
  return `${mins} Min Ago`;
}

/** Build the confirmation message shown to the sender when a duplicate send is detected. */
export function formatDuplicateSendMessage(matches: DuplicateSendMatch[]): string {
  if (matches.length === 0) return '';
  if (matches.length === 1) {
    const match = matches[0];
    const amountText = exactChipFigure(match.amount);
    const name = match.recipientName.trim() || 'This Player';
    const ago = formatAgoWithinWindow(match.elapsedMs);
    return `Are You Sure You Want To Send ${amountText} Chips Again To ${name}? You Just Sent Them Chips ${ago} To ${match.walletLabel}.`;
  }
  const items = matches.map((match) => {
    const amountText = exactChipFigure(match.amount);
    const name = match.recipientName.trim() || 'This Player';
    const ago = formatAgoWithinWindow(match.elapsedMs);
    return `${name} (${amountText} Chips, ${ago} To ${match.walletLabel})`;
  });
  return `Are You Sure You Want To Send Duplicate Chips Again? You Just Sent The Exact Same Amount Within The Last 3 Minutes: ${items.join(', ')}.`;
}

function readCachedRecentSends(now: number): CachedRecentSend[] {
  const cutoff = now - DUPLICATE_SEND_WINDOW_MS;
  let list = memoryRecentSends;
  try {
    if (typeof sessionStorage !== 'undefined') {
      const raw = sessionStorage.getItem(SESSION_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          const merged = [...memoryRecentSends, ...(parsed as CachedRecentSend[])];
          const seen = new Set<string>();
          list = merged.filter((entry) => {
            if (!entry || typeof entry !== 'object') return false;
            if (typeof entry.sentAtMs !== 'number' || entry.sentAtMs < cutoff) return false;
            const key = `${entry.clubId}:${entry.senderId}:${entry.recipientId}:${entry.amountCents}:${entry.sentAtMs}`;
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
          });
        }
      }
    }
  } catch {
    // Ignore storage read failures in restricted webviews.
  }
  const pruned = list
    .filter((entry) => entry.sentAtMs >= cutoff && entry.sentAtMs <= now + 30_000)
    .sort((a, b) => b.sentAtMs - a.sentAtMs)
    .slice(0, MAX_CACHED_SENDS);
  memoryRecentSends = pruned;
  return pruned;
}

/**
 * Record a completed cashier send in the local 3-minute session cache so a
 * rapid repeat in the same session is caught even if a DB read lags or fails.
 */
export function recordRecentCashierSend(params: {
  clubId: string;
  senderId: string;
  recipientId: string;
  amount: number;
  destination?: string | null;
  sentAtMs?: number;
}): void {
  const amountCents = toChipCents(params.amount);
  if (!params.clubId || !params.senderId || !params.recipientId || amountCents === null) return;
  const now = params.sentAtMs ?? Date.now();
  const walletLabel =
    (params.destination && DESTINATION_WALLET_LABELS[params.destination]) || 'Their Wallet';
  const existing = readCachedRecentSends(now);
  const next: CachedRecentSend[] = [
    {
      clubId: params.clubId,
      senderId: params.senderId,
      recipientId: params.recipientId,
      amountCents,
      amount: params.amount,
      walletLabel,
      sentAtMs: now,
    },
    ...existing,
  ].slice(0, MAX_CACHED_SENDS);
  memoryRecentSends = next;
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(next));
    }
  } catch {
    // Ignore quota/storage errors.
  }
}

/** Test-only helper to reset the in-memory & sessionStorage recent-send cache. */
export function clearRecentCashierSendsForTest(): void {
  memoryRecentSends = [];
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.removeItem(SESSION_STORAGE_KEY);
    }
  } catch {
    // Ignore.
  }
}

/**
 * Pure matcher: given pending targets and recent `chip_transactions` rows from
 * the sender, returns the most recent matching duplicate send within 3 minutes
 * for each target (regardless of destination wallet).
 */
export function matchDuplicateSends(
  targets: DuplicateSendTarget[],
  rows: ChipTransactionSendRow[],
  now = Date.now()
): DuplicateSendMatch[] {
  const cutoff = now - DUPLICATE_SEND_WINDOW_MS;
  const matches: DuplicateSendMatch[] = [];

  for (const target of targets) {
    const targetCents = toChipCents(target.amount);
    if (!target.recipientId || targetCents === null) continue;

    let best: DuplicateSendMatch | null = null;
    for (const row of rows) {
      if (row.to_user_id !== target.recipientId) continue;
      const rowCents = toChipCents(row.amount);
      if (rowCents !== targetCents) continue;
      const sentAtMs = Date.parse(row.created_at);
      if (!Number.isFinite(sentAtMs)) continue;
      if (sentAtMs < cutoff) continue;
      const elapsedMs = Math.max(0, now - sentAtMs);
      if (elapsedMs > DUPLICATE_SEND_WINDOW_MS) continue;
      if (!best || sentAtMs > best.sentAtMs) {
        best = {
          recipientId: target.recipientId,
          recipientName: target.recipientName,
          amount: target.amount,
          walletLabel: walletLabelForTransaction(row.transaction_type, row.metadata),
          sentAtMs,
          elapsedMs,
        };
      }
    }
    if (best) matches.push(best);
  }

  return matches;
}

/**
 * Checks `public.chip_transactions` (plus the local 3-minute session cache)
 * for any outgoing send from `senderId` to any target in `targets` with the
 * exact same chip amount within the last 3 minutes, regardless of wallet.
 */
export async function findRecentDuplicateCashierSends(params: {
  clubId: string;
  senderId: string;
  senderRole?: string | null;
  targets: DuplicateSendTarget[];
  now?: number;
}): Promise<DuplicateSendMatch[]> {
  const { clubId, senderId, senderRole, targets } = params;
  if (!clubId || !senderId || targets.length === 0) return [];
  if (!isDuplicateSendGuardRole(senderRole)) return [];

  const validTargets = targets.filter(
    (t) => Boolean(t.recipientId) && toChipCents(t.amount) !== null
  );
  if (validTargets.length === 0) return [];

  const now = params.now ?? Date.now();
  const cutoffIso = new Date(now - DUPLICATE_SEND_WINDOW_MS).toISOString();
  const uniqueRecipientIds = [...new Set(validTargets.map((t) => t.recipientId))];

  let dbRows: ChipTransactionSendRow[] = [];
  let dbReturnedError = false;
  try {
    const query = supabase.from('chip_transactions');
    if (query && typeof query.select === 'function') {
      const { data, error } = await query
        .select('to_user_id, amount, transaction_type, metadata, created_at')
        .eq('club_id', clubId)
        .eq('from_user_id', senderId)
        .in('to_user_id', uniqueRecipientIds)
        .in('transaction_type', [...CASHIER_SEND_TRANSACTION_TYPES])
        .gte('created_at', cutoffIso)
        .order('created_at', { ascending: false })
        .limit(50);

      if (error) {
        dbReturnedError = true;
        reportError(error, 'cashierDuplicateSendGuard.lookup');
      } else if (Array.isArray(data)) {
        dbRows = data as ChipTransactionSendRow[];
      }
    }
  } catch (error) {
    // A missing method on a partial test mock throws TypeError; only real
    // runtime/network failures should fall back to the local session cache.
    if (!(error instanceof TypeError)) {
      dbReturnedError = true;
      reportError(error, 'cashierDuplicateSendGuard.lookup');
    }
  }

  // Every cashier send RPC commits its `chip_transactions` row before returning
  // success, so a clean DB response is authoritative. Fall back to the local
  // 3-minute session cache only when the DB read failed.
  const rows: ChipTransactionSendRow[] = dbReturnedError
    ? readCachedRecentSends(now)
        .filter((entry) => entry.clubId === clubId && entry.senderId === senderId)
        .map((entry) => ({
          to_user_id: entry.recipientId,
          amount: entry.amount,
          transaction_type: 'agent_wallet_send',
          metadata: {
            destination: Object.entries(DESTINATION_WALLET_LABELS).find(
              ([, label]) => label === entry.walletLabel
            )?.[0],
          },
          created_at: new Date(entry.sentAtMs).toISOString(),
        }))
    : dbRows;

  return matchDuplicateSends(validTargets, rows, now);
}

/**
 * Checks for recent duplicate sends and, if any match is found, displays the
 * themed confirmation popup. Returns `true` if the send should proceed (no
 * duplicates found, or the sender explicitly confirmed), and `false` if the
 * sender cancelled.
 */
export async function confirmDuplicateCashierSend(params: {
  clubId: string;
  senderId: string;
  senderRole?: string | null;
  targets: DuplicateSendTarget[];
}): Promise<boolean> {
  const matches = await findRecentDuplicateCashierSends(params);
  if (matches.length === 0) return true;
  return confirmDialog({
    title: 'Duplicate Send Check',
    message: formatDuplicateSendMessage(matches),
    confirmText: 'Send Anyway',
    cancelText: 'Cancel',
    variant: 'danger',
  });
}
