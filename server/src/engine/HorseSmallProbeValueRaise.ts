/**
 * Punish tiny <= 33% pot turn and river blocker probes for value (PLO4, PLO5, and 2-card NLH).
 *
 * Calibrated separately by game (Dan's strict cross-game law):
 *  - 2-card No-Limit Hold'em: on non-paired boards, hole-card sets (pocket pair matching board
 *    without 3-flush or 4-straight threat), undominated straights without flush threat, and
 *    nut/second-nut flushes (nut flush required on 4-flush boards); on paired boards, hole-card
 *    non-underfull full houses, quads, or straight flushes (beating > 88% of <= 33% probe ranges).
 *  - 4-card / 5-card Pot-Limit Omaha: on paired boards, quads/straight flush, top full house
 *    (`boatsAbove === 0`), or second-nut full house (`boatsAbove === 1 && quads <= 1`) backed by
 *    a pocket pair boat or a blocker to a higher board rank; on unpaired boards, straight flush,
 *    nut flush (`higherFlushRanks === 0`), or nut straight without flush possible (`straightIsNut
 *    && !flushPossible`, requiring a real redraw on the turn and terminal nut straight on the
 *    river) (beating > 85% of <= 33% probe ranges).
 *
 * Strict invariants:
 *  - Never raises on 4-flush or 4-straight boards without the exact street nuts.
 *  - Never overrides `omahaRiverNutRaiseOnly` or `omahaTurnRiverRaiseNeedsNuts` against > 33% pot bets.
 *  - Queries `decisionOpponentKnowledge` (`foldToBet`) and withholds the value raise when the
 *    prober is a verified shared-memory super-folder whose fold rate destroys raise EV relative
 *    to flat-calling.
 *  - Deterministic, identity-blind, zero `fastRandom()`, zero `Math.random()`, zero `Date.now()`.
 */
import type { Card, HorseDecision, SeatPlayer } from '../types.js';
import {
  nlhNutStatus,
  omahaBoatsAbove,
  omahaDrawQuality,
  omahaNutStatus,
  scoreHoldem,
  scoreOmahaHiPartial,
  variantInfo,
  type VariantInfo,
} from './HorseEval.js';
import { holdemDecisionTimestampOf } from './HorseHoldemSharedAggressorWidth.js';
import type { HorseDecideOpts, HorseGameStateV2 } from './HorseLogic.js';
import { omahaCurrentNuts } from './HorseOmahaCurrentNuts.js';
import { omahaTurnRedrawShare } from './HorseOmahaMadeHandDefense.js';
import { omahaBettorUserIdOf, omahaDecisionTimestampOf } from './HorseOmahaSharedAggressorWidth.js';
import { peopleAverageOf } from './HorseOpponentPeopleAverages.js';
import { hasRiverNuts } from './HorseRiverNuts.js';
import { decisionOpponentKnowledge } from './opponentKnowledge/decisionOpponentKnowledge.js';
import { setPlo4W8eHardeningActive } from './plo4/Plo4LivePolicy.js';

/** Maximum probe size (`toCall / (pot - toCall) <= 0.33`) eligible for small-probe value raising. */
export const SMALL_PROBE_MAX_BET_TO_POT = 0.33;
/** Lower bound of priced value-raise band as a fraction of `(pot + toCall)`. */
export const SMALL_PROBE_MIN_RAISE_FRAC = 0.65;
/** Midpoint of priced value-raise band as a fraction of `(pot + toCall)`. */
export const SMALL_PROBE_MID_RAISE_FRAC = 0.72;
/** Upper bound of priced value-raise band as a fraction of `(pot + toCall)`. */
export const SMALL_PROBE_MAX_RAISE_FRAC = 0.8;
/** Verified shared-memory `foldToBet` threshold above which super-folding destroys thin value-raise EV. */
export const SMALL_PROBE_SUPER_FOLDER_FOLD_RATE = 0.68;
/** Minimum expected-value gain (as a share of `pot + toCall`) required to raise over flat-calling. */
export const SMALL_PROBE_MIN_EV_GAIN_SHARE = 0.015;
/** Minimum unseen river nut-redraw share (`~4+` clean outs) for an unpaired turn PLO nut straight. */
export const SMALL_PROBE_TURN_REDRAW_MIN_SHARE = 0.08;
/** Default Hold'em postflop `foldToBet` population prior when people table cell is absent. */
export const SMALL_PROBE_NLH_DEFAULT_FOLD_PRIOR = 0.46;
/** Default Omaha postflop `foldToBet` population prior when people table cell is absent. */
export const SMALL_PROBE_OMAHA_DEFAULT_FOLD_PRIOR = 0.42;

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

