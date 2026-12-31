/**
 * Item 18 phantom draw-odds source fix, two-street OOP turn barrel-pressure reserve,
 * and geometric turn nut-value sizing (`HorseTwoStreetPlanAndDrawOdds.ts`).
 *
 * 1. Phantom Draw-Odds Fix (Fix-List Item 18):
 *    `hasPhysicalImpliedDraw(!isOmaha, ...)` previously returned `true` unconditionally for all
 *    non-Omaha games, paying +0.04/+0.06 implied draw-odds bonus even when `outs === 0` (zero
 *    flush/straight draw outs or dead turn cards blocking all outs), and Omaha draw checks did
 *    not verify unseen physical outs after removing `knownDeadCards`.
 *    `countPhysicalPostflopDrawOuts` and `computePostflopImpliedDrawBonus` guarantee `0` draw-odds
 *    bonus whenever `street === 'river'` (`board.length >= 5`) or unseen physical draw `outs === 0`.
 *
 * 2. Two-Street OOP Turn Barrel-Pressure Reserve:
 *    When Hero is OOP on the turn (`!inPosition`) with deep remaining stacks (`sprAfterCall >= 1.1`),
 *    holding a pure 1-pair / bare bluff-catcher (`outs <= 2`, single-street margin above pot odds /
 *    call bar `< 0.04`), facing a shared-memory opponent (`decisionOpponentKnowledge`, `tier !== 'prior'`)
 *    with verified elevated barrel/aggression frequency (`betWhenCheckedTo` or `aggressorWidth`),
 *    deducts a bounded river-continuation pressure reserve in `[0.03, 0.05]`.
 *
 * 3. Geometric Turn Nut-Value Sizing:
 *    When Hero bets nut value on the turn (`toCall === 0`, `decision.action === 'bet'`) and standard
 *    sizing would leave an awkward river stub (`0.12 <= nextStreetSpr < 0.35`), resizes deterministically
 *    either to a smooth 2-street geometric split (`g = (sqrt(1 + 2 * spr) - 1) / 2` when `spr >= 0.945`,
 *    leaving `nextStreetSpr >= 0.35`) or to clean turn commitment (`effStack` when `spr < 0.945`,
 *    leaving `nextStreetSpr === 0`).
 *
 * Pure, deterministic, identity-blind, zero `fastRandom()`, zero `Math.random()`, zero `Date.now()`.
 */
import type { Card, HorseDecision, SeatPlayer } from '../types.js';
import {
  nlhNutStatus,
  omahaNutStatus,
  scoreHoldem,
  scoreOmahaHiPartial,
  variantInfo,
  type OmahaDrawInfo,
  type VariantInfo,
} from './HorseEval.js';
import {
  holdemDecisionTimestampOf,
  holdemSharedAggressorExpansionOf,
} from './HorseHoldemSharedAggressorWidth.js';
import type { HorseGameStateV2 } from './HorseLogic.js';
import { isFourFlushOrFourStraightBoard } from './HorseSmallProbeValueRaise.js';
import { hasPhysicalImpliedDraw } from './HorseOmahaImpliedDraw.js';
import { omahaNutClassNow } from './HorseOmahaMadeHandDefense.js';
import {
  omahaBettorUserIdOf,
  omahaDecisionTimestampOf,
  omahaSharedAggressorExpansionOf,
} from './HorseOmahaSharedAggressorWidth.js';
import { peopleAverageOf } from './HorseOpponentPeopleAverages.js';
import { actsAfterOnLaterStreets } from './HorseSeatRoles.js';
import { RANKS, SUITS } from './PokerEngine.js';
import { OPPONENT_KNOWLEDGE_PEOPLE_PRIORS } from './opponentKnowledge/OpponentKnowledge.js';
import { decisionOpponentKnowledge } from './opponentKnowledge/decisionOpponentKnowledge.js';

/** Standard pre-river implied-odds draw bonus when real unseen draw outs > 0. */
export const IMPLIED_DRAW_BASE_BONUS = 0.04;
/** Additional Short Deck draw completion credit when real unseen draw outs > 0. */
export const IMPLIED_DRAW_SHORT_DECK_EXTRA = 0.02;
/** Minimum base equity required before crediting pre-river implied draw odds. */
export const IMPLIED_DRAW_MIN_EQUITY = 0.25;

