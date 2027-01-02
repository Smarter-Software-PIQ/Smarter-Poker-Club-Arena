/**
 * Wave-5 W5B 2-Card No-Limit Hold'em Cash Postflop Discipline (`HorseHoldemPostflopDiscipline.ts`).
 *
 * Strictly scoped to single-board, high-only 2-card NLH cash (`holeCards.length === 2`, `!isTournament`,
 * `!isHiLo`, `!isOmaha`, `!isShortDeck`, `!isFixedLimit`, `!bombPot`, `!allInOrFold`), gated on live
 * `isW4cOptionActive(opts)` (`omahaOpponentLifetimeHud === true`):
 *
 *  1. Bare 1-Pair & Board-Paired 1-Pair Raise-War & Deep Postflop Jam Discipline:
 *     - (1A) Facing a bet `> 33%` pot (`potFrac > 0.33`) on turn or river (or on flop when an opponent
 *       3-bet/4-bet preflop or raised on the flop), bare 1-pair or 1-pair + board pair
 *       (`cat <= 2 || (cat === 3 && pairedBoard)`) never raises for value; downgrades to `call` when
 *       range-contracted equity clears `potOdds + margin`, or `fold` when raise-war/price fails.
 *     - (1B) When Hero's own postflop bet is raised (or Hero faces a postflop check-raise / raise-jam of
 *       `>= 25 bb` incremental call OR `raiseToBetRatio >= 2.8x` with `potOdds >= 0.24`), bare 1-pair or
 *       board-paired 1-pair (`cat <= 2 || (cat === 3 && pairedBoard)`) without a strong redraw (`outs < 7`)
 *       reads `holdem.cash.checkRaiseRate` and `holdem.cash.bigBetShare` via `decisionOpponentKnowledge`
 *       and folds unless the raiser is a verified hyper-aggressive bluff-raiser (`checkRaiseRate >= 1.8x`
 *       prior with `tier !== 'prior'`).
 *  2. Bare Ace-High / Unpaired Air, Double-Paired Board-Chop & Weak-Pair Turn Call Guards:
 *     - (2a) Facing `potFrac >= 0.33` (`potOdds >= 0.18`), unpaired high-card (`cat === 1`) with `< 6`
 *       clean draw outs folds (allowing at most a HU IP single-raised flop float vs `< 45%` c-bet with
 *       `A-high` + nut backdoor flush + `>= 4`-out gutshot against a verified high-frequency c-bettor),
 *       and prevents `maniac_call_down` from buying back bare `cat === 1` hands facing `>= 50%` pot
 *       turn/river barrels.
 *     - (2b) On double-paired turn/river boards (`2-2-T-T`), playing only the board's two pairs with a
 *       non-Ace kicker (`Queen-high` or worse, `< 6` draw outs) facing `potOdds > 0.08` discounts
 *       board-chop counterfeit illusion and folds.
 *     - (2c) On the turn facing `potFrac >= 0.40`, underpair / third-or-worse weak pair (`cat === 2`
 *       below middle board card, `< 5` redraw outs) against a non-maniac (`aggressorWidth <= 1.15`)
 *       applies a `-0.08` range-contraction adjustment so dominated weak-pair turn calls fold.
 *  3. Single-Bet Postflop Over-Fold Relief:
 *     - Facing a single unraised `<= 1.00x` pot postflop wager when `decision.action === 'fold'` against
 *       a non-ultra-nit (`aggressorWidth >= 0.90`, not on a beaten 4-flush/4-straight board), rescues
 *       genuine Top Pair good kicker+ (`topPair` with `kicker >= J`, overpair, or genuine two-pair+) and
 *       flop/turn clean `>= 8`-out draws to `call` when equity clears `potOdds + (isDelayedProbe ? 0.015 : 0.03)`.
 *  4. Turn/River Genuine `Two-Pair+` Value Extraction:
 *     - (4a) Checked-to (`!facingBet`, `decision.action === 'check'`) on the river (IP or OOP) or IP on
 *       the turn with genuine `Two-Pair+` (never 1-pair + board pair) without 4-straight/4-flush hazard
 *       (`equity >= 0.74`) converts passive check into a deterministic `62%-82%` pot value bet, upsized
 *       to `80%-92%` pot when `holdem.cash.foldToBigBet <= 0.38` (`tier !== 'prior'`).
 *     - (4b) Facing a single `<= 0.66` pot river bet (`decision.action === 'call'`) with undominated
 *       `Straight+ / Full House+` (`cat >= 5`, `equity >= 0.85`), upgrades flat-call to a deterministic
 *       `2.6x-3.0x` (`~75%` pot) value raise.
 *
 * Pure, deterministic, identity-blind, reads opponent statistics strictly via `decisionOpponentKnowledge`,
 * zero `fastRandom()`, zero `Math.random()`, zero `Date.now()`.
 */
import type { Card, HorseDecision, SeatPlayer } from '../types.js';
import { hasHoldemCurrentNuts } from './HorseCrossGameNutSizeParity.js';
import { holdemPreflopScore, nlhNutStatus, scoreHoldem, type VariantInfo } from './HorseEval.js';
import {
  holdemDecisionTimestampOf,
  holdemSharedAggressorExpansionOf,
  isCompletedFlushOrFourStraightBoard,
} from './HorseHoldemSharedAggressorWidth.js';
import type { HorseDecideOpts, HorseGameStateV2 } from './HorseLogic.js';
import { peopleAverageOf } from './HorseOpponentPeopleAverages.js';
import { actsAfterOnLaterStreets } from './HorseSeatRoles.js';
import {
  SMALL_PROBE_NLH_DEFAULT_FOLD_PRIOR,
  SMALL_PROBE_SUPER_FOLDER_FOLD_RATE,
  isFourFlushOrFourStraightBoard,
  isW4cOptionActive,
} from './HorseSmallProbeValueRaise.js';
import { TOKEN_CALL_PRICE } from './HorseTokenCallPrice.js';
import { countPhysicalPostflopDrawOuts } from './HorseTwoStreetPlanAndDrawOdds.js';
import { RANKS, SUITS } from './PokerEngine.js';
import { OPPONENT_KNOWLEDGE_PEOPLE_PRIORS } from './opponentKnowledge/OpponentKnowledge.js';
import { decisionOpponentKnowledge } from './opponentKnowledge/decisionOpponentKnowledge.js';

/** Minimum pot-fraction bet (`> 0.33`) above which bare 1-pair / board-paired 1-pair must not raise for value. */
export const NLH_ONEPAIR_NO_RAISE_MIN_POT_FRAC = 0.33;
/** Incremental big-blind call floor (`>= 25 bb`) classifying a large postflop check-raise or raise-jam. */
export const NLH_RAISE_WAR_MIN_CALL_BB = 25;
/** Minimum raise-to-bet ratio (`>= 2.2x`) required alongside `incCallBb >= 25` so min-clicks never trigger raise-war folds (`#63933564`). */
export const NLH_RAISE_WAR_CALL_BB_MIN_RATIO = 2.2;
/** Minimum pot-odds floor (`>= 0.22`) required alongside `incCallBb >= 25` so cheap big-pot min-raises keep high-equity calls (`#63933564`). */
export const NLH_RAISE_WAR_CALL_BB_MIN_POT_ODDS = 0.22;
/** Minimum raise-to-bet ratio (`>= 2.8x`) classifying a large postflop raise when `potOdds >= 0.24`. */
export const NLH_RAISE_WAR_MIN_RATIO = 2.8;
/** Minimum pot-odds floor (`>= 0.24`) paired with `NLH_RAISE_WAR_MIN_RATIO` for non-25bb raise-wars. */
export const NLH_RAISE_WAR_MIN_POT_ODDS = 0.24;
/** Minimum clean straight/flush draw outs (`>= 7`) required for bare 1-pair to continue against a big raise-war. */
export const NLH_RAISE_WAR_REDRAW_OUTS_MIN = 7;
/** Flop `Overpair / TopPairGoodKicker+` minimum range equity (`>= 0.64`) keeping `call` in flop raise-wars (`#63946708`). */
export const NLH_FLOP_RAISE_WAR_KEEP_MIN_EQ = 0.64;
/** Flop `Overpair / TopPairGoodKicker+` margin above `potOdds` (`+0.26`) keeping `call` in flop raise-wars (`#63946708`). */
export const NLH_FLOP_RAISE_WAR_KEEP_MARGIN = 0.26;
/** High-equity preservation cushion (`+0.30` above `potOdds`) preventing `call -> fold` overrides in `1b` / `2b`. */
export const NLH_HIGH_EQ_NO_FOLD_MARGIN = 0.3;
/** Multiway (`3+`-way) turn raise incremental call floor (`>= 45 bb`) contracting non-top-pair weak pairs (`#63731763`). */
export const NLH_MW_TURN_RAISE_MIN_CALL_BB = 45;
/** Prior-ratio multiplier (`>= 1.8x`) on `holdem.cash.checkRaiseRate` qualifying a verified bluff check-raiser. */
export const NLH_HYPER_AGGRO_XR_PRIOR_MULT = 1.8;
/** Open-jam / donk-jam bully minimum `bigBetShare` (`>= 0.45`, non-`prior`, `#63932636` / `#63933026`). */
export const NLH_OPEN_JAM_BULLY_MIN_BIG_BET = 0.45;
/** Open-jam / donk-jam bully minimum `vpip` (`>= 0.48`, non-`prior`, `#63932636` / `#63933026`). */
export const NLH_OPEN_JAM_BULLY_MIN_VPIP = 0.48;
/** Open-jam / donk-jam bully minimum `betWhenCheckedTo` (`>= 0.45`, non-`prior`, `#63932636` / `#63933026`). */
export const NLH_OPEN_JAM_BULLY_MIN_BET_CHECKED_TO = 0.45;

/** Minimum pot-fraction bet (`>= 0.33`) triggering bare unpaired high-card (`cat === 1`) call protection. */
export const NLH_BARE_HIGH_CARD_MIN_POT_FRAC = 0.33;
/** Minimum non-tiny pot-odds floor (`>= 0.18`, strictly above 0.15 token line) for bare high-card folds. */
export const NLH_BARE_HIGH_CARD_MIN_POT_ODDS = 0.18;
/** Minimum clean draw outs (`>= 6`) exempting an unpaired hand from bare high-card folding. */
export const NLH_BARE_HIGH_CARD_MIN_CLEAN_OUTS = 6;
/** Maximum HU IP flop c-bet pot fraction (`< 0.45`) eligible for `A-high` + nut-BDFD + gutshot float. */
export const NLH_HU_IP_FLOAT_MAX_POT_FRAC = 0.45;
/** Minimum prior multiplier (`>= 1.25x`) on `betWhenCheckedTo` qualifying a verified high-frequency c-bettor. */
export const NLH_HIGH_FREQ_CBET_PRIOR_MULT = 1.25;
/** Turn/river pot-fraction threshold (`>= 0.50`) at or above which `maniac_call_down` never buys back bare `cat === 1`. */
export const NLH_MANIAC_BARREL_BLOCK_POT_FRAC = 0.5;
/** Minimum pot-odds threshold (`> 0.08`) above which double-paired board-only `Queen-high` or worse folds. */
export const NLH_DOUBLE_PAIRED_BOARD_CHOP_MIN_POT_ODDS = 0.08;
/** Discounted equity ceiling (`0.06`) for playing a double-paired board with `Queen-high` or worse against a wager. */
export const NLH_DOUBLE_PAIRED_BOARD_CHOP_MAX_EQ = 0.06;

/** Minimum turn barrel/probe pot fraction (`>= 0.40` IP HU) triggering weak-pair range-contraction discipline. */
export const NLH_TURN_WEAK_PAIR_MIN_POT_FRAC = 0.4;
/** Lowered OOP / multiway turn barrel/probe pot fraction (`>= 0.32`) triggering weak-pair range-contraction (`#64161478`). */
export const NLH_TURN_OOP_MW_WEAK_PAIR_MIN_POT_FRAC = 0.32;
/** Maximum redraw outs (`< 5`, straight/flush + set outs) for weak-pair turn contraction. */
export const NLH_TURN_WEAK_PAIR_MAX_REDRAW_OUTS = 5;
/** Maximum `aggressorWidth` (`<= 1.15`) at or below which turn weak-pair range contraction applies. */
export const NLH_TURN_WEAK_PAIR_MAX_AGGR_WIDTH = 1.15;
/** Range-contraction equity deduction (`0.08`) applied to weak-pair turn bluff-catchers facing `>= 40%` barrels. */
export const NLH_TURN_WEAK_PAIR_CONTRACTION = 0.08;

/** Maximum single-bet pot fraction (`<= 1.00`) eligible for Top-Pair+ and `8+`-out draw over-fold relief. */
export const NLH_SINGLE_BET_RELIEF_MAX_POT_FRAC = 1.0;
/** Minimum `aggressorWidth` (`>= 0.90`) excluding verified ultra-nits from single-bet over-fold relief. */
export const NLH_SINGLE_BET_RELIEF_MIN_AGGR_WIDTH = 0.9;
/** Minimum clean draw outs (`>= 8`) qualifying a flop/turn draw for single-bet over-fold relief. */
export const NLH_SINGLE_BET_RELIEF_MIN_DRAW_OUTS = 8;
/** Equity margin (`0.015`) above `potOdds` required to rescue a fold facing a delayed probe. */
export const NLH_DELAYED_PROBE_RELIEF_MARGIN = 0.015;
/** Equity margin (`0.03`) above `potOdds` required to rescue a fold facing an ordinary single bet. */
export const NLH_STANDARD_SINGLE_BET_RELIEF_MARGIN = 0.03;

/** Minimum deterministic equity (`>= 0.74`) required to convert a river `Two-Pair+` check into a value bet. */
export const NLH_TWO_PAIR_PLUS_VALUE_MIN_EQ = 0.74;
/** Lowered deterministic equity (`>= 0.68`) required to convert a Turn-IP `Two-Pair+` check/small-bet into value (`#64022052`). */
export const NLH_TURN_IP_TWO_PAIR_PLUS_VALUE_MIN_EQ = 0.68;
/** Turn-IP `< 0.35` pot small-bet threshold upsized with genuine `Two-Pair+` (`#64022052`). */
export const NLH_TURN_IP_TWO_PAIR_SMALL_BET_MAX_FRAC = 0.35;
/** Turn-IP `Two-Pair+` small-bet upsize lower bound (`0.58` pot). */
export const NLH_TURN_IP_TWO_PAIR_UPSIZE_MIN_FRAC = 0.58;
/** Turn-IP `Two-Pair+` small-bet upsize upper bound (`0.70` pot). */
export const NLH_TURN_IP_TWO_PAIR_UPSIZE_MAX_FRAC = 0.7;
/** Turn-IP `Overpair / TPTK / TPGK` value-rescue equity floor (`>= 0.70`) when `o.gto_mix_check` checks back. */
export const NLH_TURN_IP_TOP_PAIR_VALUE_MIN_EQ = 0.7;
/** Turn-IP `Overpair / TPTK / TPGK` value-rescue lower sizing bound (`0.52` pot). */
export const NLH_TURN_IP_TOP_PAIR_VALUE_MIN_FRAC = 0.52;
/** Turn-IP `Overpair / TPTK / TPGK` value-rescue upper sizing bound (`0.64` pot). */
export const NLH_TURN_IP_TOP_PAIR_VALUE_MAX_FRAC = 0.64;
/** Standard lower bound (`0.62` pot) for deterministic `Two-Pair+` turn/river value bets. */
export const NLH_VALUE_BET_STD_MIN_FRAC = 0.62;
/** Standard upper bound (`0.82` pot) for deterministic `Two-Pair+` turn/river value bets. */
export const NLH_VALUE_BET_STD_MAX_FRAC = 0.82;
/** Sticky-caller lower bound (`0.80` pot) when `holdem.cash.foldToBigBet <= 0.38`. */
export const NLH_VALUE_BET_STICKY_MIN_FRAC = 0.8;
/** Sticky-caller upper bound (`0.92` pot) when `holdem.cash.foldToBigBet <= 0.38`. */
export const NLH_VALUE_BET_STICKY_MAX_FRAC = 0.92;
/** Verified sticky-caller `foldToBigBet` threshold (`<= 0.38`) triggering upsized `80%-92%` value bets. */
export const NLH_STICKY_CALLER_MAX_FOLD_TO_BIG_BET = 0.38;

/** Maximum single river lead pot fraction (`<= 0.66`) eligible for `Straight+ / Full House+` value raising. */
export const NLH_RIVER_VALUE_RAISE_MAX_POT_FRAC = 0.66;
/** Minimum deterministic equity (`>= 0.85`) required to upgrade a river flat-call to a value raise. */
export const NLH_RIVER_VALUE_RAISE_MIN_EQ = 0.85;
/** Lower multiplier bound (`2.6x` opponent bet) for river `Straight+ / Full House+` value raises. */
export const NLH_RIVER_VALUE_RAISE_MIN_MULT = 2.6;
/** Upper multiplier bound (`3.0x` opponent bet) for river `Straight+ / Full House+` value raises. */
export const NLH_RIVER_VALUE_RAISE_MAX_MULT = 3.0;
/** Fallback Hold'em cash `betWhenCheckedTo` baseline bound when `peopleAverageOf` returns null. */
export const NLH_DEFAULT_BET_CHECKED_TO_PRIOR = 0.3;

/** Minimum river single-bet pot fraction (`>= 0.65`) for value-heavy low-`bigBetShare` nit contraction. */
export const NLH_RIVER_BIG_BET_MIN_POT_FRAC = 0.65;
/** Non-token pot-odds floor (`> 0.18`) for polarized big-bet, overbet, and medium check-raise pricing. */
export const NLH_POLARIZED_CALL_MIN_POT_ODDS = 0.18;
/** Low-`bigBetShare` threshold (`<= 0.72 * prior`) identifying a value-heavy river big-bettor. */
export const NLH_LOW_BIG_BET_SHARE_RATIO = 0.72;
/** Extreme low-`bigBetShare` threshold (`<= 0.55 * prior`) applying deep `-0.14` river contraction. */
export const NLH_VERY_LOW_BIG_BET_SHARE_RATIO = 0.55;
/** Range contraction (`0.10`) applied against a `<= 0.72 * prior` value-heavy river big-bettor. */
export const NLH_LOW_BIG_BET_CONTRACTION = 0.1;
/** Range contraction (`0.14`) applied against a `<= 0.55 * prior` value-heavy river big-bettor. */
export const NLH_VERY_LOW_BIG_BET_CONTRACTION = 0.14;
/** Lower hand-depth bound (`>= 80 bb`) for 3-barrel bare 1-pair river pot-control below V87's 150bb gate. */
export const NLH_THREE_BARREL_MIN_EFF_BB = 80;
/** Upper hand-depth bound (`< 150 bb`) complementing `v87DeepCashOnePairPotControl` (`effBB >= 150`). */
export const NLH_THREE_BARREL_MAX_EFF_BB = 150;
/** Minimum river 3-barrel pot fraction (`>= 0.68`) triggering `80-149bb` bare 1-pair contraction. */
export const NLH_THREE_BARREL_MIN_POT_FRAC = 0.68;
/** Maximum `aggressorWidth` (`<= 1.12`) qualifying a non-maniac 3-barrel aggressor. */
export const NLH_THREE_BARREL_MAX_AGGR_WIDTH = 1.12;
/** High-`bigBetShare` polar-bluffer ratio (`>= 1.40 * prior`) exempting river 3-barrel bluff-catchers. */
export const NLH_HIGH_BIG_BET_POLAR_RATIO = 1.4;
/** Base 3-barrel contraction (`0.09`) on vulnerable bare 1-pair below top-pair King-kicker. */
export const NLH_THREE_BARREL_BASE_CONTRACTION = 0.09;
/** Completed 3-flush / 4-straight river 3-barrel contraction (`0.12`) on vulnerable bare 1-pair. */
export const NLH_THREE_BARREL_COMPLETED_DRAW_CONTRACTION = 0.12;
/** Required equity cushion (`+0.03` above `potOdds`) after contraction to retain a polarized call. */
export const NLH_POLARIZED_CALL_MARGIN = 0.03;

/** Minimum turn/river overbet pot fraction (`>= 1.15`, `1.15x-3.0x+` pot) triggering overbet contraction. */
export const NLH_OVERBET_MIN_POT_FRAC = 1.15;
/** Minimum redraw outs (`>= 7`) exempting a turn 1-pair + strong-draw combo from overbet folding. */
export const NLH_OVERBET_REDRAW_OUTS_MIN = 7;
/** Maximum `aggressorWidth` (`<= 1.20`) at or below which turn/river overbet contraction applies. */
export const NLH_OVERBET_MAX_AGGR_WIDTH = 1.2;
/** High-`bigBetShare` ratio (`>= 1.50 * prior`) exempting verified polar overbet bluffers. */
export const NLH_OVERBET_HIGH_BIG_BET_RATIO = 1.5;
/** Base overbet contraction (`0.05`) at `potFrac === 1.15`. */
export const NLH_OVERBET_BASE_PENALTY = 0.05;
/** Linear overbet contraction slope (`0.07` per pot unit above `1.15`). */
export const NLH_OVERBET_SLOPE = 0.07;
/** Maximum overbet contraction cap (`0.15`). */
export const NLH_OVERBET_MAX_PENALTY = 0.15;

/** Maximum verified check-raise rate (`<= 0.055`) identifying a tight flop/turn check-raiser. */
export const NLH_TIGHT_XR_MAX_RATE = 0.055;
/** Maximum prior ratio (`<= 0.68 * xrPrior`) identifying a tight flop/turn check-raiser. */
export const NLH_TIGHT_XR_MAX_PRIOR_RATIO = 0.68;
/** Maximum redraw outs (`< 6`) for weak/medium 1-pair folding to a verified tight check-raiser. */
export const NLH_TIGHT_XR_REDRAW_OUTS_MAX = 6;
/** Range contraction (`0.12`) applied against a verified tight flop/turn check-raiser. */
export const NLH_TIGHT_XR_CONTRACTION = 0.12;
/** Minimum verified check-raise rate (`>= 0.18`) identifying a hyper-bluff flop/turn check-raiser. */
export const NLH_HYPER_BLUFF_XR_MIN_RATE = 0.18;
/** Minimum prior ratio (`>= 2.0 * xrPrior`) identifying a hyper-bluff flop/turn check-raiser. */
export const NLH_HYPER_BLUFF_XR_MIN_PRIOR_RATIO = 2.0;
/** Maximum pot fraction (`<= 0.85`) eligible for `fold -> call` medium check-raise rescue. */
export const NLH_HYPER_BLUFF_XR_MAX_POT_FRAC = 0.85;
/** Required equity cushion (`+0.02` above `potOdds`) to rescue `Top Pair (T+)` / `Overpair` vs hyper-XR. */
export const NLH_HYPER_BLUFF_XR_RELIEF_MARGIN = 0.02;

/** Minimum deterministic equity (`>= 0.65`) for HU IP river thin-value bets vs sticky calling stations. */
export const NLH_HU_IP_THIN_VALUE_MIN_EQ = 0.65;
/** Verified sticky-station `foldToBet` ceiling (`<= 0.38`) for HU IP river thin-value extraction. */
export const NLH_HU_IP_STATION_MAX_FOLD_TO_BET = 0.38;
/** Verified sticky-station `vpip` floor (`>= 0.38`) for HU IP river thin-value extraction. */
export const NLH_HU_IP_STATION_MIN_VPIP = 0.38;
/** Lower pot-fraction bound (`0.48`) for HU IP river thin-value bets vs verified sticky stations. */
export const NLH_HU_IP_THIN_VALUE_MIN_FRAC = 0.48;
/** Upper pot-fraction bound (`0.58`) for HU IP river thin-value bets vs verified sticky stations. */
export const NLH_HU_IP_THIN_VALUE_MAX_FRAC = 0.58;

