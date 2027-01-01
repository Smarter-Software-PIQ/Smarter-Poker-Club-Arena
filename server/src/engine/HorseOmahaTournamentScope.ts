/**
 * OMAHA STRATEGY IN TOURNAMENTS (owner 2026-11-15 13:16 Chicago, verbatim:
 * "DON'T FORGET TO SHARE EVERY SINGLE THING WE'VE BUILT, ADDED, IMPROVED,
 * OPTIMIZED AND DID, ALL THE RULES AND THINGS WE ADJUSTED TODAY, ALL NEED TO
 * BE SHARED WITH PLO6 AND IMPLEMENTED FOR TOURNAMENTS AS WELL.").
 *
 * One option, omahaStrategyInTournaments (HorseDecideOpts, read `=== true`,
 * default OFF). With it on, the PLO4/PLO5 options of 2026-11-15 that were
 * scoped to cash also run in a PLO4/PLO5 tournament hand, inside the public
 * scope below. This module is the one place that scope and the tournament
 * price are read:
 *
 *  - omahaCashOnlyExcludes(hero, gs): what every cash-scoped rule of the day
 *    now asks instead of "is this a tournament". True (the rule stands aside,
 *    exactly as before) in every tournament hand unless the option is on and
 *    the public scope holds. In a cash hand it is false, as before.
 *  - omahaCategoricalCashOnlyExcludes(hero, gs): what the CATEGORICAL rules
 *    of the day (HorseOmahaRuleSites, classed 'categorical') ask instead. The
 *    same answer as omahaCashOnlyExcludes, except that with the default-off
 *    option omahaTournamentsExcludeCategoricalRules on (ROWFIX 2026-11-18;
 *    owner 2026-11-17 11:49: no blanket rules) a categorical rule stands aside
 *    in every tournament hand while the priced rules keep the extension.
 *  - omahaTournamentIcmPremium(hero, gs, chips): the engine's existing
 *    tournament survival premium (HorseLogic icmRisk: the V16 real-ICM bubble
 *    premium, V23 endgame adjusted, at most 0.15), charged the way every
 *    tournament call in the engine charges it: premium x sqrt(share of the
 *    stack the chips risk). A rule that ADDS chips (a fold that becomes a call,
 *    a check that becomes a bet, a call that becomes a raise) adds this to the
 *    price it uses, so a tournament call or bet never clears a bar that the
 *    engine's own ICM discipline would refuse. Zero in cash and wherever the
 *    extension does not apply, so the cash arithmetic is unchanged.
 *
 * The public scope (omahaTournamentExtensionSpot): a tournament hand, PLO4 or
 * PLO5, high only, one board, not All-In-Or-Fold, not Lightning, and the Horse
 * deeper than the Omaha push/fold line (OMAHA_TOURNAMENT_PUSH_FOLD_MAX_BB):
 * at or below it the engine already plays the pot-limit commitment zone
 * (HorsePreflop ploCommitZone: an unopened pot raise of 3.5 big blinds that is
 * a quarter of the stack or more), raise-or-fold, and no rule of the day runs.
 *
 * HorseLogic.decide sets the scope for the whole decision
 * (withOmahaTournamentScope); the receipt validator, which carries neither the
 * options nor the ICM inputs, admits the public scope with a zero premium
 * (OMAHA_TOURNAMENT_SCOPE_ADMISSION): it admits every answer the rules can
 * produce, and the premium only ever removes chip-adding answers.
 *
 * Decisions are synchronous and single-threaded, so a module-level scope is
 * safe (the engine's own deep-dive capture and memo stashes rely on the same);
 * the previous scope is restored on every exit, so a nested decision inherits
 * nothing it did not set.
 */
import type { SeatPlayer } from '../types.js';
import type { HorseGameStateV2 } from './HorseLogic.js';
import { omahaStrategyGameInScope, omahaStrategyConstant } from './HorseOmahaStrategyGame.js';

/** The variants the extension covers. Hi-lo, PLO6 and Hold'em are unchanged. */
export const OMAHA_TOURNAMENT_EXTENSION_VARIANTS: ReadonlySet<string> = new Set(['plo4', 'plo5']);

/**
 * The Omaha push/fold line in big blinds: the commitment zone's unopened gate
 * (HorsePreflop ploCommitZone: a 3.5 big blind pot raise is at least a quarter
 * of the stack) holds at 14 big blinds or less. At or below it the rules of
 * the day stand aside.
 */
