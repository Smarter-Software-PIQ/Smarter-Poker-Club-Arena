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
 *    with its status: KEPT (it may not overturn the read's decision: the keeper is named), or a reason. A new rule
 *    placed after a read-priced rule must be listed here with a reason
 *    (aPriceThatReadsThePlayerIsNotOverturnedByOneThatDoesNot.law.test.ts reads HorseLogic.ts and fails otherwise).
 *  - BrainTelemetry.namedStep counts, live, every decision whose last change was made by a read-priced rule and
 *    which a rule outside the set then changes (opponent_read_price_changed_by_later_rule_seen); the stored route
 *    trail names both rules.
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

/** True when `step` changes a decision that `previous` (the last rule that changed it) priced on the opponent read. */
export function overturnsAReadPrice(previous: string | undefined, step: string): boolean {
  return (
    previous !== undefined &&
    OPPONENT_READ_PRICED_STEPS.has(previous as HorseDecisionStep) &&
    !OPPONENT_READ_PRICED_STEPS.has(step as HorseDecisionStep)
  );
}

/** The call-site wrapper that keeps a read-priced decision at a rule listed KEPT. */
export const READ_PRICE_KEEPERS: Readonly<Partial<Record<HorseDecisionStep, string>>> =
  Object.freeze({
    holdem_all_in_call: 'opponentReadCallStands',
  });

export const MAY_FOLLOW_A_READ_PRICE: Readonly<Partial<Record<HorseDecisionStep, string>>> =
  Object.freeze({
    fixed_limit_river_strong_hand_lead:
      "UNEXAMINED 2026-12-27: it runs after the read-priced rules and was not shown to overturn one on the replayed hands (owner's match; 970 decisions of Dec 17-24). The live counter opponent_read_price_changed_by_later_rule_seen names it in the route trail if it does.",
    holdem_all_in_call:
      "KEPT: opponentReadCallStands (option holdemTournamentAllInPriceKeepsTheOpponentReadCall, default OFF). With the option off this rule folds the maniac call-down's preflop call again: the fault of the owner's match of Dec 27 (hands 63565460, 62, 68 with the read engaged). Postflop it is NOT kept: not replayed.",
    holdem_tournament_three_bettor_all_in_four_bet:
      "UNEXAMINED 2026-12-27: it runs after the read-priced rules and was not shown to overturn one on the replayed hands (owner's match; 970 decisions of Dec 17-24). The live counter opponent_read_price_changed_by_later_rule_seen names it in the route trail if it does.",
    holdem_tournament_jammers_shown_jams:
      "UNEXAMINED 2026-12-27: it runs after the read-priced rules and was not shown to overturn one on the replayed hands (owner's match; 970 decisions of Dec 17-24). The live counter opponent_read_price_changed_by_later_rule_seen names it in the route trail if it does.",
    holdem_raise_defence:
      "UNEXAMINED 2026-12-27: it runs after the read-priced rules and was not shown to overturn one on the replayed hands (owner's match; 970 decisions of Dec 17-24). The live counter opponent_read_price_changed_by_later_rule_seen names it in the route trail if it does.",
    holdem_short_stack_all_seat:
      "UNEXAMINED 2026-12-27: it runs after the read-priced rules and was not shown to overturn one on the replayed hands (owner's match; 970 decisions of Dec 17-24). The live counter opponent_read_price_changed_by_later_rule_seen names it in the route trail if it does.",
    holdem_river_raise_with_ties:
      "UNEXAMINED 2026-12-27: it runs after the read-priced rules and was not shown to overturn one on the replayed hands (owner's match; 970 decisions of Dec 17-24). The live counter opponent_read_price_changed_by_later_rule_seen names it in the route trail if it does.",
    holdem_river_chop_and_raise:
      "UNEXAMINED 2026-12-27: it runs after the read-priced rules and was not shown to overturn one on the replayed hands (owner's match; 970 decisions of Dec 17-24). The live counter opponent_read_price_changed_by_later_rule_seen names it in the route trail if it does.",
    phase10_candidate:
      "UNEXAMINED 2026-12-27: it runs after the read-priced rules and was not shown to overturn one on the replayed hands (owner's match; 970 decisions of Dec 17-24). The live counter opponent_read_price_changed_by_later_rule_seen names it in the route trail if it does.",
    phase11_candidate:
      "UNEXAMINED 2026-12-27: it runs after the read-priced rules and was not shown to overturn one on the replayed hands (owner's match; 970 decisions of Dec 17-24). The live counter opponent_read_price_changed_by_later_rule_seen names it in the route trail if it does.",
    phase12_candidate:
      "UNEXAMINED 2026-12-27: it runs after the read-priced rules and was not shown to overturn one on the replayed hands (owner's match; 970 decisions of Dec 17-24). The live counter opponent_read_price_changed_by_later_rule_seen names it in the route trail if it does.",
    phase13_candidate:
      "UNEXAMINED 2026-12-27: it runs after the read-priced rules and was not shown to overturn one on the replayed hands (owner's match; 970 decisions of Dec 17-24). The live counter opponent_read_price_changed_by_later_rule_seen names it in the route trail if it does.",
    all_in_prize:
      "UNEXAMINED 2026-12-27: it runs after the read-priced rules and was not shown to overturn one on the replayed hands (owner's match; 970 decisions of Dec 17-24). The live counter opponent_read_price_changed_by_later_rule_seen names it in the route trail if it does.",
    prize_priced:
      "UNEXAMINED 2026-12-27: it runs after the read-priced rules and was not shown to overturn one on the replayed hands (owner's match; 970 decisions of Dec 17-24). The live counter opponent_read_price_changed_by_later_rule_seen names it in the route trail if it does.",
    holdem_tournament_first_bet_priced:
      "UNEXAMINED 2026-12-27: it runs after the read-priced rules and was not shown to overturn one on the replayed hands (owner's match; 970 decisions of Dec 17-24). The live counter opponent_read_price_changed_by_later_rule_seen names it in the route trail if it does.",
    all_in_or_fold_priced:
      "UNEXAMINED 2026-12-27: it runs after the read-priced rules and was not shown to overturn one on the replayed hands (owner's match; 970 decisions of Dec 17-24). The live counter opponent_read_price_changed_by_later_rule_seen names it in the route trail if it does.",
    omaha_value_size_is_unreadable:
      "UNEXAMINED 2026-12-27: it runs after the read-priced rules and was not shown to overturn one on the replayed hands (owner's match; 970 decisions of Dec 17-24). The live counter opponent_read_price_changed_by_later_rule_seen names it in the route trail if it does.",
    omaha_bet_size_by_public_state:
      "UNEXAMINED 2026-12-27: it runs after the read-priced rules and was not shown to overturn one on the replayed hands (owner's match; 970 decisions of Dec 17-24). The live counter opponent_read_price_changed_by_later_rule_seen names it in the route trail if it does.",
    river_no_blocker_bet:
      "UNEXAMINED 2026-12-27: it runs after the read-priced rules and was not shown to overturn one on the replayed hands (owner's match; 970 decisions of Dec 17-24). The live counter opponent_read_price_changed_by_later_rule_seen names it in the route trail if it does.",
    hu_postflop_balance:
      "UNEXAMINED 2026-12-27: it runs after the read-priced rules and was not shown to overturn one on the replayed hands (owner's match; 970 decisions of Dec 17-24). The live counter opponent_read_price_changed_by_later_rule_seen names it in the route trail if it does.",
    tournament_shove_discipline:
      "UNEXAMINED 2026-12-27: it runs after the read-priced rules and was not shown to overturn one on the replayed hands (owner's match; 970 decisions of Dec 17-24). The live counter opponent_read_price_changed_by_later_rule_seen names it in the route trail if it does.",
    river_nuts_raise:
      "UNEXAMINED 2026-12-27: it runs after the read-priced rules and was not shown to overturn one on the replayed hands (owner's match; 970 decisions of Dec 17-24). The live counter opponent_read_price_changed_by_later_rule_seen names it in the route trail if it does.",
    omaha_current_nuts_raise:
      "UNEXAMINED 2026-12-27: it runs after the read-priced rules and was not shown to overturn one on the replayed hands (owner's match; 970 decisions of Dec 17-24). The live counter opponent_read_price_changed_by_later_rule_seen names it in the route trail if it does.",
    full_pot_near_pot_wager:
      "UNEXAMINED 2026-12-27: it runs after the read-priced rules and was not shown to overturn one on the replayed hands (owner's match; 970 decisions of Dec 17-24). The live counter opponent_read_price_changed_by_later_rule_seen names it in the route trail if it does.",
    tournament_crumbs_call_floor:
      "UNEXAMINED 2026-12-27: it runs after the read-priced rules and was not shown to overturn one on the replayed hands (owner's match; 970 decisions of Dec 17-24). The live counter opponent_read_price_changed_by_later_rule_seen names it in the route trail if it does.",
    omaha_strong_hand_value:
      "UNEXAMINED 2026-12-27: it runs after the read-priced rules and was not shown to overturn one on the replayed hands (owner's match; 970 decisions of Dec 17-24). The live counter opponent_read_price_changed_by_later_rule_seen names it in the route trail if it does.",
    omaha_checked_to_bet_is_priced:
      "UNEXAMINED 2026-12-27: it runs after the read-priced rules and was not shown to overturn one on the replayed hands (owner's match; 970 decisions of Dec 17-24). The live counter opponent_read_price_changed_by_later_rule_seen names it in the route trail if it does.",
    omaha_multiway_is_priced_in_tournaments:
      "UNEXAMINED 2026-12-27: it runs after the read-priced rules and was not shown to overturn one on the replayed hands (owner's match; 970 decisions of Dec 17-24). The live counter opponent_read_price_changed_by_later_rule_seen names it in the route trail if it does.",
    bluff_priced:
      "UNEXAMINED 2026-12-27: it runs after the read-priced rules and was not shown to overturn one on the replayed hands (owner's match; 970 decisions of Dec 17-24). The live counter opponent_read_price_changed_by_later_rule_seen names it in the route trail if it does.",
    plo6_non_nut_raise_becomes_the_call:
      "CANNOT overturn one (bettor3, 2026-12-28): it acts on a PLO6 raise after the flop and returns every call and fold as given. The call-down's answer is a call, the short-stack jam is made before the flop, and the third rule is Hold'em only.",
    omaha_owner_ruled:
      "UNEXAMINED 2026-12-27: it runs after the read-priced rules and was not shown to overturn one on the replayed hands (owner's match; 970 decisions of Dec 17-24). The live counter opponent_read_price_changed_by_later_rule_seen names it in the route trail if it does.",
    omaha_draw_rules:
      "UNEXAMINED 2026-12-27: it runs after the read-priced rules and was not shown to overturn one on the replayed hands (owner's match; 970 decisions of Dec 17-24). The live counter opponent_read_price_changed_by_later_rule_seen names it in the route trail if it does.",
    one_pair:
      "UNEXAMINED 2026-12-27: it runs after the read-priced rules and was not shown to overturn one on the replayed hands (owner's match; 970 decisions of Dec 17-24). The live counter opponent_read_price_changed_by_later_rule_seen names it in the route trail if it does.",
    checked_to_small_value_bet:
      "UNEXAMINED 2026-12-27: it runs after the read-priced rules and was not shown to overturn one on the replayed hands (owner's match; 970 decisions of Dec 17-24). The live counter opponent_read_price_changed_by_later_rule_seen names it in the route trail if it does.",
    plo6_facing_bet_is_priced_v2_then_line_priced:
      "UNEXAMINED 2026-12-27: it runs after the read-priced rules and was not shown to overturn one on the replayed hands (owner's match; 970 decisions of Dec 17-24). The live counter opponent_read_price_changed_by_later_rule_seen names it in the route trail if it does.",
    plo6_facing_bet_is_priced:
      "UNEXAMINED 2026-12-27: it runs after the read-priced rules and was not shown to overturn one on the replayed hands (owner's match; 970 decisions of Dec 17-24). The live counter opponent_read_price_changed_by_later_rule_seen names it in the route trail if it does.",
    omaha_turn_river_raise_needs_nuts:
      "UNEXAMINED 2026-12-27: it runs after the read-priced rules and was not shown to overturn one on the replayed hands (owner's match; 970 decisions of Dec 17-24). The live counter opponent_read_price_changed_by_later_rule_seen names it in the route trail if it does.",
    omaha_strong_hand_slowplay_mix:
      "UNEXAMINED 2026-12-27: it runs after the read-priced rules and was not shown to overturn one on the replayed hands (owner's match; 970 decisions of Dec 17-24). The live counter opponent_read_price_changed_by_later_rule_seen names it in the route trail if it does.",
    holdem_tournament_hu_open_not_raised_small:
      'It cannot act on an answer a read priced: heads-up first in, before anybody has bet, it replaces a standing small raise only and hands every other answer back (holdemHeadsUpOpenGivesWay). A read-priced rule that changed the answer leaves a call, a fold, a check or an all-in, never a small raise.',
    vpip_floor_by_limp:
      "UNEXAMINED 2026-12-27: it runs after the read-priced rules and was not shown to overturn one on the replayed hands (owner's match; 970 decisions of Dec 17-24). The live counter opponent_read_price_changed_by_later_rule_seen names it in the route trail if it does.",
  });
