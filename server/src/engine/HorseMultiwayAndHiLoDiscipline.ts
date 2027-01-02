/**
 * Multiway (`3+` way) OOP seat-relative flop c-bet discipline (`PLO4/5/6` & `NLH`) and
 * Hi-Lo (`plo8` / `flo8` / `isHiLo === true` ONLY) anti-quartering counterfeit guard.
 *
 * 1. Multiway OOP Seat-Relative Flop C-Bet Discipline (`applyMultiwayOopFlopCbetDiscipline`):
 *    In `3+` active-player single-board high-only pots (`plo4`, `plo5`, `plo6`, `nlh`, non-Bomb-Pot),
 *    when Hero acts OOP on the flop (`toCall === 0`, `decision.action === 'bet'`) with `2+` uncapped
 *    opponents still to act behind Hero, prevents thin single-pair / unimproved non-nut c-bets
 *    (lacking set+, top two+, or a nut draw) from firing into multiple callers behind — checking
 *    to protect Hero's OOP checking range.
 *
 * 2. Hi-Lo Anti-Quartering Counterfeit Guard (`applyHiLoCounterfeitQuarterGuard`):
 *    Runs STRICTLY when `isHiLo === true` (`plo8`, `flo8`, `omaha8`, or `splitLow8OrBetter === true`;
 *    `0` effect on high-only PLO4/5/6 or NLH). Facing a big bet (`potOdds > 0.25`):
 *     - On flop/turn (`board.length < 5`), prevents calling or raising with counterfeit-vulnerable
 *       bare nut-low-only (`A-2` / lowest two unboarded low ranks WITHOUT the third-lowest backup
 *       low rank such as `A-3` AND without legitimate high equity/draw), folding before getting
 *       counterfeited or quartered for stacks.
 *     - On the river (`board.length === 5`), prevents raising big bets (`potOdds > 0.25`) with a
 *       bare one-way low lacking legitimate high value (downgrading to a call heads-up, or folding
 *       in a multiway Pot-Limit river big-bet war where `>= 2` opponents have already committed big
 *       river action).
 *
 * Pure, deterministic, identity-blind, zero `fastRandom()`, zero `Math.random()`, zero `Date.now()`.
 */
import type { Card, HorseDecision, SeatPlayer } from '../types.js';
import {
  nlhNutStatus,
  omahaDrawQuality,
  omahaMadeClass,
  omahaNutStatus,
  scoreHoldem,
  type VariantInfo,
} from './HorseEval.js';
import type { HorseDecideOpts, HorseGameStateV2 } from './HorseLogic.js';
import { omahaCurrentNuts } from './HorseOmahaCurrentNuts.js';
import { actsAfterOnLaterStreets } from './HorseSeatRoles.js';
import { isW4cOptionActive } from './HorseSmallProbeValueRaise.js';
import { countPhysicalPostflopDrawOuts } from './HorseTwoStreetPlanAndDrawOdds.js';
import { RANKS, SUITS } from './PokerEngine.js';

/** Minimum active opponents (`>= 2`, i.e., `3+`-way pot) for multiway OOP flop c-bet discipline. */
export const MULTIWAY_OOP_CBET_MIN_OPPONENTS = 2;
/** Minimum uncapped opponents yet to act behind Hero on the flop (`>= 2`). */
export const MULTIWAY_OOP_CBET_MIN_UNCAPPED_BEHIND = 2;
/** Minimum nut-straight outs in Omaha qualifying as a nut straight draw multiway OOP. */
export const MULTIWAY_OOP_CBET_MIN_NUT_STRAIGHT_OUTS = 6;
/** Minimum straight outs alongside a flush draw qualifying as an Omaha multiway combo draw. */
export const MULTIWAY_OOP_CBET_MIN_COMBO_STRAIGHT_OUTS = 6;
/** Minimum clean straight outs in 2-card NLH qualifying as an open-ended straight draw multiway OOP. */
export const MULTIWAY_OOP_CBET_NLH_OESD_MIN_OUTS = 8;

