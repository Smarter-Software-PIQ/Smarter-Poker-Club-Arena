/**
 * ═══ PREFLOP: PRICED, NEVER ROLLED (horsePreflopIsPricedNeverRolled, default OFF; lane lead-20 worker nocoin3) ═══
 * Owner ruling: a Horse decision is never decided by a random draw. Stage 3 of the no-coin-flips programme: PREFLOP.
 *
 * WHY. With every option off, preflop sizes are drawn (Hold'em cash opens 3.5-4.5 bb at random, sd 0.43, carrying no
 * hand information; every one of 101 tournament Horses with 5+ deep opens used several sizes from one seat group), the
 * 3-bet / 4-bet sizes and the PLO pot shade are drawn, the bluff / squeeze / trap / limp mixes are rolled, the Nash
 * chart's mixed cells are rolled, the V38 call band is a coin and every preflop strength carries a +/-0.03 jitter. The
 * older preflopDecisionIsDeterministic replaced those draws by a fixed band centre and by UNPRICED share rules (the
 * top share p of a strength band), and replaced 24 PLO5 preflop decisions with an unpriced 3-bet share (lane nocoin19).
 * This option prices every one of them instead and implies none of the older determinism options.
 *
 * WHAT IT DOES (in scope: preflop, PLO4 / PLO5 cash, NLH cash, NLH tournaments; one board, no bomb pot):
 *  - the decision is asked inside a frame whose strategy stream is seeded by the node (own cards + public state, never a
 *    player id), so any Monte Carlo price inside it gives the same number on every run; the live stream is put back.
 *  - SIZES: every candidate of the engine's own size set for the spot (the size function itself, evaluated over its
 *    whole band on a fixed grid) is priced by the spot's range EV, card-blind:
 *        EV(s) = F(s) x pot + (1 - F(s)) x k x (pot + a(s) + c(s))
 *    F(s) the measured chance every player still to answer folds (per-player fold share of the spot and size bucket,
 *    each player counted once, a cell one player holds over 30% refused for its parent), k the measured realised net
 *    of the raiser per chip of the pot when the raise is answered (each answering player once; shrunk to 0 by its own
 *    standard error), a(s) what the raise puts in, c(s) what the answer puts in. The largest EV wins; candidates within
 *    PPNR_TIE_BB big blinds of the best (the engine's indifference limit) are a tie, settled by the smallest tied size:
 *    a fixed rule per spot that never reads the cards. Size therefore never says anything about the hand.
 *  - TWO-WAY MIXES (3-bet bluff, squeeze bluff, 4-bet bluff, premium slowplay flat, monster over-limp, blind-vs-blind
 *    limp, limp behind, PLO elite 3-bet): the branch of higher EV on the Horse's exact cards, its equity against the
 *    opponent's measured range (NLH: the exact class table; PLO: the engine's deterministic Omaha sampler), the
 *    measured fold share and the engine's realisation; an exact tie keeps the less committing branch.
 *  - NASH CHART MIXED CELLS (open jam, call of a jam, big blind against the small blind's jam): chip EV of the jam / call
 *    against the chart's own calling / jamming ranges by seat and depth; jam or call iff its EV is above the fold.
 *  - V38 call band: call iff the variant price is met (gap >= 0). V7 strength jitter: 0 (the hand's own strength).
 *  - VPIP-floor call-down: never (owner ruling: the floor is met by a limp or limp-fold only).
 *  - Any other draw inside the frame is refused (counted, the law requires 0).
 * Owner rulings stand where they are (the deep open-shove cap, the short all-in call floor, aces stacking, the out of
 * position / early 3-bet and 4-bet caps, the VPIP floor by limp): this option only replaces draws.
 * Off (every production decision today): nothing here is read.
 */
import type { Card } from '../types.js';
import { holdemExactHeadsUpEquity } from './HorseHoldemPreflopExactEquity.js';
import { NASH_PUSH_FOLD_V2 } from './HorseNashPushFoldV2.data.js';
import {
  nashV2CallProbability,
  nashV2JamProbability,
  type NashCallerKind,
} from './HorseNashPushFoldV2.js';
import {
  omahaPreflopDefenceEquity,
  omahaPreflopDefenceRealization,
  omahaPreflopDefenceShape,
} from './HorseOmahaPreflopReraiseDefence.js';
import { HOLDEM_PRICED_REALIZATION_OOP } from './HorseHoldemValueAndCallsArePriced.js';
import { PPNR_TABLES } from './HorsePreflopPricedNeverRolled.data.js';

