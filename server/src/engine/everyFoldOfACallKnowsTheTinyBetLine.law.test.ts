/**
 * LAW (structural): EVERY RULE THAT CAN TURN A CALL INTO A FOLD FACING A WAGER IS IN A CENSUS THAT SAYS HOW IT TREATS
 * A CALL AT A TOKEN PRICE (PLO lane worker hetiny28 for lead-28, 2026-12-28; hardening of the tiny-bet repairs of
 * 2026-11-12, 2026-12-27 and 2026-12-28).
 *
 * The fault came back three times because the line lived in one rule at a time: the curve of Nov 12 was Omaha cash
 * only; the tournament form of Dec 27 was Omaha only and refused every all-in; No-Limit Hold'em had nothing; and in
 * Omaha the facing-bet value rule folded the call the bar had made. Each time a rule that can fold a call had never
 * been asked what it does when the call costs a sliver of the pot.
 *
 * What this law pins, from the source:
 *  A. the census: every reference exit that folds facing a wager (`decidedAt('f.…', { action: 'fold' …`), every stage
 *     of the wager_rules node (`wagerStage('…'`) and every named step (HORSE_DECISION_STEPS) is listed below with its
 *     class. A new one that is not listed turns this law red: its author must say which class it is.
 *  B. the classes: `token-line` (the rule reads the one token line, tokenCallIsATokenOfPotAndStack, through a scope
 *     function, so it receives the price and the stack share and cannot fold what the curve calls); `own-line` (it has
 *     its own written token line); `folds-no-call` (it returns a standing call unchanged, whatever the price: the guard
 *     that says so is quoted in the census and checked in its function); `prices-the-call` (since the reading of
 *     2026-12-28: it compares what the call itself costs with what it wins, on its own estimate, so it folds a token call
 *     only when that estimate is under or near the price; the comparison is quoted and checked); `open` (not yet reviewed against a token price on 2026-12-28). The `open` set is
 *     FROZEN: nothing may be added to it. A new rule is of one of the four reviewed classes, or it does not land; an `open`
 *     rule that is reviewed moves out of the set, and the live counter (docs/horse-root-causes.d/holdem-had-no-price-
 *     curve-for-a-tiny-bet.md, "the counter") names the open rules that fold at a token price, so they are worked
 *     down by evidence.
 *  C. one definition: every scope function of HorseTokenCallPrice.ts that carries a stack reads
 *     tokenCallIsATokenOfPotAndStack; nobody else compares a call with TOKEN_CALL_PRICE of a stack.
 *  D. fold to call only: in the committed branch the shrunk bar (`requiredForCall`) is read by the two calls alone; the
 *     style commitment wager and the jam read `required`, the full bar in Hold'em.
 *  E. the call sites of the curve in HorseLogic.ts are counted: a new one is a declared change here.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HORSE_DECISION_BRANCHES, HORSE_DECISION_STEPS } from './HorseDecisionBranch.js';
import { closingRaiseShare, closingRaiseVerdict } from './HorseHoldemClosingRaisePrice.js';

const LOGIC = readFileSync(resolve(__dirname, 'HorseLogic.ts'), 'utf8');
const TOKEN = readFileSync(resolve(__dirname, 'HorseTokenCallPrice.ts'), 'utf8');
const PAIRED = readFileSync(resolve(__dirname, 'HorsePloPairedBoardFold.ts'), 'utf8');

type Class = 'token-line' | 'own-line' | 'folds-no-call' | 'prices-the-call' | 'open';
const OPEN = 'not reviewed against a token price on 2026-12-28 (frozen set)';

/** Reference exits that fold facing a wager. */
const REFERENCE_FOLDS: Record<string, [Class, string]> = {
  'f.committed_fold': [
    'token-line',
    "the committed bar: tokenCallRequiredEquity in Omaha cash, Omaha tournaments and Hold'em tournaments",
  ],
  'f.committed_bet_raised_fold': ['token-line', 'the same committed bar (the V66/V67/V87 classes)'],
  'f.price_fold': [
    'token-line',
    "the plain price bar: tokenCallRequiredEquity in Hold'em tournaments (Omaha is priced by the EV rule)",
  ],
  'f.bet_raised_one_pair_fold': [
    'prices-the-call',
    'the realised equity against the callable chips: a call worth more than nothing is a call',
  ],
  'f.block_bet_raised_fold': [
    'own-line',
    'its own condition asks a raise of 0.3 of the pot or more, a price of 0.1875 or more',
  ],
  'f.committed_no_pair_fold': [
    'prices-the-call',
    'folds only when neither the call nor the jam is worth more than nothing',
  ],
  'f.committed_style_fold': ['open', OPEN],
  'f.deep_one_pair_river_fold': [
    'own-line',
    'its own condition asks a bet of 0.65 of the pot or more, a price of 0.28 or more',
  ],
  'f.ev_fold': ['open', OPEN],
  'f.ev_river_fold': ['open', OPEN],
  // read 2026-12-28: it asks half the stack at stake and NO price; measured before it is changed (6 hands of 20)
  'f.four_flush_low_card_fold': ['open', OPEN],
  'f.four_flush_priced_fold': [
    'prices-the-call',
    'the call worth nothing or more is a call; the loss side carries the tournament multiple',
  ],
  'f.mb_dominated_fold': [
    'own-line',
    'its own condition asks a bet of 0.6 of the pot or more, a price of 0.27 or more',
  ],
  'f.mb_no_scoop_fold': [
    'own-line',
    'its own condition asks a bet of 0.75 of the pot or more, a price of 0.30 or more',
  ],
  'f.mb_priced_fold': [
    'prices-the-call',
    'folds only when the call is worth nothing or less over all its boards',
  ],
  'f.mb_priced_raise_fold': [
    'prices-the-call',
    'folds only when the call is worth nothing or less over all its boards',
  ],
  'f.mb_weak_board_fold': [
    'own-line',
    'its own condition asks a bet of 0.6 of the pot or more, a price of 0.27 or more',
  ],
  'f.plan_fold_to_raise': [
    'own-line',
    'its own condition asks a price of 0.15 or more (`potOdds >= 0.15`)',
  ],
  'f.sat_locked_fold': ['open', OPEN],
  'f.solver_defence_fold': ['open', OPEN],
};

