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
 *    with its verdict: KEPT (it may not overturn the read's decision: the keeper is named), CANNOT (it acts only on
 *    decisions a read price never leaves, or never folds), READS HIM (it prices on the same player's own record, so the
 *    later word is not a blind one), OFF (it could, and every option it needs is off), STANDS, or OPEN (a blind rule known and not yet repaired). A new rule
 *    placed after a read-priced rule must be listed here with a reason
 *    (aPriceThatReadsThePlayerIsNotOverturnedByOneThatDoesNot.law.test.ts reads HorseLogic.ts and fails otherwise).
 *  - BrainTelemetry counts, live, every decision whose last change was made by a read-priced rule and whose answer a rule
 *    that reads nothing about the player then undoes (opponent_read_price_changed_by_later_rule_seen): namedStep for the
 *    named steps, noteStageOverReadPrice for the wager stages. A size change, a raise of the call, a rule that READS HIM
 *    and a known OPEN case are not counted (gate3, 2026-12-28: before, any change was, so 0 could never be asked of it). The
 *    stored route trail names both rules. With both keeper options on it must read 0: the post-cutover audit says so.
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

/** A later rule that prices on the same player's own record, or is a known OPEN case, is not a new blind overturn. */
const notBlind = (verdict: string | undefined): boolean =>
  verdict !== undefined && /^(READS HIM|OPEN)/.test(verdict);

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
      'CANNOT: it acts only where the standing decision is a check (fixed limit, river); a read price leaves a call or an all-in.',
    holdem_all_in_call:
      "KEPT: opponentReadCallStands (option holdemTournamentAllInPriceKeepsTheOpponentReadCall, default OFF). With the option off this rule folds the maniac call-down's preflop call again: the fault of the owner's match of Dec 27 (hands 63565460, 62, 68 with the read engaged). Postflop: opponentReadPostflopCallStands (option holdemTournamentPostflopAllInPriceKeepsTheOpponentReadCall, default OFF), inside it.",
    holdem_tournament_three_bettor_all_in_four_bet:
      'CANNOT: it acts only on a standing fold (and only turns it into a call).',
    holdem_tournament_jammers_shown_jams:
      "CANNOT: it acts only on a standing fold (and only turns it into a call), on the all-in player's own shown jams.",
    holdem_raise_defence:
      "OFF: preflop, facing one raise that is not all in, its options may price a read's flat call into a fold; some read the raiser's own record (holdemTournamentShortHandedBlindsReadTheOpener), the first ones only where that record is engaged. All of them are off or in shadow (2026-12-28). Whoever grades one lists this order among its bars.",
    holdem_short_stack_all_seat:
      "OFF: holdemTournamentShortStackAndBountyIsPriced may price a read's flat call at 25 big blinds or less into a fold; it blends the raiser's own recent and lifetime record. Release default off, no switch row (2026-12-28).",
    holdem_river_raise_with_ties:
      "OFF: Hold'em cash river, facing a raise: it may price a read's call into a fold. Release default off, no switch row (2026-12-28).",
    holdem_river_chop_and_raise:
      "OFF: Hold'em cash river, facing a raise: it may price a read's call into a fold. Release default off, no switch row (2026-12-28).",
    phase10_candidate:
      "CANNOT: PLO4's pack only turns a reference fold or check into a wager, heads-up (plo4ReferenceDeviation); a standing call is retained.",
    phase11_candidate:
      'CANNOT: PLO5, PLO6 and PLO8 share the kernel of the PLO4 pack: a deviation only turns a reference fold or check into a wager; a standing call is retained.',
    phase12_candidate:
      "OFF: short deck, pineapple and fixed limit only; it acts only in mode candidate under a qualified authority (default shadow: the reference stands). It may then change a read's call.",
    phase13_candidate:
      "OFF: the joint policy returns the baseline in every mode but candidate, which needs a qualified authority (default shadow). It may then change a read's call.",
    all_in_prize:
      "OFF: holdemTournamentAllInIsPricedOnPrizeAgainstThePlayersInvolved may price a read's all-in call into a fold on prize equity. Release default off (2026-12-28).",
    prize_priced:
      "OFF: holdemTournamentPrizePressureIsPricedPerDecision may price a read's stack-off into a fold on prize equity. Release default off (2026-12-28).",
    holdem_tournament_first_bet_priced:
      'CANNOT: it acts only on a standing check on the flop or turn.',
    all_in_or_fold_priced:
      'OFF: All-In-Or-Fold tables only (holdemAllInOrFoldIsPricedOnMeasuredRanges, release default off), and the maniac call-down never acts at one (it returns on allInOrFold).',
    omaha_value_size_is_unreadable:
      'CANNOT: it acts only on a bet or a raise and changes its size; a call or an all-in is returned as given.',
    omaha_bet_size_by_public_state:
      'CANNOT: it acts only on a bet or a raise and changes its size; a call or an all-in is returned as given.',
    river_no_blocker_bet: 'CANNOT: it acts only on a river bet, in cash.',
    hu_postflop_balance:
      'CANNOT: it turns a fold into a call, or rules on a check or a bet; a standing call is returned as given.',
    tournament_shove_discipline:
      "STANDS: it never touches a call. It may turn the all-in of maniac_short_stack_jam into a raise that covers the field or, past the shove line by seat, a normal raise: chips the players behind cannot match, or an all-in deeper than the owner's shove line. The hand is still raised.",
    river_nuts_raise:
      "CANNOT undo it: with the exact river nuts it turns the read's call into a raise; it never folds.",
    omaha_current_nuts_raise:
      "CANNOT undo it: with the current nuts on the flop or turn it turns the read's call into a raise; it never folds.",
    full_pot_near_pot_wager: 'CANNOT: it acts only on a bet or a raise and rounds its size.',
    tournament_crumbs_call_floor:
      'CANNOT: it acts only on a standing fold (and only turns it into a call).',
    omaha_strong_hand_value:
      'CANNOT undo it: it prices a check into a bet, or a call into a raise, with a strong river hand; it never folds.',
    omaha_checked_to_bet_is_priced: 'CANNOT: it acts only on a standing check.',
    omaha_multiway_is_priced_in_tournaments:
      "OFF: its call-off price may turn a read's preflop call of an all-in into a fold in an Omaha tournament. Release default off, no switch row (2026-12-28).",
    bluff_priced:
      "OFF: omahaBluffIsPricedAgainstTheTarget prices a bluff on the target's own record; facing a bet it may change a read's call. Release default off, no switch row (2026-12-28).",
    omaha_owner_ruled:
      "READS HIM: live for the bare overpair out of position on the flop (omahaBareOverpairOopFlopCheck, on), whose verdict takes this bettor's own record (postflop aggressor, bet-when-checked-to ratio); the whole-stack call is outside it. Its multiway river call rule is off.",
    omaha_draw_rules:
      'CANNOT undo it: on a standing call it may only make a priced raise with a big draw (omahaBigDrawAggression, on); its raise bar acts on raises; it never folds.',
    one_pair:
      'OFF: omahaOnePairDiscipline failed its evaluation (2026-11-15) and is held off; on, its river rule folds a call unless the bettor is measured as a postflop over-bluffer.',
    checked_to_small_value_bet:
      'CANNOT: it runs only where every opponent checked, so no call is standing.',
    plo6_facing_bet_is_priced_v2_then_line_priced:
      "OFF: PLO6 facing a bet: four options, release default off, no switch row (2026-12-28); each may price a read's call into a fold.",
    plo6_facing_bet_is_priced:
      "OFF: PLO6 facing a bet: release default off, no switch row (2026-12-28); it may price a read's call into a fold.",
    omaha_turn_river_raise_needs_nuts:
      "READS HIM: omahaTurnRiverRaiseIsPriced (on) prices fold, call and raise on the bettor's own record (omahaPricedReadOfUser); the unpriced rule beside it acts only on a raise.",
    omaha_strong_hand_slowplay_mix:
      'CANNOT: it acts only on a bet, a raise or an all-in raise with a strong hand and never folds.',
    vpip_floor_by_limp:
      'CANNOT: it runs inside the preflop exit, before any read-priced rule; only its place in the source is later.',
  });