/** The engine's indifference limit (HorseEvEngine): EVs closer than this many big blinds are a tie. */
export const PPNR_TIE_BB = 0.12;
/** The size grid: each size function is evaluated at u = 0, 1/PPNR_SIZE_GRID, ..., 1. */
export const PPNR_SIZE_GRID = 10;

export type PpnrGame = 'nlh_cash' | 'nlh_tourn' | 'plo';
export type PpnrGroup = 'early' | 'middle' | 'late' | 'sb' | 'bb';
export type PpnrRaiseType = 'open' | '3bet' | '4bet';
export type PpnrMix =
  | 'three-bet-bluff'
  | 'squeeze-bluff'
  | 'four-bet-bluff'
  | 'slowplay-flat'
  | 'limp-trap'
  | 'bvb-limp'
  | 'limp-behind';

/** Every in-scope preflop draw site and how the option replaces it. */
export const PPNR_SITES = Object.freeze({
  'strength-jitter': 'UNJITTERED: the hand own strength (HorseLogic.decidePreflopV7Glue)',
  'pf-call-band': 'PRICED: call iff the V38 variant price is met, gap >= 0 (decidePreflopV7Glue)',
  'nash-call':
    'PRICED: call a jam iff chip EV against the chart jam range beats the fold (decidePreflopV7Glue)',
  'nash-push':
    'PRICED: jam iff chip EV against the chart call ranges behind beats the fold (decidePreflopV7Glue)',
  'nash-call2':
    'PRICED: big blind calls the small blind jam iff chip EV beats the fold (decidePreflopV7Glue)',
  'solver-adherence':
    'PRICED: the chart cell is priced, so the per-horse adherence coin is not read',
  'plo-3bet-mix':
    'PRICED: PLO elite 3-bet iff EV(3-bet) beats EV(call) against the opener measured range',
  'vpip-floor-call': 'RULING: the VPIP floor never calls a raise (met by limp / limp-fold only)',
  'mix-three-bet-bluff': 'PRICED: 3-bet bluff iff EV(3-bet) beats max(EV(call), 0)',
  'mix-squeeze-bluff': 'PRICED: squeeze iff EV(squeeze) beats max(EV(call), 0)',
  'mix-four-bet-bluff': 'PRICED: 4-bet bluff iff EV(4-bet) beats max(EV(call), 0)',
  'mix-slowplay-flat': 'PRICED: flat a premium iff EV(call) beats EV(3-bet)',
  'mix-limp-trap': 'PRICED: over-limp a monster iff EV(limp) beats EV(isolation raise)',
  'mix-bvb-limp': 'PRICED: small blind limps iff EV(limp) beats the fold',
  'mix-limp-behind': 'PRICED: limp behind iff EV(limp) beats the fold',
  'persona-unit': 'PRICED: the persona unit is the priced verdict (0 fires, 1 does not)',
  'size-open':
    'PRICED SIZE: open size of highest range EV in the engine open band (ties: smallest)',
  'size-3bet': 'PRICED SIZE: 3-bet / squeeze size of highest range EV (ties: smallest)',
  'size-4bet': 'PRICED SIZE: 4-bet size of highest range EV (ties: smallest)',
  'size-plo-pot': 'PRICED SIZE: pot-limit raise fraction of highest range EV (ties: smallest)',
  'refused-draw': 'a draw reached the refusing sentinel (must never fire; the law requires 0)',
} as const);
export type PpnrSite = keyof typeof PPNR_SITES;

const clamp = (x: number, lo: number, hi: number): number =>
  Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : lo;

// ─── measured tables ─────────────────────────────────────────────────────────────────────────────────────────────────

function bucketOf(x: number, edges: readonly number[]): number {
  for (let i = 0; i < edges.length; i++) if (x < edges[i]!) return i;
  return edges.length;
}

