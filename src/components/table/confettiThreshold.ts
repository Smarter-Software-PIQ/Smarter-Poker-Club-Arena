/**
 * WHEN THE TABLE CONFETTI SHOWER PLAYS (Dan, 2026-12-17, binding).
 *
 * Dan, verbatim: "CONFETTI SHOWER AFTER WINNING A HAND SHOULD ONLY PLAY WHEN
 * THE USER WINS 25+ BB OR MORE. NOTHING LESS SHOULD TRIGGER THE CONFETTI
 * SHOWER FOR AT THE CASH OR TOURNAMENT TABLES."
 *
 * And the same evening, on what "wins" means: "NO, 50 BB POT 25 BB ARE YOURS,
 * ONLY WHEN THE USER WINS 25 OR MORE BB (NOT INCLUDING THERE OWN CHIPS) SHOULD
 * THEY GET THE CONFETTI CELEBRATION".
 *
 * So the measure is PROFIT: everything the hero was awarded in the hand (every
 * pot share, summed) minus the hero's own chips in the hand (the engine's
 * `totalInvested`, already net of a returned uncalled bet), in the table's
 * current big blind. Winning a 50 BB pot that holds 25 BB of the hero's own
 * chips is a 25 BB profit and qualifies; winning a 40 BB pot with 20 BB of
 * the hero's own in it is a 20 BB profit and does not, and a chop that only
 * returns the hero's own chips is no profit at all.
 *
 * This supersedes the 2026-11-10 rule that every hero win, chops included,
 * got confetti. The win sound and the hero's seat particles still play on
 * every win; only the full-screen confetti shower is gated.
 */
export const CONFETTI_MIN_WIN_BB = 25;

/**
 * The hero's profit for the hand, in chips, or NaN when the hero's own
 * contribution is not known. `investedOnWire` is the engine's `invested` on
 * the pot_win winner entry (authoritative); `investedFromSnapshot` is the
 * hero's `totalInvested` from the latest engine snapshot of the same hand,
 * used only by an engine that predates the wire field.
 */
export function heroHandProfit(
  handWon: number,
  investedOnWire: unknown,
  investedFromSnapshot: number | null
): number {
  const wire = typeof investedOnWire === 'number' ? investedOnWire : Number.NaN;
  const invested = Number.isFinite(wire)
    ? wire
    : investedFromSnapshot !== null && Number.isFinite(investedFromSnapshot)
      ? investedFromSnapshot
      : Number.NaN;
  if (!Number.isFinite(handWon) || !Number.isFinite(invested)) return Number.NaN;
  return handWon - invested;
}

/** True when a hand profit of `profitChips` is at least 25 big blinds. */
export function earnsConfettiShower(profitChips: number, bigBlind: number): boolean {
  if (!Number.isFinite(profitChips) || !Number.isFinite(bigBlind) || bigBlind <= 0) return false;
  // A tiny epsilon so 25 BB that arrives as 49.999999 chips on a 2-chip blind
  // (float sums of split shares) still counts as 25 BB.
  return profitChips / bigBlind >= CONFETTI_MIN_WIN_BB - 1e-9;
}
