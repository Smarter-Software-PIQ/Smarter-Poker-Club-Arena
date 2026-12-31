/**
 * Single- and Multi-Board Bomb Pot 100%-range postflop discipline (`gs.bombPot === true`).
 *
 * In a Bomb Pot every active seat enters the flop for a forced ante with a 100% uniform random
 * preflop range, frequently 3-6 ways and across two (or three) simultaneous boards. Most modern
 * single-raised-pot priced modules stand aside (`if (gs.bombPot) return null;`), leaving legacy
 * postflop paths to over-call large bets with dominated holdings on double boards (where each
 * board awards only 1/N of the pot) or to spew pure-air stabs into 3+ uncapped random ranges.
 *
 * Strict scope & invariants:
 *  - Returns `null` immediately whenever `gs.bombPot !== true` or `gs.stage === 'preflop'`.
 *    Every non-bomb-pot hand is 100% untouched.
 *  - Deterministic, priced on pot odds `price = toCall / (pot + toCall)` and per-board made-hand /
 *    nut-draw strength for both 2-card Hold'em and 4/5/6-card Omaha.
 *  - Zero blanket rules: small token bets (`price <= 0.14`) and heads-up single-board spots with
 *    sufficient pot-odds equity continue untouched.
 *  - Zero `fastRandom()` draws, zero `Date.now()`, zero player identity reads.
 */
import type { Card, HorseDecision, SeatPlayer } from '../types.js';
import {
  nlhNutStatus,
  omahaBoatDominated,
  omahaBoatsAbove,
  omahaDrawQuality,
  omahaMadeClass,
  omahaNutStatus,
  scoreHoldem,
  type VariantInfo,
} from './HorseEval.js';
import type { HorseDecideOpts, HorseGameStateV2 } from './HorseLogic.js';

/** Token-bet pot-odds floor (`toCall / (pot + toCall) <= 0.14`, ~16% pot bet): never overridden. */
export const BOMB_POT_TOKEN_BET_MAX_PRICE = 0.14;
/** Double-board large-bet pot-odds threshold (`price > 0.26`, >~54% pot bet) requiring multi-board equity. */
export const BOMB_POT_DOUBLE_BOARD_LARGE_PRICE = 0.26;
/** Maximum pot-odds threshold (`price <= 0.28`) where one near-lock board alone covers half-pot split pressure. */
export const BOMB_POT_ONE_BOARD_NEAR_LOCK_PRICE = 0.28;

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

const ALL_RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', 'T', 'J', 'Q', 'K', 'A'] as const;
const ALL_SUITS = ['clubs', 'diamonds', 'hearts', 'spades'] as const;

export interface BombPotBoardAssessment {
  /** Made hand category (1 = high card, 2 = one pair, 3 = two pair, 4 = trips/set, 5 = straight, 6 = flush, 7 = full house, 8+ = quads/SF). */
  readonly category: number;
  /** Unbeatable or effectively unbeatable nut hand on this board (e.g. nut flush on unpaired board, undominated boat/quads, nut straight on rainbow unpaired board). */
  readonly isTrueLock: boolean;
  /** Near-lock nuttedness on this board (strong boat, nut/2nd-nut flush on unpaired board, nut straight without flush on board, top set on dry board). */
  readonly isNearLock: boolean;
  /** Board-leading made value (top two pair+ on clean board, set, straight, flush, full house+, or 2-card NLH overpair / TPTK on single board). */
  readonly hasBoardLeadValue: boolean;
  /** Nut flush draw, big wrap / >=6 nut straight outs, nut low draw (Hi-Lo), or 2-card NLH strong flush/OESD draw before the river. */
  readonly hasNutDraw: boolean;
  /** Weak/dominated bottom-tier holding (air, bottom/middle pair, board-only pair/two-pair, weak non-nut drawless one-pair). */
  readonly isBottomTierWeak: boolean;
  /** Pure air (`category <= 1` or playing board-only pair) with zero draw equity on this board. */
  readonly isPureUnsupportedAir: boolean;
  /** Conservative upper bound on Hero's pot share on THIS single board against `activeOpponents` uncapped 100%-range Bomb Pot hands. */
  readonly maxBoardShare: number;
}