/** One responder's measured fold share to an open of `toBB` from `group` (parent cells already resolved at build). */
export function ppnrOpenFold(game: PpnrGame, group: PpnrGroup, toBB: number): number {
  const b = bucketOf(toBB, PPNR_TABLES.openEdges);
  const v = PPNR_TABLES.openFold[`${game}|${group}|${b}`];
  return clamp(v ?? PPNR_TABLES.anchorFold, 0, 0.98);
}
/** The opener's measured fold share to a 3-bet of `ratio` times his open, by the 3-bettor's side. */
export function ppnrThreeBetFold(game: PpnrGame, ip: boolean, ratio: number): number {
  const b = bucketOf(ratio, PPNR_TABLES.ratioEdges);
  const v = PPNR_TABLES.threeBetFold[`${game}|${ip ? 'ip' : 'oop'}|${b}`];
  return clamp(v ?? PPNR_TABLES.anchorFold, 0, 0.98);
}
/** The 3-bettor's measured fold share to a 4-bet. */
export function ppnrFourBetFold(game: PpnrGame): number {
  return clamp(PPNR_TABLES.fourBetFold[game] ?? PPNR_TABLES.anchorFold, 0, 0.98);
}
/** The measured first-in raise share of a seat group (the opener's range width). */
export function ppnrOpenWidth(game: PpnrGame, group: PpnrGroup): number {
  return clamp(PPNR_TABLES.openRate[`${game}|${group}`] ?? 0.2, 0.02, 1);
}
/** The measured share of players re-raising an open from `group` (the 3-bettor's range width). */
export function ppnrThreeBetWidth(game: PpnrGame, group: PpnrGroup): number {
  return clamp(PPNR_TABLES.reraiseRate[`${game}|${group}`] ?? 0.06, 0.02, 1);
}
/** The measured share of players raising behind a limp (isolation), per player still to act. */
export function ppnrRaiseBehindLimp(game: PpnrGame): number {
  return clamp(PPNR_TABLES.raiseOverLimp[game] ?? 0.15, 0, 0.95);
}
/** The measured realised net of the raiser per chip of the answered pot, shrunk to 0 by its standard error. */
export function ppnrRealisedK(game: PpnrGame, type: PpnrRaiseType, ip: boolean): number {
  const key = `${type === 'open' ? 'open' : '3bet'}|${game}|${ip ? 'ip' : 'oop'}`;
  return PPNR_TABLES.realisedK[key] ?? 0;
}

// ─── equity ──────────────────────────────────────────────────────────────────────────────────────────────────────────

const CLASSES: readonly string[] = NASH_PUSH_FOLD_V2.classes;
const comboCount = (cls: string): number => (cls.length === 2 ? 6 : cls.endsWith('s') ? 4 : 12);
const SUITS: ReadonlyArray<Card['suit']> = ['hearts', 'diamonds', 'clubs', 'spades'];
function classCards(cls: string): Card[] {
  const a = cls[0] as Card['rank'];
  const b = cls[1] as Card['rank'];
  if (cls.length === 2)
    return [
      { rank: a, suit: 'hearts' },
      { rank: b, suit: 'diamonds' },
    ];
  if (cls.endsWith('s'))
    return [
      { rank: a, suit: 'hearts' },
      { rank: b, suit: 'hearts' },
    ];
  return [
    { rank: a, suit: 'hearts' },
    { rank: b, suit: 'diamonds' },
  ];
}
let classOrder: number[] | null = null;
/** The 169 classes strongest first, by all-in equity against a random hand (exact table; computed once). */
function holdemClassOrder(): number[] {
  if (classOrder) return classOrder;
  const all = new Array<number>(169).fill(1);
  const eq = CLASSES.map((c) => holdemExactHeadsUpEquity(classCards(c), all) ?? 0);
  classOrder = CLASSES.map((_, i) => i).sort((x, y) => eq[y]! - eq[x]! || x - y);
  return classOrder;
}
/** Class weights of the top `width` of the 1,326 combos (the last class partly). */
export function holdemTopRange(width: number): number[] {
  const w = new Array<number>(169).fill(0);
  let left = clamp(width, 0.005, 1) * 1326;
  for (const i of holdemClassOrder()) {
    if (left <= 1e-9) break;
    const c = comboCount(CLASSES[i]!);
    const take = Math.min(c, left);
    w[i] = take / c;
    left -= take;
  }
  return w;
}

export interface PpnrHand {
  cards: readonly Card[];
  game: PpnrGame;
}
const isPlo = (h: PpnrHand): boolean => h.game === 'plo';

/** The hand's equity against the top `width` of hands (null when it cannot be priced). */
export function ppnrEquityVsTop(hand: PpnrHand, width: number): number | null {
  if (isPlo(hand)) {
    if (hand.cards.length !== 4 && hand.cards.length !== 5) return null;
    return omahaPreflopDefenceEquity(hand.cards, [], clamp(width, 0.02, 1));
  }
  if (hand.cards.length !== 2) return null;
  return holdemExactHeadsUpEquity(hand.cards, holdemTopRange(width));
}