function toCallOf(hero: SeatPlayer, gs: HorseGameStateV2): number {
  const heroBet = fin(hero.bet) ? Math.max(0, hero.bet) : 0;
  return fin(gs.toCall)
    ? Math.max(0, gs.toCall)
    : Math.max(0, (fin(gs.currentBet) ? gs.currentBet : 0) - heroBet);
}

/** Detects 4-flush (`>= 4` board cards of one suit) and 4-straight (`>= 4` board ranks in one 5-rank window). */
export function isFourFlushOrFourStraightBoard(
  board: readonly Card[],
  shortDeck: boolean
): { fourFlush: boolean; fourStraight: boolean } {
  const suitCounts = new Map<string, number>();
  const ranks = new Set<number>();
  for (const c of board) {
    suitCounts.set(c.suit, (suitCounts.get(c.suit) ?? 0) + 1);
    const rv = RANK_VAL[c.rank] ?? 0;
    if (rv > 0) {
      ranks.add(rv);
      if (rv === 14) ranks.add(shortDeck ? 5 : 1);
    }
  }
  let maxSuit = 0;
  for (const n of suitCounts.values()) if (n > maxSuit) maxSuit = n;

  let fourStraight = false;
  const minLo = shortDeck ? 5 : 1;
  for (let lo = minLo; lo <= 10; lo++) {
    let inWindow = 0;
    for (let r = lo; r <= lo + 4; r++) {
      if (ranks.has(r)) inWindow++;
    }
    if (inWindow >= 4) {
      fourStraight = true;
      break;
    }
  }
  return { fourFlush: maxSuit >= 4, fourStraight };
}

interface ProbeSpot {
  readonly street: 'turn' | 'river';
  readonly variant: 'nlh' | 'plo4' | 'plo5' | 'plo6';
  readonly toCall: number;
  readonly pot: number;
  readonly potBeforeBet: number;
  readonly betToPot: number;
  readonly currentBet: number;
  readonly bettorUserId: string | null;
  readonly maxOppBehind: number;
}

