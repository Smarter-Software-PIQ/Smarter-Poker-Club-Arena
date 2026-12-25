/**
 * THE SHORT-STACK RE-SHOVE, PRICED WITH OVER-CALLS (holdemTournamentShortStackReshoveIsPricedWithOverCalls, default OFF;
 * PLO lead-24 worker reshove22, 2026-12-21). The successor of holdemTournamentShortStackReshoveIsPricedOnEveryAnswer
 * (#13603, HorseHoldemTournamentShortStackReshove.ts, unchanged): the same node, the same canonical every-answer logic
 * and the same bounty stand-down, priced on its own measured tables and with the answers the predecessor did not price.
 *
 * Why (lane reshove22/BARS.md, settled on hands dealt up to 2026-12-20 only): the predecessor's grade (Dec 21) failed
 * B3, B4 and B6a. Valued by a size-aware model checked against 30,204 re-shoves really played (realised minus valued
 * -0.014 +/- 0.061 bb), the predecessor's changed decisions were worth -0.078 +/- 0.201 bb (n 493): its SHORT re-shoves
 * lose (fold -> all in at 10 bb or less -0.315 +/- 0.117, n 171) because it priced the first caller only and short jams
 * are over-called; and its response table pooled the opener's seat (after a button open the raiser folds 0.197 more
 * than it predicted, after an early open 0.093 less), so it under-priced the re-shove against late opens and
 * over-priced it against early ones.
 *
 * The price (every input measured or computed; no clock, no random draw, no identity, no unshown card):
 * - fold 0; call R x equity(the raiser's measured opening range for his seat and depth) x (pot + call) - call, R the
 *   measured realisation of a non-blind call of a single open (callers before, stack-to-pot);
 * - all in: the players who can answer, in table order from the Horse. The FIRST to call does so at his measured first
 *   answer (role, the opener's seat group, chips to add, his stack share: covered / half or more / less); each later
 *   player over-calls at his measured over-call rate (role, chips to add); up to three callers (a fourth answer is a
 *   fold). A caller holds the top of his range (the raiser: his opening range; a flat caller: the flat-call range; anyone
 *   else: all hands) at his calling share. Each branch is valued at showdown with side pots: the heads-up layers by the
 *   class equity, the three- and four-way layers by the precomputed multiway table (the Horse's class against players
 *   holding the top t of all hands, t = twice the mean strength place of each caller's calling part); losses weighted by
 *   the engine's pairwise bubble factor (1 off the prize zone).
 */
import type { Card, HorseDecision, SeatPlayer } from '../types.js';
import type { HorseDecideOpts, HorseGameStateV2 } from './HorseLogic.js';
import {
  HOLDEM_CLASSES,
  STRENGTH_ORDER,
  holdemClassComboCount,
  holdemClassOf,
  holdemTopOfRange,
  type HoldemClassRange,
} from './HorseHoldemTournamentAllInCall.js';
import { equityVsRange } from './HorseHoldemTournamentRaiseDefence.js';
import {
  RESHOVE_MAX_BB,
  reshoveBest,
  type ReshoveAction,
  type ReshoveEvs,
  type ReshoveHost,
  type ReshoveRole,
  type ReshoveSeatGroup,
} from './HorseHoldemTournamentShortStackReshove.js';
import {
  RESHOVE_OC_ADD_EDGES,
  RESHOVE_OC_CALL_RANGES,
  RESHOVE_OC_CLASSES,
  RESHOVE_OC_DEPTH_EDGES,
  RESHOVE_OC_E3,
  RESHOVE_OC_E4,
  RESHOVE_OC_MULTIWAY_T,
  RESHOVE_OC_OPEN_RANGES,
  RESHOVE_OC_OVERCALL,
  RESHOVE_OC_REALISATION,
  RESHOVE_OC_RESPONSE,
  RESHOVE_OC_SPR_EDGES,
} from './HorseHoldemTournamentShortStackReshoveOverCalls.data.js';

