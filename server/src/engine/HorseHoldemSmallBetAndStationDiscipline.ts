/**
 * 2-Card No-Limit Hold'em Cash postflop small-bet trap protection and anti-station bluff restraint
 * (`HorseHoldemSmallBetAndStationDiscipline.ts`, Wave-5 W5C).
 *
 * Strictly scoped to 2-card NLH cash postflop (`holeCards.length === 2`, `!isTournament`, single-board,
 * high-only, non-Bomb-Pot, non-AoF, gated on `isW4cOptionActive(opts)`):
 *
 * 1. Small-Bet (`betToPot <= 0.38`) Raise & Check-Raise Trap Protection (`!facingBet`, `action === 'bet'`):
 *    Queries `decisionOpponentKnowledge` across active live opponents for `holdem.cash.raiseVsSmallBet`
 *    and `holdem.cash.checkRaiseRate`. When any uncapped live opponent has verified elevated
 *    `raiseVsSmallBet` (`tier !== 'prior'` and `p >= 1.35 * prior`) OR checked OOP ahead of Hero on
 *    this street with verified elevated `checkRaiseRate` (`tier !== 'prior'` and `p >= 1.50 * prior`):
 *     - Strong Polarized Value (`equity >= 0.68`) or High-Equity Combo Draw (`outs >= 9`, `equity >= 0.38`):
 *       upsizes out of the exploitable `<= 38%` small-bet bucket into a polarized `60%-72%` pot bet
 *       using deterministic card-hash sizing (clamped to legal min/max stack bounds, zero RNG draws).
 *     - Vulnerable Medium Showdown Value (`0.46 <= equity < 0.68` without nut redraw, or vulnerable
 *       1-pair `< 0.68` with `< 6` outs) or Low-Equity Air (`equity < 0.34` and `outs < 6`):
 *       converts the exploitable small probe to `check` to realize equity and deny the raise trap.
 *
 * 2. Postflop Pure-Air Bluff & Low-Equity Bluff-Raise Restraint vs Verified Sticky Calling Stations:
 *    a) Opening / Stabbing (`!facingBet`, `action === 'bet'`) with Pure Air (`cat === 1`, `equity < 0.32`,
 *       `outs < 6`): reads active opponents' `holdem.cash.foldToBet` (and `holdem.cash.foldToBigBet`
 *       when `betToPot >= 0.65`) via `decisionOpponentKnowledge`. Vetoes the negative-EV pure-air bluff
 *       to `check` when any active opponent is a verified sticky calling station (`tier !== 'prior'` and
 *       `foldToBet <= 0.38`, or `betToPot >= 0.65 && foldToBigBet <= 0.36`), or in `3+`-way pots
 *       (`liveOpps.length >= 2` with shared fold evidence) when combined multiway fold probability
 *       `product(foldToBet_i)` falls below break-even `bet / (pot + bet)`.
 *    b) Facing a Bet (`facingBet`, `action === 'raise'` or raising `'all_in'`) on a Bluff-Raise /
 *       Low-Equity Semi-Bluff Raise (`cat === 1` unpaired hand with `equity < 0.38` and `outs < 9`, or
 *       board-only paired-board turn/river non-Ace high card with `< 8` outs): prices against the
 *       bettor's shared `holdem.cash.foldToBet`, `holdem.cash.foldToBigBet`, and `holdem.cash.vpip`.
 *       Strictly requires a verified shared-memory sticky-caller read on the bettor (`tier !== 'prior'`
 *       and `foldToBet <= 0.42` or `foldToBigBet <= 0.40`), vetoing the bluff-raise to `fold` (or `call`
 *       ONLY when `outs >= 8` and direct pot odds pass). Never fires on unread (`tier === 'prior'`)
 *       opponents and never folds a standing `call`.
 *
 * Pure, deterministic, identity-blind, zero worker-local thin memory reads, zero private HUD store
 * imports, zero manual button-seat walks, zero RNG stream draws, zero wall-clock calls.
 */
import type { Card, CardRank, CardSuit, HorseDecision, SeatPlayer } from '../types.js';
import {
  holdemCardId,
  holdemPreflopScore,
  nlhNutStatus,
  packHoldemBoardBits,
  scoreHoldem,
  scoreHoldemPlus2Ids,
  scoreHoldemPlus4Ids,
  type VariantInfo,
} from './HorseEval.js';
import { holdemDecisionTimestampOf } from './HorseHoldemSharedAggressorWidth.js';
import type { HorseDecideOpts, HorseGameStateV2 } from './HorseLogic.js';
import { peopleAverageOf } from './HorseOpponentPeopleAverages.js';
import { plo6AllInRaises } from './HorsePlo6NonNutRaiseBecomesTheCall.js';
import { actsAfterOnLaterStreets } from './HorseSeatRoles.js';
import { isFourFlushOrFourStraightBoard, isW4cOptionActive } from './HorseSmallProbeValueRaise.js';
import { countPhysicalPostflopDrawOuts } from './HorseTwoStreetPlanAndDrawOdds.js';
import { opponentKnowledgePeoplePrior } from './opponentKnowledge/OpponentKnowledge.js';
import { decisionOpponentKnowledge } from './opponentKnowledge/decisionOpponentKnowledge.js';

/** Maximum opening bet-to-pot ratio (`bet / pot <= 0.38`) treated as an exploitable small bet. */
export const HOLDEM_SMALL_BET_MAX_TO_POT = 0.38;
/** Baseline shrinkage anchor handed to `decisionOpponentKnowledge` for `holdem.cash.raiseVsSmallBet`. */
export const HOLDEM_SMALL_BET_RAISE_PRIOR = 0.12;
/** Minimum multiple (`1.35x`) above `HOLDEM_SMALL_BET_RAISE_PRIOR` (`>= 0.162`) marking a small-bet raiser. */
export const HOLDEM_SMALL_BET_RAISE_MIN_MULT = 1.35;
/** Fallback shrinkage anchor for `holdem.cash.checkRaiseRate` when canonical people prior is absent. */
export const HOLDEM_CHECK_RAISE_FALLBACK_PRIOR = 0.08;
/** Minimum multiple (`1.50x`) above `checkRaiseRate` prior marking an elevated check-raiser. */
export const HOLDEM_CHECK_RAISE_MIN_MULT = 1.5;
/** Minimum absolute posterior `checkRaiseRate` (`0.14`) marking an elevated OOP check-raise trap threat. */
export const HOLDEM_CHECK_RAISE_MIN_RATE = 0.14;

/** Lower equity bound (`0.46`) for vulnerable medium showdown value against small-bet raisers. */
export const HOLDEM_SMALL_BET_MEDIUM_VALUE_MIN_EQ = 0.46;
/** Equity threshold (`0.68`) at or above which polarized strong value upsizes to `60%-72%` pot. */
export const HOLDEM_SMALL_BET_STRONG_VALUE_MIN_EQ = 0.68;
/** Upper equity bound (`0.34`) for low-equity air probes converted to `check` vs small-bet raisers. */
export const HOLDEM_SMALL_BET_LOW_AIR_MAX_EQ = 0.34;
/** Minimum equity (`0.38`) alongside `outs >= 9` qualifying a high-equity combo draw for upsizing. */
export const HOLDEM_SMALL_BET_COMBO_DRAW_MIN_EQ = 0.38;
/** Maximum draw outs (`< 6`) for low-equity air / pure-air bluff classification. */
export const HOLDEM_PURE_AIR_MAX_OUTS = 6;
/** Minimum clean draw outs (`>= 9`) qualifying a combo/flush draw in 2-card NLH. */
export const HOLDEM_COMBO_DRAW_MIN_OUTS = 9;
/** Lower bound (`0.60`) of deterministic card-hash polarized upsize band as a fraction of pot. */
export const HOLDEM_SMALL_BET_UPSIZE_MIN_FRAC = 0.6;
/** Upper bound (`0.72`) of deterministic card-hash polarized upsize band as a fraction of pot. */
export const HOLDEM_SMALL_BET_UPSIZE_MAX_FRAC = 0.72;

/** Maximum equity (`0.32`) for postflop opening pure-air bluff restraint (`cat === 1`, `outs < 6`). */
export const HOLDEM_OPEN_PURE_AIR_MAX_EQ = 0.32;
/** Minimum bet-to-pot ratio (`0.65`) where `holdem.cash.foldToBigBet` also governs station checks. */
export const HOLDEM_BIG_BET_MIN_TO_POT = 0.65;
/** Maximum `foldToBet` posterior (`<= 0.38`) marking a verified sticky calling station vs opening bluffs. */
export const HOLDEM_OPEN_STATION_FOLD_TO_BET_MAX = 0.38;
/** Maximum `foldToBigBet` posterior (`<= 0.36`) marking a verified big-bet sticky caller vs `>= 65%` bluffs. */
export const HOLDEM_OPEN_STATION_FOLD_TO_BIG_BET_MAX = 0.36;

