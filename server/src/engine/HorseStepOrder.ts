/**
 * THE ORDER OF PRICES (2026-12-27, PLO/NLH lane worker gate28). RECORD AND ONE SMALL SET; decides nothing.
 *
 * WHY. On Dec 27 the owner moved all in every hand of a heads-up Sit & Go. Where the maniac call-down priced the call
 * of his re-jam on a read of HIM (his own measured raising width), the all-in call price, which runs later and prices
 * the same call at one fixed width by stack depth, folded it again. Two rules priced one decision and the later one,
 * which read nothing about the player, won. The reference pipeline of HorseLogic runs its rules in source order
 * through namedStep; nothing said which of them price on the opponent's own record and which do not.
 *
 * WHAT.
 *  - OPPONENT_READ_PRICED_STEPS: the rules whose change IS a price on this opponent's own measured record (a read
 *    that exists only from his own counted actions; a shared starting presumption never reaches them).
 *  - MAY_FOLLOW_A_READ_PRICE: every other rule that runs after the first of them in the reference pipeline, each
 *    with its verdict: KEPT (it may not overturn the read's decision: the keeper is named), CANNOT, READS HIM (it prices
 *    on the same player's own record), STANDS, OPEN (known blind, which is not known wrong: a price without him may still be the right one), BY ORDER (blind because the owner ordered it so), or UNEXAMINED; each but the last
 *    says what was read for it. A new rule
 *    placed after a read-priced rule must be listed here with a reason
 *    (aPriceThatReadsThePlayerIsNotOverturnedByOneThatDoesNot.law.test.ts reads HorseLogic.ts and fails otherwise).
 *  - BrainTelemetry counts, live, every decision whose last change was made by a read-priced rule and whose answer a rule
 *    that reads nothing about the player then undoes (opponent_read_price_changed_by_later_rule_seen): namedStep for the
 *    named steps, noteStageOverReadPrice for the wager stages. A size change, a raise of the call and a rule that
 *    READS HIM are not counted; an OPEN and an UNEXAMINED rule are, so the first live reading says which to examine
 *    first (the stored route trail names both rules). Before 2026-12-28 any change of any later rule was counted.
 */
import type { HorseDecisionStep } from './HorseDecisionBranch.js';

export const OPPONENT_READ_PRICED_STEPS: ReadonlySet<HorseDecisionStep> =
  new Set<HorseDecisionStep>([
    'maniac_call_down',
    'maniac_short_stack_jam',
    'holdem_tournament_opponent_jam_rate',
  ]);

/** The receipt namedStep counts (declared by holdemTournamentAllInPriceKeepsTheOpponentReadCall). */
export const READ_PRICE_CHANGED_RECEIPT = 'opponent_read_price_changed_by_later_rule_seen';

/** A later rule that prices on the same player's own record is not a blind overturn. */
const notBlind = (verdict: string | undefined): boolean =>
  verdict !== undefined && /^READS HIM/.test(verdict);

/** True when `step` runs on a decision that `previous` (the last rule that changed it) priced on the opponent read, and `step` reads nothing about him. */
export function overturnsAReadPrice(previous: string | undefined, step: string): boolean {
  return (
    previous !== undefined &&
    OPPONENT_READ_PRICED_STEPS.has(previous as HorseDecisionStep) &&
    !OPPONENT_READ_PRICED_STEPS.has(step as HorseDecisionStep) &&
    !notBlind(MAY_FOLLOW_A_READ_PRICE[step as HorseDecisionStep] ?? LATER_WAGER_STAGES[step])
  );
}

/** True when the chips a read price put in are taken back (call or all-in to fold or check), or the fold it made is played. */
export function undoesTheAnswer(before: string, after: string): boolean {
  const out = (a: string): boolean => a === 'fold' || a === 'check';
  return out(before) !== out(after);
}

/** The call-site wrapper that keeps a read-priced decision at a rule listed KEPT. */
export const READ_PRICE_KEEPERS: Readonly<Partial<Record<HorseDecisionStep, string>>> =
  Object.freeze({
    holdem_all_in_call: 'opponentReadCallStands',
  });