function parseSmallProbeSpot(hero: SeatPlayer, gs: HorseGameStateV2): ProbeSpot | null {
  const street = gs.stage === 'turn' ? 'turn' : gs.stage === 'river' ? 'river' : null;
  if (street === null) return null;
  const variantRaw = String(gs.gameVariant ?? '').toLowerCase();
  if (
    variantRaw !== 'nlh' &&
    variantRaw !== 'plo4' &&
    variantRaw !== 'plo5' &&
    variantRaw !== 'plo6'
  ) {
    return null;
  }
  const vi = variantInfo(variantRaw);
  if (vi.isFixedLimit || gs.bettingStructure === 'fixed_limit' || vi.isShortDeck) return null;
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
  const board = gs.communityCards ?? [];
  if (board.length !== (street === 'turn' ? 4 : 5)) return null;
  if (!Array.isArray(hero.cards) || hero.cards.length !== vi.holeCount) return null;
  if (hero.is_folded || hero.is_all_in || hero.is_sitting_out) return null;

  const heroBet = fin(hero.bet) ? Math.max(0, hero.bet) : 0;
  if (heroBet > 0.005) return null;
  const toCall = toCallOf(hero, gs);
  const stack = fin(hero.stack) ? Math.max(0, hero.stack) : 0;
  const pot = fin(gs.pot) ? Math.max(0, gs.pot) : 0;
  if (!(toCall > 0.005) || !(stack > toCall + 0.005) || !(pot > toCall + 0.005)) return null;

  const potBeforeBet = pot - toCall;
  const betToPot = toCall / potBeforeBet;
  if (!(betToPot > 0) || betToPot > SMALL_PROBE_MAX_BET_TO_POT + 1e-9) return null;

  if (
    Array.isArray(gs.legalActions) &&
    !gs.legalActions.includes('raise') &&
    !gs.legalActions.includes('all_in')
  ) {
    return null;
  }

  // Must face a single probe lead on this street (not an already-raised multi-bet war).
  const hist = gs.actionHistory ?? [];
  let streetWagers = 0;
  let bettorSeat: number | null = null;
  let bettorUserId: string | null = null;
  for (const a of hist) {
    if (a.stage !== street) continue;
    if (
      a.action === 'bet' ||
      a.action === 'raise' ||
      (a.action === 'all_in' && (a.amount ?? 0) > 0)
    ) {
      streetWagers++;
      bettorSeat = a.seat;
      bettorUserId = typeof a.userId === 'string' && a.userId.length > 0 ? a.userId : null;
    }
  }
  if (streetWagers > 1) return null;

  const liveOpps = (gs.players ?? []).filter(
    (p) => p.seat !== hero.seat && !p.is_folded && !p.is_sitting_out
  );
  if (liveOpps.length === 0) return null;
  let maxOppBehind = 0;
  for (const p of liveOpps) {
    if (!p.is_all_in && fin(p.stack) && p.stack > maxOppBehind) maxOppBehind = p.stack;
    if (bettorUserId === null && bettorSeat !== null && p.seat === bettorSeat && p.user_id) {
      bettorUserId = p.user_id;
    }
  }
  if (!(maxOppBehind > 0.005)) return null;
  if (bettorUserId === null && variantRaw !== 'nlh') {
    bettorUserId = omahaBettorUserIdOf(gs, street);
  }
  if (bettorUserId === null && liveOpps.length === 1) {
    bettorUserId = liveOpps[0]?.user_id ?? null;
  }

  const currentBet = fin(gs.currentBet) && gs.currentBet > 0 ? gs.currentBet : toCall;
  return {
    street,
    variant: variantRaw,
    toCall,
    pot,
    potBeforeBet,
    betToPot,
    currentBet,
    bettorUserId,
    maxOppBehind,
  };
}

function hasPocketPairBoatOrHigherRankBlocker(
  hole: readonly Card[],
  board: readonly Card[]
): boolean {
  const boardRankCounts = new Map<string, number>();
  for (const c of board) boardRankCounts.set(c.rank, (boardRankCounts.get(c.rank) ?? 0) + 1);
  const holeRankCounts = new Map<string, number>();
  for (const c of hole) holeRankCounts.set(c.rank, (holeRankCounts.get(c.rank) ?? 0) + 1);

  const heroScore =
    board.length === 5
      ? scoreOmahaHiPartial([...hole], [...board])
      : scoreOmahaHiPartial([...hole], [...board]);
  if (Math.floor(heroScore / 0x100000) < 7) return false;

  // Check if Hero's full house uses a pocket pair matching an unpaired board rank (e.g. QQ on K-K-Q-4-2)
  // OR Hero holds a blocker to a higher unpaired board rank that could form the one higher full house.
  let maxUnpairedBoardRankVal = 0;
  for (const [bRank, bCount] of boardRankCounts) {
    const rv = RANK_VAL[bRank] ?? 0;
    if (bCount === 1 && rv > maxUnpairedBoardRankVal) maxUnpairedBoardRankVal = rv;
  }
  for (const [rank, count] of holeRankCounts) {
    if (count >= 2 && (boardRankCounts.get(rank) ?? 0) === 1) return true;
    if (
      maxUnpairedBoardRankVal > 0 &&
      (RANK_VAL[rank] ?? 0) === maxUnpairedBoardRankVal &&
      (boardRankCounts.get(rank) ?? 0) === 1
    ) {
      return true;
    }
  }
  return false;
}