export const OMAHA_TOURNAMENT_PUSH_FOLD_MAX_BB = 14;

export interface OmahaTournamentScope {
  /** omahaStrategyInTournaments is on for this decision. */
  readonly extension: boolean;
  /** HorseLogic icmRisk for the Horse at this decision (0 outside tournaments). */
  readonly icmRisk: number;
  /**
   * omahaTournamentsExcludeCategoricalRules is on for this decision (default OFF; absent is off): the
   * categorical rules stay cash-only (omahaCategoricalCashOnlyExcludes) even with the extension on.
   */
  readonly excludeCategorical?: boolean;
  /**
   * omahaTournamentOutOfPositionChecksHoldBelowThePushFoldLine is on for this decision (default OFF; absent is off):
   * the out-of-position check rules keep holding after the flop at or below the push/fold line, where the stack
   * behind is deep enough for the check to have a purpose (omahaOutOfPositionCheckCashOnlyExcludes).
   */
  readonly oopChecksHoldShort?: boolean;
}

export const OMAHA_TOURNAMENT_SCOPE_OFF: OmahaTournamentScope = Object.freeze({
  extension: false,
  icmRisk: 0,
});

/** The receipt validator's scope: the public scope admitted, no premium. */
export const OMAHA_TOURNAMENT_SCOPE_ADMISSION: OmahaTournamentScope = Object.freeze({
  extension: true,
  icmRisk: 0,
});

let current: OmahaTournamentScope = OMAHA_TOURNAMENT_SCOPE_OFF;

/** Runs fn with the scope set, restoring the previous scope on every exit. */
export function withOmahaTournamentScope<T>(scope: OmahaTournamentScope, fn: () => T): T {
  const previous = current;
  current = scope;
  try {
    return fn();
  } finally {
    current = previous;
  }
}

/** The scope in force (OFF outside a decision). */
export function omahaTournamentScopeNow(): OmahaTournamentScope {
  return current;
}

/** HorseLogic.isTournamentMode's own reading: the engine's explicit mode wins. */
export function omahaIsTournamentMode(gs: HorseGameStateV2): boolean {
  if (gs.gameMode) return gs.gameMode === 'tournament';
  return gs.tournament != null || (gs.bigBlind ?? 0) >= 10;
}

/** The hand is on the flop, the turn or the river: the stage says so and the board holds its cards. Public. */
export function omahaTournamentHandIsAfterTheFlop(gs: HorseGameStateV2): boolean {
  const stage = String(gs.stage ?? '');
  const board = Array.isArray(gs.communityCards) ? gs.communityCards.length : 0;
  return (
    (stage === 'flop' && board === 3) ||
    (stage === 'turn' && board === 4) ||
    (stage === 'river' && board === 5)
  );
}

/**
 * The public scope of the extension, read on public information only.
 *
 * `restrains` (2026-12-27, docs/horse-root-causes.d/omaha-tournament-rules-left-the-hand-at-14-big-blinds.md): true
 * only from a rule that answers a decision FACING a wager and can only restrain or price it, never add a bet or a raise
 * (omahaRestrainingCashOnlyExcludes). For such a rule the push/fold line is asked before the flop only: it is the
 * preflop commitment zone's line, and asked after the flop with the stack the Horse had LEFT it switched the nuts-only
 * raise rule, the bar on draw raises out of position, the facing-bet value rule and the paired-board fold's price
 * exception off in the middle of a hand. Every other caller reads the line on every street, as before.
 */