/** Big-bet pot-odds threshold (`paid / (pot + paid) > 0.25`, >50% pot bet) for Hi-Lo anti-quartering guard. */
export const HILO_COUNTERFEIT_BIG_BET_POT_ODDS = 0.25;
/** Minimum straight outs in Hi-Lo counting as legitimate two-way high draw backup. */
export const HILO_LEGIT_HIGH_STRAIGHT_OUTS_MIN = 6;

const MULTIWAY_CBET_VARIANTS: ReadonlySet<string> = new Set(['nlh', 'plo4', 'plo5', 'plo6']);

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

function isHiLoVariant(gs: HorseGameStateV2, vi: VariantInfo): boolean {
  if (gs.variantRules && typeof gs.variantRules.splitLow8OrBetter === 'boolean') {
    return gs.variantRules.splitLow8OrBetter === true;
  }
  const v = String(gs.gameVariant ?? '').toLowerCase();
  return vi.isHiLo === true || v === 'plo8' || v === 'flo8' || v === 'omaha8' || v === 'hilo';
}

function nlhHasMultiwayOopCbetLicense(
  hole: readonly Card[],
  board: readonly Card[],
  dead: readonly Card[],
  vi: VariantInfo,
  uncappedBehind: number
): boolean {
  if (hole.length !== 2 || board.length !== 3) return true;
  const fullScore = scoreHoldem([...hole, ...board], 5, false);
  const boardScore = scoreHoldem([...board], 3, false);
  if (fullScore <= boardScore) {
    // Board-only hand: check if Hero holds nut flush draw or OESD
    return nlhHasNutOrStrongComboDraw(hole, board, dead, vi);
  }
  const ns = nlhNutStatus([...hole], [...board], false);
  const pairedBoard = new Set(board.map((c) => c.rank)).size < board.length;
  const monotoneFlop = new Set(board.map((c) => c.suit)).size === 1;

  // Set / trips (using hole card), straight, flush, full house+
  if (ns.cat >= 4) return true;

  // All genuine 2-hole-card Two Pair on an unpaired flop (#64164165 2c9d on 2-7-9, #64161822 7d2d on T-2-7)
  if (ns.cat === 3 && !pairedBoard) {
    return true;
  }

  // Overpairs (JJ+) and TPTK (AK / AQ pairing top board rank) when uncappedBehind <= 2 on non-monotone flops
  if (uncappedBehind <= 2 && !monotoneFlop) {
    const boardRankCounts = new Map<number, number>();
    let topBoardRank = 0;
    let maxBoardRankCount = 0;
    for (const c of board) {
      const rv = RANK_VAL[c.rank] ?? 0;
      if (rv > topBoardRank) topBoardRank = rv;
      const cnt = (boardRankCounts.get(rv) ?? 0) + 1;
      boardRankCounts.set(rv, cnt);
      if (cnt > maxBoardRankCount) maxBoardRankCount = cnt;
    }
    const h0 = RANK_VAL[hole[0]!.rank] ?? 0;
    const h1 = RANK_VAL[hole[1]!.rank] ?? 0;
    const hi = Math.max(h0, h1);
    const lo = Math.min(h0, h1);
    if (h0 === h1 && h0 >= 11 && maxBoardRankCount < 3 && h0 > topBoardRank) {
      return true;
    }
    if (
      h0 !== h1 &&
      maxBoardRankCount < 3 &&
      (boardRankCounts.get(topBoardRank) ?? 0) === 1 &&
      hi === 14 &&
      lo >= 12 &&
      (hi === topBoardRank || lo === topBoardRank)
    ) {
      return true;
    }
  }

  return nlhHasNutOrStrongComboDraw(hole, board, dead, vi);
}

