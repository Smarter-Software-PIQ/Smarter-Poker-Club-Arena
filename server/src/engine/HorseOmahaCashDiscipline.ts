/**
 * OMAHA CASH & CROSS-VARIANT PREFLOP / POSTFLOP DISCIPLINE (PLO-OWNER lead-29 OMAHA-M1).
 *
 * Pure, 100% deterministic, zero-RNG (zero fastRandom / Math.random / Date.now calls),
 * identity-blind helper module for single-board high-only PLO4, PLO5, and PLO6:
 *  1. Turn nut-redraw + made Two-Pair+/Pair defense & small-bet non-4-flush river straight/flush
 *     multiway overcall preservation (`shouldPreserveOmahaTurnNutRedrawOrRiverSmallBetOvercall`,
 *     #64172232, #64172315).
 *  2. Cash turn/river `omahaOwnBetRulesCore` `check -> bet` value-own blocks on underpairs below
 *     top board rank and un-boated bare trips with weak/medium kickers or broadway/straight boards
 *     (`shouldBlockOmahaCashOwnBetCheckToBet`, #64167841, #64172477), plus IP capped-3-bettor
 *     double-check `o.ev_bet` preservation (`shouldPreserveOmahaCashCappedOpponentIpEvBet`, #64172164)
 *     and ultra-low-SPR (`SPR <= 0.75`) 3-bet-pot flop commitment rescue
 *     (`rescueOmahaUltraLowSprThreeBetFlopCheck`, #64172219).
 *  3. Omaha OOP cold-calls / squeeze-overcalls of 3-bets, 4-bet / limp-4-bet OOP flat discipline,
 *     multiway 3-suit-clogged `maniac_call_down` protection, HU opener `AAxx` defense vs IP 3-bets,
 *     and de-stacked quality first-in Omaha open playability (#64171994, #64172614, #64170800,
 *     #64171494, #64171769, #64172093, #64168022, #64172121, #64167714, #64171936, #64172054,
 *     #64170273).
 *  4. Smooth empirical Bayesian small-bet response blending (`mass = 4.0`, exact + cross-context +
 *     cross-Omaha-family counts) & `< 0.45` pot micro-bet prohibition in Omaha 3-bet+ pots with
 *     vulnerable bare overpairs (`applyOmahaCashThreeBetMicroBetAndSmallBetBlendFilter`,
 *     #64167804, #64171607, #64171105).
 */
import type { ActionRecord, Card, HorseDecision, SeatPlayer } from '../types.js';
import type { HorseGameStateV2 } from './HorseLogic.js';
import { omahaDrawQuality, omahaMadeClass, omahaNutStatus, variantInfo } from './HorseEval.js';
import type { OmahaFacingBetEvSpot, OmahaFacingBetEvVerdict } from './HorseOmahaFacingBetEv.js';
import { omahaSmallBetFilterAdmitsCheck } from './HorseOmahaSmallBetRaiseCounter.js';
import {
  isFourFlushOrFourStraightBoard,
  isW4cLifetimeHudActive,
  isW4cOptionActive,
} from './HorseSmallProbeValueRaise.js';
import { TOKEN_CALL_PRICE } from './HorseTokenCallPrice.js';
import {
  compareHands,
  evaluateOmahaHand as evaluateOmahaBest,
  RANK_VALUES,
} from './PokerEngine.js';
import {
  decisionHudCounts,
  decisionHudFamily,
  decisionHudOpponent,
} from './opponentHud/OpponentHud.js';
import type { HudCount } from './opponentHud/OpponentHudProfile.js';
import {
  decisionRecordContext,
  decisionRecordOf,
  recordWagerCellsOf,
} from './opponentRecord/OpponentRecordDecision.js';

export const OMAHA_CASH_DISCIPLINE_VARIANTS: ReadonlySet<string> = new Set([
  'plo4',
  'plo5',
  'plo6',
]);

export const OMAHA_TURN_NUT_REDRAW_EQ_MARGIN = 0.06;
export const OMAHA_RIVER_SMALL_BET_OVERCALL_MAX_FRAC = 0.33;
export const OMAHA_RIVER_SMALL_BET_OVERCALL_PRICE_MULT = 2.0;
export const OMAHA_ULTRA_LOW_SPR_COMMIT_MAX = 0.75;
export const OMAHA_ULTRA_LOW_SPR_MIN_EQ = 0.52;
export const OMAHA_CAPPED_DOUBLE_CHECK_MIN_EQ = 0.54;
export const OMAHA_THREE_BET_MICRO_BET_MAX_FRAC = 0.45;
export const OMAHA_THREE_BET_COMMIT_UPSIZE_FRAC = 0.62;
export const OMAHA_THREE_BET_UPSIZE_MAX_SPR = 2.0;
export const OMAHA_THREE_BET_UPSIZE_MIN_EQ = 0.58;
export const OMAHA_EMPIRICAL_SMALL_BET_PRIOR_MASS = 4.0;
export const OMAHA_EMPIRICAL_SMALL_BET_RAISE_PRIOR = 0.12;
export const OMAHA_EMPIRICAL_SMALL_BET_FOLD_PRIOR = 0.38;
export const OMAHA_EMPIRICAL_CROSS_CTX_WEIGHT = 0.7;
export const OMAHA_EMPIRICAL_OTHER_OMAHA_WEIGHT = 0.5;
export const OMAHA_EMPIRICAL_MIN_WEIGHTED_OPPS = 3.5;
export const OMAHA_EMPIRICAL_LOW_FOLD_MAX = 0.29;
export const OMAHA_EMPIRICAL_RAISE_MIN = 0.145;
export const OMAHA_OOP_FOUR_BET_COMMIT_SHARE = 0.28;
export const OMAHA_OPENER_ACES_HU_MAX_EFF_BB = 130;
export const OMAHA_OPENER_ACES_HU_MAX_ODDS = 0.38;

const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const clamp = (x: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, x));
const round2 = (x: number): number => Math.round(x * 100) / 100;

function isTournamentGs(gs: HorseGameStateV2): boolean {
  return gs.gameMode === 'tournament' || Boolean(gs.tournament);
}

export function isPlo456HighSingleBoardCashScope(
  player: SeatPlayer,
  gs: HorseGameStateV2,
  opts?: { readonly omahaOpponentLifetimeHud?: unknown } | null
): boolean {
  const active = opts !== undefined ? isW4cOptionActive(opts) : isW4cLifetimeHudActive();
  if (!active) return false;
  if (isTournamentGs(gs)) return false;
  const v = String(gs.gameVariant ?? '').toLowerCase();
  if (!OMAHA_CASH_DISCIPLINE_VARIANTS.has(v)) return false;
  const vi = variantInfo(v);
  if (!vi.isOmaha || vi.isHiLo || vi.isFixedLimit) return false;
  if (vi.holeCount !== 4 && vi.holeCount !== 5 && vi.holeCount !== 6) return false;
  if (gs.bettingStructure === 'fixed_limit') return false;
  if (gs.variantRules?.splitLow8OrBetter === true) return false;
  if (gs.allInOrFold === true || gs.bombPot === true) return false;
  if (
    (gs.boardCount ?? 1) > 1 ||
    (gs.communityCards2?.length ?? 0) > 0 ||
    (gs.communityCards3?.length ?? 0) > 0
  ) {
    return false;
  }
  return Array.isArray(player.cards) && player.cards.length === vi.holeCount;
}

export function countPreflopRaises(actionHistory?: readonly ActionRecord[]): number {
  if (!Array.isArray(actionHistory)) return 0;
  let raises = 0;
  for (const a of actionHistory) {
    if (String(a.stage) !== 'preflop') continue;
    const act = String(a.action);
    if (act === 'raise' || act === 'bet') {
      raises++;
    } else if (act === 'all_in' && a.isFullRaise !== false) {
      raises++;
    }
  }
  return raises;
}

export function lastPreflopAggressorSeat(actionHistory?: readonly ActionRecord[]): number | null {
  if (!Array.isArray(actionHistory)) return null;
  let last: number | null = null;
  for (const a of actionHistory) {
    if (String(a.stage) !== 'preflop') continue;
    const act = String(a.action);
    if (act === 'raise' || act === 'bet') {
      last = a.seat;
    } else if (act === 'all_in' && (last === null || a.isFullRaise === true)) {
      last = a.seat;
    }
  }
  return last;
}

