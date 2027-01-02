/**
 * Wave-8 W8C Tournament Postflop Discipline & Nonlinear Postflop ICM Stack Preservation
 * (`HorseTournamentPostflopDiscipline.ts`).
 *
 * Strictly scoped to single-board, high-only non-Fixed-Limit tournament postflop decisions
 * (`isTournament`, `!isHiLo`, `!isFixedLimit`, `!bombPot`, `!allInOrFold`, `(boardCount ?? 1) === 1`),
 * gated on `opts.omahaOpponentLifetimeHud === true`:
 *
 *  (2A) Exact Nonlinear Postflop ICM Required-Equity & Bubble / Pay-Ladder Commitment Ceiling
 *       (NLH & high-only Omaha PLO4/PLO5/PLO6 tournaments):
 *       When `(spotsPaid ?? 1) >= 2`, non-satellite, and near-bubble / ITM pay-ladder
 *       (`playersLeft <= ceil(spotsPaid * 1.35)` with shorter stacks alive, effective `effBF >= 1.25`):
 *       - Requires postflop calls risking `>= 20%` of Hero's street-start stack (`potOdds > 0.15`)
 *         to clear exact nonlinear ICM required equity:
 *             `eq_req_icm = (potOdds * effBF) / (1 + potOdds * (effBF - 1))`
 *         (closing Hand `5cfc5c43`: `43.6bb` 2nd-in-chips calling `14.8bb` turn overbet jam on monotone
 *         `Qd-Jd-2d-6s` with `KQo` no diamond on `9/8` stone bubble while `6.5bb` Seat 1 sits alive).
 *       - Caps proactive 1-pair / bare-overpair / bare-set-on-3flush-4straight offensive bets/barrels/raises
 *         from committing `> min(0.42, 0.58 / effBF)` of Hero's hand-starting stack against covering or
 *         comparable stacks (`maxLiveOppTotal >= 0.65 * heroStartStack`)
 *         (closing Hand `6a0a7c3c`: PLO6 `19bb` triple-barreling all-in with bare middle set on
 *         3-flush + 4-straight board while `2.2bb` Seat 3 ladders).
 *
 *  (2B) Bare `cat === 1` High-Card Call-Down Guard (2-card NLH tournaments):
 *       Facing `potFrac >= 0.35` and `potOdds >= 0.18` (strictly above `0.15` token-call line), folds
 *       unpaired `cat === 1` hands with `< 6` clean draw outs (never calling `8.7x` pot flop jams with
 *       bare `AQo` as in `bba46dd8` or turn check-jams with bare `ATo` as in `3e4644e0`), plus
 *       double-paired board-only `Queen-high`-or-worse chop-illusion folds (`potOdds > 0.15`).
 *
 *  (2C) `>= 30bb` 1-Pair & Board-Paired 1-Pair Raise-War Guard + Weak-Kicker Trips River Jam Guard
 *       (2-card NLH tournaments):
 *       - At `effStackBb >= 30`, downgrades flop/turn/river bare 1-pair and board-paired 1-pair
 *         value raises (`potFrac > 0.33`) to pot-controlled `call` (or `fold` when raise-war/ICM fails),
 *         and folds bare 1-pair (`cleanDrawOuts < 7`) facing `>= 22bb` or `>= 2.6x` (`potOdds >= 0.22`)
 *         postflop raises unless raiser has verified hyper-aggressive maniac stats (`tier !== 'prior'`).
 *         Closes `a31398b4` (`-144.9bb` #1 loss of week), `0b015864`, and `e9b46c51`.
 *       - Folds one-hole-card weak-kicker trips (`cat === 4`, paired board, `!isPocketPair`, `kicker <= 9`)
 *         facing `>= 35bb` (or `>= 1.15x` pot with `>= 25bb`) deep river jams/overbets (`effStackBb >= 40`)
 *         unless raiser has verified hyper-aggressive maniac stats (`tier !== 'prior'`).
 *         Closes `602fafe5` (`-123.4bb` #3 loss of week, `K8s` trips calling `97.6bb` river jam).
 *
 *  (2D) Pure-Air Barrel, Bluff-Raise & SPR Commit-Fold Discipline (NLH & Omaha tournaments):
 *       Replaces unpriced `v57_barrel_intent_roll` pure-air multi-street spew:
 *       - Vetoes river pure-air shoves (`cat === 1` or board-only chop, `e < 0.08` / committing `>= 42%`
 *         of remaining stack, closing `4dcb44a9` `45.3bb` river jam with `7-high`), multiway turn/river
 *         pure-air barrels, unblocked / anti-station turn (`cat === 1`, `< 4` outs) & river 3-barrels
 *         (closing `edacacf5` `-71.6bb` 3-barrel pure air), and pure-air / `< 8`-out postflop bluff-raises
 *         committing `>= 42%` of stack or on turn/river/multiway without verified high-fold stats
 *         (closing `ecb12757` `-128.5bb` turn bluff-raise to `102bb` -> fold, plus SPR-commit `45%-88%`
 *         stack bet/raise -> fold spew).
 *
 *  (2E) River `Two-Pair+` Value Extraction & `Full House+` Value Raises (2-card NLH tournaments):
 *       - Checked-to IP on river with genuine `Two-Pair+` (`eq >= 0.76`) or OOP on river with `Flush+` /
 *         nut `Straight+` (`eq >= 0.82`), `!hasFourCardBoardBeatHazard`, `effBF < 1.85`: converts passive
 *         check (`o.no_lead_check`) into deterministic card-hashed `48%-68%` pot value bet
 *         (closing `94000232` flush check in `49.5bb` pot and `b04694b1` straight check in `39.6bb` pot).
 *       - Facing `<= 0.50` pot single river bet with `Full House+` (`cat >= 7`, `!underfull`, `eq >= 0.88`,
 *         or undominated nut `Flush+ / Straight+` at `eq >= 0.90`): upgrades flat-call to deterministic
 *         `2.6x-3.0x` value raise (closing `280fd74e` flatting `25%` pot with Full House).
 *
 * Pure, deterministic, identity-blind: zero `Math.random()`, zero `fastRandom()`, zero `Date.now()`,
 * zero `HorseMind` worker-local reads, zero identity branching, zero unshown hole cards.
 */
import type { Card, HorseDecision, SeatPlayer } from '../types.js';
import {
  nlhNutStatus,
  omahaNutStatus,
  scoreHoldem,
  scoreOmahaHiPartial,
  type VariantInfo,
} from './HorseEval.js';
import {
  classifyHoldemPostflopHand,
  computeDeterministicHoldemRangeEquity,
  computePolarizedHoldemWagerEquity,
  holdemSpotHashUnit,
  type HoldemHandClassification,
} from './HorseHoldemPostflopDiscipline.js';
import {
  holdemDecisionTimestampOf,
  holdemSharedAggressorExpansionOf,
} from './HorseHoldemSharedAggressorWidth.js';
import { holdemTourneyBountyChipOverlay } from './HorseHoldemTournamentShortStackBounty.js';
import type { HorseDecideOpts, HorseGameStateV2 } from './HorseLogic.js';
import { peopleAverageOf } from './HorseOpponentPeopleAverages.js';
import { actsAfterOnLaterStreets } from './HorseSeatRoles.js';
import { isFourFlushOrFourStraightBoard } from './HorseSmallProbeValueRaise.js';
import { TOKEN_CALL_PRICE } from './HorseTokenCallPrice.js';
import { isSinglePaidWinnerTakeAllStage } from './HorseTournamentIcmAndPkoContinuity.js';
import { payoutWeightOfPools } from './HorseTournamentUtility.js';
import { countPhysicalPostflopDrawOuts } from './HorseTwoStreetPlanAndDrawOdds.js';
import { OPPONENT_KNOWLEDGE_PEOPLE_PRIORS } from './opponentKnowledge/OpponentKnowledge.js';
import { decisionOpponentKnowledge } from './opponentKnowledge/decisionOpponentKnowledge.js';

/** Near-bubble / ITM ladder field ratio ceiling (`playersLeft <= ceil(spotsPaid * 1.35)`). */
export const TOURNEY_POSTFLOP_ICM_MAX_FIELD_RATIO = 1.35;
/** Minimum Malmuth-Harville effective bubble factor (`>= 1.25`) activating postflop ICM preservation. */
export const TOURNEY_POSTFLOP_ICM_MIN_EFF_BF = 1.25;
/** Minimum street-start stack share risked by a call (`>= 0.20`) requiring nonlinear `eq_req_icm`. */
export const TOURNEY_POSTFLOP_ICM_CALL_MIN_STACK_RISK = 0.2;
/** Hard cap (`0.42`) on 1-pair / endangered-set proactive offensive stack commitment under ICM pressure. */
export const TOURNEY_POSTFLOP_ICM_OFFENSE_HARD_CAP = 0.42;
/** Numerator (`0.58 / effBF`) scaling proactive offensive commitment ceiling with bubble factor. */
export const TOURNEY_POSTFLOP_ICM_OFFENSE_BF_NUMERATOR = 0.58;
/** Opponent-to-Hero starting stack ratio (`>= 0.65`) classifying a comparable or covering threat. */
export const TOURNEY_POSTFLOP_COMPARABLE_STACK_RATIO = 0.65;

/** Minimum pot-fraction wager (`>= 0.35`) triggering tournament bare `cat === 1` call-down protection. */
export const TOURNEY_BARE_HIGH_CARD_MIN_POT_FRAC = 0.35;
/** Minimum non-token pot-odds floor (`>= 0.18`, strictly above `0.15`) for bare high-card folds. */
export const TOURNEY_BARE_HIGH_CARD_MIN_POT_ODDS = 0.18;
/** Minimum clean draw outs (`>= 6`) exempting an unpaired hand from bare high-card folding. */
export const TOURNEY_BARE_HIGH_CARD_MIN_CLEAN_OUTS = 6;
/** Maximum HU IP single-raised flop c-bet fraction (`< 0.45`) for `A-high` + nut-BDFD + gutshot float. */
export const TOURNEY_HU_IP_FLOAT_MAX_POT_FRAC = 0.45;
/** Prior multiplier (`>= 1.25x`) on `holdem.tournament.betWhenCheckedTo` for verified high-cbettor float. */
export const TOURNEY_HIGH_FREQ_CBET_PRIOR_MULT = 1.25;

/** Minimum effective hand depth (`>= 30 bb`) activating 1-pair raise-war & raise-call protection. */
export const TOURNEY_ONEPAIR_WAR_MIN_EFF_BB = 30;
/** Pot-fraction ceiling (`> 0.33`) above which `>= 30bb` bare / board-paired 1-pair never value-raises. */
export const TOURNEY_ONEPAIR_NO_RAISE_MIN_POT_FRAC = 0.33;
/** Incremental big-blind call floor (`>= 22 bb`) classifying a large tournament postflop raise-war. */
export const TOURNEY_RAISE_WAR_MIN_CALL_BB = 22;
/** Raise-to-bet ratio floor (`>= 2.6x`) classifying a large tournament postflop raise when `potOdds >= 0.22`. */
export const TOURNEY_RAISE_WAR_MIN_RATIO = 2.6;
/** Pot-odds floor (`>= 0.22`) paired with `TOURNEY_RAISE_WAR_MIN_RATIO` for postflop raise-war folds. */
export const TOURNEY_RAISE_WAR_MIN_POT_ODDS = 0.22;
/** Clean redraw outs floor (`>= 7`) required for bare 1-pair to call off a tournament postflop raise-war. */
export const TOURNEY_RAISE_WAR_REDRAW_OUTS_MIN = 7;
/** Prior multiplier (`>= 1.75x`) on `checkRaiseRate` qualifying a verified hyper-aggro postflop maniac. */
export const TOURNEY_HYPER_AGGRO_XR_PRIOR_MULT = 1.75;

/** Minimum effective depth (`>= 40 bb`) for weak-kicker 1-card trips deep river jam/overbet guard. */
export const TOURNEY_WEAK_TRIPS_MIN_EFF_BB = 40;
/** Maximum kicker rank (`<= 9`, i.e. `9` or worse, such as `K8s` on `K-K-x`) for weak-kicker trips fold. */
export const TOURNEY_WEAK_TRIPS_MAX_KICKER_RANK = 9;
/** Incremental river call in big blinds (`>= 35 bb`) triggering weak-kicker trips jam guard. */
export const TOURNEY_WEAK_TRIPS_JAM_MIN_CALL_BB = 35;
/** River overbet pot-fraction (`>= 1.15`) paired with `>= 25 bb` call triggering weak-kicker trips fold. */
export const TOURNEY_WEAK_TRIPS_OVERBET_MIN_POT_FRAC = 1.15;
/** Minimum river overbet call in big blinds (`>= 25 bb`) for weak-kicker trips overbet fold. */
export const TOURNEY_WEAK_TRIPS_OVERBET_MIN_CALL_BB = 25;

/** River pure-air equity floor (`< 0.08`) where large river bets and all-in shoves are unconditionally vetoed. */
export const TOURNEY_RIVER_PURE_AIR_MAX_EQ = 0.08;
/** Street-stack commitment share (`>= 0.42`) banning pure-air river shoves, turn barrels & air bluff-raises. */
export const TOURNEY_PURE_AIR_COMMIT_STACK_SHARE = 0.42;
/** Upper non-all-in commitment band (`0.88`) catching `45%-88%` SPR commit-then-fold spew wagers. */
export const TOURNEY_SPR_COMMIT_FOLD_MAX_SHARE = 0.88;
/** Lower non-all-in commitment band (`0.45`) catching `>= 45%` stack commit-then-fold spew wagers. */
export const TOURNEY_SPR_COMMIT_FOLD_MIN_SHARE = 0.45;
/** Minimum clean outs (`>= 4`) required on the turn before an unblocked air barrel is considered. */
export const TOURNEY_TURN_AIR_MIN_OUTS = 4;
/** Minimum strong clean draw outs (`>= 8`, OESD / flush draw) required to semi-bluff raise >= 42% stack. */
export const TOURNEY_SEMI_BLUFF_RAISE_MIN_OUTS = 8;
/** Sticky-caller `foldToBet` ceiling (`<= 0.38`) vetoing pure-air tournament barrels. */
export const TOURNEY_STATION_MAX_FOLD_TO_BET = 0.38;
/** Sticky-caller `foldToBigBet` ceiling (`<= 0.36`) vetoing `>= 60%` pot pure-air tournament barrels. */
export const TOURNEY_STATION_MAX_FOLD_TO_BIG_BET = 0.36;
/** Verified high-folder `foldToBet` floor (`>= 0.52`) permitting 1-card-blocked 3-barrels & small flop air raises. */
export const TOURNEY_HIGH_FOLDER_MIN_FOLD_TO_BET = 0.52;

