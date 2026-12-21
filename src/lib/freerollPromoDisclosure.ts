/**
 * Shared Freeroll / Free Buy promo chip disclosure copy, predicate, and grant
 * source label formatter.
 *
 * The predicate mirrors the database rule: any tournament with buy_in_amount <= 0,
 * free_buy = true, or tournament_type = 'freeroll' awards winnings as Promo Chips
 * subject to 2x profit and 4x principal play-through.
 */

export const PROMO_RULES_PATH = '/legal/promotions#promo-chips-play-through';

export const FREEROLL_PROMO_DISCLOSURE =
  'Freeroll Winnings Are Awarded As Promo Chips (2x Profit / 4x Principal Play-Through Applies).';

export const FREE_BUY_ADDON_PROMO_DISCLOSURE =
  'All Free Buy Winnings Are Awarded As Promo Chips (2x Profit / 4x Principal Play-Through Applies).';

export const PROMO_FEE_FRESHNESS_NOTE =
  'Fee Progress Updates Hourly And Refreshes Automatically On Cash-Out.';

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