export interface BombPotDisciplineEvaluation {
  readonly boardCount: number;
  readonly activeOpponents: number;
  readonly toCall: number;
  readonly pot: number;
  readonly price: number;
  readonly combinedMaxPotShare: number;
  readonly boards: readonly BombPotBoardAssessment[];
}

function countHoldemStraightOuts(
  hole: readonly Card[],
  board: readonly Card[],
  shortDeck: boolean
): { straightOuts: number; usesHole: boolean } {
  if (hole.length < 2 || board.length < 3 || board.length >= 5) {
    return { straightOuts: 0, usesHole: false };
  }
  const boardOnlyCat = Math.floor(scoreHoldem([...board], board.length, shortDeck) / 0x100000);
  const curCat = Math.floor(
    scoreHoldem([...hole, ...board], hole.length + board.length, shortDeck) / 0x100000
  );
  if (curCat >= 5 || boardOnlyCat >= 5) return { straightOuts: 0, usesHole: false };

  const dead = new Set<string>();
  for (const c of hole) dead.add(`${c.rank}:${c.suit}`);
  for (const c of board) dead.add(`${c.rank}:${c.suit}`);

  let outsRanks = 0;
  for (const r of ALL_RANKS) {
    if (shortDeck && (RANK_VAL[r] ?? 0) < 6) continue;
    const availSuit = ALL_SUITS.find((s) => !dead.has(`${r}:${s}`));
    if (!availSuit) continue;
    const nextCard: Card = { rank: r as Card['rank'], suit: availSuit };
    const extBoard = [...board, nextCard];
    const bCat = Math.floor(scoreHoldem(extBoard, extBoard.length, shortDeck) / 0x100000);
    const hCat = Math.floor(
      scoreHoldem([...hole, ...extBoard], hole.length + extBoard.length, shortDeck) / 0x100000
    );
    if ((hCat === 5 || hCat >= 9) && hCat > bCat) {
      outsRanks++;
    }
  }
  return { straightOuts: outsRanks * 4, usesHole: outsRanks > 0 };
}

