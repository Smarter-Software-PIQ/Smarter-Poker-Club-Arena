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
 * This is the one statement of that fact. It reads what the context (services/TournamentBrainContext) already carries;
 * the context file is not changed. The decision reads it through the frame below when the option is on.
 *
 * NARROWED 2026-12-28 (found by ops29 before any hand of its test was read). The statement used to ask the paid places
 * and the players left only, and answered in two events it must not touch:
 *  - a satellite with ONE ticket and a left-over cash place. The context's paid line counts seats, by design since
 *    2026-12-08, so it says one paid place although second place is paid;
 *  - a context that is not complete, whose figures live itself does not trust.
 * So it now asks for a complete context, and reads the awards from the PRIZE CURVE (`payoutPct`, every award at its
 * share, tickets and left-over cash alike), never from the paid line. It only ever answers less than before.
 * Pure: no clock, no random draw, no identity.
 */
export interface BubbleFromPayoutInput {
  /** The context's near-bubble line as computed today. */
  readonly nearBubble?: boolean | null;
  /** Paid places of the event's real payout (a satellite: its seats). */
  readonly spotsPaid?: number | null;
  /** Players still in the event. */
  readonly playersLeft?: number | null;
  /** `complete` only where the context holds every figure it is read for. */
  readonly contextStatus?: string | null;
  /** The prize curve: the share of every award from first place down, tickets and cash alike. */
  readonly payoutPct?: readonly number[] | null;
}

/** The prize curve holds one award, for first place, and nothing of any kind below it. */
export function onlyFirstPlaceIsPaid(curve: readonly number[] | null | undefined): boolean {
  if (!Array.isArray(curve) || curve.length === 0) return false;
  if (!curve.every((p) => typeof p === 'number' && Number.isFinite(p) && p >= 0)) return false;
  return curve[0]! > 0 && curve.slice(1).every((p) => p === 0);
}

/**
 * The near-bubble flag the payout really has. It is the flag as told, except in one case: a COMPLETE context, one paid
 * place, two players left, and a prize curve that pays first place alone. There no bubble exists. Everything else,
 * unknown figures included, keeps the flag: nothing is invented.
 */
export function tournamentBubbleFromPayout(i: BubbleFromPayoutInput): boolean {
  if (i.nearBubble !== true) return false;
  return !(
    i.contextStatus === 'complete' &&
    i.spotsPaid === 1 &&
    i.playersLeft === 2 &&
    onlyFirstPlaceIsPaid(i.payoutPct)
  );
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
