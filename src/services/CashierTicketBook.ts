/**
 * CASHIER TICKET BOOK (Dan 2026-12-10)
 *
 * "make it more clear in the cashier page where to find the tickets, and how
 *  many you have", and the follow-ups he ordered built the same day: a reason
 * and a notice on every take-back, tickets outstanding on the club's books,
 * and an owner's daily ticket limit.
 *
 * Server side: migration 20261211012558.
 *
 *   readTicketBook(clubId)                 -> fn_cashier_ticket_book
 *   cancelTicketWithReason(ticketId, why)  -> fn_cashier_cancel_ticket_with_reason
 *                                             (moves the escrow through the
 *                                             existing fn_cancel_tournament_ticket)
 *   setTicketSendLimit(clubId, limit)      -> fn_cashier_set_ticket_send_limit
 *
 * A book that could not be read is `null`, never an empty book: "you hold no
 * tickets" and "we could not tell" are different statements (CLAUDE.md 10.86).
 */
import { supabase } from '../lib/supabase';

export interface TicketBook {
  heldCount: number;
  heldValue: number;
  sentOpenCount: number;
  sentOpenValue: number;
  isOwner: boolean;
  isManagement: boolean;
  /** Null unless the viewer is management (owner, co owner, admin). */
  clubOutstandingCount: number | null;
  clubOutstandingValue: number | null;
  /** The owner's daily ticket limit for this club; null means no limit. */
  dailyLimit: number | null;
  /** True when the limit binds this viewer (it never binds an owner). */
  limitApplies: boolean;
  /** Cashier tickets this viewer sent today (America/Chicago), take-backs excluded. */
  sentToday: number;
  /** Why tickets this viewer held or sent were taken back, newest first. */
  cancelReasons: Record<string, string>;
}

/** Shown when a reason is too short or too long; mirrors the server's check. */
export const TICKET_REASON_MIN = 3;
export const TICKET_REASON_MAX = 200;

/** Fired after any ticket changes hands here, so badges elsewhere refresh. */
export const TICKETS_CHANGED_EVENT = 'cashier-tickets-changed';
export function announceTicketsChanged() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(TICKETS_CHANGED_EVENT));
}

const num = (value: unknown): number | null => {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
};

/** Parse the RPC's answer. Anything malformed is unreadable, not empty. */
export function parseTicketBook(data: unknown): TicketBook | null {
  if (!data || typeof data !== 'object') return null;
  const row = data as Record<string, unknown>;
  if (row.ok !== true) return null;
  const heldCount = num(row.held_count);
  const heldValue = num(row.held_value);
  const sentOpenCount = num(row.sent_open_count);
  const sentOpenValue = num(row.sent_open_value);
  const sentToday = num(row.sent_today);
  if (
    heldCount === null ||
    heldValue === null ||
    sentOpenCount === null ||
    sentOpenValue === null ||
    sentToday === null
  )
    return null;
  const reasons: Record<string, string> = {};
  if (Array.isArray(row.cancel_reasons)) {
    for (const entry of row.cancel_reasons as Array<Record<string, unknown>>) {
      if (entry && typeof entry.ticket_id === 'string' && typeof entry.reason === 'string')
        reasons[entry.ticket_id] = entry.reason;
    }
  }
  return {
    heldCount,
    heldValue,
    sentOpenCount,
    sentOpenValue,
    isOwner: row.is_owner === true,
    isManagement: row.is_management === true,
    clubOutstandingCount: num(row.club_outstanding_count),
    clubOutstandingValue: num(row.club_outstanding_value),
    dailyLimit: num(row.daily_limit),
    limitApplies: row.limit_applies === true,
    sentToday,
    cancelReasons: reasons,
  };
}

export async function readTicketBook(clubId: string): Promise<TicketBook | null> {
  const { data, error } = await supabase.rpc('fn_cashier_ticket_book', { p_club_id: clubId });
  if (error) throw error;
  return parseTicketBook(data);
}

export interface TicketCancelResult {
  success: boolean;
  error?: string;
  replayed?: boolean;
  refund_wallet?: string;
  reason?: string;
}

/** The reason the server will keep: spaces collapsed, ends trimmed. */
export function cleanTicketReason(reason: string): string {
  return reason.replace(/\s+/g, ' ').trim();
}

export function ticketReasonError(reason: string): string | null {
  const clean = cleanTicketReason(reason);
  if (clean.length < TICKET_REASON_MIN || clean.length > TICKET_REASON_MAX)
    return `Give A Reason Between ${TICKET_REASON_MIN} And ${TICKET_REASON_MAX} Characters`;
  return null;
}

export async function cancelTicketWithReason(
  ticketId: string,
  reason: string
): Promise<TicketCancelResult> {
  const { data, error } = await supabase.rpc('fn_cashier_cancel_ticket_with_reason', {
    p_ticket_id: ticketId,
    p_reason: cleanTicketReason(reason),
  });
  if (error) throw error;
  const res = data as TicketCancelResult | null;
  if (!res || typeof res.success !== 'boolean')
    throw new Error('Ticket Outcome Needs Verification');
  return res;
}

export async function setTicketSendLimit(
  clubId: string,
  dailyLimit: number | null
): Promise<{ success: boolean; error?: string }> {
  const { data, error } = await supabase.rpc('fn_cashier_set_ticket_send_limit', {
    p_club_id: clubId,
    p_daily_limit: dailyLimit,
  });
  if (error) throw error;
  const res = data as { success?: boolean; error?: string } | null;
  if (!res || typeof res.success !== 'boolean') throw new Error('The Limit Needs Verification');
  return { success: res.success, error: res.error };
}
