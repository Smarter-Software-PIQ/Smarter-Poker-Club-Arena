/**
 * Pure parser & classifier for Midway Union / Kings Club promotional tickets
 * rendered in Club Arena Cashier -> Tickets (`CashierTradePage.tsx`).
 *
 * `fn_claim_kings_club_ad_offer` stamps notes in the format:
 *   "Kings Club Promo 35 Tournament Ticket (Expires Jan 19, 2027)"
 *
 * Keeping this pure lets both CashierTradePage and law tests verify exact
 * countdown labels and manual-cancel suppression without mounting React.
 */

export interface TicketExpiryCountdown {
  label: string;
  daysRemaining: number;
  urgent: boolean;
  expired: boolean;
  dateText: string;
}

const EXPIRES_IN_NOTE_RE = /\(Expires\s+([A-Za-z]{3,9}\s+\d{1,2},\s+\d{4}|\d{4}-\d{2}-\d{2})\)/i;
const UNION_PROMO_NOTE_RE = /^(?:Kings Club Promo 35\b|Midway Union Promo\b)/i;

/**
 * True when a ticket was funded from the Midway Union promo wallet and is
 * governed by `trg_ca_union_promo_ticket_expiry_guard` (cannot be manually
 * cancelled back into a club/agent wallet; auto-expires to Midway Union after 30 days).
 */
export function isUnionPromoTicketNote(note: string | null | undefined): boolean {
  if (typeof note !== 'string' || !note.trim()) return false;
  return UNION_PROMO_NOTE_RE.test(note.trim());
}

/**
 * Extract an `(Expires Mon DD, YYYY)` or `(Expires YYYY-MM-DD)` timestamp from
 * a ticket note and format a crisp Title-Case countdown label.
 */
export function parseTicketExpiryCountdown(
  note: string | null | undefined,
  nowMs: number = Date.now()
): TicketExpiryCountdown | null {
  if (typeof note !== 'string' || !note.trim()) return null;
  const match = note.match(EXPIRES_IN_NOTE_RE);
  if (!match?.[1]) return null;

  const dateText = match[1].trim();
  const parsedMs = Date.parse(dateText);
  if (!Number.isFinite(parsedMs)) return null;

  // Treat the printed calendar date as valid through end-of-day Central (UTC-6 / end-of-day UTC+0 buffer)
  const endOfExpiryDayMs = parsedMs + 24 * 60 * 60 * 1000 - 1;
  const diffMs = endOfExpiryDayMs - nowMs;

  if (diffMs <= 0) {
    return {
      label: 'Expired',
      daysRemaining: 0,
      urgent: true,
      expired: true,
      dateText,
    };
  }

  const daysRemaining = Math.max(1, Math.ceil(diffMs / (24 * 60 * 60 * 1000)));
  return {
    label: daysRemaining === 1 ? 'Expires In 1 Day' : `Expires In ${daysRemaining} Days`,
    daysRemaining,
    urgent: daysRemaining <= 7,
    expired: false,
    dateText,
  };
}