export const RESHOVE_OVERCALL_OPTION =
  'holdemTournamentShortStackReshoveIsPricedWithOverCalls' as const;
/** The most callers the all in's price follows (a further answer is counted as a fold). */
export const RESHOVE_OC_MAX_CALLERS = 3;
export type ReshoveOpenerGroup = ReshoveSeatGroup | 'sb';
/** The answerer's stack share at risk: covered (the call puts him all in), half or more, less than half. */
export type ReshoveStackShare = 'c' | 'h' | 'l';

const bucket = (x: number, edges: readonly number[]): number => {
  for (let i = 0; i < edges.length; i++) if (x < edges[i]) return i;
  return edges.length;
};

/** Each class's place in STRENGTH_ORDER: the share of all hands stronger than its middle combo (0..1). */
export const OC_CLASS_PLACE: Float64Array = (() => {
  const out = new Float64Array(169);
  let cum = 0;
  for (const i of STRENGTH_ORDER) {
    const n = holdemClassComboCount(HOLDEM_CLASSES[i]);
    out[i] = (cum + n / 2) / 1326;
    cum += n;
  }
  return out;
})();

/** A range from per-class shares (HOLDEM_CLASSES order): density per combo, scaled to a maximum weight of 1. */
export function ocRangeOfClassShares(shares: readonly number[]): HoldemClassRange | null {
  if (shares.length !== 169) return null;
  const range = new Float64Array(169);
  let max = 0;
  for (let i = 0; i < 169; i++) {
    const w = shares[i] / holdemClassComboCount(HOLDEM_CLASSES[i]);
    range[i] = w;
    if (w > max) max = w;
  }
  if (!(max > 0)) return null;
  for (let i = 0; i < 169; i++) range[i] /= max;
  return range;
}
if (RESHOVE_OC_CLASSES.length !== 169 || RESHOVE_OC_CLASSES.some((c, i) => c !== HOLDEM_CLASSES[i]))
  throw new Error('reshove over-calls: the table class order is not HOLDEM_CLASSES');
const ALL_HANDS: HoldemClassRange = new Float64Array(169).fill(1);

/** The raiser's measured first-in opening range: the most specific own cell (seat group + depth, depth, all). */
export function ocOpenRange(
  group: ReshoveSeatGroup,
  depthBB: number
): { range: HoldemClassRange; cell: string } | null {
  if (!Number.isFinite(depthBB) || !(depthBB > 0)) return null;
  const d = bucket(depthBB, RESHOVE_OC_DEPTH_EDGES);
  let cell = 'all';
  for (const k of [`${group}|${d}`, `${d}`])
    if (RESHOVE_OC_OPEN_RANGES[k]?.own === true) {
      cell = k;
      break;
    }
  const range = ocRangeOfClassShares(RESHOVE_OC_OPEN_RANGES[cell].shares);
  return range ? { range, cell } : null;
}
/** A flat caller's measured range for his depth (else all). */
export function ocCallRange(depthBB: number): { range: HoldemClassRange; cell: string } | null {
  if (!Number.isFinite(depthBB) || !(depthBB > 0)) return null;
  const d = `${bucket(depthBB, RESHOVE_OC_DEPTH_EDGES)}`;
  const cell = RESHOVE_OC_CALL_RANGES[d]?.own === true ? d : 'all';
  const range = ocRangeOfClassShares(RESHOVE_OC_CALL_RANGES[cell].shares);
  return range ? { range, cell } : null;
}
/** The measured realisation of a non-blind call of a single open (callers before 0 / 1+, stack-to-pot after it). */
export function ocRealisation(callersBefore: number, spr: number): { r: number; cell: string } {
  const nc = callersBefore > 0 ? 1 : 0;
  const b = bucket(Math.max(0, spr), RESHOVE_OC_SPR_EDGES);
  for (const k of [`${nc}|${b}`, `${nc}`])
    if (RESHOVE_OC_REALISATION[k]?.own === true) return { r: RESHOVE_OC_REALISATION[k].r, cell: k };
  return { r: RESHOVE_OC_REALISATION.all.r, cell: 'all' };
}
/** The stack share class of an answerer who must add `addChips` holding `behindChips` behind. */
export function ocStackShare(addChips: number, behindChips: number): ReshoveStackShare {
  if (!(behindChips > 0) || addChips >= behindChips - 1e-9) return 'c';
  return addChips / behindChips >= 0.5 ? 'h' : 'l';
}
/** A player's measured FIRST answer to an all-in re-shove over an open: the most specific own cell. */
export function ocFirstFold(
  role: ReshoveRole,
  opener: ReshoveOpenerGroup,
  addBB: number,
  share: ReshoveStackShare
): { fold: number; cell: string } {
  const a = bucket(Math.max(0, addBB), RESHOVE_OC_ADD_EDGES);
  for (const k of [
    `${role}|${opener}|${a}|${share}`,
    `${role}|${opener}|${a}`,
    `${role}|${a}`,
    role,
  ])
    if (RESHOVE_OC_RESPONSE[k]?.own === true) return { fold: RESHOVE_OC_RESPONSE[k].fold, cell: k };
  return { fold: RESHOVE_OC_RESPONSE.all.fold, cell: 'all' };
}
/** A player's measured over-call of that all in after someone has called it: the most specific own cell. */
export function ocOverCall(role: ReshoveRole, addBB: number): { call: number; cell: string } {
  const a = bucket(Math.max(0, addBB), RESHOVE_OC_ADD_EDGES);
  for (const k of [`${role}|${a}`, role])
    if (RESHOVE_OC_OVERCALL[k]?.own === true) return { call: RESHOVE_OC_OVERCALL[k].call, cell: k };
  return { call: RESHOVE_OC_OVERCALL.all.call, cell: 'all' };
}

