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
export function tokenCallRequiredEquity(
  potOdds: number,
  required: number,
  keptWhole = 0,
  /** the fold keeps under one big blind (tokenCallFoldKeepsUnderABigBlind): only the part kept whole is charged */
  foldKeepsNoDecision = false
): number {
  if (!Number.isFinite(potOdds) || !Number.isFinite(required)) return required;
  if (potOdds < 0 || potOdds >= TOKEN_CALL_PRICE) return required;
  const premiums = required - potOdds;
  if (premiums <= 0) return required;
  if (foldKeepsNoDecision) return potOdds + Math.min(premiums, Math.max(0, keptWhole));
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
 * cash rule, and only when the call is a token of the STACK too (tokenCallIsATokenOfPotAndStack): a call that is
 * not all in and costs TOKEN_CALL_PRICE of the stack or more keeps every premium; an all-in call is read on its
 * true price (2026-12-28). The one line, 0.15, is the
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
  return tokenCallIsATokenOfPotAndStack(scope.potOdds, scope.toCall, scope.stack);
}

/**
 * HOLD'EM TOKEN PRICE (2026-12-28; hands 63180607, 63209247 and eight more of Dec 22).
 *
 * No-Limit Hold'em had no token-price rule at all: tokenCallPriceApplies and tokenCallPriceAppliesInTournament both
 * require Omaha. In the first 4 hours 55 minutes in which the decision record carried its price fields (Dec 22,
 * 7:05 PM to midnight Central) Horses folded 15 of 116 Hold'em turn and river decisions that faced a wager of 15% of
 * the pot or less, 10 of them with their own estimate above the price: a 158 big-blind river pot folded at a price
 * of 0.37% with an estimate of 15.1% against a bar of 16.4% (63180607), a 258 big-blind pot at a price of 0.06%
 * (63209247). The bar was the price plus premiums sized for a stack-off: the flat 0.02, the multiway and all-in
 * commitment bar, the scare margin, and the bet-raised and one-pair shades (V61/V63/V66/V67/V87), each fitted on
 * raises and bets that cost a real share of the pot. Added to a price near zero they are the whole bar.
 *
 * Where it applies: two-card No-Limit Hold'em on one ordinary board (no bomb pot; not Short Deck, not fixed limit),
 * when the call is under TOKEN_CALL_PRICE of the final pot AND under TOKEN_CALL_PRICE of the stack. A call that is
 * all in, or costs that share of the stack or more, keeps every premium. `formats` says which of tournaments and
 * cash are in scope (HOLDEM_TOKEN_PRICE_FORMATS): the two were delivered as two changes.
 *
 * What it does: the premiums shrink with the price on the existing curve (tokenCallRequiredEquity), a tournament's
 * survival share charged whole, as in an Omaha tournament. It can only turn a fold into a call: the bar it lowers
 * is read by the call alone (HorseLogic keeps the full bar for every wager of the committed branch), and it does
 * not open the counted river call (tokenCallIsCovered), which stays Omaha cash only. No number is added.
 */
export const HOLDEM_TOKEN_PRICE_FORMATS: { readonly tournament: boolean; readonly cash: boolean } =
  {
    tournament: true,
    cash: false,
  };

export function tokenCallPriceAppliesInHoldem(scope: {
  enabled: boolean;
  /** two-card No-Limit Hold'em: not Omaha, not Short Deck, not fixed limit */
  isHoldem: boolean;
  tournament: boolean;
  multiBoard: boolean;
  bombPot: boolean;
  /** the price of the call (effective call over the final pot) */
  potOdds: number;
  /** what the call costs, and the stack it is paid from */
  toCall: number;
  stack: number;
  formats?: { readonly tournament: boolean; readonly cash: boolean };
}): boolean {
  const formats = scope.formats ?? HOLDEM_TOKEN_PRICE_FORMATS;
  if (!(scope.enabled && scope.isHoldem && !scope.multiBoard && !scope.bombPot)) return false;
  if (!(scope.tournament ? formats.tournament : formats.cash)) return false;
  return tokenCallIsATokenOfPotAndStack(scope.potOdds, scope.toCall, scope.stack);
}