/** Minimum post-call stack-to-pot ratio (`sprAfterCall >= 1.1`) where river barrel pressure applies. */
export const OOP_TURN_RESERVE_MIN_SPR_AFTER_CALL = 1.1;
/** Maximum single-street equity margin (`< 0.04`) above call threshold for thin OOP bluff-catchers. */
export const OOP_TURN_RESERVE_MAX_MARGIN = 0.04;
/** Minimum two-street OOP river-continuation pressure reserve. */
export const OOP_TURN_RESERVE_MIN = 0.03;
/** Maximum baseline two-street OOP river-continuation pressure reserve. */
export const OOP_TURN_RESERVE_MAX = 0.05;
/** Hard upper clamp (`0.06`) when NLH cash IP turn aggressor also exhibits polar `bigBetShare`. */
export const OOP_TURN_RESERVE_AMPLIFIED_MAX = 0.06;
/** Minimum `bigBetShare` ratio (`>= 1.35x` prior) adding `+0.01` OOP turn reserve in NLH cash. */
export const OOP_TURN_BIG_BET_SHARE_AMPLIFY_RATIO = 1.35;
/** Additional OOP turn barrel-pressure reserve (`+0.01`) against verified polar `bigBetShare` IP aggressors. */
export const OOP_TURN_BIG_BET_SHARE_BONUS = 0.01;
/** Minimum ratio (`>= 1.18x`) of shared `betWhenCheckedTo` or aggressor width above baseline to trigger reserve. */
export const OOP_TURN_RESERVE_ELEVATED_BARREL_RATIO = 1.18;
/** Default Hold'em `betWhenCheckedTo` prior when people table cell is absent. */
export const OOP_TURN_DEFAULT_BET_CHECKED_PRIOR_NLH = 0.36;
/** Default Omaha `betWhenCheckedTo` prior when people table cell is absent. */
export const OOP_TURN_DEFAULT_BET_CHECKED_PRIOR_OMAHA = 0.34;

/** Lower bound of awkward river stub SPR (`0.12 <= nextStreetSpr < 0.35`). */
export const TURN_GEOM_STUB_SPR_MIN = 0.12;
/** Upper bound of awkward river stub SPR (`0.12 <= nextStreetSpr < 0.35`). */
export const TURN_GEOM_STUB_SPR_MAX = 0.35;
/** Turn SPR (`2 * 0.35^2 + 2 * 0.35 = 0.945`) above which 2-street geometric split yields `g >= 0.35`. */
export const TURN_GEOM_TWO_STREET_MIN_SPR = 0.945;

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

const fin = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
const round2 = (n: number): number => Math.round(n * 100) / 100;
const clamp01 = (x: number): number => Math.min(1, Math.max(0, x));
const cardKey = (c: Card): string => `${c.rank}:${c.suit}`;

/**
 * Counts exact unseen physical draw outs (`straight` or `flush` completion outs using Hero's hole
 * cards, plus qualifying nut-low draw outs in Hi-Lo) after excluding `hole`, `board`, and `deadCards`.
 * Always returns `0` on the river (`board.length >= 5`) or when all draw cards are dead.
 */