/** A calling part's band: twice its combo-weighted mean strength place (a top-t band of all hands has mean t / 2). */
export function ocBandOf(part: HoldemClassRange): number {
  let w = 0;
  let s = 0;
  for (let i = 0; i < 169; i++) {
    const n = part[i] * holdemClassComboCount(HOLDEM_CLASSES[i]);
    w += n;
    s += n * OC_CLASS_PLACE[i];
  }
  const T = RESHOVE_OC_MULTIWAY_T;
  if (!(w > 0)) return T[T.length - 1];
  return Math.max(T[0], Math.min(T[T.length - 1], (2 * s) / w));
}
const tupleIndex = (k: number): Map<string, number> => {
  const out = new Map<string, number>();
  const n = RESHOVE_OC_MULTIWAY_T.length;
  let idx = 0;
  const rec = (start: number, acc: number[]) => {
    if (acc.length === k) {
      out.set(acc.join(','), idx++);
      return;
    }
    for (let i = start; i < n; i++) rec(i, [...acc, i]);
  };
  rec(0, []);
  return out;
};
const IDX3 = tupleIndex(2);
const IDX4 = tupleIndex(3);
function bracket(t: number): [number, number] {
  const T = RESHOVE_OC_MULTIWAY_T;
  if (t <= T[0]) return [0, 0];
  for (let i = 0; i < T.length - 1; i++)
    if (t <= T[i + 1]) return [i, (t - T[i]) / (T[i + 1] - T[i])];
  return [T.length - 2, 1];
}
/** The hero class's share of a three- or four-way all-in pot against players in bands `bands` (multilinear). */
export function ocMultiwayShare(heroClass: number, bands: readonly number[]): number {
  const k = bands.length;
  if (k !== 2 && k !== 3) throw new Error('ocMultiwayShare: two or three opponents');
  const br = bands.map(bracket);
  const rows = k === 2 ? RESHOVE_OC_E3[heroClass] : RESHOVE_OC_E4[heroClass];
  const idx = k === 2 ? IDX3 : IDX4;
  let v = 0;
  for (let mask = 0; mask < 1 << k; mask++) {
    let w = 1;
    const cell: number[] = [];
    for (let j = 0; j < k; j++) {
      const up = (mask >> j) & 1;
      w *= up ? br[j][1] : 1 - br[j][1];
      cell.push(Math.min(RESHOVE_OC_MULTIWAY_T.length - 1, br[j][0] + up));
    }
    if (w === 0) continue;
    cell.sort((a, b) => a - b);
    v += w * rows[idx.get(cell.join(',')) as number];
  }
  return v;
}