/** Maximum effective bubble factor (`< 1.85`) permitting mandatory river `Two-Pair+` / `Flush+` value leads. */
export const TOURNEY_RIVER_VALUE_MAX_EFF_BF = 1.85;
/** Minimum river IP `Two-Pair+` deterministic equity (`>= 0.76`) converting passive checks to value bets. */
export const TOURNEY_RIVER_IP_TWO_PAIR_MIN_EQ = 0.76;
/** Minimum river OOP `Flush+ / nut Straight+` equity (`>= 0.82`) converting passive checks to value bets. */
export const TOURNEY_RIVER_OOP_NUT_VALUE_MIN_EQ = 0.82;
/** Lower pot-fraction bound (`0.48`) for deterministic tournament river `Two-Pair+` value bets. */
export const TOURNEY_RIVER_VALUE_BET_MIN_FRAC = 0.48;
/** Upper pot-fraction bound (`0.68`) for deterministic tournament river `Two-Pair+` value bets. */
export const TOURNEY_RIVER_VALUE_BET_MAX_FRAC = 0.68;
/** Maximum single river bet pot fraction (`<= 0.50`) eligible for `Full House+` value raise upgrades. */
export const TOURNEY_RIVER_BOAT_RAISE_MAX_POT_FRAC = 0.5;
/** Minimum deterministic equity (`>= 0.88`) required for `Full House+` river value raises. */
export const TOURNEY_RIVER_BOAT_RAISE_MIN_EQ = 0.88;
/** Lower multiplier (`2.6x`) for tournament river `Full House+` value raises. */
export const TOURNEY_RIVER_BOAT_RAISE_MIN_MULT = 2.6;
/** Upper multiplier (`3.0x`) for tournament river `Full House+` value raises. */
export const TOURNEY_RIVER_BOAT_RAISE_MAX_MULT = 3.0;

/** Fallback tournament `betWhenCheckedTo` baseline bound (`0.32`) when `peopleAverageOf` returns null. */
export const TOURNEY_DEFAULT_BET_CHECKED_TO_PRIOR = 0.32;
/** Fallback tournament `foldToBet` baseline bound (`0.46`) when `peopleAverageOf` returns null. */
export const TOURNEY_DEFAULT_FOLD_TO_BET_PRIOR = 0.46;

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
const clamp = (x: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, x));

function snapChipAmount(raw: number, chipUnit: number): number {
  if (chipUnit >= 1) return Math.round(raw);
  return Math.round(raw * 100) / 100;
}

function isTournamentModeState(gs: HorseGameStateV2): boolean {
  return (
    gs.gameMode === 'tournament' ||
    Boolean(gs.tournament) ||
    ['mtt', 'sng', 'spin', 'hu_sng'].includes(String(gs.format ?? '').toLowerCase())
  );
}

/**
 * Exact nonlinear postflop ICM required equity:
 *   `eq_req_icm = (potOdds * effBF) / (1 + potOdds * (effBF - 1))`
 * Reduces identically to `potOdds` when `effBF === 1`.
 */
export function computeNonlinearIcmRequiredEquity(potOdds: number, effBF: number): number {
  const p = clamp(fin(potOdds) ? potOdds : 0, 0, 1);
  const bf = fin(effBF) && effBF > 1 ? effBF : 1;
  if (bf <= 1 || p <= 0 || p >= 1) return p;
  const denom = 1 + p * (bf - 1);
  return denom > 1e-9 ? clamp((p * bf) / denom, p, 0.99) : p;
}

/**
 * Compact exact Malmuth-Harville prize equity (`<= 10` representative stacks) so postflop
 * bubble & pay-ladder ICM evaluation runs synchronously in microseconds with zero external spies.
 */
function compactMalmuthHarvilleEquity(
  stacks: readonly number[],
  payouts: readonly number[],
  heroIndex: number
): number {
  const n = stacks.length;
  if (heroIndex < 0 || heroIndex >= n || !(stacks[heroIndex]! > 0)) return 0;
  const kMax = Math.min(n, payouts.length);
  if (kMax <= 0) return 0;
  let prizeTotal = 0;
  for (let i = 0; i < kMax; i++) prizeTotal += Math.max(0, payouts[i]!);
  if (!(prizeTotal > 0)) return 0;
  const normPayouts = new Array<number>(kMax);
  for (let i = 0; i < kMax; i++) normPayouts[i] = (Math.max(0, payouts[i]!) / prizeTotal) * 100;

  let totalChips = 0;
  for (let i = 0; i < n; i++) totalChips += Math.max(0, stacks[i]!);
  if (!(totalChips > 0)) return 0;

  const memo = new Float64Array(1 << n);
  memo.fill(-1);

  const solve = (mask: number, place: number, remTotal: number): number => {
    if (place >= kMax || !(remTotal > 0)) return 0;
    const cached = memo[mask]!;
    if (cached >= 0) return cached;
    let eq = 0;
    for (let i = 0; i < n; i++) {
      if ((mask & (1 << i)) !== 0) continue;
      const si = stacks[i]!;
      if (!(si > 0)) continue;
      const pFirst = si / remTotal;
      if (i === heroIndex) {
        eq += pFirst * normPayouts[place]!;
      } else if (place + 1 < kMax) {
        eq += pFirst * solve(mask | (1 << i), place + 1, remTotal - si);
      }
    }
    memo[mask] = eq;
    return eq;
  };

  return solve(0, 0, totalChips);
}

function pairwiseMalmuthHarvilleBubbleFactor(
  stacks: readonly number[],
  payouts: readonly number[],
  heroIdx: number,
  oppIdx: number,
  riskChips: number,
  winChips?: number
): number {
  if (
    heroIdx < 0 ||
    heroIdx >= stacks.length ||
    oppIdx < 0 ||
    oppIdx >= stacks.length ||
    heroIdx === oppIdx ||
    !(stacks[heroIdx]! > 0) ||
    !(stacks[oppIdx]! > 0) ||
    !(riskChips > 0) ||
    payouts.length < 2
  ) {
    return 1;
  }
  const heroStack = stacks[heroIdx]!;
  const effRisk = Math.min(heroStack, riskChips);
  const effWin =
    typeof winChips === 'number' && Number.isFinite(winChips) && winChips > effRisk
      ? winChips
      : Math.min(heroStack, stacks[oppIdx]!, riskChips);
  if (!(effRisk > 0) || !(effWin > 0)) return 1;

  const foldStacks = stacks.slice();
  const oppFoldStack = Math.max(stacks[oppIdx]!, effWin);
  foldStacks[oppIdx] = oppFoldStack;

  const eqFold = compactMalmuthHarvilleEquity(foldStacks, payouts, heroIdx);
  const up = foldStacks.slice();
  up[heroIdx] = heroStack + effWin;
  up[oppIdx] = Math.max(0, oppFoldStack - effWin);
  const eqUp = compactMalmuthHarvilleEquity(up, payouts, heroIdx);

  const down = foldStacks.slice();
  down[heroIdx] = Math.max(0, heroStack - effRisk);
  down[oppIdx] = oppFoldStack + effRisk;
  const eqDown = down[heroIdx]! > 0 ? compactMalmuthHarvilleEquity(down, payouts, heroIdx) : 0;

  const gainPerChip = Math.max(0, eqUp - eqFold) / effWin;
  const lossPerChip = Math.max(0, eqFold - eqDown) / effRisk;
  if (!(gainPerChip > 1e-9) || !(lossPerChip > gainPerChip)) return 1;
  return clamp(lossPerChip / gainPerChip, 1, 4.5);
}

/**
 * Computes Hero's exact postflop effective bubble factor (`effBF >= 1.0`) when `(spotsPaid ?? 1) >= 2`
 * on a multi-place bubble or ITM pay-ladder (`playersLeft <= ceil(spotsPaid * 1.35)`) with at least
 * one shorter stack alive in the field or at the table. Returns `1` in WTA / HU / chip-EV stages.
 */
export function computeTournamentPostflopEffectiveBubbleFactor(input: {
  readonly gs: HorseGameStateV2;
  readonly heroUserId: string;
  readonly heroCurrentTotalChips: number;
  readonly opponentCurrentTotalChips: number;
  readonly riskChips: number;
  readonly winChips?: number;
}): {
  readonly effBF: number;
  readonly hasShorterStackAlive: boolean;
  readonly hasMicroStackAlive: boolean;
} {
  const t = input.gs.tournament;
  if (!t || isSinglePaidWinnerTakeAllStage(t)) {
    return { effBF: 1, hasShorterStackAlive: false, hasMicroStackAlive: false };
  }
  const isSatellite = t.satellite === true;
  const playersLeft = fin(t.playersLeft) ? Math.floor(t.playersLeft) : 0;
  let spotsPaid = fin(t.spotsPaid) && t.spotsPaid > 0 ? Math.floor(t.spotsPaid) : 0;
  if (isSatellite) {
    const rec = t as unknown as Record<string, unknown>;
    const satSeats =
      fin(rec.satelliteSeats) && rec.satelliteSeats > 0 ? Math.floor(rec.satelliteSeats) : 0;
    const gtdSeats =
      fin(rec.guaranteedSeats) && rec.guaranteedSeats > 0 ? Math.floor(rec.guaranteedSeats) : 0;
    const seatVal =
      fin(rec.seatValueCents) && rec.seatValueCents > 0
        ? rec.seatValueCents
        : fin(rec.ticketValueCents) && rec.ticketValueCents > 0
          ? rec.ticketValueCents
          : fin(rec.targetBuyInCents) && rec.targetBuyInCents > 0
            ? rec.targetBuyInCents
            : 0;
    const poolSeats =
      seatVal > 0 && fin(t.prizePoolCents) && t.prizePoolCents > 0
        ? Math.floor(t.prizePoolCents / seatVal)
        : 0;
    const posLadder = Array.isArray(t.payoutPct)
      ? t.payoutPct.filter((x): x is number => fin(x) && x > 0)
      : [];
    const ladderSeats =
      posLadder.length >= 2
        ? posLadder.filter((x) => x >= posLadder[0]! * 0.5).length
        : posLadder.length === 1
          ? 1
          : 0;
    spotsPaid = Math.max(spotsPaid, satSeats, gtdSeats, poolSeats, ladderSeats);
  }
  if (
    spotsPaid < 2 ||
    playersLeft <= 2 ||
    (isSatellite && playersLeft > 0 && playersLeft <= spotsPaid)
  ) {
    return { effBF: 1, hasShorterStackAlive: false, hasMicroStackAlive: false };
  }

  const bb = fin(input.gs.bigBlind) && input.gs.bigBlind > 0 ? input.gs.bigBlind : 1;
  const heroChips = Math.max(0, input.heroCurrentTotalChips);
  // Gather authoritative table stacks + remote field stacks to detect shorter & <= 6bb micro-stacks alive
  const tableTotals: Array<{ userId: string; chips: number }> = [];
  for (const p of input.gs.players ?? []) {
    if (!p || (p.is_sitting_out && !p.is_all_in)) continue;
    const tot = Math.max(0, (fin(p.stack) ? p.stack : 0) + (fin(p.bet) ? p.bet : 0));
    if (tot > 0) tableTotals.push({ userId: p.user_id, chips: tot });
  }
  const rawFieldStacks = Array.isArray(t.stacks)
    ? t.stacks.filter((s): s is number => fin(s) && s > 0)
    : [];

  let minOtherChips = Infinity;
  for (const entry of tableTotals) {
    if (entry.userId !== input.heroUserId && entry.chips < minOtherChips) {
      minOtherChips = entry.chips;
    }
  }
  for (const s of rawFieldStacks) {
    if (Math.abs(s - heroChips) > 0.5 && s < minOtherChips) {
      minOtherChips = s;
    }
  }
  const hasShorterStackAlive = Number.isFinite(minOtherChips) && minOtherChips < heroChips * 0.85;
  const hasMicroStackAlive = hasShorterStackAlive && minOtherChips <= 6 * bb + 1e-6;

  const maxFieldRatio = isSatellite ? 1.5 : TOURNEY_POSTFLOP_ICM_MAX_FIELD_RATIO;
  const inBubbleOrPayLadder = isSatellite
    ? t.nearBubble === true ||
      t.handForHand === true ||
      (t as { handForHandExpected?: boolean }).handForHandExpected === true ||
      (playersLeft > spotsPaid && playersLeft <= Math.ceil(spotsPaid * maxFieldRatio))
    : t.nearBubble === true ||
      t.handForHand === true ||
      t.inMoney === true ||
      (playersLeft > 0 && playersLeft <= Math.ceil(spotsPaid * maxFieldRatio));
  if (!inBubbleOrPayLadder) {
    return { effBF: 1, hasShorterStackAlive, hasMicroStackAlive };
  }

  const oppChips = Math.max(0, input.opponentCurrentTotalChips);
  const risk = Math.min(
    heroChips,
    oppChips > 0 ? oppChips : heroChips,
    Math.max(1, input.riskChips)
  );
  if (!(heroChips > 0) || !(risk > 0)) {
    return { effBF: 1, hasShorterStackAlive: false, hasMicroStackAlive: false };
  }

  const payoutWeight = isSatellite ? 1 : clamp(payoutWeightOfPools(t), 0, 1);
  if (!(payoutWeight > 0)) {
    return { effBF: 1, hasShorterStackAlive: false, hasMicroStackAlive: false };
  }
  if (!isSatellite && !hasShorterStackAlive) {
    return { effBF: 1, hasShorterStackAlive: false, hasMicroStackAlive: false };
  }

  const payouts = isSatellite
    ? Array.from({ length: spotsPaid }, () => 100 / spotsPaid)
    : Array.isArray(t.payoutPct) && t.payoutPct.filter((x) => fin(x) && x > 0).length >= 2
      ? t.payoutPct.filter((x): x is number => fin(x) && x >= 0)
      : Array.from({ length: spotsPaid }, (_, idx) => Math.pow(0.68, idx) * 100);

  const evalPairwisePostflopBf = (
    vec: readonly number[],
    pay: readonly number[],
    hIdx: number,
    oIdx: number
  ): number => {
    if (!isSatellite) {
      return pairwiseMalmuthHarvilleBubbleFactor(vec, pay, hIdx, oIdx, risk, input.winChips);
    }
    const hStack = vec[hIdx] ?? 0;
    const oStack = vec[oIdx] ?? 0;
    if (!(hStack > 0) || !(oStack > 0) || pay.length < 2) return 1;
    const effRisk = Math.min(hStack, risk);
    const effWin =
      fin(input.winChips) && input.winChips > effRisk
        ? input.winChips
        : Math.min(hStack, oStack, risk);
    if (!(effRisk > 0) || !(effWin > 0)) return 1;
    const foldStacks = vec.slice();
    const oppFoldStack = Math.max(oStack, effWin);
    foldStacks[oIdx] = oppFoldStack;
    const eqFold = compactMalmuthHarvilleEquity(foldStacks, pay, hIdx);
    const up = foldStacks.slice();
    up[hIdx] = hStack + effWin;
    up[oIdx] = Math.max(0, oppFoldStack - effWin);
    const eqUp = compactMalmuthHarvilleEquity(up, pay, hIdx);
    const down = foldStacks.slice();
    down[hIdx] = Math.max(0, hStack - effRisk);
    down[oIdx] = oppFoldStack + effRisk;
    const eqDown = down[hIdx]! > 0 ? compactMalmuthHarvilleEquity(down, pay, hIdx) : 0;
    const gainPerChip = Math.max(0, eqUp - eqFold) / effWin;
    const lossPerChip = Math.max(0, eqFold - eqDown) / effRisk;
    if (!(lossPerChip > gainPerChip)) return 1;
    if (!(gainPerChip > 1e-9)) return 8.0;
    return clamp(lossPerChip / gainPerChip, 1, 8.0);
  };

  // Exact compact field (<= 10 players) when full field stacks fit directly:
  if (rawFieldStacks.length >= 3 && rawFieldStacks.length <= 10 && payouts.length >= 2) {
    const clean = rawFieldStacks.slice();
    let heroIdx = -1;
    const heroObserved = t.stackByUser?.[input.heroUserId];
    if (fin(heroObserved) && heroObserved > 0) {
      heroIdx = clean.findIndex((s) => Math.abs(s - heroObserved) <= 1);
    }
    if (heroIdx < 0) {
      heroIdx = 0;
      let bestDiff = Math.abs(clean[0]! - heroChips);
      for (let i = 1; i < clean.length; i++) {
        const d = Math.abs(clean[i]! - heroChips);
        if (d < bestDiff) {
          bestDiff = d;
          heroIdx = i;
        }
      }
    }
    clean[heroIdx] = heroChips;

    let oppIdx = -1;
    let bestOppScore = Infinity;
    for (let i = 0; i < clean.length; i++) {
      if (i === heroIdx) continue;
      const d = Math.abs(clean[i]! - (oppChips > 0 ? oppChips : heroChips));
      if (d < bestOppScore) {
        bestOppScore = d;
        oppIdx = i;
      }
    }
    if (oppIdx >= 0) {
      if (oppChips > 0) clean[oppIdx] = oppChips;
      const rawBf = evalPairwisePostflopBf(clean, payouts.slice(0, clean.length), heroIdx, oppIdx);
      const effBF = rawBf > 1 ? 1 + (rawBf - 1) * payoutWeight : 1;
      return { effBF, hasShorterStackAlive, hasMicroStackAlive };
    }
  }

  // Representative compact Malmuth-Harville model (<= 9 players) for larger multi-table bubbles/ladders:
  const effLeft =
    playersLeft >= 3 ? playersLeft : Math.max(3, rawFieldStacks.length, tableTotals.length);
  const modelN = Math.min(9, Math.max(3, effLeft));
  const modelPaid = Math.min(modelN - 1, Math.max(2, Math.round((spotsPaid / effLeft) * modelN)));
  const avgChips =
    fin(t.avgStackChips) && t.avgStackChips > 0
      ? t.avgStackChips
      : rawFieldStacks.length > 0
        ? rawFieldStacks.reduce((a, b) => a + b, 0) / rawFieldStacks.length
        : heroChips;
  const effOpp = oppChips > 0 ? oppChips : avgChips;
  const shortAnchor = Number.isFinite(minOtherChips)
    ? minOtherChips
    : Math.max(1, Math.round(avgChips * 0.35));
  const modelStacks: number[] = [heroChips, effOpp, shortAnchor];
  for (let i = 3; i < modelN; i++) {
    const frac = modelN > 4 ? (i - 3) / (modelN - 4) : 0.5;
    modelStacks.push(Math.max(1, Math.round(avgChips * (0.65 + 0.7 * frac))));
  }
  const modelPayouts =
    payouts.length >= modelPaid
      ? payouts.slice(0, modelPaid)
      : Array.from({ length: modelPaid }, (_, idx) => Math.pow(0.68, idx) * 100);
  const rawBf = pairwiseMalmuthHarvilleBubbleFactor(
    modelStacks,
    modelPayouts,
    0,
    1,
    risk,
    input.winChips
  );
  const effBF = rawBf > 1 ? 1 + (rawBf - 1) * payoutWeight : 1;
  return { effBF, hasShorterStackAlive: true, hasMicroStackAlive };
}

