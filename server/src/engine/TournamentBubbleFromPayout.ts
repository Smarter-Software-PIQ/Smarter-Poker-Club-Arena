/**
 * A BUBBLE NEEDS A PRIZE BELOW FIRST (tournamentBubbleNeedsAPrizeBelowFirst, default OFF; PLO lane worker spinsfix26,
 * 2026-12-22; root cause: docs/horse-root-causes.d/heads-up-for-one-prize-was-told-it-was-the-bubble.md).
 *
 * The tournament context's near-bubble line is "not in the money and the players left are at most
 * max(paid + 1, ceil(paid x 1.15))". With ONE paid place and two players left it is true: every heads-up hand of a
 * one-prize Spin and of a heads-up Sit & Go was told it sat on the bubble (11,557 of 11,557 stored Hold'em heads-up
 * Horse decisions of one-prize Spins, 2,290 of 2,290 in heads-up Sit & Gos, Nov 1 - Dec 22 2026). A bubble is a place
 * where surviving is worth prize money that chips alone do not measure. One prize pays the last player standing: its
 * prize equity is each stack's share of the chips, whatever the field. Two players left split what is still unpaid the
 * same way, whatever the payout. Neither has a bubble.
 *
 * This is the one statement of that fact. It is computed from three fields the context (services/
 * TournamentBrainContext) already carries from the event's real payout rows; the context file is not changed. The
 * decision reads it through the frame below when the option is on.
 * Pure: no clock, no random draw, no identity.
 */
export interface BubbleFromPayoutInput {
  /** The context's near-bubble line as computed today. */
  readonly nearBubble?: boolean | null;
  /** Paid places of the event's real payout (a satellite: its seats). */
  readonly spotsPaid?: number | null;
  /** Players still in the event. */
  readonly playersLeft?: number | null;
}

/** The fewest paid places and players left at which surviving can be worth more than the chips. */
export const BUBBLE_MIN_PAID_PLACES = 2;
export const BUBBLE_MIN_PLAYERS_LEFT = 3;

/**
 * True only where the payout has a bubble: the near-bubble line holds, a place below first is paid and more than two
 * players are left. An unknown payout or field (not a finite number) keeps the line as it was told: nothing is
 * invented where the context is incomplete.
 */
export function tournamentBubbleFromPayout(i: BubbleFromPayoutInput): boolean {
  if (i.nearBubble !== true) return false;
  const paid = i.spotsPaid;
  const left = i.playersLeft;
  if (typeof paid !== 'number' || !Number.isFinite(paid) || paid <= 0) return true;
  if (typeof left !== 'number' || !Number.isFinite(left) || left <= 0) return true;
  return paid >= BUBBLE_MIN_PAID_PLACES && left >= BUBBLE_MIN_PLAYERS_LEFT;
}

/**
 * The decision's game state with the near-bubble flag the payout really has. The same object where nothing changes
 * (no tournament, the flag already false, or a real bubble), so the caller can tell by identity.
 */
export function withBubbleFromPayout<
  G extends { tournament?: (BubbleFromPayoutInput & object) | null | undefined },
>(gs: G): G {
  const t = gs.tournament;
  if (!t || t.nearBubble !== true) return gs;
  if (tournamentBubbleFromPayout(t)) return gs;
  return { ...gs, tournament: { ...t, nearBubble: false } };
}