/** Maximum equity (`0.38`) for facing-bet unpaired (`cat === 1`, `outs < 9`) bluff-raise restraint. */
export const HOLDEM_BLUFF_RAISE_MAX_EQ = 0.38;
/** Maximum `foldToBet` posterior (`<= 0.42`) marking a verified sticky caller against postflop bluff-raises. */
export const HOLDEM_BLUFF_RAISE_STATION_FOLD_MAX = 0.42;
/** Maximum `foldToBigBet` posterior (`<= 0.40`) marking a verified big-bet sticky caller vs bluff-raises. */
export const HOLDEM_BLUFF_RAISE_STATION_BIG_FOLD_MAX = 0.4;
/** Minimum clean outs (`>= 8`, e.g. OESD) required to flat-call a vetoed bluff-raise when pot odds pass, and ceiling (`< 8`) for paired turn/river bluff-raise veto. */
export const HOLDEM_BLUFF_RAISE_CALL_MIN_OUTS = 8;

/** Fallback 2-card NLH cash `foldToBet` prior (`0.44`) used only if `peopleAverageOf` returns null. */
export const HOLDEM_CASH_DEFAULT_FOLD_PRIOR = 0.44;
/** Fallback 2-card NLH cash `vpip` prior (`0.40`) used only if `peopleAverageOf` returns null. */
export const HOLDEM_CASH_DEFAULT_VPIP_PRIOR = 0.4;
/** Fallback 2-card NLH cash `pfr` prior (`0.16`) used only if `peopleAverageOf` returns null. */
export const HOLDEM_CASH_DEFAULT_PFR_PRIOR = 0.16;
/** Maximum river bluff equity (`< 0.28`) for low underpairs (`cat === 2`) and counterfeited board-paired `cat === 3` bluffs. */
export const HOLDEM_RIVER_LOW_PAIR_BLUFF_MAX_EQ = 0.28;
/** Loose-passive river calling-station minimum `vpip` (`>= 0.54`) when `foldToBet === 'prior'`. */
export const HOLDEM_LOOSE_PASSIVE_STATION_MIN_VPIP = 0.54;
/** Loose-passive river calling-station minimum `vpip - pfr` gap (`>= 0.32`) when `foldToBet === 'prior'`. */
export const HOLDEM_LOOSE_PASSIVE_STATION_MIN_GAP = 0.32;
/** Maximum draw outs (`< 5`) for weak pocket / board-paired pair bluff-raise restraint (`#63931206`). */
export const HOLDEM_WEAK_PAIR_BLUFF_RAISE_MAX_OUTS = 5;
/** Maximum equity (`< 0.42`) for weak pocket / board-paired pair bluff-raise restraint (`#63931206`). */
export const HOLDEM_WEAK_PAIR_BLUFF_RAISE_MAX_EQ = 0.42;
/** Minimum c-bet pot fraction (`>= 0.65`) where multiway `< 12`-out semi-bluff raises downgrade to `call` (`#63931678`). */
export const HOLDEM_MW_SEMIBLUFF_CBET_MIN_POT_FRAC = 0.65;
/** Minimum clean outs (`>= 12`) required to keep a multiway semi-bluff raise facing a `>= 65%` pot c-bet (`#63931678`). */
export const HOLDEM_MW_SEMIBLUFF_RAISE_MIN_OUTS = 12;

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

const ORDERED_RANKS: readonly CardRank[] = [
  '2',
  '3',
  '4',
  '5',
  '6',
  '7',
  '8',
  '9',
  'T',
  'J',
  'Q',
  'K',
  'A',
];
const ORDERED_SUITS: readonly CardSuit[] = ['clubs', 'diamonds', 'hearts', 'spades'];

const CARD_BY_ID: readonly Card[] = (() => {
  const arr = new Array<Card>(52);
  for (const rank of ORDERED_RANKS) {
    for (const suit of ORDERED_SUITS) {
      const c: Card = Object.freeze({ rank, suit });
      const id = holdemCardId(c);
      if (id >= 0 && id < 52) arr[id] = c;
    }
  }
  return Object.freeze(arr);
})();

const PREFLOP_PAIR_SCORE: Float32Array = (() => {
  const scores = new Float32Array(52 * 52);
  for (let a = 0; a < 52; a++) {
    for (let b = a + 1; b < 52; b++) {
      const s = holdemPreflopScore(CARD_BY_ID[a]!, CARD_BY_ID[b]!, false);
      scores[a * 52 + b] = s;
      scores[b * 52 + a] = s;
    }
  }
  return scores;
})();

const SORTED_PREFLOP_PAIR_SCORES: Float32Array = (() => {
  const list: number[] = [];
  for (let a = 0; a < 52; a++) {
    for (let b = a + 1; b < 52; b++) {
      list.push(PREFLOP_PAIR_SCORE[a * 52 + b]!);
    }
  }
  list.sort((x, y) => y - x);
  return Float32Array.from(list);
})();

const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const round2 = (x: number): number => Math.round(x * 100) / 100;
const clamp = (x: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, x));

function isHoldemPostflopScope(
  player: SeatPlayer,
  gs: HorseGameStateV2,
  vi: VariantInfo,
  allowBareTournamentMode = false
): { readonly ok: boolean; readonly isTournament: boolean } {
  const stage = gs.stage;
  if (stage !== 'flop' && stage !== 'turn' && stage !== 'river') {
    return { ok: false, isTournament: false };
  }
  if (String(gs.gameVariant ?? '').toLowerCase() !== 'nlh') {
    return { ok: false, isTournament: false };
  }
  if (vi.isOmaha || vi.isShortDeck || vi.isFixedLimit || gs.bettingStructure === 'fixed_limit') {
    return { ok: false, isTournament: false };
  }
  const isHiLo = gs.variantRules ? gs.variantRules.splitLow8OrBetter === true : vi.isHiLo === true;
  if (isHiLo) return { ok: false, isTournament: false };
  const hasTournamentObj = Boolean((gs as { tournament?: unknown }).tournament);
  const fmtLower = String((gs as { format?: unknown }).format ?? '').toLowerCase();
  const isTournament =
    gs.gameMode === 'tournament' ||
    hasTournamentObj ||
    ['mtt', 'sng', 'spin', 'hu_sng'].includes(fmtLower);
  if (isTournament) {
    if (!hasTournamentObj && !allowBareTournamentMode) {
      return { ok: false, isTournament: true };
    }
  } else if (gs.gameMode !== undefined && gs.gameMode !== 'cash') {
    return { ok: false, isTournament: false };
  }
  if (
    (gs.boardCount ?? 1) !== 1 ||
    (gs.communityCards2?.length ?? 0) > 0 ||
    (gs.communityCards3?.length ?? 0) > 0 ||
    gs.bombPot === true ||
    gs.allInOrFold === true
  ) {
    return { ok: false, isTournament };
  }
  const board = gs.communityCards ?? [];
  const expectedLen = stage === 'flop' ? 3 : stage === 'turn' ? 4 : 5;
  if (board.length !== expectedLen) return { ok: false, isTournament };
  if (!Array.isArray(player.cards) || player.cards.length !== 2) return { ok: false, isTournament };
  if (player.is_folded || player.is_all_in || player.is_sitting_out) {
    return { ok: false, isTournament };
  }
  return { ok: true, isTournament };
}

/**
 * Deterministic 32-bit FNV-1a card-and-board hash (identity-blind, zero RNG draws).
 */
export function holdemDeterministicCardHash(
  hole: readonly Card[],
  board: readonly Card[],
  potCents = 0
): number {
  let h0 = holdemCardId(hole[0]!);
  let h1 = holdemCardId(hole[1]!);
  if (h0 > h1) {
    const tmp = h0;
    h0 = h1;
    h1 = tmp;
  }
  let hash = 0x811c9dc5;
  const mix = (byte: number) => {
    hash ^= byte & 0xff;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  };
  mix(h0);
  mix(h1);
  for (const c of board) {
    mix(holdemCardId(c));
  }
  mix(potCents & 0xff);
  mix((potCents >>> 8) & 0xff);
  // Final avalanche
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b) >>> 0;
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2b2ae35) >>> 0;
  hash ^= hash >>> 16;
  return hash >>> 0;
}