export function omahaTournamentExtensionSpot(
  hero: SeatPlayer,
  gs: HorseGameStateV2,
  restrains = false
): boolean {
  try {
    if (!omahaIsTournamentMode(gs)) return false;
    if (!omahaStrategyGameInScope(OMAHA_TOURNAMENT_EXTENSION_VARIANTS, gs)) return false;
    // PLO6 lane 2026-11-16 (SPEC-A 3.15 item 6): PLO6 tournaments stay out of
    // the day's rules even with omahaStrategyInPlo6 on. The extension never
    // holds for six cards, so every cash-scoped rule (omahaCashOnlyExcludes)
    // stands aside in a PLO6 tournament and no survival premium is priced.
    // PLO4 and PLO5 are not touched; with the PLO6 gate off the line above
    // has already refused the game.
    if (String(gs.gameVariant ?? '').toLowerCase() === 'plo6') return false;
    if (gs.variantRules?.splitLow8OrBetter === true) return false;
    if (
      (gs.boardCount ?? 1) > 1 ||
      (gs.communityCards2?.length ?? 0) > 0 ||
      (gs.communityCards3?.length ?? 0) > 0
    )
      return false;
    if (gs.allInOrFold === true) return false;
    const speed = (gs as { publicMemoryDomain?: { speed?: unknown } | null }).publicMemoryDomain
      ?.speed;
    if (speed === 'lightning') return false;
    const bb = Number(gs.bigBlind);
    if (!(bb > 0)) return false;
    if (restrains === true && omahaTournamentHandIsAfterTheFlop(gs)) return true;
    const stack = Number.isFinite(hero.stack) ? Math.max(0, hero.stack) : 0;
    const bet = Number.isFinite(hero.bet) ? Math.max(0, hero.bet ?? 0) : 0;
    return (stack + bet) / bb > omahaStrategyConstant('tournamentPushFoldMaxBB', gs);
  } catch {
    return false;
  }
}

/**
 * True when a rule scoped to cash must stand aside: a tournament hand where
 * the extension is off or its public scope does not hold. False in cash.
 */
export function omahaCashOnlyExcludes(hero: SeatPlayer, gs: HorseGameStateV2): boolean {
  if (!omahaIsTournamentMode(gs)) return false;
  return !(current.extension && omahaTournamentExtensionSpot(hero, gs));
}

/**
 * omahaCashOnlyExcludes for a CATEGORICAL rule (HorseOmahaRuleSites classes it 'categorical': it decides
 * by a size, a chip count, a hand category, a line or a label). Identical to omahaCashOnlyExcludes unless
 * omahaTournamentsExcludeCategoricalRules is on, when it is also true in every tournament hand: the
 * extension then opens only the priced rules to tournaments.
 */
export function omahaCategoricalCashOnlyExcludes(hero: SeatPlayer, gs: HorseGameStateV2): boolean {
  if (omahaCashOnlyExcludes(hero, gs)) return true;
  return current.excludeCategorical === true && omahaIsTournamentMode(gs);
}

/**
 * omahaCashOnlyExcludes for a rule that only RESTRAINS or PRICES a decision (it may turn a raise into a call, a call
 * into a fold, a fold into a call by its price, a bet into a check; it never adds a bet, a raise or an all-in): the
 * nuts-only raise rule of the turn and river, the bar on draw raises out of position, the facing-bet value rule, the
 * paired-board fold's price exception, the river medium-bet priced strong-hand call, and the turn/river pot-share
 * aggressor tier read. Identical to omahaCashOnlyExcludes before the
 * flop and above the push/fold line; after the flop it does not ask the stack left.
 */
export function omahaRestrainingCashOnlyExcludes(hero: SeatPlayer, gs: HorseGameStateV2): boolean {
  if (!omahaIsTournamentMode(gs)) return false;
  return !(current.extension && omahaTournamentExtensionSpot(hero, gs, true));
}

/**
 * Postflop facing-bet pricing continuity across the 14 bb preflop push/fold line (2026-12-30, HORSE-FIX-LIST Dec 27
 * row): identical to `omahaCashOnlyExcludes` before the flop (so the <= 14 bb pot-limit preflop commitment zone is
 * 100% untouched) and above 14 bb, while keeping postflop facing-bet pricing active mid-hand when previous-street
 * investment leaves the Horse at <= 14 bb on the flop, turn, or river. Any chip-adding fold->call conversion still
 * pays `omahaTournamentIcmPremium`.
 */
export function omahaPostflopPricingCashOnlyExcludes(
  hero: SeatPlayer,
  gs: HorseGameStateV2
): boolean {
  return omahaRestrainingCashOnlyExcludes(hero, gs);
}

/** omahaCategoricalCashOnlyExcludes for a restraining rule (omahaRestrainingCashOnlyExcludes). */
export function omahaRestrainingCategoricalCashOnlyExcludes(
  hero: SeatPlayer,
  gs: HorseGameStateV2
): boolean {
  if (omahaRestrainingCashOnlyExcludes(hero, gs)) return true;
  return current.excludeCategorical === true && omahaIsTournamentMode(gs);
}

