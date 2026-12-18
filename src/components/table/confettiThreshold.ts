/**
 * WHEN THE TABLE CONFETTI SHOWER PLAYS (Dan, 2026-12-17, binding).
 *
 * Dan, verbatim: "CONFETTI SHOWER AFTER WINNING A HAND SHOULD ONLY PLAY WHEN
 * THE USER WINS 25+ BB OR MORE. NOTHING LESS SHOULD TRIGGER THE CONFETTI
 * SHOWER FOR AT THE CASH OR TOURNAMENT TABLES."
 *
 * This supersedes the 2026-11-10 rule that every hero win, chops included,
 * got confetti. The win sound and the hero's seat particles still play on
 * every win; only the full-screen confetti shower is gated.
 *
 * The amount is what the hero was AWARDED in the hand (every pot share they
 * won, summed), measured in the table's current big blind, so a cash table
 * and a tournament level are judged the same way.
 */
export const CONFETTI_MIN_WIN_BB = 25;

export function earnsConfettiShower(wonChips: number, bigBlind: number): boolean {
  if (!Number.isFinite(wonChips) || !Number.isFinite(bigBlind) || bigBlind <= 0) return false;
  // A tiny epsilon so 25 BB that arrives as 49.999999 chips on a 2-chip blind
  // (float sums of split shares) still counts as 25 BB.
  return wonChips / bigBlind >= CONFETTI_MIN_WIN_BB - 1e-9;
}