export function computeOmahaCashStreetStartSpr(
  player: SeatPlayer,
  gs: HorseGameStateV2
): { readonly streetStartSpr: number; readonly liveOpps: readonly SeatPlayer[] } {
  const stage = String(gs.stage ?? '');
  const history = Array.isArray(gs.actionHistory) ? gs.actionHistory : [];
  const committedBySeat = new Map<number, number>();
  for (const a of history) {
    if (String(a.stage) !== stage) continue;
    let seat: number | null = fin(a.seat) ? a.seat : null;
    if (seat === null && typeof a.userId === 'string') {
      const found = (gs.players ?? []).find((p) => p.user_id === a.userId);
      if (found) seat = found.seat;
    }
    if (seat === null) continue;
    const prev = committedBySeat.get(seat) ?? 0;
    const amt = fin(a.amount) ? Math.max(0, a.amount) : 0;
    let next = prev;
    if (a.action === 'call') next = prev + amt;
    else if (a.action === 'bet' || a.action === 'raise' || a.action === 'all_in') {
      next = Math.max(prev, amt);
    }
    committedBySeat.set(seat, next);
  }

  let streetCommittedTotal = 0;
  let heroStartStack = 0;
  let maxOppStartStack = 0;
  const liveOpps: SeatPlayer[] = [];
  for (const p of gs.players ?? []) {
    if (!p) continue;
    const pBet = fin(p.bet) ? Math.max(0, p.bet) : 0;
    const pStack = fin(p.stack) ? Math.max(0, p.stack) : 0;
    const pStreet = Math.max(pBet, committedBySeat.get(p.seat) ?? 0);
    streetCommittedTotal += pStreet;
    if (p.seat === player.seat) {
      heroStartStack = pStack + pStreet;
    } else if (!p.is_folded && (!p.is_sitting_out || p.is_all_in || pStreet > 0)) {
      liveOpps.push(p);
      const oppStart = pStack + pStreet;
      if (oppStart > maxOppStartStack) maxOppStartStack = oppStart;
    }
  }
  const potNow = fin(gs.pot) ? Math.max(0, gs.pot) : 0;
  const potAtStreetStart =
    potNow > streetCommittedTotal + 0.005 ? potNow - streetCommittedTotal : potNow;
  const effStartStack = Math.min(heroStartStack, maxOppStartStack);
  const streetStartSpr =
    potAtStreetStart > 0.005 && effStartStack >= 0 ? effStartStack / potAtStreetStart : Infinity;
  return { streetStartSpr, liveOpps };
}

export function heroActsLastPostflop(heroSeat: number, gs: HorseGameStateV2): boolean {
  const dealer = fin(gs.dealerSeat) ? gs.dealerSeat : null;
  if (dealer === null) return false;
  const live = (gs.players ?? []).filter(
    (p) => p && !p.is_folded && (!p.is_sitting_out || p.is_all_in)
  );
  if (live.length <= 1) return true;
  const span = Math.max(heroSeat, dealer, ...live.map((p) => p.seat)) + 1;
  const order = (s: number) => (s - dealer - 1 + 2 * span) % span;
  const heroOrd = order(heroSeat);
  for (const p of live) {
    if (p.seat === heroSeat) continue;
    if (!p.is_all_in && (p.stack ?? 0) > 0 && order(p.seat) > heroOrd) return false;
  }
  return true;
}

function highestPocketPairRank(hole: readonly Card[]): number {
  const counts = new Map<number, number>();
  for (const c of hole) {
    const rv = RANK_VALUES[c.rank as keyof typeof RANK_VALUES] ?? 0;
    if (rv > 0) counts.set(rv, (counts.get(rv) ?? 0) + 1);
  }
  let best = 0;
  for (const [rv, n] of counts) {
    if (n >= 2 && rv > best) best = rv;
  }
  return best;
}

function topBoardRankOf(board: readonly Card[]): number {
  let top = 0;
  for (const c of board) {
    const rv = RANK_VALUES[c.rank as keyof typeof RANK_VALUES] ?? 0;
    if (rv > top) top = rv;
  }
  return top;
}

function analyzeBoard(board: readonly Card[]): {
  readonly paired: boolean;
  readonly trips: boolean;
  readonly maxSuit: number;
  readonly threeStraightWindow: boolean;
  readonly fourStraight: boolean;
  readonly broadwayCount: number;
  readonly pairedRanks: readonly number[];
} {
  const rankCounts = new Map<number, number>();
  const suitCounts = new Map<string, number>();
  const rankSet = new Set<number>();
  let broadwayCount = 0;
  for (const c of board) {
    const rv = RANK_VALUES[c.rank as keyof typeof RANK_VALUES] ?? 0;
    if (rv > 0) {
      rankCounts.set(rv, (rankCounts.get(rv) ?? 0) + 1);
      rankSet.add(rv);
      if (rv === 14) rankSet.add(1);
      if (rv >= 10) broadwayCount++;
    }
    const s = String(c.suit ?? '').toLowerCase();
    suitCounts.set(s, (suitCounts.get(s) ?? 0) + 1);
  }
  let paired = false;
  let trips = false;
  const pairedRanks: number[] = [];
  for (const [rv, n] of rankCounts) {
    if (n >= 2) {
      paired = true;
      pairedRanks.push(rv);
    }
    if (n >= 3) trips = true;
  }
  let maxSuit = 0;
  for (const n of suitCounts.values()) if (n > maxSuit) maxSuit = n;
  let maxWindow = 0;
  for (let lo = 1; lo <= 10; lo++) {
    let cnt = 0;
    for (let r = lo; r < lo + 5; r++) if (rankSet.has(r)) cnt++;
    if (cnt > maxWindow) maxWindow = cnt;
  }
  return {
    paired,
    trips,
    maxSuit,
    threeStraightWindow: maxWindow >= 3,
    fourStraight: maxWindow >= 4,
    broadwayCount,
    pairedRanks,
  };
}

/**
 * Fix 1C: Prevents `omahaFacingBetEvRule` from overriding a reference `call` (`legacyCall === true`)
 * into `fold` when:
 *  (a) On the turn (`spot.street === 'turn'`), Hero holds Two-Pair+ (`cat >= 3`, excluding non-overpair
 *      `board2p`) or Overpair / Top-Pair / `TT+` pocket pair (`cat === 2`) PLUS a Nut Flush Draw or
 *      `>= 8` clean nut straight outs, and Hero's turn equity (`memoEquity` or pre-realization range
 *      win share) clears `verdict.price + 0.06` (#64172232 `A8` top-two + NFD `54.4%` vs `37.6%`;
 *      #64172315 `JJ` + NFD + heart FD `45.6%` vs `25.9%`).
 *  (b) On a non-4-flush, non-paired river (`spot.street === 'river'`) facing a small (`<= 0.33` pot)
 *      bet with `>= 1` caller, Hero holds a made Straight (on `< 3`-flush board) or Flush (`cat >= 6`)
 *      whose pre-field equity against the bettor is `>= 2.0 * verdict.price` (while never defending
 *      a 0-flush hand on a 4-flush river like #64170800 ord 19!).
 */