export function countPhysicalPostflopDrawOuts(
  hole: readonly Card[],
  board: readonly Card[],
  deadCards: readonly Card[],
  vi: VariantInfo
): number {
  if (!Array.isArray(hole) || !Array.isArray(board)) return 0;
  if (hole.length < 2 || board.length < 3 || board.length >= 5) return 0;

  const removed = new Set<string>();
  for (const c of hole) if (c) removed.add(cardKey(c));
  for (const c of board) if (c) removed.add(cardKey(c));
  if (Array.isArray(deadCards)) {
    for (const c of deadCards) if (c) removed.add(cardKey(c));
  }

  if (!vi.isOmaha) {
    const shortDeck = vi.isShortDeck === true;
    const curScore = scoreHoldem([...hole, ...board], hole.length + board.length, shortDeck);
    const curCat = Math.floor(curScore / 0x100000);
    const holeSuits = new Set(hole.map((c) => c.suit));

    let outs = 0;
    for (const rank of RANKS) {
      if (shortDeck && (RANK_VAL[rank] ?? 0) < 6) continue;
      for (const suit of SUITS) {
        if (removed.has(`${rank}:${suit}`)) continue;
        const nextCard: Card = { rank, suit };
        const extBoard = [...board, nextCard];
        const nextHeroScore = scoreHoldem(
          [...hole, ...extBoard],
          hole.length + extBoard.length,
          shortDeck
        );
        const nextBoardScore = scoreHoldem(extBoard, extBoard.length, shortDeck);
        if (nextHeroScore <= nextBoardScore) continue;
        const nextCat = Math.floor(nextHeroScore / 0x100000);
        const nextBoardCat = Math.floor(nextBoardScore / 0x100000);

        const completesHoleFlush =
          (nextCat === 6 || nextCat >= 9) &&
          curCat < 6 &&
          holeSuits.has(suit) &&
          (nextCat > nextBoardCat || nextHeroScore > nextBoardScore);
        const completesHoleStraight =
          nextCat === 5 && curCat < 5 && (nextBoardCat < 5 || nextHeroScore > nextBoardScore);

        if (completesHoleFlush || completesHoleStraight) {
          outs++;
        }
      }
    }
    return outs;
  }

  // Omaha exact-two-hole physical straight/flush (and Hi-Lo low) unseen outs
  const curHeroScore = scoreOmahaHiPartial([...hole], [...board]);
  const curCat = Math.floor(curHeroScore / 0x100000);

  // Pre-check Hi-Lo low draw state
  const lowRankVal = (r: string): number => (r === 'A' ? 1 : (RANK_VAL[r] ?? 99));
  const boardLowRanks = new Set<number>();
  for (const c of board) {
    const lv = lowRankVal(c.rank);
    if (lv <= 8) boardLowRanks.add(lv);
  }
  const holeDistinctLow = new Set<number>();
  for (const c of hole) {
    const lv = lowRankVal(c.rank);
    if (lv <= 8 && !boardLowRanks.has(lv)) holeDistinctLow.add(lv);
  }

  let outs = 0;
  for (const rank of RANKS) {
    for (const suit of SUITS) {
      if (removed.has(`${rank}:${suit}`)) continue;
      const nextCard: Card = { rank, suit };
      const extBoard = [...board, nextCard];
      const nextScore = scoreOmahaHiPartial([...hole], extBoard);
      const nextCat = Math.floor(nextScore / 0x100000);

      const improvesToStraightOrFlush =
        ((nextCat === 5 && curCat < 5) || ((nextCat === 6 || nextCat >= 9) && curCat < 6)) &&
        nextScore > curHeroScore;

      let completesHiLoLow = false;
      if (vi.isHiLo && boardLowRanks.size === 2 && holeDistinctLow.size >= 2) {
        const lv = lowRankVal(rank);
        if (lv <= 8 && !boardLowRanks.has(lv)) {
          // Ensure at least two hole low ranks remain unboarded after nextCard
          let stillUnboardedInHole = 0;
          for (const hlv of holeDistinctLow) if (hlv !== lv) stillUnboardedInHole++;
          if (stillUnboardedInHole >= 2) completesHiLoLow = true;
        }
      }

      if (improvesToStraightOrFlush || completesHiLoLow) {
        outs++;
      }
    }
  }
  return outs;
}

export interface PostflopImpliedDrawInput {
  readonly street: string;
  readonly hole: readonly Card[];
  readonly board: readonly Card[];
  readonly deadCards: readonly Card[];
  readonly vi: VariantInfo;
  readonly omahaDraw: OmahaDrawInfo | null;
  readonly equity: number;
  readonly dominationPenalty: number;
  readonly loOnly: boolean;
  readonly shortDeckExtraEnabled: boolean;
}

/**
 * Computes physical draw outs and pre-river implied-odds bonus.
 * Guarantees `bonus === 0` whenever `street === 'river'` (`board.length >= 5`) or `outs === 0`
 * (fixing Fix-List Item 18 phantom draw-odds equity on zero-out hands and dead turn cards).
 */
export function computePostflopImpliedDrawBonus(input: PostflopImpliedDrawInput): {
  readonly outs: number;
  readonly hasImpliedDraw: boolean;
  readonly bonus: number;
} {
  if (input.street === 'river' || input.board.length >= 5 || input.board.length < 3) {
    return { outs: 0, hasImpliedDraw: false, bonus: 0 };
  }
  const outs = countPhysicalPostflopDrawOuts(input.hole, input.board, input.deadCards, input.vi);
  if (outs <= 0) {
    return { outs: 0, hasImpliedDraw: false, bonus: 0 };
  }
  const qualityOk = input.vi.isOmaha
    ? hasPhysicalImpliedDraw(true, input.omahaDraw, input.hole.length)
    : true;
  if (!qualityOk) {
    return { outs, hasImpliedDraw: false, bonus: 0 };
  }
  const bonus =
    input.equity >= IMPLIED_DRAW_MIN_EQUITY && input.dominationPenalty === 0 && !input.loOnly
      ? IMPLIED_DRAW_BASE_BONUS +
        (input.shortDeckExtraEnabled && input.vi.isShortDeck ? IMPLIED_DRAW_SHORT_DECK_EXTRA : 0)
      : 0;
  return { outs, hasImpliedDraw: true, bonus };
}