/** The share of its equity a hand gets back after the flop (PLO: the engine's fitted model; NLH: the engine's). */
export function ppnrRealisation(
  hand: PpnrHand,
  ip: boolean,
  sprAfter: number,
  othersIn: number,
  behind: number,
  equity: number
): number {
  if (isPlo(hand))
    return omahaPreflopDefenceRealization(
      ip,
      sprAfter,
      othersIn,
      omahaPreflopDefenceShape(hand.cards),
      behind,
      equity
    );
  return ip ? 1 : HOLDEM_PRICED_REALIZATION_OOP;
}

// ─── the node and its prices ─────────────────────────────────────────────────────────────────────────────────────────

export interface PpnrNode {
  hand: PpnrHand;
  bigBlind: number;
  /** chips in the pot now (every bet on the table) */
  pot: number;
  toCall: number;
  currentBet: number;
  heroBet: number;
  heroStack: number;
  group: PpnrGroup;
  /** the seat group of the last raiser (null when unopened) */
  raiserGroup: PpnrGroup | null;
  /** hero acts after the last raiser on later streets */
  ipVsRaiser: boolean;
  /** live players still to act after hero (not folded, not all in) */
  behind: number;
  /** players who called the current bet */
  callers: number;
  limpers: number;
  /** the last raiser's chips behind (null when unopened) */
  raiserStack: number | null;
  /** the last raiser's own read of his fold to a 3-bet, when the engine has one */
  raiserFoldTo3Bet?: number | null;
  /** the measured open width of the last raiser's seat (V77), percent of combos */
  openerOpenWidthPct?: number;
}

/** Chips: the EV of calling `call` into `pot` (relative to folding now). */
export function ppnrEvCall(pot: number, call: number, equity: number, realise: number): number {
  return realise * equity * (pot + call) - call;
}
/** Chips: the EV of a raise risking `risk`, answered by `hisCall`, everyone else folding with `fold`. */
export function ppnrEvRaise(
  pot: number,
  risk: number,
  hisCall: number,
  fold: number,
  eqCalled: number,
  realise: number
): number {
  return fold * pot + (1 - fold) * (realise * eqCalled * (pot + risk + hisCall) - risk);
}

/** The range EV of one raise size (card-blind): what the size function's candidate earns on the spot. */
export function ppnrSizeEv(node: PpnrNode, type: PpnrRaiseType, to: number): number {
  const bb = node.bigBlind > 0 ? node.bigBlind : 1;
  const game = node.hand.game;
  const a = Math.max(0, Math.min(to, node.heroBet + node.heroStack) - node.heroBet);
  const answerFrom = type === 'open' ? bb : node.currentBet;
  const c = Math.max(0, to - answerFrom);
  const nb = Math.max(1, node.behind + node.callers + (type === 'open' ? node.limpers : 0));
  let F: number;
  if (type === 'open') F = Math.pow(ppnrOpenFold(game, node.group, to / bb), nb);
  else if (type === '3bet') {
    const f3 = ppnrThreeBetFold(game, node.ipVsRaiser, to / Math.max(1e-9, node.currentBet));
    F = Math.pow(f3, nb);
  } else F = Math.pow(ppnrFourBetFold(game), nb);
  const k = ppnrRealisedK(game, type, type === 'open' ? node.group === 'late' : node.ipVsRaiser);
  return F * node.pot + (1 - F) * k * (node.pot + a + c);
}

/**
 * The priced size: `build(u)` is the engine's own size function at u in [0, 1]; every grid point is a candidate.
 * Highest range EV; candidates within PPNR_TIE_BB of the best tie, and the smallest tied size is played.
 */
export function ppnrPickSize(
  node: PpnrNode,
  type: PpnrRaiseType,
  build: (u: number) => number
): { to: number; tie: boolean } {
  const bb = node.bigBlind > 0 ? node.bigBlind : 1;
  const seen = new Map<number, number>();
  for (let i = 0; i <= PPNR_SIZE_GRID; i++) {
    const to = build(i / PPNR_SIZE_GRID);
    if (!Number.isFinite(to) || seen.has(to)) continue;
    seen.set(to, ppnrSizeEv(node, type, to));
  }
  if (seen.size === 0) return { to: build(0), tie: false };
  let best = -Infinity;
  for (const ev of seen.values()) best = Math.max(best, ev);
  const tied = [...seen.entries()].filter(([, ev]) => ev >= best - PPNR_TIE_BB * bb - 1e-9);
  tied.sort((x, y) => x[0] - y[0]);
  return { to: tied[0]![0], tie: tied.length > 1 };
}