function omahaExactStreetNuts(
  hero: SeatPlayer,
  gs: HorseGameStateV2,
  street: 'turn' | 'river'
): boolean {
  if (street === 'river') return hasRiverNuts(hero, gs);
  const cur = omahaCurrentNuts(
    hero.cards ?? [],
    gs.communityCards ?? [],
    hero.knownDeadCards ?? []
  );
  return cur?.nuts === true;
}

function hasSecondNutKingOrQueenFlushWithBoardRoyals(
  hole: readonly Card[],
  board: readonly Card[]
): boolean {
  const boardSuitCounts = new Map<string, number>();
  for (const c of board) boardSuitCounts.set(c.suit, (boardSuitCounts.get(c.suit) ?? 0) + 1);
  let flushSuit: string | null = null;
  for (const [s, cnt] of boardSuitCounts) {
    if (cnt === 3) flushSuit = s;
  }
  if (flushSuit === null) return false;
  const boardFlushRanks = new Set(board.filter((c) => c.suit === flushSuit).map((c) => c.rank));
  const heroFlushCards = hole.filter((c) => c.suit === flushSuit);
  if (heroFlushCards.length < 2) return false;
  const heroTopRankVal = Math.max(...heroFlushCards.map((c) => RANK_VAL[c.rank] ?? 0));
  // Requires at least Queen-high flush (Q or K) with Ace or King of the flush suit on the board (#63743118).
  if (heroTopRankVal < 12) return false;
  return boardFlushRanks.has('A') || boardFlushRanks.has('K');
}

function omahaSmallProbeHandEquity(
  hero: SeatPlayer,
  gs: HorseGameStateV2,
  spot: ProbeSpot
): number | null {
  if (spot.variant !== 'plo4' && spot.variant !== 'plo5' && spot.variant !== 'plo6') return null;
  const hole = hero.cards ?? [];
  const board = gs.communityCards ?? [];
  const dead = hero.knownDeadCards ?? [];
  const danger = isFourFlushOrFourStraightBoard(board, false);
  const exactNuts = omahaExactStreetNuts(hero, gs, spot.street);
  if ((danger.fourFlush || danger.fourStraight) && !exactNuts) return null;

  const ns = omahaNutStatus(hole, board);
  const paired = new Set(board.map((c) => c.rank)).size < board.length;

  if (paired) {
    if (ns.category >= 8) return 0.96;
    if (ns.category !== 7) return null;
    const above = omahaBoatsAbove(hole, board);
    if (above.boats === 0) return exactNuts ? 0.95 : 0.91;
    if (
      above.boats === 1 &&
      above.quads <= 1 &&
      hasPocketPairBoatOrHigherRankBlocker(hole, board)
    ) {
      return 0.87;
    }
    return null;
  }

  // Unpaired board
  if (ns.category >= 8) return 0.97;
  if (ns.category === 6 && ns.higherFlushRanks === 0) {
    if (spot.street === 'river') return exactNuts ? 0.95 : 0.91;
    return 0.89;
  }
  if (
    spot.street === 'river' &&
    ns.category === 6 &&
    ns.higherFlushRanks === 1 &&
    hasSecondNutKingOrQueenFlushWithBoardRoyals(hole, board)
  ) {
    return 0.9;
  }
  if (ns.category === 5 && ns.straightIsNut && !ns.flushPossible) {
    if (spot.street === 'river') return 0.91;
    const draw = omahaDrawQuality(hole, board);
    const redrawShare = omahaTurnRedrawShare(hole, board, dead);
    const hasRedraw =
      draw.nutFlushDraw ||
      draw.dominatedFlushDraw ||
      draw.straightOuts > 4 ||
      redrawShare >= SMALL_PROBE_TURN_REDRAW_MIN_SHARE;
    return hasRedraw ? 0.88 : null;
  }
  return null;
}