/** One player who can answer the all in, in table order (chips in big blinds). */
export interface OcAnswerer {
  /** His measured first-answer fold rate and over-call rate (0..1). */
  fold: number;
  overCall: number;
  /** The Horse's heads-up equity against his first-call part and his over-call part. */
  equityFirst: number;
  equityOver: number;
  /** The band of each part (the multiway table's t). */
  bandFirst: number;
  bandOver: number;
  /** His total chips in when he calls, capped at the Horse's all in, and what he has in now. */
  capBB: number;
  betBB: number;
  /** The pairwise bubble factor against him (1 off the prize zone). */
  bubble: number;
}
export interface OcSpot {
  potBB: number;
  callBB: number;
  equityCall: number;
  realisation: number;
  bubbleCall: number;
  /** The Horse's class index (HOLDEM_CLASSES) and his chips: the all in's total and what he has in now. */
  heroClass: number;
  heroAllInBB: number;
  heroBetBB: number;
  answerers: readonly OcAnswerer[] | null;
}

/** One branch's value: the Horse called by `callers` (index, as first caller or over-caller), relative to folding. */
export function ocBranchValue(
  s: OcSpot,
  callers: ReadonlyArray<{ a: OcAnswerer; over: boolean }>
): number {
  if (callers.length === 0) return s.potBB;
  const tops = callers.map((c) => Math.min(s.heroAllInBB, c.a.capBB));
  const heroC = Math.min(s.heroAllInBB, Math.max(...tops));
  const contrib = [heroC, ...tops];
  const already = s.heroBetBB + callers.reduce((x, c) => x + c.a.betBB, 0);
  const dead = s.potBB - already;
  const levels = [...new Set(contrib)].sort((a, b) => a - b);
  let won = 0;
  let prev = 0;
  let mainShare = 0;
  for (let li = 0; li < levels.length; li++) {
    const lv = levels[li];
    const elig = callers.filter((_, i) => tops[i] >= lv - 1e-9);
    const size = (lv - prev) * (1 + elig.length) + (li === 0 ? dead : 0);
    prev = lv;
    if (elig.length === 0) {
      won += size; // the Horse's own uncalled chips come back
      continue;
    }
    const share =
      elig.length === 1
        ? elig[0].over
          ? elig[0].a.equityOver
          : elig[0].a.equityFirst
        : ocMultiwayShare(
            s.heroClass,
            elig.map((c) => (c.over ? c.a.bandOver : c.a.bandFirst))
          );
    if (li === 0) mainShare = share;
    won += share * size;
  }
  const H = heroC - s.heroBetBB;
  const bf = Math.max(1, ...callers.map((c) => (Number.isFinite(c.a.bubble) ? c.a.bubble : 1)));
  return won - H - (bf - 1) * (1 - mainShare) * H;
}

/** EV from the decision onward relative to folding (the fold is 0). */
export function ocEvs(s: OcSpot): ReshoveEvs {
  const bfc = Number.isFinite(s.bubbleCall) && s.bubbleCall >= 1 ? s.bubbleCall : 1;
  const q = Math.max(0, Math.min(1, s.realisation * s.equityCall));
  const call = q * s.potBB - bfc * (1 - q) * s.callBB;
  let allIn: number | null = null;
  const ans = s.answerers;
  if (ans) {
    let total = 0;
    const walk = (k: number, prob: number, callers: Array<{ a: OcAnswerer; over: boolean }>) => {
      if (!(prob > 0)) return;
      if (k === ans.length || callers.length === RESHOVE_OC_MAX_CALLERS) {
        total += prob * ocBranchValue(s, callers);
        return;
      }
      const a = ans[k];
      const p =
        callers.length === 0
          ? 1 - Math.max(0, Math.min(1, a.fold))
          : Math.max(0, Math.min(1, a.overCall));
      walk(k + 1, prob * (1 - p), callers);
      walk(k + 1, prob * p, [...callers, { a, over: callers.length > 0 }]);
    };
    walk(0, 1, []);
    allIn = total;
  }
  return { fold: 0, call, all_in: allIn };
}

