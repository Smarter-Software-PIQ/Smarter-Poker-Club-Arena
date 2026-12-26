/**
 * Shared Freeroll / Free Buy promo chip disclosure copy, predicate, and grant
 * source label formatter.
 *
 * The predicate mirrors the database rule: any tournament with buy_in_amount <= 0,
 * free_buy = true, or tournament_type = 'freeroll' awards winnings as Promo Chips
 * subject to 2x profit and 4x principal play-through.
 */

/** The plain-words guide. It links on to the full terms. */
export const PROMO_RULES_PATH = '/legal/promo-chips';

export const FREEROLL_PROMO_DISCLOSURE =
  'Freeroll Winnings Are Promo Chips. You Can Play With Them Right Away. Pay 4 Times Their Amount In Fees To Cash Them Out, Then 2 Times What You Win With Them In Fees To Cash Out Those Winnings. Cashouts Open 14 Days After Signup. Players With Less Than 25 Chips Deposited Collect Approved Cashouts On The 15th Of Every Month.';

export const FREE_BUY_ADDON_PROMO_DISCLOSURE =
  'All Free Buy Winnings Are Promo Chips. You Can Play With Them Right Away. Pay 4 Times Their Amount In Fees To Cash Them Out, Then 2 Times What You Win With Them In Fees To Cash Out Those Winnings. Cashouts Open 14 Days After Signup. Players With Less Than 25 Chips Deposited Collect Approved Cashouts On The 15th Of Every Month.';

export const PROMO_FEE_FRESHNESS_NOTE =
  'Fees Usually Update Within Ten Minutes, And Right Away On Cash-Out. A Tournament Fee Counts Once The Event Starts.';

export interface FreerollTournamentLike {
  buy_in_amount?: number | null;
  free_buy?: boolean | null;
  tournament_type?: string | null;
}

/** Matches the exact DB predicate for freeroll / Free Buy promo-chip events. */
export function isFreerollTournamentLike(t: FreerollTournamentLike | null | undefined): boolean {
  if (!t) return false;
  if (t.free_buy === true) return true;
  if ((t.tournament_type ?? '').toLowerCase() === 'freeroll') return true;
  const buyIn = t.buy_in_amount ?? 0;
  return Number.isFinite(Number(buyIn)) && Number(buyIn) <= 0;
}

/** Formats a human-readable promo grant source label from source_kind / source_ref. */
export function formatPromoGrantSourceLabel(
  sourceKind?: string | null,
  sourceRef?: string | null
): string {
  const ref = (sourceRef ?? '').trim().toLowerCase();
  if (ref.startsWith('freeroll_win')) return 'Freeroll Winnings';
  if (ref.startsWith('leaderboard_win')) return 'Leaderboard Promo';

  switch ((sourceKind ?? '').trim().toLowerCase()) {
    case 'wheel_prize':
      return 'Wheel Prize';
    case 'promo_ticket_prize':
    case 'promo_ticket_redeem':
      return 'Promo Ticket';
    case 'union_promo':
      return 'Union Promo';
    case 'club_promo':
      return 'Club Promo';
    case 'agent_promo':
      return 'Agent Promo';
    default:
      return 'Promo Chips';
  }
}
