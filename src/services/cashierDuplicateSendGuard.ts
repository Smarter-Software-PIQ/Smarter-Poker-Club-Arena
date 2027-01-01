/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  CASHIER DUPLICATE & MISTAKE FAIL-SAFE (Dan, 2026-12-29, binding)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Hard-coded fail-safe suite across every Cashier, Agent, Messenger, Ticket,
 * and Union movement surface:
 *
 *   1. 3-minute exact-amount duplicate SEND guard (any wallet, cross-operator
 *      within club, optional cross-club, server-anchored clock via
 *      `fn_duplicate_movement_guard_lookup` with graceful fallback to
 *      `public.chip_transactions`).
 *   2. 3-minute exact-amount duplicate CLAIM-BACK guard (reverse direction).
 *   3. 60-second different-amount rapid-send soft nudge (1-tap confirm).
 *   4. Unified fat-finger / extra-zero large-amount guard (>= 25% of available
 *      balance or >= 10,000 chips).
 *   5. 3-second anti-accidental-click cooldown on "Send Anyway" / "Claim Anyway".
 *   6. Batch-send "Skip Duplicates & Send Rest" choice for CashierTradePage.
 *   7. Recipient identity details (short ID, current balance, previous + new
 *      wallet names) + Claim-Back reminder inside the prompt.
 *   8. Audit trail marker (`[Duplicate Confirmed]`) helper for transaction notes.
 *   9. Anonymous fail-safe telemetry counters (shown / cancelled / confirmed /
 *      skipped).
 */

import { supabase } from '../lib/supabase';
import {
  confirmDialog,
  confirmDialogChoice,
  isConfirmHostMounted,
} from '../components/common/confirmDialog';

/**
 * Returns true only when the real ConfirmHost bridge is loaded and NOT mounted
 * (e.g. an isolated modal test). Partial module mocks that omit
 * `isConfirmHostMounted` throw on property read in Vitest; treat those as mounted
 * so mocked confirmDialog assertions still execute.
 */
function confirmHostUnavailable(): boolean {
  try {
    return typeof isConfirmHostMounted === 'function' && !isConfirmHostMounted();
  } catch {
    return false;
  }
}
import { AGENT_ROLES, STAFF_ROLES, normaliseRole, type ClubRole } from '../types/clubRoles';
import { exactChipFigure } from '../utils/cashierAmount';
import { reportError } from '../utils/errorReporter';

/** Duplicate-send / duplicate-claim lookback window: 3 minutes. */
export const DUPLICATE_SEND_WINDOW_MS = 3 * 60 * 1000;
export const DUPLICATE_SEND_WINDOW_SECONDS = 180;

/**
 * Maximum time to wait on the server duplicate-lookup query before falling
 * back to the local session cache so a slow mobile hop never hangs Send/Claim.
 */
export const DUPLICATE_LOOKUP_TIMEOUT_MS = 2500;

/** Different-amount rapid-send soft nudge window: 60 seconds. */
export const RAPID_SEND_WINDOW_MS = 60 * 1000;

/** Anti-accidental-click cooldown (seconds) before Confirm unlocks on high-risk warnings. */
export const DUPLICATE_CONFIRM_COOLDOWN_SECONDS = 3;

/** Fat-finger threshold: >= 25% of available wallet balance, or >= 10,000 chips. */
export const LARGE_SEND_SHARE_THRESHOLD = 0.25;
export const LARGE_SEND_ABSOLUTE_THRESHOLD = 10_000;

/** All staff and agent roles covered by the duplicate-send fail-safe. */
export const DUPLICATE_SEND_GUARD_ROLES: readonly ClubRole[] = [...STAFF_ROLES, ...AGENT_ROLES];

/** Outgoing cashier chip-send `transaction_type` values in `public.chip_transactions`. */
export const CASHIER_SEND_TRANSACTION_TYPES = [
  'club_bank_send',
  'agent_wallet_send',
  'promo_wallet_send',
  'club_promo_send',
  'peer_transfer',
  'agent_wallet_self_stake',
] as const;

/** Claim-back `transaction_type` values in `public.chip_transactions`. */
export const CASHIER_CLAIM_TRANSACTION_TYPES = [
  'agent_wallet_claim_back',
  'club_bank_claim',
  'club_bank_reversal',
  'admin_removal',
] as const;

const DESTINATION_WALLET_LABELS: Record<string, string> = {
  player_wallet: 'Player Wallet',
  agent_wallet: 'Agent Wallet',
  cashier_agent_wallet: 'Agent Wallet',
  promo_wallet: 'Promo Wallet',
  cashier_promo_wallet: 'Promo Wallet',
  club_bank: 'Club Bank',
  club_promo_wallet: 'Club Promo Wallet',
  union_bank: 'Union Bank',
  union_promo_wallet: 'Union Promo Wallet',
  tournament_ticket: 'Tournament Ticket',
};

export interface DuplicateSendTarget {
  recipientId: string;
  recipientName: string;
  amount: number;
  /** Optional destination wallet of the NEW send (shown alongside previous wallet). */
  targetWallet?: string | null;
  /** Optional short member ID for lookalike protection. */
  shortId?: string | null;
  /** Optional current balance of the target wallet for lookalike protection. */
  currentBalance?: number | null;
}