function countPocketPairCleanSetOuts(
  hole: readonly Card[],
  board: readonly Card[],
  deadCards: readonly Card[]
): number {
  const removed = new Set<string>();
  for (const c of hole) if (c) removed.add(cardKey(c));
  for (const c of board) if (c) removed.add(cardKey(c));
  for (const c of deadCards) if (c) removed.add(cardKey(c));

  const holeRankCounts = new Map<Card['rank'], number>();
  for (const c of hole) holeRankCounts.set(c.rank, (holeRankCounts.get(c.rank) ?? 0) + 1);
  const boardRanks = new Set(board.map((c) => c.rank));

  let setOuts = 0;
  for (const [rank, cnt] of holeRankCounts) {
    if (cnt === 2 && !boardRanks.has(rank)) {
      for (const s of SUITS) {
        if (!removed.has(`${rank}:${s}`)) setOuts++;
      }
    }
  }
  return setOuts;
}

function findTurnBettorInfo(
  gs: HorseGameStateV2,
  heroSeat: number
): { readonly userId: string | null; readonly seat: number | null } {
  const hist = gs.actionHistory ?? [];
  for (let i = hist.length - 1; i >= 0; i--) {
    const a = hist[i];
    if (!a || a.stage !== 'turn' || a.seat === heroSeat) continue;
    if (a.action === 'bet' || a.action === 'raise' || a.action === 'all_in') {
      const seat = typeof a.seat === 'number' && Number.isFinite(a.seat) ? a.seat : null;
      if (typeof a.userId === 'string' && a.userId.length > 0) {
        return { userId: a.userId, seat };
      }
      const p = (gs.players ?? []).find((pl) => pl.seat === a.seat);
      if (p?.user_id) return { userId: p.user_id, seat: p.seat };
    }
  }
  const fallbackId = omahaBettorUserIdOf(gs, 'turn');
  const fallbackSeat =
    fallbackId !== null
      ? ((gs.players ?? []).find((pl) => pl.user_id === fallbackId)?.seat ?? null)
      : null;
  return { userId: fallbackId, seat: fallbackSeat };
}

export interface OopTurnBarrelPressureInput {
  readonly player: SeatPlayer;
  readonly gs: HorseGameStateV2;
  readonly vi: VariantInfo;
  readonly inPosition: boolean;
  readonly toCall: number;
  readonly pot: number;
  readonly stack: number;
  readonly category: number;
  readonly pairedBoard: boolean;
  readonly nutClass: boolean;
  /** Single-street margin `effectiveEquity - requiredBar` before deducting this two-street reserve. */
  readonly singleStreetMargin: number;
  readonly mindEnabled: boolean;
  readonly decisionTimeMs: number;
}

/**
 * Computes the bounded `[0.03, 0.05]` river-continuation pressure reserve when Hero is OOP on the
 * turn (`!inPosition`) with `sprAfterCall >= 1.1`, holding a pure 1-pair / bare bluff-catcher
 * (`outs <= 2`, single-street margin `< 0.04`) against a shared-memory opponent (`tier !== 'prior'`)
 * with verified high bet/barrel frequency (`aggressorWidth` or `betWhenCheckedTo`).
 * Always returns `0` when no shared read exists (`tier === 'prior'`).
 */