export const MAY_FOLLOW_A_READ_PRICE: Readonly<Partial<Record<HorseDecisionStep, string>>> =
  Object.freeze({
    fixed_limit_river_strong_hand_lead:
      'CANNOT: it returns unless the standing decision is a check. [read: its opening guard]',
    holdem_all_in_call:
      "KEPT: opponentReadCallStands (option holdemTournamentAllInPriceKeepsTheOpponentReadCall, default OFF). With the option off this rule folds the maniac call-down's preflop call again: the fault of the owner's match of Dec 27 (hands 63565460, 62, 68 with the read engaged). Postflop: opponentReadPostflopCallStands (option holdemTournamentPostflopAllInPriceKeepsTheOpponentReadCall, default OFF), inside it.",
    holdem_tournament_three_bettor_all_in_four_bet:
      'CANNOT: it returns unless the standing decision is a fold. [read: its opening guard]',
    holdem_tournament_jammers_shown_jams:
      'CANNOT: it returns unless the standing decision is a fold. [read: its opening guard]',
    holdem_raise_defence:
      'UNEXAMINED, OFF: preflop, facing one raise that is not all in; every option it needs is off (switch rows of 2026-12-27, release defaults of 2026-12-28); its body was not read, so it is taken to be able to undo a read price once on.',
    holdem_short_stack_all_seat:
      'UNEXAMINED, OFF: preflop, a call that leaves chips behind; every option it needs is off (switch rows of 2026-12-27, release defaults of 2026-12-28); its body was not read, so it is taken to be able to undo a read price once on.',
    holdem_river_raise_with_ties:
      "UNEXAMINED, OFF: Hold'em cash river; every option it needs is off (switch rows of 2026-12-27, release defaults of 2026-12-28); its body was not read, so it is taken to be able to undo a read price once on.",
    holdem_river_chop_and_raise:
      "UNEXAMINED, OFF: Hold'em cash river; every option it needs is off (switch rows of 2026-12-27, release defaults of 2026-12-28); its body was not read, so it is taken to be able to undo a read price once on.",
    phase10_candidate:
      'CANNOT: its one deviation returns null unless the reference is a fold or a check, and is a wager or nothing (plo4ReferenceDeviation, deviate). [read: its whole body]',
    phase11_candidate:
      'CANNOT: it proposes only what plo4ReferenceDeviation gives, which returns null unless the reference is a fold or a check. [read: its whole body]',
    phase12_candidate:
      'UNEXAMINED, OFF: it acts only in mode candidate under a qualified authority; which mode production admits was not checked, and its body was not read.',
    phase13_candidate:
      'UNEXAMINED, OFF: it returns the baseline in every mode but candidate; which mode production admits was not checked, and its pricing was not read.',
    all_in_prize:
      'UNEXAMINED, OFF: every option it needs is off (switch rows of 2026-12-27, release defaults of 2026-12-28); its body was not read, so it is taken to be able to undo a read price once on.',
    prize_priced:
      'UNEXAMINED, OFF: every option it needs is off (switch rows of 2026-12-27, release defaults of 2026-12-28); its body was not read, so it is taken to be able to undo a read price once on.',
    holdem_tournament_first_bet_priced:
      'CANNOT: it returns unless the standing decision is a check. [read: its opening guard]',
    all_in_or_fold_priced:
      'UNEXAMINED, OFF: All-In-Or-Fold tables, where the maniac call-down never acts; every option it needs is off (switch rows of 2026-12-27, release defaults of 2026-12-28); its body was not read, so it is taken to be able to undo a read price once on.',
    omaha_value_size_is_unreadable:
      'CANNOT: it returns unless the standing decision is a bet or a raise. [read: its opening guard]',
    cross_game_nut_size_parity:
      'CANNOT: it returns unless the standing decision is a bet or a raise. [read: its opening guard]',
    omaha_bet_size_by_public_state:
      'CANNOT: it returns unless the standing decision is a bet or a raise. [read: its opening guard]',
    river_no_blocker_bet:
      'CANNOT: it returns unless the standing decision is a bet. [read: its opening guard]',
    hu_postflop_balance:
      'CANNOT: a standing call is returned as given; it rules on a fold (to a call), a check or a bet. [read: its whole body]',
    tournament_shove_discipline:
      'STANDS: a call, and an all-in that only calls, are returned as given. It may turn the all-in of maniac_short_stack_jam into a raise (cover the field, or a normal raise past the shove line by seat); it never folds. [read: its whole body]',
    river_nuts_raise:
      'CANNOT undo it: with the exact river nuts a call becomes a raise; no path folds. [read: its whole body]',
    omaha_current_nuts_raise:
      'CANNOT undo it: with the current nuts on the flop or turn a call becomes a raise; no path folds. [read: its whole body]',
    full_pot_near_pot_wager:
      'CANNOT: it returns unless the standing decision is a bet or a raise. [read: its opening guard]',
    tournament_crumbs_call_floor:
      'CANNOT: it returns unless the standing decision is a fold. [read: its whole body]',
    omaha_strong_hand_value:
      'CANNOT undo it: a call stays or becomes a raise; no path folds. [read: its whole body]',
    omaha_checked_to_bet_is_priced:
      'CANNOT: it returns unless the standing decision is a check. [read: its opening guard]',
    omaha_multiway_is_priced_in_tournaments:
      'UNEXAMINED, OFF: it has a call-off price for a preflop all-in; every option it needs is off (switch rows of 2026-12-27, release defaults of 2026-12-28); its body was not read, so it is taken to be able to undo a read price once on.',
    bluff_priced:
      'UNEXAMINED, OFF: every option it needs is off (switch rows of 2026-12-27, release defaults of 2026-12-28); its body was not read, so it is taken to be able to undo a read price once on.',
    plo6_non_nut_raise_becomes_the_call:
      'CANNOT: it acts on a PLO6 bet, raise or raising all-in only, and its one change is the call of the chips owed; a call and a fold are returned as given and an error leaves the raise. [read: plo6NonNutRaiseRule and plo6NonNutRaiseBecomesTheCall, whole]',
    omaha_owner_ruled:
      "READS HIM: its one live rule that may fold a call is the bare overpair out of position on the flop, whose verdict takes this bettor's own record; a whole-stack call is outside it. Its other rules return a call as given (they act on a check or on the Horse's own bet where a check is legal), and its multiway river call rule is off. [read: its whole body and each rule it calls]",
    omaha_draw_rules:
      'CANNOT undo it: a call may become a raise with a big draw; an all-in that raises may become a call; no path folds (omahaPricedPressureRaiseSized, omahaNoDrawRaiseFinal, omahaPricedDrawRaiseRule, omahaBigDrawAggression). [read: its whole body]',
    one_pair:
      'UNEXAMINED, OFF: omahaOnePairDiscipline failed its evaluation on 2026-11-15 and is held off; its header says it folds a river call unless the bettor is a measured over-bluffer; its body was not read.',
    checked_to_small_value_bet:
      'CANNOT: its site asks for nothing to call (gs.toCall === 0). [read: its call site]',
    plo6_facing_bet_is_priced_v2_then_line_priced:
      'UNEXAMINED, OFF: every option it needs is off (switch rows of 2026-12-27, release defaults of 2026-12-28); its body was not read, so it is taken to be able to undo a read price once on.',
    plo6_facing_bet_is_priced:
      'UNEXAMINED, OFF: every option it needs is off (switch rows of 2026-12-27, release defaults of 2026-12-28); its body was not read, so it is taken to be able to undo a read price once on.',
    omaha_turn_river_raise_needs_nuts:
      "OPEN, the raise only: a call is returned as given (omahaLateFlattenedCallIsPriced is off), but a raise that is not the nuts may end in a FOLD. PLO4/PLO5 cash tables price it on this bettor's record (raiseVerdictOf: his bet rate and his fold rate). Outside that scope the fold may come from omahaFacingBetEvCount (see omaha_facing_bet_ev), then from the out-of-position turn verdict (cards and price), then from a fixed price of a third of the pot: the last two read nobody. [read: its whole body, the priced rule and both fallbacks]",
    omaha_strong_hand_slowplay_mix:
      'CANNOT: it returns unless the standing decision is a bet, a raise or an all-in, and its changes are slowplay_call and slowplay_check. [read: its whole body]',
    holdem_tournament_hu_open_not_raised_small:
      "OPEN, the raise only; its option is off: heads-up, first in, it turns the Horse's own small raise into the all-in, a limp or a FOLD by the tournament value, and reads nobody (by design). Every other answer is handed back, and a read-priced rule that changed the answer leaves a call, a fold, a check or an all-in, never a small raise, so it cannot undo one of theirs. [read: holdemHeadsUpOpenNotRaisedSmallScope, holdemHeadsUpOpenGivesWay and the call site]",
    holdem_cash_sliver_call:
      'CANNOT: it returns unless the standing decision is a fold. [read: its whole body]',
    vpip_floor_by_limp:
      'CANNOT: it is inside decidePreflopV7Glue, the preflop exit, which returns before any read-priced rule runs. [read: its call site]',
  });