/** A fixed random-source stand-in that hands the size function one grid point (and floors any grid rounding). */
export function ppnrUnitSource(u: number, rest = 0): () => number {
  let first = true;
  return () => {
    if (first) {
      first = false;
      return u;
    }
    return rest;
  };
}

/**
 * The two-way mixes. True = the site's own (drawn) action fires. `raiseTo` is the raise the site would make (its
 * priced size); absent for the limp sites.
 */
export function ppnrMixFires(node: PpnrNode, mix: PpnrMix, raiseTo?: number): boolean | null {
  const hand = node.hand;
  const game = hand.game;
  const bb = node.bigBlind > 0 ? node.bigBlind : 1;
  const stack = node.heroStack;
  const call = Math.min(node.toCall, stack);
  const othersIn = Math.max(0, node.callers);
  switch (mix) {
    case 'three-bet-bluff':
    case 'squeeze-bluff':
    case 'slowplay-flat': {
      const openerW =
        node.openerOpenWidthPct !== undefined && node.openerOpenWidthPct > 0
          ? node.openerOpenWidthPct / 100
          : ppnrOpenWidth(game, node.raiserGroup ?? 'middle');
      const eq = ppnrEquityVsTop(hand, openerW);
      if (eq === null || raiseTo === undefined) return null;
      const read = node.raiserFoldTo3Bet;
      const f3 =
        typeof read === 'number' && Number.isFinite(read)
          ? clamp(read, 0, 0.98)
          : ppnrThreeBetFold(game, node.ipVsRaiser, raiseTo / Math.max(1e-9, node.currentBet));
      const fold = Math.pow(f3, 1 + othersIn);
      const eq2 = ppnrEquityVsTop(hand, Math.max(0.02, openerW * (1 - f3))) ?? eq;
      const risk = Math.max(0, Math.min(raiseTo, node.heroBet + stack) - node.heroBet);
      const hisCall = Math.max(
        0,
        Math.min(raiseTo - node.currentBet, node.raiserStack ?? raiseTo - node.currentBet)
      );
      const spr2 = Math.max(0, stack - risk) / Math.max(1e-9, node.pot + risk + hisCall);
      const r2 = ppnrRealisation(hand, node.ipVsRaiser, spr2, 0, node.behind, eq2);
      const evRaise = ppnrEvRaise(node.pot, risk, hisCall, fold, eq2, r2);
      const spr1 = Math.max(0, stack - call) / Math.max(1e-9, node.pot + call);
      const r1 = ppnrRealisation(hand, node.ipVsRaiser, spr1, othersIn, node.behind, eq);
      const evCall = ppnrEvCall(node.pot, call, eq, r1);
      if (mix === 'slowplay-flat') return evCall > evRaise;
      return evRaise > Math.max(0, evCall);
    }
    case 'four-bet-bluff': {
      const w3 = ppnrThreeBetWidth(game, node.group);
      const eq = ppnrEquityVsTop(hand, w3);
      if (eq === null || raiseTo === undefined) return null;
      const f4 = ppnrFourBetFold(game);
      const fold = Math.pow(f4, 1 + othersIn);
      const eq2 = ppnrEquityVsTop(hand, Math.max(0.02, w3 * (1 - f4))) ?? eq;
      const risk = Math.max(0, Math.min(raiseTo, node.heroBet + stack) - node.heroBet);
      const hisCall = Math.max(
        0,
        Math.min(raiseTo - node.currentBet, node.raiserStack ?? raiseTo - node.currentBet)
      );
      const spr2 = Math.max(0, stack - risk) / Math.max(1e-9, node.pot + risk + hisCall);
      const evRaise = ppnrEvRaise(
        node.pot,
        risk,
        hisCall,
        fold,
        eq2,
        ppnrRealisation(hand, node.ipVsRaiser, spr2, 0, 0, eq2)
      );
      const spr1 = Math.max(0, stack - call) / Math.max(1e-9, node.pot + call);
      const evCall = ppnrEvCall(
        node.pot,
        call,
        eq,
        ppnrRealisation(hand, node.ipVsRaiser, spr1, othersIn, node.behind, eq)
      );
      return evRaise > Math.max(0, evCall);
    }
    case 'limp-trap': {
      // over-limp a monster behind limpers (call/check) against an isolation raise of `raiseTo`
      const field = Math.max(1, node.limpers + node.behind);
      const eq = ppnrEquityVsTop(hand, 0.4);
      if (eq === null || raiseTo === undefined) return null;
      const q = 1 - Math.pow(1 - ppnrRaiseBehindLimp(game), Math.max(0, node.behind));
      const ip = node.group === 'late';
      // raised behind, the monster's own continuation is worth at least nothing more than the limp put in
      const evLimp =
        (1 - q) * ppnrEvCall(node.pot, call, eq, ppnrRealisation(hand, ip, 20, field - 1, 0, eq));
      const f = Math.pow(ppnrOpenFold(game, node.group, raiseTo / bb), field);
      const risk = Math.max(0, Math.min(raiseTo, node.heroBet + stack) - node.heroBet);
      const evRaise = ppnrEvRaise(
        node.pot,
        risk,
        Math.max(0, raiseTo - node.currentBet),
        f,
        eq,
        ppnrRealisation(hand, ip, 10, 0, 0, eq)
      );
      return evLimp > evRaise;
    }
    case 'bvb-limp':
    case 'limp-behind': {
      const field = Math.max(1, node.limpers + node.behind);
      const eq = ppnrEquityVsTop(hand, mix === 'bvb-limp' ? 1 : 0.5);
      if (eq === null) return null;
      const q = 1 - Math.pow(1 - ppnrRaiseBehindLimp(game), Math.max(1, node.behind));
      const ip = node.group === 'late';
      // against a field of `field` hands: the chance of beating each (independence approximation)
      const shareEq = Math.pow(eq, field);
      const evLimp =
        (1 - q) *
          ppnrEvCall(node.pot, call, shareEq, ppnrRealisation(hand, ip, 20, field - 1, 0, eq)) -
        q * call;
      return evLimp > 0;
    }
  }
  return null;
}