export function computeOopTurnBarrelPressureReserve(input: OopTurnBarrelPressureInput): number {
  try {
    const { player, gs, vi } = input;
    if (!input.mindEnabled || input.inPosition || gs.stage !== 'turn') return 0;
    if (vi.isFixedLimit || gs.bettingStructure === 'fixed_limit') return 0;
    if (
      (gs.boardCount ?? 1) !== 1 ||
      (gs.communityCards2?.length ?? 0) > 0 ||
      (gs.communityCards3?.length ?? 0) > 0 ||
      gs.bombPot === true ||
      gs.allInOrFold === true
    ) {
      return 0;
    }
    const board = gs.communityCards ?? [];
    const hole = player.cards ?? [];
    const dead = player.knownDeadCards ?? [];
    if (board.length !== 4 || hole.length < 2) return 0;
    if (!(input.toCall > 0.005) || !(input.pot > 0) || !(input.stack > input.toCall + 0.005)) {
      return 0;
    }

    // Pure 1-pair / bare bluff-catcher only (never two-pair+ on unpaired board, never nut-class).
    if (input.nutClass) return 0;
    if (!(input.category <= 2 || (input.category === 3 && input.pairedBoard))) return 0;

    // Must barely clear single-street pot odds / call bar by < 0.04.
    if (
      !(input.singleStreetMargin >= 0 && input.singleStreetMargin < OOP_TURN_RESERVE_MAX_MARGIN)
    ) {
      return 0;
    }

    // Remaining effective stacks must leave a deep river street (`sprAfterCall >= 1.1`).
    const paid = Math.min(input.toCall, input.stack);
    const potAfterCall = input.pot + paid;
    let maxOppBehind = 0;
    for (const p of gs.players ?? []) {
      if (p.seat === player.seat || p.is_folded || p.is_sitting_out || p.is_all_in) continue;
      const st = fin(p.stack) ? Math.max(0, p.stack) : 0;
      if (st > maxOppBehind) maxOppBehind = st;
    }
    const effBehind = Math.min(Math.max(0, input.stack - paid), maxOppBehind);
    const sprAfterCall = potAfterCall > 0 ? effBehind / potAfterCall : 0;
    if (sprAfterCall < OOP_TURN_RESERVE_MIN_SPR_AFTER_CALL) return 0;

    // Require `outs <= 2` (zero straight/flush draw outs and at most 2 pocket-pair set outs).
    const drawOuts = countPhysicalPostflopDrawOuts(hole, board, dead, vi);
    const setOuts = countPocketPairCleanSetOuts(hole, board, dead);
    if (drawOuts + setOuts > 2) return 0;

    const { userId: bettorId, seat: bettorSeat } = findTurnBettorInfo(gs, player.seat);
    if (!bettorId) return 0;

    const variant = String(gs.gameVariant ?? '').toLowerCase();
    const isTournament =
      gs.gameMode === 'tournament' ||
      Boolean((gs as { tournament?: unknown }).tournament) ||
      String((gs as { format?: unknown }).format ?? '').toLowerCase() === 'mtt';

    let hasAnySharedRead = false;
    let barrelRatio = 1;
    let aggressorExpansion = 1;
    let nlhCashBigBetBonus = 0;

    if (!vi.isOmaha && variant === 'nlh') {
      const atMs = holdemDecisionTimestampOf(gs.actionHistory, input.decisionTimeMs);
      const prior =
        peopleAverageOf('nlh', isTournament ? 'tournament' : 'cash', 'full', 'betWhenCheckedTo') ??
        OOP_TURN_DEFAULT_BET_CHECKED_PRIOR_NLH;
      const statId = isTournament
        ? 'holdem.tournament.betWhenCheckedTo'
        : 'holdem.cash.betWhenCheckedTo';
      const betCk = decisionOpponentKnowledge(bettorId, statId, { prior, atMs });
      if (betCk && betCk.tier !== 'prior') {
        hasAnySharedRead = true;
        barrelRatio = betCk.p / Math.max(0.05, prior);
        const bettorActsIp =
          bettorSeat === null ||
          !fin(gs.dealerSeat) ||
          actsAfterOnLaterStreets(gs, bettorSeat, player.seat);
        if (
          !isTournament &&
          hole.length === 2 &&
          bettorActsIp &&
          barrelRatio >= OOP_TURN_RESERVE_ELEVATED_BARREL_RATIO
        ) {
          const bigBetSharePrior =
            OPPONENT_KNOWLEDGE_PEOPLE_PRIORS['holdem.cash.bigBetShare'] ?? 0.42;
          const bigBetRead = decisionOpponentKnowledge(bettorId, 'holdem.cash.bigBetShare', {
            prior: bigBetSharePrior,
            atMs,
          });
          if (
            bigBetRead &&
            bigBetRead.tier !== 'prior' &&
            bigBetRead.p >= OOP_TURN_BIG_BET_SHARE_AMPLIFY_RATIO * bigBetSharePrior
          ) {
            nlhCashBigBetBonus = OOP_TURN_BIG_BET_SHARE_BONUS;
          }
        }
      }
      const width = holdemSharedAggressorExpansionOf(bettorId, atMs, isTournament);
      if (Math.abs(width - 1) > 1e-6) {
        hasAnySharedRead = true;
        aggressorExpansion = width;
      }
    } else if (vi.isOmaha && !isTournament) {
      const atMs = omahaDecisionTimestampOf(gs, input.decisionTimeMs);
      const gameKey = variant === 'plo4' || variant === 'plo5' ? variant : 'plo5';
      const prior =
        peopleAverageOf(gameKey, 'cash', 'full', 'betWhenCheckedTo') ??
        OOP_TURN_DEFAULT_BET_CHECKED_PRIOR_OMAHA;
      const betCk = decisionOpponentKnowledge(bettorId, 'omaha.cash.betWhenCheckedTo', {
        prior,
        atMs,
      });
      if (betCk && betCk.tier !== 'prior') {
        hasAnySharedRead = true;
        barrelRatio = betCk.p / Math.max(0.05, prior);
      }
      const width = omahaSharedAggressorExpansionOf(bettorId, atMs);
      if (Math.abs(width.expansion - 1) > 1e-6) {
        hasAnySharedRead = true;
        aggressorExpansion = width.expansion;
      }
    }

    if (!hasAnySharedRead) return 0;
    const pressureSignal = Math.max(barrelRatio, aggressorExpansion);
    if (pressureSignal < OOP_TURN_RESERVE_ELEVATED_BARREL_RATIO) return 0;

    const signalStrength = clamp01(
      (pressureSignal - OOP_TURN_RESERVE_ELEVATED_BARREL_RATIO) / 0.42
    );
    const depthStrength = clamp01((sprAfterCall - OOP_TURN_RESERVE_MIN_SPR_AFTER_CALL) / 1.4);
    const blend = clamp01(0.65 * signalStrength + 0.35 * depthStrength);
    const baseReserve =
      OOP_TURN_RESERVE_MIN + (OOP_TURN_RESERVE_MAX - OOP_TURN_RESERVE_MIN) * blend;
    const clampedReserve = Math.min(
      OOP_TURN_RESERVE_AMPLIFIED_MAX,
      Math.max(0, baseReserve + nlhCashBigBetBonus)
    );
    return round2(clampedReserve * 100) / 100;
  } catch {
    return 0;
  }
}