/**
 * THE WAGER STAGES (2026-12-28, gate3). The rules of the wager_rules node run through HorseLogic's wagerStage, not namedStep, so
 * the list above and its law did not see them. The live trails showed one folding a read's call on the first day looked at
 * (omaha_facing_bet_ev, PLO4 cash, 2026-12-23). They are listed here under the same vocabulary and the same law, and
 * BrainTelemetry.noteStageOverReadPrice counts, live, every read-priced answer one of them undoes.
 */
export const LATER_WAGER_STAGES: Readonly<Record<string, string>> = Object.freeze({
  omaha_made_hand_defense:
    "READS HIM: a call is returned as given, but a turn raise with a beaten hand may end in a FOLD (the reference's own fold comes back) or a call. The live switch omahaMadeHandDefenseVsValueLeader does either only when every live opponent is a measured value leader on his own record, which a measured maniac is not; the reference it restores is taken after every read-priced rule has run. [read: its whole body and its gate]",
  paired_board_fold:
    "OPEN: live; it reads nothing about the bettor and folds a call, an all-in and a raise on a paired board without a full house. The owner's words of 2026-10-25 behind it were rewritten by him on 2026-11-15 (no blanket rules: the hand, the player and the price decide). Its repair is another worker's (hetiny3, 2026-12-28). [read: its whole body]",
  paired_board_river_check:
    'CANNOT: a call is returned as given, and where a bet is faced a check is not legal and the decision is returned. [read: its whole body]',
  omaha_own_bet_rules:
    "READS HIM: it can end a call or a raise in a FOLD in one live place, the bare overpair out of position on the flop facing a bet after the Horse's check, whose verdict takes this bettor's own record; seen once in play (hand 7b0e491e of 2026-12-18, PLO4 cash). Its other rule facing a bet (omahaOopTurnCheckAfterFlopCall, which reads nobody) is off; the rest act on a check or on the Horse's own bet. [read: its whole body, omahaOopCheckRulesCore and both facing rules]",
  omaha_big_bet_call_fold:
    'READS HIM: each of its four live cells (v81, v84, v86, v87) returns before folding where the bettor is a measured postflop over-bluffer, v86 and v87 also where his measured raising width is wide. A gap: v81 and v84 do not spare a bettor known only by his raising width. [read: the four cells and their caller]',
  omaha_reraised_pot_fold:
    'UNEXAMINED, OFF: omahaReraisedPotDiscipline failed its evaluation on 2026-11-15 and is held off; its body was not read.',
  omaha_outermost_call_discipline:
    'READS HIM: each of its four live cells (v81, v84, v86, v87) returns before folding where the bettor is a measured postflop over-bluffer, v86 and v87 also where his measured raising width is wide. A gap: v81 and v84 do not spare a bettor known only by his raising width. Its underpair rule is off. [read: the four cells and their caller]',
  omaha_reraised_pot_rules_then_call_vs_raise:
    'READS HIM: the out-of-position range rule returns the call where the raiser has a measured maniac width; the three-way and call-against-raise prices take his own answers to a re-raise; the priced pair behind them is off but for a rule that acts on a fold. [read: its whole body]',
  omaha_river_medium_bet_strong_hand_calls:
    'CANNOT: it returns unless the standing decision is a fold. [read: its opening guard]',
  omaha_facing_bet_ev:
    "OPEN in part, live: it ends a call in a fold on the turn and river (a raise passes it; its flop paths are off). In PLO4/PLO5 cash, heads-up, omahaFacingBetPriorIsPeopleMeasured replaces the read of the bettor (his measured maniac share is dropped) by people's share: for a first bet that share is moved by his own shown bets of that street and size, for a RAISE it reads nothing about him. Elsewhere it takes his bet-when-checked-to ratio, at least 1.3 times for a measured maniac. DO NOT BUILD THE OBVIOUS REPAIR FROM THE CODE ALONE: it was built twice and lost on real results. omahaBettorRecordCoversRaisesAndEveryHand added 13 calls against people at -28.8 bb each; omahaObservedManiacBetIsPricedOnHisOwnRecord removed 89 winning calls. [read: omahaFacingBetEvRule, omahaFacingBetEvCount to the served read, omahaPeoplePriorShare's use of the record; the one fold of a read's call seen in play, hand a2c5a13e of 2026-12-23, was a PLO4 river]",
  omaha_draw_rules:
    'CANNOT undo it: a call may become a raise with a big draw; an all-in that raises may become a call; no path folds (omahaPricedPressureRaiseSized, omahaNoDrawRaiseFinal, omahaPricedDrawRaiseRule, omahaBigDrawAggression). [read: its whole body]',
  omaha_owner_ruled_final:
    "READS HIM: its one live rule that may fold a call is the bare overpair out of position on the flop, whose verdict takes this bettor's own record; a whole-stack call is outside it. Its other rules return a call as given (they act on a check or on the Horse's own bet where a check is legal), and its multiway river call rule is off. [read: its whole body and each rule it calls]",
  holdem_premium_aggression:
    'READS HIM: its one fold of a call (a dominated hand against a big re-raise) is not made where the raiser is a maniac on his own record. [read: that fold and its conditions; not the whole file]',
  oop_reraise_range_holds:
    'UNEXAMINED, OFF: outside a routed decision it returns its input (guard read); the options that route one are off and the stage was not read.',
  short_all_in_call_floor:
    'CANNOT: it returns unless the standing decision is a fold. [read: its opening guard]',
  river_bluff_check_raise:
    'CANNOT: it returns unless the standing decision is a fold. [read: its opening guard]',
  call_large_river_boat_wager:
    'CANNOT undo it: a call is returned as given; a fold or a raise becomes the call. [read: its whole body]',
  omaha_late_flattened_call_priced:
    'UNEXAMINED, OFF: every option it needs is off (switch rows of 2026-12-27, release defaults of 2026-12-28); its body was not read, so it is taken to be able to undo a read price once on.',
});