/** Minimum bet-to-pot fraction (`>= 0.33`) suppressed on multiway (`3+`-way) weak-pair c-bets. */
export const NLH_MW_WEAK_PAIR_CBET_MIN_FRAC = 0.33;
/** Maximum redraw outs (`< 6`) for multiway weak-pair opening c-bet pot-control. */
export const NLH_MW_WEAK_PAIR_MAX_REDRAW_OUTS = 6;
/** Multiway range-equity ceiling (`< 0.50`) for second-or-worse weak-pair c-bet checking. */
export const NLH_MW_WEAK_PAIR_MAX_EQ = 0.5;
/** Verified sticky `foldToBet` threshold (`<= 0.40`) triggering 3-way weak-pair c-bet pot-control. */
export const NLH_MW_STICKY_MAX_FOLD_TO_BET = 0.4;
/** Maximum opening pot fraction (`> 0.70`) above which bare 1-pair / board-paired 1-pair (`cat <= 3`) pot-controls (`#63933996`, `#63336543`). */
export const NLH_ONEPAIR_OPEN_CAP_TRIGGER_FRAC = 0.7;
/** River non-top-pair opening bet check-down trigger (`> 0.24`, stopping 25-33% block bets & 52-68% self-value-cuts `#63992809`, `#64141790`, `#64109225`). */
export const NLH_RIVER_NON_TOP_PAIR_OPEN_TRIGGER_FRAC = 0.24;
/** OOP wet/overcard turn non-top-pair (`2nd/3rd pair`) pot-control trigger (`>= 0.45`, `#64141790`). */
export const NLH_TURN_OOP_WET_NON_TOP_PAIR_TRIGGER_FRAC = 0.45;
/** Top-card-paired board IP `Top-Pair-Equivalent` oversize cap trigger (`> 0.65`, `#63996185`, `#64056200`, `#64092617`, `#64124288`). */
export const NLH_TOP_PAIRED_IP_OPEN_CAP_TRIGGER_FRAC = 0.65;
/** Top-card-paired board IP `Top-Pair-Equivalent` capped value bet lower bound (`0.45` pot). */
export const NLH_TOP_PAIRED_IP_OPEN_CAP_MIN_FRAC = 0.45;
/** Top-card-paired board IP `Top-Pair-Equivalent` capped value bet upper bound (`0.52` pot). */
export const NLH_TOP_PAIRED_IP_OPEN_CAP_MAX_FRAC = 0.52;
/** Completed 3-flush river `Two-Pair / Set` (`cat === 3 || cat === 4`, no flush) opening bet cap lower bound (`0.42` pot, `#64007039`). */
export const NLH_THREE_FLUSH_RIVER_SET_CAP_MIN_FRAC = 0.42;
/** Completed 3-flush river `Two-Pair / Set` (`cat === 3 || cat === 4`, no flush) opening bet cap upper bound (`0.52` pot, `#64007039`). */
export const NLH_THREE_FLUSH_RIVER_SET_CAP_MAX_FRAC = 0.52;
/** River 3-barrel pot-fraction floor (`>= 0.45`) for `hasFourCardBoardBeatHazard` (4-straight / 4-flush) contraction (`#64005115`). */
export const NLH_FOUR_CARD_HAZARD_THREE_BARREL_MIN_FRAC = 0.45;
/** OOP PFR `Low/Mid-Wet` flop deterministic trap-check threshold (`0.30` of `Overpair / TPTK / Pocket Set`). */
export const NLH_OOP_WET_FLOP_TRAP_CHECK_FRAC = 0.3;
/** Post-bet river SPR floor (`< 0.32`) triggering Turn `all_in` or exact 2-street geometric sizing (`#64023319`). */
export const NLH_TURN_POST_BET_MIN_RIVER_SPR = 0.32;
/** HU paired-board / river 1-pair opening bet size cap (`0.50` pot). */
export const NLH_ONEPAIR_OPEN_HU_CAP_FRAC = 0.5;
/** Multiway / 3-flush 1-pair opening bet size cap (`0.38` pot). */
export const NLH_ONEPAIR_OPEN_MW_FLUSH_CAP_FRAC = 0.38;
/** Maximum delayed river probe pot fraction (`<= 0.78`) eligible for HU check-through bluff-catcher rescue. */
export const NLH_RIVER_DELAYED_PROBE_MAX_POT_FRAC = 0.78;
/** Minimum `aggressorWidth` (`>= 0.92`) required for HU delayed river probe bluff-catcher rescue. */
export const NLH_RIVER_DELAYED_PROBE_MIN_AGGR_WIDTH = 0.92;
/** Required equity cushion (`+0.04` above `potOdds`) for HU delayed river probe bluff-catcher rescue. */
export const NLH_RIVER_DELAYED_PROBE_MARGIN = 0.04;
/** Maximum river lead pot fraction (`<= 0.45`) unlocking value-raises with paired-board Nut Flushes, clean Sets, and HU Top Two Pair (`#63938907`). */
export const NLH_RIVER_SMALL_LEAD_VALUE_RAISE_MAX_FRAC = 0.45;
/** Minimum equity (`>= 0.74`) for exact `0.45` pot HU IP thin-value bet after turn check-through vs non-trappers. */
export const NLH_HU_IP_CHECKED_TURN_THIN_VAL_MIN_EQ = 0.74;
/** Relaxed minimum equity (`>= 0.66`) for HU IP `0.45-0.55` pot river thin-value rescue whenever Villain never raised postflop (`#64049472`, `#63992998`). */
export const NLH_HU_IP_RIVER_THIN_RESCUE_MIN_EQ = 0.66;
/** Lower sizing bound (`0.45` pot) for HU IP thin-value rescue vs non-trappers. */
export const NLH_HU_IP_CHECKED_TURN_THIN_VAL_FRAC = 0.45;
/** Upper sizing bound (`0.55` pot) for relaxed HU IP river thin-value rescue vs non-trappers. */
export const NLH_HU_IP_RIVER_THIN_RESCUE_MAX_FRAC = 0.55;
/** Maximum `checkRaiseRate` (`< 0.16`) qualifying a non-trapper for HU IP river thin-value after turn check-through. */
export const NLH_HU_IP_NON_TRAPPER_MAX_XR = 0.16;

const RANK_VAL: Readonly<Record<string, number>> = Object.freeze({
  '2': 2,
  '3': 3,
  '4': 4,
  '5': 5,
  '6': 6,
  '7': 7,
  '8': 8,
  '9': 9,
  T: 10,
  J: 11,
  Q: 12,
  K: 13,
  A: 14,
});

const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const round2 = (n: number): number => Math.round(n * 100) / 100;
const clamp01 = (n: number): number => (n < 0 ? 0 : n > 1 ? 1 : n);
const cardKey = (c: Card): string => `${c.rank}:${c.suit}`;

/** Pure FNV-1a 32-bit hash over public card/pot state (never player/opponent IDs, zero RNG draws). */
function fnv1aSpotSeed(
  hole: readonly Card[],
  board: readonly Card[],
  street: string,
  potCents: number,
  callCents: number,
  salt: number
): number {
  let h = (0x811c9dc5 ^ salt) >>> 0;
  const feed = (b: number): void => {
    h ^= b & 0xff;
    h = Math.imul(h, 0x01000193) >>> 0;
  };
  const sortedHole = [...hole]
    .map((c) => `${c.rank}${c.suit[0]}`)
    .sort()
    .join('');
  const boardStr = board.map((c) => `${c.rank}${c.suit[0]}`).join('');
  const key = `${sortedHole}|${boardStr}|${street}|${potCents}|${callCents}`;
  for (let i = 0; i < key.length; i++) feed(key.charCodeAt(i));
  return h >>> 0 || 1;
}

/** Deterministic unit scalar in `[0, 1]` derived purely from cards, board, street, and pot geometry. */
export function holdemSpotHashUnit(
  hole: readonly Card[],
  board: readonly Card[],
  street: string,
  pot: number,
  toCall: number,
  salt = 0x5b01
): number {
  let s = fnv1aSpotSeed(hole, board, street, Math.round(pot * 100), Math.round(toCall * 100), salt);
  s ^= s << 13;
  s ^= s >>> 17;
  s ^= s << 5;
  return (s >>> 0) / 4294967296;
}

export interface HoldemCashPostflopSpot {
  readonly street: 'flop' | 'turn' | 'river';
  readonly hole: readonly [Card, Card];
  readonly board: readonly Card[];
  readonly deadCards: readonly Card[];
  readonly liveOpps: readonly SeatPlayer[];
  readonly inPosition: boolean;
  readonly actsAfterPostflop: boolean;
  readonly bb: number;
  readonly effStackBb: number;
  readonly heroBet: number;
  readonly stack: number;
  readonly currentBet: number;
  readonly rawToCall: number;
  readonly toCall: number;
  readonly pot: number;
  readonly potBeforeBet: number;
  readonly potFrac: number;
  readonly uncappedPotFrac: number;
  readonly potOdds: number;
  readonly facingBet: boolean;
  readonly preflopRaises: number;
  readonly heroWasPreflopAggressor: boolean;
  readonly oppReraisedPreflop: boolean;
  readonly streetWagers: number;
  readonly heroStreetInvested: number;
  readonly heroWasRaisedOnStreet: boolean;
  readonly oppRaisedPriorPostflopStreet: boolean;
  readonly oppWasPriorStreetAggressor: boolean;
  readonly oppCalledBigPriorStreetWager: boolean;
  readonly priorStreetCheckedThrough: boolean;
  readonly priorStreetsWithWagers: number;
  readonly raiseToBetRatio: number;
  readonly incCallBb: number;
  readonly aggressorUserId: string | null;
  readonly maxOppBehind: number;
  readonly atMs: number;
}

function isTournamentState(gs: HorseGameStateV2): boolean {
  return (
    gs.gameMode === 'tournament' ||
    Boolean((gs as { tournament?: unknown }).tournament) ||
    String((gs as { format?: unknown }).format ?? '').toLowerCase() === 'mtt' ||
    String((gs as { mode?: unknown }).mode ?? '').toLowerCase() === 'tournament'
  );
}

export function parseHoldemCashPostflopSpot(
  player: SeatPlayer,
  gs: HorseGameStateV2,
  vi: VariantInfo,
  opts: HorseDecideOpts
): HoldemCashPostflopSpot | null {
  const street =
    gs.stage === 'flop'
      ? 'flop'
      : gs.stage === 'turn'
        ? 'turn'
        : gs.stage === 'river'
          ? 'river'
          : null;
  if (street === null) return null;
  if (String(gs.gameVariant ?? '').toLowerCase() !== 'nlh') return null;
  if (vi.isOmaha || vi.isShortDeck || vi.isFixedLimit || gs.bettingStructure === 'fixed_limit') {
    return null;
  }
  const isHiLo = gs.variantRules ? gs.variantRules.splitLow8OrBetter === true : vi.isHiLo === true;
  if (isHiLo || isTournamentState(gs)) return null;
  if (
    (gs.boardCount ?? 1) !== 1 ||
    (gs.communityCards2?.length ?? 0) > 0 ||
    (gs.communityCards3?.length ?? 0) > 0 ||
    gs.bombPot === true ||
    gs.allInOrFold === true
  ) {
    return null;
  }
  if (!Array.isArray(player.cards) || player.cards.length !== 2) return null;
  if (player.is_folded || player.is_all_in || player.is_sitting_out) return null;

  const board = gs.communityCards ?? [];
  const expectedBoardLen = street === 'flop' ? 3 : street === 'turn' ? 4 : 5;
  if (board.length !== expectedBoardLen) return null;

  const liveOpps = (gs.players ?? []).filter(
    (p) => p.seat !== player.seat && !p.is_folded && (!p.is_sitting_out || p.is_all_in)
  );
  if (liveOpps.length === 0) return null;

  const bb = fin(gs.bigBlind) && gs.bigBlind > 0 ? gs.bigBlind : 1;
  const heroBet = fin(player.bet) ? Math.max(0, player.bet) : 0;
  const stack = fin(player.stack) ? Math.max(0, player.stack) : 0;
  if (!(stack > 0)) return null;

  const currentBet = fin(gs.currentBet) ? Math.max(0, gs.currentBet) : 0;
  const rawToCall = fin(gs.toCall) ? Math.max(0, gs.toCall) : Math.max(0, currentBet - heroBet);
  const toCall = Math.min(rawToCall, stack);
  const uncallableExcess = Math.max(0, rawToCall - toCall);
  const rawPot = fin(gs.pot) ? Math.max(0, gs.pot) : 0;
  const pot = Math.max(
    0.01,
    fin(gs.contestablePot) ? Math.max(0, gs.contestablePot) : rawPot - uncallableExcess
  );
  const facingBet = rawToCall > 0.005 && toCall > 0.005;
  const potBeforeBet = facingBet ? Math.max(pot - toCall, 1e-9) : Math.max(pot, 1e-9);
  const potFrac = facingBet ? toCall / potBeforeBet : 0;
  let maxOppStreetBet = currentBet;
  for (const p of liveOpps) {
    if (fin(p.bet) && p.bet > maxOppStreetBet) maxOppStreetBet = p.bet;
  }
  const uncappedToCall = Math.max(rawToCall, maxOppStreetBet - heroBet);
  const uncappedPotFrac = facingBet ? uncappedToCall / potBeforeBet : 0;
  const potOdds = facingBet ? toCall / Math.max(pot + toCall, 1e-9) : 0;

  const hist = gs.actionHistory ?? [];
  let preflopRaises = 0;
  let lastPreflopRaiserIsOpp = false;
  let streetWagers = 0;
  let heroLastStreetWager = 0;
  let prevWagerBeforeLastOppRaise = 0;
  let lastStreetWagerAmt = 0;
  let aggressorUserId: string | null = null;
  let aggressorSeat: number | null = null;
  let oppRaisedPriorPostflopStreet = false;
  let lastPriorStreetWagerIsOpp = false;
  let oppRaisedOnImmediatePriorStreet = false;

  const priorStreet = street === 'river' ? 'turn' : street === 'turn' ? 'flop' : null;
  let priorStreetActions = 0;
  let priorStreetWagers = 0;
  let flopHadWager = false;
  let turnHadWager = false;
  let oppCalledBigPriorStreetWager = false;
  let runningStagePot = 0;
  let lastStageWager = 0;
  let lastStageName = '';
  const priorStreetMaxBySeat = new Map<string, number>();

  for (const a of hist) {
    if (a.stage !== lastStageName) {
      lastStageName = a.stage;
      lastStageWager = 0;
    }
    const actAmt = fin(a.amount) && a.amount > 0 ? a.amount : 0;
    const isWager =
      a.action === 'bet' ||
      a.action === 'raise' ||
      (a.action === 'all_in' && ((a.amount ?? 0) > 0 || a.isFullRaise !== undefined));
    const isRaiseAction = a.action === 'raise' || (a.action === 'all_in' && a.isFullRaise === true);
    const isHero =
      (typeof a.userId === 'string' && a.userId.length > 0 && a.userId === player.user_id) ||
      a.seat === player.seat;

    if (
      priorStreet !== null &&
      a.stage === priorStreet &&
      !isHero &&
      a.action === 'call' &&
      lastStageWager > 0 &&
      runningStagePot > 0 &&
      lastStageWager / Math.max(runningStagePot, 1e-9) >= 0.7 - 1e-9
    ) {
      oppCalledBigPriorStreetWager = true;
    }
    if (isWager && actAmt > 0) {
      lastStageWager = actAmt;
    }
    if (actAmt > 0 && (isWager || a.action === 'call')) {
      runningStagePot += actAmt;
    }

    if (a.stage !== street && (a.stage === 'preflop' || a.stage === 'flop' || a.stage === 'turn')) {
      const amt = fin(a.amount) && a.amount > 0 ? a.amount : 0;
      if (amt > 0) {
        const actorKey =
          typeof a.seat === 'number'
            ? `${a.stage}|s:${a.seat}`
            : typeof a.userId === 'string' && a.userId.length > 0
              ? `${a.stage}|u:${a.userId}`
              : '';
        if (actorKey.length > 0) {
          const prev = priorStreetMaxBySeat.get(actorKey) ?? 0;
          if (amt > prev) priorStreetMaxBySeat.set(actorKey, amt);
        }
      }
    }

    if (a.stage === 'preflop') {
      if (isRaiseAction || (a.action === 'all_in' && (a.amount ?? 0) > bb + 0.005)) {
        preflopRaises++;
        lastPreflopRaiserIsOpp = !isHero;
      }
      continue;
    }

    if (a.stage === 'flop' && isWager && street !== 'flop') {
      flopHadWager = true;
    }
    if (a.stage === 'turn' && isWager && street === 'river') {
      turnHadWager = true;
    }

    if (priorStreet !== null && a.stage === priorStreet) {
      priorStreetActions++;
      if (isWager) {
        priorStreetWagers++;
        lastPriorStreetWagerIsOpp = !isHero;
      }
      if (!isHero && isRaiseAction) {
        oppRaisedOnImmediatePriorStreet = true;
      }
    }

    if (a.stage !== street && (a.stage === 'flop' || a.stage === 'turn')) {
      if (!isHero && isRaiseAction) {
        oppRaisedPriorPostflopStreet = true;
      }
    }

    if (a.stage === street && isWager) {
      streetWagers++;
      const amt = fin(a.amount) && a.amount > 0 ? a.amount : 0;
      if (isHero) {
        if (amt > heroLastStreetWager) heroLastStreetWager = amt;
      } else {
        if (lastStreetWagerAmt > 0) prevWagerBeforeLastOppRaise = lastStreetWagerAmt;
        aggressorSeat = typeof a.seat === 'number' ? a.seat : null;
        if (typeof a.userId === 'string' && a.userId.length > 0) {
          aggressorUserId = a.userId;
        }
      }
      if (amt > 0) lastStreetWagerAmt = amt;
    }
  }

  if (aggressorUserId === null && aggressorSeat !== null) {
    const found = (gs.players ?? []).find((p) => p.seat === aggressorSeat);
    if (found?.user_id) aggressorUserId = found.user_id;
  }
  if (aggressorUserId === null && liveOpps.length === 1) {
    aggressorUserId = liveOpps[0]?.user_id ?? null;
  }

  const heroStreetInvested = Math.max(heroBet, heroLastStreetWager);
  const heroWasRaisedOnStreet =
    facingBet &&
    ((heroStreetInvested > 0.005 &&
      Math.max(currentBet, heroBet + rawToCall) > heroStreetInvested + 0.005) ||
      (heroLastStreetWager > 0.005 && streetWagers >= 2));

  const denomBet =
    heroBet > 0.005
      ? heroBet
      : prevWagerBeforeLastOppRaise > 0.005
        ? prevWagerBeforeLastOppRaise
        : 0;
  const effectiveCurrentLevel = Math.max(currentBet, heroBet + rawToCall);
  const raiseToBetRatio =
    facingBet && denomBet > 0.005 && effectiveCurrentLevel > denomBet + 0.005
      ? effectiveCurrentLevel / denomBet
      : streetWagers >= 2 && potBeforeBet > 0
        ? (toCall + denomBet) / Math.max(denomBet, 0.25 * potBeforeBet)
        : 0;

  let maxOppBehind = 0;
  for (const p of liveOpps) {
    if (!p.is_all_in && fin(p.stack) && p.stack > maxOppBehind) maxOppBehind = p.stack;
  }

  const histPriorInvestedOf = (p: SeatPlayer): number => {
    let sum = 0;
    for (const st of ['preflop', 'flop', 'turn'] as const) {
      if (st === street) continue;
      const bySeat = priorStreetMaxBySeat.get(`${st}|s:${p.seat}`) ?? 0;
      const byUser = p.user_id ? (priorStreetMaxBySeat.get(`${st}|u:${p.user_id}`) ?? 0) : 0;
      sum += Math.max(bySeat, byUser);
    }
    return sum;
  };
  const fullHandStackOf = (p: SeatPlayer): number => {
    const st = fin(p.stack) ? Math.max(0, p.stack) : 0;
    const bt = fin(p.bet) ? Math.max(0, p.bet) : 0;
    const inv = fin((p as { totalInvested?: unknown }).totalInvested)
      ? Math.max(0, Number((p as { totalInvested?: number }).totalInvested))
      : 0;
    if (inv > bt + 0.005) return st + inv;
    return st + bt + histPriorInvestedOf(p);
  };
  let deepestOppFullStack = 0;
  for (const p of liveOpps) {
    const full = fullHandStackOf(p);
    if (full > deepestOppFullStack) deepestOppFullStack = full;
  }
  const effStackBb = Math.min(fullHandStackOf(player), deepestOppFullStack) / bb;

  const inPosition = liveOpps.every((o) => actsAfterOnLaterStreets(gs, player.seat, o.seat));
  const heroWasPreflopAggressor = preflopRaises >= 1 && !lastPreflopRaiserIsOpp;
  const oppReraisedPreflop = preflopRaises >= 2 && lastPreflopRaiserIsOpp;
  const oppWasPriorStreetAggressor =
    priorStreet !== null && (lastPriorStreetWagerIsOpp || oppRaisedOnImmediatePriorStreet);
  const priorStreetCheckedThrough =
    priorStreet !== null && priorStreetActions >= 2 && priorStreetWagers === 0;
  const priorStreetsWithWagers = (flopHadWager ? 1 : 0) + (turnHadWager ? 1 : 0);

  return {
    street,
    hole: [player.cards[0]!, player.cards[1]!],
    board,
    deadCards: player.knownDeadCards ?? [],
    liveOpps,
    inPosition,
    actsAfterPostflop: inPosition,
    bb,
    effStackBb,
    heroBet,
    stack,
    currentBet: effectiveCurrentLevel,
    rawToCall,
    toCall,
    pot,
    potBeforeBet,
    potFrac,
    uncappedPotFrac,
    potOdds,
    facingBet,
    preflopRaises,
    heroWasPreflopAggressor,
    oppReraisedPreflop,
    streetWagers,
    heroStreetInvested,
    heroWasRaisedOnStreet,
    oppRaisedPriorPostflopStreet,
    oppWasPriorStreetAggressor,
    oppCalledBigPriorStreetWager,
    priorStreetCheckedThrough,
    priorStreetsWithWagers,
    raiseToBetRatio,
    incCallBb: toCall / bb,
    aggressorUserId,
    maxOppBehind,
    atMs: holdemDecisionTimestampOf(hist, opts.decisionTimeMs),
  };
}

export interface HoldemHandClassification {
  readonly heroScore: number;
  readonly boardScore: number;
  readonly cat: number;
  readonly pairedBoard: boolean;
  readonly doublePairedBoard: boolean;
  readonly boardPairRanks: readonly number[];
  readonly boardDistinctRanksDesc: readonly number[];
  readonly maxBoardRankCount: number;
  readonly cleanDrawOuts: number;
  readonly strongCleanDrawOuts: number;
  readonly weakPairRedrawOuts: number;
  readonly heroHasOwnPair: boolean;
  readonly heroOwnPairRank: number;
  readonly kicker: number;
  readonly isOverpair: boolean;
  readonly isTopPair: boolean;
  readonly isTopCardPairedValueEquiv: boolean;
  readonly isOneCardBoardTrips: boolean;
  readonly isPocketSet: boolean;
  readonly isLowMidWetFlop: boolean;
  readonly isWetOrOvercardTurnForPair: boolean;
  readonly isCompletedDrawRiverBoard: boolean;
  readonly postflopDrawCompletedThreeFlush: boolean;
  readonly isBareOnePairOrBoardPairedOnePair: boolean;
  readonly isDoublePairedBoardOnlyQueenOrWorse: boolean;
  readonly isTurnWeakPairBelowMiddle: boolean;
  readonly isTopPairGoodKickerPlus: boolean;
  readonly isGenuineTwoPairPlus: boolean;
  readonly isThreeFlushBoard: boolean;
  readonly isWeakKickerBoardTrips: boolean;
  readonly isTopTwoPair: boolean;
  readonly isNonNutTwoPairOnThreeFlush: boolean;
  readonly isTripsOnBoardUnderfull: boolean;
  readonly isNutFlush: boolean;
  readonly isCleanBoardPocketSet: boolean;
  readonly isCleanBoardTopTwoPair: boolean;
  readonly isRiverDelayedProbeBluffCatcher: boolean;
  readonly isUndominatedRiverStraightOrBetter: boolean;
  readonly hasAceHighNutBdfdAndGutshot: boolean;
  readonly hasFourCardBoardBeatHazard: boolean;
}