/** Stages of the wager_rules node. */
const WAGER_STAGES: Record<string, [Class, string]> = {
  omaha_facing_bet_ev: [
    'token-line',
    "omahaFacingBetEvRule returns the bar's call at the token line in Omaha high tournaments and cash",
  ],
  paired_board_fold: [
    'token-line',
    'ploPairedBoardMustFold reads tokenCallIsATokenOfPotAndStack on the call the Horse can make (since 2026-12-28)',
  ],
  call_large_river_boat_wager: [
    'folds-no-call',
    'answers a fold, a raise or a jam with the call; it has no fold to give',
  ],
  holdem_premium_aggression: ['open', OPEN],
  omaha_big_bet_call_fold: [
    'token-line',
    'omahaBigBetCallFoldCells reads tokenCallIsATokenOfPotAndStack on the call the Horse can make, against one opponent, before any of its cells (since 2026-12-28)',
  ],
  omaha_draw_rules: ['open', OPEN],
  omaha_late_flattened_call_priced: ['open', OPEN],
  omaha_made_hand_defense: ['open', OPEN],
  omaha_outermost_call_discipline: ['open', OPEN],
  omaha_own_bet_rules: ['open', OPEN],
  omaha_owner_ruled_final: ['open', OPEN],
  omaha_reraised_pot_fold: ['open', OPEN],
  omaha_reraised_pot_rules_then_call_vs_raise: ['open', OPEN],
  omaha_river_medium_bet_strong_hand_calls: [
    'folds-no-call',
    'acts on a standing fold only; it answers it with the call',
  ],
  oop_reraise_range_holds: ['open', OPEN],
  paired_board_river_check: [
    'folds-no-call',
    'never runs facing a wager: it turns a bet into a check',
  ],
  river_bluff_check_raise: [
    'folds-no-call',
    'acts on a standing fold only; it answers it with a raise',
  ],
  short_all_in_call_floor: [
    'folds-no-call',
    'acts on a standing fold only; it answers it with the call',
  ],
};