function assessHoldemBoard(
  hole: readonly Card[],
  board: readonly Card[],
  vi: VariantInfo,
  activeOpponents: number,
  isMultiBoard: boolean
): BombPotBoardAssessment {
  const nut = nlhNutStatus([...hole], [...board], vi.isShortDeck);
  const cat = nut.cat;
  const boardRankCounts = new Map<number, number>();
  for (const c of board) {
    const r = RANK_VAL[c.rank] ?? 0;
    boardRankCounts.set(r, (boardRankCounts.get(r) ?? 0) + 1);
  }
  const boardPaired = [...boardRankCounts.values()].some((n) => n >= 2);
  const boardRanksDesc = [...boardRankCounts.keys()].sort((a, b) => b - a);
  const topBoardRank = boardRanksDesc[0] ?? 0;
  const secondBoardRank = boardRanksDesc[1] ?? 0;

  const h0 = RANK_VAL[hole[0]?.rank ?? ''] ?? 0;
  const h1 = RANK_VAL[hole[1]?.rank ?? ''] ?? 0;
  const pocketPair = h0 > 0 && h0 === h1;
  const overpair = pocketPair && h0 > topBoardRank && !boardPaired;
  const hitsTopRank = h0 === topBoardRank || h1 === topBoardRank;
  const kickerRank = h0 === topBoardRank ? h1 : h1 === topBoardRank ? h0 : 0;
  const topPairStrongKicker = hitsTopRank && kickerRank >= 12 && !boardPaired && !nut.flushPossible;
  const holePairsBoardCount =
    (boardRankCounts.get(h0) === 1 ? 1 : 0) + (h1 !== h0 && boardRankCounts.get(h1) === 1 ? 1 : 0);
  const holeMakesTopTwo =
    !boardPaired &&
    holePairsBoardCount >= 2 &&
    (h0 === topBoardRank || h1 === topBoardRank) &&
    (h0 === secondBoardRank || h1 === secondBoardRank);
  const holeMakesTripsOrSet =
    cat === 4 &&
    ((pocketPair && (boardRankCounts.get(h0) ?? 0) >= 1) ||
      (boardRankCounts.get(h0) ?? 0) >= 2 ||
      (boardRankCounts.get(h1) ?? 0) >= 2);

  // Flush draw check before river (4 cards to flush including >= 1 hole card).
  let hasNutFlushDraw = false;
  let hasStrongFlushDraw = false;
  if (board.length < 5) {
    const suitBoard = new Map<string, number>();
    for (const c of board) suitBoard.set(c.suit, (suitBoard.get(c.suit) ?? 0) + 1);
    for (const [suit, bCount] of suitBoard) {
      const heroSuitCards = hole.filter((c) => c.suit === suit);
      if (heroSuitCards.length > 0 && bCount + heroSuitCards.length === 4) {
        const heroHigh = Math.max(...heroSuitCards.map((c) => RANK_VAL[c.rank] ?? 0));
        const boardSuitRanks = new Set(
          board.filter((c) => c.suit === suit).map((c) => RANK_VAL[c.rank] ?? 0)
        );
        let higherLive = 0;
        for (let r = heroHigh + 1; r <= 14; r++) {
          if (!boardSuitRanks.has(r)) higherLive++;
        }
        if (higherLive === 0) hasNutFlushDraw = true;
        if (higherLive <= 1 || heroSuitCards.length === 2) hasStrongFlushDraw = true;
      }
    }
  }
  const { straightOuts } =
    board.length < 5 ? countHoldemStraightOuts(hole, board, vi.isShortDeck) : { straightOuts: 0 };
  const hasOesd = straightOuts >= 8;
  const hasGutshot = straightOuts >= 4;
  const hasNutDraw =
    hasNutFlushDraw || (hasStrongFlushDraw && hasGutshot) || (hasOesd && !nut.flushPossible);

  const isTrueLock =
    cat >= 8 ||
    (cat === 7 && !nut.underfull) ||
    (cat === 6 && nut.higherFlushRanks === 0 && !boardPaired) ||
    (cat === 5 &&
      nut.heroStraightTop > 0 &&
      nut.heroStraightTop >= nut.maxStraightTop &&
      !nut.flushPossible &&
      !boardPaired);

  const isNearLock =
    isTrueLock ||
    (cat === 6 && nut.higherFlushRanks <= 1 && !boardPaired) ||
    (cat === 4 && pocketPair && h0 === topBoardRank && !nut.flushPossible && !boardPaired);

  const hasTwoPairPlusUsingHole =
    isNearLock ||
    cat >= 5 ||
    holeMakesTripsOrSet ||
    holeMakesTopTwo ||
    (cat === 3 && holePairsBoardCount >= 2 && !nut.flushPossible);

  const hasBoardLeadValue =
    hasTwoPairPlusUsingHole || (!isMultiBoard && (overpair || topPairStrongKicker));

  const playsOnlyBoardPair =
    cat === 2 && !pocketPair && !boardRankCounts.has(h0) && !boardRankCounts.has(h1);

  const isBottomTierWeak =
    !hasTwoPairPlusUsingHole &&
    !hasNutDraw &&
    !hasStrongFlushDraw &&
    !hasOesd &&
    (cat <= 1 ||
      playsOnlyBoardPair ||
      (cat === 2 && !overpair && (!hitsTopRank || isMultiBoard || kickerRank < 11)) ||
      (cat === 3 && holePairsBoardCount === 0));

  const isPureUnsupportedAir =
    !hasBoardLeadValue &&
    !hasNutDraw &&
    !hasStrongFlushDraw &&
    !hasOesd &&
    !hasGutshot &&
    (cat <= 1 || playsOnlyBoardPair);

  const mwPenalty = 0.045 * Math.max(0, activeOpponents - 1);
  let maxBoardShare: number;
  if (isTrueLock) {
    maxBoardShare = 0.94;
  } else if (isNearLock) {
    maxBoardShare = Math.max(0.68, 0.85 - 0.03 * Math.max(0, activeOpponents - 1));
  } else if (hasTwoPairPlusUsingHole) {
    maxBoardShare = Math.max(0.38, 0.68 - mwPenalty);
  } else if (hasNutDraw) {
    maxBoardShare = Math.max(0.3, 0.5 - 0.035 * Math.max(0, activeOpponents - 1));
  } else if (overpair || topPairStrongKicker || hasStrongFlushDraw || hasOesd) {
    maxBoardShare = Math.max(0.24, 0.46 - mwPenalty);
  } else if (cat === 2 && hitsTopRank && !playsOnlyBoardPair) {
    maxBoardShare = Math.max(0.18, 0.34 - mwPenalty);
  } else if (!isPureUnsupportedAir) {
    maxBoardShare = Math.max(0.11, 0.22 - mwPenalty);
  } else {
    maxBoardShare = Math.max(0.04, 0.11 - 0.025 * Math.max(0, activeOpponents - 1));
  }

  return Object.freeze({
    category: cat,
    isTrueLock,
    isNearLock,
    hasBoardLeadValue,
    hasNutDraw,
    isBottomTierWeak,
    isPureUnsupportedAir,
    maxBoardShare,
  });
}