/** Remaining river SPR (`(effStack - betAmount) / (pot + 2 * betAmount)`) if one opponent calls `betAmount`. */
export function turnNextStreetSprOf(pot: number, effStack: number, betAmount: number): number {
  if (!(pot > 0) || !(effStack > 0) || !(betAmount >= 0)) return 0;
  const remaining = Math.max(0, effStack - betAmount);
  return remaining / (pot + 2 * betAmount);
}

/** True when a turn bet would leave an awkward river stub (`0.12 <= nextStreetSpr < 0.35`). */
export function isAwkwardTurnRiverStubSpr(nextSpr: number): boolean {
  return (
    Number.isFinite(nextSpr) &&
    nextSpr >= TURN_GEOM_STUB_SPR_MIN &&
    nextSpr < TURN_GEOM_STUB_SPR_MAX
  );
}

function isTurnNutValueForGeometricSizing(
  player: SeatPlayer,
  gs: HorseGameStateV2,
  vi: VariantInfo
): boolean {
  const hole = player.cards ?? [];
  const board = gs.communityCards ?? [];
  if (board.length !== 4 || hole.length !== vi.holeCount) return false;
  const isHiLo = gs.variantRules ? gs.variantRules.splitLow8OrBetter === true : vi.isHiLo === true;
  if (isHiLo) return false;

  if (vi.isOmaha) {
    return omahaNutClassNow(player, gs);
  }
  if (vi.isShortDeck || hole.length !== 2) return false;

  const fullScore = scoreHoldem([...hole, ...board], 6, false);
  const boardScore = scoreHoldem([...board], 4, false);
  if (fullScore <= boardScore) return false;

  const ns = nlhNutStatus([...hole], [...board], false);
  const paired = new Set(board.map((c) => c.rank)).size < board.length;
  const danger = isFourFlushOrFourStraightBoard(board, false);
  const isNutStraight = ns.heroStraightTop > 0 && ns.heroStraightTop >= ns.maxStraightTop;

  if (paired) return ns.cat >= 7 && !ns.underfull;
  if (ns.cat >= 6 && ns.higherFlushRanks === 0) return true;
  if (ns.cat === 5 && isNutStraight && !ns.flushPossible) return true;
  if (
    ns.cat === 4 &&
    hole[0]?.rank === hole[1]?.rank &&
    !ns.flushPossible &&
    !danger.fourStraight
  ) {
    const topRank = Math.max(...board.map((c) => RANK_VAL[c.rank] ?? 0));
    return (RANK_VAL[hole[0]!.rank] ?? 0) >= topRank;
  }
  return false;
}