/**
 * Deterministic polarized upsize fraction in `[0.60, 0.72]` derived strictly from Hero's hole cards
 * and the public board (zero RNG draws).
 */
export function holdemPolarizedUpsizeFraction(
  hole: readonly Card[],
  board: readonly Card[]
): number {
  const h = holdemDeterministicCardHash(hole, board, 0);
  const u = (h >>> 0) / 4294967296;
  return (
    HOLDEM_SMALL_BET_UPSIZE_MIN_FRAC +
    u * (HOLDEM_SMALL_BET_UPSIZE_MAX_FRAC - HOLDEM_SMALL_BET_UPSIZE_MIN_FRAC)
  );
}

export interface HoldemHandProfile {
  /** Raw 5-to-7 card category (`1` high card .. `9` straight flush). */
  readonly rawCat: number;
  /**
   * Effective hole-card contribution category: `1` when Hero holds two unpaired hole cards matching
   * zero board ranks without completing a straight/flush+ (even if the board itself is paired or
   * double-paired), or when Hero plays the board on the river (`fullScore <= boardScore`).
   */
  readonly effectiveCat: number;
  readonly pairedBoard: boolean;
  readonly boardOnly: boolean;
  /** True on paired/double-paired boards when Hero contributes only a non-Ace high-card kicker (e.g. `7cQc` on `2-2-T-T`). */
  readonly pairedBoardNonAceHigh: boolean;
  /** Highest hole-card rank value (`2..14`). */
  readonly maxHoleRank: number;
  /** True when Hero holds an overpair strictly above every board card (`maxBoardRankCount < 3`). */
  readonly isOverpair: boolean;
  /** True when Hero pairs the highest board rank (`maxBoardRankCount < 3`). */
  readonly isTopPair: boolean;
  /** True when Hero holds genuine Two-Pair+ (not 1-pair + board pair, not counterfeited below a higher board pair). */
  readonly isGenuineTwoPairPlus: boolean;
  /** True when the board carries a 4-flush or 4-straight that Hero's made hand does not beat. */
  readonly hasFourCardBoardBeatHazard: boolean;
  /** True when Hero holds a pocket underpair strictly below the 2nd-highest distinct board rank (`cat === 2`). */
  readonly isLowUnderpair: boolean;
  /** True on paired boards when Hero has `rawCat === 3` without genuine two-pair outranking the board pair (`#63411382`). */
  readonly isCounterfeitedOrLowBoardPairedTwoPair: boolean;
  /** True for weak pocket underpairs or weak non-top pairs on unpaired or paired boards (`#63931206` `44` on `Q-Q-2`). */
  readonly isWeakPocketOrBoardPairedPair: boolean;
  /** Exact unseen physical straight + flush completion outs (`0` on river). */
  readonly cleanOuts: number;
  /** True when Hero holds a nut flush draw or `>= 6` nut-straight outs on flop/turn. */
  readonly hasNutRedraw: boolean;
}

/**
 * Checks whether Hero holds a relevant high flush blocker (`T+` of the 4-flush suit) on a 4-flush
 * river or a completing / nut-blocking rank on a 4-straight river. Returns `true` on boards with
 * neither a 4-flush nor a 4-straight.
 */
export function hasRelevantFourFlushOrFourStraightBlocker(
  hole: readonly Card[],
  board: readonly Card[]
): boolean {
  if (hole.length !== 2 || board.length < 4) return true;
  const suitCounts = new Map<CardSuit, number>();
  const boardRanks = new Set<number>();
  for (const c of board) {
    suitCounts.set(c.suit, (suitCounts.get(c.suit) ?? 0) + 1);
    const rv = RANK_VAL[c.rank] ?? 0;
    if (rv > 0) {
      boardRanks.add(rv);
      if (rv === 14) boardRanks.add(1);
    }
  }
  for (const [suit, cnt] of suitCounts) {
    if (cnt >= 4) {
      const hasHighSuit = hole.some((c) => c.suit === suit && (RANK_VAL[c.rank] ?? 0) >= 10);
      if (!hasHighSuit) return false;
    }
  }
  const straightBlockerRanks = new Set<number>();
  let fourStraight = false;
  for (let lo = 1; lo <= 10; lo++) {
    let inWin = 0;
    let missing = 0;
    for (let r = lo; r <= lo + 4; r++) {
      if (boardRanks.has(r)) inWin++;
      else missing = r === 1 ? 14 : r;
    }
    if (inWin >= 4) {
      fourStraight = true;
      if (missing > 0) straightBlockerRanks.add(missing);
    }
  }
  for (let b = 1; b <= 9; b++) {
    if (
      boardRanks.has(b) &&
      boardRanks.has(b + 1) &&
      boardRanks.has(b + 2) &&
      boardRanks.has(b + 3) &&
      b + 5 <= 14
    ) {
      straightBlockerRanks.add(b + 5);
    }
  }
  if (fourStraight) {
    const holdsStraightBlocker = hole.some((c) => straightBlockerRanks.has(RANK_VAL[c.rank] ?? 0));
    if (!holdsStraightBlocker) return false;
  }
  return true;
}

function hasRiverAirBlocker(hole: readonly Card[], board: readonly Card[]): boolean {
  if (!hasRelevantFourFlushOrFourStraightBlocker(hole, board)) return false;
  const suitCounts = new Map<CardSuit, number>();
  let topBoardRank = 0;
  for (const c of board) {
    suitCounts.set(c.suit, (suitCounts.get(c.suit) ?? 0) + 1);
    const rv = RANK_VAL[c.rank] ?? 0;
    if (rv > topBoardRank) topBoardRank = rv;
  }
  for (const [suit, cnt] of suitCounts) {
    if (cnt === 3) {
      if (hole.some((c) => c.suit === suit && (RANK_VAL[c.rank] ?? 0) >= 12)) return true;
    }
  }
  return hole.some((c) => {
    const rv = RANK_VAL[c.rank] ?? 0;
    return rv === 14 || (topBoardRank >= 12 && rv === topBoardRank);
  });
}

/**
 * Classifies Hero's 2-card NLH postflop holding relative to the board without reading any opponent
 * cards or RNG streams.
 */