function assessOmahaBoard(
  hole: readonly Card[],
  board: readonly Card[],
  vi: VariantInfo,
  activeOpponents: number
): BombPotBoardAssessment {
  const nut = omahaNutStatus([...hole], [...board]);
  const cat = nut.category;
  const made = omahaMadeClass([...hole], [...board], cat);
  const draw = board.length < 5 ? omahaDrawQuality([...hole], [...board], vi.isHiLo) : null;
  const boatDom = cat === 7 ? omahaBoatDominated(omahaBoatsAbove([...hole], [...board])) : false;

  const isTrueLock =
    cat >= 8 ||
    (cat === 7 && !boatDom) ||
    (cat === 6 && nut.higherFlushRanks === 0 && !made.boardPaired) ||
    (cat === 5 && nut.straightIsNut && !nut.flushPossible && !made.boardPaired);

  const isNearLock =
    isTrueLock ||
    (cat === 7 && boatDom) ||
    (cat === 6 && nut.higherFlushRanks <= 1 && !made.boardPaired) ||
    (made.cls === 'set' && !made.boardPaired && !nut.flushPossible && !made.straightPossible);

  const hasNutDraw =
    draw !== null &&
    (draw.nutFlushDraw ||
      draw.nutStraightOuts >= 6 ||
      draw.bigWrap ||
      (vi.isHiLo && draw.nutLowDraw));

  const hasSecondaryDraw =
    draw !== null &&
    (hasNutDraw || draw.straightOuts >= 9 || (draw.straightOuts >= 8 && draw.nutStraightOuts >= 4));

  const hasBoardLeadValue =
    isNearLock ||
    cat >= 7 ||
    (cat === 6 && nut.higherFlushRanks <= 1 && !made.boardPaired) ||
    (cat === 5 && (nut.straightIsNut || !nut.flushPossible) && !made.boardPaired) ||
    made.cls === 'set' ||
    (made.cls === 'top2p' && !made.boardPaired && !nut.flushPossible);

  const isBottomTierWeak =
    !hasBoardLeadValue &&
    !hasNutDraw &&
    !hasSecondaryDraw &&
    (cat <= 2 ||
      made.cls === 'board2p' ||
      made.cls === 'weaktrips' ||
      (cat === 3 && made.cls !== 'top2p') ||
      (cat === 6 && nut.higherFlushRanks >= 3));

  // Mirror V74 Omaha semi-bluff standard: in 4/5/6-card Omaha, high-card air with < 8 straight outs
  // and no flush draw is pure unsupported air against 3+ uncapped 100%-range Bomb Pot opponents.
  const isPureUnsupportedAir =
    !hasBoardLeadValue &&
    !hasNutDraw &&
    !hasSecondaryDraw &&
    (cat <= 1 || (cat === 2 && made.boardPaired && made.cls === 'pair')) &&
    (draw === null || (!draw.nutFlushDraw && !draw.dominatedFlushDraw && draw.straightOuts < 8));

  const mwPenalty = 0.055 * Math.max(0, activeOpponents - 1);
  let maxBoardShare: number;
  if (isTrueLock) {
    maxBoardShare = 0.93;
  } else if (isNearLock) {
    maxBoardShare = Math.max(0.64, 0.82 - 0.035 * Math.max(0, activeOpponents - 1));
  } else if (hasBoardLeadValue && hasNutDraw) {
    maxBoardShare = Math.max(0.52, 0.74 - 0.04 * Math.max(0, activeOpponents - 1));
  } else if (hasBoardLeadValue) {
    maxBoardShare = Math.max(0.32, 0.62 - mwPenalty);
  } else if (hasNutDraw) {
    maxBoardShare = Math.max(0.28, 0.48 - 0.04 * Math.max(0, activeOpponents - 1));
  } else if (hasSecondaryDraw || (cat >= 3 && !isBottomTierWeak)) {
    maxBoardShare = Math.max(0.18, 0.34 - mwPenalty);
  } else if (!isPureUnsupportedAir) {
    maxBoardShare = Math.max(0.09, 0.2 - mwPenalty);
  } else {
    maxBoardShare = Math.max(0.03, 0.09 - 0.02 * Math.max(0, activeOpponents - 1));
  }

  return Object.freeze({
    category: cat,
    isTrueLock,
    isNearLock,
    hasBoardLeadValue,
    hasNutDraw,
    isBottomTierWeak,
    isPureUnsupportedAir,
    maxBoardShare,
  });
}