export function classifyHoldemPostflopHand(
  hole: readonly [Card, Card],
  board: readonly Card[],
  deadCards: readonly Card[],
  vi: VariantInfo
): HoldemHandClassification {
  const all = [...hole, ...board];
  const heroScore = scoreHoldem(all, all.length, false);
  const boardScore = board.length >= 5 ? scoreHoldem([...board], 5, false) : 0;
  const cat = Math.floor(heroScore / 0x100000);
  const h0 = RANK_VAL[hole[0].rank] ?? 0;
  const h1 = RANK_VAL[hole[1].rank] ?? 0;
  const heroHi = Math.max(h0, h1);
  const heroLo = Math.min(h0, h1);
  const isPocketPair = h0 > 0 && h0 === h1;

  const boardRankCounts = new Map<number, number>();
  const boardSuitCounts = new Map<string, number>();
  for (const c of board) {
    const rv = RANK_VAL[c.rank] ?? 0;
    if (rv > 0) boardRankCounts.set(rv, (boardRankCounts.get(rv) ?? 0) + 1);
    boardSuitCounts.set(c.suit, (boardSuitCounts.get(c.suit) ?? 0) + 1);
  }

  let maxBoardRankCount = 0;
  const boardPairRanks: number[] = [];
  for (const [rv, cnt] of boardRankCounts) {
    if (cnt > maxBoardRankCount) maxBoardRankCount = cnt;
    if (cnt >= 2) boardPairRanks.push(rv);
  }
  boardPairRanks.sort((a, b) => b - a);
  const boardDistinctRanksDesc = [...boardRankCounts.keys()].sort((a, b) => b - a);
  const topBoardRank = boardDistinctRanksDesc[0] ?? 0;
  const secondBoardRank = boardDistinctRanksDesc[1] ?? 0;

  const pairedBoard = boardPairRanks.length >= 1;
  const doublePairedBoard = boardPairRanks.length >= 2;

  const cleanDrawOuts =
    board.length < 5 ? countPhysicalPostflopDrawOuts(hole, board, deadCards, vi) : 0;

  // Guard single-low-card flush draws on 3-flush boards so only 2-hole-card flush draws,
  // T+ single-card flush draws, or 8+ straight outs count as strong >=8-out clean draws.
  let maxBoardSuitCount = 0;
  let threeFlushSuit: string | null = null;
  for (const [s, cnt] of boardSuitCounts) {
    if (cnt > maxBoardSuitCount) maxBoardSuitCount = cnt;
    if (cnt >= 3) threeFlushSuit = s;
  }
  let lowSingleSuitFlushPenalty = 0;
  if (threeFlushSuit !== null && board.length < 5 && cat < 6) {
    const suitedHole = hole.filter((c) => c.suit === threeFlushSuit);
    if (suitedHole.length === 1 && (RANK_VAL[suitedHole[0]!.rank] ?? 0) < 10) {
      lowSingleSuitFlushPenalty = 9;
    }
  }
  const strongCleanDrawOuts = Math.max(0, cleanDrawOuts - lowSingleSuitFlushPenalty);

  // Set redraw outs for pocket pairs currently at 1-pair / two-pair
  let pocketSetOuts = 0;
  if (isPocketPair && board.length < 5 && (boardRankCounts.get(h0) ?? 0) === 0) {
    const deadSet = deadCards.filter((c) => (RANK_VAL[c.rank] ?? 0) === h0).length;
    pocketSetOuts = Math.max(0, 2 - deadSet);
  }
  const weakPairRedrawOuts = cleanDrawOuts + pocketSetOuts;

  const isBareOnePairOrBoardPairedOnePair = cat <= 2 || (cat === 3 && pairedBoard);

  // Double-paired board-only non-Ace (Queen-high or worse) check (#63870375: 7cQc on 2c 2d Tc Th)
  // Never true when the board's 5th unpaired kicker card is already an Ace (#64155524: 9c8d on 4d 4c 6h Ac 6d plays 6-6-4-4-A)
  let isDoublePairedBoardOnlyQueenOrWorse = false;
  if (doublePairedBoard && cat === 3) {
    const hiBoardPair = boardPairRanks[0]!;
    const loBoardPair = boardPairRanks[1]!;
    let boardFifthUnpairedRank = 0;
    for (const [rv, cnt] of boardRankCounts) {
      if (rv !== hiBoardPair && rv !== loBoardPair && cnt >= 1 && rv > boardFifthUnpairedRank) {
        boardFifthUnpairedRank = rv;
      }
    }
    const combinedCounts = new Map<number, number>(boardRankCounts);
    combinedCounts.set(h0, (combinedCounts.get(h0) ?? 0) + 1);
    combinedCounts.set(h1, (combinedCounts.get(h1) ?? 0) + 1);
    let hasHigherOwnPair = false;
    for (const [rv, cnt] of combinedCounts) {
      if (cnt >= 2 && rv !== hiBoardPair && rv > loBoardPair) {
        hasHigherOwnPair = true;
        break;
      }
    }
    if (boardFifthUnpairedRank < 14 && !hasHigherOwnPair && heroHi <= 12) {
      isDoublePairedBoardOnlyQueenOrWorse = true;
    }
  }

  // Hero's own paired rank for 1-pair hands (0 when Hero only plays a board pair)
  let heroOwnPairRank = 0;
  let heroKickerRank = 0;
  if (isPocketPair) {
    heroOwnPairRank = h0;
    heroKickerRank = topBoardRank;
  } else {
    const h0Matches = (boardRankCounts.get(h0) ?? 0) >= 1;
    const h1Matches = (boardRankCounts.get(h1) ?? 0) >= 1;
    if (h0Matches && !h1Matches) {
      heroOwnPairRank = h0;
      heroKickerRank = h1;
    } else if (h1Matches && !h0Matches) {
      heroOwnPairRank = h1;
      heroKickerRank = h0;
    } else if (h0Matches && h1Matches) {
      heroOwnPairRank = heroHi;
      heroKickerRank = heroLo;
    }
  }
  const heroHasOwnPair = isPocketPair || heroOwnPairRank > 0;

  // Weak pair on turn (`cat === 2` or paired-board `cat === 3` strictly below 2nd board rank, or board-only pair)
  const isTurnWeakPairBelowMiddle =
    board.length === 4 &&
    ((cat === 2 &&
      ((!pairedBoard && heroOwnPairRank > 0 && heroOwnPairRank < secondBoardRank) ||
        (pairedBoard && heroOwnPairRank === 0 && heroHi < 14))) ||
      (cat === 3 &&
        pairedBoard &&
        !doublePairedBoard &&
        !(
          !isPocketPair &&
          (boardRankCounts.get(h0) ?? 0) === 1 &&
          (boardRankCounts.get(h1) ?? 0) === 1 &&
          heroLo > (boardPairRanks[0] ?? 0)
        ) &&
        heroOwnPairRank > 0 &&
        heroOwnPairRank < secondBoardRank));

  // Board 4-flush / 4-straight beat-hazard check
  const { fourFlush, fourStraight } = isFourFlushOrFourStraightBoard(board, false);
  const ns = nlhNutStatus([hole[0], hole[1]], [...board], false);
  const playsBoardOnly = board.length >= 5 && heroScore <= boardScore;

  const beatsFourFlush =
    !fourFlush ||
    cat >= 8 ||
    (cat === 7 && !ns.underfull && !playsBoardOnly) ||
    (cat === 6 && ns.higherFlushRanks <= 1 && !playsBoardOnly);
  const beatsFourStraight =
    !fourStraight ||
    cat >= 8 ||
    (cat === 7 && !ns.underfull && !playsBoardOnly) ||
    (cat === 6 && !fourFlush && !playsBoardOnly) ||
    (cat === 5 &&
      !fourFlush &&
      ns.heroStraightTop > 0 &&
      ns.heroStraightTop >= ns.maxStraightTop &&
      !playsBoardOnly);
  const hasFourCardBoardBeatHazard = !beatsFourFlush || !beatsFourStraight;

  // Genuine Two-Pair+ (never 1-pair + board pair on a paired board, never board-only trips/chop)
  let isGenuineTwoPairPlus = false;
  if (!playsBoardOnly) {
    if (cat >= 5) {
      isGenuineTwoPairPlus = true;
    } else if (cat === 4) {
      // Must hold a set (pocket pair matching board) or hole-card trips (not 3-of-a-kind sitting purely on board)
      const tripsOnBoardOnly =
        maxBoardRankCount >= 3 &&
        (boardRankCounts.get(h0) ?? 0) < 2 &&
        (boardRankCounts.get(h1) ?? 0) < 2 &&
        !isPocketPair;
      isGenuineTwoPairPlus = !tripsOnBoardOnly;
    } else if (cat === 3) {
      if (!pairedBoard) {
        // Unpaired board: both hole cards pair two distinct board ranks
        isGenuineTwoPairPlus = true;
      } else if (!doublePairedBoard) {
        const boardPair = boardPairRanks[0]!;
        const pairsTwoDistinctAboveBoardPair =
          !isPocketPair &&
          (boardRankCounts.get(h0) ?? 0) === 1 &&
          (boardRankCounts.get(h1) ?? 0) === 1 &&
          heroLo > boardPair;
        isGenuineTwoPairPlus = pairsTwoDistinctAboveBoardPair;
      } else {
        // Double-paired board: only a pocket pair outranking at least the lower board pair qualifies
        isGenuineTwoPairPlus = isPocketPair && h0 > boardPairRanks[1]!;
      }
    }
  }

  // Genuine Top Pair Good Kicker+ (`topPair` with `kicker >= J`, overpair, or genuine Two-Pair+)
  let isTopPairGoodKickerPlus = isGenuineTwoPairPlus;
  if (!isTopPairGoodKickerPlus && !playsBoardOnly) {
    if (!pairedBoard && cat === 2) {
      const isOverpair = isPocketPair && h0 > topBoardRank;
      const isTopPairJackPlus = heroOwnPairRank === topBoardRank && heroKickerRank >= 11;
      isTopPairGoodKickerPlus = isOverpair || isTopPairJackPlus;
    } else if (
      pairedBoard &&
      !doublePairedBoard &&
      cat === 3 &&
      boardPairRanks[0]! < topBoardRank
    ) {
      // Low-paired board (e.g. Ks 4c 4d 7h): overpair AA or Top Pair Kings with J+ kicker
      const isOverpair = isPocketPair && h0 > topBoardRank;
      const isTopPairJackPlus = heroOwnPairRank === topBoardRank && heroKickerRank >= 11;
      isTopPairGoodKickerPlus = isOverpair || isTopPairJackPlus;
    }
  }

  // Undominated River Straight+ / Full House+ (`cat >= 5`) for river <= 66% value raises (#63869029, #63769684)
  let isUndominatedRiverStraightOrBetter = false;
  if (board.length === 5 && !playsBoardOnly && cat >= 5) {
    if (cat >= 8) {
      isUndominatedRiverStraightOrBetter = true;
    } else if (cat === 7) {
      if (!ns.underfull) {
        if (maxBoardRankCount >= 3) {
          // Board trips: require pocket pair >= highest unpaired board card
          let maxUnpaired = 0;
          for (const [rv, cnt] of boardRankCounts)
            if (cnt === 1 && rv > maxUnpaired) maxUnpaired = rv;
          isUndominatedRiverStraightOrBetter = isPocketPair && h0 >= maxUnpaired;
        } else {
          isUndominatedRiverStraightOrBetter = true;
        }
      }
    } else if (cat === 6) {
      if (!doublePairedBoard) {
        isUndominatedRiverStraightOrBetter = fourFlush
          ? ns.higherFlushRanks === 0
          : !pairedBoard && ns.higherFlushRanks <= 1;
      }
    } else if (cat === 5) {
      isUndominatedRiverStraightOrBetter =
        !pairedBoard &&
        !ns.flushPossible &&
        ns.heroStraightTop > 0 &&
        ns.heroStraightTop >= ns.maxStraightTop;
    }
  }

  // HU IP Flop Float exception: A-high + nut backdoor flush (3 cards of Ace's suit) + gutshot >= 4 outs
  let hasAceHighNutBdfdAndGutshot = false;
  if (board.length === 3 && cat === 1 && heroHi === 14 && cleanDrawOuts >= 4) {
    for (const hc of hole) {
      if (hc.rank === 'A') {
        const suitTotal = all.filter((c) => c.suit === hc.suit).length;
        if (suitTotal >= 3) {
          hasAceHighNutBdfdAndGutshot = true;
          break;
        }
      }
    }
  }

  const isOverpair = !playsBoardOnly && isPocketPair && maxBoardRankCount < 3 && h0 > topBoardRank;
  const isTopPair =
    !playsBoardOnly &&
    !isPocketPair &&
    maxBoardRankCount < 3 &&
    heroOwnPairRank > 0 &&
    heroOwnPairRank === topBoardRank &&
    (boardRankCounts.get(topBoardRank) ?? 0) === 1;
  const isCompletedDrawRiverBoard =
    board.length === 5 && isCompletedFlushOrFourStraightBoard(board);
  const isThreeFlushBoard = maxBoardSuitCount >= 3;
  let flopMaxSuitCount = 0;
  if (board.length >= 3) {
    const flopSuits = new Map<string, number>();
    for (let i = 0; i < 3; i++) {
      const s = board[i]!.suit;
      const next = (flopSuits.get(s) ?? 0) + 1;
      flopSuits.set(s, next);
      if (next > flopMaxSuitCount) flopMaxSuitCount = next;
    }
  }
  const postflopDrawCompletedThreeFlush =
    board.length === 5 && isThreeFlushBoard && flopMaxSuitCount < 3;

  // Weak-kicker board-paired trips (`kicker < T`, e.g. `5d 6c` on `2-5-7-J-5` #63933996)
  const isOneCardBoardTrips =
    !playsBoardOnly &&
    cat === 4 &&
    !isPocketPair &&
    pairedBoard &&
    maxBoardRankCount === 2 &&
    heroOwnPairRank > 0;
  const isWeakKickerBoardTrips = isOneCardBoardTrips && heroKickerRank < 10;
  const isPocketSet =
    !playsBoardOnly && cat === 4 && isPocketPair && (boardRankCounts.get(h0) ?? 0) >= 1;

  const isTopTwoPair =
    !playsBoardOnly &&
    cat === 3 &&
    !pairedBoard &&
    !isPocketPair &&
    heroHi === topBoardRank &&
    heroLo === secondBoardRank;
  const isNonNutTwoPairOnThreeFlush = !playsBoardOnly && cat === 3 && isThreeFlushBoard;

  let maxUnpairedBoardRank = 0;
  for (const [rv, cnt] of boardRankCounts) {
    if (cnt === 1 && rv > maxUnpairedBoardRank) maxUnpairedBoardRank = rv;
  }
  const isCounterfeitedTwoBoardHits =
    !isPocketPair &&
    (boardRankCounts.get(h0) ?? 0) >= 1 &&
    (boardRankCounts.get(h1) ?? 0) >= 1 &&
    heroLo < (boardPairRanks[0] ?? 0);
  const isTopCardPairedValueEquiv =
    !playsBoardOnly &&
    pairedBoard &&
    !doublePairedBoard &&
    maxBoardRankCount === 2 &&
    boardPairRanks[0] === topBoardRank &&
    maxUnpairedBoardRank > 0 &&
    !isCounterfeitedTwoBoardHits &&
    ((isPocketPair && h0 > maxUnpairedBoardRank) ||
      (!isPocketPair && heroOwnPairRank === maxUnpairedBoardRank && heroKickerRank >= 8));

  const isLowMidWetFlop =
    board.length === 3 &&
    topBoardRank > 0 &&
    topBoardRank <= 11 &&
    maxBoardSuitCount >= 2 &&
    (maxBoardSuitCount >= 3 ||
      (boardDistinctRanksDesc.length >= 2 &&
        (boardDistinctRanksDesc[0]! - boardDistinctRanksDesc[1]! <= 2 ||
          (boardDistinctRanksDesc.length >= 3 &&
            boardDistinctRanksDesc[1]! - boardDistinctRanksDesc[2]! <= 2))));

  const turnCardRank = board.length === 4 ? (RANK_VAL[board[3]!.rank] ?? 0) : 0;
  let hasThreeBoardRanksInFiveSpan = false;
  if (board.length === 4) {
    let bMask = 0;
    for (const rv of boardDistinctRanksDesc) {
      bMask |= 1 << rv;
      if (rv === 14) bMask |= 1 << 1;
    }
    for (let lo = 1; lo <= 10; lo++) {
      let cnt = 0;
      for (let r = lo; r <= lo + 4; r++) if ((bMask & (1 << r)) !== 0) cnt++;
      if (cnt >= 3) {
        hasThreeBoardRanksInFiveSpan = true;
        break;
      }
    }
  }
  const isWetOrOvercardTurnForPair =
    board.length === 4 &&
    heroHasOwnPair &&
    (isThreeFlushBoard ||
      hasFourCardBoardBeatHazard ||
      (heroOwnPairRank > 0 && turnCardRank > heroOwnPairRank) ||
      (maxBoardSuitCount >= 2 && hasThreeBoardRanksInFiveSpan));
  const isTripsOnBoardUnderfull =
    board.length === 5 &&
    !playsBoardOnly &&
    cat === 7 &&
    maxBoardRankCount >= 3 &&
    (ns.underfull || !isPocketPair || h0 < maxUnpairedBoardRank);

  const isNutFlush =
    !playsBoardOnly &&
    cat === 6 &&
    ns.higherFlushRanks === 0 &&
    !doublePairedBoard &&
    maxBoardRankCount < 3;
  const isCleanBoardPocketSet =
    !playsBoardOnly &&
    cat === 4 &&
    isPocketPair &&
    !pairedBoard &&
    !isCompletedDrawRiverBoard &&
    !hasFourCardBoardBeatHazard;
  const isCleanBoardTopTwoPair =
    isTopTwoPair && !isCompletedDrawRiverBoard && !hasFourCardBoardBeatHazard;

  const middleBoardRank = boardDistinctRanksDesc[2] ?? secondBoardRank;
  const isRiverDelayedProbeBluffCatcher =
    board.length === 5 &&
    !playsBoardOnly &&
    !hasFourCardBoardBeatHazard &&
    !isDoublePairedBoardOnlyQueenOrWorse &&
    cat >= 2 &&
    (isTopPairGoodKickerPlus ||
      isOverpair ||
      isTopPair ||
      (isPocketPair && h0 > middleBoardRank) ||
      (heroOwnPairRank > 0 && heroOwnPairRank >= secondBoardRank && heroKickerRank >= 11));

  return {
    heroScore,
    boardScore,
    cat,
    pairedBoard,
    doublePairedBoard,
    boardPairRanks,
    boardDistinctRanksDesc,
    maxBoardRankCount,
    cleanDrawOuts,
    strongCleanDrawOuts,
    weakPairRedrawOuts,
    heroHasOwnPair,
    heroOwnPairRank,
    kicker: heroKickerRank,
    isOverpair,
    isTopPair,
    isTopCardPairedValueEquiv,
    isOneCardBoardTrips,
    isPocketSet,
    isLowMidWetFlop,
    isWetOrOvercardTurnForPair,
    isCompletedDrawRiverBoard,
    postflopDrawCompletedThreeFlush,
    isBareOnePairOrBoardPairedOnePair,
    isDoublePairedBoardOnlyQueenOrWorse,
    isTurnWeakPairBelowMiddle,
    isTopPairGoodKickerPlus,
    isGenuineTwoPairPlus,
    isThreeFlushBoard,
    isWeakKickerBoardTrips,
    isTopTwoPair,
    isNonNutTwoPairOnThreeFlush,
    isTripsOnBoardUnderfull,
    isNutFlush,
    isCleanBoardPocketSet,
    isCleanBoardTopTwoPair,
    isRiverDelayedProbeBluffCatcher,
    isUndominatedRiverStraightOrBetter,
    hasAceHighNutBdfdAndGutshot,
    hasFourCardBoardBeatHazard,
  };
}

function oppHasTurnContactOrDraw(opp: readonly [Card, Card], board: readonly Card[]): boolean {
  const o0 = RANK_VAL[opp[0].rank] ?? 0;
  const o1 = RANK_VAL[opp[1].rank] ?? 0;
  if (o0 === o1) return true;
  const suitCounts = new Map<string, number>();
  const rankMask = { m: 0 };
  for (const c of board) {
    const rv = RANK_VAL[c.rank] ?? 0;
    if (rv === o0 || rv === o1) return true;
    suitCounts.set(c.suit, (suitCounts.get(c.suit) ?? 0) + 1);
    rankMask.m |= 1 << rv;
    if (rv === 14) rankMask.m |= 1 << 1;
  }
  for (const hc of opp) {
    const sc = (suitCounts.get(hc.suit) ?? 0) + 1;
    suitCounts.set(hc.suit, sc);
    if (sc >= 4) return true;
    const rv = RANK_VAL[hc.rank] ?? 0;
    rankMask.m |= 1 << rv;
    if (rv === 14) rankMask.m |= 1 << 1;
  }
  for (let lo = 1; lo <= 10; lo++) {
    let bits = 0;
    for (let r = lo; r <= lo + 4; r++) if ((rankMask.m & (1 << r)) !== 0) bits++;
    if (bits >= 4) return true;
  }
  return false;
}

/**
 * Pure, zero-global-RNG range-conditioned Hold'em equity in `[0, 1]`.
 *  - River (`board.length === 5`): exact enumeration over all unseen 2-card holdings above `rangeFloor`.
 *  - Flop/Turn (`board.length === 3 | 4`): 280 deterministic local xorshift32 trials seeded by FNV-1a
 *    of `(hole, board, rangeFloor)`, with optional turn-barrel board-contact weighting.
 */
export function computeDeterministicHoldemRangeEquity(
  hole: readonly [Card, Card],
  board: readonly Card[],
  deadCards: readonly Card[],
  liveOppCount: number,
  rangeFloor: number,
  conditionOnBarrelContact = false
): number {
  const removed = new Set<string>([cardKey(hole[0]), cardKey(hole[1])]);
  for (const c of board) removed.add(cardKey(c));
  for (const c of deadCards) removed.add(cardKey(c));

  const deck: Card[] = [];
  for (const rank of RANKS) {
    for (const suit of SUITS) {
      if (!removed.has(`${rank}:${suit}`)) deck.push({ rank, suit });
    }
  }
  if (deck.length < 4) return 0.5;

  const combos: Array<readonly [number, number, number]> = [];
  for (let i = 0; i < deck.length; i++) {
    for (let j = i + 1; j < deck.length; j++) {
      const c1 = deck[i]!;
      const c2 = deck[j]!;
      if (holdemPreflopScore(c1, c2, false) + 1e-9 < rangeFloor) continue;
      const w =
        conditionOnBarrelContact && board.length >= 4 && !oppHasTurnContactOrDraw([c1, c2], board)
          ? 0.28
          : 1.0;
      combos.push([i, j, w]);
    }
  }

  if (combos.length === 0) {
    for (let i = 0; i < deck.length; i++) {
      for (let j = i + 1; j < deck.length; j++) combos.push([i, j, 1.0]);
    }
  }

  const oppCount = Math.max(1, Math.min(3, liveOppCount));

  if (board.length === 5) {
    const heroScore = scoreHoldem([hole[0], hole[1], ...board], 7, false);
    let winWeight = 0;
    let tieWeight = 0;
    let totalWeight = 0;
    for (const [i, j, w] of combos) {
      const oppScore = scoreHoldem([deck[i]!, deck[j]!, ...board], 7, false);
      totalWeight += w;
      if (heroScore > oppScore) winWeight += w;
      else if (heroScore === oppScore) tieWeight += w;
    }
    if (!(totalWeight > 0)) return 0.5;
    if (oppCount === 1) return clamp01((winWeight + 0.5 * tieWeight) / totalWeight);
    const winShare = winWeight / totalWeight;
    const nonLoseShare = (winWeight + tieWeight) / totalWeight;
    const allWin = Math.pow(winShare, oppCount);
    const noneBeat = Math.pow(nonLoseShare, oppCount);
    return clamp01(allWin + 0.5 * Math.max(0, noneBeat - allWin));
  }

  let s = fnv1aSpotSeed(
    hole,
    board,
    String(board.length),
    Math.round(rangeFloor * 1000),
    combos.length,
    0x77b5
  );
  const nextRand = (): number => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return s >>> 0;
  };

  const trials = 280;
  let winWeight = 0;
  let tieWeight = 0;
  let totalWeight = 0;

  for (let t = 0; t < trials; t++) {
    const [i, j, w] = combos[nextRand() % combos.length]!;
    if (board.length === 4) {
      let rIdx = nextRand() % deck.length;
      while (rIdx === i || rIdx === j) rIdx = (rIdx + 1) % deck.length;
      const runBoard = [...board, deck[rIdx]!];
      const hSc = scoreHoldem([hole[0], hole[1], ...runBoard], 7, false);
      const oSc = scoreHoldem([deck[i]!, deck[j]!, ...runBoard], 7, false);
      totalWeight += w;
      if (hSc > oSc) winWeight += w;
      else if (hSc === oSc) tieWeight += w;
    } else {
      let tIdx = nextRand() % deck.length;
      while (tIdx === i || tIdx === j) tIdx = (tIdx + 1) % deck.length;
      let rIdx = nextRand() % deck.length;
      while (rIdx === i || rIdx === j || rIdx === tIdx) rIdx = (rIdx + 1) % deck.length;
      const runBoard = [...board, deck[tIdx]!, deck[rIdx]!];
      const hSc = scoreHoldem([hole[0], hole[1], ...runBoard], 7, false);
      const oSc = scoreHoldem([deck[i]!, deck[j]!, ...runBoard], 7, false);
      totalWeight += w;
      if (hSc > oSc) winWeight += w;
      else if (hSc === oSc) tieWeight += w;
    }
  }

  if (!(totalWeight > 0)) return 0.5;
  if (oppCount === 1) return clamp01((winWeight + 0.5 * tieWeight) / totalWeight);
  const winShare = winWeight / totalWeight;
  const nonLoseShare = (winWeight + tieWeight) / totalWeight;
  const allWin = Math.pow(winShare, oppCount);
  const noneBeat = Math.pow(nonLoseShare, oppCount);
  return clamp01(allWin + 0.5 * Math.max(0, noneBeat - allWin));
}

export type PolarizedWagerRangeMode =
  | 'river_big_bet'
  | 'river_three_barrel'
  | 'overbet'
  | 'tight_xr'
  | 'three_bet_jam';

function classifyUnmadeDrawStrength(
  opp: readonly [Card, Card],
  board: readonly Card[]
): 'strong' | 'gutshot' | 'none' {
  if (board.length >= 5) return 'none';
  const boardSuitCounts = new Map<string, number>();
  let boardMask = 0;
  for (const c of board) {
    boardSuitCounts.set(c.suit, (boardSuitCounts.get(c.suit) ?? 0) + 1);
    const rv = RANK_VAL[c.rank] ?? 0;
    if (rv > 0) {
      boardMask |= 1 << rv;
      if (rv === 14) boardMask |= 1 << 1;
    }
  }
  let fullMask = boardMask;
  for (const hc of opp) {
    const boardSuit = boardSuitCounts.get(hc.suit) ?? 0;
    const nextSuit = boardSuit + 1;
    boardSuitCounts.set(hc.suit, nextSuit);
    if (nextSuit >= 4 && boardSuit < 4) return 'strong';
    const rv = RANK_VAL[hc.rank] ?? 0;
    if (rv > 0) {
      fullMask |= 1 << rv;
      if (rv === 14) fullMask |= 1 << 1;
    }
  }
  const hasStraight5 = (m: number): boolean =>
    (m & (m >> 1) & (m >> 2) & (m >> 3) & (m >> 4) & 0x7fe) !== 0;
  if (hasStraight5(fullMask)) return 'none';
  let completingRanks = 0;
  for (let r = 2; r <= 14; r++) {
    if ((fullMask & (1 << r)) !== 0) continue;
    const addBit = (1 << r) | (r === 14 ? 1 << 1 : 0);
    if (hasStraight5(fullMask | addBit) && !hasStraight5(boardMask | addBit)) {
      completingRanks++;
      if (completingRanks >= 2) return 'strong';
    }
  }
  return completingRanks === 1 ? 'gutshot' : 'none';
}

function polarizedVillainComboWeight(
  c1: Card,
  c2: Card,
  board: readonly Card[],
  boardScore: number,
  topBoardRank: number,
  pairedBoard: boolean,
  boardRankCounts: ReadonlyMap<number, number>,
  mode: PolarizedWagerRangeMode
): number {
  const oppScore = scoreHoldem([c1, c2, ...board], board.length + 2, false);
  const airWeight =
    mode === 'three_bet_jam'
      ? 0.002
      : mode === 'tight_xr'
        ? 0.02
        : mode === 'overbet'
          ? 0.025
          : mode === 'river_three_barrel'
            ? 0.07
            : 0.09;
  if (board.length >= 5 && oppScore <= boardScore) return airWeight;

  const oppCat = Math.floor(oppScore / 0x100000);
  const o0 = RANK_VAL[c1.rank] ?? 0;
  const o1 = RANK_VAL[c2.rank] ?? 0;
  const isPocket = o0 > 0 && o0 === o1;

  if (mode === 'three_bet_jam') {
    if (oppCat >= 7) return 1.0;
    if (oppCat === 6 || oppCat === 5) return pairedBoard ? 0.55 : 1.0;
    if (oppCat === 4) {
      if (isPocket) return 1.0;
      const kicker = (boardRankCounts.get(o0) ?? 0) >= 2 ? o1 : o0;
      return kicker >= 13 ? 0.35 : 0.08;
    }
    if (oppCat === 3 && !pairedBoard && !isPocket) {
      const oppHi = Math.max(o0, o1);
      return oppHi === topBoardRank ? 0.85 : 0.04;
    }
    if (board.length < 5 && classifyUnmadeDrawStrength([c1, c2], board) === 'strong') {
      return 0.1;
    }
    return airWeight;
  }

  if ((mode === 'overbet' || mode === 'river_three_barrel') && board.length >= 5) {
    const suitCounts = new Map<string, number>();
    for (const bc of board) suitCounts.set(bc.suit, (suitCounts.get(bc.suit) ?? 0) + 1);
    let fourFlushSuit: string | null = null;
    let threeFlushSuit: string | null = null;
    for (const [s, cnt] of suitCounts) {
      if (cnt >= 4) fourFlushSuit = s;
      else if (cnt === 3) threeFlushSuit = s;
    }
    if (fourFlushSuit !== null) {
      if (oppCat >= 7) return 1.0;
      if (oppCat === 6) {
        const bestFlushHole = Math.max(
          c1.suit === fourFlushSuit ? o0 : 0,
          c2.suit === fourFlushSuit ? o1 : 0
        );
        return bestFlushHole >= 12 ? 1.0 : bestFlushHole >= 10 ? 0.55 : 0.12;
      }
      return mode === 'river_three_barrel' && oppCat >= 4 ? 0.08 : airWeight;
    }
    const { fourStraight } = isFourFlushOrFourStraightBoard(board, false);
    if (fourStraight) {
      if (oppCat >= 5) return 1.0;
      if (oppCat === 4) return mode === 'overbet' ? 0.12 : 0.16;
      if (oppCat === 3 && !pairedBoard) return mode === 'overbet' ? 0.05 : 0.08;
      return airWeight;
    }
    if (mode === 'overbet' && threeFlushSuit !== null) {
      if (oppCat >= 6) return 1.0;
      if (oppCat === 5 || oppCat === 4) return 0.55;
      if (oppCat === 3 && !pairedBoard && !isPocket) {
        return Math.max(o0, o1) === topBoardRank ? 0.18 : 0.04;
      }
    }
  }

  if (oppCat >= 4) return 1.0;

  if (oppCat === 3) {
    if (!pairedBoard) return 1.0;
    if (!isPocket && (boardRankCounts.get(o0) ?? 0) === 1 && (boardRankCounts.get(o1) ?? 0) === 1) {
      return 1.0;
    }
  }

  if (oppCat === 2 || oppCat === 3) {
    const isOver = isPocket && o0 > topBoardRank;
    if (isOver) {
      if (mode === 'overbet') return o0 >= 13 ? 0.22 : 0.08;
      if (mode === 'tight_xr') return 0.6;
      return mode === 'river_three_barrel' ? 0.65 : 0.55;
    }
    const pairsTop =
      !isPocket &&
      (boardRankCounts.get(topBoardRank) ?? 0) === 1 &&
      (o0 === topBoardRank || o1 === topBoardRank);
    if (pairsTop) {
      const kicker = o0 === topBoardRank ? o1 : o0;
      if (kicker >= 12) {
        return mode === 'overbet' ? 0.04 : 0.5;
      }
      return mode === 'overbet' ? 0.015 : mode === 'tight_xr' ? 0.04 : 0.15;
    }
    if (board.length < 5 && classifyUnmadeDrawStrength([c1, c2], board) === 'strong') {
      return mode === 'overbet' ? 0.2 : mode === 'tight_xr' ? 0.45 : 0.4;
    }
    return mode === 'overbet' ? 0.01 : mode === 'tight_xr' ? 0.02 : 0.04;
  }

  if (board.length < 5) {
    const drawKind = classifyUnmadeDrawStrength([c1, c2], board);
    if (drawKind === 'strong') return mode === 'overbet' ? 0.22 : mode === 'tight_xr' ? 0.45 : 0.5;
    if (drawKind === 'gutshot')
      return mode === 'overbet' ? 0.03 : mode === 'tight_xr' ? 0.06 : 0.18;
  }
  return airWeight;
}