// ─── the Nash chart's mixed cells, priced on chips ──────────────────────────────────────────────────────────────────

export interface PpnrCaller {
  kind: NashCallerKind;
  /** his whole stack (chips behind plus what he has in) */
  total: number;
  bet: number;
}

/** Chip EV (relative to folding now) of jamming first in against the chart's calling ranges behind. */
export function ppnrJamEv(args: {
  cards: readonly Card[];
  heroTotal: number;
  heroBet: number;
  pot: number;
  bigBlind: number;
  anteBB: number;
  callers: readonly PpnrCaller[];
}): number | null {
  const bb = args.bigBlind > 0 ? args.bigBlind : 1;
  let reach = 1;
  let ev = 0;
  const n = args.callers.length;
  for (const c of args.callers) {
    const depth = Math.min(args.heroTotal, c.total) / bb;
    const w = CLASSES.map(
      (cls) =>
        nashV2CallProbability({
          hand: cls,
          jammerBehind: n,
          callerKind: c.kind,
          depthBB: depth,
          anteBB: args.anteBB,
        }) ?? 0
    );
    let cw = 0;
    let tw = 0;
    CLASSES.forEach((cls, i) => {
      cw += w[i]! * comboCount(cls);
      tw += comboCount(cls);
    });
    const callShare = tw > 0 ? cw / tw : 0;
    if (callShare > 1e-9) {
      const eq = holdemExactHeadsUpEquity(args.cards, w);
      if (eq === null) return null;
      const risk = Math.min(args.heroTotal, c.total) - args.heroBet;
      const his = Math.min(c.total, args.heroTotal) - c.bet;
      ev += reach * callShare * (eq * (args.pot + Math.max(0, risk) + Math.max(0, his)) - risk);
    }
    reach *= 1 - callShare;
  }
  ev += reach * args.pot;
  return ev;
}

/** Chip EV (relative to folding) of calling a jam against the chart's jam range of the jammer's seat.
 *  PLAYERS BEHIND: none are priced (the first caller, the hand over when he calls); in a tournament
 *  holdemTournamentColdCallPricesThePlayersBehind prices the call this makes with somebody still to act. */
