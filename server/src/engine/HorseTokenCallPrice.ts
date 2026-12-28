/**
 * A TOKEN-PRICED CALL IS NOT BARRED BY STACK-OFF PREMIUMS (PLO6-AUDIT-010, 2026-11-12).
 *
 * Production hand 58750626 (PLO6 1/2), river Qd Ah 6c 8s 9d: a player moved
 * all in for 205 into 2,372. One Horse held a set of queens with 3 chips
 * behind and folded a call that needed 0.12% equity; another held top set
 * with 131 behind and its second look folded a call that needed 4.8%. Both
 * folds reproduce with the original inputs on the source that made them and
 * on the source serving on 2026-11-12.
 *
 * The committed-call bar is the price plus absolute premiums (a margin, the
 * multiway and all-in commitment bar, the scare-card margin, the shades).
 * Those premiums are sized for calls that risk a stack at a third of the pot.
 * Added to a price near zero they become the whole bar, so the hand needs
 * 10% to 20% equity to call a bet that asks for a fraction of one percent.
 * The paired-board rule already says it: a Horse with three chips behind
 * never folds to a shove for two of them.
 *
 * The rule: below TOKEN_CALL_PRICE the premiums shrink in proportion to the
 * price. At or above it the bar is returned unchanged, bit for bit. Why 0.15:
 * it is the price the owner's paired-board rule already treats as a token
 * call left to the brain (TOKEN_CALL_REQUIRED_EQUITY in
 * HorsePloPairedBoardFold.ts), so the two rules share one line.
 */
export const TOKEN_CALL_PRICE = 0.15;
/**
 * Under this price a river call is decided by an exact count, not by the
 * sampled estimate: the first pass on seat 2 above drew 48 hands and could
 * not clear a bar of 0.13%. Forty-eight samples cannot measure a tenth of a
 * percent.
 */
export const TOKEN_CALL_COUNTED_PRICE = 0.01;
/**
 * How much stronger than a random hand the bettor is assumed to be. Hero's
 * share of random six-card hands it beats is divided by 20 before it is
 * compared with the price: a deliberately pessimistic bound, not an estimate.
 * A hand that beats half of all random hands clears a 1% price forty times
 * over; a hand that beats almost nothing does not clear it and is left to the
 * ordinary bar, so a hopeless hand still folds.
 */
export const TOKEN_CALL_RANGE_DISCOUNT = 0.05;

/**
 * True when a river call priced under 1% is covered even by the pessimistic
 * bound. `beatenByRandom` is the exact-count probability that one random hand
 * beats hero on the final board (omahaRiverBeatProbability), or null when it
 * is not available (not the river, one incomplete board), which never covers.
 */
export function tokenCallIsCovered(potOdds: number, beatenByRandom: number | null): boolean {
  if (!Number.isFinite(potOdds) || potOdds < 0 || potOdds >= TOKEN_CALL_COUNTED_PRICE) return false;
  if (beatenByRandom === null || !Number.isFinite(beatenByRandom)) return false;
  if (beatenByRandom < 0 || beatenByRandom > 1) return false;
  return (1 - beatenByRandom) * TOKEN_CALL_RANGE_DISCOUNT >= potOdds;
}

/**
 * @param potOdds the true price of the call (effective call over the final pot)
 * @param required the committed bar: potOdds plus every premium
 * @param keptWhole the part of the premiums that is charged in full whatever the price (a tournament's
 *   survival share, TOURNAMENT TOKEN PRICE below); 0 or absent: every premium shrinks, as in cash
 */
export function tokenCallRequiredEquity(potOdds: number, required: number, keptWhole = 0): number {
  if (!Number.isFinite(potOdds) || !Number.isFinite(required)) return required;
  if (potOdds < 0 || potOdds >= TOKEN_CALL_PRICE) return required;
  const premiums = required - potOdds;
  if (premiums <= 0) return required;
  if (!(keptWhole > 0)) return potOdds + premiums * (potOdds / TOKEN_CALL_PRICE);
  const kept = Math.min(premiums, keptWhole);
  return potOdds + kept + (premiums - kept) * (potOdds / TOKEN_CALL_PRICE);
}

/**
 * Where the rule applies: Omaha high cash on one ordinary board. Hi-lo splits
 * the pot, a tournament call carries payout utility, and several boards or a
 * bomb pot price a call differently; none of them is in the evidence, so none
 * is in scope (the V88 commitment rule beside it draws the same line).
 */
export function tokenCallPriceApplies(scope: {
  enabled: boolean;
  isOmaha: boolean;
  isHiLo: boolean;
  tournament: boolean;
  multiBoard: boolean;
  bombPot: boolean;
}): boolean {
  return (
    scope.enabled &&
    scope.isOmaha &&
    !scope.isHiLo &&
    !scope.tournament &&
    !scope.multiBoard &&
    !scope.bombPot
  );
}

/**
 * TOURNAMENT TOKEN PRICE (2026-12-27, hand 63596051; owner: "THIS SHOULD NEVER EVER ... HAPPEN HORSE JUST FOLDED TO
 * A 1/10 POT SIZED RIVER BET").
 *
 * A heads-up PLO4 Sit & Go, river 2h 3s 7c 9c 5c: the opponent bet 60 into 584 and the Horse folded one pair it
 * valued at 15% against a price of 8.5%. The bar was the price plus the flat 0.02 and the 0.05 scare margin, both
 * sized for a stack-off; the cash rule above already shrinks them on such a price, and tournaments were left out of
 * it only because no tournament hand was in the 2026-11-12 evidence. The same node shows the second fold: the
 * facing-bet value rule (omahaFacingBetEv) prices every bet under 40% of the pot in one size bucket and folded the
 * call the bar had made.
 *
 * Where it applies: an Omaha high tournament or Sit & Go on one ordinary board (no bomb pot), the same boards as the
 * cash rule, and only when the call is a token of the STACK too: a call that is all in or costs
 * TOKEN_CALL_PRICE of the stack or more risks the tournament and keeps every premium. The one line, 0.15, is the
 * rule's own; no number is added.
 *
 * What it does: (1) the committed bar shrinks with the price as in cash, except the survival share of it (the
 * tournament risk inside the multiway commitment bar), which is charged whole; (2) a call the Horse's own bar made
 * at such a price is not turned into a fold by the facing-bet value rule (the paired-board rule already leaves a
 * token call to the brain). It can only turn a fold into a call. It never adds a bet or a raise, and it does not
 * open the counted river call (tokenCallIsCovered), which stays cash-only.
 */
export function tokenCallPriceAppliesInTournament(scope: {
  enabled: boolean;
  isOmaha: boolean;
  isHiLo: boolean;
  tournament: boolean;
  multiBoard: boolean;
  bombPot: boolean;
  /** the price of the call (effective call over the final pot) */
  potOdds: number;
  /** what the call costs, and the stack it is paid from */
  toCall: number;
  stack: number;
}): boolean {
  if (
    !(
      scope.enabled &&
      scope.isOmaha &&
      !scope.isHiLo &&
      scope.tournament &&
      !scope.multiBoard &&
      !scope.bombPot
    )
  )
    return false;
  if (
    !Number.isFinite(scope.potOdds) ||
    !Number.isFinite(scope.toCall) ||
    !Number.isFinite(scope.stack)
  )
    return false;
  if (!(scope.potOdds >= 0) || !(scope.potOdds < TOKEN_CALL_PRICE)) return false;
  if (!(scope.toCall > 0) || !(scope.stack > 0)) return false;
  return scope.toCall < scope.stack * TOKEN_CALL_PRICE;
}