function nlhHasNutOrStrongComboDraw(
  hole: readonly Card[],
  board: readonly Card[],
  dead: readonly Card[],
  vi: VariantInfo
): boolean {
  // Check nut flush draw (or flush draw + straight draw combo)
  let hasFlushDraw = false;
  let hasNutFlushDraw = false;
  for (const suit of SUITS) {
    const boardInSuit = board.filter((c) => c.suit === suit);
    const holeInSuit = hole.filter((c) => c.suit === suit);
    if (holeInSuit.length >= 1 && boardInSuit.length + holeInSuit.length === 4) {
      hasFlushDraw = true;
      const aceOnBoard = boardInSuit.some((c) => c.rank === 'A');
      const kingOnBoard = boardInSuit.some((c) => c.rank === 'K');
      const heroMaxSuitRank = Math.max(...holeInSuit.map((c) => RANK_VAL[c.rank] ?? 0));
      if (
        heroMaxSuitRank === 14 ||
        (aceOnBoard && heroMaxSuitRank === 13) ||
        (aceOnBoard && kingOnBoard && heroMaxSuitRank === 12)
      ) {
        hasNutFlushDraw = true;
      }
    }
  }
  if (hasNutFlushDraw) return true;

  // Count unseen physical straight outs (excluding flush outs)
  const totalDrawOuts = countPhysicalPostflopDrawOuts(hole, board, dead, vi);
  if (hasFlushDraw && totalDrawOuts >= 12) {
    // 9 flush outs + >= 3 non-overlapping straight outs = combo draw
    return true;
  }
  if (!hasFlushDraw && totalDrawOuts >= MULTIWAY_OOP_CBET_NLH_OESD_MIN_OUTS) {
    // Check that at least 4 outs make the nut straight (not a dominated sucker OESD)
    const removed = new Set([...hole, ...board, ...dead].map((c) => `${c.rank}:${c.suit}`));
    let nutStraightOuts = 0;
    for (const r of RANKS) {
      for (const s of SUITS) {
        if (removed.has(`${r}:${s}`)) continue;
        const ext = [...board, { rank: r, suit: s } as Card];
        const st = nlhNutStatus([...hole], ext, false);
        if (st.cat === 5 && st.heroStraightTop > 0 && st.heroStraightTop >= st.maxStraightTop) {
          nutStraightOuts++;
        }
      }
    }
    if (nutStraightOuts >= 4) return true;
  }
  return false;
}

function omahaHasMultiwayOopCbetLicense(
  hole: readonly Card[],
  board: readonly Card[],
  dead: readonly Card[]
): boolean {
  const curNuts = omahaCurrentNuts([...hole], [...board], [...dead]);
  if (curNuts?.nuts === true) return true;

  const ns = omahaNutStatus([...hole], [...board]);
  const made = omahaMadeClass([...hole], [...board]);
  const pairedBoard = new Set(board.map((c) => c.rank)).size < board.length;

  // Full house+, flush, straight, or genuine set/trips (not weak board-only trips without kicker/nutness)
  if (ns.category >= 5) return true;
  if (ns.category === 4 && !made.weak) return true;
  if (ns.category === 3 && !pairedBoard && made.cls === 'top2p') return true;

  const draw = omahaDrawQuality([...hole], [...board]);
  if (
    draw.nutFlushDraw ||
    draw.bigWrap ||
    draw.nutStraightOuts >= MULTIWAY_OOP_CBET_MIN_NUT_STRAIGHT_OUTS ||
    (draw.dominatedFlushDraw && draw.straightOuts >= MULTIWAY_OOP_CBET_MIN_COMBO_STRAIGHT_OUTS)
  ) {
    return true;
  }
  return false;
}

/**
 * Multiway (`3+` way) OOP seat-relative flop c-bet discipline (`PLO4/5/6` & `NLH`).
 * Checks thin single-pair / unimproved non-nut c-bets when `2+` uncapped live opponents
 * still act behind Hero on the flop. Never produces a fold.
 */