// ── The wiring ────────────────────────────────────────────────────────────────────────────────────────────────────
export interface ReshoveOcPending {
  readonly shape: ReshoveAction;
  readonly off: ReshoveAction | 'raise' | 'other';
  readonly evs: ReshoveEvs;
  readonly rangeCell: string;
  readonly realisationCell: string;
  readonly foldCells: readonly string[];
  readonly overCallCells: readonly string[];
  readonly opener: ReshoveSeatGroup;
  readonly bubble: number;
  readonly allInTo: number;
  readonly effBB: number;
  readonly callers: number;
  readonly changed: boolean;
}
let pending: ReshoveOcPending | null = null;
let unpricedWhy: 'bounty_stand_down' | 'unpriced' | null = null;
export function clearReshoveOcPending(): void {
  pending = null;
  unpricedWhy = null;
}
/** Why the last decision on the node was not priced (receipts only). */
export function reshoveOcUnpricedOfLastDecision(): 'bounty_stand_down' | 'unpriced' | null {
  return unpricedWhy;
}
/** The priced verdict of the last decision, for receipts, the grade and tests; read only. */
export function reshoveOcOfLastDecision(): ReshoveOcPending | null {
  return pending;
}
function shapeOf(d: HorseDecision, allInTo: number): ReshoveAction | 'raise' | 'other' {
  if (d.action === 'fold') return 'fold';
  if (d.action === 'call' || d.action === 'check') return 'call';
  if (d.action === 'all_in') return 'all_in';
  if ((d.action === 'raise' || d.action === 'bet') && Number.isFinite(d.amount))
    return (d.amount as number) >= allInTo - 1e-9 ? 'all_in' : 'raise';
  return 'other';
}
/** True when `d` is this decision's priced answer (the commit-time blanket rules stand aside). */
export function reshoveOcOwns(d: HorseDecision): boolean {
  if (!pending) return false;
  return shapeOf(d, pending.allInTo) === pending.shape;
}
const total = (p: SeatPlayer): number =>
  (Number.isFinite(p.stack) ? p.stack : 0) + (Number.isFinite(p.bet) ? p.bet : 0);
function seatOrder(gs: HorseGameStateV2): number[] | null {
  const dealer = gs.dealerSeat;
  if (typeof dealer !== 'number') return null;
  const dealt = gs.players
    .filter((p) => p.is_sitting_out !== true || p.is_all_in === true)
    .map((p) => p.seat);
  if (Array.isArray(gs.dealtSeatIds) && gs.dealtSeatIds.length > 0)
    for (const s of gs.dealtSeatIds) if (!dealt.includes(s)) dealt.push(s);
  const max = Math.max(dealer, ...dealt) + 1;
  const after = (s: number) => (s - dealer + max) % max || max;
  return [...new Set(dealt)].sort((a, b) => after(a) - after(b));
}

/**
 * The price on the decision's final answer (HorseLogic.holdemShortStackReshoveFinal, the last step of the decision).
 * With the option off (absent or false) it returns the decision it was given and touches nothing.
 */