/**
 * Computes the deterministic multi-board / multiway Bomb Pot postflop assessment, or returns `null`
 * whenever `!gs.bombPot` or `gs.stage === 'preflop'`.
 */
export function evaluateBombPotPostflopSpot(
  player: SeatPlayer,
  gs: HorseGameStateV2,
  vi: VariantInfo
): BombPotDisciplineEvaluation | null {
  if (gs.bombPot !== true) return null;
  const street = String(gs.stage ?? '');
  if (street !== 'flop' && street !== 'turn' && street !== 'river') return null;
  if (gs.allInOrFold === true) return null;
  const hole = player.cards ?? [];
  const b1 = gs.communityCards ?? [];
  if (hole.length < 2 || b1.length < 3) return null;

  const activeBoards: Array<readonly Card[]> = [b1];
  if (Array.isArray(gs.communityCards2) && gs.communityCards2.length >= 3) {
    activeBoards.push(gs.communityCards2);
  }
  if (Array.isArray(gs.communityCards3) && gs.communityCards3.length >= 3) {
    activeBoards.push(gs.communityCards3);
  }

  const activeOpponents = (gs.players ?? []).filter(
    (p) => p.seat !== player.seat && !p.is_folded && (!p.is_sitting_out || p.is_all_in)
  ).length;
  if (activeOpponents < 1) return null;

  const stack = Math.max(0, Number(player.stack ?? 0));
  const heroBet = Math.max(0, Number(player.bet ?? 0));
  const currentBet = Math.max(0, Number(gs.currentBet ?? 0));
  const rawToCall = Math.max(0, currentBet - heroBet);
  const toCall = Math.min(rawToCall, stack);
  const uncallable = rawToCall - toCall;
  const rawPot = Number.isFinite(gs.contestablePot)
    ? Math.max(0, Number(gs.contestablePot))
    : Math.max(0, Number(gs.pot ?? 0) - uncallable);
  const pot = Math.max(0.01, rawPot);
  const price = toCall > 0 ? toCall / (pot + toCall) : 0;

  const isMultiBoard = activeBoards.length >= 2;
  const isOmaha = vi.isOmaha || hole.length >= 4;
  const boards = activeBoards.map((b) =>
    isOmaha
      ? assessOmahaBoard(hole, b, vi, activeOpponents)
      : assessHoldemBoard(hole, b, vi, activeOpponents, isMultiBoard)
  );
  const combinedMaxPotShare = boards.reduce((acc, b) => acc + b.maxBoardShare, 0) / boards.length;

  return Object.freeze({
    boardCount: boards.length,
    activeOpponents,
    toCall,
    pot,
    price,
    combinedMaxPotShare,
    boards,
  });
}