export function applyMultiwayOopFlopCbetDiscipline(
  decision: HorseDecision,
  player: SeatPlayer,
  gs: HorseGameStateV2,
  vi: VariantInfo,
  opts?: HorseDecideOpts
): HorseDecision {
  if (decision.action !== 'bet') return decision;
  if (opts !== undefined && !isW4cOptionActive(opts)) return decision;
  try {
    if (gs.stage !== 'flop') return decision;
    const variant = String(gs.gameVariant ?? '').toLowerCase();
    if (!MULTIWAY_CBET_VARIANTS.has(variant)) return decision;
    if (vi.isFixedLimit || gs.bettingStructure === 'fixed_limit' || vi.isShortDeck) return decision;
    if (isHiLoVariant(gs, vi)) return decision;
    if (
      (gs.boardCount ?? 1) !== 1 ||
      (gs.communityCards2?.length ?? 0) > 0 ||
      (gs.communityCards3?.length ?? 0) > 0 ||
      gs.bombPot === true ||
      gs.allInOrFold === true
    ) {
      return decision;
    }
    if (Array.isArray(gs.legalActions) && !gs.legalActions.includes('check')) return decision;
    if (!fin(gs.dealerSeat)) return decision;

    const heroBet = fin(player.bet) ? Math.max(0, player.bet) : 0;
    const toCall = fin(gs.toCall)
      ? Math.max(0, gs.toCall)
      : Math.max(0, (fin(gs.currentBet) ? gs.currentBet : 0) - heroBet);
    if (toCall > 0.005) return decision;

    const board = gs.communityCards ?? [];
    const hole = player.cards ?? [];
    const dead = player.knownDeadCards ?? [];
    if (board.length !== 3 || hole.length !== vi.holeCount) return decision;

    const activeOpps = (gs.players ?? []).filter(
      (p) => p.seat !== player.seat && !p.is_folded && !p.is_sitting_out
    );
    if (activeOpps.length < MULTIWAY_OOP_CBET_MIN_OPPONENTS) return decision;

    // Count uncapped opponents who act AFTER Hero on the flop and have NOT already checked this flop.
    const actedOnFlopSeats = new Set<number>();
    for (const a of gs.actionHistory ?? []) {
      if (a.stage === 'flop') actedOnFlopSeats.add(a.seat);
    }
    let uncappedBehind = 0;
    for (const opp of activeOpps) {
      if (opp.is_all_in || !(fin(opp.stack) && opp.stack > 0.005)) continue;
      if (actsAfterOnLaterStreets(gs, opp.seat, player.seat) && !actedOnFlopSeats.has(opp.seat)) {
        uncappedBehind++;
      }
    }
    if (uncappedBehind < MULTIWAY_OOP_CBET_MIN_UNCAPPED_BEHIND) return decision;

    const licensed = vi.isOmaha
      ? omahaHasMultiwayOopCbetLicense(hole, board, dead)
      : nlhHasMultiwayOopCbetLicense(hole, board, dead, vi, uncappedBehind);
    if (licensed) return decision;

    const checked: HorseDecision = { ...decision, action: 'check' };
    delete checked.amount;
    return checked;
  } catch {
    return decision;
  }
}

function lowRankOf(rank: Card['rank']): number | null {
  if (rank === 'A') return 1;
  const rv = RANK_VAL[rank] ?? 99;
  return rv <= 8 ? rv : null;
}