function nlhIsNutStraight(ns: ReturnType<typeof nlhNutStatus>): boolean {
  return ns.heroStraightTop > 0 && ns.heroStraightTop >= ns.maxStraightTop;
}

function nlhExactStreetNuts(
  hole: readonly Card[],
  board: readonly Card[],
  ns: ReturnType<typeof nlhNutStatus>
): boolean {
  const paired = new Set(board.map((c) => c.rank)).size < board.length;
  if (ns.cat >= 9) return true;
  if (ns.cat === 8) {
    const boardRankCounts = new Map<string, number>();
    for (const c of board) boardRankCounts.set(c.rank, (boardRankCounts.get(c.rank) ?? 0) + 1);
    // Board quads: Ace kicker (or King when Ace is the quads) is nuts
    for (const [r, cnt] of boardRankCounts) {
      if (cnt === 4) {
        const want = r === 'A' ? 'K' : 'A';
        return hole.some((c) => c.rank === want);
      }
    }
    return true;
  }
  if (!paired && ns.cat === 6 && ns.higherFlushRanks === 0) {
    // Unpaired board Ace-high flush is unbeatable unless a straight flush is possible; check SF window in flush suit
    const suitCards = [...hole, ...board].filter(
      (c) => board.filter((b) => b.suit === c.suit).length >= 3
    );
    const flushSuit = suitCards[0]?.suit;
    const boardSuitRanks = new Set(
      board.filter((c) => c.suit === flushSuit).map((c) => RANK_VAL[c.rank] ?? 0)
    );
    if (boardSuitRanks.has(14)) boardSuitRanks.add(1);
    for (let lo = 1; lo <= 10; lo++) {
      let n = 0;
      for (let r = lo; r <= lo + 4; r++) if (boardSuitRanks.has(r)) n++;
      if (n >= 3) return false;
    }
    return true;
  }
  if (!paired && !ns.flushPossible && ns.cat === 5 && nlhIsNutStraight(ns)) return true;
  return false;
}

function nlhSmallProbeHandEquity(hole: readonly Card[], board: readonly Card[]): number | null {
  if (hole.length !== 2 || (board.length !== 4 && board.length !== 5)) return null;
  const fullScore = scoreHoldem([...hole, ...board], hole.length + board.length, false);
  const boardOnlyScore = scoreHoldem([...board], board.length, false);
  // Never raise a board-only made hand where Hero's hole cards do not improve the board!
  if (fullScore <= boardOnlyScore) return null;

  const ns = nlhNutStatus([...hole], [...board], false);
  const paired = new Set(board.map((c) => c.rank)).size < board.length;
  const danger = isFourFlushOrFourStraightBoard(board, false);
  const exactNuts = nlhExactStreetNuts(hole, board, ns);

  // On 4-flush or 4-straight boards, require the nuts on that threat axis (Ace-high flush on 4-flush; nut straight+ on 4-straight).
  if (danger.fourFlush) {
    if (ns.cat >= 7 && !paired) return 0.96;
    if (!paired && ns.cat === 6 && ns.higherFlushRanks === 0) return 0.93;
    return exactNuts ? 0.95 : null;
  }
  if (danger.fourStraight && !exactNuts) {
    if (!paired && !ns.flushPossible && ns.cat === 5 && nlhIsNutStraight(ns)) return 0.91;
    if (!paired && ns.cat === 6 && ns.higherFlushRanks === 0) return 0.93;
    return null;
  }

  if (paired) {
    if (ns.cat >= 8) return 0.96;
    if (ns.cat === 7 && !ns.underfull) return 0.91;
    return null;
  }

  // Non-paired, non-4-flush, non-4-straight board in 2-card NLH:
  if (ns.cat >= 6 && ns.higherFlushRanks <= 1) {
    return ns.higherFlushRanks === 0 ? 0.94 : 0.9;
  }
  if (ns.cat === 5 && !ns.flushPossible) {
    return nlhIsNutStraight(ns) ? 0.92 : 0.89;
  }
  // True pocket-pair set (`hole[0].rank === hole[1].rank`) on unpaired non-flush non-4-straight board
  if (ns.cat === 4 && hole[0]?.rank === hole[1]?.rank && !ns.flushPossible) {
    return 0.9;
  }
  return null;
}