/** Named steps (HORSE_DECISION_STEPS) reviewed so far; every other step of today is in the frozen open set. */
const STEPS_REVIEWED: Record<string, [Exclude<Class, 'open'>, string]> = {
  class_cap_floor_keeps_the_call: ['folds-no-call', 'answers a raise or a jam with the call'],
  full_pot_near_pot_wager: ['folds-no-call', 'acts on a bet or a raise only: it sets its size'],
  omaha_current_nuts_raise: ['folds-no-call', 'answers a call with a raise or a jam'],
  river_nuts_raise: ['folds-no-call', 'answers a call or a fold with a raise of the nuts'],
  tournament_crumbs_call_floor: ['folds-no-call', 'answers a fold with the call'],
  omaha_strong_hand_value: ['folds-no-call', 'answers a call with the call, a raise or a jam'],
  omaha_checked_to_bet_is_priced: ['folds-no-call', 'acts on a standing check only'],
  omaha_strong_hand_slowplay_mix: ['folds-no-call', 'acts on a bet or a raise: it checks or calls'],
  vpip_floor_call_down: ['folds-no-call', 'answers with the call or hands the decision back'],
  holdem_closing_raise: [
    'prices-the-call',
    'win share against the price with one standard error; the weakest hand it judges folds from a price of 0.37 up',
  ],
  holdem_multiway_opening_priced: [
    'folds-no-call',
    'acts on a standing check only; it returns a standing call unchanged',
  ],
  holdem_river_facing_bet_on_people: [
    'folds-no-call',
    'acts on a standing fold only; it returns a standing call unchanged',
  ],
  holdem_river_facing_bet_on_recent_people: [
    'folds-no-call',
    'acts on a standing fold only; it returns a standing call unchanged',
  ],
  holdem_tournament_bluff_priced: [
    'folds-no-call',
    'acts on a standing check only; it returns a standing call unchanged',
  ],
  holdem_tournament_first_bet_priced: [
    'folds-no-call',
    'acts on a standing check only; it returns a standing call unchanged',
  ],
  holdem_turn_river_plan_on_people: [
    'folds-no-call',
    'acts on a standing fold only; it returns a standing call unchanged',
  ],
  omaha_bet_size_by_public_state: [
    'folds-no-call',
    'acts on a standing bet or raise only: it sets its size; it returns a standing call unchanged',
  ],
  river_no_blocker_bet: [
    'folds-no-call',
    'acts on a standing bet only; it returns a standing call unchanged',
  ],
  fixed_limit_river_strong_hand_lead: [
    'folds-no-call',
    'acts on a standing check only; it returns a standing call unchanged',
  ],
  holdem_tournament_jammers_shown_jams: [
    'folds-no-call',
    'acts on a standing fold before the flop only; it returns a standing call unchanged',
  ],
  holdem_tournament_three_bettor_all_in_four_bet: [
    'folds-no-call',
    'acts on a standing fold before the flop only; it returns a standing call unchanged',
  ],
  maniac_call_down: [
    'folds-no-call',
    'acts on a standing fold only; it returns a standing call unchanged',
  ],
  maniac_short_stack_jam: [
    'folds-no-call',
    'acts on a standing raise before the flop only; it returns a standing call unchanged',
  ],
  holdem_tournament_opponent_jam_rate: [
    'folds-no-call',
    'acts on a standing fold (which it may turn into the call) or on a standing small raise first in; never on a call',
  ],
  plo6_non_nut_raise_becomes_the_call: [
    'folds-no-call',
    'acts on a standing raise only, which it turns into the call; a call, an all-in that is the call, a check and a fold are handed back',
  ],
  holdem_tournament_hu_open_not_raised_small: [
    'folds-no-call',
    'heads-up first in: acts on a standing small raise only (it may become the all-in, the limp or the fold); nothing has been bet, so no call stands',
  ],
};
/** The function of each `folds-no-call` step, and the guard in it that hands a standing call back unchanged. */
const NO_CALL_FOLDED: Record<string, { fn: string; guard: string }> = {
  holdem_multiway_opening_priced: {
    fn: 'holdemMultiwayOpeningPriced',
    guard: "if (decision.action !== 'check') return decision;",
  },
  holdem_river_facing_bet_on_people: {
    fn: 'holdemRiverFacingBetOnPeople',
    guard: "if (decision.action !== 'fold' || gs.stage !== 'river') return decision;",
  },
  holdem_river_facing_bet_on_recent_people: {
    fn: 'holdemRiverFacingBetOnRecentPeople',
    guard: "if (decision.action !== 'fold' || gs.stage !== 'river') return decision;",
  },
  holdem_tournament_bluff_priced: {
    fn: 'holdemTournamentBluffPriced',
    guard: "if (decision.action !== 'check') return decision;",
  },
  holdem_tournament_first_bet_priced: {
    fn: 'holdemTournamentFirstBetPriced',
    guard: "if (decision.action !== 'check') return decision;",
  },
  holdem_turn_river_plan_on_people: {
    fn: 'holdemTurnRiverPlanOnPeople',
    guard:
      "if (decision.action !== 'fold' || (gs.stage !== 'turn' && gs.stage !== 'river')) return decision;",
  },
  omaha_bet_size_by_public_state: {
    fn: 'omahaBetSizeByPublicStateRule',
    guard: "if (decision.action !== 'bet' && decision.action !== 'raise') return decision;",
  },
  river_no_blocker_bet: {
    fn: 'riverNoBlockerBetRule',
    guard:
      "if (opts.horseRiverNoBlockerBet !== true || decision.action !== 'bet') return decision;",
  },
  fixed_limit_river_strong_hand_lead: {
    fn: 'fixedLimitRiverStrongHandLead',
    guard:
      "if (decision.action !== 'check' || gs.stage !== 'river' || vi.isFixedLimit !== true) return decision;",
  },
  holdem_tournament_jammers_shown_jams: {
    fn: 'holdemJammersShownJamsReference',
    guard: "if (gs.stage !== 'preflop' || decision.action !== 'fold') return decision;",
  },
  holdem_tournament_three_bettor_all_in_four_bet: {
    fn: 'holdemThreeBettorAllInFourBetReference',
    guard: "if (gs.stage !== 'preflop' || decision.action !== 'fold') return decision;",
  },
  maniac_call_down: {
    fn: 'maniacCallDown',
    guard:
      "if (decision.action !== 'fold' || opts.mind === false || gs.allInOrFold === true) return decision;",
  },
  maniac_short_stack_jam: {
    fn: 'maniacShortStackJam',
    guard:
      "if (decision.action !== 'raise' || opts.mind === false || gs.stage !== 'preflop') return decision;",
  },
  holdem_tournament_opponent_jam_rate: {
    fn: 'holdemOpponentJamRateReference',
    guard: "if (decision.action !== 'fold' && decision.action !== 'raise') return decision;",
  },
  plo6_non_nut_raise_becomes_the_call: {
    fn: 'plo6NonNutRaiseRule',
    guard:
      "if (decision.action !== 'raise' && decision.action !== 'bet' && !allInRaises) return decision;",
  },
  holdem_tournament_hu_open_not_raised_small: {
    fn: 'holdemHeadsUpOpenGivesWay',
    guard: "if (decision.action !== 'raise') return decision;",
  },
};
/**
 * RULES INSIDE A STAGE (2026-12-28, hand 63185082). A stage is one name and can hold several rules that fold: the PLO6
 * big-bet cell folded a token call behind the name omaha_big_bet_call_fold, and this census could not
 * see it. Every rule of the stage is named here, and each must run AFTER the token line of its function.
 */