interface ParsedTournamentPostflopSpot {
  readonly street: 'flop' | 'turn' | 'river';
  readonly isOmaha: boolean;
  readonly hole: readonly Card[];
  readonly board: readonly Card[];
  readonly deadCards: readonly Card[];
  readonly liveOpps: readonly SeatPlayer[];
  readonly inPosition: boolean;
  readonly bb: number;
  readonly chipUnit: number;
  readonly heroBet: number;
  readonly stack: number;
  readonly heroStreetStartStack: number;
  readonly heroHandStartStack: number;
  readonly maxLiveOppHandStartStack: number;
  readonly maxLiveOppCurrentTotal: number;
  readonly maxOppBehind: number;
  readonly effStackBb: number;
  readonly currentBet: number;
  readonly rawToCall: number;
  readonly toCall: number;
  readonly pot: number;
  readonly potBeforeBet: number;
  readonly potFrac: number;
  readonly potOdds: number;
  readonly facingBet: boolean;
  readonly preflopRaises: number;
  readonly oppReraisedPreflop: boolean;
  readonly streetWagers: number;
  readonly heroWasRaisedOnStreet: boolean;
  readonly priorStreetsWithWagers: number;
  readonly oppRaisedPriorPostflopStreet: boolean;
  readonly raiseToBetRatio: number;
  readonly incCallBb: number;
  readonly aggressorUserId: string | null;
  readonly atMs: number;
}

