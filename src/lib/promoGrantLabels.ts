/** Promo words only the wallet and operator screens read, kept out of the first load. */

export const PROMO_FEE_FRESHNESS_NOTE =
  'Fees Usually Update Within Ten Minutes, And Right Away On Cash-Out. A Tournament Fee Counts Once The Event Starts.';

/** Formats a human-readable promo grant source label from source_kind / source_ref. */
export function formatPromoGrantSourceLabel(
  sourceKind?: string | null,
  sourceRef?: string | null
): string {
  const ref = (sourceRef ?? '').trim().toLowerCase();
  if (ref.startsWith('weekly_rakeback:')) return 'Weekly Rakeback';
  if (ref.startsWith('referral_rakeback:')) return 'Referral Rakeback';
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
