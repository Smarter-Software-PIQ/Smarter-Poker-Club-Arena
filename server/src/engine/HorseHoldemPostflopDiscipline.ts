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
import { holdemPreflopScore, nlhNutStatus, scoreHoldem, type VariantInfo } from './HorseEval.js';
import {
  holdemDecisionTimestampOf,
  holdemSharedAggressorExpansionOf,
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
/** Minimum raise-to-bet ratio (`>= 2.8x`) classifying a large postflop raise when `potOdds >= 0.24`. */
export const NLH_RAISE_WAR_MIN_RATIO = 2.8;
/** Minimum pot-odds floor (`>= 0.24`) paired with `NLH_RAISE_WAR_MIN_RATIO` for non-25bb raise-wars. */
export const NLH_RAISE_WAR_MIN_POT_ODDS = 0.24;
/** Minimum clean straight/flush draw outs (`>= 7`) required for bare 1-pair to continue against a big raise-war. */
export const NLH_RAISE_WAR_REDRAW_OUTS_MIN = 7;
/** Prior-ratio multiplier (`>= 1.8x`) on `holdem.cash.checkRaiseRate` qualifying a verified bluff check-raiser. */
export const NLH_HYPER_AGGRO_XR_PRIOR_MULT = 1.8;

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

/** Minimum turn barrel/probe pot fraction (`>= 0.40`) triggering weak-pair range-contraction discipline. */
export const NLH_TURN_WEAK_PAIR_MIN_POT_FRAC = 0.4;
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

/** Minimum deterministic equity (`>= 0.74`) required to convert a turn-IP / river `Two-Pair+` check into a value bet. */
export const NLH_TWO_PAIR_PLUS_VALUE_MIN_EQ = 0.74;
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
  readonly bb: number;
  readonly heroBet: number;
  readonly stack: number;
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
  readonly heroStreetInvested: number;
  readonly heroWasRaisedOnStreet: boolean;
  readonly oppRaisedPriorPostflopStreet: boolean;
  readonly priorStreetCheckedThrough: boolean;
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

  const priorStreet = street === 'river' ? 'turn' : street === 'turn' ? 'flop' : null;
  let priorStreetActions = 0;
  let priorStreetWagers = 0;

  for (const a of hist) {
    const isWager =
      a.action === 'bet' ||
      a.action === 'raise' ||
      (a.action === 'all_in' && ((a.amount ?? 0) > 0 || a.isFullRaise !== undefined));
    const isRaiseAction = a.action === 'raise' || (a.action === 'all_in' && a.isFullRaise === true);
    const isHero =
      (typeof a.userId === 'string' && a.userId.length > 0 && a.userId === player.user_id) ||
      a.seat === player.seat;

    if (a.stage === 'preflop') {
      if (isRaiseAction || (a.action === 'all_in' && (a.amount ?? 0) > bb + 0.005)) {
        preflopRaises++;
        lastPreflopRaiserIsOpp = !isHero;
      }
      continue;
    }

    if (priorStreet !== null && a.stage === priorStreet) {
      priorStreetActions++;
      if (isWager) priorStreetWagers++;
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

  const inPosition = liveOpps.every((o) => actsAfterOnLaterStreets(gs, player.seat, o.seat));
  const oppReraisedPreflop = preflopRaises >= 2 && lastPreflopRaiserIsOpp;
  const priorStreetCheckedThrough =
    priorStreet !== null && priorStreetActions >= 2 && priorStreetWagers === 0;

  return {
    street,
    hole: [player.cards[0]!, player.cards[1]!],
    board,
    deadCards: player.knownDeadCards ?? [],
    liveOpps,
    inPosition,
    bb,
    heroBet,
    stack,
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
    heroStreetInvested,
    heroWasRaisedOnStreet,
    oppRaisedPriorPostflopStreet,
    priorStreetCheckedThrough,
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
  readonly isBareOnePairOrBoardPairedOnePair: boolean;
  readonly isDoublePairedBoardOnlyQueenOrWorse: boolean;
  readonly isTurnWeakPairBelowMiddle: boolean;
  readonly isTopPairGoodKickerPlus: boolean;
  readonly isGenuineTwoPairPlus: boolean;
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
  let isDoublePairedBoardOnlyQueenOrWorse = false;
  if (doublePairedBoard && cat === 3) {
    const hiBoardPair = boardPairRanks[0]!;
    const loBoardPair = boardPairRanks[1]!;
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
    if (!hasHigherOwnPair && heroHi <= 12) {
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

  // Weak pair on turn (`cat === 2` strictly below middle/2nd board rank, or board-only pair)
  const isTurnWeakPairBelowMiddle =
    board.length === 4 &&
    cat === 2 &&
    ((!pairedBoard && heroOwnPairRank > 0 && heroOwnPairRank < secondBoardRank) ||
      (pairedBoard && heroOwnPairRank === 0 && heroHi < 14));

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
        const pocketPairPlusBoardPair = isPocketPair && h0 !== boardPair;
        isGenuineTwoPairPlus = pairsTwoDistinctAboveBoardPair || pocketPairPlusBoardPair;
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
    isBareOnePairOrBoardPairedOnePair,
    isDoublePairedBoardOnlyQueenOrWorse,
    isTurnWeakPairBelowMiddle,
    isTopPairGoodKickerPlus,
    isGenuineTwoPairPlus,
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

function isVerifiedHyperAggroPostflopRaiser(
  opponentId: string | null,
  atMs: number,
  mindOn: boolean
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
  if (!xrRead || xrRead.tier === 'prior') return false;
  const polarDiscount =
    bigBetRead && bigBetRead.tier !== 'prior' && bigBetRead.p >= bigBetPrior * 1.35 ? 1.05 : 1.0;
  return xrRead.p >= xrPrior * NLH_HYPER_AGGRO_XR_PRIOR_MULT * polarDiscount;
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

function isLargePostflopRaiseWar(spot: HoldemCashPostflopSpot): boolean {
  if (!spot.facingBet) return false;
  const isPostflopRaise = spot.heroWasRaisedOnStreet || spot.streetWagers >= 2;
  if (!isPostflopRaise) return false;
  return (
    (spot.incCallBb >= NLH_RAISE_WAR_MIN_CALL_BB && spot.potOdds > TOKEN_CALL_PRICE) ||
    (spot.raiseToBetRatio >= NLH_RAISE_WAR_MIN_RATIO && spot.potOdds >= NLH_RAISE_WAR_MIN_POT_ODDS)
  );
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

    // Tiny-bet line: never block a genuine <= 0.15 token call outside the priced chop illusion above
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

    // 1B: Deep postflop raise-war with bare 1-pair / board-paired 1-pair (`outs < 7`)
    if (
      isLargePostflopRaiseWar(spot) &&
      cls.isBareOnePairOrBoardPairedOnePair &&
      cls.cleanDrawOuts < NLH_RAISE_WAR_REDRAW_OUTS_MIN &&
      !isVerifiedHyperAggroPostflopRaiser(spot.aggressorUserId, spot.atMs, mindOn)
    ) {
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
  legalize: (d: HorseDecision) => HorseDecision
): HorseDecision {
  if (!isW4cOptionActive(opts)) return decision;
  try {
    const spot = parseHoldemCashPostflopSpot(player, gs, vi, opts);
    if (!spot) return decision;

    const cls = classifyHoldemPostflopHand(spot.hole, spot.board, spot.deadCards, vi);
    const mindOn = opts.mind !== false;

    // -------------------------------------------------------------------------
    // BRANCH A: NOT FACING A WAGER (`toCall === 0`) — Repair 4a Two-Pair+ Value
    // -------------------------------------------------------------------------
    if (!spot.facingBet) {
      if (decision.action !== 'check') return decision;
      const eligibleStreetAndPos =
        spot.street === 'river' || (spot.street === 'turn' && spot.inPosition);
      if (!eligibleStreetAndPos) return decision;
      if (!(spot.maxOppBehind > 0.005)) return decision;
      if (
        Array.isArray(gs.legalActions) &&
        !gs.legalActions.includes('bet') &&
        !gs.legalActions.includes('all_in')
      ) {
        return decision;
      }
      if (!cls.isGenuineTwoPairPlus || cls.hasFourCardBoardBeatHazard) return decision;

      const eq = computeDeterministicHoldemRangeEquity(
        spot.hole,
        spot.board,
        spot.deadCards,
        spot.liveOpps.length,
        0.42,
        false
      );
      if (eq < NLH_TWO_PAIR_PLUS_VALUE_MIN_EQ) return decision;

      const sticky = hasVerifiedStickyCaller(spot.liveOpps, spot.atMs, mindOn);
      const u = holdemSpotHashUnit(spot.hole, spot.board, spot.street, spot.pot, 0, 0x4a01);
      const minFrac = sticky ? NLH_VALUE_BET_STICKY_MIN_FRAC : NLH_VALUE_BET_STD_MIN_FRAC;
      const maxFrac = sticky ? NLH_VALUE_BET_STICKY_MAX_FRAC : NLH_VALUE_BET_STD_MAX_FRAC;
      const frac = minFrac + (maxFrac - minFrac) * u;
      const rawAmt = round2(spot.pot * frac);
      if (!(rawAmt > 0.005)) return decision;

      const proposed: HorseDecision =
        rawAmt >= spot.stack - 0.005
          ? { ...decision, action: 'all_in', amount: undefined }
          : { ...decision, action: 'bet', amount: rawAmt };
      if (proposed.action === 'all_in') delete proposed.amount;
      const legal = legalize(proposed);
      return legal.action === 'bet' || legal.action === 'all_in' ? legal : decision;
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
    if (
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
    if (workingIsCall) {
      if (spot.potOdds <= TOKEN_CALL_PRICE) {
        return workingDecision;
      }

      // Repair 1B: Deep postflop check-raise / raise-shove call-off guard (#63670036, #63870949)
      if (
        isLargePostflopRaiseWar(spot) &&
        cls.isBareOnePairOrBoardPairedOnePair &&
        cls.cleanDrawOuts < NLH_RAISE_WAR_REDRAW_OUTS_MIN
      ) {
        if (!isVerifiedHyperAggroPostflopRaiser(spot.aggressorUserId, spot.atMs, mindOn)) {
          return buildFoldDecision(workingDecision);
        }
      }

      // Repair 2a: Bare unpaired `Ace-high` / `air` (`cat === 1`, `< 6` clean draw outs) facing >= 33% bet
      if (
        cls.cat === 1 &&
        cls.cleanDrawOuts < NLH_BARE_HIGH_CARD_MIN_CLEAN_OUTS &&
        spot.potFrac >= NLH_BARE_HIGH_CARD_MIN_POT_FRAC &&
        spot.potOdds >= NLH_BARE_HIGH_CARD_MIN_POT_ODDS
      ) {
        const allowNarrowHuIpFlopFloat =
          spot.street === 'flop' &&
          spot.liveOpps.length === 1 &&
          spot.inPosition &&
          !spot.oppReraisedPreflop &&
          spot.preflopRaises <= 1 &&
          spot.streetWagers <= 1 &&
          spot.potFrac < NLH_HU_IP_FLOAT_MAX_POT_FRAC &&
          cls.hasAceHighNutBdfdAndGutshot &&
          isVerifiedHighFreqCbettor(spot.aggressorUserId, spot.atMs, mindOn);
        if (!allowNarrowHuIpFlopFloat) {
          return buildFoldDecision(workingDecision);
        }
      }

      // Repair 2c: Turn `>= 40%` pot barrel/probe with weak pair (`cat === 2` below middle card, `< 5` outs)
      if (
        spot.street === 'turn' &&
        spot.potFrac >= NLH_TURN_WEAK_PAIR_MIN_POT_FRAC &&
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
          if (turnEq - NLH_TURN_WEAK_PAIR_CONTRACTION < spot.potOdds + 0.03) {
            return buildFoldDecision(workingDecision);
          }
        }
      }

      // Repair 4b: River `<= 0.66` pot single lead facing-bet `Straight+ / Full House+` value raise
      if (
        workingDecision.action === 'call' &&
        spot.street === 'river' &&
        spot.streetWagers <= 1 &&
        !spot.heroWasRaisedOnStreet &&
        spot.potFrac > 0 &&
        spot.potFrac <= NLH_RIVER_VALUE_RAISE_MAX_POT_FRAC + 1e-9 &&
        spot.stack > spot.rawToCall + 0.005 &&
        spot.maxOppBehind > 0.005 &&
        (!Array.isArray(gs.legalActions) ||
          gs.legalActions.includes('raise') ||
          gs.legalActions.includes('all_in')) &&
        cls.isUndominatedRiverStraightOrBetter &&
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
        if (riverEq >= NLH_RIVER_VALUE_RAISE_MIN_EQ) {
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
    // Repair 3: Relieve Single-Bet Postflop Over-Folding With Top Pair+ & 8+-Out Draws
    // Stand aside on HU river single bets (owned by holdemRiverFacingBetPriorIsPeopleMeasured /
    // holdemRiverFacingBetMarginIsPeopleMeanError) and HU checked-flop turn single bets
    // (owned by holdemTurnFacingBetAfterCheckedFlopIsPeoplePriced).
    // -------------------------------------------------------------------------
    const ownedByDedicatedHuSingleBetPricer =
      spot.liveOpps.length === 1 &&
      (spot.street === 'river' || (spot.street === 'turn' && spot.priorStreetCheckedThrough));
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
      !cls.hasFourCardBoardBeatHazard
    ) {
      const qualifiesHand =
        cls.isTopPairGoodKickerPlus ||
        ((spot.street === 'flop' || spot.street === 'turn') &&
          cls.strongCleanDrawOuts >= NLH_SINGLE_BET_RELIEF_MIN_DRAW_OUTS);
      if (qualifiesHand) {
        const aggrWidth =
          mindOn && spot.aggressorUserId
            ? holdemSharedAggressorExpansionOf(spot.aggressorUserId, spot.atMs, false)
            : 1.0;
        if (aggrWidth >= NLH_SINGLE_BET_RELIEF_MIN_AGGR_WIDTH) {
          const isDelayedProbe = spot.priorStreetCheckedThrough;
          const rangeFloor = isDelayedProbe ? 0.44 : spot.street === 'flop' ? 0.46 : 0.5;
          const heroEq = computeDeterministicHoldemRangeEquity(
            spot.hole,
            spot.board,
            spot.deadCards,
            spot.liveOpps.length,
            rangeFloor,
            spot.street === 'turn' && !isDelayedProbe
          );
          const margin = isDelayedProbe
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