/**
 * THE WAGER STAGES (2026-12-28, gate3). The rules of the wager_rules node run through HorseLogic's wagerStage, not namedStep, so
 * the list above and its law did not see them. The live trails showed one folding a read's call on the first day looked at
 * (omaha_facing_bet_ev, PLO4 cash, 2026-12-23). They are listed here under the same vocabulary and the same law, and
 * BrainTelemetry.noteStageOverReadPrice counts, live, every read-priced call one of them folds.
 */
export const LATER_WAGER_STAGES: Readonly<Record<string, string>> = Object.freeze({
  omaha_made_hand_defense:
    'OFF or READS HIM: omahaBeatenMadeHandDefense failed its evaluation and is held off; its live form acts only where every live opponent is measured as a value leader, which a maniac read is not.',
  paired_board_fold:
    "OPEN: it reads nothing about the bettor and folds a read's call. The owner's words of 2026-10-25 behind it were rewritten by him on 2026-11-15 (no blanket rules: the hand, the player and the price decide), so it no longer stands by a ruling; its repair is another lane worker's (hetiny3, 2026-12-28). Not in the must-read-0 count until then; each fold is on record as the receipt wager_rules.paired_board_fold.",
  paired_board_river_check: 'CANNOT: it acts only on a bet or a raise.',
  omaha_own_bet_rules:
    "CANNOT: it rules on the Horse's own bet, raise or check; a standing call is returned as given.",
  omaha_big_bet_call_fold:
    'READS HIM: the fixed cells fold a call of a big bet unless the bettor is measured as a postflop over-bluffer (isPostflopManiac on his own record).',
  omaha_reraised_pot_fold:
    'OFF: omahaReraisedPotDiscipline failed its evaluation (2026-11-15) and is held off.',
  omaha_outermost_call_discipline:
    'READS HIM: the same cells as omaha_big_bet_call_fold, with the same exemption for a measured over-bluffer; its underpair rule is off.',
  omaha_reraised_pot_rules_then_call_vs_raise:
    "READS HIM: the re-raised pot prices take the re-raiser's own re-raise record; its out-of-position range rule and its three-way rule are the owner's.",
  omaha_river_medium_bet_strong_hand_calls:
    'CANNOT: it acts only on a standing fold (and only turns it into a call).',
  omaha_facing_bet_ev:
    "READS HIM: the facing-bet verdict prices the call on the bettor's own bet record against people's measured prior. It does fold a call of the maniac call-down (live, PLO4 cash flop, 2026-12-23): the later rule reads more of him than the earlier one, not less.",
  omaha_draw_rules:
    'CANNOT undo it: on a standing call it may only make a priced raise with a big draw (omahaBigDrawAggression, on); its raise bar acts on raises; it never folds.',
  omaha_owner_ruled_final: 'READS HIM: the same function as the step omaha_owner_ruled.',
  holdem_premium_aggression:
    "READS HIM: preflop its dominated-hand fold asks whether the raiser is a maniac on his own record (raiserIsManiac) and spares the call; a premium's call becomes a raise.",
  oop_reraise_range_holds:
    'OFF: outside a routed decision it returns its input; the two range options that route one are off.',
  short_all_in_call_floor:
    'CANNOT: it acts only on a standing fold (and only turns it into a call).',
  river_bluff_check_raise: 'CANNOT: it acts only on a standing fold.',
  call_large_river_boat_wager:
    'CANNOT undo it: PLO river, a full house facing a large bet: a raise is flattened to a call or a fold becomes a call; it never folds.',
  omaha_late_flattened_call_priced:
    'OFF: omahaLateFlattenedCallIsPriced, release default off; it prices only a call the boat stage has just made of a raise.',
});

/** The verdicts a later rule may carry. UNEXAMINED is not one of them: a new rule is read before it is listed. */
export const LATER_RULE_VERDICT =
  /^(KEPT|CANNOT|READS HIM|OFF|OFF or READS HIM|OPEN|STANDS)(?: undo it)?: /;
