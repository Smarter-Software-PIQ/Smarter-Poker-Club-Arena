/**
 * THE WAIT IN A PRIVATE SPIN OR PRIVATE HEADS-UP (2026-12-31)
 *
 * When does the server give the buy-in back if the friends never come? This
 * file asks (fn_private_match_refund_promise) and never works it out: the
 * policy rows are not readable from a browser, and a Spin and a Heads-Up are
 * not refunded by the same rule. `hold_expires_at` is NOT that time: on a
 * player-created private match it is "now plus 15 minutes" on every read.
 *
 * No answer means no time is shown. A made-up countdown on somebody's buy-in
 * is worse than none.
 */
import { supabase } from './supabase';
import { reportError } from '../utils/errorReporter';
import type { PrivateMatchFormat } from './privateSeatFirstMatch';

export type PrivateMatchState =
  | 'waiting'
  | 'starting'
  | 'started'
  | 'closed_by_creator'
  | 'refunded';
export type RefundBasis = 'unfilled_timeout' | 'nightly_close';

export interface PrivateMatchPromise {
  tournamentId: string;
  format: PrivateMatchFormat;
  isCreator: boolean;
  state: PrivateMatchState;
  seated: number;
  seats: number;
  /** The server's own instant, or null when no sweep would refund this match. */
  refundDueAtMs: number | null;
  refundBasis: RefundBasis | null;
  checkedEverySeconds: number | null;
  frozen: boolean;
  /** This device's clock minus the database's, so the countdown is right on a wrong clock. */
  clockOffsetMs: number;
}

export type PrivateMatchPromiseRead =
  | { ok: true; promise: PrivateMatchPromise }
  /** `unavailable`: the database has no such door yet, or it is not this player's match. */
  | { ok: false; unavailable: boolean };

const STATES: readonly string[] = [
  'waiting',
  'starting',
  'started',
  'closed_by_creator',
  'refunded',
];

const parseInstant = (raw: unknown): number | null => {
  const ms = typeof raw === 'string' ? Date.parse(raw) : NaN;
  return Number.isFinite(ms) ? ms : null;
};

export function parsePrivateMatchPromise(
  raw: unknown,
  askedAtMs: number,
  answeredAtMs: number
): PrivateMatchPromise | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const serverNow = parseInstant(r.server_now);
  if (r.ok !== true || !STATES.includes(String(r.state)) || serverNow === null) return null;
  const basis =
    r.refund_basis === 'unfilled_timeout' || r.refund_basis === 'nightly_close'
      ? r.refund_basis
      : null;
  const due = parseInstant(r.refund_due_at);
  const every = Number(r.refund_checked_every_seconds);
  return {
    tournamentId: String(r.tournament_id ?? ''),
    format: r.format === 'spin' ? 'spin' : 'heads_up',
    isCreator: r.is_creator === true,
    state: r.state as PrivateMatchState,
    seated: Number(r.seated) || 0,
    seats: Number(r.seats) || 0,
    refundDueAtMs: basis ? due : null,
    refundBasis: due === null ? null : basis,
    checkedEverySeconds: Number.isFinite(every) && every > 0 ? every : null,
    frozen: r.platform_frozen === true,
    // Half the round trip is credited to the answer.
    clockOffsetMs: (askedAtMs + answeredAtMs) / 2 - serverNow,
  };
}

export async function readPrivateMatchPromise(
  tournamentId: string
): Promise<PrivateMatchPromiseRead> {
  const askedAt = Date.now();
  const { data, error } = await supabase.rpc('fn_private_match_refund_promise', {
    p_tournament_id: tournamentId,
  });
  if (error) {
    const missing =
      error.code === 'PGRST202' || /Could not find the function/i.test(error.message ?? '');
    if (!missing) reportError(error, 'privateMatchWait.readPromise', { tournamentId });
    return { ok: false, unavailable: missing };
  }
  const promise = parsePrivateMatchPromise(data, askedAt, Date.now());
  return promise ? { ok: true, promise } : { ok: false, unavailable: true };
}

/** Milliseconds to the server's refund instant, on the server's clock. Null: no time is promised. */
export function refundRemainingMs(
  promise: PrivateMatchPromise | null,
  nowMs: number
): number | null {
  if (!promise || promise.refundDueAtMs === null) return null;
  return Math.max(0, promise.refundDueAtMs + promise.clockOffsetMs - nowMs);
}

/** "2:39:05" with hours, "39:05" without. */
export function formatRefundCountdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const two = (n: number) => String(n).padStart(2, '0');
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  return hours > 0
    ? `${hours}:${two(minutes)}:${two(total % 60)}`
    : `${minutes}:${two(total % 60)}`;
}

export interface CloseRefusal {
  text: string;
  /** Asking again can work. False: this match can no longer be closed by this player. */
  canRetry: boolean;
}

/** Every refusal fn_close_private_seat_first_match can answer, in plain words. */
export function closePrivateMatchRefusal(reason: string | null | undefined): CloseRefusal {
  const r = String(reason ?? '');
  if (/platform_frozen|PLATFORM_FROZEN|maintenance/i.test(r))
    return {
      text: 'The Maintenance Break Is On, So Nothing Was Closed And No Chips Moved. Your Seat Is Safe. Try Again When The Break Ends.',
      canRetry: true,
    };
  if (/game_already_started/.test(r))
    return {
      text: 'Every Seat Is Taken And The Game Is Starting, So It Can No Longer Be Closed. Your Seat Is In Play.',
      canRetry: false,
    };
  if (/not_creator/.test(r))
    return {
      text: 'Only The Player Who Created This Match Can Close It. You Can Still Leave Your Seat For A Refund.',
      canRetry: false,
    };
  if (/not_a_private_match|game_not_found/.test(r))
    return { text: 'This Private Match Could Not Be Found. Nothing Was Changed.', canRetry: false };
  if (/SESSION_REVOKED|authenticated caller|28000|JWT/i.test(r))
    return {
      text: 'You Are Signed Out. Sign In Again To Close This Match. Nothing Was Changed.',
      canRetry: false,
    };
  // A dropped answer is not a refusal: the server may have closed it.
  if (/fetch|network|timeout|timed out|abort|unconfirmed/i.test(r))
    return {
      text: 'We Could Not Confirm The Close. Check Your Connection And Try Again. You Can Never Be Refunded Twice.',
      canRetry: true,
    };
  return {
    text: 'The Match Could Not Be Closed. Your Seat And Buy-In Are Unchanged. Please Try Again.',
    canRetry: true,
  };
}