/**
 * Resizes turn nut-value opening bets (`toCall === 0`, `decision.action === 'bet'`) that would
 * otherwise leave an awkward river stub (`0.12 <= nextStreetSpr < 0.35`) into either a smooth
 * 2-street geometric split (`g = (sqrt(1 + 2 * spr) - 1) / 2` when `spr >= 0.945`) or clean turn
 * commitment (`effStack` when `spr < 0.945`).
 */
export function applyTurnGeometricNutValueSizing(
  decision: HorseDecision,
  player: SeatPlayer,
  gs: HorseGameStateV2,
  vi: VariantInfo,
  nutClassValueSizeOn: boolean,
  legalize: (d: HorseDecision) => HorseDecision
): HorseDecision {
  if (decision.action !== 'bet' || !fin(decision.amount)) return decision;
  try {
    if (gs.stage !== 'turn') return decision;
    if (vi.isFixedLimit || gs.bettingStructure === 'fixed_limit') return decision;
    if (
      (gs.boardCount ?? 1) !== 1 ||
      (gs.communityCards2?.length ?? 0) > 0 ||
      (gs.communityCards3?.length ?? 0) > 0 ||
      gs.bombPot === true ||
      gs.allInOrFold === true
    ) {
      return decision;
    }
    const heroBet = fin(player.bet) ? Math.max(0, player.bet) : 0;
    const toCall = fin(gs.toCall)
      ? Math.max(0, gs.toCall)
      : Math.max(0, (fin(gs.currentBet) ? gs.currentBet : 0) - heroBet);
    if (toCall > 0.005 || heroBet > 0.005) return decision;

    const pot = fin(gs.pot) ? Math.max(0, gs.pot) : 0;
    const heroStack = fin(player.stack) ? Math.max(0, player.stack) : 0;
    if (!(pot > 0) || !(heroStack > 0.005)) return decision;

    const liveOpps = (gs.players ?? []).filter(
      (p) => p.seat !== player.seat && !p.is_folded && !p.is_sitting_out
    );
    // 2-street geometric sizing (`pot + 2 * bet`) applies strictly to heads-up postflop pots;
    // multiway nut-value turn bets retain full protection/value sizing against multiple drawers.
    if (liveOpps.length !== 1) return decision;

    let maxOppStack = 0;
    for (const p of liveOpps) {
      if (p.is_all_in) continue;
      const st = fin(p.stack) ? Math.max(0, p.stack) : 0;
      if (st > maxOppStack) maxOppStack = st;
    }
    if (!(maxOppStack > 0.005)) return decision;

    if (!isTurnNutValueForGeometricSizing(player, gs, vi)) return decision;

    const effStack = Math.min(heroStack, maxOppStack);
    const spr = effStack / pot;
    const minBet = Math.max(
      fin(gs.minRaiseTo) ? gs.minRaiseTo : 0,
      fin(gs.minRaise) ? gs.minRaise : 0,
      fin(gs.bigBlind) ? gs.bigBlind : 0,
      0.01
    );
    const maxBet = fin(gs.maxRaiseTo)
      ? Math.min(heroStack, gs.maxRaiseTo)
      : vi.isPotLimit
        ? Math.min(heroStack, pot)
        : heroStack;
    if (!(maxBet >= minBet)) return decision;

    const curNextSpr = turnNextStreetSprOf(pot, effStack, decision.amount);
    const variant = String(gs.gameVariant ?? '').toLowerCase();
    const omahaPotTarget =
      nutClassValueSizeOn && (variant === 'plo4' || variant === 'plo5')
        ? Math.min(pot, maxBet)
        : null;
    const potTargetNextSpr =
      omahaPotTarget !== null ? turnNextStreetSprOf(pot, effStack, omahaPotTarget) : -1;

    if (!isAwkwardTurnRiverStubSpr(curNextSpr) && !isAwkwardTurnRiverStubSpr(potTargetNextSpr)) {
      return decision;
    }

    let targetAmount: number;
    if (spr >= TURN_GEOM_TWO_STREET_MIN_SPR) {
      // Smooth 2-street geometric split: equal fraction g on turn and river, leaving nextStreetSpr === g >= 0.35.
      const g = (Math.sqrt(1 + 2 * spr) - 1) / 2;
      targetAmount = round2(Math.min(maxBet, Math.max(minBet, g * pot)));
    } else {
      // Clean turn commitment when spr < 0.945 (provided maxBet can commit effStack cleanly).
      if (maxBet + 0.005 < effStack) return decision;
      targetAmount = round2(Math.min(maxBet, Math.max(minBet, effStack)));
    }

    const targetNextSpr = turnNextStreetSprOf(pot, effStack, targetAmount);
    if (isAwkwardTurnRiverStubSpr(targetNextSpr)) return decision;
    if (Math.abs(targetAmount - decision.amount) <= 0.005) return decision;

    const proposed: HorseDecision =
      targetAmount >= heroStack - 0.005
        ? { ...decision, action: 'all_in', amount: undefined }
        : { ...decision, action: 'bet', amount: targetAmount };
    if (proposed.action === 'all_in') delete proposed.amount;

    const legal = legalize(proposed);
    if (legal.action !== 'bet' && legal.action !== 'all_in') return decision;
    return legal;
  } catch {
    return decision;
  }
}