/**
 * Pure, deterministic polarized-wager range equity for big river bets (`>= 65%` pot),
 * `80-149bb` 3-barrel river bets (`>= 68%` pot), turn/river overbets (`>= 1.15x` pot),
 * and tight flop/turn check-raises.
 */
export function computePolarizedHoldemWagerEquity(
  hole: readonly [Card, Card],
  board: readonly Card[],
  deadCards: readonly Card[],
  liveOppCount: number,
  mode: PolarizedWagerRangeMode
): number {
  const removed = new Set<string>([cardKey(hole[0]), cardKey(hole[1])]);
  for (const c of board) removed.add(cardKey(c));
  for (const c of deadCards) removed.add(cardKey(c));

  const deck: Card[] = [];
  for (const rank of RANKS) {
    for (const suit of SUITS) {
      if (!removed.has(`${rank}:${suit}`)) deck.push({ rank, suit });
    }
  }
  if (deck.length < 4) return 0.5;

  const boardRankCounts = new Map<number, number>();
  let topBoardRank = 0;
  let pairedBoard = false;
  for (const c of board) {
    const rv = RANK_VAL[c.rank] ?? 0;
    if (rv > topBoardRank) topBoardRank = rv;
    const nextCnt = (boardRankCounts.get(rv) ?? 0) + 1;
    boardRankCounts.set(rv, nextCnt);
    if (nextCnt >= 2) pairedBoard = true;
  }
  const boardScore = board.length >= 5 ? scoreHoldem([...board], 5, false) : 0;
  const riverFourCardHazard =
    board.length >= 5 &&
    (mode === 'overbet' || mode === 'river_three_barrel') &&
    (() => {
      const f = isFourFlushOrFourStraightBoard(board, false);
      return f.fourFlush || f.fourStraight;
    })();
  const rangeFloor = riverFourCardHazard ? 0.36 : mode === 'river_big_bet' ? 0.46 : 0.5;

  const combos: Array<readonly [number, number, number]> = [];
  for (let i = 0; i < deck.length; i++) {
    for (let j = i + 1; j < deck.length; j++) {
      const c1 = deck[i]!;
      const c2 = deck[j]!;
      if (holdemPreflopScore(c1, c2, false) + 1e-9 < rangeFloor) continue;
      const w = polarizedVillainComboWeight(
        c1,
        c2,
        board,
        boardScore,
        topBoardRank,
        pairedBoard,
        boardRankCounts,
        mode
      );
      combos.push([i, j, w]);
    }
  }
  if (combos.length === 0) {
    for (let i = 0; i < deck.length; i++) {
      for (let j = i + 1; j < deck.length; j++) combos.push([i, j, 1.0]);
    }
  }

  const oppCount = Math.max(1, Math.min(3, liveOppCount));

  if (board.length === 5) {
    const heroScore = scoreHoldem([hole[0], hole[1], ...board], 7, false);
    let winWeight = 0;
    let tieWeight = 0;
    let totalWeight = 0;
    for (const [i, j, w] of combos) {
      const oppScore = scoreHoldem([deck[i]!, deck[j]!, ...board], 7, false);
      totalWeight += w;
      if (heroScore > oppScore) winWeight += w;
      else if (heroScore === oppScore) tieWeight += w;
    }
    if (!(totalWeight > 0)) return 0.5;
    if (oppCount === 1) return clamp01((winWeight + 0.5 * tieWeight) / totalWeight);
    const winShare = winWeight / totalWeight;
    const nonLoseShare = (winWeight + tieWeight) / totalWeight;
    const allWin = Math.pow(winShare, oppCount);
    const noneBeat = Math.pow(nonLoseShare, oppCount);
    return clamp01(allWin + 0.5 * Math.max(0, noneBeat - allWin));
  }

  let s = fnv1aSpotSeed(
    hole,
    board,
    `${mode}:${board.length}`,
    Math.round(rangeFloor * 1000),
    combos.length,
    0x6a91
  );
  const nextIndex = (len: number): number => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return Math.min(len - 1, Math.floor(((s >>> 0) / 4294967296) * len));
  };

  const trials = 280;
  let winWeight = 0;
  let tieWeight = 0;
  let totalWeight = 0;

  for (let t = 0; t < trials; t++) {
    const [i, j, w] = combos[nextIndex(combos.length)]!;
    if (board.length === 4) {
      let rIdx = nextIndex(deck.length);
      while (rIdx === i || rIdx === j) rIdx = rIdx + 1 < deck.length ? rIdx + 1 : 0;
      const runBoard = [...board, deck[rIdx]!];
      const hSc = scoreHoldem([hole[0], hole[1], ...runBoard], 7, false);
      const oSc = scoreHoldem([deck[i]!, deck[j]!, ...runBoard], 7, false);
      totalWeight += w;
      if (hSc > oSc) winWeight += w;
      else if (hSc === oSc) tieWeight += w;
    } else {
      let tIdx = nextIndex(deck.length);
      while (tIdx === i || tIdx === j) tIdx = tIdx + 1 < deck.length ? tIdx + 1 : 0;
      let rIdx = nextIndex(deck.length);
      while (rIdx === i || rIdx === j || rIdx === tIdx) {
        rIdx = rIdx + 1 < deck.length ? rIdx + 1 : 0;
      }
      const runBoard = [...board, deck[tIdx]!, deck[rIdx]!];
      const hSc = scoreHoldem([hole[0], hole[1], ...runBoard], 7, false);
      const oSc = scoreHoldem([deck[i]!, deck[j]!, ...runBoard], 7, false);
      totalWeight += w;
      if (hSc > oSc) winWeight += w;
      else if (hSc === oSc) tieWeight += w;
    }
  }

  if (!(totalWeight > 0)) return 0.5;
  if (oppCount === 1) return clamp01((winWeight + 0.5 * tieWeight) / totalWeight);
  const winShare = winWeight / totalWeight;
  const nonLoseShare = (winWeight + tieWeight) / totalWeight;
  const allWin = Math.pow(winShare, oppCount);
  const noneBeat = Math.pow(nonLoseShare, oppCount);
  return clamp01(allWin + 0.5 * Math.max(0, noneBeat - allWin));
}

function isVerifiedOpenJamBully(opponentId: string | null, atMs: number, mindOn: boolean): boolean {
  if (!mindOn || !opponentId) return false;
  const bigBetPrior = OPPONENT_KNOWLEDGE_PEOPLE_PRIORS['holdem.cash.bigBetShare'] ?? 0.42;
  const vpipPrior = peopleAverageOf('nlh', 'cash', 'short', 'vpip') ?? 0.35;
  const betCkPrior =
    peopleAverageOf('nlh', 'cash', 'hu', 'betCheckedTo') ?? NLH_DEFAULT_BET_CHECKED_TO_PRIOR;
  const bigBetRead = decisionOpponentKnowledge(opponentId, 'holdem.cash.bigBetShare', {
    prior: bigBetPrior,
    atMs,
  });
  const vpipRead = decisionOpponentKnowledge(opponentId, 'holdem.cash.vpip', {
    prior: vpipPrior,
    atMs,
  });
  const betCkRead = decisionOpponentKnowledge(opponentId, 'holdem.cash.betWhenCheckedTo', {
    prior: betCkPrior,
    atMs,
  });
  return Boolean(
    bigBetRead &&
    bigBetRead.tier !== 'prior' &&
    bigBetRead.p >= NLH_OPEN_JAM_BULLY_MIN_BIG_BET &&
    vpipRead &&
    vpipRead.tier !== 'prior' &&
    vpipRead.p >= NLH_OPEN_JAM_BULLY_MIN_VPIP &&
    betCkRead &&
    betCkRead.tier !== 'prior' &&
    betCkRead.p >= NLH_OPEN_JAM_BULLY_MIN_BET_CHECKED_TO
  );
}

function isVerifiedPostflopCheckRaiseTrapper(
  opponentId: string | null | undefined,
  atMs: number,
  mindOn: boolean
): boolean {
  if (!mindOn || !opponentId) return false;
  const xrPrior = OPPONENT_KNOWLEDGE_PEOPLE_PRIORS['holdem.cash.checkRaiseRate'] ?? 0.08;
  const xrRead = decisionOpponentKnowledge(opponentId, 'holdem.cash.checkRaiseRate', {
    prior: xrPrior,
    atMs,
  });
  return Boolean(xrRead && xrRead.tier !== 'prior' && xrRead.p >= NLH_HU_IP_NON_TRAPPER_MAX_XR);
}

function isVerifiedHyperAggroPostflopRaiser(
  opponentId: string | null,
  atMs: number,
  mindOn: boolean,
  allowOpenJamBully = false
): boolean {
  if (!mindOn || !opponentId) return false;
  const xrPrior = OPPONENT_KNOWLEDGE_PEOPLE_PRIORS['holdem.cash.checkRaiseRate'] ?? 0.08;
  const bigBetPrior = OPPONENT_KNOWLEDGE_PEOPLE_PRIORS['holdem.cash.bigBetShare'] ?? 0.42;
  const xrRead = decisionOpponentKnowledge(opponentId, 'holdem.cash.checkRaiseRate', {
    prior: xrPrior,
    atMs,
  });
  // Read bigBetShare alongside checkRaiseRate so route trail records both polarity indicators
  const bigBetRead = decisionOpponentKnowledge(opponentId, 'holdem.cash.bigBetShare', {
    prior: bigBetPrior,
    atMs,
  });
  if (xrRead && xrRead.tier !== 'prior') {
    const polarDiscount =
      bigBetRead && bigBetRead.tier !== 'prior' && bigBetRead.p >= bigBetPrior * 1.35 ? 1.05 : 1.0;
    if (xrRead.p >= xrPrior * NLH_HYPER_AGGRO_XR_PRIOR_MULT * polarDiscount) {
      return true;
    }
  }
  return allowOpenJamBully && isVerifiedOpenJamBully(opponentId, atMs, mindOn);
}

function isVerifiedHighFreqCbettor(
  opponentId: string | null,
  atMs: number,
  mindOn: boolean
): boolean {
  if (!mindOn || !opponentId) return false;
  const prior =
    peopleAverageOf('nlh', 'cash', 'hu', 'betCheckedTo') ?? NLH_DEFAULT_BET_CHECKED_TO_PRIOR;
  const read = decisionOpponentKnowledge(opponentId, 'holdem.cash.betWhenCheckedTo', {
    prior,
    atMs,
  });
  return Boolean(read && read.tier !== 'prior' && read.p >= prior * NLH_HIGH_FREQ_CBET_PRIOR_MULT);
}

function hasVerifiedStickyCaller(
  liveOpps: readonly SeatPlayer[],
  atMs: number,
  mindOn: boolean
): boolean {
  if (!mindOn) return false;
  const prior = OPPONENT_KNOWLEDGE_PEOPLE_PRIORS['holdem.cash.foldToBigBet'] ?? 0.49;
  for (const opp of liveOpps) {
    if (opp.is_all_in || !opp.user_id) continue;
    const read = decisionOpponentKnowledge(opp.user_id, 'holdem.cash.foldToBigBet', {
      prior,
      atMs,
    });
    if (read && read.tier !== 'prior' && read.p <= NLH_STICKY_CALLER_MAX_FOLD_TO_BIG_BET) {
      return true;
    }
  }
  return false;
}

function isVerifiedSuperFolder(opponentId: string | null, atMs: number, mindOn: boolean): boolean {
  if (!mindOn || !opponentId) return false;
  const prior =
    peopleAverageOf('nlh', 'cash', 'full', 'foldToBet') ?? SMALL_PROBE_NLH_DEFAULT_FOLD_PRIOR;
  const read = decisionOpponentKnowledge(opponentId, 'holdem.cash.foldToBet', {
    prior,
    atMs,
  });
  return Boolean(read && read.tier !== 'prior' && read.p >= SMALL_PROBE_SUPER_FOLDER_FOLD_RATE);
}

function isVerifiedTightPostflopCheckRaiser(
  opponentId: string | null,
  atMs: number,
  mindOn: boolean
): boolean {
  if (!mindOn || !opponentId) return false;
  const xrPrior = OPPONENT_KNOWLEDGE_PEOPLE_PRIORS['holdem.cash.checkRaiseRate'] ?? 0.08;
  const xrRead = decisionOpponentKnowledge(opponentId, 'holdem.cash.checkRaiseRate', {
    prior: xrPrior,
    atMs,
  });
  if (!xrRead || xrRead.tier === 'prior') return false;
  return xrRead.p <= NLH_TIGHT_XR_MAX_RATE && xrRead.p <= NLH_TIGHT_XR_MAX_PRIOR_RATIO * xrPrior;
}

function isVerifiedHyperBluffCheckRaiser(
  opponentId: string | null,
  atMs: number,
  mindOn: boolean
): boolean {
  if (!mindOn || !opponentId) return false;
  const xrPrior = OPPONENT_KNOWLEDGE_PEOPLE_PRIORS['holdem.cash.checkRaiseRate'] ?? 0.08;
  const xrRead = decisionOpponentKnowledge(opponentId, 'holdem.cash.checkRaiseRate', {
    prior: xrPrior,
    atMs,
  });
  if (!xrRead || xrRead.tier === 'prior') return false;
  return (
    xrRead.p >= NLH_HYPER_BLUFF_XR_MIN_RATE &&
    xrRead.p >= NLH_HYPER_BLUFF_XR_MIN_PRIOR_RATIO * xrPrior
  );
}

function isVerifiedHuIpStickyCallingStation(
  opponentId: string | null | undefined,
  atMs: number,
  mindOn: boolean
): boolean {
  if (!mindOn || !opponentId) return false;
  const foldPrior =
    peopleAverageOf('nlh', 'cash', 'hu', 'foldToBet') ?? SMALL_PROBE_NLH_DEFAULT_FOLD_PRIOR;
  const vpipPrior = peopleAverageOf('nlh', 'cash', 'hu', 'vpip') ?? 0.35;
  const foldRead = decisionOpponentKnowledge(opponentId, 'holdem.cash.foldToBet', {
    prior: foldPrior,
    atMs,
  });
  const vpipRead = decisionOpponentKnowledge(opponentId, 'holdem.cash.vpip', {
    prior: vpipPrior,
    atMs,
  });
  return Boolean(
    foldRead &&
    foldRead.tier !== 'prior' &&
    foldRead.p <= NLH_HU_IP_STATION_MAX_FOLD_TO_BET &&
    vpipRead &&
    vpipRead.tier !== 'prior' &&
    vpipRead.p >= NLH_HU_IP_STATION_MIN_VPIP
  );
}

function hasVerifiedStickyFoldToBetOpponent(
  liveOpps: readonly SeatPlayer[],
  atMs: number,
  mindOn: boolean
): boolean {
  if (!mindOn) return false;
  const foldPrior =
    peopleAverageOf('nlh', 'cash', 'short', 'foldToBet') ?? SMALL_PROBE_NLH_DEFAULT_FOLD_PRIOR;
  for (const opp of liveOpps) {
    if (opp.is_all_in || !opp.user_id) continue;
    const foldRead = decisionOpponentKnowledge(opp.user_id, 'holdem.cash.foldToBet', {
      prior: foldPrior,
      atMs,
    });
    if (foldRead && foldRead.tier !== 'prior' && foldRead.p <= NLH_MW_STICKY_MAX_FOLD_TO_BET) {
      return true;
    }
  }
  return false;
}

/**
 * Evaluates W6A Repairs 1(a), 1(b), 2, and 3(a) polarized `call -> fold` contractions.
 * Always returns `false` at or below the `0.15` token-call line (`potOdds <= 0.18`).
 */
function shouldFoldHoldemCashPolarizedWagerCall(
  spot: HoldemCashPostflopSpot,
  cls: HoldemHandClassification,
  mindOn: boolean
): boolean {
  if (spot.potOdds <= TOKEN_CALL_PRICE || spot.potOdds <= NLH_POLARIZED_CALL_MIN_POT_ODDS) {
    return false;
  }

  // W6A Repair 3(a): Medium Flop/Turn Check-Raise / Raise vs Verified Tight Check-Raiser
  if (
    (spot.street === 'flop' || spot.street === 'turn') &&
    spot.heroWasRaisedOnStreet &&
    !isLargePostflopRaiseWar(spot) &&
    !cls.isGenuineTwoPairPlus &&
    !cls.isOverpair &&
    !(cls.isTopPair && cls.kicker >= 12) &&
    cls.weakPairRedrawOuts < NLH_TIGHT_XR_REDRAW_OUTS_MAX &&
    isVerifiedTightPostflopCheckRaiser(spot.aggressorUserId, spot.atMs, mindOn)
  ) {
    const xrEq = computePolarizedHoldemWagerEquity(
      spot.hole,
      spot.board,
      spot.deadCards,
      spot.liveOpps.length,
      'tight_xr'
    );
    if (xrEq - NLH_TIGHT_XR_CONTRACTION < spot.potOdds + NLH_POLARIZED_CALL_MARGIN) {
      return true;
    }
  }

  const bigBetSharePrior = OPPONENT_KNOWLEDGE_PEOPLE_PRIORS['holdem.cash.bigBetShare'] ?? 0.42;
  const bigBetRead =
    mindOn && spot.aggressorUserId
      ? decisionOpponentKnowledge(spot.aggressorUserId, 'holdem.cash.bigBetShare', {
          prior: bigBetSharePrior,
          atMs: spot.atMs,
        })
      : null;
  const aggrWidth =
    mindOn && spot.aggressorUserId
      ? holdemSharedAggressorExpansionOf(spot.aggressorUserId, spot.atMs, false)
      : 1.0;

  // W6A Repair 2: Scaled Turn & River Overbet (`potFrac >= 1.15`, `1.15x-3.0x+` Pot) Range Contraction
  // Extended in W8D / NLH-B3 to 4-flush / 4-straight beaten river hazards (#63896759, #63843127, #63742571),
  // weak-kicker board-paired trips on multiway / 3-flush boards (#63933996), and non-nut Two-Pair on completed
  // 3-flush boards facing uncapped >=1.15x (or >=1.0x effective) river overbets (#64153782).
  const effOverbetPotFrac = Math.max(spot.potFrac, spot.uncappedPotFrac);
  const qualifiesOverbetSize =
    effOverbetPotFrac >= NLH_OVERBET_MIN_POT_FRAC ||
    (spot.street === 'river' && spot.potFrac >= 1.0 && cls.isNonNutTwoPairOnThreeFlush);
  const vulnerableToOverbet =
    (!cls.isGenuineTwoPairPlus && cls.weakPairRedrawOuts < NLH_OVERBET_REDRAW_OUTS_MIN) ||
    (spot.street === 'river' && cls.hasFourCardBoardBeatHazard) ||
    (spot.street === 'river' && cls.isNonNutTwoPairOnThreeFlush) ||
    ((spot.liveOpps.length >= 2 || cls.isThreeFlushBoard) && cls.isWeakKickerBoardTrips);
  if (
    (spot.street === 'turn' || spot.street === 'river') &&
    qualifiesOverbetSize &&
    vulnerableToOverbet
  ) {
    const verifiedPolarOverbetBluffer = Boolean(
      bigBetRead &&
      bigBetRead.tier !== 'prior' &&
      bigBetRead.p >= NLH_OVERBET_HIGH_BIG_BET_RATIO * bigBetSharePrior
    );
    const exemptStrongTopPairVsOpenJamBully =
      !cls.hasFourCardBoardBeatHazard &&
      !cls.isNonNutTwoPairOnThreeFlush &&
      (cls.isOverpair || cls.isTopPairGoodKickerPlus) &&
      isVerifiedOpenJamBully(spot.aggressorUserId, spot.atMs, mindOn);
    if (
      aggrWidth <= NLH_OVERBET_MAX_AGGR_WIDTH &&
      !verifiedPolarOverbetBluffer &&
      !exemptStrongTopPairVsOpenJamBully
    ) {
      const overbetPenalty = Math.min(
        NLH_OVERBET_MAX_PENALTY,
        NLH_OVERBET_BASE_PENALTY +
          Math.max(0, effOverbetPotFrac - NLH_OVERBET_MIN_POT_FRAC) * NLH_OVERBET_SLOPE
      );
      const overbetEq = computePolarizedHoldemWagerEquity(
        spot.hole,
        spot.board,
        spot.deadCards,
        spot.liveOpps.length,
        'overbet'
      );
      const highEqProtected =
        !cls.hasFourCardBoardBeatHazard &&
        !cls.isNonNutTwoPairOnThreeFlush &&
        overbetEq >= spot.potOdds + NLH_HIGH_EQ_NO_FOLD_MARGIN;
      if (
        !highEqProtected &&
        overbetEq - overbetPenalty < spot.potOdds + NLH_POLARIZED_CALL_MARGIN
      ) {
        return true;
      }
    }
  }

  // NLH-B3 + NLH-B6: 4-card board-beat hazard (4-straight / 4-flush rivers like #64005115 4d4h on 8s 7h 4c Th 5s,
  // and checked-turn river leads >= 0.58x pot like #64169787 TdTs 0-club set on 6c Tc 3c 2c 8h) without the straight/flush.
  const verifiedHighBigBetBluffer = Boolean(
    bigBetRead &&
    bigBetRead.tier !== 'prior' &&
    bigBetRead.p >= NLH_HIGH_BIG_BET_POLAR_RATIO * bigBetSharePrior
  );
  const minFourCardHazardPotFrac =
    spot.priorStreetsWithWagers >= 2 ? NLH_FOUR_CARD_HAZARD_THREE_BARREL_MIN_FRAC : 0.58;
  if (
    spot.street === 'river' &&
    spot.streetWagers <= 1 &&
    !spot.heroWasRaisedOnStreet &&
    spot.potFrac >= minFourCardHazardPotFrac &&
    cls.hasFourCardBoardBeatHazard &&
    aggrWidth <= NLH_THREE_BARREL_MAX_AGGR_WIDTH &&
    !verifiedHighBigBetBluffer
  ) {
    const hazardBarrelEq = computePolarizedHoldemWagerEquity(
      spot.hole,
      spot.board,
      spot.deadCards,
      spot.liveOpps.length,
      'river_three_barrel'
    );
    if (
      hazardBarrelEq - NLH_THREE_BARREL_COMPLETED_DRAW_CONTRACTION <
      spot.potOdds + NLH_POLARIZED_CALL_MARGIN
    ) {
      return true;
    }
  }

  // NLH-B3: OOP river 3rd-pair-or-worse (`cat === 2`, below 2nd board rank) after bricked draw facing 3 barrels (#64161478)
  const secondBoardRank = cls.boardDistinctRanksDesc[1] ?? 0;
  if (
    spot.street === 'river' &&
    !spot.inPosition &&
    spot.streetWagers <= 1 &&
    !spot.heroWasRaisedOnStreet &&
    spot.priorStreetsWithWagers >= 2 &&
    spot.potFrac >= 0.38 &&
    spot.potOdds >= 0.2 &&
    cls.cat === 2 &&
    !cls.pairedBoard &&
    cls.heroOwnPairRank > 0 &&
    cls.heroOwnPairRank < secondBoardRank &&
    aggrWidth <= NLH_THREE_BARREL_MAX_AGGR_WIDTH &&
    !verifiedHighBigBetBluffer
  ) {
    const weakRiverEq = computePolarizedHoldemWagerEquity(
      spot.hole,
      spot.board,
      spot.deadCards,
      spot.liveOpps.length,
      'river_three_barrel'
    );
    if (weakRiverEq - 0.1 < spot.potOdds + NLH_POLARIZED_CALL_MARGIN) {
      return true;
    }
  }

  // W6A Repair 1(a) & 1(b): River Single Unraised Big Bet (`potFrac >= 0.65`) Bare/Board-Paired 1-Pair Defense
  if (
    spot.street === 'river' &&
    spot.streetWagers <= 1 &&
    !spot.heroWasRaisedOnStreet &&
    spot.potFrac >= NLH_RIVER_BIG_BET_MIN_POT_FRAC &&
    !cls.isGenuineTwoPairPlus &&
    cls.cat <= 3
  ) {
    // 1(a): Verified Value-Heavy Low-`bigBetShare` Bettor (`<= 0.72 * prior`)
    if (
      bigBetRead &&
      bigBetRead.tier !== 'prior' &&
      bigBetRead.p <= NLH_LOW_BIG_BET_SHARE_RATIO * bigBetSharePrior &&
      !(cls.isOverpair && cls.heroOwnPairRank >= 13)
    ) {
      const penalty =
        bigBetRead.p <= NLH_VERY_LOW_BIG_BET_SHARE_RATIO * bigBetSharePrior
          ? NLH_VERY_LOW_BIG_BET_CONTRACTION
          : NLH_LOW_BIG_BET_CONTRACTION;
      const riverEq = computePolarizedHoldemWagerEquity(
        spot.hole,
        spot.board,
        spot.deadCards,
        spot.liveOpps.length,
        'river_big_bet'
      );
      if (riverEq - penalty < spot.potOdds + NLH_POLARIZED_CALL_MARGIN) {
        return true;
      }
    }

    // 1(b): `80-149bb` Multi-Street Barrel (`priorStreetsWithWagers >= 2`) `>= 68%` Pot River Bet
    if (
      spot.effStackBb >= NLH_THREE_BARREL_MIN_EFF_BB &&
      spot.effStackBb < NLH_THREE_BARREL_MAX_EFF_BB &&
      spot.priorStreetsWithWagers >= 2 &&
      spot.potFrac >= NLH_THREE_BARREL_MIN_POT_FRAC &&
      aggrWidth <= NLH_THREE_BARREL_MAX_AGGR_WIDTH &&
      !verifiedHighBigBetBluffer &&
      !cls.isOverpair &&
      !(cls.isTopPair && cls.kicker >= 13)
    ) {
      const penalty = cls.isCompletedDrawRiverBoard
        ? NLH_THREE_BARREL_COMPLETED_DRAW_CONTRACTION
        : NLH_THREE_BARREL_BASE_CONTRACTION;
      const barrelEq = computePolarizedHoldemWagerEquity(
        spot.hole,
        spot.board,
        spot.deadCards,
        spot.liveOpps.length,
        'river_three_barrel'
      );
      if (
        barrelEq < spot.potOdds + NLH_HIGH_EQ_NO_FOLD_MARGIN &&
        barrelEq - penalty < spot.potOdds + NLH_POLARIZED_CALL_MARGIN
      ) {
        return true;
      }
    }
  }

  return false;
}