/**
 * RULES OF THE SAME NODE THAT RUN IN NEITHER WRAPPER, or under a step name computed at run time (gate3, 2026-12-28): found by
 * reading the chain between full_pot_near_pot_wager and the first wager stage. A search for step names cannot find such a
 * rule, so this list is not complete by construction (known and NOT listed: the tournament utility arbiter, graph node tournament_utility, which replaces the standing answer directly; what its equity evidence holds of the player has not been read); the law only holds that the ones found stay called where they are.
 */
export const LATER_UNWRAPPED_RULES: Readonly<Record<string, string>> = Object.freeze({
  plo6RiverNutDiscipline:
    "OPEN: live; on a PLO6 river it folds a call or an all-in by the share of random hands that beat it (omahaRiverBeatProbability takes the cards and the board only). It reads nothing about the bettor. Its named step has a computed name (v58_plo6_river_nuts or v59_plo6_river_unpaired_nuts), so the law's search for step names missed it until 2026-12-28. [read: its whole body]",
  vpipFloorLimpFoldsToARaiseStep:
    'BY ORDER: live; a limp the VPIP floor made folds to a raise, whatever any rule answered (owner 2026-11-17: the floor limps for a big blind and folds to a raise, nothing else). It reads nothing about the raiser, on purpose. Its frame around the whole decision runs last, outside both wrappers, so the counter does not see it. Found by the stored trails on 2026-12-28. [read: its whole body and the frame that calls it]',
  omahaRiverNutRaiseOnly:
    'OPEN, the raise only: live outside the scope of the priced raise; a river raise without the nuts ends in a call, or in a FOLD where the reference had folded and a later owner raised over it. It reads cards, board and that reference, nothing about the bettor. The reference is taken after every read-priced rule has run, so it cannot fold what one of those chose; it can fold a raise a later owner made. [read: its whole body and its call site]',
});

/**
 * The verdicts a later rule may carry, and what was read for it. UNEXAMINED is an honest verdict: the body was not read for
 * this question. Its number is a ceiling: it may fall and never rise (LATER_RULES_UNEXAMINED_CEILING).
 */
export const LATER_RULE_VERDICT =
  /^(?:KEPT: |UNEXAMINED, (?:LIVE|OFF): |(?:CANNOT|BY ORDER|CANNOT undo it|READS HIM|STANDS|OPEN|OPEN in part, live|OPEN, the raise only(?:; its option is off)?): .*\[read: [^\]]+\]$)/s;
export const LATER_RULES_UNEXAMINED_CEILING = 17;