/**
 * THE TOKEN LINE, one definition for every rule that may fold a call (2026-12-28): the call is priced under
 * TOKEN_CALL_PRICE of the final pot and costs under TOKEN_CALL_PRICE of the stack it is paid from. Not finite, a
 * free check, an empty stack: never a token.
 *
 * THE ALL-IN CALL (2026-12-28, hand 63633494, the first live look after the tournament repair: a heads-up PLO4 Sit &
 * Go Horse folded its last 32 chips, 0.64 of a big blind, into a pot of 582 with an estimate of 6.8% against a price
 * of 5.2%, because "an all-in call keeps every premium"). The stack line asks what the call risks against what the
 * Horse keeps; an all-in can never meet it, whatever the stack is. For an all-in call the line is therefore read on
 * what it stood for: the stack the fold keeps against the pot the fold gives up. When the call is all in that share
 * IS the true price (the effective call over the pot it can win plus the call), so an all-in call at a true price
 * under TOKEN_CALL_PRICE is a token. `potOdds` must be that true price and `toCall` the bet faced or the effective
 * call: both are at or over the stack when the call is all in.
 */
export function tokenCallIsATokenOfPotAndStack(
  potOdds: number,
  toCall: number,
  stack: number
): boolean {
  if (!Number.isFinite(potOdds) || !Number.isFinite(toCall) || !Number.isFinite(stack))
    return false;
  if (!(potOdds >= 0) || !(potOdds < TOKEN_CALL_PRICE)) return false;
  if (!(toCall > 0) || !(stack > 0)) return false;
  if (toCall >= stack - 0.005) return true;
  return toCall < stack * TOKEN_CALL_PRICE;
}

/**
 * THE FOLD KEEPS UNDER ONE BIG BLIND (2026-12-28, hand 63633494). A stack under the big blind of the hand's level is
 * all in blind within a round whatever it does: the fold preserves no decision. On an all-in call at a token price
 * the estimate-margin premiums (the flat margin, the scare margin, the shades) are then not charged; the bar is the
 * price plus the tournament survival share, which stays whole (near a satellite bubble a crumb is not worthless).
 * Measured on what the fold KEEPS: the stack behind, against the big blind of this hand. One big blind is the forced
 * bet, not a fitted number.
 */
export function tokenCallFoldKeepsUnderABigBlind(
  toCall: number,
  stack: number,
  bigBlind: number
): boolean {
  if (!Number.isFinite(toCall) || !Number.isFinite(stack) || !Number.isFinite(bigBlind))
    return false;
  if (!(toCall > 0) || !(stack > 0) || !(bigBlind > 0)) return false;
  return toCall >= stack - 0.005 && stack < bigBlind;
}

/**
 * WHERE THE UNDER-ONE-BIG-BLIND LINE APPLIES (lead-28 ruling, 2026-12-27 11:20 PM): only where no ladder is at stake.
 * A crumb is not worthless where another player's bust can pay it: near a bubble, hand for hand, between pay jumps,
 * and always in a satellite. So the line applies with two players left in the event (heads-up, a heads-up Sit & Go
 * included: its stage reports "near the bubble" with two left, and two left wins), or in an event whose trusted
 * stage says no pay jump is live. A satellite never; an unknown stage never (unknown is not "no pay jump").
 * Elsewhere the all-in call is on the curve with the survival share whole, as any all-in at a token price.
 */
export function tokenCallNoLadderIsAtStake(stage: {
  /** the tournament context is present and trusted */
  known: boolean;
  satellite: boolean;
  /** players left in the event (0 when unknown) */
  playersLeft: number;
  /** the engine's own pay-jump test (near the bubble, hand for hand, in the money, within the paid band) */
  payJumpLive: boolean;
}): boolean {
  if (!stage.known || stage.satellite) return false;
  if (stage.playersLeft === 2) return true;
  return !stage.payJumpLive;
}