function hasLegitimateHiLoHighEquityOrDraw(hole: readonly Card[], board: readonly Card[]): boolean {
  const ns = omahaNutStatus([...hole], [...board]);
  const made = omahaMadeClass([...hole], [...board]);
  const pairedBoard = new Set(board.map((c) => c.rank)).size < board.length;

  // Made two-pair+ (not board-only pair), set, straight, flush, full house+
  if (ns.category >= 4 && !made.weak) return true;
  if (ns.category >= 5) return true;
  if (ns.category === 3 && !pairedBoard && !made.weak) return true;
  // Pocket Aces or Kings overpair above the board on flop/turn provides legitimate high equity
  if (board.length < 5 && ns.category === 2 && !pairedBoard) {
    const topBoard = Math.max(...board.map((c) => RANK_VAL[c.rank] ?? 0));
    const holeRankCounts = new Map<string, number>();
    for (const c of hole) holeRankCounts.set(c.rank, (holeRankCounts.get(c.rank) ?? 0) + 1);
    for (const [r, cnt] of holeRankCounts) {
      const rv = RANK_VAL[r] ?? 0;
      if (cnt >= 2 && rv >= 13 && rv > topBoard) return true;
    }
  }

  if (board.length < 5) {
    const draw = omahaDrawQuality([...hole], [...board]);
    if (
      draw.nutFlushDraw ||
      draw.dominatedFlushDraw ||
      draw.bigWrap ||
      draw.nutStraightOuts >= 4 ||
      draw.straightOuts >= HILO_LEGIT_HIGH_STRAIGHT_OUTS_MIN
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Inspects whether Hero holds a bare nut-low-only hand (`A-2` / lowest two unboarded low ranks)
 * WITHOUT counterfeit backup protection (the third-lowest unboarded low rank, e.g. `A-3` when `A,2,3`
 * are off the board) AND without legitimate high equity or high draw.
 */
export function isCounterfeitVulnerableBareNutLow(
  hole: readonly Card[],
  board: readonly Card[]
): { bareOneWayNutLow: boolean; counterfeitVulnerable: boolean } {
  if (hole.length < 4 || board.length < 3 || board.length > 5) {
    return { bareOneWayNutLow: false, counterfeitVulnerable: false };
  }
  const boardLow = new Set<number>();
  for (const c of board) {
    const lv = lowRankOf(c.rank);
    if (lv !== null) boardLow.add(lv);
  }
  // A qualifying low on the river needs >= 3 low cards on board; on turn >= 2; on flop >= 2 (or 1 for backdoor, where low-only is even weaker).
  if (board.length === 5 && boardLow.size < 3) {
    return { bareOneWayNutLow: false, counterfeitVulnerable: false };
  }
  if (board.length === 4 && boardLow.size < 2) {
    return { bareOneWayNutLow: false, counterfeitVulnerable: false };
  }
  if (board.length === 3 && boardLow.size < 2) {
    return { bareOneWayNutLow: false, counterfeitVulnerable: false };
  }

  const unboardedLow: number[] = [];
  for (let r = 1; r <= 8; r++) {
    if (!boardLow.has(r)) unboardedLow.push(r);
  }
  if (unboardedLow.length < 3) {
    return { bareOneWayNutLow: false, counterfeitVulnerable: false };
  }

  const holeLow = new Set<number>();
  for (const c of hole) {
    const lv = lowRankOf(c.rank);
    if (lv !== null && !boardLow.has(lv)) holeLow.add(lv);
  }

  // Must hold the nut-low pair `{unboardedLow[0], unboardedLow[1]}` (e.g. A-2 when A,2 are off board)
  const hasNutLowPair = holeLow.has(unboardedLow[0]!) && holeLow.has(unboardedLow[1]!);
  if (!hasNutLowPair) {
    return { bareOneWayNutLow: false, counterfeitVulnerable: false };
  }

  if (hasLegitimateHiLoHighEquityOrDraw(hole, board)) {
    return { bareOneWayNutLow: false, counterfeitVulnerable: false };
  }

  const hasBackupLowProtection = holeLow.has(unboardedLow[2]!);
  return {
    bareOneWayNutLow: true,
    counterfeitVulnerable: board.length < 5 && !hasBackupLowProtection,
  };
}

/**
 * Hi-Lo (`plo8` / `flo8` / `isHiLo === true` ONLY) anti-quartering counterfeit guard.
 * Strictly returns `decision` untouched (`0` bytes changed) in every high-only game (`PLO4/5/6`, `NLH`, etc.).
 */
export function applyHiLoCounterfeitQuarterGuard(
  decision: HorseDecision,
  player: SeatPlayer,
  gs: HorseGameStateV2,
  vi: VariantInfo
): HorseDecision {
  if (!isHiLoVariant(gs, vi)) return decision;
  if (decision.action !== 'call' && decision.action !== 'raise' && decision.action !== 'all_in') {
    return decision;
  }
  try {
    if (gs.stage !== 'flop' && gs.stage !== 'turn' && gs.stage !== 'river') return decision;
    if (gs.allInOrFold === true) return decision;
    if (
      (gs.boardCount ?? 1) !== 1 ||
      (gs.communityCards2?.length ?? 0) > 0 ||
      (gs.communityCards3?.length ?? 0) > 0
    ) {
      return decision;
    }

    const board = gs.communityCards ?? [];
    const hole = player.cards ?? [];
    const expectedBoardLen = gs.stage === 'flop' ? 3 : gs.stage === 'turn' ? 4 : 5;
    if (board.length !== expectedBoardLen || hole.length < 4) return decision;

    const heroBet = fin(player.bet) ? Math.max(0, player.bet) : 0;
    const toCall = fin(gs.toCall)
      ? Math.max(0, gs.toCall)
      : Math.max(0, (fin(gs.currentBet) ? gs.currentBet : 0) - heroBet);
    const stack = fin(player.stack) ? Math.max(0, player.stack) : 0;
    const pot = fin(gs.pot) ? Math.max(0, gs.pot) : 0;
    if (!(toCall > 0.005) || !(stack > 0.005) || !(pot > 0)) return decision;

    const paid = Math.min(toCall, stack);
    const potOdds = paid / (pot + paid);
    if (potOdds <= HILO_COUNTERFEIT_BIG_BET_POT_ODDS) return decision;

    const lowState = isCounterfeitVulnerableBareNutLow(hole, board);
    if (!lowState.bareOneWayNutLow) return decision;

    const canFold = !Array.isArray(gs.legalActions) || gs.legalActions.includes('fold');
    const canCall = !Array.isArray(gs.legalActions) || gs.legalActions.includes('call');
    const isRaising =
      decision.action === 'raise' || (decision.action === 'all_in' && stack > toCall + 0.005);

    // Flop / turn: counterfeit-vulnerable bare nut-low-only (`A-2` without `A-3` backup and no high equity/draw)
    // folds to big bets (`potOdds > 0.25`) instead of calling or raising to get counterfeited / quartered.
    if (board.length < 5 && lowState.counterfeitVulnerable) {
      if (canFold) {
        const folded: HorseDecision = { ...decision, action: 'fold' };
        delete folded.amount;
        return folded;
      }
      if (isRaising && canCall) {
        return { ...decision, action: 'call', amount: round2(paid) };
      }
      return decision;
    }

    // River (`board.length === 5`): no cards remain to counterfeit, so heads-up calling one bet is kept
    // (ANutLowIsNotFoldedToOneBetHeadsUp.law.test.ts), while raising big bets (`potOdds > 0.25`) with a
    // bare one-way low is downgraded to call (or folded in multiway Pot-Limit big river bet+call/raise wars).
    if (board.length === 5) {
      const oppRiverCommitters = new Set<number>();
      for (const a of gs.actionHistory ?? []) {
        if (
          a.stage === 'river' &&
          a.seat !== player.seat &&
          (a.action === 'bet' ||
            a.action === 'raise' ||
            a.action === 'call' ||
            a.action === 'all_in')
        ) {
          oppRiverCommitters.add(a.seat);
        }
      }
      const isPotLimitOrNoLimit = !vi.isFixedLimit && gs.bettingStructure !== 'fixed_limit';
      if (isPotLimitOrNoLimit && oppRiverCommitters.size >= 2 && canFold) {
        const folded: HorseDecision = { ...decision, action: 'fold' };
        delete folded.amount;
        return folded;
      }
      if (isRaising && canCall) {
        return { ...decision, action: 'call', amount: round2(paid) };
      }
    }

    return decision;
  } catch {
    return decision;
  }
}