const DET_RANKS: readonly Card['rank'][] = [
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
const DET_SUITS: readonly Card['suit'][] = ['clubs', 'diamonds', 'hearts', 'spades'];

function deterministicTurnRunoutEquity(hole: readonly Card[], board: readonly Card[]): number {
  if (board.length !== 4 || hole.length < 4) return 0;
  const used = new Set<string>();
  for (const c of [...hole, ...board]) used.add(`${c.rank}:${c.suit}`);
  const deck: Card[] = [];
  for (const r of DET_RANKS) {
    for (const s of DET_SUITS) {
      if (!used.has(`${r}:${s}`)) deck.push({ rank: r, suit: s });
    }
  }
  if (deck.length < hole.length + 1) return 0;
  let h = 2166136261 >>> 0;
  for (const c of [...hole, ...board]) {
    const k = `${c.rank}${c.suit}`;
    for (let i = 0; i < k.length; i++) {
      h ^= k.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
  }
  const nextU32 = () => {
    h ^= h << 13;
    h >>>= 0;
    h ^= h >>> 17;
    h ^= h << 5;
    h >>>= 0;
    return h;
  };
  const hLen = hole.length;
  let pts = 0;
  const SAMPLES = 48;
  for (let s = 0; s < SAMPLES; s++) {
    const rIdx = nextU32() % deck.length;
    const river = deck[rIdx]!;
    const fullBoard = [...board, river];
    const opp: Card[] = [];
    let guard = 0;
    while (opp.length < hLen && guard++ < 64) {
      const idx = nextU32() % deck.length;
      if (idx === rIdx) continue;
      const cand = deck[idx]!;
      if (opp.includes(cand)) continue;
      opp.push(cand);
    }
    if (opp.length < hLen) continue;
    const cmp = compareHands(
      evaluateOmahaBest([...hole], fullBoard),
      evaluateOmahaBest(opp, fullBoard)
    );
    if (cmp > 0) pts += 1;
    else if (cmp === 0) pts += 0.5;
  }
  return pts / SAMPLES;
}

export function shouldPreserveOmahaTurnNutRedrawOrRiverSmallBetOvercall(
  spot: OmahaFacingBetEvSpot,
  verdict: OmahaFacingBetEvVerdict,
  hole: readonly Card[],
  board: readonly Card[],
  memoEquity: number | null | undefined,
  opts?: { readonly omahaOpponentLifetimeHud?: unknown } | null
): boolean {
  const active = opts !== undefined ? isW4cOptionActive(opts) : isW4cLifetimeHudActive();
  if (!active) return false;
  if (!Array.isArray(hole) || hole.length < 4 || !Array.isArray(board) || board.length < 4) {
    return false;
  }

  const made = omahaMadeClass([...hole], [...board]);
  const cat = made.category;
  const danger = isFourFlushOrFourStraightBoard(board, false);
  const bInfo = analyzeBoard(board);
  const preRealizationWin =
    verdict.realization > 0.05
      ? (verdict.pWin + 0.5 * verdict.pTie) / verdict.realization
      : verdict.pWin + 0.5 * verdict.pTie;
  const preFieldAndRealizationWin =
    verdict.field > 0.05 ? preRealizationWin / verdict.field : preRealizationWin;
  const bestTurnEq = Math.max(
    fin(memoEquity) ? memoEquity : 0,
    preRealizationWin,
    spot.callers > 0 ? 0.5 * (preRealizationWin + preFieldAndRealizationWin) : preRealizationWin
  );

  if (spot.street === 'turn' && board.length === 4) {
    // On a 4-flush turn without a made flush, or an already-paired turn facing a raise without trips+, never force-keep.
    if (danger.fourFlush && cat < 6) return false;
    if (bInfo.paired && cat < 4 && spot.isRaise) return false;

    const draw = omahaDrawQuality([...hole], [...board], false);
    const hasNutRedraw =
      (!bInfo.paired && draw.nutFlushDraw) ||
      draw.nutStraightOuts >= 8 ||
      (draw.bigWrap && draw.nutStraightOuts >= 6);
    if (!hasNutRedraw) return false;

    const topBoard = topBoardRankOf(board);
    const pocketRank = highestPocketPairRank(hole);
    const hasTopBoardMatch = hole.some(
      (c) => (RANK_VALUES[c.rank as keyof typeof RANK_VALUES] ?? 0) === topBoard
    );
    const qualifiesMadePlusNutDraw =
      (cat >= 3 && !(cat === 3 && made.cls === 'board2p' && pocketRank < topBoard)) ||
      (cat === 2 && (pocketRank > topBoard || hasTopBoardMatch || pocketRank >= 10));
    if (!qualifiesMadePlusNutDraw) return false;

    const effTurnEq = fin(memoEquity)
      ? bestTurnEq
      : Math.max(bestTurnEq, preFieldAndRealizationWin, deterministicTurnRunoutEquity(hole, board));
    return effTurnEq >= verdict.price + OMAHA_TURN_NUT_REDRAW_EQ_MARGIN - 1e-9;
  }

  if (
    spot.street === 'river' &&
    board.length === 5 &&
    !spot.isRaise &&
    spot.callers >= 1 &&
    spot.potFrac <= OMAHA_RIVER_SMALL_BET_OVERCALL_MAX_FRAC + 1e-9
  ) {
    // Never defend a non-flush on a 4-flush river (#64170800 ord 19: 0-club AKQJT on 4-club PLO5 river loses to any club)
    if (danger.fourFlush || bInfo.paired) return false;
    const ns = omahaNutStatus([...hole], [...board]);
    const strongMade =
      cat >= 6 ? ns.higherFlushRanks <= 2 : cat === 5 && bInfo.maxSuit < 3 && ns.straightIsNut;
    if (!strongMade) return false;
    const preFieldWin =
      verdict.field > 0.05
        ? (verdict.pWin + 0.5 * verdict.pTie) / verdict.field
        : verdict.pWin + 0.5 * verdict.pTie;
    const effEq = Math.max(fin(memoEquity) ? memoEquity : 0, preFieldWin);
    return effEq >= OMAHA_RIVER_SMALL_BET_OVERCALL_PRICE_MULT * verdict.price - 1e-9;
  }

  return false;
}

/**
 * Fix 2C: Blocks `omahaOwnBetRulesCore` (`omahaCardImpactRule` / `omahaStreetPlan*`) in Omaha cash
 * (`plo4`, `plo5`, `plo6`) from turning an incoming reference `check` (`o.thin_check`, `o.default_check`)
 * into a `bet` / `all_in` on the turn or river when Hero holds:
 *  (a) An underpair below the top board card (or non-top bare 1-pair / underpair `board2p`) without
 *      BOTH a nut flush draw AND `>= 6` straight outs (#64167841: `QQ65` on `9c As 2d 3c`), or any
 *      bare 1-pair / `board2p` on the river;
 *  (b) Un-boated bare trips (`cat === 4` matching board pair, `made.cls !== 'set'`) when Hero lacks a
 *      strong `K+` hole kicker OR the board has `>= 3` broadways / a 3-or-4-straight window / 3-flush
 *      (#64172477: `[Jd 9s 7d Ah 7h]` bare `AJ` trips on `[As Th Ad Qs]` potting `100%` into boats/straights!).
 */
export function shouldBlockOmahaCashOwnBetCheckToBet(
  incomingDecision: HorseDecision,
  candidateDecision: HorseDecision,
  player: SeatPlayer,
  gs: HorseGameStateV2,
  opts?: { readonly omahaOpponentLifetimeHud?: unknown } | null
): boolean {
  if (incomingDecision.action !== 'check') return false;
  if (candidateDecision.action !== 'bet' && candidateDecision.action !== 'all_in') return false;
  if (!isPlo456HighSingleBoardCashScope(player, gs, opts)) return false;

  const stage = String(gs.stage ?? '');
  if (stage !== 'turn' && stage !== 'river') return false;
  const board = gs.communityCards ?? [];
  if (board.length !== (stage === 'turn' ? 4 : 5)) return false;
  const heroBet = fin(player.bet) ? Math.max(0, player.bet) : 0;
  const toCall = fin(gs.toCall)
    ? Math.max(0, gs.toCall)
    : Math.max(0, (gs.currentBet || 0) - heroBet);
  if (toCall > 0.005) return false;

  const hole = player.cards ?? [];
  const made = omahaMadeClass(hole, board);
  const cat = made.category;
  const bInfo = analyzeBoard(board);
  const topBoard = topBoardRankOf(board);
  const pocketRank = highestPocketPairRank(hole);
  const draw = stage === 'turn' ? omahaDrawQuality(hole, board, false) : null;
  const hasNutFlushPlusWrap =
    stage === 'turn' && !!draw && draw.nutFlushDraw && draw.straightOuts >= 6;

  // (a) Underpair below top board card or bare 1-pair / underpair board2p (#64167841 QQ65 on 9c As 2d 3c)
  if (cat === 2 || (cat === 3 && made.cls === 'board2p')) {
    if (stage === 'river') return true;
    const isUnderpairOrWeakPair =
      (pocketRank > 0 && pocketRank < topBoard) ||
      (!hole.some((c) => (RANK_VALUES[c.rank as keyof typeof RANK_VALUES] ?? 0) === topBoard) &&
        pocketRank <= topBoard);
    if (isUnderpairOrWeakPair && !hasNutFlushPlusWrap) return true;
    if ((bInfo.paired || bInfo.maxSuit >= 3 || bInfo.fourStraight) && !hasNutFlushPlusWrap) {
      return true;
    }
  }

  // (b) Un-boated bare trips (matching board pair, not a pocket set on unpaired board) (#64172477 AJ977 on As Th Ad Qs)
  if (cat === 4 && bInfo.paired && made.cls !== 'set') {
    const tripRankSet = new Set(bInfo.pairedRanks);
    let bestHoleKicker = 0;
    for (const c of hole) {
      const rv = RANK_VALUES[c.rank as keyof typeof RANK_VALUES] ?? 0;
      if (!tripRankSet.has(rv) && rv > bestHoleKicker) bestHoleKicker = rv;
    }
    if (bestHoleKicker < 13) return true;
    if (
      bInfo.broadwayCount >= 3 ||
      bInfo.threeStraightWindow ||
      bInfo.fourStraight ||
      (bInfo.maxSuit >= 3 && draw?.nutFlushDraw !== true)
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Fix 2C (#64167841): Pot-controls incoming turn `bet` (`o.thin_bet` / `omahaOwnBetRulesCore`) into `check`
 * when Hero holds an underpair below the top board card (`pocketRank > 0 && pocketRank < topBoard`, `cat === 2`
 * or underpair `board2p`, lacking nut flush draw and lacking `>= 6` straight outs) after an opponent already
 * called a flop bet (or in a 3-bet+ pot), whenever `omahaSmallBetFilterAdmitsCheck` admits `bet -> check`.
 */
export function potControlOmahaCashTurnUnderpairBetToCheck(
  decision: HorseDecision,
  player: SeatPlayer,
  gs: HorseGameStateV2,
  opts?: { readonly omahaOpponentLifetimeHud?: unknown } | null
): HorseDecision {
  if (decision.action !== 'bet' || !fin(decision.amount) || !(decision.amount > 0)) return decision;
  if (!isPlo456HighSingleBoardCashScope(player, gs, opts)) return decision;
  if (String(gs.stage ?? '') !== 'turn') return decision;
  const board = gs.communityCards ?? [];
  if (board.length !== 4) return decision;
  const heroBet = fin(player.bet) ? Math.max(0, player.bet) : 0;
  const toCall = fin(gs.toCall)
    ? Math.max(0, gs.toCall)
    : Math.max(0, (gs.currentBet || 0) - heroBet);
  if (toCall > 0.005) return decision;
  if (Array.isArray(gs.legalActions) && !gs.legalActions.includes('check')) return decision;

  const hole = player.cards ?? [];
  const made = omahaMadeClass(hole, board);
  const cat = made.category;
  if (cat !== 2 && !(cat === 3 && made.cls === 'board2p')) return decision;

  const topBoard = topBoardRankOf(board);
  const pocketRank = highestPocketPairRank(hole);
  const hasTopBoardMatch = hole.some(
    (c) => (RANK_VALUES[c.rank as keyof typeof RANK_VALUES] ?? 0) === topBoard
  );
  if (hasTopBoardMatch || !(pocketRank > 0 && pocketRank < topBoard)) return decision;

  const draw = omahaDrawQuality(hole, board, false);
  if (draw.nutFlushDraw || draw.straightOuts >= 6 || draw.bigWrap) return decision;

  const flopHadCall = (gs.actionHistory ?? []).some(
    (a) => String(a.stage) === 'flop' && a.seat !== player.seat && a.action === 'call'
  );
  if (!flopHadCall && countPreflopRaises(gs.actionHistory) < 2) return decision;
  if (!omahaSmallBetFilterAdmitsCheck(player, gs, decision.amount)) return decision;

  const checked: HorseDecision = { ...decision, action: 'check' };
  delete checked.amount;
  return checked;
}

/**
 * Fix 2C (#64172164): Preserves an incoming IP turn `bet` (`o.ev_bet` / `o.strong_bet`) against
 * `omahaOwnBetRulesCore` `bet -> check` cancellation when the preflop re-raiser (`preflopRaises >= 2`)
 * checked OOP on BOTH the flop and the turn (double-checked, capped!) and Hero holds an overpair above
 * all unpaired board cards (or `Two Pair+` / `Trips+`) with `memoEquity >= 0.54`.
 */
export function shouldPreserveOmahaCashCappedOpponentIpEvBet(
  ruledDecision: HorseDecision,
  candidateDecision: HorseDecision,
  player: SeatPlayer,
  gs: HorseGameStateV2,
  opts?: { readonly omahaOpponentLifetimeHud?: unknown } | null,
  memoEquity?: number | null,
  ownerWagerChecked = false
): boolean {
  if (ruledDecision.action !== 'bet' || candidateDecision.action !== 'check') return false;
  if (ownerWagerChecked) return false;
  if (!isPlo456HighSingleBoardCashScope(player, gs, opts)) return false;
  if (String(gs.stage ?? '') !== 'turn') return false;
  const board = gs.communityCards ?? [];
  if (board.length !== 4) return false;
  const heroBet = fin(player.bet) ? Math.max(0, player.bet) : 0;
  const toCall = fin(gs.toCall)
    ? Math.max(0, gs.toCall)
    : Math.max(0, (gs.currentBet || 0) - heroBet);
  if (toCall > 0.005) return false;
  if (!heroActsLastPostflop(player.seat, gs)) return false;

  const { liveOpps } = computeOmahaCashStreetStartSpr(player, gs);
  if (liveOpps.length !== 1) return false;
  const opp = liveOpps[0]!;
  if (countPreflopRaises(gs.actionHistory) < 2) return false;
  if (lastPreflopAggressorSeat(gs.actionHistory) !== opp.seat) return false;

  const history = gs.actionHistory ?? [];
  let oppCheckedFlop = false;
  let oppCheckedTurn = false;
  for (const a of history) {
    if (a.seat !== opp.seat) continue;
    if (String(a.stage) === 'flop') {
      if (a.action === 'check') oppCheckedFlop = true;
      else if (a.action === 'bet' || a.action === 'raise' || a.action === 'all_in') return false;
    } else if (String(a.stage) === 'turn') {
      if (a.action === 'check') oppCheckedTurn = true;
      else if (a.action === 'bet' || a.action === 'raise' || a.action === 'all_in') return false;
    }
  }
  if (!oppCheckedFlop || !oppCheckedTurn) return false;

  const hole = player.cards ?? [];
  const made = omahaMadeClass(hole, board);
  const bInfo = analyzeBoard(board);
  if (bInfo.maxSuit >= 3 || bInfo.fourStraight) return false;
  const pocketRank = highestPocketPairRank(hole);
  let maxUnpairedBoard = 0;
  const pairedSet = new Set(bInfo.pairedRanks);
  for (const c of board) {
    const rv = RANK_VALUES[c.rank as keyof typeof RANK_VALUES] ?? 0;
    if (!pairedSet.has(rv) && rv > maxUnpairedBoard) maxUnpairedBoard = rv;
  }
  const topBoard = topBoardRankOf(board);
  const hasOverpairOrStrongMade =
    made.category >= 4 ||
    (made.category === 3 &&
      (made.cls !== 'board2p' ||
        pocketRank > topBoard ||
        (pocketRank >= 10 && pocketRank > maxUnpairedBoard))) ||
    (made.category === 2 && pocketRank > topBoard);
  if (!hasOverpairOrStrongMade) return false;
  if (fin(memoEquity) && memoEquity < OMAHA_CAPPED_DOUBLE_CHECK_MIN_EQ) return false;
  return true;
}

/**
 * Fix 2A (#64172219): Rescues ultra-low-SPR (`streetStartSpr <= 0.75`) heads-up 3-bet/4-bet-pot
 * flop passive checks (`o.no_lead_check` / `o.thin_check`) when Hero holds an overpair `AA`/`KK`,
 * overpair + board pair (`KK33` Two Pair on `8s 3h Qc` at `SPR = 0.53`!), top-two-equivalent, or `Set+`
 * with `memoEquity >= 0.52`, committing cleanly instead of giving 5-card rundowns two free cards.
 */
export function rescueOmahaUltraLowSprThreeBetFlopCheck(
  decision: HorseDecision,
  player: SeatPlayer,
  gs: HorseGameStateV2,
  opts: { readonly omahaOpponentLifetimeHud?: unknown } | null | undefined,
  memoEquity: number | null | undefined,
  legalize: (cand: HorseDecision) => HorseDecision
): HorseDecision {
  if (decision.action !== 'check') return decision;
  if (!isPlo456HighSingleBoardCashScope(player, gs, opts)) return decision;
  if (String(gs.stage ?? '') !== 'flop') return decision;
  const board = gs.communityCards ?? [];
  if (board.length !== 3) return decision;
  const heroBet = fin(player.bet) ? Math.max(0, player.bet) : 0;
  const toCall = fin(gs.toCall)
    ? Math.max(0, gs.toCall)
    : Math.max(0, (gs.currentBet || 0) - heroBet);
  if (toCall > 0.005) return decision;
  if (countPreflopRaises(gs.actionHistory) < 2) return decision;

  const { streetStartSpr, liveOpps } = computeOmahaCashStreetStartSpr(player, gs);
  if (liveOpps.length !== 1 || !(streetStartSpr <= OMAHA_ULTRA_LOW_SPR_COMMIT_MAX + 1e-9)) {
    return decision;
  }
  const bInfo = analyzeBoard(board);
  if (bInfo.maxSuit >= 3) return decision;

  const hole = player.cards ?? [];
  const made = omahaMadeClass(hole, board);
  const topBoard = topBoardRankOf(board);
  const pocketRank = highestPocketPairRank(hole);
  const qualifiesCommit =
    made.category >= 4 ||
    pocketRank === 14 ||
    (pocketRank >= 13 && pocketRank > topBoard) ||
    (made.category === 3 && made.cls !== 'board2p' && (pocketRank >= 12 || made.cls === 'top2p'));
  if (!qualifiesCommit) return decision;
  if (fin(memoEquity) && memoEquity < OMAHA_ULTRA_LOW_SPR_MIN_EQ) return decision;

  const stack = fin(player.stack) ? Math.max(0, player.stack) : 0;
  const pot = fin(gs.pot) ? Math.max(0, gs.pot) : 0;
  if (!(stack > 0.005) || !(pot > 0.005)) return decision;
  const legalActions = Array.isArray(gs.legalActions)
    ? gs.legalActions
    : ['check', 'bet', 'all_in'];
  const maxR =
    fin(gs.maxRaiseTo) && gs.maxRaiseTo > 0 ? Math.min(gs.maxRaiseTo, stack) : Math.min(pot, stack);
  const minR =
    fin(gs.minRaiseTo) && gs.minRaiseTo > 0 ? gs.minRaiseTo : Math.min(maxR, gs.bigBlind || 1);
  if (maxR >= stack - 0.005 && legalActions.includes('all_in')) {
    const jammed = legalize({ ...decision, action: 'all_in', amount: undefined });
    if (jammed.action === 'all_in' || jammed.action === 'bet') return jammed;
  }
  if (!legalActions.includes('bet') || !(maxR >= minR - 1e-6)) return decision;
  const cand = legalize({ ...decision, action: 'bet', amount: round2(clamp(maxR, minR, stack)) });
  return cand.action === 'bet' || cand.action === 'all_in' ? cand : decision;
}

export interface OmahaEmpiricalSmallBetResponseRead {
  readonly weightedOpps: number;
  readonly blendedRaiseRate: number;
  readonly blendedFoldRate: number;
  readonly triggersMicroBetProtection: boolean;
}

const SMALL_RAISE_HUD_KEYS = ['f.rBet.s', 't.rBet.s', 'r.rBet.s'] as const;
const SMALL_FOLD_HUD_KEYS = [
  'f.fb.sm.hu',
  'f.fb.sm.mw',
  't.fb.sm.hu',
  't.fb.sm.mw',
  'r.fb.sm.hu',
  'r.fb.sm.mw',
] as const;

function sumHudKeys(
  src: Readonly<Record<string, HudCount>> | undefined,
  keys: readonly string[]
): [number, number] {
  if (!src) return [0, 0];
  let opps = 0;
  let hits = 0;
  for (const k of keys) {
    const c = src[k];
    if (Array.isArray(c) && fin(c[0]) && c[0] > 0 && fin(c[1])) {
      opps += c[0];
      hits += Math.min(c[0], Math.max(0, c[1]));
    }
  }
  return [opps, hits];
}

/**
 * Fix 6A: Smooth hand-1 Bayesian empirical small-bet response read (`mass = 4.0`), combining
 * exact-family `opponentHud` (`f/t/r.rBet.s` & `f/t/r.fb.sm.*`) with cross-context / cross-Omaha
 * `opponentRecord` (`exact + 0.7 * otherContexts + 0.5 * otherOmahaFamily`) so low-fold / small-bet
 * raisers (`0%-16.7%` fold, `16.7%-20%` raise like `markdachamp007`) adapt smoothly without gating
 * on `k1 = 16, z >= 1.75` cliffs. Identity-blind, pure read of installed decision packets.
 */
export function omahaBlendedSmallBetResponseRead(
  opponentId: string
): OmahaEmpiricalSmallBetResponseRead {
  const neutral: OmahaEmpiricalSmallBetResponseRead = {
    weightedOpps: 0,
    blendedRaiseRate: OMAHA_EMPIRICAL_SMALL_BET_RAISE_PRIOR,
    blendedFoldRate: OMAHA_EMPIRICAL_SMALL_BET_FOLD_PRIOR,
    triggersMicroBetProtection: false,
  };
  if (typeof opponentId !== 'string' || opponentId.length === 0) return neutral;

  const hudFam = decisionHudFamily();
  const hudOpp = hudFam ? decisionHudOpponent(opponentId, hudFam) : undefined;
  const hudEff = hudFam ? decisionHudCounts(opponentId, hudFam) : undefined;

  let raiseOpps = 0;
  let raiseHits = 0;
  let foldOpps = 0;
  let foldHits = 0;

  if (hudFam === 'plo4' || hudFam === 'plo5') {
    const lcRaise = sumHudKeys(hudOpp?.lc, SMALL_RAISE_HUD_KEYS);
    const effRaise = sumHudKeys(hudEff ?? hudOpp?.eff, SMALL_RAISE_HUD_KEYS);
    const bestRaise = lcRaise[0] >= effRaise[0] ? lcRaise : effRaise;
    raiseOpps += bestRaise[0];
    raiseHits += bestRaise[1];

    const lcFold = sumHudKeys(hudOpp?.lc, SMALL_FOLD_HUD_KEYS);
    const effFold = sumHudKeys(hudEff ?? hudOpp?.eff, SMALL_FOLD_HUD_KEYS);
    const bestFold = lcFold[0] >= effFold[0] ? lcFold : effFold;
    foldOpps += bestFold[0];
    foldHits += bestFold[1];
  }

  const recCtx = decisionRecordContext();
  const rec = decisionRecordOf(opponentId);
  const wag = recordWagerCellsOf(opponentId);
  if (recCtx && (rec || wag)) {
    // Blend cross-context & cross-Omaha-family empirical counts when exact HUD small-bet cells are sparse
    if (wag) {
      for (const fam of ['plo4', 'plo5', 'plo6'] as const) {
        if (fam === hudFam && raiseOpps > 0) continue;
        const w =
          fam === recCtx.family
            ? OMAHA_EMPIRICAL_CROSS_CTX_WEIGHT
            : OMAHA_EMPIRICAL_OTHER_OMAHA_WEIGHT;
        const fMap = wag[fam]?.f;
        if (!fMap) continue;
        for (const [k, pair] of Object.entries(fMap)) {
          if (!/^[ftr]\.raise\.(hu|mw)$/.test(k) || !Array.isArray(pair)) continue;
          if (fin(pair[0]) && pair[0] > 0 && fin(pair[1])) {
            raiseOpps += w * pair[0];
            raiseHits += w * Math.min(pair[0], Math.max(0, pair[1]));
          }
        }
      }
    }
    if (rec?.foldToBet) {
      const nArr = rec.foldToBet.n;
      const postOpps = rec.foldToBet.post?.[1] ?? 0;
      const postHits = rec.foldToBet.post?.[0] ?? 0;
      if (postOpps > 0) {
        const rate = clamp(postHits / postOpps, 0, 1);
        const exactN = Array.isArray(nArr) && fin(nArr[0]) ? Math.max(0, nArr[0]) : 0;
        const otherCtxN = Array.isArray(nArr) && fin(nArr[1]) ? Math.max(0, nArr[1]) : 0;
        const otherGameN = Array.isArray(nArr) && fin(nArr[2]) ? Math.max(0, nArr[2]) : 0;
        const extraWeight =
          (foldOpps === 0 ? exactN : 0) +
          OMAHA_EMPIRICAL_CROSS_CTX_WEIGHT * otherCtxN +
          OMAHA_EMPIRICAL_OTHER_OMAHA_WEIGHT * Math.min(12, otherGameN);
        if (extraWeight > 0) {
          foldOpps += extraWeight;
          foldHits += extraWeight * rate;
        }
      }
    }
  }

  const weightedOpps = Math.max(raiseOpps, foldOpps);
  if (!(weightedOpps > 0)) return neutral;

  const m = OMAHA_EMPIRICAL_SMALL_BET_PRIOR_MASS;
  const blendedRaiseRate =
    (raiseHits + m * OMAHA_EMPIRICAL_SMALL_BET_RAISE_PRIOR) / (raiseOpps + m);
  const blendedFoldRate = (foldHits + m * OMAHA_EMPIRICAL_SMALL_BET_FOLD_PRIOR) / (foldOpps + m);
  const triggersMicroBetProtection =
    weightedOpps >= OMAHA_EMPIRICAL_MIN_WEIGHTED_OPPS &&
    blendedFoldRate <= OMAHA_EMPIRICAL_LOW_FOLD_MAX &&
    blendedRaiseRate >= OMAHA_EMPIRICAL_RAISE_MIN;

  return {
    weightedOpps,
    blendedRaiseRate,
    blendedFoldRate,
    triggersMicroBetProtection,
  };
}

/**
 * Fix 6A (#64167804, #64171607, #64171105):
 *  1) Prohibits `< 0.45` pot (`20%-28%` pot) micro-bets in Omaha 3-bet/4-bet pots (`preflopRaises >= 2`)
 *     on flop or turn with vulnerable bare overpairs (`AA`/`KK`/`QQ` lacking nut flush draw or `>= 6`
 *     nut straight outs): upsizes to `0.62 * pot` when `+EV` to commit on a clean flop (`SPR <= 2.0`,
 *     unpaired, `< 3`-flush, non-4-straight, `equity >= 0.58`), or checks (`omahaSmallBetFilterAdmitsCheck`)!
 *  2) Applies `omahaBlendedSmallBetResponseRead` (`mass = 4.0`) against live opponents who empirically
 *     fold `<= 29%` and raise `>= 14.5%` vs small bets, checking vulnerable `cat <= 2` probes and
 *     upsizing strong made hands / `>= 8`-out flush+wrap combo draws (`#64171105`) to `0.62 * pot`!
 */
export function applyOmahaCashThreeBetMicroBetAndSmallBetBlendFilter(
  decision: HorseDecision,
  player: SeatPlayer,
  gs: HorseGameStateV2,
  opts: { readonly omahaOpponentLifetimeHud?: unknown } | null | undefined,
  memoEquity: number | null | undefined,
  legalize: (cand: HorseDecision) => HorseDecision
): HorseDecision {
  if (decision.action !== 'bet' || !fin(decision.amount) || !(decision.amount > 0)) return decision;
  if (!isPlo456HighSingleBoardCashScope(player, gs, opts)) return decision;
  const stage = String(gs.stage ?? '');
  if (stage !== 'flop' && stage !== 'turn' && stage !== 'river') return decision;
  const board = gs.communityCards ?? [];
  const hole = player.cards ?? [];
  if (board.length < 3 || hole.length < 4) return decision;
  const heroBet = fin(player.bet) ? Math.max(0, player.bet) : 0;
  const toCall = fin(gs.toCall)
    ? Math.max(0, gs.toCall)
    : Math.max(0, (gs.currentBet || 0) - heroBet);
  if (toCall > 0.005) return decision;
  const pot = fin(gs.pot) ? gs.pot : 0;
  const stack = fin(player.stack) ? player.stack : 0;
  if (!(pot > 0.005) || !(stack > 0.005)) return decision;
  const baseBetAmt = decision.amount;
  if (baseBetAmt >= stack - 0.005) return decision;
  const betFrac = baseBetAmt / pot;
  if (betFrac >= OMAHA_THREE_BET_MICRO_BET_MAX_FRAC - 1e-9) return decision;

  const liveActiveOpps = (gs.players ?? []).filter(
    (p) =>
      p &&
      p.seat !== player.seat &&
      !p.is_folded &&
      !p.is_sitting_out &&
      !p.is_all_in &&
      fin(p.stack) &&
      p.stack > 0
  );
  if (liveActiveOpps.length === 0) return decision;

  const made = omahaMadeClass(hole, board);
  const cat = made.category;
  const drawsLive = stage === 'flop' || stage === 'turn';
  const draw = drawsLive ? omahaDrawQuality(hole, board, false) : null;
  const bInfo = analyzeBoard(board);
  const topBoard = topBoardRankOf(board);
  const pocketRank = highestPocketPairRank(hole);
  const isOverpair = pocketRank >= 12 && pocketRank > topBoard;
  const hasNutDraw = !!draw && (draw.nutFlushDraw || draw.nutStraightOuts >= 6);

  const upsizeToCommitment = (): HorseDecision => {
    const bb = fin(gs.bigBlind) && gs.bigBlind > 0 ? gs.bigBlind : 1;
    const step = bb >= 1 ? 1 : 0.01;
    const minR = fin(gs.minRaiseTo) && gs.minRaiseTo > 0 ? gs.minRaiseTo : bb;
    const oppMax = Math.max(minR, ...liveActiveOpps.map((o) => o.stack));
    const vi = variantInfo(gs.gameVariant);
    const rawMax =
      fin(gs.maxRaiseTo) && gs.maxRaiseTo > 0 ? gs.maxRaiseTo : vi.isPotLimit ? pot : stack;
    const maxR = Math.min(rawMax, stack, Math.max(minR, oppMax));
    const rawTarget = round2(pot * OMAHA_THREE_BET_COMMIT_UPSIZE_FRAC);
    const snapped = Math.round(rawTarget / step) * step;
    const clamped = round2(clamp(snapped, Math.min(minR, maxR), maxR));
    if (!(clamped > baseBetAmt + 0.005)) return decision;
    const cand: HorseDecision =
      clamped >= stack - 0.005
        ? { ...decision, action: 'all_in', amount: undefined }
        : { ...decision, action: 'bet', amount: clamped };
    const legal = legalize(cand);
    if (
      legal.action === 'all_in' ||
      (legal.action === 'bet' && fin(legal.amount) && legal.amount > baseBetAmt + 0.005)
    ) {
      const out: HorseDecision = { ...decision, action: legal.action };
      if (fin(legal.amount)) out.amount = legal.amount;
      else delete out.amount;
      return out;
    }
    return decision;
  };

  // (1) Omaha 3-bet+ pot micro-bet floor on flop/turn with vulnerable bare overpair (#64167804, #64171607)
  const preflopRaises = countPreflopRaises(gs.actionHistory);
  const vulnerableBareOverpair =
    (stage === 'flop' || stage === 'turn') &&
    isOverpair &&
    !hasNutDraw &&
    (cat === 2 || (cat === 3 && made.cls === 'board2p'));
  if (preflopRaises >= 2 && vulnerableBareOverpair) {
    const { streetStartSpr } = computeOmahaCashStreetStartSpr(player, gs);
    const ultraShallowOverpairCommit =
      (pocketRank === 14 && streetStartSpr <= 1.15) || (pocketRank >= 13 && streetStartSpr <= 0.85);
    const cleanFlopCommitUpsize =
      stage === 'flop' &&
      !bInfo.paired &&
      bInfo.maxSuit < 3 &&
      !bInfo.fourStraight &&
      ((ultraShallowOverpairCommit && (!fin(memoEquity) || memoEquity >= 0.48)) ||
        (streetStartSpr <= OMAHA_THREE_BET_UPSIZE_MAX_SPR &&
          (fin(memoEquity) ? memoEquity >= OMAHA_THREE_BET_UPSIZE_MIN_EQ : pocketRank === 14)));
    if (cleanFlopCommitUpsize) {
      const upsized = upsizeToCommitment();
      if (upsized !== decision) return upsized;
    }
    if (omahaSmallBetFilterAdmitsCheck(player, gs, baseBetAmt)) {
      const checked: HorseDecision = { ...decision, action: 'check' };
      delete checked.amount;
      return checked;
    }
    // Paired-board overpair (`cat === 3, cls === 'board2p'`) where `wager_rules` forbids `bet -> check`:
    // replace `< 0.45` pot micro-c-bet (`20%-28%` pot) with a non-exploitable `62%` pot commitment size (#64171607).
    if (!fin(memoEquity) || memoEquity >= 0.5) {
      const upsized = upsizeToCommitment();
      if (upsized !== decision) return upsized;
    }
  }

  // (2) Smooth Bayesian empirical small-bet response filter (#64167804, #64171105, #64171607)
  const stickySmallBetRaiser = liveActiveOpps.some(
    (opp) => omahaBlendedSmallBetResponseRead(opp.user_id).triggersMicroBetProtection
  );
  if (!stickySmallBetRaiser) return decision;

  if (omahaSmallBetFilterAdmitsCheck(player, gs, baseBetAmt)) {
    const checked: HorseDecision = { ...decision, action: 'check' };
    delete checked.amount;
    return checked;
  }

  const hasStrongWrapOrComboDraw =
    !!draw &&
    (hasNutDraw ||
      (draw.straightOuts >= 8 && (draw.nutFlushDraw || draw.dominatedFlushDraw)) ||
      (draw.bigWrap && draw.straightOuts >= 9));
  const shouldUpsizeStrongOrCombo =
    cat >= 4 ||
    (cat === 3 && made.cls !== 'board2p') ||
    (hasStrongWrapOrComboDraw && (!fin(memoEquity) || memoEquity >= 0.5));
  if (shouldUpsizeStrongOrCombo) {
    return upsizeToCommitment();
  }

  return decision;
}

export interface OmahaHoleStructureFacts {
  readonly holeCount: number;
  readonly acesCount: number;
  readonly kingsCount: number;
  readonly queensCount: number;
  readonly maxSuit: number;
  readonly twoSuits: number;
  readonly hasNutAceSuit: boolean;
  readonly broadwayCount: number;
  readonly distinctHighNinePlus: number;
  readonly hasFourCardTightWindow: boolean;
  readonly highestPairRank: number;
  readonly lowestPairRank: number;
  readonly hasTripsOrQuadsInHand: boolean;
}

export function analyzeOmahaHoleStructure(hole: readonly Card[]): OmahaHoleStructureFacts {
  const suitCounts = new Map<string, number>();
  const rankCounts = new Map<number, number>();
  for (const c of hole) {
    const s = String(c.suit ?? '').toLowerCase();
    suitCounts.set(s, (suitCounts.get(s) ?? 0) + 1);
    const rv = RANK_VALUES[c.rank as keyof typeof RANK_VALUES] ?? 0;
    if (rv > 0) rankCounts.set(rv, (rankCounts.get(rv) ?? 0) + 1);
  }
  let maxSuit = 0;
  let twoSuits = 0;
  for (const n of suitCounts.values()) {
    if (n > maxSuit) maxSuit = n;
    if (n >= 2) twoSuits++;
  }
  let hasNutAceSuit = false;
  for (const c of hole) {
    if (c.rank === 'A' && (suitCounts.get(String(c.suit ?? '').toLowerCase()) ?? 0) >= 2) {
      hasNutAceSuit = true;
      break;
    }
  }
  let broadwayCount = 0;
  let distinctHighNinePlus = 0;
  let highestPairRank = 0;
  let lowestPairRank = 99;
  let hasTripsOrQuadsInHand = false;
  for (const [rv, cnt] of rankCounts) {
    if (rv >= 10) broadwayCount += cnt;
    if (rv >= 9) distinctHighNinePlus++;
    if (cnt >= 3) hasTripsOrQuadsInHand = true;
    if (cnt >= 2) {
      if (rv > highestPairRank) highestPairRank = rv;
      if (rv < lowestPairRank) lowestPairRank = rv;
    }
  }
  const sortedDistinct = [...rankCounts.keys()].filter((v) => v >= 6).sort((a, b) => a - b);
  let hasFourCardTightWindow = false;
  for (let i = 0; i + 3 < sortedDistinct.length; i++) {
    if (sortedDistinct[i + 3]! - sortedDistinct[i]! <= 4) {
      hasFourCardTightWindow = true;
      break;
    }
  }
  return {
    holeCount: hole.length,
    acesCount: rankCounts.get(14) ?? 0,
    kingsCount: rankCounts.get(13) ?? 0,
    queensCount: rankCounts.get(12) ?? 0,
    maxSuit,
    twoSuits,
    hasNutAceSuit,
    broadwayCount,
    distinctHighNinePlus,
    hasFourCardTightWindow,
    highestPairRank,
    lowestPairRank: lowestPairRank === 99 ? 0 : lowestPairRank,
    hasTripsOrQuadsInHand,
  };
}

/**
 * Fix 4 (#64171936 CO `[6h Tc 2c Kh Ac]`, #64172054 CO `[Ac Qc 5d Tc 9s]`, #64170273 `[7h Qh Qc 5s Jh]`):
 * Recognizes quality nut-Ace-suited broadways and coordinated high-pair broadways so opponent-behind
 * tightening never dumps +EV opens into `p.open_fold` -> `vpip_floor_limp` -> auto-fold!
 */
export function isOmahaQualityFirstInOpenPlayable(
  hole: readonly Card[],
  position: 'early' | 'middle' | 'late' | 'sb' | 'bb'
): { readonly immuneToManiacTighten: boolean; readonly forceLateFirstInOpen: boolean } {
  if (!Array.isArray(hole) || hole.length < 4) {
    return { immuneToManiacTighten: false, forceLateFirstInOpen: false };
  }
  const st = analyzeOmahaHoleStructure(hole);
  if (st.hasTripsOrQuadsInHand || st.maxSuit >= 4) {
    return { immuneToManiacTighten: false, forceLateFirstInOpen: false };
  }
  const maxAllowedSuit = st.holeCount >= 5 ? 3 : 2;
  if (st.maxSuit > maxAllowedSuit) {
    return { immuneToManiacTighten: false, forceLateFirstInOpen: false };
  }

  // Nut-Ace suited + >= 2 other broadways (total >= 3 broadways incl. the Ace, no AA):
  // e.g. #64171936 [6h Tc 2c Kh Ac] (AcTc2c + Kh6h, 3 broadways, 2 suits),
  //      #64172054 [Ac Qc 5d Tc 9s] (AcQcTc, 3 broadways + 9s, 4 ranks >= 9).
  const nutAceBroadway =
    st.acesCount === 1 &&
    st.hasNutAceSuit &&
    st.broadwayCount >= 3 &&
    (st.twoSuits >= 2 || st.distinctHighNinePlus >= 4 || (st.holeCount === 4 && st.maxSuit <= 2));

  // High pair QQ+/KK+/AA with suitedness & broadway coordination (e.g. #64170273 [7h Qh Qc 5s Jh] QQJ75s)
  const coordinatedHighPair =
    st.highestPairRank >= 12 &&
    st.twoSuits >= 1 &&
    (st.highestPairRank === 14 || st.broadwayCount >= 3 || st.hasFourCardTightWindow);

  // Suited 3-broadway connected structure in 4-card PLO4 (e.g. #64168050 [2h Ad Kh Jh])
  const plo4ThreeBroadwaySuited = st.holeCount === 4 && st.broadwayCount >= 3 && st.twoSuits >= 1;

  const immuneToManiacTighten =
    nutAceBroadway ||
    coordinatedHighPair ||
    plo4ThreeBroadwaySuited ||
    (st.twoSuits >= 2 && st.hasFourCardTightWindow && st.maxSuit <= 2);

  const forceLateFirstInOpen =
    position === 'late' && nutAceBroadway && (st.twoSuits >= 2 || st.distinctHighNinePlus >= 4);

  return { immuneToManiacTighten, forceLateFirstInOpen };
}

export interface OmahaOopReraiseCallGuardInput {
  readonly hole: readonly Card[];
  readonly raises: number;
  readonly inPosition: boolean;
  readonly heroRaisedEarlier: boolean;
  readonly closedAllInCall: boolean;
  readonly potOdds: number;
  readonly toCallChips: number;
  readonly heroInvestedChips: number;
  readonly effectiveStackTotalChips: number;
  readonly postCallSpr: number;
}

/**
 * Fix 5 (#64171994, #64172614, #64170800, #64171494, #64171769, #64172093, #64168022):
 * Blocks structural OOP torch calls in 4/5/6-card high-only Omaha facing a 3-bet (`raises === 2`)
 * or 4-bet / limp-4-bet (`raises >= 3`) when `!inPosition` and `!closedAllInCall`:
 *  1) OOP cold-call or squeeze-overcall of a 3-bet (`raises === 2 && !heroRaisedEarlier`):
 *     - Rejects 3-of-a-suit flush-clogged hands (`maxSuit >= 3`, #64170800 `[Ah As 3h Qh Kd]`).
 *     - Rejects rainbow or single-suited non-nut / uncoordinated hands (#64171994 `[4s Kh 8c 5d Qc]`,
 *       #64171494 `[Ah Ks Jh 6d Qs]`, #64171769 `[Jc 9d Th 9s Qh]`, #64172093 `[8h Ad 5s Js 8d]`),
 *       requiring clean double-suited coordinated/premium structure in 5/6-card Omaha (or double-suited /
 *       nut-Ace-suited 4-card connected rundown in PLO4).
 *  2) OOP opener facing a full-sized IP 3-bet (`raises === 2 && heroRaisedEarlier`):
 *     - Rejects low pocket-pair `22-88` single-suited non-nut hands (`#64168022` `[Tc 4c 4h Jh]`) and
 *       `maxSuit >= 3` flush-clogged non-AA hands when `potOdds >= 0.26` and `postCallSpr > 1.2`.
 *  3) OOP facing a 4-bet or limp-4-bet (`raises >= 3 && !inPosition`, #64172614 `[3d Jd Td Th 2h]`):
 *     - When not already pot-committed (`heroInvestedChips < 0.28 * effectiveStackTotalChips` and
 *       `toCallChips > 0.28 * effectiveStackTotalChips`), requires clean `AA` (`acesCount === 2 && maxSuit <= 2`)
 *       or double-suited (`twoSuits >= 2 && maxSuit <= 2`) `KK`/`QQ` or 4-card nut-suited rundown
 *       without clogging pairs `<= J`.
 */
export function shouldBlockOmahaOopThreeBetOrFourBetCall(
  input: OmahaOopReraiseCallGuardInput
): boolean {
  if (input.inPosition || input.closedAllInCall) return false;
  if (!(input.potOdds > TOKEN_CALL_PRICE + 1e-9)) return false;
  if (!Array.isArray(input.hole) || input.hole.length < 4) return false;
  if (input.raises < 2) return false;

  const effTotal = Math.max(1e-9, input.effectiveStackTotalChips);
  const investedShare = input.heroInvestedChips / effTotal;
  if (investedShare >= OMAHA_OOP_FOUR_BET_COMMIT_SHARE - 1e-9) return false;

  const st = analyzeOmahaHoleStructure(input.hole);
  if (st.hasTripsOrQuadsInHand || st.maxSuit >= 4) return true;

  // (3) Facing a 4-bet or limp-4-bet OOP (`raises >= 3`, #64172614 `[3d Jd Td Th 2h]` calling 47.5 bb OOP!)
  if (input.raises >= 3) {
    const cleanAces = st.acesCount === 2 && st.maxSuit <= 2;
    if (cleanAces) return false;
    const premiumDsFourBetContinue =
      st.twoSuits >= 2 &&
      st.maxSuit <= 2 &&
      ((st.highestPairRank >= 12 && (st.lowestPairRank === 0 || st.lowestPairRank >= 12)) ||
        (st.highestPairRank === 0 && st.hasFourCardTightWindow && st.hasNutAceSuit));
    if (
      !premiumDsFourBetContinue &&
      (input.toCallChips > OMAHA_OOP_FOUR_BET_COMMIT_SHARE * effTotal || !input.heroRaisedEarlier)
    ) {
      return true;
    }
    return false;
  }

  // `raises === 2` (facing a 3-bet OOP):
  // (1) Cold-caller or squeeze-overcaller OOP (`!heroRaisedEarlier`)
  if (!input.heroRaisedEarlier) {
    // 3+ cards of the same suit clog nut flush equity OOP 3-way (#64170800 `[Ah As 3h Qh Kd]`)
    if (st.maxSuit >= 3) return true;
    if (st.acesCount === 2) {
      // Clean AA (`maxSuit <= 2`) in SB/BB facing open + 3-bet should 4-bet (handled upstream) or defend if suited/coordinated;
      // unsuited uncoordinated rainbow AA cold-flatting OOP 3-way is blocked.
      return st.twoSuits === 0 && !st.hasFourCardTightWindow;
    }
    if (st.holeCount >= 5) {
      // 5/6-card PLO5/PLO6 OOP cold-call / squeeze-overcall requires double-suited (`twoSuits >= 2`, `maxSuit <= 2`)
      // plus coordinated rundown or high pair `QQ+` (without a low clogging pair `<= T`).
      if (st.twoSuits < 2) return true;
      if (st.lowestPairRank > 0 && st.lowestPairRank <= 10) return true;
      return !(
        st.highestPairRank >= 12 ||
        st.hasFourCardTightWindow ||
        (st.hasNutAceSuit && st.broadwayCount >= 3)
      );
    }
    // 4-card PLO4 OOP cold-call / squeeze-overcall:
    if (st.lowestPairRank > 0 && st.lowestPairRank <= 9 && st.twoSuits < 2) return true;
    if (st.twoSuits >= 2) {
      return !(st.highestPairRank >= 11 || st.hasFourCardTightWindow || st.broadwayCount >= 3);
    }
    return !(st.hasNutAceSuit && st.hasFourCardTightWindow && st.highestPairRank === 0);
  }

  // (2) Hero OPENED earlier and now faces an IP 3-bet OOP (`heroRaisedEarlier && !inPosition`, #64168022 `[Tc 4c 4h Jh]`)
  if (st.acesCount === 2) return false;
  if (input.potOdds >= 0.26 && input.postCallSpr > 1.2) {
    if (st.maxSuit >= 3 && st.twoSuits < 2) return true;
    // Low pocket pair 22-88 single-suited / rainbow without Nut-Ace suit, OR disconnected low pair 22-77 (#64168022 `JT44` double-suited)
    if (
      st.highestPairRank >= 2 &&
      st.highestPairRank <= 8 &&
      !st.hasNutAceSuit &&
      (st.twoSuits < 2 ||
        (st.highestPairRank <= 7 && !st.hasFourCardTightWindow && st.broadwayCount <= 2))
    ) {
      return true;
    }
    // Completely rainbow uncoordinated non-AA/KK hand OOP vs full-sized 3-bet
    if (st.twoSuits === 0 && st.highestPairRank < 13 && !st.hasFourCardTightWindow) {
      return true;
    }
  }
  return false;
}
/**
 * Fix 5 (#64167714 `[As 9d 3h Ac]` CO vs BTN `30%` 3-bet):
 * Never fold `AAxx` (`acesCount === 2`, `maxSuit <= 2` or rainbow `AA`) heads-up (`callers === 0`)
 * when Hero opened in PLO4/PLO5/PLO6 and faces an IP 3-bet at `<= 130 bb` effective and `potOdds <= 0.38`.
 * Routes suited/wide-3B-faced `AAxx` to `'four_bet'` when legal & non-overdeep, and rainbow `AAxx`
 * to `'four_bet'` (vs measured wide 3-bettor at `<= 115 bb`) or `'call'` so `AA` never folds to
 * `p.three_bet_faced_fold`!
 */
export function evaluateOmahaOpenerAcesFacingHeadsUpThreeBet(input: {
  readonly hole: readonly Card[];
  readonly raises: number;
  readonly callers: number;
  readonly heroOpened: boolean;
  readonly effectiveStackBB: number;
  readonly potOdds: number;
  readonly toCallChips: number;
  readonly heroStackChips: number;
  readonly wideThreeBettor: boolean;
  readonly tightThreeBettor: boolean;
  readonly canRaise: boolean;
}): 'four_bet' | 'call' | null {
  if (input.raises !== 2 || input.callers !== 0 || !input.heroOpened) return null;
  if (input.tightThreeBettor) return null;
  if (input.effectiveStackBB > OMAHA_OPENER_ACES_HU_MAX_EFF_BB + 1e-9) return null;
  if (input.potOdds > OMAHA_OPENER_ACES_HU_MAX_ODDS + 1e-9) return null;
  if (!Array.isArray(input.hole) || input.hole.length < 4) return null;

  const st = analyzeOmahaHoleStructure(input.hole);
  if (st.acesCount !== 2 || st.hasTripsOrQuadsInHand || st.maxSuit >= 4) return null;

  const affordableFourBet =
    input.canRaise &&
    input.heroStackChips > input.toCallChips + 1e-6 &&
    input.toCallChips <= input.heroStackChips * 0.4;
  if (
    affordableFourBet &&
    st.maxSuit <= 2 &&
    (st.twoSuits >= 1 || (input.wideThreeBettor && input.effectiveStackBB <= 115))
  ) {
    return 'four_bet';
  }
  return 'call';
}