/**
 * Deterministic Bomb Pot postflop discipline override:
 *  - Returns `null` whenever `!gs.bombPot`, `gs.stage === 'preflop'`, or no discipline override applies
 *    (caller keeps the existing decision byte-identically).
 *  - Never folds small token bets (`price <= 0.14`) or heads-up single-board hands with sufficient equity.
 *  - In Double-/Multi-Board Bomb Pots facing large bets (`price > 0.26`), enforces split-pot arithmetic
 *    (each board pays `1 / boardCount`) so weak/dominated bottom-tier holdings on all boards fold when
 *    `price > combinedMaxPotShare`, while true locks (freerolls), near-locks at `price <= 0.28`, and
 *    two-way strong/nut-draw holdings continue.
 *  - When checked to (`toCall === 0`) in multiway (`activeOpponents >= 2`, 3+ way) Bomb Pots, checks
 *    back pure unsupported air rather than spewing stabs into 3+ uncapped 100%-range opponents.
 */
export function applyBombPotPostflopDiscipline(
  rawDecision: HorseDecision,
  player: SeatPlayer,
  gs: HorseGameStateV2,
  vi: VariantInfo,
  opts?: HorseDecideOpts
): HorseDecision | null {
  if (gs.bombPot !== true) return null;
  const evalSpot = evaluateBombPotPostflopSpot(player, gs, vi);
  if (!evalSpot) return null;

  const { boardCount, activeOpponents, toCall, price, combinedMaxPotShare, boards } = evalSpot;
  const hasSecondBoard = boardCount >= 2;
  const thinkTime = rawDecision.thinkTime ?? 0;

  // ── Case 1: Checked to (`toCall === 0`) ──
  if (toCall <= 1e-9) {
    const isAggroStab =
      rawDecision.action === 'bet' ||
      rawDecision.action === 'raise' ||
      rawDecision.action === 'all_in';
    if (!isAggroStab) return null;

    // Multiway (`3+` way, `activeOpponents >= 2`) single-board or multi-board Bomb Pot:
    // prevent donating unsupported pure-air stabs into 3+ uncapped 100%-range opponents.
    if (activeOpponents >= 2) {
      const anyValueOrNutDraw = boards.some((b) => b.hasBoardLeadValue || b.hasNutDraw);
      const allUnsupported = hasSecondBoard
        ? boards.every((b) => b.isBottomTierWeak) && boards.some((b) => b.isPureUnsupportedAir)
        : boards.every((b) => b.isPureUnsupportedAir);
      if (!anyValueOrNutDraw && allUnsupported) {
        return { action: 'check', thinkTime };
      }
    }
    return null;
  }

  // ── Case 2: Facing a bet or raise (`toCall > 0`) ──
  // Defer PLO5 two-board facing-bet pricing when the dedicated opt-in sampler switch is active.
  if (
    opts?.omahaBombPotFacingBetIsPriced === true &&
    boardCount === 2 &&
    String(gs.gameVariant ?? '').toLowerCase() === 'plo5'
  ) {
    return null;
  }

  // Never override a decision that is already folding, and never blanket-fold token bets (`price <= 0.14`).
  if (rawDecision.action === 'fold' || price <= BOMB_POT_TOKEN_BET_MAX_PRICE) {
    return null;
  }

  // Single-board heads-up Bomb Pots continue on the standard heads-up postflop engine.
  if (!hasSecondBoard && activeOpponents < 2) {
    return null;
  }

  const anyTrueLock = boards.some((b) => b.isTrueLock);
  const anyNearLock = boards.some((b) => b.isNearLock);
  const strongOrNutDrawCount = boards.filter((b) => b.hasBoardLeadValue || b.hasNutDraw).length;
  const allBottomTierWeak = boards.every((b) => b.isBottomTierWeak);

  // Freeroll protection: a true lock on 1 of N boards guarantees at least `1 / boardCount` of the pot
  // (`0.50` on double board, `0.333` on triple board), and a near-lock at `price <= 0.28` covers half-pot pressure.
  if (anyTrueLock && price <= 1 / boardCount + 0.18) {
    return null;
  }
  if (hasSecondBoard && anyNearLock && price <= BOMB_POT_ONE_BOARD_NEAR_LOCK_PRICE) {
    return null;
  }

  // Double-Board / Multi-Board facing bet/raise:
  if (hasSecondBoard) {
    // Both boards strong / nut-draw: scooping equity is live; let normal play continue.
    if (strongOrNutDrawCount >= 2) {
      return null;
    }

    // Weak/dominated holdings on EVERY board, or zero board-leading value and zero nut-draw equity
    // on EVERY board, facing a large bet (`price > 0.26`) where pot odds exceed combined split-pot ceiling.
    if (
      (allBottomTierWeak || (!anyNearLock && strongOrNutDrawCount === 0)) &&
      price > BOMB_POT_DOUBLE_BOARD_LARGE_PRICE &&
      price > combinedMaxPotShare
    ) {
      return { action: 'fold', thinkTime };
    }

    // Drawing dead / dominated bottom-tier weak on one board while holding non-lock equity on the
    // other board (e.g. a single-board draw worth ~18-22% of the total split pot) facing a large
    // bet (`price > 0.28`) where pot odds strictly exceed combined split-pot equity ceiling.
    if (
      !anyNearLock &&
      strongOrNutDrawCount <= 1 &&
      boards.some((b) => b.isBottomTierWeak) &&
      price > BOMB_POT_ONE_BOARD_NEAR_LOCK_PRICE &&
      price > combinedMaxPotShare + 0.03
    ) {
      return { action: 'fold', thinkTime };
    }

    // Strip spewy non-lock raises when Hero lacks strong equity/nut-draw on at least two boards.
    const stack = Math.max(0, Number(player.stack ?? 0));
    const isRaising =
      rawDecision.action === 'raise' ||
      rawDecision.action === 'bet' ||
      (rawDecision.action === 'all_in' && stack > toCall + 1e-9);
    if (isRaising && !anyNearLock && allBottomTierWeak) {
      return price <= combinedMaxPotShare
        ? { action: 'call', amount: toCall, thinkTime }
        : { action: 'fold', thinkTime };
    }

    return null;
  }

  // Single-Board Multiway Bomb Pot (`activeOpponents >= 2`, 3+ uncapped 100%-range players):
  if (activeOpponents >= 2 && allBottomTierWeak && price > combinedMaxPotShare) {
    // Fold pure air or heavily dominated bottom-tier weak hands when pot odds exceed multiway ceiling.
    const b0 = boards[0]!;
    if (b0.isPureUnsupportedAir || price > BOMB_POT_DOUBLE_BOARD_LARGE_PRICE) {
      return { action: 'fold', thinkTime };
    }
    const stack = Math.max(0, Number(player.stack ?? 0));
    const isRaising =
      rawDecision.action === 'raise' ||
      rawDecision.action === 'bet' ||
      (rawDecision.action === 'all_in' && stack > toCall + 1e-9);
    if (isRaising) {
      return { action: 'fold', thinkTime };
    }
  }

  return null;
}