/**
 * THE DEPTH AN OUT-OF-POSITION CHECK NEEDS BELOW THE PUSH/FOLD LINE: the stack behind as a share of the pot, which the
 * stack must EXCEED. Not fitted: it is the price line the engine already uses (the paired-board fold's exception: a
 * 25% price or better is not folded by a fixed rule). A check out of position exists to keep the pot small for a hand
 * that may have to fold later. If the opponent moves all in for S into a pot P after the check, the call is priced at
 * S / (P + 2S); with S at half the pot or less that is 25% or better, so no fold can follow the check and the check
 * only gives a free card. Above half the pot the price is worse than 25% and the check has its purpose.
 */
export const OMAHA_OOP_CHECK_SHORT_MIN_STACK_TO_POT = 0.5;

/**
 * omahaCategoricalCashOnlyExcludes for the OUT-OF-POSITION CHECK rules first to act (HorseOmahaOopChecks: a bet that
 * becomes a check; never a wager added). Identical to omahaCategoricalCashOnlyExcludes unless the default-off option
 * omahaTournamentOutOfPositionChecksHoldBelowThePushFoldLine is on. With it on the rules also hold after the flop at or
 * below the push/fold line (the preflop commitment zone's line, which says nothing about a flop bet: the same
 * root cause as docs/horse-root-causes.d/omaha-tournament-rules-left-the-hand-at-14-big-blinds.md), but only where
 * the Horse's stack behind is more than OMAHA_OOP_CHECK_SHORT_MIN_STACK_TO_POT of the pot.
 */
export function omahaOutOfPositionCheckCashOnlyExcludes(
  hero: SeatPlayer,
  gs: HorseGameStateV2
): boolean {
  if (!omahaCategoricalCashOnlyExcludes(hero, gs)) return false;
  if (current.oopChecksHoldShort !== true) return true;
  if (omahaRestrainingCategoricalCashOnlyExcludes(hero, gs)) return true;
  if (!omahaTournamentHandIsAfterTheFlop(gs)) return true;
  const stack = Number.isFinite(hero.stack) ? Math.max(0, hero.stack) : 0;
  const pot = Number.isFinite(gs.pot) ? Math.max(0, gs.pot) : 0;
  if (!(pot > 0)) return true;
  return !(stack > OMAHA_OOP_CHECK_SHORT_MIN_STACK_TO_POT * pot);
}

/**
 * True exactly where omahaTournamentOutOfPositionChecksHoldBelowThePushFoldLine is what lets an out-of-position check
 * rule run at this node (without it the rule stands aside): the option's own receipt reads it.
 */
export function omahaOutOfPositionCheckHeldShort(hero: SeatPlayer, gs: HorseGameStateV2): boolean {
  return (
    omahaCategoricalCashOnlyExcludes(hero, gs) && !omahaOutOfPositionCheckCashOnlyExcludes(hero, gs)
  );
}

/**
 * The survival premium, in equity, on `chips` the Horse would add: the
 * engine's icmRisk x sqrt(min(1, chips / stack)). Zero in cash, with the
 * extension off, outside its scope, and in the validator's scope.
 */
export function omahaTournamentIcmPremium(
  hero: SeatPlayer,
  gs: HorseGameStateV2,
  chips: number
): number {
  const risk = omahaTournamentIcmRisk(hero, gs);
  const stack = Number.isFinite(hero.stack) ? Math.max(0, hero.stack) : 0;
  return omahaIcmPremiumOf(risk, chips, stack);
}

/**
 * The raw survival premium (icmRisk) for a module that prices several sizes
 * itself: 0 in cash, with the extension off, outside its scope and in the
 * validator's scope.
 */
export function omahaTournamentIcmRisk(hero: SeatPlayer, gs: HorseGameStateV2): number {
  if (!current.extension || !(current.icmRisk > 0)) return 0;
  // the restraining scope: a fold a restraining rule turns into a call below the line pays the premium too
  return omahaTournamentExtensionSpot(hero, gs, true) ? current.icmRisk : 0;
}

/** risk x sqrt(min(1, chips / stack)): the engine's charge on chips at risk. */
export function omahaIcmPremiumOf(risk: number, chips: number, stack: number): number {
  if (!(risk > 0) || !(chips > 0) || !(stack > 0)) return 0;
  return risk * Math.sqrt(Math.min(1, chips / stack));
}