let w4cLifetimeHudActive = false;

/** True when `opts` or the enclosing `HorseLogic.decide` frame has `omahaOpponentLifetimeHud === true`. */
export function isW4cOptionActive(
  opts?: { readonly omahaOpponentLifetimeHud?: unknown } | null
): boolean {
  return w4cLifetimeHudActive || opts?.omahaOpponentLifetimeHud === true;
}

function isPlo4SharedCallingStation(oppId: string): boolean {
  try {
    const vpip = decisionOpponentKnowledge(oppId, 'omaha.cash.vpip', { prior: 0.38, atMs: 0 });
    if (vpip && vpip.tier !== 'prior' && vpip.n >= 12 && vpip.p >= 0.56) return true;
    const foldToBet = decisionOpponentKnowledge(oppId, 'omaha.cash.foldToBet', {
      prior: 0.42,
      atMs: 0,
    });
    return Boolean(
      foldToBet && foldToBet.tier !== 'prior' && foldToBet.n >= 8 && foldToBet.p <= 0.35
    );
  } catch {
    return false;
  }
}

/** Runs one `HorseLogic.decide` frame with `omahaOpponentLifetimeHud === true` state exposed to nested helpers. */
export function withW4cLifetimeHudActive<T>(
  opts: { readonly omahaOpponentLifetimeHud?: unknown } | boolean | null | undefined,
  fn: () => T
): T {
  const active = typeof opts === 'boolean' ? opts : opts?.omahaOpponentLifetimeHud === true;
  const prev = w4cLifetimeHudActive;
  w4cLifetimeHudActive = active;
  setPlo4W8eHardeningActive(active, active ? isPlo4SharedCallingStation : null);
  try {
    return fn();
  } finally {
    w4cLifetimeHudActive = prev;
    setPlo4W8eHardeningActive(prev, prev ? isPlo4SharedCallingStation : null);
  }
}

/** True while `HorseLogic.decide` is executing with `opts.omahaOpponentLifetimeHud === true`. */
export function isW4cLifetimeHudActive(): boolean {
  return w4cLifetimeHudActive;
}

/**
 * Public-information license for PLO4/PLO5 turn/river small-probe (`betToPot <= 0.33`) value raises.
 * Always returns `false` whenever `betToPot > 0.33`, on 4-flush/4-straight boards without the exact
 * street nuts, when `omahaOpponentLifetimeHud` is off (unless `forceEvaluate` is passed for direct
 * unit inspection), or outside PLO4/PLO5 single-board high-only postflop play.
 */
export function omahaSmallProbeRaiseLicensed(
  hero: SeatPlayer,
  gs: HorseGameStateV2,
  forceEvaluate = false
): boolean {
  if (!forceEvaluate && !w4cLifetimeHudActive) return false;
  try {
    const spot = parseSmallProbeSpot(hero, gs);
    if (!spot || (spot.variant !== 'plo4' && spot.variant !== 'plo5' && spot.variant !== 'plo6'))
      return false;
    return omahaSmallProbeHandEquity(hero, gs, spot) !== null;
  } catch {
    return false;
  }
}