const CELLS_INSIDE: Record<string, { fn: string; cells: readonly string[] }> = {
  omaha_big_bet_call_fold: {
    fn: 'omahaBigBetCallFoldCells',
    cells: [
      'omahaBluffCatcherCell',
      'v81Cell',
      'v84Cell',
      'v86OmahaUnderboatOrDominatedFold',
      'v87Plo6BigBetCell',
    ],
  },
};
/** The rules a stage's function calls: a cell or a fold by its name. */
const cellsOf = (body: string): string[] =>
  [...new Set([...body.matchAll(/\b([A-Za-z]\w*(?:Cell|Fold))\(/g)].map((m) => m[1]!))].sort();
/**
 * RULES THAT HAVE NO FOLD TO GIVE (read 2026-12-28): the function's own text holds no fold, and the line that says when it
 * acts, or what it answers, is quoted.
 */
const NO_FOLD_IN: Record<string, { file: string; fn: string; quote: string }> = {
  call_large_river_boat_wager: {
    file: 'HorseOmahaBigBetCalls.ts',
    fn: 'callLargeRiverBoatWager',
    quote: ": { ...decision, action: 'call', amount: paid };",
  },
  river_bluff_check_raise: {
    file: 'HorseLogic.ts',
    fn: 'riverBluffCheckRaise',
    quote: "decision.action !== 'fold' ||",
  },
  short_all_in_call_floor: {
    file: 'HorseShortAllInCallFloor.ts',
    fn: 'shortAllInCallFloor',
    quote: "if (decision.action !== 'fold') return decision;",
  },
  omaha_river_medium_bet_strong_hand_calls: {
    file: 'HorseLogic.ts',
    fn: 'omahaRiverMediumBetStrongHandCalls',
    quote: "|| decision.action !== 'fold') return decision;",
  },
  paired_board_river_check: {
    file: 'HorsePloPairedBoardFold.ts',
    fn: 'ploPairedBoardRiverMustCheck',
    quote: 'if (Number.isFinite(i.toCall) && (i.toCall as number) > 0.005) return false;',
  },
  class_cap_floor_keeps_the_call: {
    file: 'HorseOmahaClassCapsRespectEquity.ts',
    fn: 'classCapFloorKeepsTheCall',
    quote: "if (decision.action !== 'raise' && decision.action !== 'all_in') return decision;",
  },
  full_pot_near_pot_wager: {
    file: 'HorseRiverNuts.ts',
    fn: 'fullPotNearPotWager',
    quote: "(decision.action !== 'bet' && decision.action !== 'raise') ||",
  },
  omaha_current_nuts_raise: {
    file: 'HorseOmahaCurrentNuts.ts',
    fn: 'omahaCurrentNutsRaise',
    quote: "if (decision.action !== 'call') return decision;",
  },
  river_nuts_raise: {
    file: 'HorseRiverNuts.ts',
    fn: 'riverNutsRaise',
    quote: "if (act !== 'call' && act !== 'fold') return decision;",
  },
  tournament_crumbs_call_floor: {
    file: 'HorseTournamentCrumbsCallFloor.ts',
    fn: 'tournamentCrumbsCallFloor',
    quote: "if (decision.action !== 'fold') return decision;",
  },
  omaha_strong_hand_value: {
    file: 'HorseOmahaStrongHandValue.ts',
    fn: 'omahaStrongHandValueDecision',
    quote: 'if (!raise.raise) return { decision, priced: true, changed: null, raise };',
  },
  omaha_checked_to_bet_is_priced: {
    file: 'HorseLogic.ts',
    fn: 'omahaCheckedToBetIsPricedRule',
    quote: "if (decision.action !== 'check') return same;",
  },
  omaha_strong_hand_slowplay_mix: {
    file: 'HorseLogic.ts',
    fn: 'omahaStrongHandSlowplayMixRule',
    quote:
      "if (decision.action !== 'raise' && decision.action !== 'all_in' && decision.action !== 'bet')",
  },
  vpip_floor_call_down: {
    file: 'HorseLogic.ts',
    fn: 'vpipFloorCallDown',
    quote: "return { ...decision, action: 'call', amount:",
  },
};
/** RULES THAT PRICE THE CALL ITSELF: the comparison that decides, quoted from the function that makes it. */
const PRICED_IN: Record<string, { file: string; fn: string; quote: string }> = {
  'f.bet_raised_one_pair_fold': {
    file: 'HorseHoldemV66RaisedOnePairIsPriced.ts',
    fn: 'v66RaisedOnePairPricedVerdict',
    quote: "decision: evCall > EPS ? 'call' : 'fold',",
  },
  'f.committed_no_pair_fold': {
    file: 'HorseHoldemCommittedPricing.ts',
    fn: 'holdemCommittedNoPairPrice',
    quote: "if (evCall > best) { best = evCall; action = 'call'; }",
  },
  'f.four_flush_priced_fold': {
    file: 'HorseHoldemTournamentAggressionPriced.ts',
    fn: 'priceHoldemTournamentOneCardFlushCall',
    quote: "action: evCall >= 0 ? 'call' : 'fold',",
  },
  'f.mb_priced_fold': {
    file: 'HorseMultiBoardNonFreerollPriced.ts',
    fn: 'priceMultiBoardNonFreerollFacingBet',
    quote: "if (evCall > EPS) { return { action: 'call',",
  },
  'f.mb_priced_raise_fold': { file: 'HorseLogic.ts', fn: '', quote: 'if (priced86.evCall > 0) {' },
  holdem_closing_raise: {
    file: 'HorseHoldemClosingRaisePrice.ts',
    fn: 'closingRaiseVerdict',
    quote: "return value > margin ? 'call' : value < -margin ? 'fold' : 'stands';",
  },
};
const STEPS_OPEN_FROZEN = [
  'all_in_or_fold_priced',
  'all_in_prize',
  'bluff_priced',
  'checked_to_small_value_bet',
  'holdem_all_in_call',
  'holdem_change_aware_facing_bet',
  'holdem_cash_weak_pair_turn_call',
  'holdem_facing_bet_own_evidence',
  'holdem_facing_bet_two_sided',
  'holdem_opening_priced',
  'holdem_priced',
  'holdem_raise_defence',
  'holdem_river_chop_and_raise',
  'holdem_river_raise_with_ties',
  'holdem_short_stack_all_seat',
  'holdem_tournament_postflop_parity',
  'holdem_wager_frequency_priced',
  'hu_postflop_balance',
  'omaha_draw_rules',
  'omaha_multiway_is_priced_in_tournaments',
  'omaha_owner_ruled',
  'omaha_turn_river_raise_needs_nuts',
  'omaha_value_size_is_unreadable',
  'one_pair',
  'phase10_candidate',
  'phase11_candidate',
  'phase12_candidate',
  'phase13_candidate',
  'plo6_facing_bet_is_priced',
  'plo6_facing_bet_is_priced_v2_then_line_priced',
  'prize_priced',
  'tournament_shove_discipline',
  'v58_plo6_river_nuts',
  'v59_plo6_river_unpaired_nuts',
  'vpip_floor_by_limp',
  'vpip_floor_limp',
];

/** The open sets as they were frozen on 2026-12-28. They may only shrink. */
const OPEN_FOLDS_FROZEN: readonly string[] = [
  'f.bet_raised_one_pair_fold',
  'f.committed_no_pair_fold',
  'f.committed_style_fold',
  'f.ev_fold',
  'f.ev_river_fold',
  'f.four_flush_low_card_fold',
  'f.four_flush_priced_fold',
  'f.mb_dominated_fold',
  'f.mb_no_scoop_fold',
  'f.mb_priced_fold',
  'f.mb_priced_raise_fold',
  'f.mb_weak_board_fold',
  'f.sat_locked_fold',
  'f.solver_defence_fold',
];
const OPEN_STAGES_FROZEN: readonly string[] = [
  'call_large_river_boat_wager',
  'holdem_premium_aggression',
  'omaha_big_bet_call_fold',
  'omaha_draw_rules',
  'omaha_late_flattened_call_priced',
  'omaha_made_hand_defense',
  'omaha_outermost_call_discipline',
  'omaha_own_bet_rules',
  'omaha_owner_ruled_final',
  'omaha_reraised_pot_fold',
  'omaha_reraised_pot_rules_then_call_vs_raise',
  'omaha_river_medium_bet_strong_hand_calls',
  'oop_reraise_range_holds',
  'paired_board_river_check',
  'river_bluff_check_raise',
  'short_all_in_call_floor',
];
const OPEN_STEPS_FROZEN = 36;

const sorted = (a: Iterable<string>) => [...a].sort();
const count = (text: string, needle: string) => text.split(needle).length - 1;

function referenceFoldsOf(logic: string, branches: readonly string[]): string[] {
  const literal = [
    ...logic.matchAll(/decidedAt\(\s*'(f\.[a-z0-9_]+)',\s*\{\s*action: 'fold'/g),
  ].map((m) => m[1]);
  // an exit that hands on a fold built earlier is named for what it is
  const named = branches.filter((b) => /^f\./.test(b) && /fold/.test(b));
  return sorted(new Set([...literal, ...named]));
}
function wagerStagesOf(logic: string): string[] {
  return sorted(new Set([...logic.matchAll(/wagerStage\(\s*'([a-z0-9_]+)'/g)].map((m) => m[1])));
}

describe('every rule that can fold a call is in the tiny-bet census', () => {
  it('A: every reference fold facing a wager, every wager stage and every named step is listed, and nothing listed is gone', () => {
    expect(referenceFoldsOf(LOGIC, HORSE_DECISION_BRANCHES)).toEqual(
      sorted(Object.keys(REFERENCE_FOLDS))
    );
    expect(wagerStagesOf(LOGIC)).toEqual(sorted(Object.keys(WAGER_STAGES)));
    expect(sorted(HORSE_DECISION_STEPS)).toEqual(
      sorted([...Object.keys(STEPS_REVIEWED), ...STEPS_OPEN_FROZEN])
    );
  });

  it('A: the census is not vacuous: an unlisted fold exit, stage or step is seen', () => {
    const extra = `${LOGIC}\nreturn decidedAt('f.some_new_fold', { action: 'fold', thinkTime: 0 });\nwagerStage('some_new_stage', d, () => d);`;
    expect(referenceFoldsOf(extra, HORSE_DECISION_BRANCHES)).toContain('f.some_new_fold');
    expect(wagerStagesOf(extra)).toContain('some_new_stage');
    expect(referenceFoldsOf(LOGIC, [...HORSE_DECISION_BRANCHES, 'f.other_fold'])).toContain(
      'f.other_fold'
    );
  });

  it('B: the open sets are frozen: they may shrink, never grow', () => {
    const open = (c: Record<string, [Class, string]>) =>
      Object.entries(c)
        .filter(([, [cls]]) => cls === 'open')
        .map(([name]) => name);
    // by name: a reviewed rule cannot be swapped for a new unreviewed one
    for (const name of open(REFERENCE_FOLDS)) expect(OPEN_FOLDS_FROZEN).toContain(name);
    for (const name of open(WAGER_STAGES)) expect(OPEN_STAGES_FROZEN).toContain(name);
    expect(OPEN_FOLDS_FROZEN.length).toBe(14);
    expect(OPEN_STAGES_FROZEN.length).toBe(16);
    expect(STEPS_OPEN_FROZEN.length).toBeLessThanOrEqual(OPEN_STEPS_FROZEN);
    for (const [, why] of [...Object.values(REFERENCE_FOLDS), ...Object.values(WAGER_STAGES)])
      expect(why.length).toBeGreaterThan(20);
  });

  it('B: a rule classed folds-no-call hands a standing call back before it can return anything else', () => {
    const steps = Object.entries(STEPS_REVIEWED).filter(
      ([name, [cls]]) => cls === 'folds-no-call' && !(name in NO_FOLD_IN)
    );
    expect(sorted(steps.map(([name]) => name))).toEqual(sorted(Object.keys(NO_CALL_FOLDED)));
    const flat = (text: string) =>
      text.replace(/\s+/g, ' ').replace(/\( /g, '(').replace(/ \)/g, ')');
    for (const [step, { fn, guard }] of Object.entries(NO_CALL_FOLDED)) {
      // the step runs that function on the decision it is handed
      const runs = new RegExp(
        `namedStep\\(\\s*'${step}',\\s*[\\w.]+,\\s*\\(stepIn\\) =>\\s*(?:this\\.)?${fn}\\(\\s*stepIn,`
      );
      expect([step, runs.test(LOGIC)]).toEqual([step, true]);
      const plain = LOGIC.indexOf(`\nfunction ${fn}(`);
      const at = plain > 0 ? plain : LOGIC.indexOf(`\n  private static ${fn}(`);
      expect([fn, at > 0]).toEqual([fn, true]);
      const body = flat(LOGIC.slice(at, LOGIC.indexOf(plain > 0 ? '\n}\n' : '\n  }\n', at)));
      const guardAt = body.indexOf(flat(guard));
      expect([fn, guardAt > 0]).toEqual([fn, true]);
      // the guard names the actions it lets through, and a call (or the all-in that calls) is not one of them
      expect(guard).toMatch(/decision\.action !== '/);
      expect(guard).not.toMatch(/decision\.action !== '(call|all_in)'/);
      // nothing before the guard returns an answer other than the one it was handed
      const before = body.slice(body.indexOf('): HorseDecision {'), guardAt);
      expect(before.match(/return (?!decision;)/g)).toBeNull();
    }
  });

  it('B: every rule inside a listed stage is named, and runs after the token line of its function', () => {
    for (const [stage, { fn, cells }] of Object.entries(CELLS_INSIDE)) {
      expect([stage, WAGER_STAGES[stage]?.[0]]).toEqual([stage, 'token-line']);
      const at = LOGIC.indexOf(`\nfunction ${fn}(`);
      expect([fn, at > 0]).toEqual([fn, true]);
      const body = LOGIC.slice(at + 1, LOGIC.indexOf('\n}\n', at));
      const inside = body.slice(body.indexOf('{'));
      expect([stage, cellsOf(inside)]).toEqual([stage, [...cells].sort()]);
      const line = inside.search(
        /if \(\s*isCall &&\s*\(gs\.players \?\? \[\]\)\.filter\(\(p\) => p\.seat !== player\.seat && !p\.is_folded\)\.length === 1 &&\s*tokenCallIsATokenOfPotAndStack\(\s*pairedBoardCallablePrice\([^;]*?\)\s*\)\s*return decision;/
      );
      expect([stage, line > 0]).toEqual([stage, true]);
      for (const cell of cells)
        expect([cell, inside.search(new RegExp(`\\b${cell}\\(`)) > line]).toEqual([cell, true]);
      // not vacuous: a new cell is seen
      expect(cellsOf(`${inside}\nconst x = v99NewCell({});`)).toContain('v99NewCell');
    }
  });

  /** One function's own text, on one line, comments aside. */
  const functionText = (file: string, fn: string): string => {
    const src = readFileSync(resolve(__dirname, file), 'utf8');
    const at = src.search(new RegExp(`\\n(?:export )?function ${fn}\\b`));
    expect([file, fn, at >= 0]).toEqual([file, fn, true]);
    return oneLine(src.slice(at, src.indexOf('\n}\n', at)));
  };
  const oneLine = (text: string): string =>
    text
      .replace(/^\s*\/\/.*$/gm, '')
      .replace(/\s+/g, ' ')
      .replace(/\( /g, '(')
      .replace(/ \)/g, ')');

  it('B: a rule read as having no fold to give holds none, and says when it acts', () => {
    const named = [...Object.entries(WAGER_STAGES), ...Object.entries(STEPS_REVIEWED)]
      .filter(([name, [cls]]) => cls === 'folds-no-call' && !(name in NO_CALL_FOLDED))
      .map(([name]) => name);
    expect(sorted(named)).toEqual(sorted(Object.keys(NO_FOLD_IN)));
    for (const [name, { file, fn, quote }] of Object.entries(NO_FOLD_IN)) {
      const text = functionText(file, fn);
      expect([name, /action: 'fold'|action = 'fold'/.test(text)]).toEqual([name, false]);
      expect([name, text.includes(oneLine(quote))]).toEqual([name, true]);
      expect([name, LOGIC.includes(`${fn}(`)]).toEqual([name, true]);
    }
  });

  it('B: a rule read as pricing the call makes that comparison', () => {
    const named = [
      ...Object.entries(REFERENCE_FOLDS),
      ...Object.entries(WAGER_STAGES),
      ...Object.entries(STEPS_REVIEWED),
    ]
      .filter(([, [cls]]) => cls === 'prices-the-call')
      .map(([name]) => name);
    expect(sorted(named)).toEqual(sorted(Object.keys(PRICED_IN)));
    for (const [name, { file, fn, quote }] of Object.entries(PRICED_IN)) {
      const text = fn ? functionText(file, fn) : oneLine(LOGIC);
      expect([name, text.includes(oneLine(quote))]).toEqual([name, true]);
    }
  });

  it('B: the closing raise cannot fold at a token price: its weakest hands win far more than that', () => {
    // the weakest hands of a sweep over every distinct flop and turn (2026-12-28); a refit of its range is measured here
    const card = (t: string) => ({
      rank: t[0],
      suit: { h: 'hearts', d: 'diamonds', c: 'clubs', s: 'spades' }[t[1]!],
    });
    const cards = (t: string) => t.match(/../g)!.map(card) as never;
    for (const [hole, board] of [
      ['6dKd', '3h4h6h'],
      ['6dKd', '3h5h6h'],
      ['3h3s', '2d9h9d'],
      ['2d3d', '2hQdQcQs'],
      ['2c3s', '2h7d7c7s'],
    ] as const) {
      const share = closingRaiseShare(cards(hole), cards(board))!;
      expect([board, share.percentile >= 0.85]).toEqual([board, true]);
      expect([board, share.win + share.se > 0.3]).toEqual([board, true]);
      for (const price of [0.02, 0.05, 0.1, 0.149])
        expect(closingRaiseVerdict(share, 100, (price * 100) / (1 - price), 0.1)).toBe('call');
    }
  });

  it('B: the reference folds with an own line can only fold at a price of 0.15 or more', () => {
    const foldOf = (code: string) => {
      const at = LOGIC.indexOf(`return decidedAt('${code}'`);
      expect([code, at > 0]).toEqual([code, true]);
      const open = LOGIC.lastIndexOf('\n      if (', at);
      const deeper = LOGIC.lastIndexOf('\n          if (\n', at);
      return LOGIC.slice(Math.max(open, deeper), at);
    };
    expect(foldOf('f.plan_fold_to_raise')).toContain('potOdds >= 0.15 &&');
    // a wager of f of the pot before it is a call priced f / (1 + 2f)
    expect(LOGIC).toContain(
      'const potFracAfterPlan87 = toCall > 0 ? toCall / Math.max(1e-9, pot - toCall) : 0;'
    );
    for (const [code, f] of [
      ['f.block_bet_raised_fold', 0.3],
      ['f.deep_one_pair_river_fold', 0.65],
    ] as const) {
      expect(foldOf(code)).toContain(`potFracAfterPlan87 >= ${f}`);
      expect(f / (1 + 2 * f)).toBeGreaterThan(0.15);
    }
  });

  it('B: the multi-board folds with an own line ask a bet that costs far more than a token', () => {
    for (const [code, condition, f] of [
      ['f.mb_dominated_fold', 'if (potFrac36 >= 0.6 && minBoardEq86 < 0.18', 0.6],
      [
        'f.mb_weak_board_fold',
        "if (multiBoard36 && (street === 'turn' || isRiver) && potFrac87 >= 0.6) {",
        0.6,
      ],
      ['f.mb_no_scoop_fold', 'potFrac >= 0.75 &&\n      eq15 < potOdds + 0.08', 0.75],
    ] as const) {
      const at = LOGIC.indexOf(`return decidedAt('${code}'`);
      const asked = LOGIC.lastIndexOf(condition, at);
      expect([code, at > 0, asked > 0]).toEqual([code, true, true]);
      // the condition belongs to this exit: no other exit stands between them
      expect([code, LOGIC.slice(asked, at).includes('decidedAt(')]).toEqual([code, false]);
      expect(f / (1 + 2 * f)).toBeGreaterThan(0.15);
    }
  });

  it('B: a rule classed token-line really reads the line, and the own-line rule really has one', () => {
    // the committed bar: the three scopes, then the curve
    const bar = LOGIC.slice(
      LOGIC.indexOf('const requiredAtFullPremium ='),
      LOGIC.indexOf("return decidedAt('f.committed_fold'")
    );
    expect(bar.length).toBeGreaterThan(1000);
    for (const scope of [
      'tokenCallPriceApplies(',
      'tokenCallPriceAppliesInTournament(',
      'tokenCallPriceAppliesInHoldem(',
      'tokenCallRequiredEquity(',
    ])
      expect([scope, count(bar, scope) >= 1]).toEqual([scope, true]);
    // both stack-carrying scopes are handed the price, the call and the stack
    for (const scope of [
      'tokenCallPriceAppliesInTournament({',
      'tokenCallPriceAppliesInHoldem({',
    ]) {
      const at = bar.indexOf(scope);
      const args = bar.slice(at, bar.indexOf('})', at));
      for (const field of ['potOdds', 'toCall', 'stack']) expect(args).toContain(field);
    }
    // the plain price bar
    const price = LOGIC.slice(
      LOGIC.indexOf('const priceBar ='),
      LOGIC.indexOf("return decidedAt('f.price_fold'")
    );
    expect(price).toContain('tokenCallPriceAppliesInHoldem({');
    expect(price).toContain('tokenCallRequiredEquity(potOdds, priceBar + priceShades)');
    // the facing-bet value rule
    const ev = LOGIC.slice(
      LOGIC.indexOf('function omahaFacingBetEvRule('),
      LOGIC.indexOf("noteFire('omaha_facing_bet_ev_changed')")
    );
    expect(ev.length).toBeGreaterThan(1000);
    expect(ev).toContain('tokenCallPriceAppliesInTournament(barCallScope)');
    expect(ev).toContain('tokenCallBarCallStandsInOmahaCash(barCallScope)');
    const scope = ev.slice(ev.indexOf('const barCallScope = {'));
    for (const field of ['potOdds: verdict.price', 'toCall,', 'stack,'])
      expect(scope.slice(0, scope.indexOf('};'))).toContain(field);
    // the paired-board rule: its own 15% line on a bet within the stack, the one token line on an all-in call
    expect(PAIRED).toContain('tokenCallIsATokenOfPotAndStack(callable.price, toCall, stack)');
    expect(PAIRED).toContain('const TOKEN_CALL_REQUIRED_EQUITY = 0.15;');
    expect(PAIRED).toContain('if (requiredEquity < TOKEN_CALL_REQUIRED_EQUITY) return false;');
  });

  it('C: one definition of the token line', () => {
    for (const fn of [
      'tokenCallPriceAppliesInTournament',
      'tokenCallPriceAppliesInHoldem',
      'tokenCallBarCallStandsInOmahaCash',
    ]) {
      const at = TOKEN.indexOf(`export function ${fn}(`);
      expect(at).toBeGreaterThan(0);
      const body = TOKEN.slice(at, TOKEN.indexOf('\n}\n', at));
      expect([fn, body.includes('return tokenCallIsATokenOfPotAndStack(')]).toEqual([fn, true]);
    }
    // the only comparison of a call with a share of the stack at the token line is inside that one function
    expect(count(TOKEN, 'stack * TOKEN_CALL_PRICE')).toBe(1);
    expect(count(LOGIC, 'stack * TOKEN_CALL_PRICE')).toBe(0);
  });

  it('D: fold to call only: the wagers of the committed branch read the full bar, the calls the shrunk one', () => {
    expect(LOGIC).toContain(
      'const required = tokenPricedHoldem ? requiredAtFullPremium : requiredForCall;'
    );
    // the two wagers read `required` (the full bar in Hold'em)
    expect(count(LOGIC, 'if (eq15 >= required) {')).toBe(1);
    expect(
      count(LOGIC, 'if (eq15 >= Math.max(required, 0.42 + mw + dominationPenalty * 0.5)) {')
    ).toBe(1);
    // the two calls, and nothing else, read the shrunk bar
    expect(count(LOGIC, 'if (eq15 >= requiredForCall || solverCall32)')).toBe(2);
    expect(count(LOGIC, 'eq15 >= requiredForCall')).toBe(2);
    expect(count(LOGIC, 'Math.max(requiredForCall')).toBe(0);
  });

  it('E: the call sites of the curve and of its scopes are counted', () => {
    expect(count(LOGIC, 'tokenCallRequiredEquity(')).toBe(3);
    expect(count(LOGIC, 'tokenCallPriceApplies(')).toBe(1);
    expect(count(LOGIC, 'tokenCallPriceAppliesInTournament(')).toBe(2);
    expect(count(LOGIC, 'tokenCallPriceAppliesInHoldem(')).toBe(2);
    expect(count(LOGIC, 'tokenCallBarCallStandsInOmahaCash(')).toBe(1);
    expect(count(LOGIC, 'tokenCallFoldKeepsUnderABigBlind(')).toBe(1);
    expect(count(LOGIC, 'tokenCallNoLadderIsAtStake(')).toBe(1);
  });
});