/**
 * Applies the bounded `[0.03, 0.05]` OOP turn barrel-pressure reserve to an `omahaFacingBetEv`
 * turn answer when Hero is OOP (`!inPosition`) with a pure 1-pair / bare bluff-catcher (`outs <= 2`,
 * `sprAfterCall >= 1.1`) barely clearing single-street EV (`0 <= ev / potAfterCall < 0.04`) against
 * a verified shared-memory high-barrel aggressor (`tier !== 'prior'`).
 */
export function applyOmahaFacingBetOopTurnReserve<
  TSpot extends { street: string; paid: number; winnable: number },
  TVerdict extends { call: boolean; ev: number; margin: number },
  TAnswer extends { spot: TSpot; verdict: TVerdict },
>(
  answer: TAnswer,
  player: SeatPlayer,
  gs: HorseGameStateV2,
  mindEnabled: boolean,
  decisionTimeMs: number
): TAnswer {
  if (!mindEnabled || answer.spot.street !== 'turn' || !answer.verdict.call) return answer;
  try {
    const potAfterCall = answer.spot.paid + answer.spot.winnable;
    if (!(potAfterCall > 0)) return answer;
    const singleStreetMargin = (answer.verdict.ev - answer.verdict.margin) / potAfterCall;
    if (!(singleStreetMargin >= 0 && singleStreetMargin < OOP_TURN_RESERVE_MAX_MARGIN)) {
      return answer;
    }
    if (!fin(gs.dealerSeat)) return answer;
    const liveOpps = (gs.players ?? []).filter(
      (p) => p.seat !== player.seat && !p.is_folded && !p.is_sitting_out
    );
    if (liveOpps.length === 0) return answer;
    const inPosition = liveOpps.every((p) => actsAfterOnLaterStreets(gs, player.seat, p.seat));
    if (inPosition) return answer;

    const board = gs.communityCards ?? [];
    const hole = player.cards ?? [];
    if (board.length !== 4 || hole.length < 4) return answer;
    const vi = variantInfo(String(gs.gameVariant ?? 'plo4'));
    const ns = omahaNutStatus(hole, board);
    const pairedBoard = new Set(board.map((c) => c.rank)).size < board.length;
    const nutClass = omahaNutClassNow(player, gs);
    const pot = fin(gs.pot) ? Math.max(0, gs.pot) : answer.spot.winnable;
    const reserve = computeOopTurnBarrelPressureReserve({
      player,
      gs,
      vi,
      inPosition: false,
      toCall: answer.spot.paid,
      pot,
      stack: fin(player.stack) ? Math.max(0, player.stack) : 0,
      category: ns.category,
      pairedBoard,
      nutClass,
      singleStreetMargin,
      mindEnabled,
      decisionTimeMs,
    });
    if (!(reserve > 0)) return answer;
    const nextEv = round2(answer.verdict.ev - reserve * potAfterCall);
    const stillCalls = nextEv >= answer.verdict.margin;
    return {
      ...answer,
      verdict: {
        ...answer.verdict,
        ev: nextEv,
        call: stillCalls,
      },
    };
  } catch {
    return answer;
  }
}