export function holdemShortStackReshoveOverCallsReference(
  decision: HorseDecision,
  player: SeatPlayer,
  gs: HorseGameStateV2,
  opts: HorseDecideOpts,
  host: ReshoveHost
): HorseDecision {
  pending = null;
  unpricedWhy = null;
  if (opts.holdemTournamentShortStackReshoveIsPricedWithOverCalls !== true) return decision;
  if (gs.stage !== 'preflop' || !host.inScope || gs.allInOrFold === true) return decision;
  const bb = gs.bigBlind;
  if (!(bb > 0) || player.cards.length !== 2) return decision;
  const blinds = gs.blindSeats as
    | { smallBlind?: number | null; bigBlind?: number | null }
    | undefined;
  if (!blinds || typeof blinds.bigBlind !== 'number') return decision;
  if (player.seat === blinds.smallBlind || player.seat === blinds.bigBlind) return decision;
  const history = (gs.actionHistory ?? []).filter((a) => a.stage === 'preflop');
  let raiserSeat: number | null = null;
  let level = bb;
  const callers: number[] = [];
  for (const a of history) {
    if (a.seat === player.seat) return decision;
    const act = String(a.action);
    const amount = Number(a.amount) || 0;
    if (act === 'fold') continue;
    if (raiserSeat === null) {
      if ((act === 'raise' || act === 'bet') && amount > level + 1e-9) {
        raiserSeat = a.seat;
        level = amount;
        continue;
      }
      return decision;
    }
    if (act === 'call') {
      callers.push(a.seat);
      continue;
    }
    return decision;
  }
  if (raiserSeat === null) return decision;
  const raiser = gs.players.find((p) => p.seat === raiserSeat);
  if (!raiser || raiser.is_folded || raiser.is_all_in === true || !(raiser.stack > 0))
    return decision;
  const callerPlayers: SeatPlayer[] = [];
  for (const s of callers) {
    const c = gs.players.find((p) => p.seat === s);
    if (!c || c.is_folded) continue;
    if (c.is_all_in === true || !(c.stack > 0)) return decision;
    callerPlayers.push(c);
  }
  const heroTotal = total(player);
  if (!(heroTotal > gs.currentBet + 1e-9)) return decision;
  const live = gs.players.filter(
    (p) =>
      p.seat !== player.seat && !p.is_folded && (p.is_sitting_out !== true || p.is_all_in === true)
  );
  const cover = Math.max(0, ...live.map(total));
  const effBB = Math.min(heroTotal, cover) / bb;
  if (!(effBB > 0) || effBB > RESHOVE_MAX_BB) return decision;
  const toCall = Math.max(0, gs.currentBet - player.bet);
  if (!(toCall > 0)) return decision;
  const order = seatOrder(gs);
  if (!order || !order.includes(player.seat) || !order.includes(raiser.seat)) return decision;
  const legal = Array.isArray(gs.legalActions) ? gs.legalActions : null;
  const canCall = !legal || legal.includes('call');
  const canShove = !legal || legal.includes('all_in') || legal.includes('raise');
  const allInTo = heroTotal;
  const off = shapeOf(decision, allInTo);
  // The bounty stand-down: a state-only test before anything reads the handed answer.
  if (
    host.bountyEvent &&
    (host.bountyPricedElsewhere === true || live.some((p) => heroTotal >= total(p) - 1e-9))
  ) {
    unpricedWhy = 'bounty_stand_down';
    return decision;
  }
  const ri = order.indexOf(raiser.seat);
  const toButton = order.length - 1 - ri;
  const group: ReshoveSeatGroup =
    toButton === 0 ? 'btn' : toButton === 1 ? 'co' : toButton === 2 ? 'hj' : 'ep';
  const opened = ocOpenRange(group, total(raiser) / bb);
  const heroCards = player.cards as Card[];
  const heroCls = holdemClassOf(heroCards[0], heroCards[1]);
  const heroClass = heroCls ? HOLDEM_CLASSES.indexOf(heroCls) : -1;
  const equityCall = opened ? equityVsRange(heroCards, opened.range) : null;
  if (!opened || equityCall === null || heroClass < 0) {
    unpricedWhy = 'unpriced';
    return decision;
  }
  const pot = Number.isFinite(gs.pot) ? Math.max(0, gs.pot) : 0;
  const call = Math.min(toCall, player.stack);
  const spr = Math.min(player.stack - call, raiser.stack) / Math.max(1e-9, pot + call);
  const rr = ocRealisation(callerPlayers.length, spr);
  const hi = order.indexOf(player.seat);
  const rotated = [...order.slice(hi + 1), ...order.slice(0, hi)];
  const answerers: OcAnswerer[] = [];
  const foldCells: string[] = [];
  const overCallCells: string[] = [];
  let bubbleMax = 1;
  for (const s of rotated) {
    const p = live.find((x) => x.seat === s);
    if (!p || p.is_all_in === true || !(p.stack > 0)) continue;
    const capped = Math.min(allInTo, total(p));
    const villainAdd = capped - p.bet;
    if (!(villainAdd > 0)) continue;
    const role: ReshoveRole =
      p.seat === raiser.seat
        ? 'raiser'
        : callerPlayers.some((c) => c.seat === p.seat)
          ? 'caller'
          : p.seat === blinds.smallBlind || p.seat === blinds.bigBlind
            ? 'behind_blind'
            : 'behind_other';
    const fr = ocFirstFold(role, group, villainAdd / bb, ocStackShare(villainAdd, p.stack));
    const oc = ocOverCall(role, villainAdd / bb);
    foldCells.push(fr.cell);
    overCallCells.push(oc.cell);
    const own =
      role === 'raiser'
        ? opened.range
        : role === 'caller'
          ? (ocCallRange(total(p) / bb)?.range ?? ALL_HANDS)
          : ALL_HANDS;
    const firstPart = holdemTopOfRange(own, Math.max(0, 1 - fr.fold));
    const overPart = holdemTopOfRange(own, Math.max(0, oc.call));
    const eqFirst = equityVsRange(heroCards, firstPart) ?? equityVsRange(heroCards, own);
    const eqOver = equityVsRange(heroCards, overPart) ?? equityVsRange(heroCards, own);
    if (eqFirst === null || eqOver === null) {
      unpricedWhy = 'unpriced';
      return decision;
    }
    const heroAdd = capped - player.bet;
    const bubble = host.pairwiseFactor(p, heroAdd) ?? 1;
    if (bubble > bubbleMax) bubbleMax = bubble;
    answerers.push({
      fold: fr.fold,
      overCall: oc.call,
      equityFirst: eqFirst,
      equityOver: eqOver,
      bandFirst: ocBandOf(firstPart),
      bandOver: ocBandOf(overPart),
      capBB: capped / bb,
      betBB: p.bet / bb,
      bubble,
    });
  }
  const bubbleCall = host.pairwiseFactor(raiser, call) ?? 1;
  if (bubbleCall > bubbleMax) bubbleMax = bubbleCall;
  const evs = ocEvs({
    potBB: pot / bb,
    callBB: call / bb,
    equityCall,
    realisation: rr.r,
    bubbleCall,
    heroClass,
    heroAllInBB: allInTo / bb,
    heroBetBB: player.bet / bb,
    answerers: canShove && answerers.length > 0 ? answerers : null,
  });
  const usable: ReshoveEvs = canCall ? evs : { ...evs, call: Number.NaN };
  const best = reshoveBest(usable);
  const thinkTime = decision.thinkTime;
  const out: HorseDecision =
    best === 'fold'
      ? { action: 'fold', thinkTime }
      : best === 'call'
        ? { action: 'call', amount: call, thinkTime }
        : { action: 'all_in', thinkTime };
  const handedAmount = decision.amount ?? null;
  const same =
    decision.action === out.action &&
    (out.action === 'call'
      ? handedAmount !== null && Math.abs(Number(handedAmount) - call) < 1e-9
      : handedAmount === null);
  pending = {
    shape: best,
    off,
    evs,
    rangeCell: opened.cell,
    realisationCell: rr.cell,
    foldCells,
    overCallCells,
    opener: group,
    bubble: bubbleMax,
    allInTo,
    effBB,
    callers: callerPlayers.length,
    changed: !same,
  };
  return same ? decision : out;
}