function isLargePostflopRaiseWar(spot: HoldemCashPostflopSpot): boolean {
  if (!spot.facingBet) return false;
  const isPostflopRaise = spot.heroWasRaisedOnStreet || spot.streetWagers >= 2;
  if (!isPostflopRaise) return false;
  return (
    (spot.incCallBb >= NLH_RAISE_WAR_MIN_CALL_BB &&
      spot.raiseToBetRatio >= NLH_RAISE_WAR_CALL_BB_MIN_RATIO &&
      spot.potOdds >= NLH_RAISE_WAR_CALL_BB_MIN_POT_ODDS) ||
    (spot.raiseToBetRatio >= NLH_RAISE_WAR_MIN_RATIO && spot.potOdds >= NLH_RAISE_WAR_MIN_POT_ODDS)
  );
}

function shouldFoldPostflopRaiseWarOrMultiwayTurnRaise(
  spot: HoldemCashPostflopSpot,
  cls: HoldemHandClassification,
  mindOn: boolean
): boolean {
  const isPostflopRaise = spot.heroWasRaisedOnStreet || spot.streetWagers >= 2;
  if (!spot.facingBet || !isPostflopRaise) return false;

  const allowBullyDefense =
    !cls.hasFourCardBoardBeatHazard && (cls.isOverpair || cls.isTopPairGoodKickerPlus);

  // NLH-B3: Fold 2nd-pair-or-worse (`!isOverpair && !isTopPair && redrawOuts < 6`) when Hero's own Turn/River bet
  // is raised (`heroWasRaisedOnStreet && incCallBb >= 10 && potOdds >= 0.16`, e.g. #64066871 AdQd on Qs-3c-Kc-7s).
  if (
    (spot.street === 'turn' || spot.street === 'river') &&
    spot.heroWasRaisedOnStreet &&
    spot.incCallBb >= 10 &&
    spot.potOdds >= 0.16 &&
    cls.isBareOnePairOrBoardPairedOnePair &&
    !cls.isGenuineTwoPairPlus &&
    !cls.isOverpair &&
    !cls.isTopPair &&
    !cls.isTopCardPairedValueEquiv &&
    cls.weakPairRedrawOuts < NLH_TIGHT_XR_REDRAW_OUTS_MAX &&
    !isVerifiedHyperAggroPostflopRaiser(spot.aggressorUserId, spot.atMs, mindOn, false) &&
    !isVerifiedHyperBluffCheckRaiser(spot.aggressorUserId, spot.atMs, mindOn)
  ) {
    const raisedWeakPairEq = computePolarizedHoldemWagerEquity(
      spot.hole,
      spot.board,
      spot.deadCards,
      spot.liveOpps.length,
      'tight_xr'
    );
    if (raisedWeakPairEq - NLH_TIGHT_XR_CONTRACTION < spot.potOdds + NLH_POLARIZED_CALL_MARGIN) {
      return true;
    }
  }

  // NLH-B3: Fold non-top Two-Pair / 1-card board-paired Trips facing a Turn/River 3-bet jam
  // (`streetWagers >= 3 && incCallBb >= 45`) vs non-maniacs (#64086556 6hTc, #64158335 Ah9d).
  if (
    (spot.street === 'turn' || spot.street === 'river') &&
    spot.streetWagers >= 3 &&
    spot.incCallBb >= 45 &&
    spot.potOdds > TOKEN_CALL_PRICE &&
    ((cls.cat === 3 && !cls.isTopTwoPair) || cls.isOneCardBoardTrips) &&
    cls.cleanDrawOuts < NLH_RAISE_WAR_REDRAW_OUTS_MIN &&
    !isVerifiedHyperAggroPostflopRaiser(spot.aggressorUserId, spot.atMs, mindOn, false)
  ) {
    const aggrWidth3b =
      mindOn && spot.aggressorUserId
        ? holdemSharedAggressorExpansionOf(spot.aggressorUserId, spot.atMs, false)
        : 1.0;
    if (aggrWidth3b <= NLH_OVERBET_MAX_AGGR_WIDTH) {
      const jam3bEq = computePolarizedHoldemWagerEquity(
        spot.hole,
        spot.board,
        spot.deadCards,
        spot.liveOpps.length,
        'three_bet_jam'
      );
      if (jam3bEq - 0.08 < spot.potOdds + NLH_POLARIZED_CALL_MARGIN) {
        return true;
      }
    }
  }

  // W8D Fix 1d: Multiway (`liveOpps.length >= 2`) `>= 45bb` turn raise with non-top-pair weak pair (#63731763 JT 3rd pair)
  if (
    spot.street === 'turn' &&
    spot.liveOpps.length >= 2 &&
    spot.incCallBb >= NLH_MW_TURN_RAISE_MIN_CALL_BB &&
    spot.potOdds > TOKEN_CALL_PRICE &&
    cls.isBareOnePairOrBoardPairedOnePair &&
    !cls.isGenuineTwoPairPlus &&
    !cls.isOverpair &&
    !cls.isTopPair &&
    cls.weakPairRedrawOuts < NLH_RAISE_WAR_REDRAW_OUTS_MIN &&
    !isVerifiedHyperAggroPostflopRaiser(spot.aggressorUserId, spot.atMs, mindOn, false)
  ) {
    const mwTurnEq = computePolarizedHoldemWagerEquity(
      spot.hole,
      spot.board,
      spot.deadCards,
      spot.liveOpps.length,
      'tight_xr'
    );
    const mwContraction = 0.12 + 0.04 * Math.min(2, spot.liveOpps.length - 1);
    if (mwTurnEq - mwContraction < spot.potOdds + NLH_POLARIZED_CALL_MARGIN) {
      return true;
    }
  }

  const vulnerableToRaiseWar =
    (cls.isBareOnePairOrBoardPairedOnePair && !cls.isGenuineTwoPairPlus) ||
    ((spot.liveOpps.length >= 2 || cls.isThreeFlushBoard) && cls.isWeakKickerBoardTrips);
  if (
    !isLargePostflopRaiseWar(spot) ||
    !vulnerableToRaiseWar ||
    cls.cleanDrawOuts >= NLH_RAISE_WAR_REDRAW_OUTS_MIN
  ) {
    return false;
  }

  if (
    isVerifiedHyperAggroPostflopRaiser(spot.aggressorUserId, spot.atMs, mindOn, allowBullyDefense)
  ) {
    return false;
  }

  // W8D Fix 1b & 1c: On flop, preserve Overpair / TopPairGoodKicker+ when equity clears
  // `Math.max(0.64, potOdds + 0.26)` (#63933564, #63946708), and never fold `>= potOdds + 0.30`.
  if (spot.street === 'flop' && !cls.hasFourCardBoardBeatHazard) {
    const isExtremeFlopJam =
      spot.potFrac >= NLH_OVERBET_MIN_POT_FRAC || spot.raiseToBetRatio >= 4.5;
    const flopRaiseEq = isExtremeFlopJam
      ? computePolarizedHoldemWagerEquity(
          spot.hole,
          spot.board,
          spot.deadCards,
          spot.liveOpps.length,
          'tight_xr'
        )
      : computeDeterministicHoldemRangeEquity(
          spot.hole,
          spot.board,
          spot.deadCards,
          spot.liveOpps.length,
          0.48,
          false
        );
    if (
      (cls.isOverpair || cls.isTopPairGoodKickerPlus) &&
      flopRaiseEq >=
        Math.max(NLH_FLOP_RAISE_WAR_KEEP_MIN_EQ, spot.potOdds + NLH_FLOP_RAISE_WAR_KEEP_MARGIN)
    ) {
      return false;
    }
    if (flopRaiseEq >= spot.potOdds + NLH_HIGH_EQ_NO_FOLD_MARGIN) {
      return false;
    }
  } else if (!cls.hasFourCardBoardBeatHazard) {
    const raiseEq = computePolarizedHoldemWagerEquity(
      spot.hole,
      spot.board,
      spot.deadCards,
      spot.liveOpps.length,
      'tight_xr'
    );
    if (raiseEq >= spot.potOdds + NLH_HIGH_EQ_NO_FOLD_MARGIN) {
      return false;
    }
  }

  return true;
}

function buildCallDecision(
  base: HorseDecision,
  spot: HoldemCashPostflopSpot,
  legalize: (d: HorseDecision) => HorseDecision
): HorseDecision {
  const proposed: HorseDecision =
    spot.rawToCall >= spot.stack - 0.005
      ? { ...base, action: 'all_in', amount: undefined }
      : { ...base, action: 'call', amount: round2(spot.toCall) };
  if (proposed.action === 'all_in') delete proposed.amount;
  const legal = legalize(proposed);
  return legal.action === 'call' || legal.action === 'all_in' ? legal : base;
}

function buildFoldDecision(base: HorseDecision): HorseDecision {
  const next: HorseDecision = { ...base, action: 'fold' };
  delete next.amount;
  return next;
}

function hasHighFlushOrFourStraightBlocker(
  hole: readonly [Card, Card],
  board: readonly Card[],
  requireThreeFlushQueenPlusOop: boolean
): boolean {
  const suitCounts = new Map<string, number>();
  const boardRanks = new Set<number>();
  for (const bc of board) {
    suitCounts.set(bc.suit, (suitCounts.get(bc.suit) ?? 0) + 1);
    const rv = RANK_VAL[bc.rank] ?? 0;
    if (rv > 0) {
      boardRanks.add(rv);
      if (rv === 14) boardRanks.add(1);
    }
  }
  for (const [s, cnt] of suitCounts) {
    if (cnt >= 4) {
      const boardHasAce = board.some((bc) => bc.suit === s && bc.rank === 'A');
      const boardHasKing = board.some((bc) => bc.suit === s && bc.rank === 'K');
      if (!(boardHasAce && boardHasKing)) {
        const holdsTenPlus = hole.some((hc) => hc.suit === s && (RANK_VAL[hc.rank] ?? 0) >= 10);
        if (!holdsTenPlus) return false;
      }
    } else if (cnt === 3 && requireThreeFlushQueenPlusOop) {
      const holdsQueenPlus = hole.some((hc) => hc.suit === s && (RANK_VAL[hc.rank] ?? 0) >= 12);
      if (!holdsQueenPlus) return false;
    }
  }
  if (board.length >= 4) {
    const straightBlockers = new Set<number>();
    let fourStraight = false;
    if (boardRanks.has(2) && boardRanks.has(3) && boardRanks.has(4) && boardRanks.has(5)) {
      fourStraight = true;
      straightBlockers.add(14);
      straightBlockers.add(6);
      straightBlockers.add(7);
    }
    for (let lo = 3; lo <= 10; lo++) {
      let inWin = 0;
      const missing: number[] = [];
      for (let r = lo; r <= lo + 4; r++) {
        if (boardRanks.has(r)) inWin++;
        else missing.push(r);
      }
      if (inWin >= 4) {
        fourStraight = true;
        for (const mr of missing) straightBlockers.add(mr);
        if (
          boardRanks.has(lo) &&
          boardRanks.has(lo + 1) &&
          boardRanks.has(lo + 2) &&
          boardRanks.has(lo + 3)
        ) {
          if (lo - 1 >= 1) straightBlockers.add(lo - 1 === 1 ? 14 : lo - 1);
          if (lo + 4 <= 14) straightBlockers.add(lo + 4);
          if (lo + 5 <= 14) straightBlockers.add(lo + 5);
        }
      }
    }
    if (fourStraight) {
      const holdsStrBlocker = hole.some((hc) => straightBlockers.has(RANK_VAL[hc.rank] ?? 0));
      if (!holdsStrBlocker) return false;
    }
  }
  return true;
}

function qualifiesCappedLineBlockerAir(
  hole: readonly [Card, Card],
  board: readonly Card[],
  cls: HoldemHandClassification,
  inPosition: boolean
): boolean {
  if (!hasHighFlushOrFourStraightBlocker(hole, board, !inPosition)) return false;
  const suitCounts = new Map<string, number>();
  for (const bc of board) suitCounts.set(bc.suit, (suitCounts.get(bc.suit) ?? 0) + 1);
  for (const [s, cnt] of suitCounts) {
    if (cnt === 3) {
      if (hole.some((hc) => hc.suit === s && (RANK_VAL[hc.rank] ?? 0) >= 12)) return true;
    }
  }
  const topBoardRank = cls.boardDistinctRanksDesc[0] ?? 0;
  return hole.some((hc) => {
    const rv = RANK_VAL[hc.rank] ?? 0;
    return rv >= 13 || (cls.pairedBoard && topBoardRank > 0 && rv === topBoardRank);
  });
}

function isDynamicOrConnectedFlop(board: readonly Card[]): boolean {
  if (board.length !== 3) return false;
  const suits = new Set(board.map((c) => c.suit));
  if (suits.size <= 2) return true;
  const ranks = [...new Set(board.map((c) => RANK_VAL[c.rank] ?? 0))].sort((a, b) => b - a);
  if (ranks.length >= 2 && ranks[0]! - ranks[1]! <= 3) return true;
  if (ranks.length >= 3 && ranks[1]! - ranks[2]! <= 3) return true;
  if (ranks.includes(14)) {
    const lowWheel = ranks.filter((r) => r !== 14 && r <= 5);
    if (lowWheel.length >= 1) return true;
  }
  return false;
}

/**
 * Guard consulted inside `maniacCallDown` when `isW4cOptionActive(opts)` is true so
 * `maniac_call_down` never buys back bare unpaired `cat === 1` hands facing `>= 50%` pot
 * turn/river barrels, double-paired board-only `Queen-high`-or-worse turn/river calls,
 * or non-hyper-aggro bare 1-pair deep postflop raise-wars in 2-card NLH cash.
 */
export function shouldWithholdHoldemCashManiacCallDown(
  player: SeatPlayer,
  gs: HorseGameStateV2,
  vi: VariantInfo,
  opts: HorseDecideOpts
): boolean {
  if (!isW4cOptionActive(opts)) return false;
  try {
    const spot = parseHoldemCashPostflopSpot(player, gs, vi, opts);
    if (!spot || !spot.facingBet) return false;
    const cls = classifyHoldemPostflopHand(spot.hole, spot.board, spot.deadCards, vi);
    const mindOn = opts.mind !== false;

    // 2b: Double-paired board-only non-Ace (Queen-high or worse) turn/river bet or raise (#63870375)
    if (
      (spot.street === 'turn' || spot.street === 'river') &&
      cls.isDoublePairedBoardOnlyQueenOrWorse &&
      spot.potOdds > NLH_DOUBLE_PAIRED_BOARD_CHOP_MIN_POT_ODDS &&
      NLH_DOUBLE_PAIRED_BOARD_CHOP_MAX_EQ < spot.potOdds
    ) {
      return true;
    }

    // NLH-B3: Multiway (`liveOpps.length >= 2`) unpaired air (`cat === 1` or board-pair-only `cat === 2 && !heroHasOwnPair`,
    // `cleanDrawOuts < 4`) peel fold on `incCallBb >= 10` even when `0.09 < potOdds <= 0.15` (#64053224 KdJd 4-way 3-bet pot).
    const isUnpairedMultiwayAir =
      cls.cat === 1 || (cls.cat === 2 && cls.pairedBoard && !cls.heroHasOwnPair);
    if (
      spot.liveOpps.length >= 2 &&
      isUnpairedMultiwayAir &&
      cls.cleanDrawOuts < 4 &&
      spot.incCallBb >= 10 &&
      spot.potOdds > 0.09
    ) {
      const mwAirEq = computePolarizedHoldemWagerEquity(
        spot.hole,
        spot.board,
        spot.deadCards,
        spot.liveOpps.length,
        'river_big_bet'
      );
      if (mwAirEq < spot.potOdds) {
        return true;
      }
    }

    // Tiny-bet line: never block a genuine <= 0.15 token call outside the priced exceptions above
    if (spot.potOdds <= TOKEN_CALL_PRICE) return false;

    // 2a: Bare unpaired high-card (`cat === 1`, `< 6` clean outs) facing turn/river barrels
    if (
      cls.cat === 1 &&
      cls.cleanDrawOuts < NLH_BARE_HIGH_CARD_MIN_CLEAN_OUTS &&
      (spot.street === 'turn' || spot.street === 'river') &&
      (spot.potFrac >= NLH_MANIAC_BARREL_BLOCK_POT_FRAC ||
        (spot.potFrac >= NLH_BARE_HIGH_CARD_MIN_POT_FRAC &&
          spot.potOdds >= NLH_BARE_HIGH_CARD_MIN_POT_ODDS))
    ) {
      return true;
    }

    // 1B: Deep postflop raise-war / multiway >=45bb turn raise with bare 1-pair / board-paired 1-pair
    if (shouldFoldPostflopRaiseWarOrMultiwayTurnRaise(spot, cls, mindOn)) {
      return true;
    }

    // W6A Repairs 1(a), 1(b), 2, and 3(a): block maniac_call_down from overriding polarized folds
    if (shouldFoldHoldemCashPolarizedWagerCall(spot, cls, mindOn)) {
      return true;
    }

    return false;
  } catch {
    return false;
  }
}

/**
 * Applies Wave-5 W5B 2-card NLH cash postflop discipline inside the reference pipeline
 * before `maniac_call_down`.
 */