function parseTournamentPostflopSpot(
  player: SeatPlayer,
  gs: HorseGameStateV2,
  vi: VariantInfo,
  opts: HorseDecideOpts
): ParsedTournamentPostflopSpot | null {
  const street =
    gs.stage === 'flop'
      ? 'flop'
      : gs.stage === 'turn'
        ? 'turn'
        : gs.stage === 'river'
          ? 'river'
          : null;
  if (street === null || !isTournamentModeState(gs)) return null;
  if (vi.isShortDeck || vi.isFixedLimit || gs.bettingStructure === 'fixed_limit') return null;
  const isHiLo = gs.variantRules ? gs.variantRules.splitLow8OrBetter === true : vi.isHiLo === true;
  if (isHiLo) return null;
  if (
    (gs.boardCount ?? 1) !== 1 ||
    (gs.communityCards2?.length ?? 0) > 0 ||
    (gs.communityCards3?.length ?? 0) > 0 ||
    gs.bombPot === true ||
    gs.allInOrFold === true
  ) {
    return null;
  }
  const isOmaha = vi.isOmaha === true;
  if (!Array.isArray(player.cards)) return null;
  if (
    !isOmaha &&
    (String(gs.gameVariant ?? '').toLowerCase() !== 'nlh' || player.cards.length !== 2)
  ) {
    return null;
  }
  if (isOmaha && player.cards.length < 4) return null;
  if (player.is_folded || player.is_all_in || player.is_sitting_out) return null;

  const board = gs.communityCards ?? [];
  const expectedBoardLen = street === 'flop' ? 3 : street === 'turn' ? 4 : 5;
  if (board.length !== expectedBoardLen) return null;

  const liveOpps = (gs.players ?? []).filter(
    (p) => p.seat !== player.seat && !p.is_folded && (!p.is_sitting_out || p.is_all_in)
  );
  if (liveOpps.length === 0) return null;

  const bb = fin(gs.bigBlind) && gs.bigBlind > 0 ? gs.bigBlind : 1;
  const chipUnit = fin(gs.chipUnit) && gs.chipUnit > 0 ? gs.chipUnit : 1;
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
  let flopHadWager = false;
  let turnHadWager = false;
  let flopWagersCount = 0;
  let turnWagersCount = 0;
  let oppRaisedPriorPostflopStreet = false;
  const priorStreetMaxByActor = new Map<string, number>();

  for (const a of hist) {
    const isWager =
      a.action === 'bet' ||
      a.action === 'raise' ||
      (a.action === 'all_in' && ((a.amount ?? 0) > 0 || a.isFullRaise !== undefined));
    const isRaiseAction = a.action === 'raise' || (a.action === 'all_in' && a.isFullRaise === true);
    const isHero =
      (typeof a.userId === 'string' && a.userId.length > 0 && a.userId === player.user_id) ||
      a.seat === player.seat;

    if (a.stage !== street && (a.stage === 'preflop' || a.stage === 'flop' || a.stage === 'turn')) {
      const amt = fin(a.amount) && a.amount > 0 ? a.amount : 0;
      if (amt > 0) {
        const keyS = typeof a.seat === 'number' ? `${a.stage}|s:${a.seat}` : '';
        const keyU =
          typeof a.userId === 'string' && a.userId.length > 0 ? `${a.stage}|u:${a.userId}` : '';
        if (keyS)
          priorStreetMaxByActor.set(keyS, Math.max(priorStreetMaxByActor.get(keyS) ?? 0, amt));
        if (keyU)
          priorStreetMaxByActor.set(keyU, Math.max(priorStreetMaxByActor.get(keyU) ?? 0, amt));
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
      if (!isHero && (isRaiseAction || flopWagersCount >= 1)) {
        oppRaisedPriorPostflopStreet = true;
      }
      flopWagersCount++;
      flopHadWager = true;
    }
    if (a.stage === 'turn' && isWager && street === 'river') {
      if (!isHero && (isRaiseAction || turnWagersCount >= 1)) {
        oppRaisedPriorPostflopStreet = true;
      }
      turnWagersCount++;
      turnHadWager = true;
    }

    if (a.stage === street && isWager) {
      streetWagers++;
      const amt = fin(a.amount) && a.amount > 0 ? a.amount : 0;
      if (isHero) {
        if (amt > heroLastStreetWager) heroLastStreetWager = amt;
      } else {
        if (lastStreetWagerAmt > 0) prevWagerBeforeLastOppRaise = lastStreetWagerAmt;
        aggressorSeat = typeof a.seat === 'number' ? a.seat : null;
        if (typeof a.userId === 'string' && a.userId.length > 0) aggressorUserId = a.userId;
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

  const priorInvestedOf = (p: SeatPlayer): number => {
    let sum = 0;
    for (const st of ['preflop', 'flop', 'turn'] as const) {
      if (st === street) continue;
      const byS = priorStreetMaxByActor.get(`${st}|s:${p.seat}`) ?? 0;
      const byU = p.user_id ? (priorStreetMaxByActor.get(`${st}|u:${p.user_id}`) ?? 0) : 0;
      sum += Math.max(byS, byU);
    }
    return sum;
  };
  const handStartStackOf = (p: SeatPlayer): number => {
    const st = fin(p.stack) ? Math.max(0, p.stack) : 0;
    const bt = fin(p.bet) ? Math.max(0, p.bet) : 0;
    const inv = fin(p.totalInvested) ? Math.max(0, p.totalInvested) : 0;
    if (inv > bt + 0.005) return st + inv;
    const fromHist = priorInvestedOf(p);
    if (fromHist > 0) return st + bt + fromHist;
    const approxPriorShare = Math.max(0, potBeforeBet - bt) / Math.max(2, liveOpps.length + 1);
    return st + bt + approxPriorShare;
  };

  const heroHandStartStack = handStartStackOf(player);
  const heroStreetStartStack = stack + heroBet;
  let maxLiveOppHandStartStack = 0;
  let maxLiveOppCurrentTotal = 0;
  let maxOppBehind = 0;
  for (const p of liveOpps) {
    const hs = handStartStackOf(p);
    if (hs > maxLiveOppHandStartStack) maxLiveOppHandStartStack = hs;
    const cur = (fin(p.stack) ? Math.max(0, p.stack) : 0) + (fin(p.bet) ? Math.max(0, p.bet) : 0);
    if (cur > maxLiveOppCurrentTotal) maxLiveOppCurrentTotal = cur;
    if (!p.is_all_in && fin(p.stack) && p.stack > maxOppBehind) maxOppBehind = p.stack;
  }

  const effStackBb = Math.min(heroHandStartStack, maxLiveOppHandStartStack) / bb;
  const inPosition = liveOpps.every((o) => actsAfterOnLaterStreets(gs, player.seat, o.seat));
  const oppReraisedPreflop = preflopRaises >= 2 && lastPreflopRaiserIsOpp;
  const priorStreetsWithWagers = (flopHadWager ? 1 : 0) + (turnHadWager ? 1 : 0);

  return {
    street,
    isOmaha,
    hole: player.cards,
    board,
    deadCards: player.knownDeadCards ?? [],
    liveOpps,
    inPosition,
    bb,
    chipUnit,
    heroBet,
    stack,
    heroStreetStartStack,
    heroHandStartStack,
    maxLiveOppHandStartStack,
    maxLiveOppCurrentTotal,
    maxOppBehind,
    effStackBb,
    currentBet: effectiveCurrentLevel,
    rawToCall,
    toCall,
    pot,
    potBeforeBet,
    potFrac,
    potOdds,
    facingBet,
    preflopRaises,
    oppReraisedPreflop,
    streetWagers,
    heroWasRaisedOnStreet,
    priorStreetsWithWagers,
    oppRaisedPriorPostflopStreet,
    raiseToBetRatio,
    incCallBb: toCall / bb,
    aggressorUserId,
    atMs: holdemDecisionTimestampOf(hist, opts.decisionTimeMs),
  };
}

function boardTextureDanger(board: readonly Card[]): {
  readonly maxBoardSuit: number;
  readonly flushSuit: string | null;
  readonly threeStraightOrFourStraight: boolean;
  readonly fourStraight: boolean;
  readonly pairedBoard: boolean;
} {
  const suitCounts = new Map<string, number>();
  const rankCounts = new Map<number, number>();
  const distinctRanks = new Set<number>();
  for (const c of board) {
    suitCounts.set(c.suit, (suitCounts.get(c.suit) ?? 0) + 1);
    const rv = RANK_VAL[c.rank] ?? 0;
    if (rv > 0) {
      rankCounts.set(rv, (rankCounts.get(rv) ?? 0) + 1);
      distinctRanks.add(rv);
      if (rv === 14) distinctRanks.add(1);
    }
  }
  let maxBoardSuit = 0;
  let flushSuit: string | null = null;
  for (const [s, cnt] of suitCounts) {
    if (cnt > maxBoardSuit) {
      maxBoardSuit = cnt;
      flushSuit = s;
    }
  }
  let pairedBoard = false;
  for (const cnt of rankCounts.values()) {
    if (cnt >= 2) {
      pairedBoard = true;
      break;
    }
  }
  let maxSpan5 = 0;
  for (let low = 1; low <= 10; low++) {
    let cnt = 0;
    for (let r = low; r < low + 5; r++) if (distinctRanks.has(r)) cnt++;
    if (cnt > maxSpan5) maxSpan5 = cnt;
  }
  return {
    maxBoardSuit,
    flushSuit: maxBoardSuit >= 3 ? flushSuit : null,
    threeStraightOrFourStraight: maxSpan5 >= 3,
    fourStraight: maxSpan5 >= 4,
    pairedBoard,
  };
}

function hasRiverKeyBlockerHoldem(hole: readonly [Card, Card], board: readonly Card[]): boolean {
  const tex = boardTextureDanger(board);
  if (tex.flushSuit !== null) {
    // Holding the Ace or King (or highest unseen card) of the 3-flush/4-flush suit blocks Villain's flushes
    for (const c of hole) {
      if (c.suit === tex.flushSuit && (c.rank === 'A' || c.rank === 'K')) return true;
    }
    return false;
  }
  if (tex.fourStraight) {
    const boardRanks = new Set(board.map((c) => RANK_VAL[c.rank] ?? 0));
    if (boardRanks.has(14)) boardRanks.add(1);
    for (let low = 1; low <= 10; low++) {
      let missing = 0;
      let missingRank = 0;
      for (let r = low; r < low + 5; r++) {
        if (!boardRanks.has(r)) {
          missing++;
          missingRank = r === 1 ? 14 : r;
        }
      }
      if (missing === 1 && hole.some((c) => (RANK_VAL[c.rank] ?? 0) === missingRank)) {
        return true;
      }
    }
    return false;
  }
  // Dry/paired river: Ace or King top-range blocker
  return hole.some((c) => c.rank === 'A' || c.rank === 'K');
}

export function isVerifiedTournamentPostflopManiac(
  opponentId: string | null,
  isOmaha: boolean,
  atMs: number,
  mindOn: boolean
): boolean {
  if (!mindOn || !opponentId) return false;
  if (isOmaha) {
    const xrPrior = OPPONENT_KNOWLEDGE_PEOPLE_PRIORS['omaha.tournament.checkRaiseRate'] ?? 0.08;
    const bbPrior = OPPONENT_KNOWLEDGE_PEOPLE_PRIORS['omaha.tournament.bigBetShare'] ?? 0.42;
    const xrRead = decisionOpponentKnowledge(opponentId, 'omaha.tournament.checkRaiseRate', {
      prior: xrPrior,
      atMs,
    });
    const bbRead = decisionOpponentKnowledge(opponentId, 'omaha.tournament.bigBetShare', {
      prior: bbPrior,
      atMs,
    });
    if (
      xrRead &&
      xrRead.tier !== 'prior' &&
      xrRead.p >= xrPrior * TOURNEY_HYPER_AGGRO_XR_PRIOR_MULT
    ) {
      return true;
    }
    return Boolean(
      bbRead && bbRead.tier !== 'prior' && bbRead.n >= 8 && bbRead.p >= bbPrior * 1.55
    );
  }

  const xrPrior = OPPONENT_KNOWLEDGE_PEOPLE_PRIORS['holdem.tournament.checkRaiseRate'] ?? 0.08;
  const bbPrior = OPPONENT_KNOWLEDGE_PEOPLE_PRIORS['holdem.tournament.bigBetShare'] ?? 0.42;
  const betPrior =
    peopleAverageOf('nlh', 'tournament', 'full', 'betCheckedTo') ??
    TOURNEY_DEFAULT_BET_CHECKED_TO_PRIOR;
  const xrRead = decisionOpponentKnowledge(opponentId, 'holdem.tournament.checkRaiseRate', {
    prior: xrPrior,
    atMs,
  });
  const bbRead = decisionOpponentKnowledge(opponentId, 'holdem.tournament.bigBetShare', {
    prior: bbPrior,
    atMs,
  });
  const betRead = decisionOpponentKnowledge(opponentId, 'holdem.tournament.betWhenCheckedTo', {
    prior: betPrior,
    atMs,
  });
  if (
    xrRead &&
    xrRead.tier !== 'prior' &&
    xrRead.p >= xrPrior * TOURNEY_HYPER_AGGRO_XR_PRIOR_MULT
  ) {
    return true;
  }
  if (
    betRead &&
    betRead.tier !== 'prior' &&
    betRead.n >= 8 &&
    betRead.p >= Math.max(0.62, betPrior * 1.65) &&
    (!bbRead || bbRead.p >= bbPrior * 1.15)
  ) {
    return true;
  }
  return false;
}

function isVerifiedTournamentHighFreqCbettor(
  opponentId: string | null,
  atMs: number,
  mindOn: boolean
): boolean {
  if (!mindOn || !opponentId) return false;
  const prior =
    peopleAverageOf('nlh', 'tournament', 'hu', 'betCheckedTo') ??
    TOURNEY_DEFAULT_BET_CHECKED_TO_PRIOR;
  const read = decisionOpponentKnowledge(opponentId, 'holdem.tournament.betWhenCheckedTo', {
    prior,
    atMs,
  });
  return Boolean(
    read && read.tier !== 'prior' && read.p >= prior * TOURNEY_HIGH_FREQ_CBET_PRIOR_MULT
  );
}

function hasVerifiedTournamentStickyOpponent(
  liveOpps: readonly SeatPlayer[],
  isOmaha: boolean,
  betToPot: number,
  atMs: number,
  mindOn: boolean
): boolean {
  if (!mindOn) return false;
  if (isOmaha) {
    const bigPrior = OPPONENT_KNOWLEDGE_PEOPLE_PRIORS['omaha.tournament.foldToBigBet'] ?? 0.45;
    for (const opp of liveOpps) {
      if (opp.is_all_in || !opp.user_id) continue;
      const r = decisionOpponentKnowledge(opp.user_id, 'omaha.tournament.foldToBigBet', {
        prior: bigPrior,
        atMs,
      });
      if (r && r.tier !== 'prior' && r.p <= TOURNEY_STATION_MAX_FOLD_TO_BIG_BET) return true;
    }
    return false;
  }
  const foldPrior =
    peopleAverageOf('nlh', 'tournament', 'full', 'foldToBet') ?? TOURNEY_DEFAULT_FOLD_TO_BET_PRIOR;
  const bigFoldPrior = OPPONENT_KNOWLEDGE_PEOPLE_PRIORS['holdem.tournament.foldToBigBet'] ?? 0.48;
  const vpipPrior = peopleAverageOf('nlh', 'tournament', 'full', 'vpip') ?? 0.27;
  const pfrPrior = peopleAverageOf('nlh', 'tournament', 'full', 'pfr') ?? 0.14;
  for (const opp of liveOpps) {
    if (opp.is_all_in || !opp.user_id) continue;
    const foldRead = decisionOpponentKnowledge(opp.user_id, 'holdem.tournament.foldToBet', {
      prior: foldPrior,
      atMs,
    });
    if (foldRead && foldRead.tier !== 'prior' && foldRead.p <= TOURNEY_STATION_MAX_FOLD_TO_BET) {
      return true;
    }
    if (betToPot >= 0.6) {
      const bigRead = decisionOpponentKnowledge(opp.user_id, 'holdem.tournament.foldToBigBet', {
        prior: bigFoldPrior,
        atMs,
      });
      if (bigRead && bigRead.tier !== 'prior' && bigRead.p <= TOURNEY_STATION_MAX_FOLD_TO_BIG_BET) {
        return true;
      }
    }
    const vpipRead = decisionOpponentKnowledge(opp.user_id, 'holdem.tournament.vpip', {
      prior: vpipPrior,
      atMs,
    });
    if (vpipRead && vpipRead.tier !== 'prior' && vpipRead.p >= 0.46) {
      const pfrRead = decisionOpponentKnowledge(opp.user_id, 'holdem.tournament.preflopRaise', {
        prior: pfrPrior,
        atMs,
      });
      const oppPfr = pfrRead ? pfrRead.p : pfrPrior;
      if (vpipRead.p - oppPfr >= 0.24) return true;
    }
  }
  return false;
}

function isVerifiedTournamentHighFolder(
  opponentId: string | null | undefined,
  atMs: number,
  mindOn: boolean
): boolean {
  if (!mindOn || !opponentId) return false;
  const foldPrior =
    peopleAverageOf('nlh', 'tournament', 'full', 'foldToBet') ?? TOURNEY_DEFAULT_FOLD_TO_BET_PRIOR;
  const read = decisionOpponentKnowledge(opponentId, 'holdem.tournament.foldToBet', {
    prior: foldPrior,
    atMs,
  });
  return Boolean(read && read.tier !== 'prior' && read.p >= TOURNEY_HIGH_FOLDER_MIN_FOLD_TO_BET);
}

function isLargeTournamentPostflopRaiseWar(spot: ParsedTournamentPostflopSpot): boolean {
  if (!spot.facingBet) return false;
  const isPostflopRaise = spot.heroWasRaisedOnStreet || spot.streetWagers >= 2;
  if (!isPostflopRaise) return false;
  return (
    (spot.incCallBb >= TOURNEY_RAISE_WAR_MIN_CALL_BB && spot.potOdds > TOKEN_CALL_PRICE) ||
    (spot.raiseToBetRatio >= TOURNEY_RAISE_WAR_MIN_RATIO &&
      spot.potOdds >= TOURNEY_RAISE_WAR_MIN_POT_ODDS)
  );
}

function isWeakKickerOneCardRiverTripsFacingJam(
  spot: ParsedTournamentPostflopSpot,
  cls: HoldemHandClassification
): boolean {
  if (
    spot.street !== 'river' ||
    !spot.facingBet ||
    spot.effStackBb < TOURNEY_WEAK_TRIPS_MIN_EFF_BB ||
    cls.cat !== 4 ||
    !cls.pairedBoard ||
    cls.maxBoardRankCount >= 3
  ) {
    return false;
  }
  const h0 = RANK_VAL[spot.hole[0]!.rank] ?? 0;
  const h1 = RANK_VAL[spot.hole[1]!.rank] ?? 0;
  if (h0 === h1) return false; // Pocket pair matching unpaired rank would be Full House (cat 7) anyway
  if (cls.kicker > TOURNEY_WEAK_TRIPS_MAX_KICKER_RANK) return false;
  const facingHugeJamOrOverbet =
    spot.incCallBb >= TOURNEY_WEAK_TRIPS_JAM_MIN_CALL_BB ||
    (spot.potFrac >= TOURNEY_WEAK_TRIPS_OVERBET_MIN_POT_FRAC &&
      spot.incCallBb >= TOURNEY_WEAK_TRIPS_OVERBET_MIN_CALL_BB) ||
    (spot.toCall >= spot.heroStreetStartStack * 0.45 && spot.incCallBb >= 25);
  return facingHugeJamOrOverbet && spot.potOdds > TOKEN_CALL_PRICE;
}

function buildCallDecision(
  base: HorseDecision,
  spot: ParsedTournamentPostflopSpot,
  legalize: (d: HorseDecision) => HorseDecision
): HorseDecision {
  const proposed: HorseDecision =
    spot.rawToCall >= spot.stack - 0.005
      ? { ...base, action: 'all_in', amount: undefined }
      : { ...base, action: 'call', amount: snapChipAmount(spot.toCall, spot.chipUnit) };
  if (proposed.action === 'all_in') delete proposed.amount;
  const legal = legalize(proposed);
  return legal.action === 'call' || legal.action === 'all_in' ? legal : base;
}

function buildCheckDecision(
  base: HorseDecision,
  gs: HorseGameStateV2,
  legalize: (d: HorseDecision) => HorseDecision
): HorseDecision {
  if (Array.isArray(gs.legalActions) && !gs.legalActions.includes('check')) return base;
  const proposed: HorseDecision = { ...base, action: 'check' };
  delete proposed.amount;
  const legal = legalize(proposed);
  return legal.action === 'check' ? legal : base;
}

function buildFoldDecision(base: HorseDecision): HorseDecision {
  const next: HorseDecision = { ...base, action: 'fold' };
  delete next.amount;
  return next;
}

function proposedStreetTotalOf(
  decision: HorseDecision,
  spot: ParsedTournamentPostflopSpot
): number {
  if (decision.action === 'all_in') return spot.heroBet + spot.stack;
  if (decision.action === 'bet') {
    const amt = fin(decision.amount) ? Math.max(0, decision.amount) : 0;
    return spot.heroBet + Math.min(spot.stack, amt);
  }
  if (decision.action === 'raise') {
    const amt = fin(decision.amount) ? Math.max(spot.currentBet, decision.amount) : spot.currentBet;
    return Math.min(spot.heroBet + spot.stack, amt);
  }
  return spot.heroBet;
}

function evaluateHoldemCallEquityAgainstLine(
  spot: ParsedTournamentPostflopSpot,
  cls: HoldemHandClassification,
  tex: ReturnType<typeof boardTextureDanger>
): number {
  const hole2 = [spot.hole[0]!, spot.hole[1]!] as const;
  let eq =
    spot.potFrac >= 1.05 || spot.heroWasRaisedOnStreet || spot.streetWagers >= 2
      ? computePolarizedHoldemWagerEquity(
          hole2,
          spot.board,
          spot.deadCards,
          spot.liveOpps.length,
          spot.potFrac >= 1.05
            ? 'overbet'
            : spot.heroWasRaisedOnStreet || spot.streetWagers >= 2
              ? 'tight_xr'
              : 'river_big_bet'
        )
      : spot.street === 'river' && spot.potFrac >= 0.65
        ? computePolarizedHoldemWagerEquity(
            hole2,
            spot.board,
            spot.deadCards,
            spot.liveOpps.length,
            spot.priorStreetsWithWagers >= 2 ? 'river_three_barrel' : 'river_big_bet'
          )
        : computeDeterministicHoldemRangeEquity(
            hole2,
            spot.board,
            spot.deadCards,
            spot.liveOpps.length,
            spot.street === 'flop' ? 0.46 : 0.5,
            spot.street === 'turn'
          );

  // On monotone / 3-flush boards facing large bets/overbets when Hero holds <= 1-pair and NO card of
  // the flush suit (e.g. Hand 5cfc5c43: KQo no diamond facing turn overbet jam on Qd-Jd-2d-6s),
  // a villain shoving into uncapped bubble pressure holds made flushes, sets, two-pair and nut draws.
  if (
    tex.maxBoardSuit >= 3 &&
    tex.flushSuit !== null &&
    cls.cat < 6 &&
    !hole2.some((c) => c.suit === tex.flushSuit) &&
    spot.potFrac >= 0.65
  ) {
    eq = Math.max(0, eq - (tex.maxBoardSuit >= 4 ? 0.22 : 0.14));
  }
  return eq;
}

function icmCallMinStackRiskOf(effBF: number): number {
  return effBF >= 1.65 ? 0.12 : TOURNEY_POSTFLOP_ICM_CALL_MIN_STACK_RISK;
}

function computePostflopCoveredBountyOverlayChips(
  spot: ParsedTournamentPostflopSpot,
  gs: HorseGameStateV2
): number {
  const t = gs.tournament;
  if (!t || t.satellite === true || !spot.facingBet) return 0;
  const heroTotal = spot.heroStreetStartStack;
  let overlay = 0;
  for (const opp of spot.liveOpps) {
    const oppStack = fin(opp.stack) ? Math.max(0, opp.stack) : 0;
    const oppBet = fin(opp.bet) ? Math.max(0, opp.bet) : 0;
    const oppTotal = oppStack + oppBet;
    if (!(oppTotal > 0) || heroTotal < oppTotal - 1e-9) continue;
    const oppAllInOrCommitted = opp.is_all_in === true || oppStack <= spot.pot * 0.05;
    if (!oppAllInOrCommitted) continue;
    overlay += holdemTourneyBountyChipOverlay({
      tournament: t,
      targetUserId: opp.user_id,
      heroTotalChips: heroTotal,
      targetTotalChips: oppTotal,
      bigBlind: spot.bb,
      maxLiveOpponentChips: spot.maxLiveOppCurrentTotal,
    });
  }
  return overlay;
}

function effectivePostflopCallPotOddsOf(
  spot: ParsedTournamentPostflopSpot,
  gs: HorseGameStateV2
): number {
  const bountyOverlay = computePostflopCoveredBountyOverlayChips(spot, gs);
  if (!(bountyOverlay > 0)) return spot.potOdds;
  return clamp(spot.toCall / Math.max(spot.pot + spot.toCall + bountyOverlay, 1e-9), 0, 1);
}

function isNearBubbleSatelliteSpot(gs: HorseGameStateV2): boolean {
  const t = gs.tournament;
  if (!t || t.satellite !== true) return false;
  if (t.nearBubble === true || t.handForHand === true) return true;
  const left = fin(t.playersLeft) ? Math.floor(t.playersLeft) : 0;
  const paid = fin(t.spotsPaid) && t.spotsPaid > 0 ? Math.floor(t.spotsPaid) : 0;
  return paid >= 1 && left > paid && left <= Math.ceil(paid * 2.5);
}

function snapTurnValueBetLeavingTinyRiverSpr(
  betDecision: HorseDecision,
  spot: ParsedTournamentPostflopSpot,
  cls: HoldemHandClassification,
  effBF: number,
  gs: HorseGameStateV2,
  legalize: (d: HorseDecision) => HorseDecision
): HorseDecision {
  if (
    spot.street !== 'turn' ||
    betDecision.action !== 'bet' ||
    !fin(betDecision.amount) ||
    !(betDecision.amount > 0) ||
    betDecision.amount >= spot.stack - 0.005 ||
    cls.hasFourCardBoardBeatHazard ||
    effBF >= 1.25 ||
    !(cls.isGenuineTwoPairPlus || cls.isOverpair || (cls.isTopPair && cls.kicker >= 12))
  ) {
    return betDecision;
  }
  const effStackNow = spot.maxOppBehind > 0 ? Math.min(spot.stack, spot.maxOppBehind) : spot.stack;
  if (!(effStackNow > 0.005)) return betDecision;
  const remAfterBet = effStackNow - betDecision.amount;
  const riverPotIfCalled = spot.pot + 2 * betDecision.amount;
  const postBetSpr = riverPotIfCalled > 0 ? remAfterBet / riverPotIfCalled : 99;
  if (!(remAfterBet > 0.005 && postBetSpr < 0.32)) {
    return betDecision;
  }
  const turnSpr = effStackNow / Math.max(spot.pot, 1e-9);
  const canAllIn = !Array.isArray(gs.legalActions) || gs.legalActions.includes('all_in');
  const canBet = !Array.isArray(gs.legalActions) || gs.legalActions.includes('bet');
  if (turnSpr <= 1.25) {
    if (effStackNow >= spot.stack - 0.005 && canAllIn) {
      const jam: HorseDecision = { ...betDecision, action: 'all_in' };
      delete jam.amount;
      const legalJam = legalize(jam);
      if (legalJam.action === 'all_in' || legalJam.action === 'bet') return legalJam;
    } else if (canBet) {
      const coverAmt = snapChipAmount(effStackNow, spot.chipUnit);
      const legalCover = legalize({ ...betDecision, action: 'bet', amount: coverAmt });
      if (legalCover.action === 'bet' || legalCover.action === 'all_in') return legalCover;
    }
    return betDecision;
  }
  if (!canBet) return betDecision;
  const fGeo = (Math.sqrt(1 + 2 * turnSpr) - 1) / 2;
  const minBet = Math.max(
    fin(gs.minRaiseTo) ? gs.minRaiseTo : 0,
    fin(gs.minRaise) ? gs.minRaise : 0,
    spot.bb
  );
  const maxBet = fin(gs.maxRaiseTo) ? Math.min(spot.stack, gs.maxRaiseTo) : spot.stack;
  const geoAmt = snapChipAmount(
    clamp(spot.pot * fGeo, minBet, Math.max(minBet, maxBet)),
    spot.chipUnit
  );
  const legalGeo = legalize({ ...betDecision, action: 'bet', amount: geoAmt });
  return legalGeo.action === 'bet' || legalGeo.action === 'all_in' ? legalGeo : betDecision;
}

/**
 * Guard consulted inside `maniacCallDown` so tournament postflop `maniac_call_down` never buys back
 * bare `cat === 1` hands, double-paired board-chop non-Ace folds, nonlinear ICM bubble/ladder folds,
 * `>= 30bb` 1-pair raise-wars, or weak-kicker trips river jam folds.
 */
export function shouldWithholdTournamentManiacCallDown(
  player: SeatPlayer,
  gs: HorseGameStateV2,
  vi: VariantInfo,
  opts: HorseDecideOpts,
  phase7Equity?: number | null
): boolean {
  if (opts.omahaOpponentLifetimeHud !== true) return false;
  try {
    const spot = parseTournamentPostflopSpot(player, gs, vi, opts);
    if (!spot || !spot.facingBet) return false;
    // Never block a genuine <= 0.15 token-price call
    if (spot.potOdds <= TOKEN_CALL_PRICE) return false;

    const mindOn = opts.mind !== false;
    const tex = boardTextureDanger(spot.board);
    const icm = computeTournamentPostflopEffectiveBubbleFactor({
      gs,
      heroUserId: player.user_id,
      heroCurrentTotalChips: spot.heroStreetStartStack,
      opponentCurrentTotalChips: spot.maxLiveOppCurrentTotal,
      riskChips: spot.toCall,
    });
    const minStackRisk = icmCallMinStackRiskOf(icm.effBF);
    const effCallPotOdds = effectivePostflopCallPotOddsOf(spot, gs);

    if (!spot.isOmaha) {
      const hole2 = [spot.hole[0]!, spot.hole[1]!] as const;
      const cls = classifyHoldemPostflopHand(hole2, spot.board, spot.deadCards, vi);
      if (
        (spot.street === 'turn' || spot.street === 'river') &&
        cls.isDoublePairedBoardOnlyQueenOrWorse
      ) {
        return true;
      }
      if (
        cls.cat === 1 &&
        cls.cleanDrawOuts < TOURNEY_BARE_HIGH_CARD_MIN_CLEAN_OUTS &&
        spot.potFrac >= TOURNEY_BARE_HIGH_CARD_MIN_POT_FRAC &&
        spot.potOdds >= TOURNEY_BARE_HIGH_CARD_MIN_POT_ODDS
      ) {
        return true;
      }
      if (
        spot.effStackBb >= TOURNEY_ONEPAIR_WAR_MIN_EFF_BB &&
        isLargeTournamentPostflopRaiseWar(spot) &&
        cls.isBareOnePairOrBoardPairedOnePair &&
        cls.cleanDrawOuts < TOURNEY_RAISE_WAR_REDRAW_OUTS_MIN &&
        !isVerifiedTournamentPostflopManiac(spot.aggressorUserId, false, spot.atMs, mindOn)
      ) {
        return true;
      }
      if (
        isWeakKickerOneCardRiverTripsFacingJam(spot, cls) &&
        !isVerifiedTournamentPostflopManiac(spot.aggressorUserId, false, spot.atMs, mindOn)
      ) {
        return true;
      }
      if (
        icm.effBF >= TOURNEY_POSTFLOP_ICM_MIN_EFF_BF &&
        spot.toCall >= spot.heroStreetStartStack * minStackRisk
      ) {
        const eqReqIcm = computeNonlinearIcmRequiredEquity(effCallPotOdds, icm.effBF);
        const heroEq = evaluateHoldemCallEquityAgainstLine(spot, cls, tex);
        if (heroEq < eqReqIcm) return true;
      }
      return false;
    }

    // High-only Omaha tournament nonlinear postflop ICM bubble/ladder protection:
    if (
      icm.effBF >= TOURNEY_POSTFLOP_ICM_MIN_EFF_BF &&
      spot.toCall >= spot.heroStreetStartStack * minStackRisk &&
      fin(phase7Equity)
    ) {
      const eqReqIcm = computeNonlinearIcmRequiredEquity(effCallPotOdds, icm.effBF);
      if (phase7Equity < eqReqIcm) return true;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Applies Wave-8 W8C tournament postflop discipline & nonlinear postflop ICM stack preservation
 * inside the reference pipeline before `maniac_call_down`.
 */
export function applyTournamentPostflopDiscipline(
  decision: HorseDecision,
  player: SeatPlayer,
  gs: HorseGameStateV2,
  vi: VariantInfo,
  opts: HorseDecideOpts,
  legalize: (d: HorseDecision) => HorseDecision,
  phase7Equity?: number | null
): HorseDecision {
  if (opts.omahaOpponentLifetimeHud !== true) return decision;
  try {
    const spot = parseTournamentPostflopSpot(player, gs, vi, opts);
    if (!spot) return decision;

    const mindOn = opts.mind !== false;
    const tex = boardTextureDanger(spot.board);

    const proposedStreetTotal = proposedStreetTotalOf(decision, spot);
    const priorHandInvested = Math.max(0, spot.heroHandStartStack - spot.heroStreetStartStack);
    const proposedHandTotal = priorHandInvested + proposedStreetTotal;
    const riskForIcm = spot.facingBet
      ? Math.max(spot.toCall, proposedStreetTotal - spot.heroBet)
      : Math.max(spot.bb, proposedStreetTotal - spot.heroBet);

    const icm = computeTournamentPostflopEffectiveBubbleFactor({
      gs,
      heroUserId: player.user_id,
      heroCurrentTotalChips: spot.heroStreetStartStack,
      opponentCurrentTotalChips: spot.maxLiveOppCurrentTotal,
      riskChips: riskForIcm,
      winChips: spot.facingBet ? spot.pot : undefined,
    });
    const hasComparableOrCoveringOpponent =
      spot.maxLiveOppHandStartStack >=
        spot.heroHandStartStack * TOURNEY_POSTFLOP_COMPARABLE_STACK_RATIO ||
      spot.maxLiveOppCurrentTotal >=
        spot.heroStreetStartStack * TOURNEY_POSTFLOP_COMPARABLE_STACK_RATIO;
    const maxIcmOffenseShare = Math.min(
      TOURNEY_POSTFLOP_ICM_OFFENSE_HARD_CAP,
      TOURNEY_POSTFLOP_ICM_OFFENSE_BF_NUMERATOR / Math.max(1, icm.effBF)
    );

    // =========================================================================
    // OMAHA TOURNAMENTS (PLO4 / PLO5 / PLO6 High-Only):
    //   (2A) Bubble / Pay-Ladder Stack Preservation (e.g. Hand 6a0a7c3c PLO6 bare set on 3-flush+4-straight)
    //   (2D-1..4) River pure-air shove veto, multiway turn/river air-barrel restraint,
    //             45%-88% stack SPR commit-then-fold veto, & weak-draw bluff-raise veto
    //   (Flop/River) Bare-1-Pair flop peel discipline & River light bluff-catcher call-off cap
    // =========================================================================
    if (spot.isOmaha) {
      const holeCount = spot.hole.length;
      const omahaScore = scoreOmahaHiPartial([...spot.hole], [...spot.board]);
      const omahaCat = Math.floor(omahaScore / 0x100000);
      const omahaNuts = omahaNutStatus([...spot.hole], [...spot.board]);
      const omahaCleanOuts =
        spot.board.length < 5
          ? countPhysicalPostflopDrawOuts(spot.hole, spot.board, spot.deadCards, vi)
          : 0;
      const hasOmahaNutFlushDraw = (() => {
        if (spot.board.length >= 5) return false;
        const boardSuits = new Map<string, Set<number>>();
        for (const bc of spot.board) {
          const set = boardSuits.get(bc.suit) ?? new Set<number>();
          set.add(RANK_VAL[bc.rank] ?? 0);
          boardSuits.set(bc.suit, set);
        }
        for (const [suit, bRanks] of boardSuits) {
          if (bRanks.size < 2 || bRanks.size >= 4) continue;
          const heroSuitRanks = spot.hole
            .filter((hc) => hc.suit === suit)
            .map((hc) => RANK_VAL[hc.rank] ?? 0);
          if (heroSuitRanks.length < 2) continue;
          let topUnseen = 14;
          while (topUnseen >= 2 && bRanks.has(topUnseen)) topUnseen--;
          if (heroSuitRanks.includes(topUnseen)) return true;
        }
        return false;
      })();
      const isOmahaNuttedOrStrongRedraw =
        omahaCat >= 7 ||
        (omahaCat === 6 && omahaNuts.higherFlushRanks === 0 && !tex.pairedBoard) ||
        (omahaCat === 5 &&
          omahaNuts.straightIsNut &&
          !tex.pairedBoard &&
          (tex.maxBoardSuit < 3 || hasOmahaNutFlushDraw)) ||
        (omahaCat === 4 && !tex.pairedBoard && tex.maxBoardSuit < 3 && !tex.fourStraight) ||
        (spot.board.length < 5 &&
          hasOmahaNutFlushDraw &&
          (omahaCat >= 3 || omahaCleanOuts >= 12)) ||
        (fin(phase7Equity) && phase7Equity >= 0.56);
      const isOmahaVulnerableOnePairToSet =
        omahaCat <= 2 ||
        (omahaCat <= 4 &&
          (tex.maxBoardSuit >= 3 || tex.fourStraight || tex.pairedBoard) &&
          !(omahaNuts.category === 6 && omahaNuts.higherFlushRanks === 0) &&
          omahaCleanOuts < 9);

      if (!spot.facingBet) {
        if (decision.action !== 'bet' && decision.action !== 'all_in') return decision;
        const proposedWager = Math.max(0, proposedStreetTotal - spot.heroBet);
        const streetCommitRatio = proposedStreetTotal / Math.max(spot.heroStreetStartStack, 1e-9);
        const handCommitRatio = proposedHandTotal / Math.max(spot.heroHandStartStack, 1e-9);
        const behindAfterWager = Math.max(0, spot.heroStreetStartStack - proposedStreetTotal);
        const potAfterWager = spot.pot + proposedWager;

        // (2D-1) Omaha river pure-air shove / large bluff spew (`e < 0.08` or cat <= 1 >= 42% stack)
        if (
          spot.street === 'river' &&
          ((fin(phase7Equity) && phase7Equity < TOURNEY_RIVER_PURE_AIR_MAX_EQ) || omahaCat <= 1) &&
          (proposedWager >= spot.stack * TOURNEY_PURE_AIR_COMMIT_STACK_SHARE ||
            decision.action === 'all_in')
        ) {
          return buildCheckDecision(decision, gs, legalize);
        }

        // (2D-2) Multiway turn/river pure-air & busted-draw barrel restraint (`liveOpps >= 2`)
        if (
          spot.liveOpps.length >= 2 &&
          (spot.street === 'turn' || spot.street === 'river') &&
          omahaCat <= 1 &&
          (spot.street === 'river' || (!hasOmahaNutFlushDraw && omahaCleanOuts < 8))
        ) {
          return buildCheckDecision(decision, gs, legalize);
        }

        // (2D-3) 45%-88% stack SPR commit-then-fold veto (Spot #2 & Spot #4 upstream prevention)
        const inBetCommitBand =
          (streetCommitRatio >= TOURNEY_SPR_COMMIT_FOLD_MIN_SHARE &&
            streetCommitRatio <= TOURNEY_SPR_COMMIT_FOLD_MAX_SHARE) ||
          (handCommitRatio >= TOURNEY_SPR_COMMIT_FOLD_MIN_SHARE &&
            handCommitRatio <= TOURNEY_SPR_COMMIT_FOLD_MAX_SHARE);
        if (
          decision.action === 'bet' &&
          inBetCommitBand &&
          behindAfterWager > 0.005 &&
          behindAfterWager <= 1.1 * potAfterWager &&
          spot.maxOppBehind > proposedWager + spot.bb * 0.5 &&
          !isOmahaNuttedOrStrongRedraw &&
          (!fin(phase7Equity) ||
            phase7Equity < computeNonlinearIcmRequiredEquity(0.36, icm.effBF) + 0.14)
        ) {
          return buildCheckDecision(decision, gs, legalize);
        }

        // (2A) Omaha Bubble / Pay-Ladder Offensive Commitment Ceiling (Hand 6a0a7c3c)
        if (
          icm.effBF >= TOURNEY_POSTFLOP_ICM_MIN_EFF_BF &&
          hasComparableOrCoveringOpponent &&
          isOmahaVulnerableOnePairToSet &&
          omahaCleanOuts < 9 &&
          proposedHandTotal > maxIcmOffenseShare * spot.heroHandStartStack
        ) {
          return buildCheckDecision(decision, gs, legalize);
        }
        return decision;
      }

      // Omaha facing a wager:
      let omahaWorking = decision;
      const isWorkingOmahaRaise = (d: HorseDecision) =>
        d.action === 'raise' || (d.action === 'all_in' && spot.stack > spot.rawToCall + 0.005);

      // (2D-4) Weak-draw postflop bluff-raise veto (`omahaCat <= 2`, `< 9` outs, `!nutFlushDraw`)
      if (
        isWorkingOmahaRaise(omahaWorking) &&
        omahaCat <= 2 &&
        !hasOmahaNutFlushDraw &&
        omahaCleanOuts < 9
      ) {
        if (
          omahaCat <= 1 &&
          (spot.street === 'river' || omahaCleanOuts < 6 || spot.potOdds > 0.24)
        ) {
          return buildFoldDecision(omahaWorking);
        }
        omahaWorking = buildCallDecision(decision, spot, legalize);
      }

      // (2D-3) 45%-88% stack SPR commit-then-fold raise veto
      if (omahaWorking.action === 'raise' && !isOmahaNuttedOrStrongRedraw) {
        const raiseStreetRatio = proposedStreetTotal / Math.max(spot.heroStreetStartStack, 1e-9);
        const raiseHandRatio = proposedHandTotal / Math.max(spot.heroHandStartStack, 1e-9);
        const behindAfterRaise = Math.max(0, spot.heroStreetStartStack - proposedStreetTotal);
        const potAfterRaise =
          spot.pot + spot.toCall + Math.max(0, proposedStreetTotal - spot.currentBet);
        const inRaiseCommitBand =
          (raiseStreetRatio >= TOURNEY_SPR_COMMIT_FOLD_MIN_SHARE &&
            raiseStreetRatio <= TOURNEY_SPR_COMMIT_FOLD_MAX_SHARE) ||
          (raiseHandRatio >= TOURNEY_SPR_COMMIT_FOLD_MIN_SHARE &&
            raiseHandRatio <= TOURNEY_SPR_COMMIT_FOLD_MAX_SHARE);
        if (
          inRaiseCommitBand &&
          behindAfterRaise > 0.005 &&
          behindAfterRaise <= 1.1 * potAfterRaise &&
          spot.maxOppBehind > Math.max(0, proposedStreetTotal - spot.currentBet) + spot.bb * 0.5 &&
          (!fin(phase7Equity) ||
            phase7Equity < computeNonlinearIcmRequiredEquity(0.36, icm.effBF) + 0.14)
        ) {
          omahaWorking = buildCallDecision(decision, spot, legalize);
        }
      }

      if (
        isWorkingOmahaRaise(omahaWorking) &&
        icm.effBF >= TOURNEY_POSTFLOP_ICM_MIN_EFF_BF &&
        hasComparableOrCoveringOpponent &&
        isOmahaVulnerableOnePairToSet &&
        omahaCleanOuts < 9 &&
        proposedHandTotal > maxIcmOffenseShare * spot.heroHandStartStack
      ) {
        omahaWorking = buildCallDecision(decision, spot, legalize);
      }

      const omahaIsCall =
        omahaWorking.action === 'call' ||
        (omahaWorking.action === 'all_in' && spot.stack <= spot.rawToCall + 0.005);
      if (omahaIsCall) {
        if (spot.potOdds <= TOKEN_CALL_PRICE) return omahaWorking;

        // Flop Bare-1-Pair Multi-Street Peel Discipline (AUDIT-1 #1 Leak, p = 0.0010 watch class)
        if (
          spot.street === 'flop' &&
          spot.potOdds >= 0.22 - 1e-9 &&
          (spot.potFrac >= 0.4 - 1e-9 || spot.streetWagers >= 2) &&
          !hasOmahaNutFlushDraw
        ) {
          const potAfterCall = spot.pot + spot.toCall;
          const effStackAfterCall = Math.min(
            Math.max(0, spot.stack - spot.toCall),
            spot.maxOppBehind
          );
          const flopSpr =
            Math.min(spot.heroStreetStartStack, spot.maxLiveOppCurrentTotal) /
            Math.max(spot.potBeforeBet, 1e-9);
          if (flopSpr >= 1.6 && effStackAfterCall >= 0.85 * potAfterCall) {
            const minPeelOuts =
              holeCount >= 5 || spot.liveOpps.length >= 2 || !spot.inPosition ? 7 : 6;
            if (omahaCat === 1 && omahaCleanOuts < minPeelOuts) {
              return buildFoldDecision(omahaWorking);
            }
            if (omahaCat === 2 && omahaCleanOuts < minPeelOuts) {
              const maxBoardRank = Math.max(...spot.board.map((bc) => RANK_VAL[bc.rank] ?? 0));
              const aces = spot.hole.filter((hc) => hc.rank === 'A').length;
              const kings = spot.hole.filter((hc) => hc.rank === 'K').length;
              const isAaOrKkOverpair =
                (aces >= 2 && maxBoardRank < 14) || (kings >= 2 && maxBoardRank < 13);
              const boardSuitsSet = new Set(spot.board.map((bc) => bc.suit));
              const hasBackdoorSuit = [...boardSuitsSet].some(
                (s) => spot.hole.filter((hc) => hc.suit === s).length >= 2
              );
              const isDryAaKkWithBackup =
                isAaOrKkOverpair &&
                !tex.pairedBoard &&
                tex.maxBoardSuit <= 1 &&
                !tex.fourStraight &&
                (hasBackdoorSuit || omahaCleanOuts >= 3);
              if (!isDryAaKkWithBackup) {
                return buildFoldDecision(omahaWorking);
              }
            }
          }
        }

        // River Light Bluff-Catcher Call-Off Cap (AUDIT-1 #2 Leak, -1,408 bb)
        if (
          spot.street === 'river' &&
          spot.potOdds >= 0.26 - 1e-9 &&
          (spot.potFrac >= 0.55 - 1e-9 || spot.streetWagers >= 2)
        ) {
          const blocksOmahaRiverNuts = (() => {
            if (tex.pairedBoard) {
              const counts = new Map<number, number>();
              for (const bc of spot.board) {
                const rv = RANK_VAL[bc.rank] ?? 0;
                counts.set(rv, (counts.get(rv) ?? 0) + 1);
              }
              let topPaired = 0;
              for (const [rv, cnt] of counts) if (cnt >= 2 && rv > topPaired) topPaired = rv;
              return (
                topPaired > 0 && spot.hole.some((hc) => (RANK_VAL[hc.rank] ?? 0) === topPaired)
              );
            }
            if (tex.flushSuit !== null) {
              const bRanks = new Set(
                spot.board
                  .filter((bc) => bc.suit === tex.flushSuit)
                  .map((bc) => RANK_VAL[bc.rank] ?? 0)
              );
              let topFlushRank = 14;
              while (topFlushRank >= 2 && bRanks.has(topFlushRank)) topFlushRank--;
              return spot.hole.some(
                (hc) => hc.suit === tex.flushSuit && (RANK_VAL[hc.rank] ?? 0) === topFlushRank
              );
            }
            return false;
          })();
          const isVulnerableRiverBluffCatcher =
            omahaCat <= 2 ||
            (omahaCat === 3 &&
              (tex.pairedBoard || tex.maxBoardSuit >= 3 || tex.fourStraight) &&
              !blocksOmahaRiverNuts);
          if (isVulnerableRiverBluffCatcher) {
            const eqReqRiver = computeNonlinearIcmRequiredEquity(spot.potOdds, icm.effBF) + 0.04;
            if (
              (fin(phase7Equity) ? phase7Equity : 1) < eqReqRiver &&
              !isVerifiedTournamentPostflopManiac(spot.aggressorUserId, true, spot.atMs, mindOn)
            ) {
              return buildFoldDecision(omahaWorking);
            }
          }
        }

        if (
          icm.effBF >= TOURNEY_POSTFLOP_ICM_MIN_EFF_BF &&
          spot.toCall >= spot.heroStreetStartStack * icmCallMinStackRiskOf(icm.effBF) &&
          fin(phase7Equity)
        ) {
          const eqReqIcm = computeNonlinearIcmRequiredEquity(
            effectivePostflopCallPotOddsOf(spot, gs),
            icm.effBF
          );
          if (phase7Equity < eqReqIcm) {
            return buildFoldDecision(omahaWorking);
          }
        }
      }
      return omahaWorking;
    }

    // =========================================================================
    // 2-CARD NLH TOURNAMENTS: Full (2A), (2B), (2C), (2D), (2E)
    // =========================================================================
    const hole2 = [spot.hole[0]!, spot.hole[1]!] as const;
    const cls = classifyHoldemPostflopHand(hole2, spot.board, spot.deadCards, vi);
    const playsBoardOnly = spot.board.length >= 5 && cls.heroScore <= cls.boardScore;
    const isEndangeredSetOnWetBoard =
      cls.cat <= 4 && (tex.maxBoardSuit >= 3 || tex.fourStraight) && cls.strongCleanDrawOuts < 7;
    const isIcmCappedOffensiveMadeHand =
      cls.isBareOnePairOrBoardPairedOnePair || isEndangeredSetOnWetBoard;

    const hasCoveringOpponent =
      spot.maxLiveOppHandStartStack >= spot.heroHandStartStack * 0.95 ||
      spot.maxLiveOppCurrentTotal >= spot.heroStreetStartStack * 0.95;

    // -------------------------------------------------------------------------
    // BRANCH A: NOT FACING A WAGER (`toCall === 0`) — (2A) Ceiling, (2D) Air Restraint, (2E) Turn/River Value
    // -------------------------------------------------------------------------
    if (!spot.facingBet) {
      if (decision.action === 'bet' || decision.action === 'all_in') {
        const proposedWager = Math.max(0, proposedStreetTotal - spot.heroBet);
        const betToPot = proposedWager / Math.max(spot.pot, 1e-9);
        const streetStackShare = proposedWager / Math.max(spot.heroStreetStartStack, 1e-9);

        // Block OOP donk-leads & o.tourney_low_spr_jam into prior-street postflop raisers (#64142774, #64097373)
        // and block >0.80 pot overbet / all-in open leads with unpaired cat === 1 high card!
        if (!spot.inPosition && spot.oppRaisedPriorPostflopStreet && cls.cat < 4) {
          return buildCheckDecision(decision, gs, legalize);
        }
        if ((betToPot > 0.8 || decision.action === 'all_in') && (cls.cat === 1 || playsBoardOnly)) {
          return buildCheckDecision(decision, gs, legalize);
        }

        // Law 9: Convert OOP river <= 0.36 pot blocker bets with 2nd-pair or worse cleanly to check (#64141790)
        if (
          spot.street === 'river' &&
          !spot.inPosition &&
          decision.action === 'bet' &&
          betToPot <= 0.36 + 1e-9 &&
          cls.isBareOnePairOrBoardPairedOnePair &&
          !cls.isOverpair &&
          !cls.isTopPair
        ) {
          return buildCheckDecision(decision, gs, legalize);
        }

        // (ICM-2) Postflop bluff-jam / low-equity semi-bluff-jam cap into a covering stack
        // when effBF >= 1.25 OR a <= 6bb micro-stack is alive!
        if (
          (icm.effBF >= TOURNEY_POSTFLOP_ICM_MIN_EFF_BF || icm.hasMicroStackAlive) &&
          hasCoveringOpponent &&
          (cls.cat <= 1 || playsBoardOnly)
        ) {
          const openBluffEq = fin(phase7Equity)
            ? phase7Equity
            : computeDeterministicHoldemRangeEquity(
                hole2,
                spot.board,
                spot.deadCards,
                spot.liveOpps.length,
                0.45,
                spot.street === 'turn'
              );
          if (
            openBluffEq < 0.38 &&
            (decision.action === 'all_in' ||
              proposedHandTotal > maxIcmOffenseShare * spot.heroHandStartStack ||
              streetStackShare >= TOURNEY_PURE_AIR_COMMIT_STACK_SHARE)
          ) {
            return buildCheckDecision(decision, gs, legalize);
          }
        }

        // (2D-1) River pure-air / zero-equity shove & multi-street barrel spew (4dcb44a9, edacacf5)
        if (spot.street === 'river' && (cls.cat === 1 || playsBoardOnly)) {
          const riverEq = fin(phase7Equity)
            ? phase7Equity
            : computeDeterministicHoldemRangeEquity(
                hole2,
                spot.board,
                spot.deadCards,
                spot.liveOpps.length,
                0.45,
                false
              );
          // Never open-shove or commit >= 42% stack on the river with pure air or e < 0.08 (4dcb44a9)
          if (
            riverEq < TOURNEY_RIVER_PURE_AIR_MAX_EQ ||
            decision.action === 'all_in' ||
            streetStackShare >= TOURNEY_PURE_AIR_COMMIT_STACK_SHARE ||
            spot.liveOpps.length >= 2
          ) {
            return buildCheckDecision(decision, gs, legalize);
          }
          // Multi-street 3-barrel pure air (edacacf5) or >= 40% pot river air stab:
          // require deterministic key card blocker, non-station opponent, and verified high-folder on 3-barrels
          const hasBlocker = hasRiverKeyBlockerHoldem(hole2, spot.board);
          const stickyOpp = hasVerifiedTournamentStickyOpponent(
            spot.liveOpps,
            false,
            betToPot,
            spot.atMs,
            mindOn
          );
          const verifiedFolder = isVerifiedTournamentHighFolder(
            spot.liveOpps[0]?.user_id,
            spot.atMs,
            mindOn
          );
          if (
            stickyOpp ||
            (!hasBlocker && betToPot >= 0.4) ||
            (spot.priorStreetsWithWagers >= 2 && !(hasBlocker && verifiedFolder))
          ) {
            return buildCheckDecision(decision, gs, legalize);
          }
        }

        // (2D-2) Turn pure-air & weak-draw (< 8 outs) barrel spew vs sticky callers & near-bubble Satellites
        // (Hands 09d68591, 301d0e51, dbe6ccd7, 8eea2fe0)
        if (spot.street === 'turn' && cls.cat === 1 && cls.strongCleanDrawOuts < 8) {
          const stickyOpp = hasVerifiedTournamentStickyOpponent(
            spot.liveOpps,
            false,
            betToPot,
            spot.atMs,
            mindOn
          );
          const nearBubbleSat = isNearBubbleSatelliteSpot(gs);
          if (
            stickyOpp ||
            nearBubbleSat ||
            (icm.effBF >= TOURNEY_POSTFLOP_ICM_MIN_EFF_BF && betToPot >= 0.5)
          ) {
            return buildCheckDecision(decision, gs, legalize);
          }
          if (cls.cleanDrawOuts < TOURNEY_TURN_AIR_MIN_OUTS) {
            const hasTopBlocker = hole2.some((c) => c.rank === 'A' || c.rank === 'K');
            if (
              spot.liveOpps.length >= 2 ||
              decision.action === 'all_in' ||
              streetStackShare >= TOURNEY_PURE_AIR_COMMIT_STACK_SHARE ||
              (!hasTopBlocker && betToPot >= 0.45)
            ) {
              return buildCheckDecision(decision, gs, legalize);
            }
          }
        }

        // (2D-3) SPR Commit-to-Fold Prevention (`45%-88%` stack non-all-in bet with air / weak draw)
        if (
          decision.action === 'bet' &&
          streetStackShare >= TOURNEY_SPR_COMMIT_FOLD_MIN_SHARE &&
          streetStackShare <= TOURNEY_SPR_COMMIT_FOLD_MAX_SHARE &&
          spot.maxOppBehind > proposedWager + spot.bb &&
          cls.cat === 1 &&
          cls.strongCleanDrawOuts < 9
        ) {
          return buildCheckDecision(decision, gs, legalize);
        }

        // (2A) Bubble / Pay-Ladder Proactive 1-Pair / Endangered-Set Commitment Ceiling
        if (
          icm.effBF >= TOURNEY_POSTFLOP_ICM_MIN_EFF_BF &&
          hasComparableOrCoveringOpponent &&
          isIcmCappedOffensiveMadeHand &&
          proposedHandTotal > maxIcmOffenseShare * spot.heroHandStartStack
        ) {
          const remainingAllowance = Math.max(
            0,
            maxIcmOffenseShare * spot.heroHandStartStack - priorHandInvested - spot.heroBet
          );
          const minBet = Math.max(
            fin(gs.minRaiseTo) ? gs.minRaiseTo : 0,
            fin(gs.minRaise) ? gs.minRaise : 0,
            spot.bb
          );
          const dangerBoard = tex.maxBoardSuit >= 3 || tex.fourStraight || spot.street === 'river';
          if (
            !dangerBoard &&
            remainingAllowance >= Math.max(minBet, spot.pot * 0.3) &&
            (!Array.isArray(gs.legalActions) || gs.legalActions.includes('bet'))
          ) {
            const cappedAmt = snapChipAmount(
              Math.min(remainingAllowance, spot.pot * 0.4),
              spot.chipUnit
            );
            const capped = legalize({ ...decision, action: 'bet', amount: cappedAmt });
            if (capped.action === 'bet') return capped;
          }
          return buildCheckDecision(decision, gs, legalize);
        }

        // Snap turn value bets (`Two-Pair+ / Overpair / TPTK+`) leaving 0 < postBetSpr < 0.32
        // to clean geometric or all-in sizing (#64023319)
        if (spot.street === 'turn' && decision.action === 'bet') {
          return snapTurnValueBetLeavingTinyRiverSpr(decision, spot, cls, icm.effBF, gs, legalize);
        }

        return decision;
      }

      // (2E-1b) Turn IP Value Extraction (`Two-Pair+` eq >= 0.68, `Overpair/TPTK+` eq >= 0.72 when effBF < 1.35)
      if (
        decision.action === 'check' &&
        spot.street === 'turn' &&
        spot.inPosition &&
        spot.maxOppBehind > 0.005 &&
        icm.effBF < 1.35 &&
        !cls.hasFourCardBoardBeatHazard &&
        (!Array.isArray(gs.legalActions) ||
          gs.legalActions.includes('bet') ||
          gs.legalActions.includes('all_in'))
      ) {
        const isCleanTurnOverpairOrTptk =
          (cls.isOverpair || (cls.isTopPair && cls.kicker >= 12)) &&
          tex.maxBoardSuit < 3 &&
          !tex.fourStraight;
        if (cls.isGenuineTwoPairPlus || isCleanTurnOverpairOrTptk) {
          const detTurnEq = computeDeterministicHoldemRangeEquity(
            hole2,
            spot.board,
            spot.deadCards,
            spot.liveOpps.length,
            0.44,
            true
          );
          const turnEq = fin(phase7Equity) ? Math.max(detTurnEq, phase7Equity) : detTurnEq;
          const reqTurnEq = cls.isGenuineTwoPairPlus ? 0.68 : 0.72;
          if (turnEq >= reqTurnEq) {
            const u = holdemSpotHashUnit(hole2, spot.board, spot.street, spot.pot, 0, 0x8c2d);
            const loFrac = cls.isGenuineTwoPairPlus ? 0.55 : 0.48;
            const hiFrac = cls.isGenuineTwoPairPlus ? 0.72 : 0.6;
            const frac = loFrac + (hiFrac - loFrac) * u;
            const minBet = Math.max(
              fin(gs.minRaiseTo) ? gs.minRaiseTo : 0,
              fin(gs.minRaise) ? gs.minRaise : 0,
              spot.bb
            );
            const maxBet = fin(gs.maxRaiseTo) ? Math.min(spot.stack, gs.maxRaiseTo) : spot.stack;
            if (maxBet >= minBet || spot.stack > 0) {
              const rawAmt = snapChipAmount(
                Math.min(maxBet, Math.max(minBet, spot.pot * frac)),
                spot.chipUnit
              );
              if (rawAmt > 0) {
                const proposed: HorseDecision =
                  rawAmt >= spot.stack - 0.005
                    ? { ...decision, action: 'all_in', amount: undefined }
                    : { ...decision, action: 'bet', amount: rawAmt };
                if (proposed.action === 'all_in') delete proposed.amount;
                const legal = legalize(proposed);
                if (legal.action === 'bet') {
                  return snapTurnValueBetLeavingTinyRiverSpr(
                    legal,
                    spot,
                    cls,
                    icm.effBF,
                    gs,
                    legalize
                  );
                }
                if (legal.action === 'all_in') return legal;
              }
            }
          }
        }
      }

      // (2E-1) River `Two-Pair+` IP & Widened OOP (`Sets/Trips J+`, clean `Two-Pair`, non-flush `Straights`, `Flush+`) Value Extraction
      // (94000232, b04694b1, #63992104)
      if (
        decision.action === 'check' &&
        spot.street === 'river' &&
        spot.maxOppBehind > 0.005 &&
        icm.effBF < TOURNEY_RIVER_VALUE_MAX_EFF_BF &&
        cls.isGenuineTwoPairPlus &&
        !cls.hasFourCardBoardBeatHazard &&
        (!Array.isArray(gs.legalActions) ||
          gs.legalActions.includes('bet') ||
          gs.legalActions.includes('all_in'))
      ) {
        const nsRiver = nlhNutStatus([hole2[0], hole2[1]], [...spot.board], false);
        const riverEq = computeDeterministicHoldemRangeEquity(
          hole2,
          spot.board,
          spot.deadCards,
          spot.liveOpps.length,
          0.42,
          false
        );
        const isPocketSet = hole2[0].rank === hole2[1].rank;
        const qualifiesOopNutOrBoat =
          (cls.cat >= 7 && !nsRiver.underfull && riverEq >= 0.82) ||
          (!spot.oppRaisedPriorPostflopStreet &&
            ((cls.cat >= 6 && riverEq >= 0.8) ||
              (cls.cat === 5 &&
                ((nsRiver.heroStraightTop > 0 &&
                  nsRiver.heroStraightTop >= nsRiver.maxStraightTop &&
                  riverEq >= TOURNEY_RIVER_OOP_NUT_VALUE_MIN_EQ) ||
                  (tex.maxBoardSuit < 3 && riverEq >= 0.78))) ||
              (cls.cat === 4 &&
                (isPocketSet || cls.kicker >= 11) &&
                tex.maxBoardSuit < 4 &&
                riverEq >= 0.76) ||
              (cls.cat === 3 && tex.maxBoardSuit < 3 && !tex.fourStraight && riverEq >= 0.76)));
        const qualifiesIpTwoPairPlus =
          spot.inPosition && riverEq >= TOURNEY_RIVER_IP_TWO_PAIR_MIN_EQ;
        if (qualifiesIpTwoPairPlus || qualifiesOopNutOrBoat) {
          const u = holdemSpotHashUnit(hole2, spot.board, spot.street, spot.pot, 0, 0x8c2e);
          const frac =
            TOURNEY_RIVER_VALUE_BET_MIN_FRAC +
            (TOURNEY_RIVER_VALUE_BET_MAX_FRAC - TOURNEY_RIVER_VALUE_BET_MIN_FRAC) * u;
          const minBet = Math.max(
            fin(gs.minRaiseTo) ? gs.minRaiseTo : 0,
            fin(gs.minRaise) ? gs.minRaise : 0,
            spot.bb
          );
          const maxBet = fin(gs.maxRaiseTo) ? Math.min(spot.stack, gs.maxRaiseTo) : spot.stack;
          if (maxBet >= minBet || spot.stack > 0) {
            const rawAmt = snapChipAmount(
              Math.min(maxBet, Math.max(minBet, spot.pot * frac)),
              spot.chipUnit
            );
            if (rawAmt > 0) {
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

      return decision;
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

    // (2D-4) Pure-Air / Weak-Draw Postflop Bluff-Raise & Commit-Fold Guard (Hand ecb12757: -128.5bb turn raise -> fold)
    if (isRaisingAction) {
      const raiseStreetShare = proposedStreetTotal / Math.max(spot.heroStreetStartStack, 1e-9);

      // (ICM-2) Facing-bet bluff-jam / low-equity semi-bluff-jam cap into a covering stack
      // when effBF >= 1.25 OR a <= 6bb micro-stack is alive!
      if (
        (icm.effBF >= TOURNEY_POSTFLOP_ICM_MIN_EFF_BF || icm.hasMicroStackAlive) &&
        hasCoveringOpponent &&
        (cls.cat <= 1 || playsBoardOnly) &&
        (decision.action === 'all_in' ||
          proposedHandTotal > maxIcmOffenseShare * spot.heroHandStartStack ||
          raiseStreetShare >= TOURNEY_PURE_AIR_COMMIT_STACK_SHARE)
      ) {
        const raiseBluffEq = fin(phase7Equity)
          ? phase7Equity
          : computeDeterministicHoldemRangeEquity(
              hole2,
              spot.board,
              spot.deadCards,
              spot.liveOpps.length,
              0.45,
              spot.street === 'turn'
            );
        if (raiseBluffEq < 0.38) {
          const effPotOdds = effectivePostflopCallPotOddsOf(spot, gs);
          const eqReqHere =
            icm.effBF >= TOURNEY_POSTFLOP_ICM_MIN_EFF_BF
              ? computeNonlinearIcmRequiredEquity(effPotOdds, icm.effBF)
              : effPotOdds;
          if (
            spot.street !== 'river' &&
            cls.cleanDrawOuts >= 6 &&
            spot.potOdds <= 0.22 &&
            raiseBluffEq >= eqReqHere &&
            !(
              icm.effBF >= TOURNEY_POSTFLOP_ICM_MIN_EFF_BF &&
              spot.toCall >= spot.heroStreetStartStack * icmCallMinStackRiskOf(icm.effBF)
            )
          ) {
            const downgraded = buildCallDecision(decision, spot, legalize);
            if (downgraded.action === 'call' || downgraded.action === 'all_in') return downgraded;
          }
          return buildFoldDecision(decision);
        }
      }
      const isPairedBoardOnlyNonAceAir =
        cls.pairedBoard &&
        !cls.heroHasOwnPair &&
        cls.cat <= 3 &&
        !hole2.some((c) => c.rank === 'A');
      const isUnpairedOrBoardAirBluffRaise =
        (cls.cat === 1 && cls.strongCleanDrawOuts < TOURNEY_SEMI_BLUFF_RAISE_MIN_OUTS) ||
        (isPairedBoardOnlyNonAceAir && cls.cleanDrawOuts < TOURNEY_SEMI_BLUFF_RAISE_MIN_OUTS);

      if (isUnpairedOrBoardAirBluffRaise) {
        const verifiedFolder = isVerifiedTournamentHighFolder(
          spot.aggressorUserId,
          spot.atMs,
          mindOn
        );
        const allowSmallFlopBlockedBluffRaise =
          spot.street === 'flop' &&
          spot.liveOpps.length === 1 &&
          !spot.heroWasRaisedOnStreet &&
          spot.streetWagers <= 1 &&
          spot.potFrac < 0.5 &&
          raiseStreetShare < TOURNEY_PURE_AIR_COMMIT_STACK_SHARE &&
          verifiedFolder &&
          (cls.cleanDrawOuts >= 4 || hole2.some((c) => c.rank === 'A'));
        if (!allowSmallFlopBlockedBluffRaise) {
          // If it actually has >= 6 clean outs and cheap direct pot odds, pot-control to call; else fold!
          if (
            spot.street !== 'river' &&
            cls.cleanDrawOuts >= 6 &&
            spot.potOdds <= 0.24 &&
            !(
              icm.effBF >= TOURNEY_POSTFLOP_ICM_MIN_EFF_BF &&
              spot.toCall >= spot.heroStreetStartStack * TOURNEY_POSTFLOP_ICM_CALL_MIN_STACK_RISK
            )
          ) {
            const downgraded = buildCallDecision(decision, spot, legalize);
            if (downgraded.action === 'call' || downgraded.action === 'all_in') return downgraded;
          }
          return buildFoldDecision(decision);
        }
      }

      // SPR Commit-to-Fold Prevention (`45%-88%` stack non-all-in raise with bare 1-pair below TPGK)
      if (
        decision.action === 'raise' &&
        raiseStreetShare >= TOURNEY_SPR_COMMIT_FOLD_MIN_SHARE &&
        raiseStreetShare <= TOURNEY_SPR_COMMIT_FOLD_MAX_SHARE &&
        cls.isBareOnePairOrBoardPairedOnePair &&
        !cls.isOverpair &&
        !(cls.isTopPair && cls.kicker >= 12) &&
        cls.cleanDrawOuts < 7
      ) {
        // Downgrade to call and fall through to calling guards below
      }
    }

    let workingDecision = decision;
    let workingIsCall = isCallingAction;
    const isPostflopRaiseWarOnStreet = spot.heroWasRaisedOnStreet || spot.streetWagers >= 2;

    // (2A) Bubble / Pay-Ladder Offensive Raise Commitment Ceiling on 1-Pair / Endangered Sets
    if (
      isRaisingAction &&
      icm.effBF >= TOURNEY_POSTFLOP_ICM_MIN_EFF_BF &&
      hasComparableOrCoveringOpponent &&
      isIcmCappedOffensiveMadeHand &&
      proposedHandTotal > maxIcmOffenseShare * spot.heroHandStartStack
    ) {
      workingDecision = buildCallDecision(decision, spot, legalize);
      workingIsCall = workingDecision.action === 'call' || workingDecision.action === 'all_in';
    }

    // (2C-1) `>= 30bb` Bare 1-Pair & Board-Paired 1-Pair `f.value_raise` Downgrade (`potFrac > 0.33`, Hand a31398b4)
    if (
      (workingDecision.action === 'raise' ||
        (workingDecision.action === 'all_in' && spot.stack > spot.rawToCall + 0.005)) &&
      spot.effStackBb >= TOURNEY_ONEPAIR_WAR_MIN_EFF_BB &&
      spot.potFrac > TOURNEY_ONEPAIR_NO_RAISE_MIN_POT_FRAC &&
      cls.isBareOnePairOrBoardPairedOnePair &&
      (cls.heroHasOwnPair || isPostflopRaiseWarOnStreet)
    ) {
      const isLegitSemiBluffDraw =
        cls.cat === 1 &&
        spot.street !== 'river' &&
        !spot.heroWasRaisedOnStreet &&
        cls.strongCleanDrawOuts >= TOURNEY_SEMI_BLUFF_RAISE_MIN_OUTS;
      if (!isLegitSemiBluffDraw) {
        workingDecision = buildCallDecision(decision, spot, legalize);
        workingIsCall = workingDecision.action === 'call' || workingDecision.action === 'all_in';
      }
    }

    // Also prevent weak-kicker one-card river trips (`K8s` on `K-K-x`) from raising `> 0.50` pot river bets
    if (
      (workingDecision.action === 'raise' ||
        (workingDecision.action === 'all_in' && spot.stack > spot.rawToCall + 0.005)) &&
      spot.street === 'river' &&
      spot.effStackBb >= TOURNEY_ONEPAIR_WAR_MIN_EFF_BB &&
      spot.potFrac > 0.5 &&
      cls.cat === 4 &&
      cls.pairedBoard &&
      cls.kicker <= TOURNEY_WEAK_TRIPS_MAX_KICKER_RANK
    ) {
      workingDecision = buildCallDecision(decision, spot, legalize);
      workingIsCall = workingDecision.action === 'call' || workingDecision.action === 'all_in';
    }

    // -------------------------------------------------------------------------
    // STANDING / DOWNGRADED CALL GUARDS — Strictly Preserve `potOdds <= TOKEN_CALL_PRICE (0.15)`
    // -------------------------------------------------------------------------
    if (workingIsCall) {
      if (spot.potOdds <= TOKEN_CALL_PRICE) {
        return workingDecision;
      }

      // (2B-1) Double-paired board-only `Queen-high` or worse chop illusion (`potOdds > 0.15`)
      if (
        (spot.street === 'turn' || spot.street === 'river') &&
        cls.isDoublePairedBoardOnlyQueenOrWorse
      ) {
        return buildFoldDecision(workingDecision);
      }

      // (2B-2) Bare `cat === 1` High-Card Call-Down Guard (Hands bba46dd8 8.7x flop jam AQo; 3e4644e0 turn XR-jam ATo)
      if (
        cls.cat === 1 &&
        cls.cleanDrawOuts < TOURNEY_BARE_HIGH_CARD_MIN_CLEAN_OUTS &&
        spot.potFrac >= TOURNEY_BARE_HIGH_CARD_MIN_POT_FRAC &&
        spot.potOdds >= TOURNEY_BARE_HIGH_CARD_MIN_POT_ODDS
      ) {
        const allowNarrowHuIpFlopFloat =
          spot.street === 'flop' &&
          spot.liveOpps.length === 1 &&
          spot.inPosition &&
          !spot.oppReraisedPreflop &&
          spot.preflopRaises <= 1 &&
          spot.streetWagers <= 1 &&
          spot.potFrac < TOURNEY_HU_IP_FLOAT_MAX_POT_FRAC &&
          cls.hasAceHighNutBdfdAndGutshot &&
          isVerifiedTournamentHighFreqCbettor(spot.aggressorUserId, spot.atMs, mindOn);
        if (!allowNarrowHuIpFlopFloat) {
          return buildFoldDecision(workingDecision);
        }
      }

      // (2C-2) `>= 30bb` Bare 1-Pair Facing `>= 22bb` / `>= 2.6x` Postflop Raise-War (a31398b4, 0b015864, e9b46c51)
      if (
        spot.effStackBb >= TOURNEY_ONEPAIR_WAR_MIN_EFF_BB &&
        isLargeTournamentPostflopRaiseWar(spot) &&
        cls.isBareOnePairOrBoardPairedOnePair &&
        cls.cleanDrawOuts < TOURNEY_RAISE_WAR_REDRAW_OUTS_MIN
      ) {
        if (!isVerifiedTournamentPostflopManiac(spot.aggressorUserId, false, spot.atMs, mindOn)) {
          return buildFoldDecision(workingDecision);
        }
      }

      // (2C-3) Weak-Kicker One-Card Trips Facing Deep River Jam / Huge Overbet (Hand 602fafe5: K8s vs 97.6bb jam)
      if (
        isWeakKickerOneCardRiverTripsFacingJam(spot, cls) &&
        !isVerifiedTournamentPostflopManiac(spot.aggressorUserId, false, spot.atMs, mindOn)
      ) {
        return buildFoldDecision(workingDecision);
      }

      // Turn weak-pair below middle board rank (`< 5` outs) facing `>= 45%` turn barrel vs non-maniac
      if (
        spot.street === 'turn' &&
        spot.potFrac >= 0.45 &&
        cls.isTurnWeakPairBelowMiddle &&
        cls.weakPairRedrawOuts < 5
      ) {
        const aggrWidth =
          mindOn && spot.aggressorUserId
            ? holdemSharedAggressorExpansionOf(spot.aggressorUserId, spot.atMs, true)
            : 1.0;
        if (aggrWidth <= 1.15) {
          const turnEq = computeDeterministicHoldemRangeEquity(
            hole2,
            spot.board,
            spot.deadCards,
            spot.liveOpps.length,
            0.52,
            true
          );
          if (turnEq - 0.08 < spot.potOdds + 0.03) {
            return buildFoldDecision(workingDecision);
          }
        }
      }

      // (2A) Exact Nonlinear Postflop ICM Required-Equity Guard (Hand 5cfc5c43: 43.6bb 9/8 stone bubble turn overbet call)
      // Includes covered PKO bounty chip overlay (ICM-4) and lowers stack-risk onset from 0.20 to 0.12 at effBF >= 1.65 (ICM-1).
      if (
        icm.effBF >= TOURNEY_POSTFLOP_ICM_MIN_EFF_BF &&
        spot.toCall >= spot.heroStreetStartStack * icmCallMinStackRiskOf(icm.effBF)
      ) {
        const effCallPotOdds = effectivePostflopCallPotOddsOf(spot, gs);
        const eqReqIcm = computeNonlinearIcmRequiredEquity(effCallPotOdds, icm.effBF);
        const heroEq = evaluateHoldemCallEquityAgainstLine(spot, cls, tex);
        if (heroEq < eqReqIcm) {
          return buildFoldDecision(workingDecision);
        }
      }

      // (2E-2) River `<= 0.50` Pot Single Lead `Full House+` (and Nut `Flush+ / Straight+` >= 0.90) Value Raise (280fd74e)
      const nsRiver =
        spot.street === 'river' ? nlhNutStatus([hole2[0], hole2[1]], [...spot.board], false) : null;
      const isFullHousePlusOrNutMonster =
        spot.street === 'river' &&
        !playsBoardOnly &&
        ((cls.cat >= 7 && nsRiver !== null && !nsRiver.underfull) ||
          cls.isUndominatedRiverStraightOrBetter);
      if (
        workingDecision.action === 'call' &&
        spot.street === 'river' &&
        spot.streetWagers <= 1 &&
        !spot.heroWasRaisedOnStreet &&
        spot.potFrac > 0 &&
        spot.potFrac <= TOURNEY_RIVER_BOAT_RAISE_MAX_POT_FRAC + 1e-9 &&
        spot.stack > spot.rawToCall + 0.005 &&
        spot.maxOppBehind > 0.005 &&
        isFullHousePlusOrNutMonster &&
        (!Array.isArray(gs.legalActions) ||
          gs.legalActions.includes('raise') ||
          gs.legalActions.includes('all_in'))
      ) {
        const riverEq = computeDeterministicHoldemRangeEquity(
          hole2,
          spot.board,
          spot.deadCards,
          spot.liveOpps.length,
          0.48,
          false
        );
        const reqMonsterEq =
          cls.cat >= 7 ? TOURNEY_RIVER_BOAT_RAISE_MIN_EQ : TOURNEY_RIVER_BOAT_RAISE_MIN_EQ + 0.02;
        if (riverEq >= reqMonsterEq) {
          const heroTotal = spot.heroBet + spot.stack;
          const minRaiseTo = fin(gs.minRaiseTo)
            ? gs.minRaiseTo
            : spot.currentBet + Math.max(spot.toCall, fin(gs.minRaise) ? gs.minRaise : spot.toCall);
          const maxRaiseTo = fin(gs.maxRaiseTo) ? Math.min(gs.maxRaiseTo, heroTotal) : heroTotal;
          if (maxRaiseTo >= minRaiseTo && minRaiseTo > spot.currentBet + 0.005) {
            const u = holdemSpotHashUnit(
              hole2,
              spot.board,
              spot.street,
              spot.pot,
              spot.toCall,
              0x8c2f
            );
            const mult =
              TOURNEY_RIVER_BOAT_RAISE_MIN_MULT +
              (TOURNEY_RIVER_BOAT_RAISE_MAX_MULT - TOURNEY_RIVER_BOAT_RAISE_MIN_MULT) * u;
            const rawTarget = snapChipAmount(spot.currentBet * mult, spot.chipUnit);
            const clampedTarget = snapChipAmount(
              Math.min(maxRaiseTo, Math.max(minRaiseTo, rawTarget)),
              spot.chipUnit
            );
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

    return workingDecision;
  } catch {
    return decision;
  }
}