/**
 * True when `decision` is already a `65%-80%` pot value raise against a `<= 0.33` pot probe,
 * so `omahaNutClassValueSize` preserves the priced small-probe value size rather than forcing 100% pot.
 */
export function omahaSmallProbeRaiseInBand(
  decision: HorseDecision,
  hero: SeatPlayer,
  gs: HorseGameStateV2
): boolean {
  if (!w4cLifetimeHudActive) return false;
  if (decision.action !== 'raise' || !fin(decision.amount)) return false;
  const spot = parseSmallProbeSpot(hero, gs);
  if (!spot || (spot.variant !== 'plo4' && spot.variant !== 'plo5' && spot.variant !== 'plo6'))
    return false;
  const potAfterCall = spot.pot + spot.toCall;
  if (!(potAfterCall > 0)) return false;
  const frac = (decision.amount - spot.currentBet) / potAfterCall;
  return frac >= SMALL_PROBE_MIN_RAISE_FRAC - 0.05 && frac <= SMALL_PROBE_MAX_RAISE_FRAC + 0.05;
}

/**
 * Upgrades a passive flat-call (`decision.action === 'call'`) facing a `<= 33%` pot turn/river
 * probe lead into a priced `65%-80%` pot value raise when Hero's hand beats `>88%` (NLH) / `>85%`
 * (PLO4/5) of small-probe ranges and the bettor is not a verified shared-memory super-folder.
 */