export function applyHoldemPostflopDiscipline(
  decision: HorseDecision,
  player: SeatPlayer,
  gs: HorseGameStateV2,
  vi: VariantInfo,
  opts: HorseDecideOpts,
  legalize: (d: HorseDecision) => HorseDecision,
  passMode: 'standalone' | 'pre' | 'post' = 'standalone'
): HorseDecision {
  if (!isW4cOptionActive(opts)) return decision;
  try {
    const spot = parseHoldemCashPostflopSpot(player, gs, vi, opts);
    if (!spot) return decision;

    const cls = classifyHoldemPostflopHand(spot.hole, spot.board, spot.deadCards, vi);
    const mindOn = opts.mind !== false;

    if (passMode === 'post') {
      if (!spot.facingBet) {
        if (spot.street !== 'turn' && spot.street !== 'river') return decision;
        const postOpenBet =
          decision.action === 'bet' && fin(decision.amount) && decision.amount > 0;
        const postOpenJam = decision.action === 'all_in' && spot.stack > 0.005;
        const canCheckPost = !Array.isArray(gs.legalActions) || gs.legalActions.includes('check');
        if (!(postOpenBet || postOpenJam) || !canCheckPost) return decision;
        const postWagerAmt = postOpenBet ? decision.amount! : spot.stack;
        const postWagerFrac = postWagerAmt / Math.max(spot.pot, 1e-9);
        const checkPost = (): HorseDecision => {
          const checked: HorseDecision = { ...decision, action: 'check' };
          delete checked.amount;
          const legalCheck = legalize(checked);
          return legalCheck.action === 'check' ? legalCheck : decision;
        };
        // NLH-B6 Addendum #1: Never let post-discipline people-bluff steps bypass Branch A pot-control & spew guards:
        // (a) 5-card board straight/flush chop (`playsBoardOnly`, #64166258 ThAd OOP on 3-heart 6h 4d 8h 5h 7s, or multiway;
        //     explicit `holdemMultiwayOpeningBluffIsPriced` owns multiway board-tie bluffs, and 2-way non-3-flush HU board ties
        //     remain owned by `holdemRiverBluffFoldIsPricedByPosition`).
        if (
          spot.street === 'river' &&
          cls.heroScore <= cls.boardScore &&
          ((spot.liveOpps.length >= 2 && opts.holdemMultiwayOpeningBluffIsPriced !== true) ||
            opts.holdemRiverBluffFoldIsPricedByPosition === true ||
            (!spot.inPosition && cls.isThreeFlushBoard && spot.liveOpps.length === 1))
        ) {
          return checkPost();
        }
        // (b) River non-top-pair 2nd/3rd/underpair self-value-cut / bluff override (#64166685 9s8d on 2s Th 3d 9c 3c)
        const isPostTopPairedProtected =
          cls.isTopCardPairedValueEquiv &&
          !cls.hasFourCardBoardBeatHazard &&
          ((spot.inPosition && spot.liveOpps.length === 1) ||
            (spot.liveOpps.length >= 2 &&
              spot.liveOpps.length <= 3 &&
              computeDeterministicHoldemRangeEquity(
                spot.hole,
                spot.board,
                spot.deadCards,
                spot.liveOpps.length,
                spot.inPosition || spot.priorStreetCheckedThrough ? 0.16 : 0.3,
                false
              ) >= (spot.inPosition ? 0.62 : 0.68)));
        if (
          spot.street === 'river' &&
          cls.isBareOnePairOrBoardPairedOnePair &&
          !cls.isGenuineTwoPairPlus &&
          cls.heroHasOwnPair &&
          !cls.isOverpair &&
          !cls.isTopPair &&
          !isPostTopPairedProtected &&
          (postWagerFrac > NLH_RIVER_NON_TOP_PAIR_OPEN_TRIGGER_FRAC + 1e-9 ||
            (!spot.inPosition && postWagerFrac <= 0.36 + 1e-9))
        ) {
          return checkPost();
        }
        // (c) Multiway OOP pure-air donk bluff when prior street had action
        if (
          spot.liveOpps.length >= 2 &&
          !spot.inPosition &&
          !spot.priorStreetCheckedThrough &&
          !cls.heroHasOwnPair &&
          !cls.isGenuineTwoPairPlus &&
          cls.cat <= 3 &&
          cls.cleanDrawOuts < 4
        ) {
          return checkPost();
        }
        // (d) OOP 3-flush / 4-straight turn or river zero-blocker & <4-clean-out pure bluff into 3-bet pot or >=0.70x caller (#64166097, #64165533)
        if (
          !spot.inPosition &&
          !cls.heroHasOwnPair &&
          !cls.isGenuineTwoPairPlus &&
          (cls.isThreeFlushBoard || cls.hasFourCardBoardBeatHazard) &&
          cls.strongCleanDrawOuts < 4 &&
          !hasHighFlushOrFourStraightBlocker(spot.hole, spot.board, true) &&
          (spot.preflopRaises >= 2 || spot.oppCalledBigPriorStreetWager)
        ) {
          return checkPost();
        }
        return decision;
      }
      if (spot.street !== 'river') return decision;
      const postIsRaising =
        decision.action === 'raise' ||
        (decision.action === 'all_in' && spot.stack > spot.rawToCall + 0.005);
      const postIsCalling =
        decision.action === 'call' ||
        (decision.action === 'all_in' && spot.stack <= spot.rawToCall + 0.005);
      const bigBetSharePrior = OPPONENT_KNOWLEDGE_PEOPLE_PRIORS['holdem.cash.bigBetShare'] ?? 0.42;
      const bigBetRead =
        mindOn && spot.aggressorUserId
          ? decisionOpponentKnowledge(spot.aggressorUserId, 'holdem.cash.bigBetShare', {
              prior: bigBetSharePrior,
              atMs: spot.atMs,
            })
          : null;
      const verifiedValueHeavyBigBet = Boolean(
        bigBetRead &&
        bigBetRead.tier !== 'prior' &&
        bigBetRead.p <= NLH_LOW_BIG_BET_SHARE_RATIO * bigBetSharePrior
      );
      // W8D Fix 6a + NLH-B3: Never let holdem_river_facing_bet_on_people un-fold a 4-card board-beat river hazard
      // (#63896759, #63843127, #63742571, #64005115), a 3-flush non-nut Two-Pair river overbet (#64153782),
      // or a verified low-bigBetShare value-heavy river big bet (W6A 1a).
      const ownedByCheckedFlopTurnRiverPlan =
        opts.holdemTurnFacingBetAfterCheckedFlopIsPeoplePriced === true &&
        spot.liveOpps.length === 1 &&
        spot.priorStreetsWithWagers <= 1;
      if (
        !ownedByCheckedFlopTurnRiverPlan &&
        (postIsCalling || postIsRaising) &&
        (cls.hasFourCardBoardBeatHazard ||
          cls.isNonNutTwoPairOnThreeFlush ||
          verifiedValueHeavyBigBet) &&
        shouldFoldHoldemCashPolarizedWagerCall(spot, cls, mindOn)
      ) {
        return buildFoldDecision(decision);
      }
      // W8D Fix 3b: HU delayed river probe bluff-catcher rescue after holdem_river_facing_bet_on_people
      if (
        decision.action === 'fold' &&
        !decision.continuationGuard &&
        spot.liveOpps.length === 1 &&
        spot.priorStreetCheckedThrough &&
        spot.potFrac <= NLH_RIVER_DELAYED_PROBE_MAX_POT_FRAC + 1e-9 &&
        opts.holdemTurnFacingBetAfterCheckedFlopIsPeoplePriced !== true &&
        spot.streetWagers <= 1 &&
        !spot.heroWasRaisedOnStreet &&
        spot.heroStreetInvested <= 0.005 &&
        spot.preflopRaises <= 2 &&
        (!Array.isArray(gs.legalActions) ||
          gs.legalActions.includes('call') ||
          gs.legalActions.includes('all_in')) &&
        !cls.hasFourCardBoardBeatHazard &&
        cls.isRiverDelayedProbeBluffCatcher &&
        !shouldFoldHoldemCashPolarizedWagerCall(spot, cls, mindOn)
      ) {
        const aggrWidth =
          mindOn && spot.aggressorUserId
            ? holdemSharedAggressorExpansionOf(spot.aggressorUserId, spot.atMs, false, {
                street: spot.street,
                betToPot: spot.potFrac,
                isMultiBarrel: spot.priorStreetsWithWagers >= 2,
                priorStreetCheckedThrough: spot.priorStreetCheckedThrough,
                board: spot.board,
              })
            : 1.0;
        if (aggrWidth >= NLH_RIVER_DELAYED_PROBE_MIN_AGGR_WIDTH) {
          const heroEq = computeDeterministicHoldemRangeEquity(
            spot.hole,
            spot.board,
            spot.deadCards,
            1,
            0.42,
            false
          );
          if (heroEq >= spot.potOdds + NLH_RIVER_DELAYED_PROBE_MARGIN) {
            return buildCallDecision(decision, spot, legalize);
          }
        }
      }
      return decision;
    }

    // -------------------------------------------------------------------------
    // BRANCH A: NOT FACING A WAGER (`toCall === 0`) — Value Extraction & Multiway Pot-Control
    // -------------------------------------------------------------------------
    if (!spot.facingBet) {
      const canCheck = !Array.isArray(gs.legalActions) || gs.legalActions.includes('check');
      const restrainedWeakTripsOrUnderfull =
        cls.isTripsOnBoardUnderfull ||
        ((spot.liveOpps.length >= 2 || cls.isThreeFlushBoard) && cls.isWeakKickerBoardTrips);

      const snapTurnPostBetLowRiverSpr = (cand: HorseDecision): HorseDecision => {
        if (
          spot.street !== 'turn' ||
          cand.action !== 'bet' ||
          !fin(cand.amount) ||
          !(cand.amount > 0) ||
          cls.hasFourCardBoardBeatHazard ||
          restrainedWeakTripsOrUnderfull ||
          (cls.isThreeFlushBoard && !cls.isGenuineTwoPairPlus) ||
          !(
            cls.isGenuineTwoPairPlus ||
            cls.isOverpair ||
            cls.isTopPairGoodKickerPlus ||
            cls.isTopCardPairedValueEquiv
          )
        ) {
          return cand;
        }
        const effTurnStack =
          spot.maxOppBehind > 0.005 ? Math.min(spot.stack, spot.maxOppBehind) : spot.stack;
        const effBehindAfterBet = effTurnStack - cand.amount;
        const postBetSpr = effBehindAfterBet / Math.max(spot.pot + 2 * cand.amount, 1e-9);
        if (!(effBehindAfterBet > 0.005 && postBetSpr < NLH_TURN_POST_BET_MIN_RIVER_SPR)) {
          return cand;
        }
        const turnSnapEq = computeDeterministicHoldemRangeEquity(
          spot.hole,
          spot.board,
          spot.deadCards,
          spot.liveOpps.length,
          0.42,
          false
        );
        const canAllIn = !Array.isArray(gs.legalActions) || gs.legalActions.includes('all_in');
        const canBet = !Array.isArray(gs.legalActions) || gs.legalActions.includes('bet');
        if (
          (effTurnStack <= 1.25 * spot.pot + 1e-9 && turnSnapEq >= 0.72) ||
          (effTurnStack <= 0.85 * spot.pot + 1e-9 && turnSnapEq >= 0.66)
        ) {
          if (spot.stack <= 1.25 * spot.pot + 1e-9 && canAllIn) {
            const jammed: HorseDecision = { ...cand, action: 'all_in' };
            delete jammed.amount;
            const legalJam = legalize(jammed);
            if (legalJam.action === 'all_in' || legalJam.action === 'bet') return legalJam;
          } else if (spot.liveOpps.length === 1 && canBet) {
            const maxBet = fin(gs.maxRaiseTo) ? Math.min(spot.stack, gs.maxRaiseTo) : spot.stack;
            const commitAmt = round2(Math.min(maxBet, effTurnStack));
            if (commitAmt > 0.005) {
              const legalCommit = legalize({ ...cand, action: 'bet', amount: commitAmt });
              if (legalCommit.action === 'bet' || legalCommit.action === 'all_in')
                return legalCommit;
            }
          }
        }
        if (canBet) {
          const spr = effTurnStack / Math.max(spot.pot, 1e-9);
          const geoFrac = (Math.sqrt(1 + 2 * spr) - 1) / 2;
          const minBet = Math.max(
            fin(gs.minRaiseTo) ? gs.minRaiseTo : 0,
            fin(gs.minRaise) ? gs.minRaise : 0,
            spot.bb,
            0.01
          );
          const maxBet = fin(gs.maxRaiseTo) ? Math.min(spot.stack, gs.maxRaiseTo) : spot.stack;
          if (maxBet >= minBet) {
            const geoAmt = round2(Math.min(maxBet, Math.max(minBet, spot.pot * geoFrac)));
            if (geoAmt < effTurnStack - 0.005) {
              const legalGeo = legalize({ ...cand, action: 'bet', amount: geoAmt });
              if (legalGeo.action === 'bet') return legalGeo;
            }
          }
        }
        return cand;
      };

      const resolveBranchA = (): HorseDecision => {
        const isOpeningBet =
          decision.action === 'bet' && fin(decision.amount) && decision.amount > 0;
        const isOpeningAllIn = decision.action === 'all_in' && spot.stack > 0.005;

        // NLH-B3: OOP PFR Wet-Flop Check-Range Protection on `Low/Mid-Wet` (`<= J`-high connected 2-tone/monotone) flops:
        // Check `< 6`-out air 100%, and deterministically trap-check `~30%` of `Overpair / TPTK / Pocket Sets` via
        // `holdemSpotHashUnit` (ZERO `Math.random` / `fastRandom`) so OOP check ranges are never 85% air-capped.
        if (
          spot.street === 'flop' &&
          !spot.inPosition &&
          spot.heroWasPreflopAggressor &&
          !spot.oppReraisedPreflop &&
          cls.isLowMidWetFlop &&
          (isOpeningBet || isOpeningAllIn) &&
          canCheck
        ) {
          if (cls.cat === 1 && cls.cleanDrawOuts < NLH_BARE_HIGH_CARD_MIN_CLEAN_OUTS) {
            const checkedAir: HorseDecision = { ...decision, action: 'check' };
            delete checkedAir.amount;
            const legalCheck = legalize(checkedAir);
            if (legalCheck.action === 'check') return legalCheck;
          } else if (cls.isOverpair || (cls.isTopPair && cls.kicker >= 13) || cls.isPocketSet) {
            const priorStab =
              peopleAverageOf('nlh', 'cash', 'hu', 'betCheckedTo') ??
              NLH_DEFAULT_BET_CHECKED_TO_PRIOR;
            const oppId = spot.liveOpps.length === 1 ? (spot.liveOpps[0]?.user_id ?? null) : null;
            const stabRead =
              mindOn && oppId
                ? decisionOpponentKnowledge(oppId, 'holdem.cash.betWhenCheckedTo', {
                    prior: priorStab,
                    atMs: spot.atMs,
                  })
                : null;
            const verifiedNeverStabs = Boolean(
              stabRead && stabRead.tier !== 'prior' && stabRead.p < 0.18
            );
            if (!verifiedNeverStabs) {
              const trapU = holdemSpotHashUnit(
                spot.hole,
                spot.board,
                'oop_wet_flop_trap',
                spot.pot,
                0,
                0x5f31
              );
              if (trapU < NLH_OOP_WET_FLOP_TRAP_CHECK_FRAC) {
                const checkedTrap: HorseDecision = { ...decision, action: 'check' };
                delete checkedTrap.amount;
                const legalCheck = legalize(checkedTrap);
                if (legalCheck.action === 'check') return legalCheck;
              }
            }
          }
        }

        // W6A Repair 4(b) + W8D Fix 5a: Multiway (`3+`-way) Weak-Pair Opening C-Bet / Lead Pot-Control
        if (
          (isOpeningBet || isOpeningAllIn) &&
          spot.liveOpps.length >= 2 &&
          (isOpeningBet ? decision.amount! : spot.stack) / Math.max(spot.pot, 1e-9) >=
            NLH_MW_WEAK_PAIR_CBET_MIN_FRAC &&
          canCheck &&
          cls.isBareOnePairOrBoardPairedOnePair &&
          !cls.isGenuineTwoPairPlus &&
          cls.cat >= 2 &&
          !cls.isTopPair &&
          !cls.isOverpair &&
          !cls.isTopCardPairedValueEquiv &&
          cls.weakPairRedrawOuts < NLH_MW_WEAK_PAIR_MAX_REDRAW_OUTS
        ) {
          const isFourPlusWayOrStickyField =
            spot.liveOpps.length >= 3 ||
            hasVerifiedStickyFoldToBetOpponent(spot.liveOpps, spot.atMs, mindOn);
          if (isFourPlusWayOrStickyField) {
            const mwEq = computeDeterministicHoldemRangeEquity(
              spot.hole,
              spot.board,
              spot.deadCards,
              spot.liveOpps.length,
              0.42,
              false
            );
            if (mwEq < NLH_MW_WEAK_PAIR_MAX_EQ) {
              const checked: HorseDecision = { ...decision, action: 'check' };
              delete checked.amount;
              const legalCheck = legalize(checked);
              return legalCheck.action === 'check' ? legalCheck : decision;
            }
          }
        }

        const openWagerAmt = isOpeningBet ? decision.amount! : isOpeningAllIn ? spot.stack : 0;
        const openWagerFrac = openWagerAmt / Math.max(spot.pot, 1e-9);

        // NLH-B6: 4-Flush / 4-Straight Turn OOP Non-Made-Hazard Pot-Control (#64163051 0-club AhQh on 8c 2c Tc Ac):
        // Check-control OOP turn opening bets (>= 0.35 pot) when board already carries a 4-flush or 4-straight Hero lacks!
        if (
          spot.street === 'turn' &&
          !spot.inPosition &&
          (isOpeningBet || isOpeningAllIn) &&
          openWagerFrac >= 0.35 - 1e-9 &&
          canCheck &&
          cls.hasFourCardBoardBeatHazard
        ) {
          const allSuperFolders = spot.liveOpps.every((o) =>
            isVerifiedSuperFolder(o.user_id ?? null, spot.atMs, mindOn)
          );
          if (!allSuperFolders) {
            const checkedHazardTurn: HorseDecision = { ...decision, action: 'check' };
            delete checkedHazardTurn.amount;
            const legalCheck = legalize(checkedHazardTurn);
            if (legalCheck.action === 'check') return legalCheck;
          }
        }

        // NLH-B3: OOP Wet/Overcard Turn `>= 0.45` Pot-Control Check-Down with 2nd/3rd Pair vs Non-High-Folders (#64141790)
        if (
          spot.street === 'turn' &&
          !spot.inPosition &&
          (isOpeningBet || isOpeningAllIn) &&
          openWagerFrac >= NLH_TURN_OOP_WET_NON_TOP_PAIR_TRIGGER_FRAC - 1e-9 &&
          canCheck &&
          cls.isBareOnePairOrBoardPairedOnePair &&
          !cls.isGenuineTwoPairPlus &&
          cls.heroHasOwnPair &&
          !cls.isOverpair &&
          !cls.isTopPair &&
          !cls.isTopCardPairedValueEquiv &&
          cls.weakPairRedrawOuts < NLH_MW_WEAK_PAIR_MAX_REDRAW_OUTS &&
          cls.isWetOrOvercardTurnForPair
        ) {
          const allSuperFolders = spot.liveOpps.every((o) =>
            isVerifiedSuperFolder(o.user_id ?? null, spot.atMs, mindOn)
          );
          if (!allSuperFolders) {
            const checkedTurn: HorseDecision = { ...decision, action: 'check' };
            delete checkedTurn.amount;
            const legalCheck = legalize(checkedTurn);
            if (legalCheck.action === 'check') return legalCheck;
          }
        }

        // NLH-B3: Cap `Two-Pair / Set` (`cat === 3 || cat === 4`, no flush) opening bets on completed 3-flush rivers
        // to `0.42-0.52` pot (ending `122%` pot `o.monster_bet` set overbets like #64007039 `-99 bb`).
        if (
          spot.street === 'river' &&
          (isOpeningBet || isOpeningAllIn) &&
          cls.isThreeFlushBoard &&
          !cls.hasFourCardBoardBeatHazard &&
          (cls.cat === 3 || cls.cat === 4) &&
          cls.isGenuineTwoPairPlus &&
          openWagerFrac > NLH_THREE_FLUSH_RIVER_SET_CAP_MAX_FRAC + 1e-9
        ) {
          const uSetCap = holdemSpotHashUnit(
            spot.hole,
            spot.board,
            spot.street,
            spot.pot,
            0,
            0x5c3f
          );
          const capFrac =
            NLH_THREE_FLUSH_RIVER_SET_CAP_MIN_FRAC +
            (NLH_THREE_FLUSH_RIVER_SET_CAP_MAX_FRAC - NLH_THREE_FLUSH_RIVER_SET_CAP_MIN_FRAC) *
              uSetCap;
          const minBet = Math.max(
            fin(gs.minRaiseTo) ? gs.minRaiseTo : 0,
            fin(gs.minRaise) ? gs.minRaise : 0,
            spot.bb,
            0.01
          );
          const maxBet = fin(gs.maxRaiseTo) ? Math.min(spot.stack, gs.maxRaiseTo) : spot.stack;
          if (
            (!Array.isArray(gs.legalActions) || gs.legalActions.includes('bet')) &&
            maxBet >= minBet
          ) {
            const cappedAmt = round2(Math.min(maxBet, Math.max(minBet, spot.pot * capFrac)));
            if (cappedAmt < openWagerAmt - 0.005) {
              const legalCap = legalize({ ...decision, action: 'bet', amount: cappedAmt });
              if (legalCap.action === 'bet') return legalCap;
            }
          }
        }

        // NLH-B3 + NLH-B6: Top-Card-Paired Board `Top-Pair-Equivalent` (`TT/JJ` on `Q-Q-8-6-2`, `9d9c` on `4s-Ts-Td-7c-2d` #64166132):
        // HU IP caps `> 0.65` pot bets to `0.45-0.52` pot; multiway (`2-3` opponents) with `eq >= 0.68` (or `>= 0.62` on river
        // after all prior opponents checked to Hero) caps `> 0.55` pot bets to `0.40-0.50` pot instead of wiping to `check`!
        const isHuIpTopPairedEquiv =
          spot.inPosition &&
          spot.liveOpps.length === 1 &&
          cls.isTopCardPairedValueEquiv &&
          !cls.hasFourCardBoardBeatHazard;
        const isMwTopPairedEquiv =
          !isHuIpTopPairedEquiv &&
          spot.liveOpps.length >= 2 &&
          spot.liveOpps.length <= 3 &&
          cls.isTopCardPairedValueEquiv &&
          !cls.hasFourCardBoardBeatHazard &&
          (!cls.isThreeFlushBoard ||
            hasHighFlushOrFourStraightBlocker(spot.hole, spot.board, true)) &&
          computeDeterministicHoldemRangeEquity(
            spot.hole,
            spot.board,
            spot.deadCards,
            spot.liveOpps.length,
            spot.inPosition || spot.priorStreetCheckedThrough ? 0.16 : 0.3,
            false
          ) >= (spot.street === 'river' && spot.inPosition ? 0.62 : 0.68);
        const isProtectedTopPairedEquiv = isHuIpTopPairedEquiv || isMwTopPairedEquiv;

        if (
          (isOpeningBet || isOpeningAllIn) &&
          isProtectedTopPairedEquiv &&
          (isMwTopPairedEquiv || openWagerFrac <= 1.5)
        ) {
          const triggerFrac = isMwTopPairedEquiv ? 0.55 : NLH_TOP_PAIRED_IP_OPEN_CAP_TRIGGER_FRAC;
          const capLo = isMwTopPairedEquiv ? 0.4 : NLH_TOP_PAIRED_IP_OPEN_CAP_MIN_FRAC;
          const capHi = isMwTopPairedEquiv ? 0.5 : NLH_TOP_PAIRED_IP_OPEN_CAP_MAX_FRAC;
          if (openWagerFrac > triggerFrac + 1e-9) {
            const uTopPaired = holdemSpotHashUnit(
              spot.hole,
              spot.board,
              spot.street,
              spot.pot,
              0,
              0x5a71
            );
            const capFrac = capLo + (capHi - capLo) * uTopPaired;
            const minBet = Math.max(
              fin(gs.minRaiseTo) ? gs.minRaiseTo : 0,
              fin(gs.minRaise) ? gs.minRaise : 0,
              spot.bb,
              0.01
            );
            const maxBet = fin(gs.maxRaiseTo) ? Math.min(spot.stack, gs.maxRaiseTo) : spot.stack;
            if (
              (!Array.isArray(gs.legalActions) || gs.legalActions.includes('bet')) &&
              maxBet >= minBet
            ) {
              const cappedAmt = round2(Math.min(maxBet, Math.max(minBet, spot.pot * capFrac)));
              if (cappedAmt < openWagerAmt - 0.005) {
                const legalCap = legalize({ ...decision, action: 'bet', amount: cappedAmt });
                if (legalCap.action === 'bet') return legalCap;
              }
            }
          }
          return decision;
        }

        // NLH-B3: River Non-Top-Pair Self-Value-Cutting (`> 0.24` pot: `25-33%` `o.medium_river_block_bet` AND
        // `52-68%` `o.strong_bet` on `#63992809` 75o, `#64141790` AQ, `#64109225` ATs, `#64058458` QJ) & OOP
        // `<= 0.36` River Blocker Bets with 2nd/3rd/underpair check cleanly for showdown value!
        if (
          spot.street === 'river' &&
          (isOpeningBet || isOpeningAllIn) &&
          canCheck &&
          cls.isBareOnePairOrBoardPairedOnePair &&
          !cls.isGenuineTwoPairPlus &&
          cls.heroHasOwnPair &&
          !cls.isOverpair &&
          !cls.isTopPair &&
          !isProtectedTopPairedEquiv &&
          (openWagerFrac > NLH_RIVER_NON_TOP_PAIR_OPEN_TRIGGER_FRAC + 1e-9 ||
            (!spot.inPosition && openWagerFrac <= 0.36 + 1e-9))
        ) {
          const checkedRiver: HorseDecision = { ...decision, action: 'check' };
          delete checkedRiver.amount;
          const legalCheck = legalize(checkedRiver);
          if (legalCheck.action === 'check') return legalCheck;
        }

        // W8D Fix 5a + NLH-B6: Cap `> 0.70` pot `o.monster_bet` (#63933996 KJ 106.6% pot 4-way 3-flush paired river)
        // and `x.low_spr_jam` (#63336543 Lightning JJ 130% pot multiway 3-flush turn, #63411382 6d3d on 5-6-3-T-T)
        // with Hero's OWN bare 1-pair / board-paired 1-pair (`cls.heroHasOwnPair`, never unpaired river bluffs like
        // `KsAd` on `J-2-J-5-8` #64166954 or `AsTs` on `J-2-J-3-5` #64170620!) or multiway/3-flush weak-kicker board trips.
        const qualifiesOnePairOpenCapHand =
          (cls.heroHasOwnPair &&
            cls.isBareOnePairOrBoardPairedOnePair &&
            !cls.isGenuineTwoPairPlus &&
            cls.cat >= 2) ||
          ((spot.liveOpps.length >= 2 || cls.isThreeFlushBoard) && cls.isWeakKickerBoardTrips);
        const isMultiwayOrWetOpenCapSpot =
          spot.liveOpps.length >= 2 ||
          cls.isThreeFlushBoard ||
          cls.isCompletedDrawRiverBoard ||
          cls.hasFourCardBoardBeatHazard;
        const isHuPairedOrRiverOpenCapSpot =
          spot.liveOpps.length === 1 && (cls.pairedBoard || spot.street === 'river');

        if (
          (isOpeningBet || isOpeningAllIn) &&
          openWagerFrac > NLH_ONEPAIR_OPEN_CAP_TRIGGER_FRAC + 1e-9 &&
          qualifiesOnePairOpenCapHand &&
          (isMultiwayOrWetOpenCapSpot || isHuPairedOrRiverOpenCapSpot)
        ) {
          const shouldCheckDown = isMultiwayOrWetOpenCapSpot
            ? cls.hasFourCardBoardBeatHazard ||
              (!cls.isOverpair &&
                !cls.isTopPair &&
                !isProtectedTopPairedEquiv &&
                !cls.isWeakKickerBoardTrips) ||
              (spot.liveOpps.length >= 3 && (cls.isThreeFlushBoard || cls.pairedBoard))
            : spot.street === 'river' &&
              !cls.isOverpair &&
              !cls.isTopPair &&
              !isProtectedTopPairedEquiv;

          if (shouldCheckDown && canCheck) {
            const checked: HorseDecision = { ...decision, action: 'check' };
            delete checked.amount;
            const legalCheck = legalize(checked);
            if (legalCheck.action === 'check') return legalCheck;
          }

          const capFrac = isMultiwayOrWetOpenCapSpot
            ? NLH_ONEPAIR_OPEN_MW_FLUSH_CAP_FRAC
            : NLH_ONEPAIR_OPEN_HU_CAP_FRAC;
          const minBet = Math.max(
            fin(gs.minRaiseTo) ? gs.minRaiseTo : 0,
            fin(gs.minRaise) ? gs.minRaise : 0,
            spot.bb,
            0.01
          );
          const maxBet = fin(gs.maxRaiseTo) ? Math.min(spot.stack, gs.maxRaiseTo) : spot.stack;
          if (
            (!Array.isArray(gs.legalActions) || gs.legalActions.includes('bet')) &&
            maxBet >= minBet
          ) {
            const cappedAmt = round2(Math.min(maxBet, Math.max(minBet, spot.pot * capFrac)));
            if (cappedAmt < openWagerAmt - 0.005) {
              const legalCap = legalize({ ...decision, action: 'bet', amount: cappedAmt });
              if (legalCap.action === 'bet') return legalCap;
            }
          }
          if (canCheck) {
            const checked: HorseDecision = { ...decision, action: 'check' };
            delete checked.amount;
            const legalCheck = legalize(checked);
            if (legalCheck.action === 'check') return legalCheck;
          }
        }

        // NLH-B3: Turn IP `< 0.35` Pot `o.gto_mix_bet_small` Upsize with Genuine `Two-Pair+` to `0.58-0.70` Pot (#64022052 As7s Top-Two)
        if (
          spot.street === 'turn' &&
          spot.inPosition &&
          isOpeningBet &&
          openWagerFrac < NLH_TURN_IP_TWO_PAIR_SMALL_BET_MAX_FRAC - 1e-9 &&
          cls.isGenuineTwoPairPlus &&
          !restrainedWeakTripsOrUnderfull &&
          !cls.hasFourCardBoardBeatHazard
        ) {
          const turn2pEq = computeDeterministicHoldemRangeEquity(
            spot.hole,
            spot.board,
            spot.deadCards,
            spot.liveOpps.length,
            0.42,
            false
          );
          if (turn2pEq >= NLH_TURN_IP_TWO_PAIR_PLUS_VALUE_MIN_EQ) {
            const uUpsize = holdemSpotHashUnit(
              spot.hole,
              spot.board,
              spot.street,
              spot.pot,
              0,
              0x4a29
            );
            const frac =
              NLH_TURN_IP_TWO_PAIR_UPSIZE_MIN_FRAC +
              (NLH_TURN_IP_TWO_PAIR_UPSIZE_MAX_FRAC - NLH_TURN_IP_TWO_PAIR_UPSIZE_MIN_FRAC) *
                uUpsize;
            const minBet = Math.max(
              fin(gs.minRaiseTo) ? gs.minRaiseTo : 0,
              fin(gs.minRaise) ? gs.minRaise : 0,
              spot.bb,
              0.01
            );
            const maxBet = fin(gs.maxRaiseTo) ? Math.min(spot.stack, gs.maxRaiseTo) : spot.stack;
            if (maxBet >= minBet) {
              const rawAmt = round2(Math.min(maxBet, Math.max(minBet, spot.pot * frac)));
              if (rawAmt > openWagerAmt + 0.005) {
                const proposed: HorseDecision =
                  rawAmt >= spot.stack - 0.005
                    ? { ...decision, action: 'all_in', amount: undefined }
                    : { ...decision, action: 'bet', amount: rawAmt };
                if (proposed.action === 'all_in') delete proposed.amount;
                const legal = legalize(proposed);
                if (legal.action === 'bet' || legal.action === 'all_in') return legal;
              }
            }
          }
        }

        if (decision.action !== 'check') return decision;
        if (!(spot.maxOppBehind > 0.005)) return decision;
        if (
          Array.isArray(gs.legalActions) &&
          !gs.legalActions.includes('bet') &&
          !gs.legalActions.includes('all_in')
        ) {
          return decision;
        }

        // W5B Repair 4a + NLH-B3: Turn-IP & River (IP/OOP) Genuine `Two-Pair+` Value Extraction
        // Forbids OOP donk-bets into a prior-street aggressor/3-bettor unless Hero holds a non-underfull
        // Full House+ (`cat >= 7`) or exact current nuts (#64158335, #64065821), and blocks Two-Pair
        // OOP donk-leads on 3-flush boards (#64148365) or multiway non-top Two-Pair OOP (#64065821).
        const eligibleTwoPairStreetAndPos =
          spot.street === 'river' || (spot.street === 'turn' && spot.inPosition);
        const qualifiesOopLeadIntoPriorAggressor =
          (cls.cat >= 7 && !cls.isTripsOnBoardUnderfull && !cls.hasFourCardBoardBeatHazard) ||
          hasHoldemCurrentNuts(player, gs);
        const blockedOopDonkIntoPriorAggressor =
          !spot.inPosition &&
          spot.oppWasPriorStreetAggressor &&
          !qualifiesOopLeadIntoPriorAggressor;
        const blockedTwoPairOopHazardDonk =
          !spot.inPosition &&
          cls.cat === 3 &&
          (cls.isThreeFlushBoard || (spot.liveOpps.length >= 2 && !cls.isTopTwoPair));
        if (
          eligibleTwoPairStreetAndPos &&
          cls.isGenuineTwoPairPlus &&
          !restrainedWeakTripsOrUnderfull &&
          !blockedOopDonkIntoPriorAggressor &&
          !blockedTwoPairOopHazardDonk &&
          !cls.hasFourCardBoardBeatHazard
        ) {
          const eq = computeDeterministicHoldemRangeEquity(
            spot.hole,
            spot.board,
            spot.deadCards,
            spot.liveOpps.length,
            0.42,
            false
          );
          const minTwoPairValEq =
            spot.street === 'turn' && spot.inPosition
              ? NLH_TURN_IP_TWO_PAIR_PLUS_VALUE_MIN_EQ
              : NLH_TWO_PAIR_PLUS_VALUE_MIN_EQ;
          if (eq >= minTwoPairValEq) {
            const isThreeFlushRiverSetOrTwoPair =
              spot.street === 'river' && cls.isThreeFlushBoard && (cls.cat === 3 || cls.cat === 4);
            const sticky = hasVerifiedStickyCaller(spot.liveOpps, spot.atMs, mindOn);
            const u = holdemSpotHashUnit(spot.hole, spot.board, spot.street, spot.pot, 0, 0x4a01);
            const minFrac = isThreeFlushRiverSetOrTwoPair
              ? NLH_THREE_FLUSH_RIVER_SET_CAP_MIN_FRAC
              : sticky
                ? NLH_VALUE_BET_STICKY_MIN_FRAC
                : NLH_VALUE_BET_STD_MIN_FRAC;
            const maxFrac = isThreeFlushRiverSetOrTwoPair
              ? NLH_THREE_FLUSH_RIVER_SET_CAP_MAX_FRAC
              : sticky
                ? NLH_VALUE_BET_STICKY_MAX_FRAC
                : NLH_VALUE_BET_STD_MAX_FRAC;
            const frac = minFrac + (maxFrac - minFrac) * u;
            const rawAmt = round2(spot.pot * frac);
            if (rawAmt > 0.005) {
              const proposed: HorseDecision =
                rawAmt >= spot.stack - 0.005
                  ? { ...decision, action: 'all_in', amount: undefined }
                  : { ...decision, action: 'bet', amount: rawAmt };
              if (proposed.action === 'all_in') delete proposed.amount;
              const legal = legalize(proposed);
              if (legal.action === 'bet' || legal.action === 'all_in') return legal;
            }
          }
        }

        // NLH-B3 + NLH-B6: Turn IP `Overpair / TPTK / TPGK` (`eq >= 0.70` clean, `>= 0.72` with A/K/Q 3-flush blocker
        // `#64171501` JcQs on 9d Qh 5s 2s, or `>= 0.68` 3-way checked-to-IP) `0.52-0.64` Pot Value Rescue.
        const turnHasHighThreeFlushBlocker =
          cls.isThreeFlushBoard &&
          !cls.hasFourCardBoardBeatHazard &&
          (() => {
            const sc = new Map<string, number>();
            for (const bc of spot.board) sc.set(bc.suit, (sc.get(bc.suit) ?? 0) + 1);
            for (const [s, cnt] of sc) {
              if (cnt === 3) {
                return spot.hole.some((hc) => hc.suit === s && (RANK_VAL[hc.rank] ?? 0) >= 12);
              }
            }
            return false;
          })();
        if (
          spot.street === 'turn' &&
          spot.inPosition &&
          (spot.liveOpps.length === 1 ||
            (spot.liveOpps.length === 2 && !spot.oppWasPriorStreetAggressor)) &&
          !spot.oppRaisedPriorPostflopStreet &&
          !cls.isGenuineTwoPairPlus &&
          (!cls.isThreeFlushBoard || turnHasHighThreeFlushBlocker) &&
          !cls.hasFourCardBoardBeatHazard &&
          !cls.doublePairedBoard &&
          cls.maxBoardRankCount < 3 &&
          (cls.isOverpair || cls.isTopPairGoodKickerPlus || cls.isTopCardPairedValueEquiv) &&
          !spot.liveOpps.some((o) =>
            isVerifiedPostflopCheckRaiseTrapper(o.user_id, spot.atMs, mindOn)
          ) &&
          !spot.liveOpps.every((o) => isVerifiedSuperFolder(o.user_id ?? null, spot.atMs, mindOn))
        ) {
          const turnTopPairEq = computeDeterministicHoldemRangeEquity(
            spot.hole,
            spot.board,
            spot.deadCards,
            spot.liveOpps.length,
            0.42,
            false
          );
          const minReqTurnIpEq = cls.isThreeFlushBoard
            ? 0.72
            : spot.liveOpps.length >= 2
              ? 0.68
              : NLH_TURN_IP_TOP_PAIR_VALUE_MIN_EQ;
          if (turnTopPairEq >= minReqTurnIpEq) {
            const uTurnVal = holdemSpotHashUnit(
              spot.hole,
              spot.board,
              spot.street,
              spot.pot,
              0,
              0x4d17
            );
            const frac =
              NLH_TURN_IP_TOP_PAIR_VALUE_MIN_FRAC +
              (NLH_TURN_IP_TOP_PAIR_VALUE_MAX_FRAC - NLH_TURN_IP_TOP_PAIR_VALUE_MIN_FRAC) *
                uTurnVal;
            const minBet = Math.max(
              fin(gs.minRaiseTo) ? gs.minRaiseTo : 0,
              fin(gs.minRaise) ? gs.minRaise : 0,
              spot.bb,
              0.01
            );
            const maxBet = fin(gs.maxRaiseTo) ? Math.min(spot.stack, gs.maxRaiseTo) : spot.stack;
            if (maxBet >= minBet) {
              const rawAmt = round2(Math.min(maxBet, Math.max(minBet, spot.pot * frac)));
              const proposed: HorseDecision =
                rawAmt >= spot.stack - 0.005
                  ? { ...decision, action: 'all_in', amount: undefined }
                  : { ...decision, action: 'bet', amount: rawAmt };
              if (proposed.action === 'all_in') delete proposed.amount;
              const legal = legalize(proposed);
              if (legal.action === 'bet' || legal.action === 'all_in') return legal;
            }
          }
        }

        // NLH-B6: Flop `o.gto_mix_check` / `o.slowplay_check` / `x.ip_trap_check` Value Rescue (`0.50-0.65` pot):
        //  (i) `cls.isGenuineTwoPairPlus` on dynamic/connected/two-tone flops (`#64166271` QcAc on Qd Jc Ah,
        //      `#64160745` AdTh on Tc 4c Ac, `#64165149` 9cKc on 9h Ah Kd, `#64165459` QsAd on Ah Qh 5c), OR
        //  (ii) HU 3-bet+ pot (`preflopRaises >= 2`) PFR with `Overpair` or `TopPair (kicker >= Q)` (`#64165459`, `#64165706`),
        //  while strictly preserving NLH-B3's explicit `Low/Mid-Wet <= J-high` OOP 30% deterministic trap-check!
        if (
          spot.street === 'flop' &&
          spot.liveOpps.length <= 2 &&
          (spot.heroWasPreflopAggressor || spot.inPosition) &&
          !spot.oppReraisedPreflop &&
          !cls.hasFourCardBoardBeatHazard &&
          !restrainedWeakTripsOrUnderfull &&
          !spot.liveOpps.every((o) => isVerifiedSuperFolder(o.user_id ?? null, spot.atMs, mindOn))
        ) {
          const isIntentionalNlhB3OopWetTrap =
            !spot.inPosition &&
            spot.heroWasPreflopAggressor &&
            cls.isLowMidWetFlop &&
            (cls.isOverpair || (cls.isTopPair && cls.kicker >= 13) || cls.isPocketSet) &&
            holdemSpotHashUnit(spot.hole, spot.board, 'oop_wet_flop_trap', spot.pot, 0, 0x5f31) <
              NLH_OOP_WET_FLOP_TRAP_CHECK_FRAC;

          const qualifiesDynamicTwoPairFlop =
            cls.isGenuineTwoPairPlus && isDynamicOrConnectedFlop(spot.board);
          const qualifiesThreeBetPotFlopValue =
            spot.preflopRaises >= 2 &&
            spot.liveOpps.length === 1 &&
            spot.heroWasPreflopAggressor &&
            (cls.isGenuineTwoPairPlus || cls.isOverpair || (cls.isTopPair && cls.kicker >= 12));

          if (
            !isIntentionalNlhB3OopWetTrap &&
            (qualifiesDynamicTwoPairFlop || qualifiesThreeBetPotFlopValue)
          ) {
            const flopRescueEq = computeDeterministicHoldemRangeEquity(
              spot.hole,
              spot.board,
              spot.deadCards,
              spot.liveOpps.length,
              0.42,
              false
            );
            const minFlopRescueEq = spot.liveOpps.length === 1 ? 0.66 : 0.62;
            if (flopRescueEq >= minFlopRescueEq) {
              const uFlopVal = holdemSpotHashUnit(
                spot.hole,
                spot.board,
                spot.street,
                spot.pot,
                0,
                0x6e05
              );
              const frac = 0.5 + 0.15 * uFlopVal;
              const minBet = Math.max(
                fin(gs.minRaiseTo) ? gs.minRaiseTo : 0,
                fin(gs.minRaise) ? gs.minRaise : 0,
                spot.bb,
                0.01
              );
              const maxBet = fin(gs.maxRaiseTo) ? Math.min(spot.stack, gs.maxRaiseTo) : spot.stack;
              if (maxBet >= minBet) {
                const rawAmt = round2(Math.min(maxBet, Math.max(minBet, spot.pot * frac)));
                const proposed: HorseDecision =
                  rawAmt >= spot.stack - 0.005
                    ? { ...decision, action: 'all_in', amount: undefined }
                    : { ...decision, action: 'bet', amount: rawAmt };
                if (proposed.action === 'all_in') delete proposed.amount;
                const legal = legalize(proposed);
                if (legal.action === 'bet' || legal.action === 'all_in') return legal;
              }
            }
          }
        }

        // NLH-B6: OOP Turn Value Lead After Checked-Through Flop (`priorStreetCheckedThrough`, `liveOpps <= 2`):
        // Rescues `o.gto_mix_check` / `o.no_lead_check` when Hero holds `TwoPair+ / Overpair / TopPair / TopCardPairedEquiv`
        // (`#64167659` As5c on Kd 9s Jd Ac) into a deterministic `0.50-0.64` pot value lead!
        if (
          spot.street === 'turn' &&
          !spot.inPosition &&
          spot.priorStreetCheckedThrough &&
          spot.liveOpps.length <= 2 &&
          !spot.oppRaisedPriorPostflopStreet &&
          !cls.hasFourCardBoardBeatHazard &&
          !restrainedWeakTripsOrUnderfull &&
          !cls.doublePairedBoard &&
          cls.maxBoardRankCount < 3 &&
          (!cls.isThreeFlushBoard || cls.cat >= 6 || turnHasHighThreeFlushBlocker) &&
          (cls.isGenuineTwoPairPlus ||
            cls.isOverpair ||
            cls.isTopPair ||
            cls.isTopCardPairedValueEquiv) &&
          !spot.liveOpps.every((o) => isVerifiedSuperFolder(o.user_id ?? null, spot.atMs, mindOn))
        ) {
          const oopTurnCheckedEq = computeDeterministicHoldemRangeEquity(
            spot.hole,
            spot.board,
            spot.deadCards,
            spot.liveOpps.length,
            0.2,
            false
          );
          const minOopTurnEq = spot.liveOpps.length === 1 ? 0.66 : 0.62;
          if (oopTurnCheckedEq >= minOopTurnEq) {
            const uOopTurn = holdemSpotHashUnit(
              spot.hole,
              spot.board,
              spot.street,
              spot.pot,
              0,
              0x6e21
            );
            const frac = 0.5 + 0.14 * uOopTurn;
            const minBet = Math.max(
              fin(gs.minRaiseTo) ? gs.minRaiseTo : 0,
              fin(gs.minRaise) ? gs.minRaise : 0,
              spot.bb,
              0.01
            );
            const maxBet = fin(gs.maxRaiseTo) ? Math.min(spot.stack, gs.maxRaiseTo) : spot.stack;
            if (maxBet >= minBet) {
              const rawAmt = round2(Math.min(maxBet, Math.max(minBet, spot.pot * frac)));
              const proposed: HorseDecision =
                rawAmt >= spot.stack - 0.005
                  ? { ...decision, action: 'all_in', amount: undefined }
                  : { ...decision, action: 'bet', amount: rawAmt };
              if (proposed.action === 'all_in') delete proposed.amount;
              const legal = legalize(proposed);
              if (legal.action === 'bet' || legal.action === 'all_in') return legal;
            }
          }
        }

        // NLH-B6: OOP River Value Lead After Checked-Through Turn (`priorStreetCheckedThrough`, `liveOpps <= 2`):
        // When the turn checked through (any flop stabber/PFR surrendered initiative on the turn, e.g. Hand `#64170810`
        // `7s Qh 7h 2d Td` where BOTH `BubbleProf` `QsKc` and `pit_tony` `AcQd` checked `o.no_lead_check`, plus
        // `#64167659` `As5c` and `#64169355` `7dKc`), rescues `check` into a deterministic `0.50-0.64` pot value lead!
        const lacksCompletedThreeFlushOnRiver =
          (cls.postflopDrawCompletedThreeFlush || cls.isThreeFlushBoard) && cls.cat < 6;
        if (
          spot.street === 'river' &&
          !spot.inPosition &&
          spot.priorStreetCheckedThrough &&
          spot.liveOpps.length <= 2 &&
          !spot.oppRaisedPriorPostflopStreet &&
          cls.heroScore > cls.boardScore &&
          !cls.hasFourCardBoardBeatHazard &&
          !lacksCompletedThreeFlushOnRiver &&
          !restrainedWeakTripsOrUnderfull &&
          !cls.doublePairedBoard &&
          cls.maxBoardRankCount < 3 &&
          (cls.isGenuineTwoPairPlus ||
            cls.isOverpair ||
            (cls.isTopPair && cls.kicker >= 11) ||
            cls.isTopCardPairedValueEquiv ||
            (spot.liveOpps.length === 1 && cls.isTopPair)) &&
          !spot.liveOpps.every((o) => isVerifiedSuperFolder(o.user_id ?? null, spot.atMs, mindOn))
        ) {
          const oopRiverCheckedEq = computeDeterministicHoldemRangeEquity(
            spot.hole,
            spot.board,
            spot.deadCards,
            spot.liveOpps.length,
            0.2,
            false
          );
          const minOopRiverEq =
            spot.liveOpps.length === 1
              ? cls.isGenuineTwoPairPlus ||
                cls.isOverpair ||
                cls.kicker >= 11 ||
                cls.isTopCardPairedValueEquiv
                ? 0.65
                : 0.68
              : 0.6;
          if (oopRiverCheckedEq >= minOopRiverEq) {
            const uOopRiver = holdemSpotHashUnit(
              spot.hole,
              spot.board,
              spot.street,
              spot.pot,
              0,
              0x6e37
            );
            const frac = 0.5 + 0.14 * uOopRiver;
            const minBet = Math.max(
              fin(gs.minRaiseTo) ? gs.minRaiseTo : 0,
              fin(gs.minRaise) ? gs.minRaise : 0,
              spot.bb,
              0.01
            );
            const maxBet = fin(gs.maxRaiseTo) ? Math.min(spot.stack, gs.maxRaiseTo) : spot.stack;
            if (maxBet >= minBet) {
              const rawAmt = round2(Math.min(maxBet, Math.max(minBet, spot.pot * frac)));
              const proposed: HorseDecision =
                rawAmt >= spot.stack - 0.005
                  ? { ...decision, action: 'all_in', amount: undefined }
                  : { ...decision, action: 'bet', amount: rawAmt };
              if (proposed.action === 'all_in') delete proposed.amount;
              const legal = legalize(proposed);
              if (legal.action === 'bet' || legal.action === 'all_in') return legal;
            }
          }
        }

        // W6A Repair 4(a): HU IP River Thin-Value Extraction vs Verified Sticky Calling Stations
        if (
          spot.street === 'river' &&
          spot.liveOpps.length === 1 &&
          spot.actsAfterPostflop &&
          cls.cat >= 2 &&
          !cls.isGenuineTwoPairPlus &&
          !cls.doublePairedBoard &&
          cls.maxBoardRankCount < 3 &&
          !cls.hasFourCardBoardBeatHazard &&
          ((cls.isOverpair && cls.heroOwnPairRank >= 11) ||
            (cls.isTopPair && cls.kicker >= 12) ||
            cls.isTopPairGoodKickerPlus ||
            cls.isTopCardPairedValueEquiv) &&
          isVerifiedHuIpStickyCallingStation(spot.liveOpps[0]?.user_id, spot.atMs, mindOn)
        ) {
          const thinEq = computeDeterministicHoldemRangeEquity(
            spot.hole,
            spot.board,
            spot.deadCards,
            1,
            0.38,
            false
          );
          if (thinEq >= NLH_HU_IP_THIN_VALUE_MIN_EQ) {
            const u = holdemSpotHashUnit(spot.hole, spot.board, spot.street, spot.pot, 0, 0x6a04);
            const frac =
              NLH_HU_IP_THIN_VALUE_MIN_FRAC +
              (NLH_HU_IP_THIN_VALUE_MAX_FRAC - NLH_HU_IP_THIN_VALUE_MIN_FRAC) * u;
            const minBet = Math.max(
              fin(gs.minRaiseTo) ? gs.minRaiseTo : 0,
              fin(gs.minRaise) ? gs.minRaise : 0,
              spot.bb,
              0.01
            );
            const maxBet = fin(gs.maxRaiseTo) ? Math.min(spot.stack, gs.maxRaiseTo) : spot.stack;
            if (maxBet >= minBet) {
              const rawAmt = round2(Math.min(maxBet, Math.max(minBet, spot.pot * frac)));
              const proposed: HorseDecision =
                rawAmt >= spot.stack - 0.005
                  ? { ...decision, action: 'all_in', amount: undefined }
                  : { ...decision, action: 'bet', amount: rawAmt };
              if (proposed.action === 'all_in') delete proposed.amount;
              const legal = legalize(proposed);
              if (legal.action === 'bet' || legal.action === 'all_in') return legal;
            }
          }
        }

        // W8D Fix 6c + NLH-B3: HU IP `0.45-0.55` Pot River Thin-Value Rescue whenever Villain never raised
        // postflop (`!oppRaisedPriorPostflopStreet` and checked river, including low-paired & top-card-paired boards
        // `#64049472`, `#63992998`, `#64056200`, `eq >= 0.66`) vs non-trappers (`checkRaiseRate < 0.16`).
        if (
          spot.street === 'river' &&
          spot.liveOpps.length === 1 &&
          spot.actsAfterPostflop &&
          !spot.oppRaisedPriorPostflopStreet &&
          cls.cat >= 2 &&
          !cls.isGenuineTwoPairPlus &&
          !cls.doublePairedBoard &&
          cls.maxBoardRankCount < 3 &&
          !cls.postflopDrawCompletedThreeFlush &&
          !cls.hasFourCardBoardBeatHazard &&
          (cls.isOverpair || cls.isTopPairGoodKickerPlus || cls.isTopCardPairedValueEquiv) &&
          !isVerifiedPostflopCheckRaiseTrapper(spot.liveOpps[0]?.user_id, spot.atMs, mindOn) &&
          !isVerifiedSuperFolder(spot.liveOpps[0]?.user_id ?? null, spot.atMs, mindOn)
        ) {
          const checkedTurnThinEq = computeDeterministicHoldemRangeEquity(
            spot.hole,
            spot.board,
            spot.deadCards,
            1,
            0.38,
            false
          );
          if (checkedTurnThinEq >= NLH_HU_IP_RIVER_THIN_RESCUE_MIN_EQ) {
            const minBet = Math.max(
              fin(gs.minRaiseTo) ? gs.minRaiseTo : 0,
              fin(gs.minRaise) ? gs.minRaise : 0,
              spot.bb,
              0.01
            );
            const maxBet = fin(gs.maxRaiseTo) ? Math.min(spot.stack, gs.maxRaiseTo) : spot.stack;
            if (maxBet >= minBet) {
              const useExactW8dCheckedTurnSize =
                spot.priorStreetCheckedThrough &&
                !cls.pairedBoard &&
                checkedTurnThinEq >= NLH_HU_IP_CHECKED_TURN_THIN_VAL_MIN_EQ;
              const uRiverThin = holdemSpotHashUnit(
                spot.hole,
                spot.board,
                spot.street,
                spot.pot,
                0,
                0x6c19
              );
              const thinFrac = useExactW8dCheckedTurnSize
                ? NLH_HU_IP_CHECKED_TURN_THIN_VAL_FRAC
                : NLH_HU_IP_CHECKED_TURN_THIN_VAL_FRAC +
                  (NLH_HU_IP_RIVER_THIN_RESCUE_MAX_FRAC - NLH_HU_IP_CHECKED_TURN_THIN_VAL_FRAC) *
                    uRiverThin;
              const rawAmt = round2(Math.min(maxBet, Math.max(minBet, spot.pot * thinFrac)));
              const proposed: HorseDecision =
                rawAmt >= spot.stack - 0.005
                  ? { ...decision, action: 'all_in', amount: undefined }
                  : { ...decision, action: 'bet', amount: rawAmt };
              if (proposed.action === 'all_in') delete proposed.amount;
              const legal = legalize(proposed);
              if (legal.action === 'bet' || legal.action === 'all_in') return legal;
            }
          }
        }

        // NLH-B6: Capped-Line Turn & River Blocker Probe Bluff (`priorStreetCheckedThrough`, `liveOpps <= 2`):
        // Punishes checked-through flops and checked-through turns (incl. flop-stab -> turn-check-back!) with
        // unpaired low-equity (`eq < 0.28`) blocker air at deterministic card-hash frequency (`~38%` HU / `~24%` 3-way)
        // and `0.52-0.64` pot sizing whenever no opponent is a verified sticky calling station and combined fold clears break-even!
        // Note: on 2-way HU turn/river in the full engine pipeline (`passMode !== 'standalone'`), `holdemOpeningPriced`
        // (`holdemTurnBluffIsPricedOnPeople` / `holdemRiverBluffIsPricedOnPeople`) owns 2-way HU bluffs, so `pre`/`post`
        // passes defer 2-way HU probes (`spot.liveOpps.length >= 2 || passMode === 'standalone'`) to keep `OFF` clean.
        const huPeopleBluffSwitchAllowed = spot.liveOpps.length >= 2 || passMode === 'standalone';
        if (
          huPeopleBluffSwitchAllowed &&
          (spot.street === 'turn' || spot.street === 'river') &&
          spot.priorStreetCheckedThrough &&
          spot.liveOpps.length <= 2 &&
          !spot.oppRaisedPriorPostflopStreet &&
          spot.preflopRaises <= 2 &&
          spot.stack / Math.max(spot.pot, 1e-9) >= 0.65 &&
          spot.maxOppBehind / Math.max(spot.pot, 1e-9) >= 0.65 &&
          spot.liveOpps.every((o) => !o.is_all_in && fin(o.stack) && o.stack > 0.005) &&
          !cls.heroHasOwnPair &&
          !(spot.street === 'river' && cls.heroScore <= cls.boardScore) &&
          cls.cat <= 3 &&
          !cls.isGenuineTwoPairPlus &&
          qualifiesCappedLineBlockerAir(spot.hole, spot.board, cls, spot.inPosition)
        ) {
          const probeRoll = holdemSpotHashUnit(
            spot.hole,
            spot.board,
            spot.street,
            spot.pot,
            0,
            0x7b39
          );
          const maxProbeFreq = spot.liveOpps.length === 1 ? 0.38 : 0.24;
          if (probeRoll < maxProbeFreq) {
            const probeEq = computeDeterministicHoldemRangeEquity(
              spot.hole,
              spot.board,
              spot.deadCards,
              spot.liveOpps.length,
              0.4,
              false
            );
            if (probeEq < 0.28) {
              const bucketKey = spot.liveOpps.length === 1 ? 'hu' : 'short';
              const foldBasePrior =
                peopleAverageOf('nlh', 'cash', bucketKey, 'foldToBet') ??
                SMALL_PROBE_NLH_DEFAULT_FOLD_PRIOR;
              const vpipBasePrior = peopleAverageOf('nlh', 'cash', bucketKey, 'vpip') ?? 0.35;
              const pfrBasePrior = peopleAverageOf('nlh', 'cash', bucketKey, 'pfr') ?? 0.16;
              const bigFoldBasePrior =
                OPPONENT_KNOWLEDGE_PEOPLE_PRIORS['holdem.cash.foldToBigBet'] ?? 0.49;

              let stationVeto = false;
              let combinedFoldEst = 1.0;

              for (const opp of spot.liveOpps) {
                const uid = opp.user_id;
                let oppFold = foldBasePrior;
                let oppVerifiedStation = false;

                if (mindOn && typeof uid === 'string' && uid.length > 0) {
                  const fRead = decisionOpponentKnowledge(uid, 'holdem.cash.foldToBet', {
                    prior: foldBasePrior,
                    atMs: spot.atMs,
                  });
                  const vRead = decisionOpponentKnowledge(uid, 'holdem.cash.vpip', {
                    prior: vpipBasePrior,
                    atMs: spot.atMs,
                  });
                  const pRead = decisionOpponentKnowledge(uid, 'holdem.cash.preflopRaise', {
                    prior: pfrBasePrior,
                    atMs: spot.atMs,
                  });
                  if (fRead !== null) {
                    oppFold = fRead.p;
                    if (fRead.tier !== 'prior' && fRead.p <= 0.36) {
                      stationVeto = true;
                      oppVerifiedStation = true;
                    }
                  }
                  const oppVpip = vRead !== null ? vRead.p : vpipBasePrior;
                  const oppPfr = pRead !== null ? pRead.p : pfrBasePrior;
                  if (
                    vRead !== null &&
                    vRead.tier !== 'prior' &&
                    oppVpip >= 0.54 &&
                    oppVpip - oppPfr >= 0.32 &&
                    (fRead === null || fRead.p <= 0.38)
                  ) {
                    stationVeto = true;
                    oppVerifiedStation = true;
                  }
                  if (spot.street === 'river') {
                    const bfRead = decisionOpponentKnowledge(uid, 'holdem.cash.foldToBigBet', {
                      prior: bigFoldBasePrior,
                      atMs: spot.atMs,
                    });
                    if (bfRead !== null && bfRead.tier !== 'prior' && bfRead.p <= 0.34) {
                      oppVerifiedStation = true;
                      if (bfRead.p <= 0.3) stationVeto = true;
                    }
                  }
                  // Multiway single-defender equilibrium baseline when opponent shows no sticky divergence:
                  if (
                    spot.liveOpps.length >= 2 &&
                    !oppVerifiedStation &&
                    (fRead === null || fRead.tier === 'prior' || fRead.p >= foldBasePrior - 0.02)
                  ) {
                    oppFold = Math.max(oppFold, 0.52);
                  }
                } else if (spot.liveOpps.length >= 2) {
                  oppFold = Math.max(oppFold, 0.52);
                }

                if (stationVeto) break;
                const cappedLineBonus = oppVerifiedStation ? 0 : 0.08;
                combinedFoldEst *= clamp01(Math.min(0.88, oppFold + cappedLineBonus));
              }

              if (!stationVeto) {
                const uProbeSize = holdemSpotHashUnit(
                  spot.hole,
                  spot.board,
                  spot.street,
                  spot.pot,
                  0,
                  0x7b4d
                );
                const probeFrac = 0.52 + 0.12 * uProbeSize;
                const breakEvenFold = probeFrac / (1 + probeFrac);
                if (combinedFoldEst >= breakEvenFold) {
                  const minBet = Math.max(
                    fin(gs.minRaiseTo) ? gs.minRaiseTo : 0,
                    fin(gs.minRaise) ? gs.minRaise : 0,
                    spot.bb,
                    0.01
                  );
                  const maxBet = fin(gs.maxRaiseTo)
                    ? Math.min(spot.stack, gs.maxRaiseTo)
                    : spot.stack;
                  if (maxBet >= minBet) {
                    const rawAmt = round2(Math.min(maxBet, Math.max(minBet, spot.pot * probeFrac)));
                    if (rawAmt < spot.stack - 0.005) {
                      const legalProbe = legalize({ ...decision, action: 'bet', amount: rawAmt });
                      if (legalProbe.action === 'bet') return legalProbe;
                    }
                  }
                }
              }
            }
          }
        }

        return decision;
      };

      return snapTurnPostBetLowRiverSpr(resolveBranchA());
    }

    // -------------------------------------------------------------------------
    // BRANCH B: FACING A WAGER (`toCall > 0`)
    // -------------------------------------------------------------------------
    const isRaisingAction =
      decision.action === 'raise' ||
      (decision.action === 'all_in' && spot.stack > spot.rawToCall + 0.005);
    const isCallingAction =
      decision.action === 'call' ||
      (decision.action === 'all_in' && spot.stack <= spot.rawToCall + 0.005);

    // Repair 2b: Double-paired board-only non-Ace (`Queen-high` or worse) chop illusion (#63870375).
    // Priced directly against potOdds > 0.08 since true discounted equity (~0.05) is strictly < potOdds.
    if (
      (isCallingAction || isRaisingAction) &&
      (spot.street === 'turn' || spot.street === 'river') &&
      cls.isDoublePairedBoardOnlyQueenOrWorse &&
      spot.potOdds > NLH_DOUBLE_PAIRED_BOARD_CHOP_MIN_POT_ODDS &&
      NLH_DOUBLE_PAIRED_BOARD_CHOP_MAX_EQ < spot.potOdds
    ) {
      return buildFoldDecision(decision);
    }

    // Repair 1A: Stop turn/river (and 3-bet/flop-raised flop) bare 1-pair / board-paired 1-pair value raises.
    // Unpaired air check-raise bluffs on a paired board (`!cls.heroHasOwnPair`, e.g. `f.air_bluff_raise`
    // facing a single unraised bet) are bluff raises, not 1-pair value raises, and are never turned into folds.
    let workingDecision = decision;
    let workingIsCall = isCallingAction;
    const isPostflopRaiseWarOnStreet = spot.heroWasRaisedOnStreet || spot.streetWagers >= 2;
    const blockDominatedValueJam =
      ((spot.liveOpps.length >= 2 || cls.isThreeFlushBoard) && cls.isWeakKickerBoardTrips) ||
      (cls.isNonNutTwoPairOnThreeFlush &&
        (spot.effStackBb >= 150 || spot.liveOpps.length >= 2 || !cls.isTopTwoPair)) ||
      cls.isTripsOnBoardUnderfull ||
      (spot.street === 'river' && cls.pairedBoard && cls.cat < 7 && isPostflopRaiseWarOnStreet) ||
      (spot.street === 'turn' &&
        cls.cat === 3 &&
        cls.isGenuineTwoPairPlus &&
        !cls.isTopTwoPair &&
        spot.potFrac >= 0.75 - 1e-9 &&
        spot.effStackBb >= 75);

    if (isRaisingAction && blockDominatedValueJam) {
      workingDecision = buildCallDecision(decision, spot, legalize);
      workingIsCall = workingDecision.action === 'call' || workingDecision.action === 'all_in';
    } else if (
      isRaisingAction &&
      spot.potFrac > NLH_ONEPAIR_NO_RAISE_MIN_POT_FRAC &&
      cls.isBareOnePairOrBoardPairedOnePair &&
      (cls.heroHasOwnPair || isPostflopRaiseWarOnStreet)
    ) {
      // Preserve legitimate >=8-out flop/turn semi-bluff draw raises with unpaired cat === 1
      const isPureSemiBluffDraw =
        cls.cat === 1 &&
        spot.street !== 'river' &&
        !spot.heroWasRaisedOnStreet &&
        cls.strongCleanDrawOuts >= NLH_SINGLE_BET_RELIEF_MIN_DRAW_OUTS;
      const disallowOnePairRaiseOnStreet =
        spot.street === 'turn' ||
        spot.street === 'river' ||
        (spot.street === 'flop' && (spot.oppReraisedPreflop || isPostflopRaiseWarOnStreet));

      if (!isPureSemiBluffDraw && disallowOnePairRaiseOnStreet) {
        // Facing a single unraised bet (`!isPostflopRaiseWarOnStreet`), never turn a raise directly into a fold:
        // downgrade the 1-pair value raise to a pot-controlled call (and let 1B fold only raise-over-bet wars).
        workingDecision = buildCallDecision(decision, spot, legalize);
        workingIsCall = workingDecision.action === 'call' || workingDecision.action === 'all_in';
      }
    }

    // Explicit Tiny-Bet Line Guard: never turn a standing call into a fold when `potOdds <= 0.15`
    // (except multiway `>= 10bb` 0-out `cat === 1` air peels at `0.09 < potOdds <= 0.15`, #64053224),
    // while still allowing Repair 4b below to value-raise tiny river leads (#63938907 1.5% pot min-lead!).
    if (workingIsCall) {
      const isUnpairedMultiwayAir =
        cls.cat === 1 || (cls.cat === 2 && cls.pairedBoard && !cls.heroHasOwnPair);
      if (
        spot.liveOpps.length >= 2 &&
        isUnpairedMultiwayAir &&
        cls.cleanDrawOuts < 4 &&
        spot.incCallBb >= 10 &&
        spot.potOdds > 0.09
      ) {
        const mwAirEq = computePolarizedHoldemWagerEquity(
          spot.hole,
          spot.board,
          spot.deadCards,
          spot.liveOpps.length,
          'river_big_bet'
        );
        if (mwAirEq < spot.potOdds) {
          return buildFoldDecision(workingDecision);
        }
      }

      if (spot.potOdds > TOKEN_CALL_PRICE) {
        // Repair 1B: Deep postflop check-raise / raise-shove & multiway >=45bb turn raise guard
        // (#63670036, #63870949, #63933564, #63946708, #63731763)
        if (shouldFoldPostflopRaiseWarOrMultiwayTurnRaise(spot, cls, mindOn)) {
          return buildFoldDecision(workingDecision);
        }

        // Repair 2a (NLH-B6 gated strictly to turn/river matching shouldWithholdHoldemCashManiacCallDown,
        // so f.price_call is NEVER force-folded on HU single-bet flops like #64171297 AsJh or #64171561 Ac3s!):
        if (
          (spot.street === 'turn' || spot.street === 'river') &&
          cls.cat === 1 &&
          cls.cleanDrawOuts < NLH_BARE_HIGH_CARD_MIN_CLEAN_OUTS &&
          spot.potFrac >= NLH_BARE_HIGH_CARD_MIN_POT_FRAC &&
          spot.potOdds >= NLH_BARE_HIGH_CARD_MIN_POT_ODDS
        ) {
          return buildFoldDecision(workingDecision);
        }

        // Repair 2c: Turn `>= 40%` (or `>= 32%` OOP/multiway, #64161478) pot barrel/probe with weak pair
        // (`cat === 2` or paired-board `cat === 3` below middle card, `< 5` outs)
        const minTurnWeakPairPotFrac =
          !spot.inPosition || spot.liveOpps.length >= 2
            ? NLH_TURN_OOP_MW_WEAK_PAIR_MIN_POT_FRAC
            : NLH_TURN_WEAK_PAIR_MIN_POT_FRAC;
        if (
          spot.street === 'turn' &&
          spot.potFrac >= minTurnWeakPairPotFrac &&
          cls.isTurnWeakPairBelowMiddle &&
          cls.weakPairRedrawOuts < NLH_TURN_WEAK_PAIR_MAX_REDRAW_OUTS
        ) {
          const aggrWidth =
            mindOn && spot.aggressorUserId
              ? holdemSharedAggressorExpansionOf(spot.aggressorUserId, spot.atMs, false)
              : 1.0;
          if (aggrWidth <= NLH_TURN_WEAK_PAIR_MAX_AGGR_WIDTH) {
            const turnEq = computeDeterministicHoldemRangeEquity(
              spot.hole,
              spot.board,
              spot.deadCards,
              spot.liveOpps.length,
              0.52,
              true
            );
            const oopTurnExtra = !spot.inPosition && cls.weakPairRedrawOuts === 0 ? 0.04 : 0;
            const mwTurnExtra =
              spot.liveOpps.length >= 2 ? 0.04 * Math.min(2, spot.liveOpps.length - 1) : 0;
            if (
              turnEq < spot.potOdds + NLH_HIGH_EQ_NO_FOLD_MARGIN &&
              turnEq - NLH_TURN_WEAK_PAIR_CONTRACTION - oopTurnExtra - mwTurnExtra <
                spot.potOdds + 0.03
            ) {
              return buildFoldDecision(workingDecision);
            }
          }
        }

        // W6A Repairs 1(a), 1(b), 2, and 3(a): Polarized River Big-Bet / 3-Barrel, Turn/River Overbet, & Tight XR
        if (shouldFoldHoldemCashPolarizedWagerCall(spot, cls, mindOn)) {
          return buildFoldDecision(workingDecision);
        }
      }

      // Repair 4b + W8D Fix 6b: River single-lead value-raises for:
      //  - Undominated Straight+ / Full House+ (`<= 66%` pot, `eq >= 0.85`),
      //  - (a) Multiway Full Houses/Quads (`cat >= 7`, `<= 100%` pot, `eq >= 0.85`) and Nut Flushes (`<= 100%` pot, `eq >= 0.90`),
      //  - (b) Single-paired-board Nut Flushes (`cat === 6, eq >= 0.88`) facing `<= 45%` pot leads (#63938907 [Ah 7h] vs 1.5% pot!),
      //  - (c) Clean-board Pocket Sets (`cat === 4, eq >= 0.85`) and HU Top Two Pair (`cat === 3, !pairedBoard, eq >= 0.84`) facing `<= 45%` pot bets.
      const isMultiwayBoatOrNutFlush =
        spot.liveOpps.length >= 2 &&
        ((cls.cat >= 7 && !cls.isTripsOnBoardUnderfull && !cls.hasFourCardBoardBeatHazard) ||
          cls.isNutFlush);
      const isPairedBoardSmallLeadNutFlush =
        spot.potFrac <= NLH_RIVER_SMALL_LEAD_VALUE_RAISE_MAX_FRAC + 1e-9 &&
        cls.isNutFlush &&
        cls.pairedBoard &&
        !cls.doublePairedBoard &&
        cls.maxBoardRankCount === 2;
      const isSmallLeadCleanSetOrHuTopTwoPair =
        spot.potFrac <= NLH_RIVER_SMALL_LEAD_VALUE_RAISE_MAX_FRAC + 1e-9 &&
        (cls.isCleanBoardPocketSet || (spot.liveOpps.length === 1 && cls.isCleanBoardTopTwoPair));
      const maxAllowedRiverLeadPotFrac = isMultiwayBoatOrNutFlush
        ? 1.0
        : NLH_RIVER_VALUE_RAISE_MAX_POT_FRAC;

      if (
        workingDecision.action === 'call' &&
        spot.street === 'river' &&
        spot.streetWagers <= 1 &&
        !spot.heroWasRaisedOnStreet &&
        spot.potFrac > 0 &&
        spot.potFrac <= maxAllowedRiverLeadPotFrac + 1e-9 &&
        spot.stack > spot.rawToCall + 0.005 &&
        spot.maxOppBehind > 0.005 &&
        (!Array.isArray(gs.legalActions) ||
          gs.legalActions.includes('raise') ||
          gs.legalActions.includes('all_in')) &&
        (cls.isUndominatedRiverStraightOrBetter ||
          isMultiwayBoatOrNutFlush ||
          isPairedBoardSmallLeadNutFlush ||
          isSmallLeadCleanSetOrHuTopTwoPair) &&
        !isVerifiedSuperFolder(spot.aggressorUserId, spot.atMs, mindOn)
      ) {
        const riverEq = computeDeterministicHoldemRangeEquity(
          spot.hole,
          spot.board,
          spot.deadCards,
          spot.liveOpps.length,
          0.48,
          false
        );
        const requiredRiverRaiseEq =
          isMultiwayBoatOrNutFlush && cls.isNutFlush && !cls.isUndominatedRiverStraightOrBetter
            ? 0.9
            : isPairedBoardSmallLeadNutFlush
              ? 0.88
              : isSmallLeadCleanSetOrHuTopTwoPair && cls.isCleanBoardTopTwoPair
                ? 0.84
                : NLH_RIVER_VALUE_RAISE_MIN_EQ;
        if (riverEq >= requiredRiverRaiseEq) {
          const heroTotal = spot.heroBet + spot.stack;
          const minRaiseTo = fin(gs.minRaiseTo)
            ? gs.minRaiseTo
            : spot.currentBet + Math.max(spot.toCall, fin(gs.minRaise) ? gs.minRaise : spot.toCall);
          const maxRaiseTo = fin(gs.maxRaiseTo) ? Math.min(gs.maxRaiseTo, heroTotal) : heroTotal;
          if (maxRaiseTo >= minRaiseTo && minRaiseTo > spot.currentBet + 0.005) {
            const u = holdemSpotHashUnit(
              spot.hole,
              spot.board,
              spot.street,
              spot.pot,
              spot.toCall,
              0x4b02
            );
            const mult =
              NLH_RIVER_VALUE_RAISE_MIN_MULT +
              (NLH_RIVER_VALUE_RAISE_MAX_MULT - NLH_RIVER_VALUE_RAISE_MIN_MULT) * u;
            const multTarget = spot.currentBet * mult;
            const potTarget = spot.currentBet + (0.68 + 0.12 * u) * spot.pot;
            const rawTarget = round2(
              spot.potFrac >= 0.4 ? multTarget : Math.max(multTarget, potTarget)
            );
            const clampedTarget = round2(Math.min(maxRaiseTo, Math.max(minRaiseTo, rawTarget)));
            const proposed: HorseDecision =
              clampedTarget >= heroTotal - 0.005
                ? { ...workingDecision, action: 'all_in', amount: undefined }
                : { ...workingDecision, action: 'raise', amount: clampedTarget };
            if (proposed.action === 'all_in') delete proposed.amount;
            const legal = legalize(proposed);
            if (legal.action === 'raise' || legal.action === 'all_in') {
              return legal;
            }
          }
        }
      }

      return workingDecision;
    }

    // -------------------------------------------------------------------------
    // W6A Repair 3(b): Medium Flop/Turn Check-Raise / Raise Rescue vs Verified Hyper-Bluff XR
    // Never fires on `tier === 'prior'` so all recorded baseline law tests stay 100% untouched.
    // -------------------------------------------------------------------------
    if (
      workingDecision.action === 'fold' &&
      !workingDecision.continuationGuard &&
      (spot.street === 'flop' || spot.street === 'turn') &&
      spot.heroWasRaisedOnStreet &&
      !isLargePostflopRaiseWar(spot) &&
      spot.potOdds > NLH_POLARIZED_CALL_MIN_POT_ODDS &&
      spot.potFrac <= NLH_HYPER_BLUFF_XR_MAX_POT_FRAC + 1e-9 &&
      spot.incCallBb < NLH_RAISE_WAR_MIN_CALL_BB &&
      (!Array.isArray(gs.legalActions) ||
        gs.legalActions.includes('call') ||
        gs.legalActions.includes('all_in')) &&
      !cls.hasFourCardBoardBeatHazard &&
      (cls.isOverpair || (cls.isTopPair && cls.kicker >= 10)) &&
      isVerifiedHyperBluffCheckRaiser(spot.aggressorUserId, spot.atMs, mindOn)
    ) {
      const xrRescueEq = computeDeterministicHoldemRangeEquity(
        spot.hole,
        spot.board,
        spot.deadCards,
        spot.liveOpps.length,
        0.42,
        false
      );
      if (xrRescueEq >= spot.potOdds + NLH_HYPER_BLUFF_XR_RELIEF_MARGIN) {
        return buildCallDecision(workingDecision, spot, legalize);
      }
    }

    // -------------------------------------------------------------------------
    // W8D Fix 3c: Flop/Turn Open-Jam / Donk-Jam Bully Defense (`200bb+` turn open-jam steals,
    // `#63932636` / `#63933026`, `bigBetShare >= 0.45 && vpip >= 0.48 && betWhenCheckedTo >= 0.45`, non-`prior`)
    // -------------------------------------------------------------------------
    if (
      workingDecision.action === 'fold' &&
      !workingDecision.continuationGuard &&
      (spot.street === 'flop' || spot.street === 'turn') &&
      spot.streetWagers <= 1 &&
      !spot.heroWasRaisedOnStreet &&
      spot.potFrac > NLH_SINGLE_BET_RELIEF_MAX_POT_FRAC &&
      (!Array.isArray(gs.legalActions) ||
        gs.legalActions.includes('call') ||
        gs.legalActions.includes('all_in')) &&
      !cls.hasFourCardBoardBeatHazard &&
      (cls.isOverpair || cls.isTopPairGoodKickerPlus) &&
      isVerifiedOpenJamBully(spot.aggressorUserId, spot.atMs, mindOn)
    ) {
      const bullyDefenseEq = computeDeterministicHoldemRangeEquity(
        spot.hole,
        spot.board,
        spot.deadCards,
        spot.liveOpps.length,
        0.4,
        false
      );
      if (bullyDefenseEq >= spot.potOdds + 0.04) {
        return buildCallDecision(workingDecision, spot, legalize);
      }
    }

    // -------------------------------------------------------------------------
    // Repair 3 + W8D Fix 3a/3b: Relieve Single-Bet Postflop Over-Folding With Top Pair+,
    // Flop/Turn 8+-Out Draws, Checked-Flop Turn Probes (when switch is off), & HU Delayed River Probes
    // -------------------------------------------------------------------------
    const isHuDelayedRiverProbe =
      spot.liveOpps.length === 1 &&
      spot.street === 'river' &&
      spot.priorStreetCheckedThrough &&
      spot.potFrac <= NLH_RIVER_DELAYED_PROBE_MAX_POT_FRAC + 1e-9;
    const isHuCheckedFlopTurnProbe =
      spot.liveOpps.length === 1 && spot.street === 'turn' && spot.priorStreetCheckedThrough;
    const deferRiverProbeToPostPriorPass = passMode === 'pre' && isHuDelayedRiverProbe;
    const ownedByDedicatedHuSingleBetPricer =
      spot.liveOpps.length === 1 &&
      ((spot.street === 'river' && (!isHuDelayedRiverProbe || deferRiverProbeToPostPriorPass)) ||
        (isHuCheckedFlopTurnProbe &&
          opts.holdemTurnFacingBetAfterCheckedFlopIsPeoplePriced === true));
    if (
      workingDecision.action === 'fold' &&
      !workingDecision.continuationGuard &&
      !ownedByDedicatedHuSingleBetPricer &&
      spot.streetWagers <= 1 &&
      !spot.heroWasRaisedOnStreet &&
      spot.heroStreetInvested <= 0.005 &&
      spot.preflopRaises <= 2 &&
      spot.liveOpps.length <= 2 &&
      spot.potFrac <= NLH_SINGLE_BET_RELIEF_MAX_POT_FRAC + 1e-9 &&
      (!Array.isArray(gs.legalActions) ||
        gs.legalActions.includes('call') ||
        gs.legalActions.includes('all_in')) &&
      !cls.hasFourCardBoardBeatHazard &&
      !shouldFoldHoldemCashPolarizedWagerCall(spot, cls, mindOn)
    ) {
      const hasTurnNutFlushDraw =
        spot.street === 'turn' &&
        (() => {
          for (const suit of SUITS) {
            const bIn = spot.board.filter((c) => c.suit === suit);
            const hIn = spot.hole.filter((c) => c.suit === suit);
            if (hIn.length >= 1 && bIn.length + hIn.length >= 4 && bIn.length < 4) {
              const aceOnB = bIn.some((c) => c.rank === 'A');
              const kingOnB = bIn.some((c) => c.rank === 'K');
              const hMax = Math.max(...hIn.map((c) => RANK_VAL[c.rank] ?? 0));
              if (hMax === 14 || (aceOnB && hMax === 13) || (aceOnB && kingOnB && hMax === 12)) {
                return true;
              }
            }
          }
          return false;
        })();
      const isTurnBarrelUnmadeOopDraw =
        spot.street === 'turn' &&
        !spot.inPosition &&
        !spot.priorStreetCheckedThrough &&
        spot.priorStreetsWithWagers >= 1 &&
        cls.cat === 1 &&
        !cls.isTopPairGoodKickerPlus;
      const maxOopTurnBarrelDrawPotFrac =
        cls.strongCleanDrawOuts >= 12 && hasTurnNutFlushDraw ? 0.8 : 0.62;
      const passesTurnOopDrawBarrelCap =
        !isTurnBarrelUnmadeOopDraw || spot.potFrac <= maxOopTurnBarrelDrawPotFrac + 1e-9;

      const qualifiesHand = isHuDelayedRiverProbe
        ? cls.isRiverDelayedProbeBluffCatcher
        : isHuCheckedFlopTurnProbe
          ? cls.isOverpair ||
            cls.isTopPairGoodKickerPlus ||
            (spot.potFrac <= 0.85 + 1e-9 &&
              (cls.isRiverDelayedProbeBluffCatcher ||
                cls.strongCleanDrawOuts >= NLH_SINGLE_BET_RELIEF_MIN_DRAW_OUTS))
          : cls.isTopPairGoodKickerPlus ||
            ((spot.street === 'flop' || spot.street === 'turn') &&
              passesTurnOopDrawBarrelCap &&
              cls.strongCleanDrawOuts >= NLH_SINGLE_BET_RELIEF_MIN_DRAW_OUTS);
      if (qualifiesHand) {
        const aggrWidth =
          mindOn && spot.aggressorUserId
            ? holdemSharedAggressorExpansionOf(spot.aggressorUserId, spot.atMs, false, {
                street: spot.street,
                betToPot: spot.potFrac,
                isMultiBarrel: spot.priorStreetsWithWagers >= 2,
                priorStreetCheckedThrough: spot.priorStreetCheckedThrough,
                board: spot.board,
              })
            : 1.0;
        const minRequiredAggrWidth = isHuDelayedRiverProbe
          ? NLH_RIVER_DELAYED_PROBE_MIN_AGGR_WIDTH
          : NLH_SINGLE_BET_RELIEF_MIN_AGGR_WIDTH;
        if (aggrWidth >= minRequiredAggrWidth) {
          const isDelayedProbe = spot.priorStreetCheckedThrough;
          const rangeFloor = isHuDelayedRiverProbe
            ? 0.42
            : isDelayedProbe
              ? 0.44
              : spot.street === 'flop'
                ? 0.46
                : 0.5;
          const rawHeroEq = computeDeterministicHoldemRangeEquity(
            spot.hole,
            spot.board,
            spot.deadCards,
            spot.liveOpps.length,
            rangeFloor,
            spot.street === 'turn' && !isDelayedProbe
          );
          const oopTurnUnmadeRealizationMult =
            isTurnBarrelUnmadeOopDraw && spot.maxOppBehind > 0.25 * (spot.pot + spot.toCall)
              ? 0.85
              : 1.0;
          const heroEq = rawHeroEq * oopTurnUnmadeRealizationMult;
          const margin = isHuDelayedRiverProbe
            ? NLH_RIVER_DELAYED_PROBE_MARGIN
            : isDelayedProbe
              ? NLH_DELAYED_PROBE_RELIEF_MARGIN
              : NLH_STANDARD_SINGLE_BET_RELIEF_MARGIN;
          if (heroEq >= spot.potOdds + margin) {
            return buildCallDecision(workingDecision, spot, legalize);
          }
        }
      }
    }

    return workingDecision;
  } catch {
    return decision;
  }
}