export function classifyHoldemPostflopHand(
  hole: readonly Card[],
  board: readonly Card[],
  deadCards: readonly Card[],
  vi: VariantInfo
): HoldemHandProfile {
  const fullScore = scoreHoldem([...hole, ...board], hole.length + board.length, false);
  const boardScore = scoreHoldem([...board], board.length, false);
  const rawCat = Math.floor(fullScore / 0x100000);
  const boardOnly = fullScore <= boardScore;
  const boardRanks = new Set(board.map((c) => c.rank));
  const pairedBoard = boardRanks.size < board.length;

  const isPocketPair = hole[0]!.rank === hole[1]!.rank;
  const matchesBoardRank = boardRanks.has(hole[0]!.rank) || boardRanks.has(hole[1]!.rank);
  const holeMakesMadeHand = !boardOnly && (rawCat >= 5 || isPocketPair || matchesBoardRank);
  const effectiveCat = holeMakesMadeHand ? rawCat : 1;

  const h0 = RANK_VAL[hole[0]!.rank] ?? 0;
  const h1 = RANK_VAL[hole[1]!.rank] ?? 0;
  const heroHi = Math.max(h0, h1);
  const heroLo = Math.min(h0, h1);
  const maxHoleRank = heroHi;

  const boardRankCounts = new Map<number, number>();
  for (const c of board) {
    const rv = RANK_VAL[c.rank] ?? 0;
    if (rv > 0) boardRankCounts.set(rv, (boardRankCounts.get(rv) ?? 0) + 1);
  }
  let maxBoardRankCount = 0;
  const boardPairRanks: number[] = [];
  for (const [rv, cnt] of boardRankCounts) {
    if (cnt > maxBoardRankCount) maxBoardRankCount = cnt;
    if (cnt >= 2) boardPairRanks.push(rv);
  }
  boardPairRanks.sort((a, b) => b - a);
  const distinctRanksDesc = [...boardRankCounts.keys()].sort((a, b) => b - a);
  const topBoardRank = distinctRanksDesc[0] ?? 0;
  const secondBoardRank = distinctRanksDesc[1] ?? 0;
  const doublePairedBoard = boardPairRanks.length >= 2;

  const isOverpair = !boardOnly && isPocketPair && maxBoardRankCount < 3 && h0 > topBoardRank;
  const isTopPair =
    !boardOnly &&
    !isPocketPair &&
    maxBoardRankCount < 3 &&
    (boardRankCounts.get(topBoardRank) ?? 0) === 1 &&
    (h0 === topBoardRank || h1 === topBoardRank);

  let isGenuineTwoPairPlus = false;
  if (!boardOnly) {
    if (rawCat >= 5) {
      isGenuineTwoPairPlus = true;
    } else if (rawCat === 4) {
      const tripsOnBoardOnly =
        maxBoardRankCount >= 3 &&
        (boardRankCounts.get(h0) ?? 0) < 2 &&
        (boardRankCounts.get(h1) ?? 0) < 2 &&
        !isPocketPair;
      isGenuineTwoPairPlus = !tripsOnBoardOnly;
    } else if (rawCat === 3) {
      if (!pairedBoard) {
        isGenuineTwoPairPlus = true;
      } else if (!doublePairedBoard) {
        isGenuineTwoPairPlus =
          !isPocketPair &&
          (boardRankCounts.get(h0) ?? 0) === 1 &&
          (boardRankCounts.get(h1) ?? 0) === 1 &&
          heroLo > boardPairRanks[0]!;
      } else {
        isGenuineTwoPairPlus = isPocketPair && h0 > boardPairRanks[1]!;
      }
    }
  }

  const isLowUnderpair = !boardOnly && rawCat === 2 && isPocketPair && h0 < secondBoardRank;
  const isCounterfeitedOrLowBoardPairedTwoPair =
    !boardOnly && rawCat === 3 && pairedBoard && !isGenuineTwoPairPlus && !isOverpair && !isTopPair;
  const isWeakPocketOrBoardPairedPair =
    !boardOnly &&
    !isGenuineTwoPairPlus &&
    !isOverpair &&
    !isTopPair &&
    (rawCat === 2 || (rawCat === 3 && pairedBoard));

  const { fourFlush, fourStraight } = isFourFlushOrFourStraightBoard(board, false);
  const nutStat = nlhNutStatus([hole[0]!, hole[1]!], [...board], false);
  const beatsFourFlush =
    !fourFlush ||
    rawCat >= 8 ||
    (rawCat === 7 && !nutStat.underfull && !boardOnly) ||
    (rawCat === 6 && nutStat.higherFlushRanks <= 1 && !boardOnly);
  const beatsFourStraight =
    !fourStraight ||
    rawCat >= 8 ||
    (rawCat === 7 && !nutStat.underfull && !boardOnly) ||
    (rawCat === 6 && !fourFlush && !boardOnly) ||
    (rawCat === 5 &&
      !fourFlush &&
      nutStat.heroStraightTop > 0 &&
      nutStat.heroStraightTop >= nutStat.maxStraightTop &&
      !boardOnly);
  const hasFourCardBoardBeatHazard = !beatsFourFlush || !beatsFourStraight;

  const pairedBoardNonAceHigh =
    pairedBoard && (effectiveCat === 1 || boardOnly) && maxHoleRank < 14;

  // On a double-paired or trips turn board (<= 2 distinct ranks on 4-card board, e.g. 2-2-T-T or 7-7-7-2),
  // non-full-house straight/flush outs remain vulnerable to any board-pair card, and unpaired air like
  // 7cQc on 2-2-T-T has 0 straight/flush outs.
  const rawDrawOuts = countPhysicalPostflopDrawOuts(hole, board, deadCards, vi);
  const doublePairedOrTripsTurn = board.length === 4 && boardRanks.size <= 2;
  const cleanOuts =
    doublePairedOrTripsTurn && effectiveCat === 1 ? Math.min(rawDrawOuts, 4) : rawDrawOuts;

  let hasNutRedraw = false;
  if (board.length < 5) {
    for (const suit of ORDERED_SUITS) {
      const boardInSuit = board.filter((c) => c.suit === suit);
      const holeInSuit = hole.filter((c) => c.suit === suit);
      if (holeInSuit.length >= 1 && boardInSuit.length + holeInSuit.length === 4) {
        const aceOnBoard = boardInSuit.some((c) => c.rank === 'A');
        const kingOnBoard = boardInSuit.some((c) => c.rank === 'K');
        const heroMax = Math.max(...holeInSuit.map((c) => RANK_VAL[c.rank] ?? 0));
        if (
          heroMax === 14 ||
          (aceOnBoard && heroMax === 13) ||
          (aceOnBoard && kingOnBoard && heroMax === 12)
        ) {
          hasNutRedraw = true;
          break;
        }
      }
    }
    if (!hasNutRedraw && cleanOuts >= 8) {
      // Check if >= 4 unseen cards complete the nut straight
      const deadSet = new Set([...hole, ...board, ...deadCards].map((c) => `${c.rank}:${c.suit}`));
      let nutStraightOuts = 0;
      for (const r of ORDERED_RANKS) {
        for (const s of ORDERED_SUITS) {
          if (deadSet.has(`${r}:${s}`)) continue;
          const ns = nlhNutStatus([...hole], [...board, { rank: r, suit: s }], false);
          if (ns.cat === 5 && ns.heroStraightTop > 0 && ns.heroStraightTop >= ns.maxStraightTop) {
            nutStraightOuts++;
          }
        }
      }
      if (nutStraightOuts >= 4) hasNutRedraw = true;
    }
  }

  return {
    rawCat,
    effectiveCat,
    pairedBoard,
    boardOnly,
    pairedBoardNonAceHigh,
    maxHoleRank,
    isOverpair,
    isTopPair,
    isGenuineTwoPairPlus,
    hasFourCardBoardBeatHazard,
    isLowUnderpair,
    isCounterfeitedOrLowBoardPairedTwoPair,
    isWeakPocketOrBoardPairedPair,
    cleanOuts,
    hasNutRedraw,
  };
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function postflopBoardContactWeight(
  c1: number,
  c2: number,
  board: readonly Card[],
  boardRankMask: number,
  boardSuitCounts: readonly number[],
  preflopCutoff: number
): number {
  const preWeight = PREFLOP_PAIR_SCORE[c1 * 52 + c2]! >= preflopCutoff ? 1.0 : 0.25;
  const r1 = (c1 >> 2) + 2;
  const r2 = (c2 >> 2) + 2;
  const s1 = c1 & 3;
  const s2 = c2 & 3;

  // Pocket pair or pairs at least one board rank
  if (r1 === r2 || (boardRankMask & (1 << r1)) !== 0 || (boardRankMask & (1 << r2)) !== 0) {
    return preWeight;
  }

  // Pre-river 4-flush draw (or made river flush) using opponent hole card(s)
  const suit1Total = (boardSuitCounts[s1] ?? 0) + (s1 === s2 ? 2 : 1);
  const suit2Total = (boardSuitCounts[s2] ?? 0) + (s1 === s2 ? 2 : 1);
  const needFlush = board.length === 5 ? 5 : 4;
  if (suit1Total >= needFlush || suit2Total >= needFlush) {
    return preWeight;
  }

  // Connected / straight-draw interaction (4+ ranks within a 5-rank window before river)
  if (board.length < 5) {
    let mask = boardRankMask | (1 << r1) | (1 << r2);
    if ((mask & (1 << 14)) !== 0) mask |= 1 << 1;
    for (let lo = 1; lo <= 10; lo++) {
      let inWin = 0;
      for (let r = lo; r <= lo + 4; r++) {
        if ((mask & (1 << r)) !== 0) inWin++;
      }
      if (inWin >= 4) return preWeight * 0.85;
    }
  }

  // Ace-high float / showdown candidate vs pure unimproved non-Ace air
  if (r1 === 14 || r2 === 14) return preWeight * 0.42;
  return preWeight * 0.08;
}

/**
 * Deterministic, zero-RNG-stream 2-card NLH postflop equity against `numOpponents` active
 * postflop continuing opponent ranges (`vpipShare` in `[0.16, 0.90]`, weighted by board contact so
 * postflop callers and bettors hold realistic pair/draw/Ace-high continuing distributions rather
 * than uniform random 72o trash).
 *  - River (`board.length === 5`, `numOpponents === 1`): exact enumeration over all unseen 2-card pairs.
 *  - Turn (`board.length === 4`, `numOpponents === 1`): deterministic strided river cards x unseen pairs.
 *  - Flop / Multiway: 440 deterministic card-hash-seeded bitmask trials.
 */
export function estimateHoldemPostflopEquity(
  hole: readonly Card[],
  board: readonly Card[],
  deadCards: readonly Card[],
  numOpponents: number,
  vpipShare = HOLDEM_CASH_DEFAULT_VPIP_PRIOR
): number {
  if (hole.length !== 2 || board.length < 3 || board.length > 5) return 0.5;
  const opps = Math.max(1, Math.min(8, Math.floor(numOpponents)));
  const h0 = holdemCardId(hole[0]!);
  const h1 = holdemCardId(hole[1]!);
  if (h0 < 0 || h1 < 0 || h0 === h1) return 0.5;

  const blocked = new Uint8Array(52);
  blocked[h0] = 1;
  blocked[h1] = 1;
  const boardIds = new Uint8Array(5);
  let boardRankMask = 0;
  const boardSuitCounts = [0, 0, 0, 0];
  for (let i = 0; i < board.length; i++) {
    const bid = holdemCardId(board[i]!);
    if (bid < 0) return 0.5;
    blocked[bid] = 1;
    boardIds[i] = bid;
    boardRankMask |= 1 << ((bid >> 2) + 2);
    boardSuitCounts[bid & 3]!++;
  }
  for (const d of deadCards) {
    if (!d) continue;
    const did = holdemCardId(d);
    if (did >= 0 && did < 52) blocked[did] = 1;
  }

  const unseen: number[] = [];
  for (let id = 0; id < 52; id++) {
    if (!blocked[id]) unseen.push(id);
  }
  if (unseen.length < 2 * opps + (5 - board.length)) return 0.5;

  const clampedShare = clamp(vpipShare, 0.16, 0.92);
  const cutoffIdx = Math.min(
    SORTED_PREFLOP_PAIR_SCORES.length - 1,
    Math.max(8, Math.floor(clampedShare * (SORTED_PREFLOP_PAIR_SCORES.length - 1)))
  );
  const scoreCutoff = SORTED_PREFLOP_PAIR_SCORES[cutoffIdx]!;

  // 1. Exact heads-up river enumeration
  if (board.length === 5 && opps === 1) {
    const bits5 = packHoldemBoardBits(boardIds, 5);
    const heroScore = scoreHoldemPlus2Ids(bits5, h0, h1, false);
    let winWeight = 0;
    let totalWeight = 0;
    for (let i = 0; i < unseen.length; i++) {
      const a = unseen[i]!;
      for (let j = i + 1; j < unseen.length; j++) {
        const b = unseen[j]!;
        const w = postflopBoardContactWeight(
          a,
          b,
          board,
          boardRankMask,
          boardSuitCounts,
          scoreCutoff
        );
        const oppScore = scoreHoldemPlus2Ids(bits5, a, b, false);
        totalWeight += w;
        if (heroScore > oppScore) winWeight += w;
        else if (heroScore === oppScore) winWeight += 0.5 * w;
      }
    }
    return totalWeight > 0 ? winWeight / totalWeight : 0.5;
  }

  // 2. Deterministic heads-up turn enumeration across 15 strided river cards
  if (board.length === 4 && opps === 1) {
    const pairWeights = new Float32Array(unseen.length * unseen.length);
    for (let i = 0; i < unseen.length; i++) {
      const a = unseen[i]!;
      for (let j = i + 1; j < unseen.length; j++) {
        const b = unseen[j]!;
        pairWeights[i * unseen.length + j] = postflopBoardContactWeight(
          a,
          b,
          board,
          boardRankMask,
          boardSuitCounts,
          scoreCutoff
        );
      }
    }

    const strideSeed = holdemDeterministicCardHash(hole, board, opps);
    const strideOffset = Math.floor(((strideSeed >>> 0) / 4294967296) * unseen.length);
    const riverSamples = Math.min(15, unseen.length);
    let winWeight = 0;
    let totalWeight = 0;
    for (let s = 0; s < riverSamples; s++) {
      const rIdx = (strideOffset + Math.floor((s * unseen.length) / riverSamples)) % unseen.length;
      const riverId = unseen[rIdx]!;
      boardIds[4] = riverId;
      const bits5 = packHoldemBoardBits(boardIds, 5);
      const heroScore = scoreHoldemPlus2Ids(bits5, h0, h1, false);
      for (let i = 0; i < unseen.length; i++) {
        if (i === rIdx) continue;
        const a = unseen[i]!;
        const rowBase = i * unseen.length;
        for (let j = i + 1; j < unseen.length; j++) {
          if (j === rIdx) continue;
          const b = unseen[j]!;
          const w = pairWeights[rowBase + j]!;
          const oppScore = scoreHoldemPlus2Ids(bits5, a, b, false);
          totalWeight += w;
          if (heroScore > oppScore) winWeight += w;
          else if (heroScore === oppScore) winWeight += 0.5 * w;
        }
      }
    }
    return totalWeight > 0 ? winWeight / totalWeight : 0.5;
  }

  // 3. Flop (heads-up or multiway) & multiway turn/river: deterministic card-hash trial sequence
  const nextTrialUnit = mulberry32(holdemDeterministicCardHash(hole, board, opps * 97 + 13));
  const needBoard = 5 - board.length;
  const pool = unseen.slice();
  const trials = opps === 1 ? 480 : 400;
  const bits3 = board.length === 3 ? packHoldemBoardBits(boardIds, 3) : null;

  let winWeight = 0;
  let totalWeight = 0;

  for (let t = 0; t < trials; t++) {
    let used = 0;
    for (let k = 0; k < needBoard; k++) {
      const pick = used + Math.floor(nextTrialUnit() * (pool.length - used));
      const tmp = pool[used]!;
      pool[used] = pool[pick]!;
      pool[pick] = tmp;
      boardIds[board.length + k] = pool[used]!;
      used++;
    }

    let handWeight = 1.0;
    for (let o = 0; o < opps; o++) {
      const p1 = used + Math.floor(nextTrialUnit() * (pool.length - used));
      const t1 = pool[used]!;
      pool[used] = pool[p1]!;
      pool[p1] = t1;
      const c1 = pool[used]!;
      used++;

      const p2 = used + Math.floor(nextTrialUnit() * (pool.length - used));
      const t2 = pool[used]!;
      pool[used] = pool[p2]!;
      pool[p2] = t2;
      const c2 = pool[used]!;
      used++;

      handWeight *= postflopBoardContactWeight(
        c1,
        c2,
        board,
        boardRankMask,
        boardSuitCounts,
        scoreCutoff
      );
    }

    let heroScore: number;
    let bestOpp = -1;
    let tieCount = 1;

    if (bits3 !== null && opps === 1) {
      const tCard = boardIds[3]!;
      const rCard = boardIds[4]!;
      heroScore = scoreHoldemPlus4Ids(bits3, tCard, rCard, h0, h1, false);
      bestOpp = scoreHoldemPlus4Ids(
        bits3,
        tCard,
        rCard,
        pool[needBoard]!,
        pool[needBoard + 1]!,
        false
      );
      if (bestOpp === heroScore) tieCount = 2;
    } else {
      const bits5 = packHoldemBoardBits(boardIds, 5);
      heroScore = scoreHoldemPlus2Ids(bits5, h0, h1, false);
      for (let o = 0; o < opps; o++) {
        const os = scoreHoldemPlus2Ids(
          bits5,
          pool[needBoard + 2 * o]!,
          pool[needBoard + 2 * o + 1]!,
          false
        );
        if (os > bestOpp) {
          bestOpp = os;
          tieCount = os === heroScore ? 2 : 1;
        } else if (os === heroScore && bestOpp === heroScore) {
          tieCount++;
        }
      }
    }

    totalWeight += handWeight;
    if (heroScore > bestOpp) {
      winWeight += handWeight;
    } else if (heroScore === bestOpp) {
      winWeight += handWeight / tieCount;
    }
  }

  return totalWeight > 0 ? winWeight / totalWeight : 0.5;
}

function findStreetBettorUserId(
  gs: HorseGameStateV2,
  heroSeat: number,
  street: 'flop' | 'turn' | 'river',
  liveOpps: readonly SeatPlayer[]
): string | null {
  const hist = gs.actionHistory ?? [];
  for (let i = hist.length - 1; i >= 0; i--) {
    const a = hist[i];
    if (!a || a.stage !== street || a.seat === heroSeat) continue;
    if (
      a.action === 'bet' ||
      a.action === 'raise' ||
      (a.action === 'all_in' && ((a.amount ?? 0) > 0 || a.isFullRaise === true))
    ) {
      if (typeof a.userId === 'string' && a.userId.length > 0) return a.userId;
      const found = (gs.players ?? []).find((p) => p.seat === a.seat);
      if (found?.user_id) return found.user_id;
    }
  }
  if (liveOpps.length === 1) return liveOpps[0]?.user_id ?? null;
  return null;
}

function opponentCheckedOopToHeroOnStreet(
  gs: HorseGameStateV2,
  heroSeat: number,
  oppSeat: number,
  street: 'flop' | 'turn' | 'river'
): boolean {
  const checkedOnStreet = (gs.actionHistory ?? []).some(
    (a) => a.stage === street && a.seat === oppSeat && a.action === 'check'
  );
  if (!checkedOnStreet) return false;
  if (gs.dealerSeat !== undefined) {
    return actsAfterOnLaterStreets(gs, heroSeat, oppSeat);
  }
  return true;
}

/**
 * Applies Wave-5 W5C 2-card NLH cash small-bet trap protection and anti-station bluff & bluff-raise
 * restraint. Never converts a standing `'call'` (or calling `'all_in'`) into `'fold'`.
 */
export function applyHoldemSmallBetAndStationDiscipline(
  decision: HorseDecision,
  player: SeatPlayer,
  gs: HorseGameStateV2,
  vi: VariantInfo,
  opts: HorseDecideOpts,
  legalize: (d: HorseDecision) => HorseDecision,
  allowBareTournamentMode = false
): HorseDecision {
  const allInRaises = plo6AllInRaises(decision, player, gs);
  if (decision.action !== 'bet' && decision.action !== 'raise' && !allInRaises) return decision;
  if (!isW4cOptionActive(opts)) return decision;

  try {
    const scopeCheck = isHoldemPostflopScope(player, gs, vi, allowBareTournamentMode);
    if (!scopeCheck.ok) return decision;
    const isTournament = scopeCheck.isTournament;
    const modeKey = isTournament ? 'tournament' : 'cash';
    const statPrefix = isTournament ? 'holdem.tournament' : 'holdem.cash';

    const street = gs.stage as 'flop' | 'turn' | 'river';
    const hole = player.cards!;
    const board = gs.communityCards!;
    const dead = player.knownDeadCards ?? [];

    const heroBet = fin(player.bet) ? Math.max(0, player.bet) : 0;
    const toCall = fin(gs.toCall)
      ? Math.max(0, gs.toCall)
      : Math.max(0, (fin(gs.currentBet) ? gs.currentBet : 0) - heroBet);
    const pot = fin(gs.pot) ? Math.max(0, gs.pot) : 0;
    const stack = fin(player.stack) ? Math.max(0, player.stack) : 0;
    if (!(pot > 0.005) || !(stack > 0.005)) return decision;

    const liveOpps = (gs.players ?? []).filter(
      (p) => p.seat !== player.seat && !p.is_folded && !p.is_sitting_out
    );
    if (liveOpps.length === 0) return decision;

    const atMs = holdemDecisionTimestampOf(gs.actionHistory, opts.decisionTimeMs);
    const foldPrior =
      peopleAverageOf('nlh', modeKey, 'full', 'foldToBet') ?? HOLDEM_CASH_DEFAULT_FOLD_PRIOR;
    const vpipPrior =
      peopleAverageOf('nlh', modeKey, 'full', 'vpip') ?? HOLDEM_CASH_DEFAULT_VPIP_PRIOR;
    const pfrPrior =
      peopleAverageOf('nlh', modeKey, 'full', 'pfr') ?? HOLDEM_CASH_DEFAULT_PFR_PRIOR;
    const xrPrior =
      opponentKnowledgePeoplePrior(`${statPrefix}.checkRaiseRate`) ??
      HOLDEM_CHECK_RAISE_FALLBACK_PRIOR;
    const mindOn = opts.mind !== false;

    const facingBet = toCall > 0.005;

    // =========================================================================
    // PATH A: Opening / Stabbing (`!facingBet`, `decision.action === 'bet'` or opening `'all_in'`)
    // =========================================================================
    if (!facingBet) {
      const isOpeningBet = decision.action === 'bet' && fin(decision.amount) && decision.amount > 0;
      const isOpeningAllIn = decision.action === 'all_in' && stack > 0.005;
      if (!isOpeningBet && !isOpeningAllIn) {
        return decision;
      }
      const betAmount = isOpeningBet ? decision.amount! : stack;
      const betToPot = betAmount / pot;
      const canCheck = !Array.isArray(gs.legalActions) || gs.legalActions.includes('check');

      // Query shared opponent reads across active opponents once.
      let anyStickyStation = false;
      let anyLoosePassiveRiverStation = false;
      let anySharedFoldEvidence = false;
      let anySmallBetTrapExploiter = false;
      let multiwayCombinedFoldProb = 1.0;
      let sumVpip = 0;

      for (const opp of liveOpps) {
        const uid = opp.user_id;
        let oppEffFold = foldPrior;
        let oppVpip = vpipPrior;

        if (mindOn && typeof uid === 'string' && uid.length > 0) {
          const foldRead = decisionOpponentKnowledge(uid, `${statPrefix}.foldToBet`, {
            prior: foldPrior,
            atMs,
          });
          if (foldRead) {
            oppEffFold = foldRead.p;
            if (foldRead.tier !== 'prior' || foldRead.n >= 16) {
              anySharedFoldEvidence = true;
              if (foldRead.p <= HOLDEM_OPEN_STATION_FOLD_TO_BET_MAX) {
                anyStickyStation = true;
              }
            }
          }

          if (betToPot >= HOLDEM_BIG_BET_MIN_TO_POT) {
            const bigFoldRead = decisionOpponentKnowledge(uid, `${statPrefix}.foldToBigBet`, {
              atMs,
            });
            if (bigFoldRead && (bigFoldRead.tier !== 'prior' || bigFoldRead.n >= 12)) {
              anySharedFoldEvidence = true;
              oppEffFold = Math.min(oppEffFold, bigFoldRead.p);
              if (bigFoldRead.p <= HOLDEM_OPEN_STATION_FOLD_TO_BIG_BET_MAX) {
                anyStickyStation = true;
              }
            }
          }

          const vpipRead = decisionOpponentKnowledge(uid, `${statPrefix}.vpip`, {
            prior: vpipPrior,
            atMs,
          });
          if (vpipRead) oppVpip = vpipRead.p;

          if (
            street === 'river' &&
            vpipRead &&
            vpipRead.tier !== 'prior' &&
            (!foldRead || foldRead.tier === 'prior')
          ) {
            const pfrRead = decisionOpponentKnowledge(uid, `${statPrefix}.preflopRaise`, {
              prior: pfrPrior,
              atMs,
            });
            const oppPfr = pfrRead ? pfrRead.p : pfrPrior;
            if (
              vpipRead.p >= HOLDEM_LOOSE_PASSIVE_STATION_MIN_VPIP &&
              vpipRead.p - oppPfr >= HOLDEM_LOOSE_PASSIVE_STATION_MIN_GAP
            ) {
              anyLoosePassiveRiverStation = true;
            }
          }

          // Only uncapped live opponents (`!is_all_in && stack > 0.005`) can raise Hero's small bet.
          const oppUncapped = !opp.is_all_in && fin(opp.stack) && opp.stack > 0.005;
          if (oppUncapped && betToPot <= HOLDEM_SMALL_BET_MAX_TO_POT + 1e-9) {
            const rvsRead = decisionOpponentKnowledge(uid, `${statPrefix}.raiseVsSmallBet`, {
              prior: HOLDEM_SMALL_BET_RAISE_PRIOR,
              atMs,
            });
            if (
              rvsRead &&
              rvsRead.tier !== 'prior' &&
              rvsRead.p >= HOLDEM_SMALL_BET_RAISE_MIN_MULT * HOLDEM_SMALL_BET_RAISE_PRIOR
            ) {
              anySmallBetTrapExploiter = true;
            }
            if (
              !anySmallBetTrapExploiter &&
              opponentCheckedOopToHeroOnStreet(gs, player.seat, opp.seat, street)
            ) {
              const xrRead = decisionOpponentKnowledge(uid, `${statPrefix}.checkRaiseRate`, {
                atMs,
              });
              if (
                xrRead &&
                xrRead.tier !== 'prior' &&
                xrRead.p >=
                  Math.max(HOLDEM_CHECK_RAISE_MIN_RATE, HOLDEM_CHECK_RAISE_MIN_MULT * xrPrior)
              ) {
                anySmallBetTrapExploiter = true;
              }
            }
          }
        }

        multiwayCombinedFoldProb *= clamp(oppEffFold, 0.01, 0.99);
        sumVpip += oppVpip;
      }

      const breakEvenFold = betAmount / (pot + betAmount);
      const multiwayBelowBreakEven =
        mindOn &&
        anySharedFoldEvidence &&
        liveOpps.length >= 2 &&
        multiwayCombinedFoldProb < breakEvenFold;

      const huOpp = liveOpps.length === 1 ? liveOpps[0]! : null;
      const heroInPositionHu =
        huOpp !== null &&
        (gs.dealerSeat !== undefined
          ? actsAfterOnLaterStreets(gs, player.seat, huOpp.seat)
          : false);
      let huOppCheckedStreets = 0;
      let huOppWageredPostflop = false;
      if (huOpp !== null && street === 'river') {
        const checkedStages = new Set<string>();
        for (const a of gs.actionHistory ?? []) {
          if (a.stage !== 'flop' && a.stage !== 'turn' && a.stage !== 'river') continue;
          const isOpp =
            a.seat === huOpp.seat ||
            (typeof a.userId === 'string' && a.userId.length > 0 && a.userId === huOpp.user_id);
          if (!isOpp) continue;
          if (a.action === 'check') checkedStages.add(a.stage);
          else if (
            a.action === 'bet' ||
            a.action === 'raise' ||
            (a.action === 'all_in' && ((a.amount ?? 0) > 0 || a.isFullRaise === true))
          ) {
            huOppWageredPostflop = true;
          }
        }
        huOppCheckedStreets = checkedStages.size;
      }
      const isHuIpCheckedDownPocketPairValue =
        street === 'river' &&
        heroInPositionHu &&
        !huOppWageredPostflop &&
        huOppCheckedStreets >= 2 &&
        hole[0]!.rank === hole[1]!.rank;

      // W8D Fix 4b: On river, low underpairs (`#63937722` `55`), counterfeited / low board-paired
      // `cat === 3` (`#63411382` `6d 3d` on `5-6-3-T-T`), and non-flush pairs on 4-flush rivers
      // (`#63945718` `QQ` on 4-diamond) must never convert showdown equity into an opening bluff
      // (`o.river_bluff_table_bet`), regardless of whether opponent station HUD has matured yet.
      if (street === 'river' && canCheck) {
        const earlyRiverProf = classifyHoldemPostflopHand(hole, board, dead, vi);
        const suitCounts = new Map<string, number>();
        for (const bc of board) suitCounts.set(bc.suit, (suitCounts.get(bc.suit) ?? 0) + 1);
        const isFourFlushRiver = [...suitCounts.values()].some((cnt) => cnt >= 4);
        const isFourFlushNonFlushMadePair =
          isFourFlushRiver && earlyRiverProf.effectiveCat >= 2 && earlyRiverProf.effectiveCat <= 5;
        if (
          earlyRiverProf.isLowUnderpair ||
          earlyRiverProf.isCounterfeitedOrLowBoardPairedTwoPair ||
          isFourFlushNonFlushMadePair
        ) {
          const earlyMeanVpip = sumVpip / liveOpps.length;
          const earlyRiverEq = estimateHoldemPostflopEquity(
            hole,
            board,
            dead,
            liveOpps.length,
            earlyMeanVpip
          );
          const exemptCheckedDownIpPocketValue =
            isHuIpCheckedDownPocketPairValue &&
            !earlyRiverProf.hasFourCardBoardBeatHazard &&
            !isFourFlushRiver &&
            earlyRiverEq >= 0.4;
          if (!exemptCheckedDownIpPocketValue && earlyRiverEq < 0.52) {
            const checked: HorseDecision = { ...decision, action: 'check' };
            delete checked.amount;
            return legalize(checked);
          }
        }
      }

      if (
        !anyStickyStation &&
        !anyLoosePassiveRiverStation &&
        !multiwayBelowBreakEven &&
        !anySmallBetTrapExploiter
      ) {
        return decision;
      }

      const profile = classifyHoldemPostflopHand(hole, board, dead, vi);
      const meanVpip = sumVpip / liveOpps.length;
      const equity = estimateHoldemPostflopEquity(hole, board, dead, liveOpps.length, meanVpip);

      // 2a. Pure-air opening bluff / stab restraint (`cat === 1`, `equity < 0.32`, `outs < 6`),
      //     river low-equity (`< 0.28`) low underpairs (`cat === 2`) & counterfeited board-paired
      //     `cat === 3` bluffs (`#63411382`), and zero-blocker river air vs loose-passive VPIP-PFR stations
      const isPureAirBluff =
        profile.effectiveCat === 1 &&
        equity < HOLDEM_OPEN_PURE_AIR_MAX_EQ &&
        profile.cleanOuts < HOLDEM_PURE_AIR_MAX_OUTS;
      const isRiverLowPairOrCounterfeitedBluff =
        street === 'river' &&
        equity < HOLDEM_RIVER_LOW_PAIR_BLUFF_MAX_EQ &&
        (profile.isLowUnderpair || profile.isCounterfeitedOrLowBoardPairedTwoPair);
      const isZeroBlockerRiverAirVsLoosePassive =
        street === 'river' &&
        anyLoosePassiveRiverStation &&
        (isPureAirBluff || isRiverLowPairOrCounterfeitedBluff) &&
        !hasRiverAirBlocker(hole, board);

      if (
        canCheck &&
        (((anyStickyStation || multiwayBelowBreakEven) &&
          (isPureAirBluff || isRiverLowPairOrCounterfeitedBluff)) ||
          isZeroBlockerRiverAirVsLoosePassive)
      ) {
        const checked: HorseDecision = { ...decision, action: 'check' };
        delete checked.amount;
        return legalize(checked);
      }

      // 1. Small-bet (`betToPot <= 0.38`) raise & check-raise trap protection
      if (anySmallBetTrapExploiter && betToPot <= HOLDEM_SMALL_BET_MAX_TO_POT + 1e-9) {
        // 1b. Multiway-scaled Strong Polarized Value (`0.68` HU / `0.56` 3-way / `0.50` 4+ way),
        //     top-of-range made value (`TwoPair+ / Overpair / TopPair Q+` clearing `0.62` HU / `0.54` MW,
        //     fixing `#64170810` `AcQd` TPTK on `7s Qh 7h`), or High-Equity Combo Draw (`outs >= 9`, `equity >= 0.38`)
        const strongValMinEq =
          liveOpps.length === 1
            ? HOLDEM_SMALL_BET_STRONG_VALUE_MIN_EQ
            : liveOpps.length === 2
              ? 0.56
              : 0.5;
        const topRangeMadeMinEq = liveOpps.length === 1 ? 0.62 : 0.54;
        const isTopRangeMadeCandidate =
          !profile.hasFourCardBoardBeatHazard &&
          (profile.isGenuineTwoPairPlus ||
            profile.isOverpair ||
            (profile.isTopPair && profile.maxHoleRank >= 12));
        const topRangeHuEq =
          isTopRangeMadeCandidate && liveOpps.length >= 2
            ? estimateHoldemPostflopEquity(hole, board, dead, 1, meanVpip)
            : equity;
        const isPolarValue =
          (!profile.hasFourCardBoardBeatHazard && equity >= strongValMinEq) ||
          (isTopRangeMadeCandidate && (equity >= topRangeMadeMinEq || topRangeHuEq >= 0.62));
        const isComboDraw =
          profile.cleanOuts >= HOLDEM_COMBO_DRAW_MIN_OUTS &&
          equity >= HOLDEM_SMALL_BET_COMBO_DRAW_MIN_EQ;

        if (isPolarValue || isComboDraw) {
          if (betAmount >= stack - 0.005) return decision;
          const targetFrac = holdemPolarizedUpsizeFraction(hole, board);
          const minBet = Math.max(
            fin(gs.minRaiseTo) ? gs.minRaiseTo : 0,
            fin(gs.minRaise) ? gs.minRaise : 0,
            fin(gs.bigBlind) ? gs.bigBlind : 0,
            0.01
          );
          const maxBet = fin(gs.maxRaiseTo) ? Math.min(stack, gs.maxRaiseTo) : stack;
          if (maxBet >= minBet) {
            const chipStep = fin(gs.bigBlind) && gs.bigBlind >= 1 ? 1 : 0.01;
            const snapped = round2(Math.round((pot * targetFrac) / chipStep) * chipStep);
            const clamped = round2(clamp(snapped, minBet, maxBet));
            if (clamped > betAmount + 0.005) {
              const canAllIn =
                !Array.isArray(gs.legalActions) || gs.legalActions.includes('all_in');
              const proposed: HorseDecision =
                clamped >= stack - 0.005 && canAllIn
                  ? { ...decision, action: 'all_in', amount: undefined }
                  : { ...decision, action: 'bet', amount: clamped };
              if (proposed.action === 'all_in') delete proposed.amount;
              const legal = legalize(proposed);
              if (legal.action === 'bet' || legal.action === 'all_in') {
                return legal;
              }
            }
          }
          return decision;
        }

        const isProtectedMadeValue =
          !profile.hasFourCardBoardBeatHazard &&
          (profile.isGenuineTwoPairPlus ||
            profile.isOverpair ||
            (profile.isTopPair && (profile.maxHoleRank >= 11 || equity >= 0.54)) ||
            (street === 'river' &&
              heroInPositionHu &&
              !huOppWageredPostflop &&
              huOppCheckedStreets >= 2 &&
              profile.effectiveCat >= 2 &&
              (equity >= 0.6 || (isHuIpCheckedDownPocketPairValue && equity >= 0.4))));

        // 1a. Vulnerable Medium Showdown Value (`0.46 <= equity < strongValMinEq` without nut redraw or
        //     top-range value protection) or Low-Equity Air (`equity < 0.34` and `outs < 6`)
        const isVulnerableMediumValue =
          !profile.hasNutRedraw &&
          !isProtectedMadeValue &&
          ((equity >= HOLDEM_SMALL_BET_MEDIUM_VALUE_MIN_EQ && equity < strongValMinEq) ||
            (profile.effectiveCat === 2 &&
              equity < strongValMinEq &&
              profile.cleanOuts < HOLDEM_PURE_AIR_MAX_OUTS));
        const isLowEquityAir =
          !isProtectedMadeValue &&
          equity < HOLDEM_SMALL_BET_LOW_AIR_MAX_EQ &&
          profile.cleanOuts < HOLDEM_PURE_AIR_MAX_OUTS;

        if (canCheck && (isVulnerableMediumValue || isLowEquityAir)) {
          const checked: HorseDecision = { ...decision, action: 'check' };
          delete checked.amount;
          return legalize(checked);
        }
      }

      return decision;
    }

    // =========================================================================
    // PATH B: Facing a Bet (`facingBet`, `decision.action === 'raise'` or raising `'all_in'`)
    // =========================================================================
    if (decision.action !== 'raise' && !allInRaises) return decision;

    const profile = classifyHoldemPostflopHand(hole, board, dead, vi);
    const paid = Math.min(toCall, stack);
    const potOdds = paid / (pot + paid);
    const potBeforeBet = Math.max(pot - toCall, 1e-9);
    const betPotFrac = toCall / potBeforeBet;
    const canCall = !Array.isArray(gs.legalActions) || gs.legalActions.includes('call');
    const canFold = !Array.isArray(gs.legalActions) || gs.legalActions.includes('fold');

    // W8D Fix 5d: Multiway (`liveOpps.length >= 2`) `f.semibluff_raise` facing `>= 65%` pot c-bets
    // (`#63931678`) with `< 12` clean outs -> downgrade raise to `call`, and veto spewy multiway
    // weak pocket/board-paired check-raises (`drawOuts < 5 && eq < 0.42`, `#63931206` `44` on `Q-Q-2` 3-way).
    if (liveOpps.length >= 2) {
      if (
        (street === 'flop' || street === 'turn') &&
        betPotFrac >= HOLDEM_MW_SEMIBLUFF_CBET_MIN_POT_FRAC - 1e-9 &&
        !profile.isGenuineTwoPairPlus &&
        !profile.isOverpair &&
        !profile.isTopPair &&
        profile.cleanOuts >= HOLDEM_WEAK_PAIR_BLUFF_RAISE_MAX_OUTS &&
        profile.cleanOuts < HOLDEM_MW_SEMIBLUFF_RAISE_MIN_OUTS
      ) {
        if (paid >= stack - 0.005) {
          const allInCall: HorseDecision = { ...decision, action: 'all_in' };
          delete allInCall.amount;
          return legalize(allInCall);
        }
        if (canCall) {
          return legalize({ ...decision, action: 'call', amount: round2(paid) });
        }
      }

      if (
        profile.isWeakPocketOrBoardPairedPair &&
        profile.cleanOuts < HOLDEM_WEAK_PAIR_BLUFF_RAISE_MAX_OUTS
      ) {
        let sumOppVpip = 0;
        for (const opp of liveOpps) {
          const vRead =
            mindOn && opp.user_id
              ? decisionOpponentKnowledge(opp.user_id, `${statPrefix}.vpip`, {
                  prior: vpipPrior,
                  atMs,
                })
              : null;
          sumOppVpip += vRead ? vRead.p : vpipPrior;
        }
        const mwRangeShare = clamp((sumOppVpip / liveOpps.length) * 0.85, 0.16, 0.78);
        const mwEq = estimateHoldemPostflopEquity(hole, board, dead, liveOpps.length, mwRangeShare);
        if (mwEq < HOLDEM_WEAK_PAIR_BLUFF_RAISE_MAX_EQ) {
          if (potOdds <= 0.15 && canCall) {
            return legalize({ ...decision, action: 'call', amount: round2(paid) });
          }
          if (canFold) {
            const folded: HorseDecision = { ...decision, action: 'fold' };
            delete folded.amount;
            return legalize(folded);
          }
        }
      }
    }

    // Never touch strong made hands (two-pair+, sets, straights, flushes, full houses) or >= 9-out combo draws.
    if (profile.cleanOuts >= HOLDEM_COMBO_DRAW_MIN_OUTS) return decision;
    const isWeakPairLowOutsCandidate =
      profile.isWeakPocketOrBoardPairedPair &&
      profile.cleanOuts < HOLDEM_WEAK_PAIR_BLUFF_RAISE_MAX_OUTS;
    if (
      profile.effectiveCat >= 2 &&
      !profile.pairedBoardNonAceHigh &&
      !isWeakPairLowOutsCandidate
    ) {
      return decision;
    }

    const bettorId = findStreetBettorUserId(gs, player.seat, street, liveOpps);
    let stickyBettor = false;
    let bettorVpip = vpipPrior;

    if (mindOn && bettorId) {
      const foldRead = decisionOpponentKnowledge(bettorId, `${statPrefix}.foldToBet`, {
        prior: foldPrior,
        atMs,
      });
      if (
        foldRead &&
        (foldRead.tier !== 'prior' || foldRead.n >= 16) &&
        foldRead.p <= HOLDEM_BLUFF_RAISE_STATION_FOLD_MAX
      ) {
        stickyBettor = true;
      }
      const bigFoldRead = decisionOpponentKnowledge(bettorId, `${statPrefix}.foldToBigBet`, {
        atMs,
      });
      if (
        bigFoldRead &&
        (bigFoldRead.tier !== 'prior' || bigFoldRead.n >= 12) &&
        bigFoldRead.p <= HOLDEM_BLUFF_RAISE_STATION_BIG_FOLD_MAX
      ) {
        stickyBettor = true;
      }
      const vpipRead = decisionOpponentKnowledge(bettorId, `${statPrefix}.vpip`, {
        prior: vpipPrior,
        atMs,
      });
      if (vpipRead) bettorVpip = vpipRead.p;
    }

    // Strictly require an actual measured shared-memory sticky-caller read (`tier !== 'prior'`) on
    // the bettor; unread / default-prior opponents stay 100% untouched.
    if (!stickyBettor) return decision;

    // Condition equity against the bettor's tightened betting sub-range of their VPIP.
    const bettorRangeShare = clamp(bettorVpip * 0.85, 0.16, 0.78);
    const equity = estimateHoldemPostflopEquity(hole, board, dead, 1, bettorRangeShare);

    const pairedTurnOrRiverNonAceLowOuts =
      profile.pairedBoardNonAceHigh &&
      (street === 'turn' || street === 'river') &&
      profile.cleanOuts < HOLDEM_BLUFF_RAISE_CALL_MIN_OUTS;

    const qualifiesBluffRaise =
      (profile.effectiveCat === 1 &&
        equity < HOLDEM_BLUFF_RAISE_MAX_EQ &&
        profile.cleanOuts < HOLDEM_COMBO_DRAW_MIN_OUTS) ||
      pairedTurnOrRiverNonAceLowOuts ||
      (isWeakPairLowOutsCandidate && equity < HOLDEM_WEAK_PAIR_BLUFF_RAISE_MAX_EQ);

    if (!qualifiesBluffRaise) return decision;

    // Convert to `call` ONLY if `outs >= 8` (e.g. 8-out OESD) and direct pot odds pass.
    if (profile.cleanOuts >= HOLDEM_BLUFF_RAISE_CALL_MIN_OUTS && equity >= potOdds && canCall) {
      if (paid >= stack - 0.005) {
        const allInCall: HorseDecision = { ...decision, action: 'all_in' };
        delete allInCall.amount;
        return legalize(allInCall);
      }
      return legalize({ ...decision, action: 'call', amount: round2(paid) });
    }

    if (canFold) {
      const folded: HorseDecision = { ...decision, action: 'fold' };
      delete folded.amount;
      return legalize(folded);
    }

    return decision;
  } catch {
    return decision;
  }
}