/**
 * THE BAR'S CALL STANDS IN OMAHA CASH TOO (2026-12-28; hand 63190585, Dec 22, PLO4 cash: a 164 big-blind river pot, a
 * bet priced 3.6%, the Horse's estimate 7.2%, its bar cleared at 5.0%, and the facing-bet value rule folded it).
 *
 * The tournament repair of 2026-12-27 stopped the facing-bet value rule (omahaFacingBetEv) from folding a call the
 * Horse's own bar had made at the token line; cash was left for its own change. The cause is the same in cash: the
 * value rule prices every bet under 40% of the pot in one size bucket, so a bet of a twentieth of the pot is read as
 * the range of a bet of 39%. Where the cash curve applies (Omaha high cash, one ordinary board, no bomb pot) and the
 * call is a token of the pot and of the stack (tokenCallIsATokenOfPotAndStack), the bar's call is not turned into a
 * fold by that rule. Fold to call only. The curve itself is what it was in cash.
 *
 * ONE OPPONENT ONLY (gate3's reading of the same day): with two or more still in, the Horse's own estimate runs high
 * (12.1% against 8.2% on exact cards, 104 tournament calls) and the value rule prices the third player on measured
 * play, so there it decides as before. The reason for this guard, the size of the bet, is a reason about the bettor.
 */
export function tokenCallBarCallStandsInOmahaCash(scope: {
  /** opponents not folded, all in or not, when the Horse decides */
  opponentsIn: number;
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
  if (!tokenCallPriceApplies(scope) || scope.opponentsIn !== 1) return false;
  return tokenCallIsATokenOfPotAndStack(scope.potOdds, scope.toCall, scope.stack);
}

/**
 * CROSS-GAME NODE-KEYED TINY-PRICE EQUITY (2026-12-30, HORSE-FIX-LIST Dec 28 row):
 * At a tiny effective call price (< TOKEN_CALL_PRICE, single ordinary board, postflop, non-HiLo, non-bomb-pot,
 * non-All-In-Or-Fold), a 120-250 iteration Monte Carlo draw on the shared strategy stream has 1.5 to 3 percentage
 * points of sampling noise, turning borderline tiny-price calls into shared-stream coin flips.
 *
 * `tokenCallEquityIsNodeKeyedApplies` (HorseTokenCallNodeKeyedEquity.ts) covers PLO4/PLO5 high cash when
 * `omahaCheapCallEquityIsNodeKeyed` is on. This companion covers the remaining validated single-board high games when
 * `omahaCheapCallEquityIsNodeKeyed` is on:
 *  - two-card No-Limit Hold'em cash and tournaments (`isHoldem && variant === 'nlh'`), and
 *  - PLO4 and PLO5 high tournaments when `omahaTournamentStrategyEnabled` (`omahaStrategyInTournaments`) is also on
 *    (at every postflop stack depth, including <= 14 bb; excluding Lightning).
 * PLO6 and unenabled callers return false so every existing option-isolation law stays byte-identical.
 */
export function cheapCallNodeKeyedCrossGameApplies(scope: {
  enabled: boolean;
  variant: string;
  isHoldem: boolean;
  isOmaha: boolean;
  isHiLo: boolean;
  tournament: boolean;
  omahaTournamentStrategyEnabled: boolean;
  multiBoard: boolean;
  bombPot: boolean;
  allInOrFold: boolean;
  lightning: boolean;
  postflop: boolean;
  toCall: number;
  pot: number;
}): boolean {
  if (!scope.enabled || !scope.postflop) return false;
  if (scope.isHiLo || scope.multiBoard || scope.bombPot || scope.allInOrFold) return false;
  if (
    !Number.isFinite(scope.toCall) ||
    !Number.isFinite(scope.pot) ||
    !(scope.toCall > 0) ||
    !(scope.pot > 0)
  )
    return false;
  if (!(scope.toCall / (scope.pot + scope.toCall) < TOKEN_CALL_PRICE)) return false;
  if (scope.isHoldem && scope.variant === 'nlh') return true;
  if (
    scope.isOmaha &&
    (scope.variant === 'plo4' || scope.variant === 'plo5') &&
    scope.tournament &&
    scope.omahaTournamentStrategyEnabled &&
    !scope.lightning
  ) {
    return true;
  }
  return false;
}