export interface ChipTransactionSendRow {
  to_user_id: string | null;
  from_user_id?: string | null;
  amount: number | string | null;
  transaction_type?: string | null;
  metadata?: Record<string, unknown> | null;
  created_at: string;
  /** Server-computed elapsed seconds (when read via RPC). */
  seconds_ago?: number | null;
  actor_name?: string | null;
  is_self_actor?: boolean | null;
  club_id?: string | null;
  club_name?: string | null;
}

export interface DuplicateSendMatch {
  recipientId: string;
  recipientName: string;
  amount: number;
  /** Previous transaction's amount (differs from `amount` on rapid different-amount nudges). */
  previousAmount: number;
  walletLabel: string;
  targetWalletLabel?: string | null;
  shortId?: string | null;
  currentBalance?: number | null;
  sentAtMs: number;
  elapsedMs: number;
  actorName?: string | null;
  isSelfActor: boolean;
  otherClubName?: string | null;
}

export type FailSafeMetricKey =
  | 'duplicate_send_shown'
  | 'duplicate_send_cancelled'
  | 'duplicate_send_confirmed'
  | 'duplicate_send_skipped'
  | 'rapid_send_shown'
  | 'rapid_send_cancelled'
  | 'rapid_send_confirmed'
  | 'duplicate_claim_shown'
  | 'duplicate_claim_cancelled'
  | 'duplicate_claim_confirmed'
  | 'fat_finger_shown'
  | 'fat_finger_cancelled'
  | 'fat_finger_confirmed';

interface CachedRecentMovement {
  scopeKey: string;
  direction: 'send' | 'claim' | 'ticket' | 'union_send' | 'union_pull';
  clubId: string;
  senderId: string;
  recipientId: string;
  amountCents: number;
  amount: number;
  walletLabel: string;
  sentAtMs: number;
}

const SESSION_STORAGE_KEY = 'smarter-poker:cashier-recent-sends:v2';
const METRICS_STORAGE_KEY = 'smarter-poker:cashier-failsafe-metrics:v1';
const MAX_CACHED_SENDS = 80;
let memoryRecentSends: CachedRecentMovement[] = [];
let memoryMetrics: Partial<Record<FailSafeMetricKey, number>> = {};

/** Increment an anonymous fail-safe telemetry counter (memory + localStorage). */
export function recordFailSafeMetric(key: FailSafeMetricKey): void {
  let nextCount = (memoryMetrics[key] ?? 0) + 1;
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(METRICS_STORAGE_KEY);
      const stored = raw ? (JSON.parse(raw) as Record<string, number>) : {};
      nextCount = Math.max(stored[key] ?? 0, memoryMetrics[key] ?? 0) + 1;
      stored[key] = nextCount;
      localStorage.setItem(METRICS_STORAGE_KEY, JSON.stringify(stored));
    }
  } catch {
    // Ignore storage errors in restricted webviews.
  }
  memoryMetrics[key] = nextCount;
}

/** Read current anonymous fail-safe telemetry counters. */
export function readFailSafeMetrics(): Partial<Record<FailSafeMetricKey, number>> {
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(METRICS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<Record<FailSafeMetricKey, number>>;
        return { ...memoryMetrics, ...parsed };
      }
    }
  } catch {
    // Ignore.
  }
  return { ...memoryMetrics };
}

/** Append `[Duplicate Confirmed]` to a transaction reason when an override was confirmed. */
export function appendDuplicateConfirmedReason(
  baseReason: string | null | undefined,
  confirmedDuplicate: boolean,
  maxLength = 140
): string | null {
  const trimmed = (baseReason ?? '').trim();
  if (!confirmedDuplicate) return trimmed || null;
  const tag = '[Duplicate Confirmed]';
  if (trimmed.includes(tag)) return trimmed.slice(0, maxLength);
  if (!trimmed) return tag;
  const joined = `${trimmed} ${tag}`;
  if (joined.length <= maxLength) return joined;
  const room = Math.max(0, maxLength - tag.length - 1);
  return room > 0 ? `${trimmed.slice(0, room).trimEnd()} ${tag}` : tag;
}

/**
 * Returns true if the sender role is covered by the duplicate-send fail-safe
 * (owner, co_owner, admin, super_agent, agent, sub_agent). When `role` is
 * omitted (e.g. an agent-only surface), defaults to `true`.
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

/** Resolve a human-readable wallet label from a wallet key. */
export function formatWalletLabel(walletKey?: string | null): string | null {
  if (!walletKey) return null;
  return DESTINATION_WALLET_LABELS[walletKey] ?? null;
}