export function ppnrCallJamEv(args: {
  cards: readonly Card[];
  pot: number;
  call: number;
  bigBlind: number;
  anteBB: number;
  jammerBehind: number;
  depthBB: number;
}): number | null {
  const w = CLASSES.map(
    (cls) =>
      nashV2JamProbability({
        hand: cls,
        behind: Math.max(1, args.jammerBehind),
        depthBB: args.depthBB,
        anteBB: args.anteBB,
      }) ?? 0
  );
  const eq = holdemExactHeadsUpEquity(args.cards, w);
  if (eq === null) return null;
  return eq * (args.pot + args.call) - args.call;
}

// ─── the frame's counter (receipts) ──────────────────────────────────────────────────────────────────────────────────

let refused = 0;
export function ppnrRefusedRand(): number {
  refused++;
  return 0.5;
}
export function ppnrRefusedDraws(): number {
  return refused;
}
export function resetPpnrRefusedDraws(): void {
  refused = 0;
}

/**
 * The owner's cap on Horse 3-bet / 4-bet ranges out of position and from an early seat: there a priced bluff re-raise
 * fires only inside the share `p` of the site's band [lo, hi) that the site already gave it (the hand's place in the
 * band, strongest first), so the range is never wider than today's; the price still has to say yes. In position and
 * from later seats the price alone decides.
 */
export interface PpnrCap {
  strength: number;
  lo: number;
  hi: number;
  p: number;
}

/** What HorsePreflop is handed inside the frame. */
export interface PpnrCtx {
  note: (site: PpnrSite) => void;
  size: (type: PpnrRaiseType, build: (u: number) => number) => number;
  fires: (mix: PpnrMix, raiseTo?: number, cap?: PpnrCap) => boolean;
  /**
   * PLO elite 3-bet price (null: no price, the mix does not fire). Priced on the first read and kept: two seeded Omaha
   * equities, which only the elite 3-bet mix site reads. Until 2026-12-25 it was priced for every Omaha decision facing
   * a raise before the site was reached, which was over half of an option-on decision's time (root cause:
   * docs/horse-root-causes.d/the-priced-preflop-frame-priced-the-plo-three-bet-nobody-read.md).
   */
  ploThreeBet: () => boolean | null;
  /** the owner's out-of-position / early-seat cap applies at this node */
  capApplies: boolean;
  /** the hand's place inside its own Omaha elite class (the cap's order for the PLO 3-bet mix), null if none */
  ploEliteQuantile: number | null;
}

/** True when the hand sits in the top share `p` of the band [lo, hi) (the owner's out-of-position / early cap). */
export function ppnrInsideCap(cap: PpnrCap): boolean {
  if (!(cap.p > 0)) return false;
  if (cap.p >= 1) return true;
  const span = cap.hi - cap.lo;
  const q =
    span > 1e-12 ? clamp((cap.strength - cap.lo) / span, 0, 1) : cap.strength >= cap.lo ? 1 : 0;
  return q >= 1 - cap.p;
}

export function makePpnrCtx(
  node: PpnrNode,
  note: (site: PpnrSite) => void,
  ploThreeBetPrice: () => boolean | null,
  ploEliteQuantile: number | null = null
): PpnrCtx {
  let priced = false;
  let price: boolean | null = null;
  return {
    note,
    ploThreeBet: () => {
      if (!priced) {
        price = ploThreeBetPrice();
        priced = true;
      }
      return price;
    },
    capApplies: !node.ipVsRaiser || node.group === 'early',
    ploEliteQuantile,
    size: (type, build) => {
      const r = ppnrPickSize(node, type, build);
      note(type === 'open' ? 'size-open' : type === '3bet' ? 'size-3bet' : 'size-4bet');
      return r.to;
    },
    fires: (mix, raiseTo, cap) => {
      note(`mix-${mix}` as PpnrSite);
      if (cap && (!node.ipVsRaiser || node.group === 'early') && !ppnrInsideCap(cap)) return false;
      return ppnrMixFires(node, mix, raiseTo) === true;
    },
  };
}

/** The PLO elite 3-bet price: EV(3-bet to `raiseTo`) against EV(call), on the opener's measured range. */
export function ppnrPloThreeBetPrice(node: PpnrNode, raiseTo: number): boolean | null {
  if (node.hand.game !== 'plo') return null;
  const fires = ppnrMixFires(node, 'slowplay-flat', raiseTo);
  return fires === null ? null : !fires;
}