export function applySmallProbeValueRaise(
  decision: HorseDecision,
  player: SeatPlayer,
  gs: HorseGameStateV2,
  vi: VariantInfo,
  opts: HorseDecideOpts,
  legalize: (d: HorseDecision) => HorseDecision
): HorseDecision {
  if (decision.action !== 'call' && decision.action !== 'raise') return decision;
  try {
    const spot = parseSmallProbeSpot(player, gs);
    if (!spot) return decision;
    // Only intercept an already-proposed raise for PLO4/PLO5 non-absolute-nut licensed probe raises
    // (which previously got flattened to call by omahaRiverNutRaiseOnly / omahaTurnRiverRaiseNeedsNuts).
    if (decision.action === 'raise') {
      if (spot.variant === 'nlh') return decision;
      if (omahaExactStreetNuts(player, gs, spot.street)) return decision;
    }

    const baseEquity =
      spot.variant === 'nlh'
        ? nlhSmallProbeHandEquity(player.cards ?? [], gs.communityCards ?? [])
        : omahaSmallProbeHandEquity(player, gs, spot);
    if (baseEquity === null) return decision;

    const isTournament =
      gs.gameMode === 'tournament' ||
      Boolean((gs as { tournament?: unknown }).tournament) ||
      String((gs as { format?: unknown }).format ?? '').toLowerCase() === 'mtt';

    // Read opponent fold-to-bet/raise tendency strictly via decisionOpponentKnowledge.
    let foldRate =
      spot.variant === 'nlh'
        ? (peopleAverageOf('nlh', isTournament ? 'tournament' : 'cash', 'full', 'foldToBet') ??
          SMALL_PROBE_NLH_DEFAULT_FOLD_PRIOR)
        : (peopleAverageOf(spot.variant, 'cash', 'full', 'foldToBet') ??
          SMALL_PROBE_OMAHA_DEFAULT_FOLD_PRIOR);
    let verifiedSuperFolder = false;

    if (opts.mind !== false && spot.bettorUserId) {
      const statId =
        spot.variant === 'nlh'
          ? isTournament
            ? 'holdem.tournament.foldToBet'
            : 'holdem.cash.foldToBet'
          : 'omaha.cash.foldToBet';
      const atMs =
        spot.variant === 'nlh'
          ? holdemDecisionTimestampOf(gs.actionHistory, opts.decisionTimeMs)
          : omahaDecisionTimestampOf(gs, opts.decisionTimeMs);
      const read = decisionOpponentKnowledge(spot.bettorUserId, statId, {
        prior: foldRate,
        atMs,
      });
      if (read && read.tier !== 'prior') {
        foldRate = read.p;
        if (read.p >= SMALL_PROBE_SUPER_FOLDER_FOLD_RATE) {
          verifiedSuperFolder = true;
        }
      }
    }

    if (verifiedSuperFolder) {
      if (decision.action === 'raise') {
        return legalize({ ...decision, action: 'call', amount: round2(spot.toCall) });
      }
      return decision;
    }

    // Price candidate raise sizes in [0.65, 0.72, 0.80] of potAfterCall against flat-calling.
    const potAfterCall = spot.pot + spot.toCall;
    const heroBet = fin(player.bet) ? Math.max(0, player.bet) : 0;
    const heroTotal = heroBet + Math.max(0, player.stack);
    const minRaiseTo = fin(gs.minRaiseTo)
      ? gs.minRaiseTo
      : spot.currentBet + Math.max(spot.toCall, fin(gs.minRaise) ? gs.minRaise : spot.toCall);
    const maxRaiseTo = fin(gs.maxRaiseTo)
      ? Math.min(gs.maxRaiseTo, heroTotal)
      : vi.isPotLimit
        ? Math.min(heroTotal, spot.currentBet + potAfterCall)
        : heroTotal;
    if (!(maxRaiseTo >= minRaiseTo) || !(minRaiseTo > spot.currentBet + 0.005)) return decision;

    const evCallNet = baseEquity * potAfterCall - spot.toCall;
    const candidates = [
      SMALL_PROBE_MIN_RAISE_FRAC,
      SMALL_PROBE_MID_RAISE_FRAC,
      SMALL_PROBE_MAX_RAISE_FRAC,
    ];

    let bestEv = evCallNet + SMALL_PROBE_MIN_EV_GAIN_SHARE * potAfterCall;
    let bestDecision: HorseDecision | null = null;

    for (const frac of candidates) {
      const rawTarget = round2(spot.currentBet + frac * potAfterCall);
      const clampedTarget = round2(Math.min(maxRaiseTo, Math.max(minRaiseTo, rawTarget)));
      // Keep raise within the 65%-80% pot value band unless minRaiseTo itself requires slightly more
      const effectiveAdd = Math.min(clampedTarget - spot.currentBet, spot.maxOppBehind);
      if (!(effectiveAdd > 0.005)) continue;

      // Larger raises fold slightly more of the weak probe range; continuing range condenses.
      const sizeElasticFold = Math.min(
        0.88,
        Math.max(0.15, foldRate + 0.14 * (frac - SMALL_PROBE_MIN_RAISE_FRAC))
      );
      const contShare = 1 - sizeElasticFold;
      // Conditional equity when called: opponent folds worst probes first, retaining top contShare of probe range.
      const loseProbProbe = Math.max(0.02, 1 - baseEquity);
      const eqWhenCalled = Math.max(
        0.5,
        1 - Math.min(0.49, loseProbProbe / Math.max(0.22, contShare))
      );

      const evWhenFold = spot.pot;
      const evWhenCalled =
        eqWhenCalled * (potAfterCall + 2 * effectiveAdd) - (spot.toCall + effectiveAdd);
      const evRaise = sizeElasticFold * evWhenFold + contShare * evWhenCalled;

      if (evRaise > bestEv + 1e-9) {
        const proposed: HorseDecision =
          clampedTarget >= heroTotal - 0.005
            ? { ...decision, action: 'all_in', amount: undefined }
            : { ...decision, action: 'raise', amount: clampedTarget };
        if (proposed.action === 'all_in') delete proposed.amount;
        const legal = legalize(proposed);
        if (legal.action === 'raise' || legal.action === 'all_in') {
          bestEv = evRaise;
          bestDecision = legal;
        }
      }
    }

    return bestDecision ?? decision;
  } catch {
    return decision;
  }
}