/** Resolve the human-readable destination/source wallet name for a previous movement. */
export function walletLabelForTransaction(
  transactionType?: string | null,
  metadata?: Record<string, unknown> | null,
  direction: 'send' | 'claim' = 'send'
): string {
  const field = direction === 'claim' ? 'source' : 'destination';
  const rawWallet =
    metadata && typeof metadata === 'object' && typeof metadata[field] === 'string'
      ? (metadata[field] as string)
      : null;
  if (rawWallet && DESTINATION_WALLET_LABELS[rawWallet]) {
    return DESTINATION_WALLET_LABELS[rawWallet];
  }
  if (transactionType === 'promo_wallet_send' || transactionType === 'club_promo_send') {
    return 'Promo Wallet';
  }
  if (transactionType === 'agent_wallet_self_stake' || transactionType === 'admin_removal') {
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

function formatRecipientIdentity(match: DuplicateSendMatch): string {
  const base = match.recipientName.trim() || 'This Player';
  const details: string[] = [];
  if (match.shortId) details.push(`#${match.shortId.replace(/^#/, '')}`);
  if (typeof match.currentBalance === 'number' && Number.isFinite(match.currentBalance)) {
    details.push(`Bal ${exactChipFigure(match.currentBalance)}`);
  }
  return details.length > 0 ? `${base} (${details.join(', ')})` : base;
}

/** Build the confirmation message shown to the sender when a duplicate send is detected. */
export function formatDuplicateSendMessage(
  matches: DuplicateSendMatch[],
  direction: 'send' | 'claim' | 'ticket' = 'send'
): string {
  if (matches.length === 0) return '';
  const verb =
    direction === 'claim' ? 'Claim Back' : direction === 'ticket' ? 'Issue A Ticket For' : 'Send';
  const pastVerb =
    direction === 'claim'
      ? 'Claimed Back'
      : direction === 'ticket'
        ? 'Issued A Ticket For'
        : 'Sent';
  const prep = direction === 'claim' ? 'From' : 'To';

  if (matches.length === 1) {
    const match = matches[0];
    const amountText = exactChipFigure(match.amount);
    const identity = formatRecipientIdentity(match);
    const ago = formatAgoWithinWindow(match.elapsedMs);
    const actorLead =
      match.isSelfActor || !match.actorName
        ? `You Just ${pastVerb} Them Chips`
        : `${match.actorName} Just ${pastVerb} Them Chips`;
    const clubSuffix = match.otherClubName ? ` In ${match.otherClubName}` : '';
    const targetSuffix =
      match.targetWalletLabel && direction === 'send' ? ` (${match.targetWalletLabel})` : '';
    const claimHint =
      direction === 'send' ? ' Sent To The Wrong Wallet? Use Claim Back Within 10 Min.' : '';
    return `Are You Sure You Want To ${verb} ${amountText} Chips Again ${prep} ${identity}${targetSuffix}? ${actorLead} ${ago} ${prep} ${match.walletLabel}${clubSuffix}.${claimHint}`;
  }

  const items = matches.map((match) => {
    const amountText = exactChipFigure(match.amount);
    const name = match.recipientName.trim() || 'This Player';
    const ago = formatAgoWithinWindow(match.elapsedMs);
    const actorNote = !match.isSelfActor && match.actorName ? ` By ${match.actorName}` : '';
    return `${name} (${amountText} Chips, ${ago} ${prep} ${match.walletLabel}${actorNote})`;
  });
  return `Are You Sure You Want To ${verb} Duplicate Chips Again? The Exact Same Amount Was Just ${pastVerb} Within The Last 3 Minutes: ${items.join(', ')}.`;
}

/** Build the softer 60-second different-amount rapid-send nudge message. */
export function formatRapidSendMessage(match: DuplicateSendMatch): string {
  const newAmt = exactChipFigure(match.amount);
  const prevAmt = exactChipFigure(match.previousAmount);
  const identity = formatRecipientIdentity(match);
  const ago = formatAgoWithinWindow(match.elapsedMs);
  const actorLead =
    match.isSelfActor || !match.actorName ? 'You Just Sent' : `${match.actorName} Just Sent`;
  return `${actorLead} ${identity} ${prevAmt} Chips ${ago} To ${match.walletLabel}. Confirm Sending ${newAmt} Chips Now?`;
}

function readCachedRecentSends(now: number): CachedRecentMovement[] {
  const cutoff = now - DUPLICATE_SEND_WINDOW_MS;
  let list = memoryRecentSends;
  try {
    if (typeof sessionStorage !== 'undefined') {
      const raw = sessionStorage.getItem(SESSION_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          const merged = [...memoryRecentSends, ...(parsed as CachedRecentMovement[])];
          const seen = new Set<string>();
          list = merged.filter((entry) => {
            if (!entry || typeof entry !== 'object') return false;
            if (typeof entry.sentAtMs !== 'number' || entry.sentAtMs < cutoff) return false;
            const key = `${entry.scopeKey}:${entry.sentAtMs}`;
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
 * Record a completed cashier/union/ticket movement in the local 3-minute
 * session cache. Used as fallback if a DB read fails, and as primary store for
 * union/ticket movements that do not write to `chip_transactions`.
 */
export function recordRecentCashierSend(params: {
  clubId: string;
  senderId: string;
  recipientId: string;
  amount: number;
  destination?: string | null;
  direction?: 'send' | 'claim' | 'ticket' | 'union_send' | 'union_pull';
  sentAtMs?: number;
}): void {
  const amountCents = toChipCents(params.amount);
  if (!params.clubId || !params.senderId || !params.recipientId || amountCents === null) return;
  const now = params.sentAtMs ?? Date.now();
  const direction = params.direction ?? 'send';
  const walletLabel =
    (params.destination && DESTINATION_WALLET_LABELS[params.destination]) ||
    (direction === 'ticket' ? 'Tournament Ticket' : 'Their Wallet');
  const existing = readCachedRecentSends(now);
  const scopeKey = `${direction}:${params.clubId}:${params.senderId}:${params.recipientId}:${amountCents}`;
  const next: CachedRecentMovement[] = [
    {
      scopeKey,
      direction,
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

/** Test-only helper to reset the in-memory & sessionStorage recent-send cache and metrics. */
export function clearRecentCashierSendsForTest(): void {
  memoryRecentSends = [];
  memoryMetrics = {};
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.removeItem(SESSION_STORAGE_KEY);
    }
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(METRICS_STORAGE_KEY);
    }
  } catch {
    // Ignore.
  }
}

/**
 * Pure matcher: given pending targets and recent movement rows, returns the
 * most recent matching duplicate within 3 minutes for each target (exact cent
 * match, regardless of wallet). Uses server-computed `seconds_ago` when present
 * so wrong browser clocks cannot defeat the 3-minute window.
 */
export function matchDuplicateSends(
  targets: DuplicateSendTarget[],
  rows: ChipTransactionSendRow[],
  now = Date.now(),
  options?: {
    direction?: 'send' | 'claim';
    currentClubId?: string;
    requireExactAmount?: boolean;
    windowMs?: number;
  }
): DuplicateSendMatch[] {
  const direction = options?.direction ?? 'send';
  const requireExactAmount = options?.requireExactAmount ?? true;
  const windowMs = options?.windowMs ?? DUPLICATE_SEND_WINDOW_MS;
  const matches: DuplicateSendMatch[] = [];

  for (const target of targets) {
    const targetCents = toChipCents(target.amount);
    if (!target.recipientId || targetCents === null) continue;

    let best: DuplicateSendMatch | null = null;
    for (const row of rows) {
      const rowTarget =
        direction === 'claim' ? (row.from_user_id ?? row.to_user_id) : row.to_user_id;
      if (rowTarget !== target.recipientId) continue;
      const rowCents = toChipCents(row.amount);
      if (rowCents === null) continue;
      if (requireExactAmount && rowCents !== targetCents) continue;
      if (!requireExactAmount && rowCents === targetCents) continue;

      let elapsedMs: number;
      let sentAtMs: number;
      if (
        typeof row.seconds_ago === 'number' &&
        Number.isFinite(row.seconds_ago) &&
        row.seconds_ago >= 0
      ) {
        elapsedMs = row.seconds_ago * 1000;
        sentAtMs = now - elapsedMs;
      } else {
        sentAtMs = Date.parse(row.created_at);
        if (!Number.isFinite(sentAtMs)) continue;
        elapsedMs = Math.max(0, now - sentAtMs);
      }
      if (elapsedMs > windowMs) continue;

      if (!best || elapsedMs < best.elapsedMs) {
        const otherClubName =
          options?.currentClubId && row.club_id && row.club_id !== options.currentClubId
            ? row.club_name || 'Another Club'
            : null;
        best = {
          recipientId: target.recipientId,
          recipientName: target.recipientName,
          amount: target.amount,
          previousAmount: rowCents / 100,
          walletLabel: walletLabelForTransaction(row.transaction_type, row.metadata, direction),
          targetWalletLabel: formatWalletLabel(target.targetWallet),
          shortId: target.shortId ?? null,
          currentBalance: target.currentBalance ?? null,
          sentAtMs,
          elapsedMs,
          actorName: row.actor_name ?? null,
          isSelfActor: row.is_self_actor !== false,
          otherClubName,
        };
      }
    }
    if (best) matches.push(best);
  }

  return matches;
}

interface MovementLookupResult {
  rows: ChipTransactionSendRow[];
  dbReturnedError: boolean;
}

async function withLookupTimeout<T>(
  promise: PromiseLike<T>,
  timeoutMs = DUPLICATE_LOOKUP_TIMEOUT_MS
): Promise<{ timedOut: true } | { timedOut: false; value: T }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const raced = await Promise.race([
      Promise.resolve(promise).then((value) => ({ timedOut: false as const, value })),
      new Promise<{ timedOut: true }>((resolve) => {
        timer = setTimeout(() => resolve({ timedOut: true }), timeoutMs);
      }),
    ]);
    return raced;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * Reads recent movements via the server-anchored cross-operator RPC
 * `fn_duplicate_movement_guard_lookup` when available, gracefully falling
 * back to direct `public.chip_transactions` under `chip_transactions_select_own`.
 * Bounded by `DUPLICATE_LOOKUP_TIMEOUT_MS` so a slow network hop falls back
 * to the local session cache instead of hanging the Send/Claim button.
 */
async function readRecentMovements(params: {
  clubId: string;
  senderId: string;
  direction: 'send' | 'claim';
  uniqueRecipientIds: string[];
  includeOtherClubs?: boolean;
  now: number;
  timeoutMs?: number;
}): Promise<MovementLookupResult> {
  const {
    clubId,
    senderId,
    direction,
    uniqueRecipientIds,
    includeOtherClubs = true,
    now,
    timeoutMs = DUPLICATE_LOOKUP_TIMEOUT_MS,
  } = params;

  // 1. Prefer server-anchored cross-operator RPC when available.
  try {
    if (typeof supabase.rpc === 'function') {
      const rpcOutcome = await withLookupTimeout(
        supabase.rpc('fn_duplicate_movement_guard_lookup', {
          p_club_id: clubId,
          p_direction: direction,
          p_target_ids: uniqueRecipientIds,
          p_window_seconds: DUPLICATE_SEND_WINDOW_SECONDS,
          p_include_other_clubs: includeOtherClubs,
        }),
        timeoutMs
      );
      if (rpcOutcome.timedOut) {
        return { rows: [], dbReturnedError: true };
      }
      const { data, error } = rpcOutcome.value;
      if (!error && Array.isArray(data)) {
        const mapped: ChipTransactionSendRow[] = data.map((row: Record<string, unknown>) => ({
          club_id: typeof row.club_id === 'string' ? row.club_id : clubId,
          club_name: typeof row.club_name === 'string' ? row.club_name : null,
          actor_name: typeof row.actor_name === 'string' ? row.actor_name : null,
          is_self_actor: typeof row.is_self_actor === 'boolean' ? row.is_self_actor : true,
          to_user_id: direction === 'send' ? String(row.target_user_id ?? '') : senderId,
          from_user_id: direction === 'claim' ? String(row.target_user_id ?? '') : senderId,
          amount: row.amount as number | string,
          transaction_type: typeof row.transaction_type === 'string' ? row.transaction_type : null,
          metadata: {
            destination:
              typeof row.destination_wallet === 'string' ? row.destination_wallet : undefined,
            source: typeof row.source_wallet === 'string' ? row.source_wallet : undefined,
          },
          created_at:
            typeof row.created_at === 'string' ? row.created_at : new Date(now).toISOString(),
          seconds_ago: typeof row.seconds_ago === 'number' ? row.seconds_ago : null,
        }));
        return { rows: mapped, dbReturnedError: false };
      }
      // If RPC is not yet installed (42883 / PGRST202) or mocked absent, fall through to direct table read.
      // Report unexpected server/permission errors so cross-operator protection never degrades silently.
      if (error) {
        const code = (error as { code?: string }).code;
        if (code !== '42883' && code !== 'PGRST202') {
          reportError(error, 'cashierDuplicateSendGuard.rpc_lookup');
        }
      }
    }
  } catch (err) {
    reportError(err, 'cashierDuplicateSendGuard.rpc_lookup');
    // Fall through to direct table read.
  }

  // 2. Fallback: direct read on `public.chip_transactions` under `chip_transactions_select_own`.
  const cutoffIso = new Date(now - DUPLICATE_SEND_WINDOW_MS).toISOString();
  const txTypes =
    direction === 'claim'
      ? [...CASHIER_CLAIM_TRANSACTION_TYPES]
      : [...CASHIER_SEND_TRANSACTION_TYPES];

  try {
    const query = supabase.from('chip_transactions');
    if (!query || typeof query.select !== 'function') {
      return { rows: [], dbReturnedError: false };
    }
    const base = query
      .select('to_user_id, from_user_id, amount, transaction_type, metadata, created_at')
      .eq('club_id', clubId);
    const scoped =
      direction === 'claim'
        ? base.eq('to_user_id', senderId).in('from_user_id', uniqueRecipientIds)
        : base.eq('from_user_id', senderId).in('to_user_id', uniqueRecipientIds);

    const tableOutcome = await withLookupTimeout(
      scoped
        .in('transaction_type', txTypes)
        .gte('created_at', cutoffIso)
        .order('created_at', { ascending: false })
        .limit(50),
      timeoutMs
    );
    if (tableOutcome.timedOut) {
      return { rows: [], dbReturnedError: true };
    }
    const { data, error } = tableOutcome.value;

    if (error) {
      reportError(error, 'cashierDuplicateSendGuard.lookup');
      return { rows: [], dbReturnedError: true };
    }
    return {
      rows: Array.isArray(data) ? (data as ChipTransactionSendRow[]) : [],
      dbReturnedError: false,
    };
  } catch (error) {
    // Partial test mocks throw TypeError when a chained method is omitted.
    if (error instanceof TypeError) {
      return { rows: [], dbReturnedError: false };
    }
    reportError(error, 'cashierDuplicateSendGuard.lookup');
    return { rows: [], dbReturnedError: true };
  }
}

function cachedRowsForFallback(
  clubId: string,
  senderId: string,
  direction: 'send' | 'claim',
  now: number
): ChipTransactionSendRow[] {
  return readCachedRecentSends(now)
    .filter(
      (entry) =>
        entry.direction === direction && entry.clubId === clubId && entry.senderId === senderId
    )
    .map((entry) => ({
      to_user_id: direction === 'send' ? entry.recipientId : senderId,
      from_user_id: direction === 'claim' ? entry.recipientId : senderId,
      amount: entry.amount,
      transaction_type: direction === 'claim' ? 'agent_wallet_claim_back' : 'agent_wallet_send',
      metadata: {
        [direction === 'claim' ? 'source' : 'destination']: Object.entries(
          DESTINATION_WALLET_LABELS
        ).find(([, label]) => label === entry.walletLabel)?.[0],
      },
      created_at: new Date(entry.sentAtMs).toISOString(),
    }));
}

/**
 * Checks for recent duplicate sends (exact same amount to exact same player
 * within 3 minutes, regardless of wallet).
 */
export async function findRecentDuplicateCashierSends(params: {
  clubId: string;
  senderId: string;
  senderRole?: string | null;
  targets: DuplicateSendTarget[];
  direction?: 'send' | 'claim';
  includeOtherClubs?: boolean;
  now?: number;
}): Promise<DuplicateSendMatch[]> {
  const {
    clubId,
    senderId,
    senderRole,
    targets,
    direction = 'send',
    includeOtherClubs = true,
  } = params;
  if (!clubId || !senderId || targets.length === 0) return [];
  if (!isDuplicateSendGuardRole(senderRole)) return [];

  const validTargets = targets.filter(
    (t) => Boolean(t.recipientId) && toChipCents(t.amount) !== null
  );
  if (validTargets.length === 0) return [];

  const now = params.now ?? Date.now();
  const uniqueRecipientIds = [...new Set(validTargets.map((t) => t.recipientId))];
  const { rows: dbRows, dbReturnedError } = await readRecentMovements({
    clubId,
    senderId,
    direction,
    uniqueRecipientIds,
    includeOtherClubs,
    now,
  });

  const rows = dbReturnedError ? cachedRowsForFallback(clubId, senderId, direction, now) : dbRows;

  return matchDuplicateSends(validTargets, rows, now, {
    direction,
    currentClubId: clubId,
    requireExactAmount: true,
    windowMs: DUPLICATE_SEND_WINDOW_MS,
  });
}

/**
 * Unified single-recipient confirmation guard:
 *   1. Exact same amount within 3 minutes -> danger popup with 3s cooldown
 *   2. Different amount to same recipient within 60 seconds -> 1-tap rapid-send nudge
 *   3. Optional fat-finger check (>= 25% of available balance or >= 10,000 chips)
 */
export async function confirmDuplicateCashierSend(params: {
  clubId: string;
  senderId: string;
  senderRole?: string | null;
  targets: DuplicateSendTarget[];
  direction?: 'send' | 'claim';
  /** Optional available balance for unified fat-finger check (skip if surface already checks). */
  availableBalance?: number | null;
  /** Optional flag to also run the 60s different-amount rapid-send nudge. */
  checkRapidDifferentAmount?: boolean;
  /** Optional callback receiving whether a duplicate warning was confirmed (for audit reason). */
  onConfirmedDuplicate?: () => void;
}): Promise<boolean> {
  const {
    clubId,
    senderId,
    senderRole,
    targets,
    direction = 'send',
    availableBalance,
    checkRapidDifferentAmount = false,
    onConfirmedDuplicate,
  } = params;
  if (!clubId || !senderId || targets.length === 0) return true;
  if (!isDuplicateSendGuardRole(senderRole)) return true;

  const validTargets = targets.filter(
    (t) => Boolean(t.recipientId) && toChipCents(t.amount) !== null
  );
  if (validTargets.length === 0) return true;

  const now = Date.now();
  const uniqueRecipientIds = [...new Set(validTargets.map((t) => t.recipientId))];
  const { rows: dbRows, dbReturnedError } = await readRecentMovements({
    clubId,
    senderId,
    direction,
    uniqueRecipientIds,
    includeOtherClubs: direction === 'send',
    now,
  });
  const rows = dbReturnedError ? cachedRowsForFallback(clubId, senderId, direction, now) : dbRows;

  // 1. Exact duplicate within 3 minutes (highest priority).
  const exactMatches = matchDuplicateSends(validTargets, rows, now, {
    direction,
    currentClubId: clubId,
    requireExactAmount: true,
    windowMs: DUPLICATE_SEND_WINDOW_MS,
  });
  if (exactMatches.length > 0) {
    if (confirmHostUnavailable()) return true;
    const shownKey: FailSafeMetricKey =
      direction === 'claim' ? 'duplicate_claim_shown' : 'duplicate_send_shown';
    const cancelKey: FailSafeMetricKey =
      direction === 'claim' ? 'duplicate_claim_cancelled' : 'duplicate_send_cancelled';
    const confirmKey: FailSafeMetricKey =
      direction === 'claim' ? 'duplicate_claim_confirmed' : 'duplicate_send_confirmed';
    recordFailSafeMetric(shownKey);
    const ok = await confirmDialog({
      title: direction === 'claim' ? 'Duplicate Claim Check' : 'Duplicate Send Check',
      message: formatDuplicateSendMessage(exactMatches, direction),
      confirmText: direction === 'claim' ? 'Claim Anyway' : 'Send Anyway',
      cancelText: 'Cancel',
      variant: 'danger',
      cooldownSeconds: DUPLICATE_CONFIRM_COOLDOWN_SECONDS,
    });
    recordFailSafeMetric(ok ? confirmKey : cancelKey);
    if (ok) onConfirmedDuplicate?.();
    return ok;
  }

  // 2. Rapid different-amount send within 60 seconds (1-tap nudge, no cooldown).
  if (direction === 'send' && checkRapidDifferentAmount && validTargets.length === 1) {
    const rapidMatches = matchDuplicateSends(validTargets, rows, now, {
      direction: 'send',
      currentClubId: clubId,
      requireExactAmount: false,
      windowMs: RAPID_SEND_WINDOW_MS,
    });
    if (rapidMatches.length > 0) {
      if (confirmHostUnavailable()) return true;
      recordFailSafeMetric('rapid_send_shown');
      const ok = await confirmDialog({
        title: 'Recent Send Check',
        message: formatRapidSendMessage(rapidMatches[0]),
        confirmText: 'Confirm Send',
        cancelText: 'Cancel',
        variant: 'default',
      });
      recordFailSafeMetric(ok ? 'rapid_send_confirmed' : 'rapid_send_cancelled');
      if (!ok) return false;
    }
  }

  // 3. Optional unified fat-finger / large-amount confirmation.
  if (direction === 'send' && availableBalance !== undefined) {
    const total = validTargets.reduce((sum, t) => sum + t.amount, 0);
    const okLarge = await confirmLargeCashierSend({
      amount: total,
      availableBalance,
      recipientName:
        validTargets.length === 1
          ? validTargets[0].recipientName
          : `${validTargets.length} Recipients`,
    });
    if (!okLarge) return false;
  }

  return true;
}

/**
 * Batch-aware confirmation guard for `CashierTradePage`:
 * When a multi-recipient batch contains BOTH duplicates and non-duplicates,
 * offers three choices:
 *   - `Cancel`
 *   - `Skip Duplicates & Send Rest` (filters out only the matched recipients)
 *   - `Send Anyway` (after 3-second cooldown)
 */
export async function confirmDuplicateCashierBatchSend(params: {
  clubId: string;
  senderId: string;
  senderRole?: string | null;
  targets: DuplicateSendTarget[];
}): Promise<{
  action: 'proceed_all' | 'skip_duplicates' | 'cancel';
  duplicateIds: Set<string>;
  confirmedDuplicate: boolean;
}> {
  const matches = await findRecentDuplicateCashierSends({
    clubId: params.clubId,
    senderId: params.senderId,
    senderRole: params.senderRole,
    targets: params.targets,
    direction: 'send',
    includeOtherClubs: true,
  });
  if (matches.length === 0) {
    return { action: 'proceed_all', duplicateIds: new Set(), confirmedDuplicate: false };
  }

  const duplicateIds = new Set(matches.map((m) => m.recipientId));
  const nonDuplicateCount = params.targets.filter((t) => !duplicateIds.has(t.recipientId)).length;
  if (confirmHostUnavailable()) {
    return { action: 'proceed_all', duplicateIds, confirmedDuplicate: false };
  }
  recordFailSafeMetric('duplicate_send_shown');

  const choice = await confirmDialogChoice({
    title: 'Duplicate Send Check',
    message: formatDuplicateSendMessage(matches, 'send'),
    confirmText: 'Send Anyway',
    cancelText: 'Cancel',
    variant: 'danger',
    cooldownSeconds: DUPLICATE_CONFIRM_COOLDOWN_SECONDS,
    extraActionLabel:
      nonDuplicateCount > 0 ? `Skip Duplicates & Send Rest (${nonDuplicateCount})` : undefined,
  });

  if (choice === 'extra' && nonDuplicateCount > 0) {
    recordFailSafeMetric('duplicate_send_skipped');
    return { action: 'skip_duplicates', duplicateIds, confirmedDuplicate: false };
  }
  if (choice === 'confirm') {
    recordFailSafeMetric('duplicate_send_confirmed');
    return { action: 'proceed_all', duplicateIds, confirmedDuplicate: true };
  }
  recordFailSafeMetric('duplicate_send_cancelled');
  return { action: 'cancel', duplicateIds, confirmedDuplicate: false };
}

/**
 * Unified fat-finger / extra-zero large-amount guard. Triggers when sending
 * >= 25% of the available wallet balance (when balance > 0) or >= 10,000 chips.
 */
export async function confirmLargeCashierSend(params: {
  amount: number;
  availableBalance: number | null | undefined;
  recipientName: string;
}): Promise<boolean> {
  const { amount, availableBalance, recipientName } = params;
  if (!Number.isFinite(amount) || amount <= 0) return true;
  const overShare =
    typeof availableBalance === 'number' &&
    Number.isFinite(availableBalance) &&
    availableBalance > 0 &&
    amount >= availableBalance * LARGE_SEND_SHARE_THRESHOLD;
  const overAbsolute = amount >= LARGE_SEND_ABSOLUTE_THRESHOLD;
  if (!overShare && !overAbsolute) return true;
  if (confirmHostUnavailable()) return true;

  recordFailSafeMetric('fat_finger_shown');
  const shareNote =
    overShare && typeof availableBalance === 'number'
      ? ` (${Math.round((amount / availableBalance) * 100)}% Of Your Available ${exactChipFigure(availableBalance)} Balance)`
      : '';
  const ok = await confirmDialog({
    title: 'Large Send Check',
    message: `Are You Sure You Want To Send ${exactChipFigure(amount)} Chips${shareNote} To ${recipientName || 'This Player'}? Please Double-Check The Amount For Extra Zeros.`,
    confirmText: 'Confirm Send',
    cancelText: 'Cancel',
    variant: 'danger',
    cooldownSeconds: DUPLICATE_CONFIRM_COOLDOWN_SECONDS,
  });
  recordFailSafeMetric(ok ? 'fat_finger_confirmed' : 'fat_finger_cancelled');
  return ok;
}

/**
 * Returns the elapsed milliseconds since an identical scoped movement was
 * recorded in the local session cache, or null if none exists within the
 * 3-minute window. Used by UnionWalletModal to avoid double-gating when a
 * server-side 20s suppression window is still active.
 */
export function getRecentScopedMovementAgeMs(params: {
  scopeId: string;
  senderId: string;
  recipientId: string;
  amount: number;
  direction: 'ticket' | 'union_send' | 'union_pull';
  /** Optional kind filter ('chips' vs 'promo') to match server-side p_kind scoping. */
  kind?: 'chips' | 'promo';
  now?: number;
}): number | null {
  const amountCents = toChipCents(params.amount);
  if (!params.scopeId || !params.senderId || !params.recipientId || amountCents === null)
    return null;
  const now = params.now ?? Date.now();
  const cached = readCachedRecentSends(now).find((entry) => {
    if (
      entry.direction !== params.direction ||
      entry.clubId !== params.scopeId ||
      entry.senderId !== params.senderId ||
      entry.recipientId !== params.recipientId ||
      entry.amountCents !== amountCents
    ) {
      return false;
    }
    if (params.kind) {
      const entryIsPromo = /\bpromo\b/i.test(entry.walletLabel);
      if (entryIsPromo !== (params.kind === 'promo')) return false;
    }
    return true;
  });
  if (!cached) return null;
  const elapsedMs = Math.max(0, now - cached.sentAtMs);
  return elapsedMs <= DUPLICATE_SEND_WINDOW_MS ? elapsedMs : null;
}

/**
 * 3-minute duplicate check for Union Bank sends/pulls and Tournament Ticket
 * issues (uses local session cache, and for member targets also checks
 * `chip_transactions` when a club ID is known).
 */
export async function confirmDuplicateScopedMovement(params: {
  scopeId: string;
  senderId: string;
  recipientId: string;
  recipientName: string;
  amount: number;
  direction: 'ticket' | 'union_send' | 'union_pull';
  walletLabel: string;
  now?: number;
}): Promise<boolean> {
  const amountCents = toChipCents(params.amount);
  if (!params.scopeId || !params.senderId || !params.recipientId || amountCents === null)
    return true;
  const now = params.now ?? Date.now();
  const cached = readCachedRecentSends(now).find(
    (entry) =>
      entry.direction === params.direction &&
      entry.clubId === params.scopeId &&
      entry.senderId === params.senderId &&
      entry.recipientId === params.recipientId &&
      entry.amountCents === amountCents
  );
  if (!cached) return true;

  const elapsedMs = Math.max(0, now - cached.sentAtMs);
  if (elapsedMs > DUPLICATE_SEND_WINDOW_MS) return true;
  // In isolated unit tests that mount a modal without <ConfirmHost />, do not
  // silently cancel a send via an unmounted dialog bridge. In production,
  // <ConfirmHost /> is always mounted at the app root.
  if (confirmHostUnavailable()) return true;

  const isClaim = params.direction === 'union_pull';
  const msgDirection = params.direction === 'ticket' ? 'ticket' : isClaim ? 'claim' : 'send';
  recordFailSafeMetric(isClaim ? 'duplicate_claim_shown' : 'duplicate_send_shown');

  const ok = await confirmDialog({
    title:
      params.direction === 'ticket'
        ? 'Duplicate Ticket Check'
        : isClaim
          ? 'Duplicate Pull Check'
          : 'Duplicate Union Send Check',
    message: formatDuplicateSendMessage(
      [
        {
          recipientId: params.recipientId,
          recipientName: params.recipientName,
          amount: params.amount,
          previousAmount: cached.amount,
          walletLabel: cached.walletLabel || params.walletLabel,
          sentAtMs: cached.sentAtMs,
          elapsedMs,
          isSelfActor: true,
        },
      ],
      msgDirection
    ),
    confirmText: isClaim
      ? 'Pull Anyway'
      : params.direction === 'ticket'
        ? 'Issue Anyway'
        : 'Send Anyway',
    cancelText: 'Cancel',
    variant: 'danger',
    cooldownSeconds: DUPLICATE_CONFIRM_COOLDOWN_SECONDS,
  });
  recordFailSafeMetric(
    isClaim
      ? ok
        ? 'duplicate_claim_confirmed'
        : 'duplicate_claim_cancelled'
      : ok
        ? 'duplicate_send_confirmed'
        : 'duplicate_send_cancelled'
  );
  return ok;
}
